-- pg_net / pg_cron table exposure probe (PREPARED). NOTHING PERSISTS.
-- Targets ourviyo-dev only. The CLI treats it as a hosted change and asks for consent:
--   supabase db query --remote=<ref> -f supabase/verification/net_exposure_probe.sql
--
-- Purpose: the previous probe showed anon and authenticated hold SELECT and write privileges on four
-- platform tables (cron.job, cron.job_run_details, net._http_response, net.http_request_queue) and USAGE on
-- schema net. This probe answers the two questions that decide whether that is exploitable:
--   1. Who granted those privileges, and does RLS limit the rows a client role can see?
--   2. What can anon and authenticated ACTUALLY do (SET ROLE, no HTTP, no secrets), and does the GraphQL
--      endpoint (part of the Data API) reflect these tables?
--
-- One DO statement: A. migration 1 verbatim, B. migration 2 verbatim, measurements, and ALWAYS an
-- exception at the end, so the whole transaction rolls back. It never calls net.http_get / http_post,
-- never calls cron.schedule, and reads or writes no Vault secret. The only effective-access calls are:
-- count(*) on the four tables, `delete ... where false` (deletes nothing), and the pure text function
-- net._urlencode_string('a b').
--
-- Compact report. Legend:
--   TB= per table  schema.name[own=<owner> rls=<1 if RLS on> pol=<policy count> acl=<grantee:privileges;...>]
--       privileges: r=select a=insert w=update d=delete D=truncate; grantees shown: PUBLIC, anon, authenticated,
--       service_role
--   E=  effective access after SET ROLE, per role  anon[...] authenticated[...]:
--       rsp= count(*) of net._http_response     que= count(*) of net.http_request_queue
--       del= delete ... where false             url= net._urlencode_string('a b')    cron= count(*) of cron.job
--       value, or E<sqlstate> if refused (42501 = permission denied)
--   G=  (RESULT NOTE: on ourviyo-dev the pg_graphql extension is NOT installed, so graphql_public.graphql() is the
--       platform's placeholder and returns an error response; introspection is also off by default in pg_graphql.
--       G therefore always reported 0 types and proves nothing about isolation. See test 040, tests 7 to 9.)
--       GraphQL introspection as each role  <role>:<type names matching http|cron|queue|response|job>/<all types>
--   A failed step prints  X=ERR <sqlstate> <first characters of the message>.

do $probe$
declare
  msg text := '';
  t text;
  n bigint;
  j jsonb;
  rn text;
