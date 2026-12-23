-- Mystery Photo ("Who captured this?"): an optional daily guessing game per circle (owner request of 23 December 2026).
--   * the game for a circle is the latest finalized, revealed day the viewer may see; the photo is picked by a stable hash of the day (never the
--     viewer's own, never one hidden from them by a block); up to four answer choices (the author plus up to three other current members the viewer
--     is not blocked with), in a viewer-specific order; fewer than two choices means no game
--   * the answer is recorded and checked on the server (one guess per user, circle and day); the author, their name and the caption are returned only
--     after the guess
--   * personal stats (guesses, correct, current and best run of correct guesses) are derived from the guess rows
-- Rollback: supabase/rollback/20261224090000_mystery_photo.sql
set local role postgres;

create table public.mystery_guesses (
  circle_id uuid not null references public.circles (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  local_date date not null,
  story_id uuid references public.daily_stories (id) on delete set null,
  post_id uuid references public.daily_posts (id) on delete set null,
  chosen_user_id uuid references public.profiles (id) on delete set null,
  correct_user_id uuid references public.profiles (id) on delete set null,
  correct boolean not null,
  created_at timestamptz not null default now(),
  primary key (circle_id, user_id, local_date)
);
create index mystery_guesses_user_idx on public.mystery_guesses (user_id, local_date);
alter table public.mystery_guesses enable row level security;
revoke all on table public.mystery_guesses from public, anon, authenticated, service_role;

create function private.mystery_pick_core(p_uid uuid, p_as_of timestamptz, p_circle uuid)
returns table (story_id uuid, local_date date, post_id uuid, author_id uuid, choices uuid[])
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
declare v_s uuid; v_d date; v_p uuid; v_a uuid; v_c uuid[];
begin
  select s.id, s.local_date into v_s, v_d from public.daily_stories s
   where s.circle_id = p_circle and s.status = 'finalized' and private.story_viewable(p_uid, s.id, p_as_of)
   order by s.local_date desc limit 1;
  if v_s is null then return; end if;
  select v.post_id, v.user_id into v_p, v_a from private.story_visible_posts(v_s) v
   where v.user_id <> p_uid and not private.hidden_from(p_uid, v.user_id, v.post_id)
   order by pg_catalog.md5(v_s::text || v.post_id::text) limit 1;
  if v_p is null then return; end if;
  select pg_catalog.array_agg(x.u order by pg_catalog.md5(p_uid::text || v_s::text || x.u::text)) into v_c from (
    select v_a as u
    union all
    (select c.user_id from (select distinct v.user_id from private.story_visible_posts(v_s) v) c
      where c.user_id <> p_uid and c.user_id <> v_a and not private.hidden_from(p_uid, c.user_id, null)
      order by pg_catalog.md5(v_s::text || c.user_id::text) limit 3)) x;
  if pg_catalog.cardinality(v_c) < 2 then return; end if;
  story_id := v_s; local_date := v_d; post_id := v_p; author_id := v_a; choices := v_c;
  return next;
end $$;

create function private.get_mystery_photos_core(p_uid uuid, p_as_of timestamptz, p_circle uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
declare r record; k record; g public.mystery_guesses%rowtype; v_games jsonb := '[]'::jsonb; v_one jsonb; v_stats jsonb;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  for r in select c.id, c.name from public.circles c join public.circle_memberships m on m.circle_id = c.id and m.user_id = p_uid and m.left_at is null
            where c.deleted_at is null and (p_circle is null or c.id = p_circle) order by c.name, c.id limit 50 loop
    select * into k from private.mystery_pick_core(p_uid, p_as_of, r.id);
    if k.story_id is null then continue; end if;
    select * into g from public.mystery_guesses x where x.circle_id = r.id and x.user_id = p_uid and x.local_date = k.local_date;
    v_one := pg_catalog.jsonb_build_object(
      'circle_id', r.id, 'circle_name', r.name, 'story_id', k.story_id, 'local_date', k.local_date, 'post_id', coalesce(g.post_id, k.post_id),
      'state', case when g.user_id is null then 'open' else 'answered' end,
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

create function private.answer_mystery_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_story uuid, p_choice uuid)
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

create function private.api_get_mystery_photos(p_circle uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$ select private.get_mystery_photos_core((select auth.uid()), pg_catalog.clock_timestamp(), p_circle) $$;
create function public.get_mystery_photos(p_circle uuid default null) returns jsonb
language sql stable security invoker set search_path = ''
as $$ select private.api_get_mystery_photos(p_circle) $$;
create function private.api_answer_mystery(p_circle uuid, p_story uuid, p_choice uuid) returns jsonb
language sql volatile security definer set search_path = ''
as $$ select private.answer_mystery_core((select auth.uid()), pg_catalog.clock_timestamp(), p_circle, p_story, p_choice) $$;
create function public.answer_mystery(p_circle uuid, p_story uuid, p_choice uuid) returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.api_answer_mystery(p_circle, p_story, p_choice) $$;

alter function private.mystery_pick_core(uuid, timestamptz, uuid) owner to postgres;
alter function private.get_mystery_photos_core(uuid, timestamptz, uuid) owner to postgres;
alter function private.answer_mystery_core(uuid, timestamptz, uuid, uuid, uuid) owner to postgres;
alter function private.api_get_mystery_photos(uuid) owner to postgres;
alter function private.api_answer_mystery(uuid, uuid, uuid) owner to postgres;
revoke all on function private.mystery_pick_core(uuid, timestamptz, uuid), private.get_mystery_photos_core(uuid, timestamptz, uuid), private.answer_mystery_core(uuid, timestamptz, uuid, uuid, uuid),
  private.api_get_mystery_photos(uuid), public.get_mystery_photos(uuid), private.api_answer_mystery(uuid, uuid, uuid), public.answer_mystery(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.api_get_mystery_photos(uuid), public.get_mystery_photos(uuid), private.api_answer_mystery(uuid, uuid, uuid), public.answer_mystery(uuid, uuid, uuid) to authenticated;
