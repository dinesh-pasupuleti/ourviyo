-- Migration 16 (Phase 4): image access lockdown. docs/PHASE4_PLAN.md sections 0 and 0.1.
-- The `photos` bucket keeps ONLY the client INSERT policy (pending, own path, unexpired, window open, current member).
-- Clients get no Storage SELECT, UPDATE or DELETE path: no direct download, no listing, no createSignedUrl(s).
-- Reads happen only in the `sign-images` Edge Function, which first calls public.authorize_image_access() with the
-- CALLER's JWT (so the database derives auth.uid()) and only then signs the returned, server-derived paths with its
-- service credential for a fixed 300 s. Phase 4 authorizes only the caller's own READY posts; Phase 5 extends this
-- function with finalized-story, per-viewer reveal rules. A revocation between authorization and signing can still
-- yield a URL valid for at most 300 s (documented in ARCHITECTURE section 5).
-- Rate limit: atomic per-user counter per minute. The function RAISES 'rate_limited' (P0001) when the cap is passed;
-- a raise rolls back its own increment, so the counter parks at the cap and every further call in that minute is
-- still rejected (see the report: rejected calls are not persisted as extra increments).
set local role postgres;

-- ===== 1. drop every client SELECT, UPDATE and DELETE path on bucket photos ================================================
do $$
declare r record;
begin
  for r in select p.policyname from pg_catalog.pg_policies p
            where p.schemaname = 'storage' and p.tablename = 'objects' and p.cmd in ('SELECT', 'UPDATE', 'DELETE', 'ALL')
              and (p.policyname like 'photos\_%' or coalesce(p.qual, '') || coalesce(p.with_check, '') like '%photos%') loop
    execute pg_catalog.format('drop policy %I on storage.objects', r.policyname);
  end loop;
end $$;
drop policy if exists photos_read on storage.objects;
drop policy if exists photos_update on storage.objects;
drop function private.can_read_photo(text);

-- ===== 2. per-user rate limit (one row per user and minute; purged by cleanup_job_history) ===================================
create table public.image_access_rate (
  user_id uuid not null references public.profiles (id) on delete cascade,
  window_start timestamptz not null,
  calls integer not null default 0,
  primary key (user_id, window_start)
);
create index image_access_rate_window_idx on public.image_access_rate (window_start);
alter table public.image_access_rate enable row level security;
revoke all on table public.image_access_rate from public, anon, authenticated, service_role;   -- definer functions only; no client access

-- ===== 3. authorization core =============================================================================================
-- Explicit user and instant (tests, and Phase 5 reuse); executable by no client role.
create function private.authorize_image_access_core(p_uid uuid, p_as_of timestamptz, p_post_ids uuid[], p_variant text)
returns table (post_id uuid, path text)
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '15s'
as $$
declare
  v_now timestamptz := coalesce(p_as_of, pg_catalog.clock_timestamp());
  v_win timestamptz := pg_catalog.date_trunc('minute', coalesce(p_as_of, pg_catalog.clock_timestamp()));
  v_calls integer;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  -- a still-valid token of an account being deleted (or already deleted) gets nothing
  if not exists (select 1 from public.profiles p where p.id = p_uid and p.deletion_requested_at is null) then
    raise exception 'not_authorized' using errcode = '42501';
  end if;
  -- the limit is checked first, before any input is looked at
  insert into public.image_access_rate as r (user_id, window_start, calls) values (p_uid, v_win, 1)
    on conflict (user_id, window_start) do update set calls = r.calls + 1
    returning r.calls into v_calls;
  if v_calls > 60 then raise exception 'rate_limited' using errcode = 'P0001'; end if;

  if p_variant is null or p_variant not in ('display', 'thumb') then raise exception 'invalid_variant' using errcode = '22023'; end if;
  if p_post_ids is null or pg_catalog.cardinality(p_post_ids) > 50 then raise exception 'invalid_request' using errcode = '22023'; end if;

  -- ready posts only (never pending, expired or deleted/replaced); the caller's own; circle alive and account active
  -- (the author-accessible predicate with an explicit user). Former and removed members keep their own retained posts.
  return query
    select d.id, case when p_variant = 'display' then d.display_path else d.thumb_path end
      from public.daily_posts d
      join public.circles c on c.id = d.circle_id and c.deleted_at is null
      join public.profiles pr on pr.id = d.user_id and pr.deletion_requested_at is null
     where d.id in (select distinct u.id from pg_catalog.unnest(p_post_ids) as u(id) where u.id is not null)
       and d.user_id = p_uid
       and d.status = 'ready'
       and (case when p_variant = 'display' then d.display_path else d.thumb_path end) is not null
     order by d.id;
end $$;

create function private.api_authorize_image_access(p_post_ids uuid[], p_variant text)
returns table (post_id uuid, path text)
language sql security definer set search_path = ''
as $$ select * from private.authorize_image_access_core((select auth.uid()), null, p_post_ids, p_variant) $$;

create function public.authorize_image_access(p_post_ids uuid[], p_variant text)
returns table (post_id uuid, path text)
language sql volatile security invoker set search_path = ''
as $$ select * from private.api_authorize_image_access(p_post_ids, p_variant) $$;

-- ===== 4. rate-limit purge in the existing history cleanup (body of migration 12 plus one delete) ===========================
create or replace function private.cleanup_job_history(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns integer
language plpgsql security definer set search_path = ''
as $$
declare v_n integer := 0; v_m integer;
begin
  delete from cron.job_run_details r where coalesce(r.end_time, r.start_time) < p_as_of - interval '7 days';
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  delete from public.invite_attempts a where a.attempted_at < p_as_of - interval '7 days';
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  delete from public.deletion_jobs d where d.status = 'done' and d.finished_at < p_as_of - interval '30 days';
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  delete from public.job_runs j where j.started_at < p_as_of - interval '30 days';
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  delete from public.ownership_transfer_requests t where t.status <> 'pending' and t.resolved_at < p_as_of - interval '30 days';
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  delete from public.image_access_rate q where q.window_start < p_as_of - interval '1 day';
  get diagnostics v_m = row_count; v_n := v_n + v_m;
  return v_n;
end $$;

-- ===== 5. grants (re-applied after every create: the default-deny event trigger resets them) ===============================
revoke all on function
  private.authorize_image_access_core(uuid, timestamptz, uuid[], text), private.api_authorize_image_access(uuid[], text),
  public.authorize_image_access(uuid[], text), private.cleanup_job_history(timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function private.api_authorize_image_access(uuid[], text), public.authorize_image_access(uuid[], text) to authenticated;
