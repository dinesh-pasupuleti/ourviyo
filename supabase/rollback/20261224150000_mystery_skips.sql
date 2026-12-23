set local role postgres;
drop function if exists public.skip_mystery(uuid, uuid), private.api_skip_mystery(uuid, uuid), private.skip_mystery_core(uuid, timestamptz, uuid, uuid);
create or replace function private.get_mystery_photos_core(p_uid uuid, p_as_of timestamptz, p_circle uuid)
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
drop table if exists public.mystery_skips;
