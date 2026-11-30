-- pg_net / pg_cron / vault access probe (PREPARED). NOTHING PERSISTS.
-- Targets ourviyo-dev only. The CLI treats it as a hosted change and asks for consent:
--   supabase db query --remote=<ref> -f supabase/verification/net_cron_access_probe.sql
--
-- Purpose: after the two migrations, anon and authenticated hold USAGE on schema `net` (rehearsal C7 =
-- FTFFFTFF) and 17 functions in `cron`/`net` are executable by them. This probe identifies those functions,
-- how each privilege is granted, and then REHEARSES the smallest correction to see whether it works for the
-- `postgres` role and keeps the platform roles working.
--
-- One DO statement: A. migration 1 verbatim, B. migration 2 verbatim, then measurements, then a rehearsal of
-- the correction, and ALWAYS an exception at the end, so the whole transaction rolls back. It creates no
-- scheduler job, sends no HTTP request (net.http_* is never called), and reads or writes no Vault secret.
--
-- Compact report (CLI error messages are truncated at roughly 1,500 characters). Legend:
--   N= per schema  <schema>:<functions>/<executable by anon or authenticated>   (cron, net, vault)
--   U= USAGE for anon then authenticated on [cron net vault private], T/F, - = schema missing   (before)
--   F= functions executable by anon or authenticated, per schema, as  name:flags
--        P = a grant to PUBLIC (or no ACL, which means PUBLIC by default)   a = explicit grant to anon
--        u = explicit grant to authenticated   D = security definer
--   T= tables/views in cron, net, vault that anon or authenticated can read (a/u) or write (W); none if empty
--   K= owner of schema net, Kg= 1 if postgres holds USAGE on net WITH GRANT OPTION
--   O= owner and search_path of net.http_get / net.http_post
--   R= USAGE matrix after the correction rehearsal; Rf= functions in cron/net still executable by anon or
--      authenticated (via PUBLIC) after it; Rp= for postgres, service_role, supabase_functions_admin:
--      USAGE on net and EXECUTE on net.http_post, 1 = yes
--   A failed step prints  X=ERR <sqlstate> <first characters of the message>.

