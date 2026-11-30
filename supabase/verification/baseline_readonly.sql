-- Phase 1B baseline inspection of ourviyo-dev. READ ONLY: one SELECT returning one JSON document.
-- (`supabase db query` returns only the LAST statement's result, so this is a single statement.)
-- Run with: supabase db query --remote --read-only -f supabase/verification/baseline_readonly.sql
-- Nothing here changes remote state and nothing prints a secret.
select jsonb_pretty(jsonb_build_object(
  -- 1. Identity and version.
  'identity', jsonb_build_object(
    'database', current_database(),
    'connected_as', current_user,
    'postgres_version', current_setting('server_version')),
  -- 2. Installed extensions (baseline before the scheduler migration).
  'extensions', (select jsonb_agg(extname || ' ' || extversion order by extname) from pg_extension),
  -- 3. Migration history table on the remote (null means no history yet).
  'migration_history_table', to_regclass('supabase_migrations.schema_migrations')::text,
  -- 4. What new `public` objects would receive by default (Supabase "Check your default privileges").
  'default_privileges_public', (
    select coalesce(jsonb_agg(jsonb_build_object(
             'object_type', object_type, 'role', role, 'privileges', privileges)), '[]'::jsonb)
      from (
        select case d.defaclobjtype when 'r' then 'tables' when 'S' then 'sequences' when 'f' then 'functions' end as object_type,
               a.grantee::regrole::text as role,
               string_agg(a.privilege_type, ', ' order by a.privilege_type) as privileges
          from pg_default_acl d
          cross join lateral aclexplode(d.defaclacl) a
         where d.defaclrole = 'postgres'::regrole
           and d.defaclnamespace = 'public'::regnamespace
           and a.grantee in ('anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole)
         group by 1, 2) s),
  -- 5. Tables outside system schemas with their RLS flags (none of ours exist yet).
  'tables_non_system', (
    select coalesce(jsonb_agg(jsonb_build_object(
             'schema', n.nspname, 'table', c.relname,
             'rls_enabled', c.relrowsecurity, 'rls_forced', c.relforcerowsecurity)
             order by n.nspname, c.relname), '[]'::jsonb)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p')
       and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
       and n.nspname not like 'pg_temp%'),
  -- 6. Table privileges held by the Data API roles in `public` (expected: none).
  'data_api_role_table_grants_public', (
    select coalesce(jsonb_agg(grantee || ' ' || table_name || ' ' || privilege_type), '[]'::jsonb)
      from information_schema.role_table_grants
     where table_schema = 'public' and grantee in ('anon', 'authenticated', 'service_role')),
  -- 7. Event triggers (automatic RLS was not enabled at project creation).
  'event_triggers', (
    select coalesce(jsonb_agg(evtname::text || ' (' || evtevent::text || ', enabled=' || evtenabled::text || ')'), '[]'::jsonb)
      from pg_event_trigger),
  -- 8. Schemas, and the settings that control which schemas the Data API exposes.
  'schemas', (select jsonb_agg(nspname order by nspname) from pg_namespace
               where nspname not like 'pg_%' and nspname <> 'information_schema'),
  'authenticator_role_settings', (select to_jsonb(rolconfig) from pg_roles where rolname = 'authenticator'),
  -- 9. Limits that matter for the pooler and the test harness.
  'settings', (
    select jsonb_object_agg(name, setting || coalesce(' ' || unit, ''))
      from pg_settings
     where name in ('max_connections', 'statement_timeout', 'idle_in_transaction_session_timeout', 'TimeZone'))
)) as baseline;
