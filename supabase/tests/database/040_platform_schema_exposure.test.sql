-- Standing guard: exact, reviewed exposure of Supabase-managed schemas to client roles
-- (PREPARED, NOT YET RUN). Run with: supabase test db --remote=<ref>   (ourviyo-dev only). Rolled back.
--
-- WHY THESE EXCEPTIONS EXIST (reviewed 2026-11-30; evidence in docs/DEV_ENVIRONMENT.md section 9)
--   * pg_net 0.20.4's own install script (sql/pg_net.sql, v0.20.4) runs
--       grant usage on schema net to PUBLIC;
--       grant all on all sequences in schema net to PUBLIC;
--       grant all on all tables in schema net to PUBLIC;
--     with no row level security and no policies, so every role, including anon and authenticated,
--     holds all privileges on net.http_request_queue and net._http_response.
--   * Supabase's managed event trigger `issue_pg_net_access` additionally grants USAGE on schema net to
--     anon, authenticated, service_role, postgres and supabase_functions_admin on every CREATE EXTENSION.
--   * pg_net leaves its 12 functions at the default (EXECUTE for PUBLIC). The managed trigger's
--     SECURITY DEFINER / REVOKE / GRANT block applies only to pg_net 0.11.0 and earlier.
--   * pg_cron grants SELECT on cron.job and SELECT, DELETE on cron.job_run_details to PUBLIC, with row level
--     security limiting rows to the current user, but anon and authenticated have no USAGE on schema cron,
--     so none of it is reachable.
--   * The schema and the extension objects are owned by `supabase_admin` and `postgres` holds no grant option,
--     so the migration role cannot change any of this (a rehearsed revoke changed nothing). Ourviyo does not
--     override that ownership or escalate privileges.
-- WHAT KEEPS THIS SAFE (compensating controls):
--   * The Data API exposes only the `public` and `graphql_public` schemas, so PostgREST cannot reach net, cron,
--     vault or private. A client role could only use `net` through SQL it is able to execute, so no
--     client-callable function may build SQL from caller input.
--   * pg_net request headers carry only a purpose-limited scheduler token, never a service or secret key,
--     because queued headers sit in a table every role can read; responses kept there must hold nothing sensitive.
--   * GraphQL is not installed (pg_graphql is absent); tests 8 to 10 fail if that changes, so the exposure
--     is reassessed (pg_graphql reflects schemas on the API search path and is off by default for introspection).
--
-- Anything NOT in the exact lists below fails this test and needs a reviewed change to this file.
begin;

set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(11);

-- 1. Schema privileges (USAGE and CREATE) held by client roles on platform and private schemas: exact set.
select is(
  (select coalesce(array_agg(x.k order by x.k), '{}'::text[])
     from (select r.role_name || '->' || s.nspname || ':' || p.priv as k
             from (values ('anon'), ('authenticated')) r(role_name)
             cross join pg_namespace s
             cross join unnest(array['USAGE', 'CREATE']) as p(priv)
            where s.nspname in ('cron', 'net', 'vault')
              and has_schema_privilege(r.role_name, s.oid, p.priv)) x),
  array['anon->net:USAGE', 'authenticated->net:USAGE'],
  '1 client roles hold exactly USAGE on net and nothing else on cron, net or vault (private is audited by 020 and 030)'
);

-- 2. Functions reachable (schema USAGE and EXECUTE) by each client role: exact role and full signature.
select is(
  (select coalesce(array_agg(x.k order by x.k), '{}'::text[])
     from (select r.role_name || '|' || p.oid::regprocedure::text as k
             from pg_proc p
             join pg_namespace s on s.oid = p.pronamespace
             cross join (values ('anon'), ('authenticated')) r(role_name)
            where s.nspname in ('cron', 'net', 'vault')
              and has_schema_privilege(r.role_name, s.oid, 'usage')
              and has_function_privilege(r.role_name, p.oid, 'execute')) x),
  (select array_agg(r.role_name || '|' || f.sig order by r.role_name || '|' || f.sig)
     from (values ('anon'), ('authenticated')) r(role_name)
     cross join (values
       ('net._await_response(bigint)'),
       ('net._encode_url_with_params_array(text,text[])'),
       ('net._http_collect_response(bigint,boolean)'),
       ('net._urlencode_string(character varying)'),
       ('net.check_worker_is_up()'),
       ('net.http_collect_response(bigint,boolean)'),
       ('net.http_delete(text,jsonb,jsonb,integer,jsonb)'),
       ('net.http_get(text,jsonb,jsonb,integer)'),
       ('net.http_post(text,jsonb,jsonb,jsonb,integer)'),
       ('net.wait_until_running()'),
       ('net.wake()'),
       ('net.worker_restart()')) f(sig)),
  '2 the reachable functions are exactly the 12 pg_net 0.20.4 signatures, for each of the two roles'
);