do $probe$
declare
  msg text := '';
  t text;
  n bigint;
  b1 boolean;
  b2 boolean;
  b3 boolean;
  b4 boolean;
  b5 boolean;
  b6 boolean;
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

  -- N. function counts per schema
  begin
    select string_agg(format('%s:%s/%s', x.nspname, x.total, x.execs), ' ' order by x.nspname) into t
      from (select s.nspname, count(*) as total,
                   count(*) filter (where has_function_privilege('anon', p.oid, 'execute')
                                       or has_function_privilege('authenticated', p.oid, 'execute')) as execs
              from pg_proc p join pg_namespace s on s.oid = p.pronamespace
             where s.nspname in ('cron', 'net', 'vault')
             group by s.nspname) x;
    msg := msg || format(' N=%s', t);
  exception when others then
    msg := msg || format(' N=ERR %s %s', sqlstate, left(sqlerrm, 60));
  end;

  -- U. schema USAGE before the correction
  begin
    select string_agg(case when not exists (select 1 from pg_namespace where nspname = s.sch) then '-'
                           when has_schema_privilege(r.role_name, s.sch, 'usage') then 'T'
                           else 'F' end, '' order by r.role_name, s.ord) into t
      from (values ('anon'), ('authenticated')) r(role_name)
      cross join (values ('cron', 1), ('net', 2), ('vault', 3), ('private', 4)) s(sch, ord);
    msg := msg || format(' U=%s', t);
  exception when others then
    msg := msg || format(' U=ERR %s %s', sqlstate, left(sqlerrm, 60));
  end;

  -- F. the functions behind the count, per schema, with how each privilege is granted
  begin
    select string_agg(y.part, ' ' order by y.nspname) into t
      from (select s.nspname,
                   s.nspname || '[' || string_agg(
                     p.proname || ':' || concat_ws('', case when g.pub then 'P' end, case when g.xa then 'a' end,
                                                     case when g.xu then 'u' end, case when p.prosecdef then 'D' end),
                     ',' order by p.proname) || ']' as part
              from pg_proc p
              join pg_namespace s on s.oid = p.pronamespace
              cross join lateral (
                select coalesce(bool_or(a.grantee = 0), false),
                       coalesce(bool_or(a.grantee = 'anon'::regrole), false),
                       coalesce(bool_or(a.grantee = 'authenticated'::regrole), false)
                  from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 where a.privilege_type = 'EXECUTE') g(pub, xa, xu)
             where s.nspname in ('cron', 'net')
               and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))
             group by s.nspname) y;
    msg := msg || format(' F=%s', coalesce(t, 'none'));
  exception when others then
    msg := msg || format(' F=ERR %s %s', sqlstate, left(sqlerrm, 60));
  end;

  -- T. tables and views anon or authenticated can read or write in cron, net, vault
  begin
    select coalesce(string_agg(s.nspname || '.' || c.relname || ':' ||
             concat_ws('', case when has_table_privilege('anon', c.oid, 'select') then 'a' end,
                           case when has_table_privilege('authenticated', c.oid, 'select') then 'u' end,
                           case when has_table_privilege('anon', c.oid, 'insert, update, delete')
                                  or has_table_privilege('authenticated', c.oid, 'insert, update, delete') then 'W' end),
             ' ' order by s.nspname, c.relname), 'none') into t
      from pg_class c join pg_namespace s on s.oid = c.relnamespace
     where s.nspname in ('cron', 'net', 'vault') and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and (has_table_privilege('anon', c.oid, 'select, insert, update, delete')
            or has_table_privilege('authenticated', c.oid, 'select, insert, update, delete'));
    msg := msg || format(' T=%s', t);
  exception when others then
    msg := msg || format(' T=ERR %s %s', sqlstate, left(sqlerrm, 60));
  end;

  -- K. who owns schema net, and may postgres change its grants?
  begin
    select pg_get_userbyid(nspowner)::text into t from pg_namespace where nspname = 'net';
    select coalesce(bool_or(a.is_grantable), false) into b1
      from pg_namespace s cross join lateral aclexplode(s.nspacl) a
     where s.nspname = 'net' and a.grantee = 'postgres'::regrole and a.privilege_type = 'USAGE';
    msg := msg || format(' K=%s Kg=%s', t, b1::int);
  exception when others then
    msg := msg || format(' K=ERR %s %s', sqlstate, left(sqlerrm, 60));
  end;

  -- R. rehearse the smallest correction as the migration role, then measure
  begin
    revoke usage on schema net from anon, authenticated;
    revoke execute on all functions in schema net from anon, authenticated;
    select string_agg(case when not exists (select 1 from pg_namespace where nspname = s.sch) then '-'
                           when has_schema_privilege(r.role_name, s.sch, 'usage') then 'T'
                           else 'F' end, '' order by r.role_name, s.ord) into t
      from (values ('anon'), ('authenticated')) r(role_name)
      cross join (values ('cron', 1), ('net', 2), ('vault', 3), ('private', 4)) s(sch, ord);
    msg := msg || format(' R=%s', t);
    select count(*) into n
      from pg_proc p join pg_namespace s on s.oid = p.pronamespace
     where s.nspname in ('cron', 'net')
       and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
    msg := msg || format(' Rf=%s', n);
    b1 := has_schema_privilege('postgres', 'net', 'usage');
    b2 := has_function_privilege('postgres', 'net.http_post(text,jsonb,jsonb,jsonb,integer)', 'execute');
    b3 := has_schema_privilege('service_role', 'net', 'usage');
    b4 := has_function_privilege('service_role', 'net.http_post(text,jsonb,jsonb,jsonb,integer)', 'execute');
    b5 := coalesce((select has_schema_privilege(r.oid, 'net', 'usage') from pg_roles r where r.rolname = 'supabase_functions_admin'), false);
    b6 := coalesce((select has_function_privilege(r.oid, 'net.http_post(text,jsonb,jsonb,jsonb,integer)', 'execute') from pg_roles r where r.rolname = 'supabase_functions_admin'), false);
    msg := msg || format(' Rp=%s%s %s%s %s%s', b1::int, b2::int, b3::int, b4::int, b5::int, b6::int);
  exception when others then
    msg := msg || format(' R=ERR %s %s', sqlstate, left(sqlerrm, 80));
  end;

  -- O. owner and search_path of the two functions that can send HTTP requests
  begin
    select string_agg(p.proname || ' owner=' || pg_get_userbyid(p.proowner)::text || ' path=' ||
                      coalesce((select c from unnest(p.proconfig) c where c like 'search_path=%'), 'UNSET'),
                      ', ' order by p.proname) into t
      from pg_proc p join pg_namespace s on s.oid = p.pronamespace
     where s.nspname = 'net' and p.proname in ('http_get', 'http_post');
    msg := msg || format(' O=%s', coalesce(t, 'none'));
  exception when others then
    msg := msg || format(' O=ERR %s %s', sqlstate, left(sqlerrm, 60));
  end;

  msg := msg || format(' len=%s', length(msg));
  raise exception 'ACCESS PROBE (rolled back): %', msg;
end
$probe$;
