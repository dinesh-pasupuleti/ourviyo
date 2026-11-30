-- Remote pgTAP smoke test (PREPARED, NOT YET RUN).
-- Run with: supabase test db --remote   (linked ourviyo-dev only)
-- Everything happens inside one transaction that is rolled back, so nothing persists,
-- including the pgTAP extension itself.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(4);

select ok(true, 'pgTAP executes against the linked project');
select has_schema('public', 'public schema exists');
select ok(
  current_setting('server_version_num')::int >= 170000,
  'Postgres 17 or later'
);
select ok(
  (select count(*) from pg_extension where extname = 'pgtap') = 1,
  'pgTAP was created inside this transaction only'
);

select * from finish();
rollback;