-- 3. Object-level table privileges held by client roles in platform and private schemas: exact role, table
--    and individual privilege (a change to any single privilege fails this test).
select is(
  (select coalesce(array_agg(x.k order by x.k), '{}'::text[])
     from (select r.role_name || '|' || s.nspname || '.' || c.relname || '|' || pr.priv as k
             from (values ('anon'), ('authenticated')) r(role_name)
             cross join pg_class c
             join pg_namespace s on s.oid = c.relnamespace
             cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) as pr(priv)
            where s.nspname in ('cron', 'net', 'vault', 'private')
              and c.relkind in ('r', 'p', 'v', 'm', 'f')
              and has_table_privilege(r.role_name, c.oid, pr.priv)) x),
  (select array_agg(r.role_name || '|' || e.rel || '|' || e.priv order by r.role_name || '|' || e.rel || '|' || e.priv)
     from (values ('anon'), ('authenticated')) r(role_name)
     cross join (values
       ('cron.job', 'SELECT'),
       ('cron.job_run_details', 'SELECT'), ('cron.job_run_details', 'DELETE'),
       ('net._http_response', 'SELECT'), ('net._http_response', 'INSERT'), ('net._http_response', 'UPDATE'),
       ('net._http_response', 'DELETE'), ('net._http_response', 'TRUNCATE'), ('net._http_response', 'REFERENCES'),
       ('net._http_response', 'TRIGGER'), ('net._http_response', 'MAINTAIN'),
       ('net.http_request_queue', 'SELECT'), ('net.http_request_queue', 'INSERT'), ('net.http_request_queue', 'UPDATE'),
       ('net.http_request_queue', 'DELETE'), ('net.http_request_queue', 'TRUNCATE'), ('net.http_request_queue', 'REFERENCES'),
       ('net.http_request_queue', 'TRIGGER'), ('net.http_request_queue', 'MAINTAIN')) e(rel, priv)),
  '3 client table privileges are exactly the reviewed set per role, table and privilege (nothing in vault or private)'
);

-- 4. Of those privileges, the ones that are reachable (schema USAGE and the privilege): only the two net tables.
select is(
  (select coalesce(array_agg(x.k order by x.k), '{}'::text[])
     from (select r.role_name || '|' || s.nspname || '.' || c.relname || '|' || pr.priv as k
             from (values ('anon'), ('authenticated')) r(role_name)
             cross join pg_class c
             join pg_namespace s on s.oid = c.relnamespace
             cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN']) as pr(priv)
            where s.nspname in ('cron', 'net', 'vault', 'private')
              and c.relkind in ('r', 'p', 'v', 'm', 'f')
              and has_schema_privilege(r.role_name, s.oid, 'usage')
              and has_table_privilege(r.role_name, c.oid, pr.priv)) x),
  (select array_agg(r.role_name || '|' || e.rel || '|' || e.priv order by r.role_name || '|' || e.rel || '|' || e.priv)
     from (values ('anon'), ('authenticated')) r(role_name)
     cross join (values
       ('net._http_response', 'SELECT'), ('net._http_response', 'INSERT'), ('net._http_response', 'UPDATE'),
       ('net._http_response', 'DELETE'), ('net._http_response', 'TRUNCATE'), ('net._http_response', 'REFERENCES'),
       ('net._http_response', 'TRIGGER'), ('net._http_response', 'MAINTAIN'),
       ('net.http_request_queue', 'SELECT'), ('net.http_request_queue', 'INSERT'), ('net.http_request_queue', 'UPDATE'),
       ('net.http_request_queue', 'DELETE'), ('net.http_request_queue', 'TRUNCATE'), ('net.http_request_queue', 'REFERENCES'),
       ('net.http_request_queue', 'TRIGGER'), ('net.http_request_queue', 'MAINTAIN')) e(rel, priv)),
  '4 the reachable table privileges are exactly those on net._http_response and net.http_request_queue'
);

-- 5. No column-level privileges anywhere in these schemas (they would bypass the table-level lists above).
select is_empty(
  $q$
  select s.nspname || '.' || c.relname || '.' || a.attname as column_with_own_grants
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid
    join pg_namespace s on s.oid = c.relnamespace
   where s.nspname in ('cron', 'net', 'vault', 'private')
     and a.attnum > 0 and not a.attisdropped and a.attacl is not null
  $q$,
  '5 no column in cron, net, vault or private carries its own privileges'
);

