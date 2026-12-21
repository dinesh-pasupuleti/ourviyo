-- "When can I start?" for a member who joined a circle after its day was already frozen (release fix of 22 December 2026).
-- A joiner's first_eligible_date is the next unfrozen date (docs/ARCHITECTURE.md), so until then Today has no section for that circle and the
-- member saw only "There are no moments to show right now". This returns, for the CALLER's current memberships that have not opened yet, the
-- first eligible date and the instant the first section opens: that date at app_config.active_day_start in the caller's own time zone.
-- Own rows only (auth.uid(), never a supplied user), current membership only, circles that are not deleted. No data is changed.
-- Rollback: supabase/rollback/20261222110000_waiting_circles.sql
set local role postgres;

create function private.get_waiting_circles_core(p_uid uuid, p_as_of timestamptz)
returns table (circle_id uuid, first_eligible_date date, opens_at timestamptz, server_now timestamptz)
language sql stable security definer set search_path = ''
as $$
  select m.circle_id, m.first_eligible_date, w.t, p_as_of
    from public.circle_memberships m
    join public.circles c on c.id = m.circle_id and c.deleted_at is null
    join public.profiles p on p.id = m.user_id
    cross join (select a.active_day_start from public.app_config a) cfg
    cross join lateral (select ((m.first_eligible_date + cfg.active_day_start) at time zone p.timezone) as t) w
   where p_uid is not null and m.user_id = p_uid and m.left_at is null and w.t > p_as_of
   order by w.t, m.circle_id $$;

create function private.api_get_waiting_circles()
returns table (circle_id uuid, first_eligible_date date, opens_at timestamptz, server_now timestamptz)
language sql stable security definer set search_path = ''
as $$ select * from private.get_waiting_circles_core((select auth.uid()), pg_catalog.clock_timestamp()) $$;

create function public.get_waiting_circles()
returns table (circle_id uuid, first_eligible_date date, opens_at timestamptz, server_now timestamptz)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_get_waiting_circles() $$;

alter function private.get_waiting_circles_core(uuid, timestamptz) owner to postgres;
alter function private.api_get_waiting_circles() owner to postgres;
revoke all on function private.get_waiting_circles_core(uuid, timestamptz), private.api_get_waiting_circles(), public.get_waiting_circles()
  from public, anon, authenticated, service_role;
grant execute on function private.api_get_waiting_circles(), public.get_waiting_circles() to authenticated;
