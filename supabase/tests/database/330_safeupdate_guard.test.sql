-- Standing guard: every application function must survive `safeupdate`, which the Data API preloads (role authenticator) but direct SQL
-- sessions do not: an UPDATE or DELETE without its own WHERE clause fails there with SQLSTATE 21000. The extension cannot be loaded in a
-- test session, so the bodies are inspected: comments and every parenthesised part are removed first, so a subquery's WHERE never counts.
begin;

set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

create function pg_temp.zz_unfiltered(p_src text) returns integer language plpgsql as $f$
declare s text; prev text; n integer;
begin
  s := regexp_replace(regexp_replace(p_src, '--[^\n]*', '', 'g'), '/\*.*?\*/', '', 'g');
  loop prev := s; s := regexp_replace(s, '\([^()]*\)', ' ', 'g'); exit when s = prev; end loop;
  select count(*) into n from regexp_split_to_table(s, ';') as t(stmt)
   where stmt ~* '\m(update\s+(only\s+)?(public|private)\.\w+|delete\s+from\s+(only\s+)?(public|private)\.\w+)' and stmt !~* '\mwhere\M';
  return n;
end $f$;

select plan(4);

select is(pg_temp.zz_unfiltered('update public.t set a = (select b from public.u where c);'), 1, 'the check sees through a subquery WHERE');
select is(pg_temp.zz_unfiltered('delete from public.t where a; insert into public.t values (1) on conflict (a) do update set a = 2; select 1 from public.t for update;'),
          0, 'filtered writes, upserts and row locks are accepted');
select is((select coalesce(string_agg(n.nspname || '.' || p.proname, ', ' order by 1), 'none')
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'private') and pg_temp.zz_unfiltered(p.prosrc) > 0),
          'none', 'no application function updates or deletes without a WHERE clause');
select ok((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')) > 100,
          'the functions were actually inspected');

select * from finish();
rollback;
