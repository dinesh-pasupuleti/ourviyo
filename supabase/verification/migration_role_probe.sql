-- Migration rehearsal probe (PREPARED). NOTHING PERSISTS.
-- Targets ourviyo-dev only. The CLI treats it as a hosted change and asks for consent:
--   supabase db query --remote=<ref> -f supabase/verification/migration_role_probe.sql
--
-- What it does: ONE statement (a DO block) that
--   A. runs the text of migration 20261128051400 (scheduler extensions),
--   B. runs the text of migration 20261128051500 (security baseline),
--   C. asserts the security properties the tests will later check,
--   D. ALWAYS ends by raising an exception, so the whole transaction is rolled back.
-- The expected result is an ERROR whose text starts with "ROLE PROBE (rolled back)" followed by a COMPACT
-- report (the CLI truncates long error messages, so every result is a few characters).
--
-- Report legend, with the value expected when everything is correct:
--   s= session user, c= current user (postgres)      A= migration 1 ran (ok)      B= migration 2 ran (ok)
--   r= role after the migrations (postgres)
--   C1= default-privilege entries left for anon/authenticated/service_role in public (0)
--   C2= two digits, 1 each: ensure_rls enabled for CREATE TABLE | CREATE TABLE AS | SELECT INTO;
--       ensure_function_default_deny enabled for CREATE FUNCTION | CREATE PROCEDURE            (11)
--   C3= two digits, 1 each: rls_auto_enable / functions_default_deny are security definer, owned by postgres,
--       with an empty search_path (11)         C3x= execute grants on them to PUBLIC or an API role (0)
--   C4= RLS flag (T/F) of: plain table, awkward-name table, CREATE TABLE AS, partitioned table, partition,
--       table in another schema, temp table                                                  (TTTTTFF)
--   C4o= owner of the new table (postgres)   C4p= anon/authenticated/service_role SELECT on it, 1=yes (000)
--   C5= 1=yes: anon can execute a new function by default / after revoking only the three API roles /
--       after also revoking PUBLIC                                                                (110)
--   C6= anon, authenticated can execute a new public function with the trigger on; then authenticated,
--       anon after an explicit grant to authenticated                                             (0010)
--   C6p= anon, authenticated can execute a new private function                                  (00)
--   C7= schema USAGE for anon x [cron net vault private], then authenticated x the same; T/F, - if the
--       schema does not exist                                                                (FFFFFFFF)
--   C7f= cron/net functions executable by anon or authenticated (informational)
--   A failed step prints  X=ERR <sqlstate> <first characters of the message>   instead of its value.
--
-- Known limit: a top-level SELECT INTO cannot run inside a PL/pgSQL block, so its behaviour is asserted
-- by test 010 (#19) after the migration is applied; this probe verifies the trigger's SELECT INTO registration (C2).
--
-- What it does NOT do: it creates no scheduler job (cron.schedule is never called), sends no HTTP
-- request (no net.http_* call), reads or writes no Vault secret, and touches nothing outside the
-- database. Sections A and B below are verbatim copies of the migration files (checked by a script
-- before this file is handed over); do not edit them here.

do $probe$
declare
  msg text := '';
  n bigint;
  n2 bigint;
  t text;
  b1 boolean;
  b2 boolean;
  b3 boolean;
  b4 boolean;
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

  msg := msg || format(' r=%s', current_user);

  -- C1. default privileges for the Data API roles in public (expect 0)
  begin
    select count(*) into n
      from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
     where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 'public'::regnamespace
       and a.grantee in ('anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole);
    msg := msg || format(' C1=%s', n);
  exception when others then
    msg := msg || format(' C1=ERR %s %s', sqlstate, left(sqlerrm, 60));
  end;

  -- C2. event triggers enabled and registered for the intended command tags (expect 11)
  begin
    select count(*) filter (where evtname = 'ensure_rls' and evtenabled = 'O'
                              and evttags @> array['CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO']),
           count(*) filter (where evtname = 'ensure_function_default_deny' and evtenabled = 'O'
                              and evttags @> array['CREATE FUNCTION', 'CREATE PROCEDURE'])
      into n, n2
      from pg_event_trigger;
    msg := msg || format(' C2=%s%s', n, n2);
  exception when others then
    msg := msg || format(' C2=ERR %s %s', sqlstate, left(sqlerrm, 60));
  end;

  -- C3. trigger functions: security definer, owned by postgres, empty search_path; no execute for PUBLIC or API roles
  begin
    select count(*) filter (where p.proname = 'rls_auto_enable' and p.prosecdef
                              and pg_get_userbyid(p.proowner)::text = 'postgres'
                              and exists (select 1 from unnest(p.proconfig) c where c in ('search_path=""', 'search_path='))),
           count(*) filter (where p.proname = 'functions_default_deny' and p.prosecdef
                              and pg_get_userbyid(p.proowner)::text = 'postgres'
                              and exists (select 1 from unnest(p.proconfig) c where c in ('search_path=""', 'search_path=')))
      into n, n2
      from pg_proc p join pg_namespace s on s.oid = p.pronamespace
     where s.nspname = 'private';
    msg := msg || format(' C3=%s%s', n, n2);
    select count(*) into n
      from pg_proc p join pg_namespace s on s.oid = p.pronamespace
      cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
     where s.nspname = 'private' and p.proname in ('rls_auto_enable', 'functions_default_deny')
       and a.privilege_type = 'EXECUTE'
       and (a.grantee = 0 or a.grantee in ('anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole));
    msg := msg || format(' C3x=%s', n);
  exception when others then
    msg := msg || format(' C3=ERR %s %s', sqlstate, left(sqlerrm, 60));
  end;

  -- C4. automatic RLS behaviour: plain, awkward name, CTAS, partitioned table, partition, other schema, temp.
  --     (A top-level SELECT INTO cannot run inside PL/pgSQL, and EXECUTE rejects it ("SELECT INTO is not
  --     currently supported within EXECUTE" in the PostgreSQL docs); its behaviour is test 010 #19, its
  --     registration is C2.)
  begin
    create table public.zz_t (id int);
    create table public."zz W ""N;d" (id int);
    create table public.zz_ctas as select 1 as id;
    create table public.zz_part (id int) partition by range (id);
    create table public.zz_part_1 partition of public.zz_part for values from (0) to (10);
    create schema zz_other;
    create table zz_other.t (id int);
    create temp table zz_temp (id int);
    select string_agg(case when c.relrowsecurity then 'T' else 'F' end, '' order by o.ord) into t
      from unnest(array['public.zz_t'::regclass, 'public."zz W ""N;d"'::regclass, 'public.zz_ctas'::regclass,
                        'public.zz_part'::regclass, 'public.zz_part_1'::regclass, 'zz_other.t'::regclass,
                        'pg_temp.zz_temp'::regclass]) with ordinality as o(oid, ord)
      join pg_class c on c.oid = o.oid;
    msg := msg || format(' C4=%s', t);
    select pg_get_userbyid(relowner)::text into t from pg_class where oid = 'public.zz_t'::regclass;
    b1 := has_table_privilege('anon', 'public.zz_t', 'select');
    b2 := has_table_privilege('authenticated', 'public.zz_t', 'select');
    b3 := has_table_privilege('service_role', 'public.zz_t', 'select');
    msg := msg || format(' C4o=%s C4p=%s%s%s', t, b1::int, b2::int, b3::int);
  exception when others then
    msg := msg || format(' C4=ERR %s %s', sqlstate, left(sqlerrm, 60));
  end;

  -- C5. the PUBLIC execute gap, shown empirically with the function trigger temporarily disabled
  begin
    alter event trigger ensure_function_default_deny disable;
    create function public.zz_leak() returns int language sql as 'select 1';
    b1 := has_function_privilege('anon', 'public.zz_leak()', 'execute');
    revoke all on function public.zz_leak() from anon, authenticated, service_role;
    b2 := has_function_privilege('anon', 'public.zz_leak()', 'execute');
    revoke all on function public.zz_leak() from public;
    b3 := has_function_privilege('anon', 'public.zz_leak()', 'execute');
    alter event trigger ensure_function_default_deny enable;
    msg := msg || format(' C5=%s%s%s', b1::int, b2::int, b3::int);
  exception when others then
    msg := msg || format(' C5=ERR %s %s', sqlstate, left(sqlerrm, 60));
  end;

  -- C6. with the trigger on, a new function is denied by default and an explicit grant works
  begin
    create function public.zz_fn() returns int language sql as 'select 1';
    b1 := has_function_privilege('anon', 'public.zz_fn()', 'execute');
    b2 := has_function_privilege('authenticated', 'public.zz_fn()', 'execute');
    grant execute on function public.zz_fn() to authenticated;
    b3 := has_function_privilege('authenticated', 'public.zz_fn()', 'execute');
    b4 := has_function_privilege('anon', 'public.zz_fn()', 'execute');
    msg := msg || format(' C6=%s%s%s%s', b1::int, b2::int, b3::int, b4::int);
    create function private.zz_fn2() returns int language sql as 'select 1';
    b1 := has_function_privilege('anon', 'private.zz_fn2()', 'execute');
    b2 := has_function_privilege('authenticated', 'private.zz_fn2()', 'execute');
    msg := msg || format(' C6p=%s%s', b1::int, b2::int);
  exception when others then
    msg := msg || format(' C6=ERR %s %s', sqlstate, left(sqlerrm, 60));
  end;

  -- C7. exposure of the scheduler, Vault and private schemas to the API roles (informational)
  begin
    select string_agg(case when not exists (select 1 from pg_namespace where nspname = s.sch) then '-'
                           when has_schema_privilege(r.role_name, s.sch, 'usage') then 'T'
                           else 'F' end, '' order by r.role_name, s.ord) into t
      from (values ('anon'), ('authenticated')) r(role_name)
      cross join (values ('cron', 1), ('net', 2), ('vault', 3), ('private', 4)) s(sch, ord);
    msg := msg || format(' C7=%s', t);
    select count(*) into n
      from pg_proc p join pg_namespace s on s.oid = p.pronamespace
     where s.nspname in ('cron', 'net')
       and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'));
    msg := msg || format(' C7f=%s', n);
  exception when others then
    msg := msg || format(' C7=ERR %s %s', sqlstate, left(sqlerrm, 60));
  end;

  msg := msg || format(' len=%s', length(msg));
  raise exception 'ROLE PROBE (rolled back): %', msg;
end
$probe$;
