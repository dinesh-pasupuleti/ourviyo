-- Removes ONLY the synthetic accounts and data created by scripts/integration/run.mjs (emails zz-int-*@example.invalid).
-- Guarded: refuses to touch more than 10 users. One atomic statement.
-- Storage objects are NEVER deleted from SQL here (a direct delete from storage.objects would orphan the physical file).
-- Any photos object still present under a synthetic circle is queued (reason 'orphan') so the scheduled cleanup-storage worker
-- removes it through the Storage API. Queue rows are removed only when their object is already gone and no worker holds a lease.
do $c$
declare n int;
begin
  select count(*) into n from auth.users where email like 'zz-int-%@example.invalid';
  if n > 10 then raise exception 'cleanup refused: % synthetic users', n; end if;
  insert into public.storage_cleanup_queue (bucket, path, reason)
    select 'photos', o.name, 'orphan' from storage.objects o
     where o.bucket_id = 'photos' and split_part(o.name, '/', 1) in
       (select c.id::text from public.circles c where c.owner_id in (select id from auth.users where email like 'zz-int-%@example.invalid'))
    on conflict (bucket, path) do nothing;
  -- a synthetic row already waiting in backoff for an object that still exists becomes due now (never a dead or leased row)
  update public.storage_cleanup_queue q set next_attempt_at = least(q.next_attempt_at, pg_catalog.clock_timestamp())
   where q.dead_at is null and (q.claimed_until is null or q.claimed_until <= pg_catalog.clock_timestamp())
     and split_part(q.path, '/', 1) in
       (select c.id::text from public.circles c where c.owner_id in (select id from auth.users where email like 'zz-int-%@example.invalid'))
     and exists (select 1 from storage.objects o where o.bucket_id = q.bucket and o.name = q.path);
  delete from public.storage_cleanup_queue q
   where split_part(q.path, '/', 1) in
       (select c.id::text from public.circles c where c.owner_id in (select id from auth.users where email like 'zz-int-%@example.invalid'))
     and (q.claimed_until is null or q.claimed_until <= pg_catalog.clock_timestamp())
     and not exists (select 1 from storage.objects o where o.bucket_id = q.bucket and o.name = q.path);
  delete from public.circles where owner_id in (select id from auth.users where email like 'zz-int-%@example.invalid');
  delete from public.deletion_jobs where subject_id in (select id from auth.users where email like 'zz-int-%@example.invalid');
  delete from auth.users where email like 'zz-int-%@example.invalid';
end
$c$;
