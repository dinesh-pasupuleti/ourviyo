-- Removes ONLY the synthetic accounts and data created by scripts/integration/run.mjs (emails zz-int-*@example.invalid).
-- Guarded: refuses to touch more than 10 users. One atomic statement.
do $c$
declare n int;
begin
  select count(*) into n from auth.users where email like 'zz-int-%@example.invalid';
  if n > 10 then raise exception 'cleanup refused: % synthetic users', n; end if;
  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.objects where bucket_id = 'photos' and split_part(name, '/', 1) in
    (select c.id::text from public.circles c where c.owner_id in (select id from auth.users where email like 'zz-int-%@example.invalid'));
  delete from public.storage_cleanup_queue where split_part(path, '/', 1) in
    (select c.id::text from public.circles c where c.owner_id in (select id from auth.users where email like 'zz-int-%@example.invalid'));
  delete from public.circles where owner_id in (select id from auth.users where email like 'zz-int-%@example.invalid');
  delete from public.deletion_jobs where subject_id in (select id from auth.users where email like 'zz-int-%@example.invalid');
  delete from auth.users where email like 'zz-int-%@example.invalid';
end
$c$;
