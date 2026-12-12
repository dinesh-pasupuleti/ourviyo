-- Migration 25 (Phase 5, security re-review S1): the bookkeeping updates of migration 24 still WAITED (up to lock_timeout) while the tick held
-- the locks of every story already processed, so a deadlock with a user transaction was theoretically possible and would still roll the batch
-- back. They now never wait: the row is locked with SKIP LOCKED first and the update runs only if the lock was obtained; a busy story keeps
-- its state and is retried on the next tick. (Replaces migration 24's bodies; 24 stays applied.)
-- In migration 22 the attempts/locked_until updates of the exception handlers (and of the 'skipped' branch) ran OUTSIDE the inner
-- block and waited under lock_timeout; if that story row was locked again, 55P03 escaped the worker and the tick's outer handler rolled
-- back every story already finalized or regenerated in the batch (redone next tick, but up to 100 stories of work wasted). Each of
-- those updates now has its own handler: a busy story simply keeps its previous state and is retried on the next tick.
-- Accepted and documented instead of fixed (review L12): a manifest withheld by get_story because it disagrees with the visible
-- photos cannot arise from any known path (every deletion path marks the story stale); no new alarm is added.
set local role postgres;

create or replace function private.finalize_due_stories(p_as_of timestamptz default pg_catalog.clock_timestamp(), p_limit integer default 100) returns jsonb
language plpgsql security definer set search_path = '' set lock_timeout = '2s'
as $$
declare r record; v_res text; v_fin integer := 0; v_empty integer := 0; v_fail integer := 0; v_t0 timestamptz := pg_catalog.clock_timestamp();
begin
  for r in select s.id, s.attempts from public.daily_stories s
            where s.status = 'open' and s.finalize_after <= p_as_of and (s.locked_until is null or s.locked_until <= p_as_of)
            order by s.finalize_after, s.id limit greatest(1, least(p_limit, 100)) loop
    exit when pg_catalog.clock_timestamp() - v_t0 > interval '10 seconds';   -- time budget: the tick holds circle locks
    begin
      v_res := private.finalize_story_core(r.id, p_as_of);
      if v_res = 'finalized' then v_fin := v_fin + 1; elsif v_res = 'empty' then v_empty := v_empty + 1;
      elsif v_res = 'skipped' then
        begin
          perform 1 from public.daily_stories x where x.id = r.id for update skip locked;
          if found then update public.daily_stories s set locked_until = p_as_of + interval '30 minutes' where s.id = r.id; end if;   -- deleted circle: purge cascades
        exception when lock_not_available or deadlock_detected then null; end;
      end if;
    exception
      when lock_not_available then null;                                                            -- busy: retried on the next tick
      when others then
        v_fail := v_fail + 1;
        begin
          perform 1 from public.daily_stories x where x.id = r.id for update skip locked;
          if found then
            update public.daily_stories s
               set attempts = s.attempts + 1, last_error = sqlstate,
                   locked_until = p_as_of + pg_catalog.make_interval(mins => least(30, (2 ^ least(s.attempts, 5))::integer))
             where s.id = r.id;
          end if;
        exception when lock_not_available or deadlock_detected then null; end;                      -- the story keeps its state; next tick retries
    end;
  end loop;
  return pg_catalog.jsonb_build_object('finalized', v_fin, 'empty', v_empty, 'failed', v_fail);
end $$;

create or replace function private.regenerate_stale_stories(p_as_of timestamptz default pg_catalog.clock_timestamp(), p_limit integer default 100) returns jsonb
language plpgsql security definer set search_path = '' set lock_timeout = '2s'
as $$
declare r record; v_res text; v_regen integer := 0; v_empty integer := 0; v_fail integer := 0; v_t0 timestamptz := pg_catalog.clock_timestamp();
begin
  for r in select s.id from public.daily_stories s
            where s.status = 'finalized' and s.manifest_stale_at is not null and (s.locked_until is null or s.locked_until <= p_as_of)
            order by s.manifest_stale_at, s.id limit greatest(1, least(p_limit, 100)) loop
    exit when pg_catalog.clock_timestamp() - v_t0 > interval '10 seconds';   -- time budget
    begin
      v_res := private.regenerate_story_core(r.id, p_as_of);
      if v_res = 'regenerated' then v_regen := v_regen + 1; elsif v_res = 'empty' then v_empty := v_empty + 1;
      elsif v_res = 'skipped' then
        begin
          perform 1 from public.daily_stories x where x.id = r.id for update skip locked;
          if found then update public.daily_stories s set locked_until = p_as_of + interval '30 minutes' where s.id = r.id; end if;
        exception when lock_not_available or deadlock_detected then null; end;
      end if;
    exception
      when lock_not_available then null;                                                            -- busy: retried on the next tick
      when others then
        v_fail := v_fail + 1;
        begin
          perform 1 from public.daily_stories x where x.id = r.id for update skip locked;
          if found then
            update public.daily_stories s
               set attempts = s.attempts + 1, last_error = sqlstate,
                   locked_until = p_as_of + pg_catalog.make_interval(mins => least(30, (2 ^ least(s.attempts, 5))::integer))
             where s.id = r.id;
          end if;
        exception when lock_not_available or deadlock_detected then null; end;
    end;
  end loop;
  return pg_catalog.jsonb_build_object('regenerated', v_regen, 'empty', v_empty, 'failed', v_fail);
end $$;

revoke all on function private.finalize_due_stories(timestamptz, integer), private.regenerate_stale_stories(timestamptz, integer)
  from public, anon, authenticated, service_role;
