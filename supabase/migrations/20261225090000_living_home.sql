-- Living Home (owner request of 24 December 2026): the two reads the redesigned Home needs.
--   get_circle_participation(circle, date): who of the circle's people has shared on a day (D6: members may see WHICH friends contributed; never what).
--     A person hidden from the viewer by a block (either direction) stays on the list, as in member lists, but never shows as posted. Excludes people being deleted and people not yet eligible that day. The caller must be eligible on that day (no earlier dates for late joiners or rejoiners).
--   get_circle_milestones(): per current circle, how many photos of revealed memories the viewer may see, and when the circle was created.
-- Read only; no new table. Rollback: supabase/rollback/20261225090000_living_home.sql
set local role postgres;

create function private.get_circle_participation_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_date date) returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
declare v_members jsonb;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_date is null or p_date > (p_as_of at time zone 'UTC')::date + 2 or p_date < (p_as_of at time zone 'UTC')::date - 2 then raise exception 'invalid_request' using errcode = '22023'; end if;
  if not exists (select 1 from public.circle_memberships m join public.circles c on c.id = m.circle_id and c.deleted_at is null
                  where m.circle_id = p_circle and m.user_id = p_uid and m.left_at is null and m.first_eligible_date <= p_date)
     or not exists (select 1 from public.profiles p where p.id = p_uid and p.deletion_requested_at is null) then
    raise exception 'not_available' using errcode = 'P0002';
  end if;
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'user_id', x.user_id, 'display_name', x.display_name, 'me', x.user_id = p_uid,
           'posted', (x.user_id = p_uid or not private.hidden_from(p_uid, x.user_id, null))
                      and exists (select 1 from public.daily_contributions dc where dc.circle_id = p_circle and dc.user_id = x.user_id and dc.local_date = p_date))
         order by (x.user_id = p_uid) desc, x.joined_at, x.user_id), '[]'::jsonb)
    into v_members
    from (select m.user_id, pr.display_name, m.joined_at from public.circle_memberships m join public.profiles pr on pr.id = m.user_id and pr.deletion_requested_at is null
           where m.circle_id = p_circle and m.left_at is null and m.first_eligible_date <= p_date
           order by (m.user_id = p_uid) desc, m.joined_at, m.user_id limit 25) x;
  return pg_catalog.jsonb_build_object('circle_id', p_circle, 'local_date', p_date, 'members', v_members);
end $$;

create function private.get_circle_milestones_core(p_uid uuid, p_as_of timestamptz) returns table (circle_id uuid, circle_name text, photo_total integer, created_on date)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not exists (select 1 from public.profiles p where p.id = p_uid and p.deletion_requested_at is null) then return; end if;
  return query
    select c.id, c.name,
           (select pg_catalog.count(*)::integer from public.daily_stories s, lateral private.story_visible_posts(s.id) v
             where s.circle_id = c.id and s.status = 'finalized' and private.story_viewable(p_uid, s.id, p_as_of) and not private.hidden_from(p_uid, v.user_id, v.post_id)),
           (c.created_at at time zone 'UTC')::date
      from public.circles c join public.circle_memberships m on m.circle_id = c.id and m.user_id = p_uid and m.left_at is null
     where c.deleted_at is null order by c.name, c.id limit 50;
end $$;

create function private.api_get_circle_participation(p_circle uuid, p_date date) returns jsonb
language sql stable security definer set search_path = ''
as $$ select private.get_circle_participation_core((select auth.uid()), pg_catalog.clock_timestamp(), p_circle, p_date) $$;
create function public.get_circle_participation(p_circle uuid, p_date date) returns jsonb
language sql stable security invoker set search_path = ''
as $$ select private.api_get_circle_participation(p_circle, p_date) $$;
create function private.api_get_circle_milestones() returns table (circle_id uuid, circle_name text, photo_total integer, created_on date)
language sql stable security definer set search_path = ''
as $$ select * from private.get_circle_milestones_core((select auth.uid()), pg_catalog.clock_timestamp()) $$;
create function public.get_circle_milestones() returns table (circle_id uuid, circle_name text, photo_total integer, created_on date)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_get_circle_milestones() $$;

alter function private.get_circle_participation_core(uuid, timestamptz, uuid, date) owner to postgres;
alter function private.get_circle_milestones_core(uuid, timestamptz) owner to postgres;
alter function private.api_get_circle_participation(uuid, date) owner to postgres;
alter function private.api_get_circle_milestones() owner to postgres;
revoke all on function private.get_circle_participation_core(uuid, timestamptz, uuid, date), private.get_circle_milestones_core(uuid, timestamptz),
  private.api_get_circle_participation(uuid, date), public.get_circle_participation(uuid, date), private.api_get_circle_milestones(), public.get_circle_milestones()
  from public, anon, authenticated, service_role;
grant execute on function private.api_get_circle_participation(uuid, date), public.get_circle_participation(uuid, date), private.api_get_circle_milestones(), public.get_circle_milestones() to authenticated;
