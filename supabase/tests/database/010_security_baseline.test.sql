-- Security baseline test (PREPARED, NOT YET RUN).
-- Expected to PASS only after migration 20261128051500_harden_default_privileges_and_auto_rls
-- is applied; before that it is expected to fail and shows what the migration fixes.
-- Run with: supabase test db --remote=<ref>   (ourviyo-dev only)
-- Rolled back: every probe object and pgTAP itself vanish with the transaction.
begin;

-- Same role the migrations use, so new objects are owned and defaulted as a migration would make them.
set local role postgres;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(29);

-- ---- Default privileges -------------------------------------------------------------------
select is(
  (select count(*)
     from pg_default_acl d
     cross join lateral aclexplode(d.defaclacl) a
    where d.defaclrole = 'postgres'::regrole
      and d.defaclnamespace = 'public'::regnamespace
      and a.grantee in ('anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole)),
  0::bigint,
  '1 no default privileges are granted to anon, authenticated or service_role in public'
);

-- ---- Event triggers and their functions ---------------------------------------------------
select ok(
  exists (select 1 from pg_event_trigger where evtname = 'ensure_rls' and evtenabled = 'O'),
  '2 ensure_rls event trigger exists and is enabled'
);
select ok(
  exists (select 1 from pg_event_trigger where evtname = 'ensure_function_default_deny' and evtenabled = 'O'),
  '3 ensure_function_default_deny event trigger exists and is enabled'
);

select ok(
  (select p.prosecdef
          and pg_get_userbyid(p.proowner)::text = 'postgres'
          and exists (select 1 from unnest(p.proconfig) c where c in ('search_path=""', 'search_path='))
     from pg_proc p where p.oid = 'private.rls_auto_enable()'::regprocedure),
  '4 rls_auto_enable is security definer, owned by postgres, with an empty search_path'
);
select ok(
  (select p.prosecdef
          and pg_get_userbyid(p.proowner)::text = 'postgres'
          and exists (select 1 from unnest(p.proconfig) c where c in ('search_path=""', 'search_path='))
     from pg_proc p where p.oid = 'private.functions_default_deny()'::regprocedure),
  '5 functions_default_deny is security definer, owned by postgres, with an empty search_path'
);

select is(
  (select count(*) from pg_proc p
     cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where p.oid = 'private.rls_auto_enable()'::regprocedure
      and a.privilege_type = 'EXECUTE'
      and (a.grantee = 0 or a.grantee in ('anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole))),
  0::bigint,
  '6 nobody but the owner can execute rls_auto_enable (no PUBLIC, no Data API role)'
);
select is(
  (select count(*) from pg_proc p
     cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where p.oid = 'private.functions_default_deny()'::regprocedure
      and a.privilege_type = 'EXECUTE'
      and (a.grantee = 0 or a.grantee in ('anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole))),
  0::bigint,
  '7 nobody but the owner can execute functions_default_deny (no PUBLIC, no Data API role)'
);

-- Migration 34 decision: anon may USE private so the signed-out app can call public.registration_status() (global state only). It still
-- cannot CREATE there, holds no table privilege (030) and can execute exactly the functions allow-listed in 020.
select ok(has_schema_privilege('anon', 'private', 'usage') and not has_schema_privilege('anon', 'private', 'create'), '8 anon may use but not create in the private schema (registration status only)');
-- Migration 3 decision: authenticated may USE private (public RPC wrappers and RLS helpers call private definer
-- functions) but never CREATE in it; the executable functions are pinned by 020, the schema usage by 030.
select ok(has_schema_privilege('authenticated', 'private', 'usage') and not has_schema_privilege('authenticated', 'private', 'create'), '9 authenticated may use but not create in the private schema');

-- ---- Automatic RLS: behaviour --------------------------------------------------------------
create table public.zz_baseline_probe (id int);
select ok(
  (select relrowsecurity from pg_class where oid = 'public.zz_baseline_probe'::regclass),
  '10 a table created without ENABLE ROW LEVEL SECURITY has RLS enabled automatically'
);
select ok(not has_table_privilege('anon', 'public.zz_baseline_probe', 'select'),
  '11 anon has no privilege on a new public table');
select ok(not has_table_privilege('authenticated', 'public.zz_baseline_probe', 'select'),
  '12 authenticated has no privilege on a new public table');
select ok(not has_table_privilege('service_role', 'public.zz_baseline_probe', 'select'),
  '13 service_role has no automatic privilege on a new public table');
select is(
  (select pg_get_userbyid(relowner)::text from pg_class where oid = 'public.zz_baseline_probe'::regclass),
  'postgres',
  '14 a table created by the migration role is owned by postgres, not by the temporary login role'
);

create table private.zz_baseline_probe (id int);
select ok(
  (select relrowsecurity from pg_class where oid = 'private.zz_baseline_probe'::regclass),
  '15 a new private table also gets RLS automatically'
);

-- Quoting: awkward identifiers must not break or escape the generated ALTER TABLE.
create table public."zz Weird ""Name;drop" (id int);
select ok(
  (select relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relname = 'zz Weird "Name;drop'),
  '16 a table with spaces, a quote and a semicolon in its name gets RLS'
);
create table public."ZZ_Mixed" (id int);
select ok(
  (select relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relname = 'ZZ_Mixed'),
  '17 a mixed-case table name gets RLS'
);

-- Coverage of every table-creating command.
create table public.zz_ctas as select 1 as id;
select ok(
  (select relrowsecurity from pg_class where oid = 'public.zz_ctas'::regclass),
  '18 CREATE TABLE AS gets RLS'
);
select 1 as id into public.zz_into;
select ok(
  (select relrowsecurity from pg_class where oid = 'public.zz_into'::regclass),
  '19 SELECT INTO gets RLS'
);
create table public.zz_part (id int) partition by range (id);
create table public.zz_part_1 partition of public.zz_part for values from (0) to (10);
select ok(
  (select relrowsecurity from pg_class where oid = 'public.zz_part'::regclass),
  '20 a partitioned table gets RLS'
);
select ok(
  (select relrowsecurity from pg_class where oid = 'public.zz_part_1'::regclass),
  '21 a partition gets RLS'
);

-- Schema restriction: other schemas and temporary tables are left alone.
create schema zz_other;
create table zz_other.t (id int);
select ok(
  not (select relrowsecurity from pg_class where oid = 'zz_other.t'::regclass),
  '22 a table in another schema is not touched by the trigger'
);
create temp table zz_temp (id int);
select ok(
  not (select relrowsecurity from pg_class where oid = 'pg_temp.zz_temp'::regclass),
  '23 a temporary table is not touched by the trigger'
);

-- ---- Function default-deny (PUBLIC execute) ------------------------------------------------
create function public.zz_fn() returns int language sql as 'select 1';
select is(
  (select count(*) from pg_proc p
     cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where p.oid = 'public.zz_fn()'::regprocedure
      and a.privilege_type = 'EXECUTE'
      and (a.grantee = 0 or a.grantee in ('anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole))),
  0::bigint,
  '24 a new public function is executable by neither PUBLIC nor any Data API role'
);

grant execute on function public.zz_fn() to authenticated;
select ok(has_function_privilege('authenticated', 'public.zz_fn()', 'execute'),
  '25 an explicit grant to authenticated works');
select ok(not has_function_privilege('anon', 'public.zz_fn()', 'execute'),
  '26 anon still cannot execute it (nothing leaks through PUBLIC)');

create function private.zz_fn2() returns int language sql as 'select 1';
select is(
  (select count(*) from pg_proc p
     cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where p.oid = 'private.zz_fn2()'::regprocedure
      and a.privilege_type = 'EXECUTE'
      and (a.grantee = 0 or a.grantee in ('anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole))),
  0::bigint,
  '27 a new private function is executable by neither PUBLIC nor any Data API role'
);

-- Extension and managed functions are not disrupted: pgTAP (created above in `extensions`) keeps
-- its normal defaults, so tests that impersonate other roles still work.
select ok(has_function_privilege('anon', 'extensions.ok(boolean, text)', 'execute'),
  '28 extension functions keep their default execute privileges');

-- Replacing a function resets its privileges, so every migration that replaces one must re-grant.
create or replace function public.zz_fn() returns int language sql as 'select 2';
select ok(not has_function_privilege('authenticated', 'public.zz_fn()', 'execute'),
  '29 CREATE OR REPLACE FUNCTION re-applies default-deny (privileges must be re-granted by the migration)');

select * from finish();
rollback;
