-- Mystery photo as a pre-playback step (owner request of 24 December 2026): the question is offered once per user, circle and day on ANY device,
-- so a skip is recorded on the server too (`mystery_skips`). A skipped day shows state 'skipped' and can no longer be answered.
-- Rollback: supabase/rollback/20261224150000_mystery_skips.sql (restores the previous function bodies)
set local role postgres;

create table public.mystery_skips (
  circle_id uuid not null references public.circles (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  local_date date not null,
  created_at timestamptz not null default now(),
  primary key (circle_id, user_id, local_date)
);
create index mystery_skips_user_idx on public.mystery_skips (user_id, local_date);
alter table public.mystery_skips enable row level security;
revoke all on table public.mystery_skips from public, anon, authenticated, service_role;

create or replace function private.get_mystery_photos_core(p_uid uuid, p_as_of timestamptz, p_circle uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
declare r record; k record; g public.mystery_guesses%rowtype; v_games jsonb := '[]'::jsonb; v_one jsonb; v_stats jsonb; v_skipped boolean;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  for r in select c.id, c.name from public.circles c join public.circle_memberships m on m.circle_id = c.id and m.user_id = p_uid and m.left_at is null
            where c.deleted_at is null and (p_circle is null or c.id = p_circle) order by c.name, c.id limit 50 loop
    select * into k from private.mystery_pick_core(p_uid, p_as_of, r.id);
    if k.story_id is null then continue; end if;
    select * into g from public.mystery_guesses x where x.circle_id = r.id and x.user_id = p_uid and x.local_date = k.local_date;
    v_skipped := exists (select 1 from public.mystery_skips s where s.circle_id = r.id and s.user_id = p_uid and s.local_date = k.local_date);
    v_one := pg_catalog.jsonb_build_object(
      'circle_id', r.id, 'circle_name', r.name, 'story_id', k.story_id, 'local_date', k.local_date, 'post_id', coalesce(g.post_id, k.post_id),
      'state', case when g.user_id is not null then 'answered' when v_skipped then 'skipped' else 'open' end,
      'choices', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('user_id', u.id, 'display_name', u.display_name) order by o.ord)
                    from pg_catalog.unnest(k.choices) with ordinality o(id, ord) join public.profiles u on u.id = o.id));
    if g.user_id is not null then
      -- reported from the STORED guess, and only while that photo is still visible to the viewer; otherwise just right or wrong
      v_one := v_one || pg_catalog.jsonb_build_object('correct', g.correct, 'chosen_user_id', g.chosen_user_id);
      if g.post_id is not null and exists (select 1 from private.story_visible_posts(k.story_id) v where v.post_id = g.post_id and not private.hidden_from(p_uid, v.user_id, v.post_id)) then
        v_one := v_one || pg_catalog.jsonb_build_object('correct_user_id', g.correct_user_id,
          'correct_name', (select u.display_name from public.profiles u where u.id = g.correct_user_id),
          'caption', (select d.caption from public.daily_posts d where d.id = g.post_id));
      end if;
    end if;
    v_games := v_games || pg_catalog.jsonb_build_array(v_one);
  end loop;
  with gs as (select x.correct, pg_catalog.row_number() over (order by x.local_date, x.created_at) as rn from public.mystery_guesses x where x.user_id = p_uid),
       isl as (select s.correct, s.rn, s.rn - pg_catalog.row_number() over (partition by s.correct order by s.rn) as grp from gs s),
       runs as (select i.correct, i.grp, pg_catalog.count(*)::integer as n, pg_catalog.max(i.rn) as last_rn from isl i group by i.correct, i.grp)
  select pg_catalog.jsonb_build_object(
           'guesses', (select pg_catalog.count(*) from gs), 'correct', (select pg_catalog.count(*) from gs where gs.correct),
           'current_run', coalesce((select n from runs where runs.correct and runs.last_rn = (select pg_catalog.max(rn) from gs)), 0),
           'best_run', coalesce((select pg_catalog.max(n) from runs where runs.correct), 0))
    into v_stats;
  return pg_catalog.jsonb_build_object('games', v_games, 'stats', v_stats);
end $$;

create or replace function private.answer_mystery_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_story uuid, p_choice uuid)
returns jsonb
language plpgsql volatile security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
declare k record; v_ok boolean;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  select * into k from private.mystery_pick_core(p_uid, p_as_of, p_circle);       -- recomputed here: nothing the client says about the photo is trusted
  if k.story_id is null or k.story_id is distinct from p_story then raise exception 'not_available' using errcode = 'P0002'; end if;
  if p_choice is null or not (p_choice = any (k.choices)) then raise exception 'invalid_request' using errcode = '22023'; end if;
  if exists (select 1 from public.mystery_skips s where s.circle_id = p_circle and s.user_id = p_uid and s.local_date = k.local_date) then
    raise exception 'already_answered' using errcode = 'P0001';     -- the question was shown and skipped: it is offered once a day
  end if;
  if exists (select 1 from public.mystery_guesses g where g.circle_id = p_circle and g.user_id = p_uid and g.local_date = k.local_date) then
    raise exception 'already_answered' using errcode = 'P0001';
  end if;
  v_ok := p_choice = k.author_id;
  insert into public.mystery_guesses (circle_id, user_id, local_date, story_id, post_id, chosen_user_id, correct_user_id, correct)
  values (p_circle, p_uid, k.local_date, k.story_id, k.post_id, p_choice, k.author_id, v_ok);
  return pg_catalog.jsonb_build_object('correct', v_ok, 'correct_user_id', k.author_id,
    'correct_name', (select u.display_name from public.profiles u where u.id = k.author_id),
    'caption', (select d.caption from public.daily_posts d where d.id = k.post_id));
end $$;

create function private.skip_mystery_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_story uuid)
returns void
language plpgsql volatile security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
declare k record;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  select * into k from private.mystery_pick_core(p_uid, p_as_of, p_circle);
  if k.story_id is null or k.story_id is distinct from p_story then raise exception 'not_available' using errcode = 'P0002'; end if;
  if exists (select 1 from public.mystery_guesses g where g.circle_id = p_circle and g.user_id = p_uid and g.local_date = k.local_date) then return; end if;
  insert into public.mystery_skips (circle_id, user_id, local_date) values (p_circle, p_uid, k.local_date) on conflict do nothing;
end $$;

create function private.api_skip_mystery(p_circle uuid, p_story uuid) returns void
language sql volatile security definer set search_path = ''
as $$ select private.skip_mystery_core((select auth.uid()), pg_catalog.clock_timestamp(), p_circle, p_story) $$;
create function public.skip_mystery(p_circle uuid, p_story uuid) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_skip_mystery(p_circle, p_story) $$;

alter function private.skip_mystery_core(uuid, timestamptz, uuid, uuid) owner to postgres;
alter function private.api_skip_mystery(uuid, uuid) owner to postgres;
revoke all on function private.skip_mystery_core(uuid, timestamptz, uuid, uuid), private.api_skip_mystery(uuid, uuid), public.skip_mystery(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function private.api_skip_mystery(uuid, uuid), public.skip_mystery(uuid, uuid) to authenticated;
