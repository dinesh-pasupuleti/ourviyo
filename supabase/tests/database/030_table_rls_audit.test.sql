-- Standing guard: authorization audit of every application table (PREPARED, NOT YET RUN).
-- Applies to schemas `public` and `private`; extension-owned and Supabase-managed objects are
-- excluded. Run with: supabase test db --remote=<ref>   (ourviyo-dev only). Rolled back.
--
-- Explicit RLS and explicit grants remain mandatory in every table migration; the automatic-RLS
-- trigger is only a backstop, and this audit fails if either is missing.
begin;

set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

create temp table zz_allowed_private_usage (role_name text not null) on commit drop;
-- Migration 3: `authenticated` may USE schema private (never anon), because public RPC wrappers (invoker) and RLS
-- helper predicates call private definer functions. private is not exposed by the Data API; the executable
-- functions are pinned by the allow-list in 020 and no table in private is granted (test below).
insert into zz_allowed_private_usage values ('authenticated');
-- Migration 34: `anon` may USE schema private only so the signed-out app can call public.registration_status() (global state, no
-- per-address data). It holds no table privilege and no other function grant (audited in 020).
insert into zz_allowed_private_usage values ('anon');

select plan(6);

select is_empty(
  $q$
  select n.nspname || '.' || c.relname as table_without_rls
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r', 'p')
     and n.nspname in ('public', 'private')
     and not c.relrowsecurity
     and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
  $q$,
  'every application table has RLS enabled'
);

select is_empty(
  $q$
  select n.nspname || '.' || c.relname as table_writable_by_anon
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r', 'p')
     and n.nspname in ('public', 'private')
     and has_table_privilege('anon', c.oid, 'insert, update, delete, truncate')
  $q$,
  'anon can never write to an application table'
);

select is_empty(
  $q$
  select n.nspname || '.' || c.relname as granted_table_without_policy
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r', 'p')
     and n.nspname in ('public', 'private')
     and (has_table_privilege('anon', c.oid, 'select, insert, update, delete')
          or has_table_privilege('authenticated', c.oid, 'select, insert, update, delete'))
     and not exists (select 1 from pg_policy p where p.polrelid = c.oid)
  $q$,
  'a table granted to anon or authenticated has at least one RLS policy'
);

select is_empty(
  $q$
  select n.nspname || '.' || c.relname as private_table_exposed
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where c.relkind in ('r', 'p')
     and n.nspname = 'private'
     and (has_table_privilege('anon', c.oid, 'select, insert, update, delete')
          or has_table_privilege('authenticated', c.oid, 'select, insert, update, delete'))
  $q$,
  'tables in the private schema are not granted to anon or authenticated'
);

select is_empty(
  $q$
  select r.role_name as role_with_unlisted_private_usage
    from (values ('anon'), ('authenticated')) as r(role_name)
   where has_schema_privilege(r.role_name, 'private', 'usage')
     and not exists (select 1 from zz_allowed_private_usage z where z.role_name = r.role_name)
  $q$,
  'only allow-listed roles can use the private schema'
);

select is_empty(
  $q$
  select n.nspname || '.' || c.relname as unsafe_view
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('public', 'private')
     and (c.relkind = 'm'
          or (c.relkind = 'v' and not coalesce(c.reloptions, '{}'::text[]) @> array['security_invoker=true']))
     and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')
  $q$,
  'no materialized views, and every view is security_invoker'
);

select * from finish();
rollback;
