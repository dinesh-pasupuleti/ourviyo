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