begin
  msg := format('s=%s c=%s', session_user, current_user);

  -- A. migration 20261128051400, verbatim
  begin
    -- Phase 1B infrastructure migration (PREPARED, NOT APPLIED).
    -- Enables the extensions the scheduler design needs (docs/ARCHITECTURE.md section 11).
    -- Infrastructure only: no product tables, functions or policies.
    --
    -- pg_cron : runs the one-minute SQL tick (and the daily cron.job_run_details cleanup).
    -- pg_net  : lets the tick call an Edge Function only when work is due.
    -- vault   : stores the project URL and the function-call credential. Secret VALUES are
    --           never written in migrations; they are created out of band by the owner.
    --
    -- Both Supabase extensions create their own schemas (cron, net); neither is an exposed
    -- API schema. Re-running is safe (idempotent).

    -- Run as `postgres`. The CLI connects as a temporary no-inherit login role
    -- (cli_login_postgres, a member of postgres with SET permission); without this line an
    -- object could be owned by that expiring role, and ALTER DEFAULT PRIVILEGES FOR ROLE postgres
    -- would be refused. SET LOCAL ends with the migration transaction and is a no-op for postgres.
    set local role postgres;

    create extension if not exists pg_cron;
    create extension if not exists pg_net with schema extensions;
    create extension if not exists supabase_vault;
    msg := msg || ' A=ok';
  exception when others then
    msg := msg || format(' A=ERR %s %s', sqlstate, left(sqlerrm, 80));
  end;

  -- B. migration 20261128051500, verbatim
  begin
    -- Phase 1B security baseline migration (PREPARED, NOT APPLIED).
    -- Default-deny for tables and functions, plus automatic RLS and function default-deny as safety nets.
    -- Infrastructure only: no product tables or functions.
    --
    -- Policy this migration enforces (docs/ARCHITECTURE.md section 6):
    --   * Every application table STILL enables RLS and grants explicitly in its own migration.
    --   * Every application function STILL revokes from PUBLIC, anon, authenticated and service_role and
    --     grants execute only to the intended roles in its own migration.
    --   * The two event triggers below make a forgotten step fail safe. They only touch the `public` and
    --     `private` schemas, never extension-owned objects, and never Supabase-managed schemas
    --     (auth, storage, realtime, vault, extensions, graphql, cron, net, ...).

    -- Run as `postgres`. The CLI connects as a temporary no-inherit login role
    -- (cli_login_postgres, a member of postgres with SET permission); without this line an
    -- object could be owned by that expiring role, and ALTER DEFAULT PRIVILEGES FOR ROLE postgres
    -- would be refused. SET LOCAL ends with the migration transaction and is a no-op for postgres.
    set local role postgres;

    -- 1. New objects created by `postgres` in `public` are NOT reachable through the Data API roles
    --    until explicitly granted. Existing objects are unaffected (there are none yet).
    --    Source: Supabase "Hardening the Data API" guide, "Revoke default privileges".
    alter default privileges for role postgres in schema public
      revoke all on tables from anon, authenticated, service_role;

    alter default privileges for role postgres in schema public
      revoke all on sequences from anon, authenticated, service_role;

    alter default privileges for role postgres in schema public
      revoke all on functions from anon, authenticated, service_role;

    -- NOT done on purpose: the guide's global
    --   alter default privileges for role postgres revoke execute on functions from public;
    -- It would also strip PUBLIC execute from every function postgres creates in every schema,
    -- including extension functions (pgTAP, pg_net, pg_cron) and helpers other schemas rely on.
    -- PostgreSQL grants EXECUTE on every new function to PUBLIC, and a schema-scoped default cannot
    -- remove that, so revoking from anon/authenticated/service_role alone would still leave the
    -- function callable by them through PUBLIC. Section 4 below closes that gap for application
    -- schemas only, with an event trigger, without touching extension or managed functions.

    -- 2. Non-exposed schema for internal helpers (never listed under the API's exposed schemas).
    create schema if not exists private;
    revoke all on schema private from public, anon, authenticated;

    -- 3. Automatic RLS on every table created in `public` or `private` from now on.
    --    Adapted from the Supabase event-triggers guide (which enforces `public` only).
    --    * Schema restriction: only `public` and `private`.
    --    * Extension-owned tables are skipped (in_extension).
    --    * Quoting: object_identity is schema-qualified and already quoted by PostgreSQL.
    --    * Fixed empty search_path with qualified catalog calls; security definer, owned by postgres.
    --    * Fails closed: if RLS cannot be enabled, the CREATE TABLE fails instead of leaving a table open.
    --    Covered tags: CREATE TABLE, CREATE TABLE AS, SELECT INTO (tables, partitioned tables, partitions).
    create or replace function private.rls_auto_enable()
    returns event_trigger
    language plpgsql
    security definer
    set search_path = ''
    as $$
    declare
      cmd record;
    begin
      for cmd in
        select *
        from pg_catalog.pg_event_trigger_ddl_commands()
        where command_tag in ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
          and object_type in ('table', 'partitioned table')
          and not in_extension
      loop
        if cmd.schema_name in ('public', 'private') then
          execute pg_catalog.format('alter table if exists %s enable row level security', cmd.object_identity);
          raise log 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
        end if;
      end loop;
    end;
    $$;

    -- 4. Function default-deny for application schemas.
    --    A newly created function in `public` or `private` loses the implicit PUBLIC execute and any
    --    grant to the Data API roles immediately; the migration that creates it must then grant execute
    --    only to the intended roles (and that is audited by supabase/tests/database/020_*).
    --    CREATE OR REPLACE FUNCTION also fires this, so privileges must be re-granted in the same
    --    migration every time a function is replaced; that is the policy, not a side effect.
    create or replace function private.functions_default_deny()
    returns event_trigger
    language plpgsql
    security definer
    set search_path = ''
    as $$
    declare
      cmd record;
    begin
      for cmd in
        select *
        from pg_catalog.pg_event_trigger_ddl_commands()
        where command_tag in ('CREATE FUNCTION', 'CREATE PROCEDURE')
          and object_type in ('function', 'procedure')
          and not in_extension
      loop
        if cmd.schema_name in ('public', 'private') then
          execute pg_catalog.format(
            'revoke all on routine %s from public, anon, authenticated, service_role', cmd.object_identity);
          raise log 'functions_default_deny: revoked default execute on %', cmd.object_identity;
        end if;
      end loop;
    end;
    $$;

    -- The two trigger functions are created before their triggers exist, so lock them down explicitly.
    revoke all on function private.rls_auto_enable() from public, anon, authenticated, service_role;
    revoke all on function private.functions_default_deny() from public, anon, authenticated, service_role;

    drop event trigger if exists ensure_rls;
    create event trigger ensure_rls
      on ddl_command_end
      when tag in ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      execute function private.rls_auto_enable();

    drop event trigger if exists ensure_function_default_deny;
    create event trigger ensure_function_default_deny
      on ddl_command_end
      when tag in ('CREATE FUNCTION', 'CREATE PROCEDURE')
      execute function private.functions_default_deny();
    msg := msg || ' B=ok';
  exception when others then
    msg := msg || format(' B=ERR %s %s', sqlstate, left(sqlerrm, 80));
  end;

  -- TB. owner, RLS, policies and who holds which privilege on the platform tables
  begin
    select string_agg(
             s.nspname || '.' || c.relname || '[own=' || pg_get_userbyid(c.relowner)::text
             || ' rls=' || c.relrowsecurity::int::text
             || ' pol=' || (select count(*) from pg_policy p where p.polrelid = c.oid)::text
             || ' acl=' || coalesce((
                  select string_agg(x.g || ':' || x.p, ';' order by x.g)
                    from (select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end as g,
                                 string_agg(case a.privilege_type when 'SELECT' then 'r' when 'INSERT' then 'a'
                                                 when 'UPDATE' then 'w' when 'DELETE' then 'd'
                                                 when 'TRUNCATE' then 'D' else '' end, '' order by a.privilege_type) as p
                            from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
                           where a.grantee = 0
                              or a.grantee in ('anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole)
                           group by 1) x), 'none')
             || ']', ' ' order by s.nspname, c.relname) into t
      from pg_class c join pg_namespace s on s.oid = c.relnamespace
     where s.nspname in ('cron', 'net') and c.relkind in ('r', 'p');
    msg := msg || format(' TB=%s', coalesce(t, 'none'));
  exception when others then
    msg := msg || format(' TB=ERR %s %s', sqlstate, left(sqlerrm, 80));
  end;

  -- E. effective access as anon and authenticated (SET ROLE). Nothing here sends HTTP or reads a secret.
  msg := msg || ' E=';
  for rn in select unnest(array['anon', 'authenticated']) loop
    msg := msg || rn || '[';
    begin
      execute format('set local role %I', rn);
      execute 'select count(*) from net._http_response' into n;
      msg := msg || 'rsp=' || n::text;
    exception when others then
      msg := msg || 'rsp=E' || sqlstate;
    end;
    reset role;
    begin
      execute format('set local role %I', rn);
      execute 'select count(*) from net.http_request_queue' into n;
      msg := msg || ' que=' || n::text;
    exception when others then
      msg := msg || ' que=E' || sqlstate;
    end;
    reset role;
    begin
      execute format('set local role %I', rn);
      execute 'delete from net._http_response where false';
      msg := msg || ' del=ok';
    exception when others then
      msg := msg || ' del=E' || sqlstate;
    end;
    reset role;
    begin
      execute format('set local role %I', rn);
      execute 'select net._urlencode_string(''a b'')' into t;
      msg := msg || ' url=' || coalesce(t, 'null');
    exception when others then
      msg := msg || ' url=E' || sqlstate;
    end;
    reset role;
    begin
      execute format('set local role %I', rn);
      execute 'select count(*) from cron.job' into n;
      msg := msg || ' cron=' || n::text;
    exception when others then
      msg := msg || ' cron=E' || sqlstate;
    end;
    reset role;
    msg := msg || '] ';
  end loop;

  -- G. does the GraphQL endpoint (graphql_public, part of the Data API) reflect these tables?
  msg := msg || 'G=';
  for rn in select unnest(array['anon', 'authenticated']) loop
    begin
      execute format('set local role %I', rn);
      select graphql_public.graphql(query => '{ __schema { types { name } } }') into j;
      reset role;
      select count(*) filter (where e ->> 'name' ~* '(http|cron|queue|response|job)'),
             string_agg(e ->> 'name', ',') filter (where e ->> 'name' ~* '(http|cron|queue|response|job)')
        into n, t
        from jsonb_array_elements(j -> 'data' -> '__schema' -> 'types') e;
      msg := msg || format('%s:%s/%s[%s] ', rn, n, jsonb_array_length(j -> 'data' -> '__schema' -> 'types'), left(coalesce(t, ''), 90));
    exception when others then
      reset role;
      msg := msg || format('%s:ERR%s %s ', rn, sqlstate, left(sqlerrm, 50));
    end;
  end loop;
  reset role;

  msg := msg || format('len=%s', length(msg));
  raise exception 'EXPOSURE PROBE (rolled back): %', msg;
end
$probe$;