-- 6. Sequences, object level: the exact privileges client roles hold. pg_cron leaves SELECT to PUBLIC on its two
--    sequences (unreachable without USAGE on cron); pg_net grants ALL (USAGE, SELECT, UPDATE) to PUBLIC.
select is(
  (select coalesce(array_agg(x.k order by x.k), '{}'::text[])
     from (select r.role_name || '|' || s.nspname || '.' || c.relname || '|' || pr.priv as k
             from (values ('anon'), ('authenticated')) r(role_name)
             cross join pg_class c
             join pg_namespace s on s.oid = c.relnamespace
             cross join unnest(array['USAGE', 'SELECT', 'UPDATE']) as pr(priv)
            where s.nspname in ('cron', 'net', 'vault', 'private') and c.relkind = 'S'
              and has_sequence_privilege(r.role_name, c.oid, pr.priv)) x),
  (select array_agg(r.role_name || '|' || e.rel || '|' || e.priv order by r.role_name || '|' || e.rel || '|' || e.priv)
     from (values ('anon'), ('authenticated')) r(role_name)
     cross join (values
       ('cron.jobid_seq', 'SELECT'),
       ('cron.runid_seq', 'SELECT'),
       ('net.http_request_queue_id_seq', 'USAGE'),
       ('net.http_request_queue_id_seq', 'SELECT'),
       ('net.http_request_queue_id_seq', 'UPDATE')) e(rel, priv)),
  '6 client sequence privileges are exactly the reviewed set (cron: SELECT only; net: USAGE, SELECT, UPDATE)'
);

-- 7. Sequences, reachable (schema USAGE and the privilege): only the net sequence.
select is(
  (select coalesce(array_agg(x.k order by x.k), '{}'::text[])
     from (select r.role_name || '|' || s.nspname || '.' || c.relname || '|' || pr.priv as k
             from (values ('anon'), ('authenticated')) r(role_name)
             cross join pg_class c
             join pg_namespace s on s.oid = c.relnamespace
             cross join unnest(array['USAGE', 'SELECT', 'UPDATE']) as pr(priv)
            where s.nspname in ('cron', 'net', 'vault', 'private') and c.relkind = 'S'
              and has_schema_privilege(r.role_name, s.oid, 'usage')
              and has_sequence_privilege(r.role_name, c.oid, pr.priv)) x),
  (select array_agg(r.role_name || '|net.http_request_queue_id_seq|' || e.priv order by r.role_name || '|net.http_request_queue_id_seq|' || e.priv)
     from (values ('anon'), ('authenticated')) r(role_name)
     cross join (values ('USAGE'), ('SELECT'), ('UPDATE')) e(priv)),
  '7 the only reachable sequence is net.http_request_queue_id_seq'
);

-- 8 to 10. GraphQL is not installed, so the Data API's GraphQL endpoint is inert. Introspection is off by default in
-- pg_graphql, so "no types returned" would prove nothing; instead assert the exact, valid error response that
-- Supabase's placeholder returns when the extension is absent. If pg_graphql is ever installed, these fail and
-- the GraphQL exposure must be reassessed (schemas on the API search path, introspection, grants).
select is(
  (select count(*) from pg_extension where extname = 'pg_graphql'),
  0::bigint,
  '8 pg_graphql is not installed'
);

set local role anon;
do $q$
begin
  perform set_config('zz.gql_anon',
    graphql_public.graphql(query => '{ __typename }')::text, true);
end
$q$;
reset role;
set local role authenticated;
do $q$
begin
  perform set_config('zz.gql_auth',
    graphql_public.graphql(query => '{ __typename }')::text, true);
end
$q$;
reset role;
set local role postgres;

select is(
  (current_setting('zz.gql_anon')::jsonb ->> 'data') is null
    and (current_setting('zz.gql_anon')::jsonb #>> '{errors,0,message}') = 'pg_graphql extension is not enabled.',
  true,
  '9 as anon the GraphQL endpoint returns the valid "pg_graphql extension is not enabled." error and no data'
);
select is(
  (current_setting('zz.gql_auth')::jsonb ->> 'data') is null
    and (current_setting('zz.gql_auth')::jsonb #>> '{errors,0,message}') = 'pg_graphql extension is not enabled.',
  true,
  '10 as authenticated the GraphQL endpoint returns the valid "pg_graphql extension is not enabled." error and no data'
);

-- 11. Platform roles keep working (postgres runs the scheduler, service_role serves Edge Functions).
select ok(
  has_schema_privilege('postgres', 'net', 'usage') and has_schema_privilege('service_role', 'net', 'usage')
  and has_schema_privilege('postgres', 'cron', 'usage'),
  '11 postgres and service_role keep USAGE on net, and postgres keeps USAGE on cron'
);

select * from finish();
rollback;
