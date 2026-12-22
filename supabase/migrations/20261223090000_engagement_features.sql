-- Engagement milestone: emoji reactions and short comments on revealed photos, circle streaks, weekly rewinds, (the reveal countdown is client only).
-- Everything is additive: no existing table, column or client function changes shape, so installed apps keep working. Every read goes through
-- security definer cores that take the actor from auth.uid() only and apply the same predicates as photos (membership, reveal, former members,
-- mutual blocks and the viewer's own reports). No client has any table grant here.
--   * reactions: one per member and photo, six fixed keys; comments: 1-200 characters, no replies, no notifications
--   * comments are filtered server side (profanity_terms) and rate limited (interaction_counters); users delete their own and report others
--   * a photo that leaves 'ready' (deleted, expired) takes its reactions and comments with it; account deletion cascades through profiles
--   * streak: a closed circle day counts when every eligible member contributed (fairness rules in get_circle_streak_core)
--   * weekly rewind: a virtual story per circle and ISO week (weekly_rewinds only maps an id to a week), served by get_story through the
--     existing manifest format; the moments are picked per viewer, fairly across contributors and days, from photos that viewer may see
set local role postgres;

-- ===== tables ============================================================================================================================
create table public.photo_reactions (
  post_id uuid not null references public.daily_posts (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  reaction text not null check (reaction in ('heart', 'laugh', 'fire', 'love', 'wow', 'tear')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (post_id, user_id)
);
create index photo_reactions_user_idx on public.photo_reactions (user_id);
alter table public.photo_reactions enable row level security;
revoke all on table public.photo_reactions from public, anon, authenticated, service_role;

create table public.photo_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.daily_posts (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  body text not null check (char_length(body) between 1 and 200 and body = btrim(body)),
  created_at timestamptz not null default clock_timestamp()
);
create index photo_comments_post_idx on public.photo_comments (post_id, created_at, id);
create index photo_comments_user_idx on public.photo_comments (user_id, created_at);
alter table public.photo_comments enable row level security;
revoke all on table public.photo_comments from public, anon, authenticated, service_role;

create table public.comment_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  comment_id uuid references public.photo_comments (id) on delete set null,
  post_id uuid references public.daily_posts (id) on delete cascade,              -- a deleted photo or account takes its report snapshots with it
  reported_user_id uuid references public.profiles (id) on delete cascade,
  circle_id uuid,
  body_snapshot text not null check (char_length(body_snapshot) <= 200),
  reason text not null check (reason in ('sexual', 'violence', 'harassment', 'privacy', 'other')),
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (reporter_id, comment_id)
);
create index comment_reports_open_idx on public.comment_reports (created_at) where resolved_at is null;
alter table public.comment_reports enable row level security;
revoke all on table public.comment_reports from public, anon, authenticated, service_role;

create table public.interaction_counters (
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null,
  bucket bigint not null,
  n integer not null default 0,
  primary key (user_id, kind, bucket)
);
alter table public.interaction_counters enable row level security;
revoke all on table public.interaction_counters from public, anon, authenticated, service_role;

create table public.profanity_terms (
  term text primary key check (term = lower(term) and term ~ '^[a-z ]+$'),
  mode text not null check (mode in ('word', 'any', 'phrase'))
);
alter table public.profanity_terms enable row level security;
revoke all on table public.profanity_terms from public, anon, authenticated, service_role;
-- a starting list, extended by inserting rows (no deploy): 'any' = inside any word, 'word' = a whole word, 'phrase' = inside the spaced text
insert into public.profanity_terms (term, mode) values
  ('fuck', 'any'), ('motherfuck', 'any'), ('bullshit', 'any'), ('shithead', 'any'), ('asshole', 'any'), ('bitch', 'any'), ('cunt', 'word'),
  ('dickhead', 'any'), ('slut', 'word'), ('whore', 'word'), ('wanker', 'any'), ('twat', 'word'), ('cocksucker', 'any'), ('nigger', 'any'),
  ('nigga', 'any'), ('faggot', 'any'), ('retard', 'any'), ('kike', 'word'), ('spic', 'word'), ('chink', 'word'), ('tranny', 'any'),
  ('shit', 'word'), ('shitty', 'word'), ('shits', 'word'), ('piss', 'word'), ('fag', 'word'), ('pussy', 'word'), ('kys', 'word'),
  ('kill yourself', 'phrase'), ('go die', 'phrase'), ('hang yourself', 'phrase');

create table public.weekly_rewinds (
  id uuid primary key default gen_random_uuid(),
  circle_id uuid not null references public.circles (id) on delete cascade,
  week_start date not null check (extract(isodow from week_start) = 1),
  unique (circle_id, week_start)
);
alter table public.weekly_rewinds enable row level security;
revoke all on table public.weekly_rewinds from public, anon, authenticated, service_role;

-- ===== shared helpers ====================================================================================================================
-- a fixed-window counter: raises limit_reached once p_max slots are taken in the current window (the failed attempt rolls back, so it costs nothing)
create function private.take_interaction_slot(p_uid uuid, p_kind text, p_seconds integer, p_max integer) returns void
language plpgsql security definer set search_path = ''
as $$
declare v_bucket bigint := pg_catalog.floor(extract(epoch from pg_catalog.clock_timestamp()) / p_seconds)::bigint; v_n integer;
begin
  delete from public.interaction_counters c where c.user_id = p_uid and c.kind = p_kind and c.bucket < v_bucket - 1;
  insert into public.interaction_counters as c (user_id, kind, bucket, n) values (p_uid, p_kind, v_bucket, 1)
  on conflict (user_id, kind, bucket) do update set n = c.n + 1 returning n into v_n;
  if v_n > p_max then raise exception 'limit_reached' using errcode = 'P0001'; end if;
end $$;

-- the photo the viewer may react to or comment on: revealed to them, ready, in a story they can view, not hidden by a block or their own report; else null
create function private.social_post(p_uid uuid, p_as_of timestamptz, p_post uuid) returns public.daily_posts
language plpgsql stable security definer set search_path = ''
as $$
declare v public.daily_posts%rowtype;
begin
  select * into v from public.daily_posts d where d.id = p_post and d.status = 'ready';
  if not found then return null; end if;
  if not private.story_viewable(p_uid, v.story_id, p_as_of) then return null; end if;
  if v.user_id <> p_uid and private.hidden_from(p_uid, v.user_id, v.id) then return null; end if;
  return v;
end $$;

create function private.collapse_repeats(p text) returns text
language sql immutable set search_path = ''
as $$ select pg_catalog.regexp_replace(p, '(.)\1+', '\1', 'g') $$;

-- true when the text passes: leetspeak folded, punctuation ignored, repeated letters collapsed
create function private.comment_allowed(p_text text) returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare v_t text; v_spaced text; v_squash text;
begin
  v_t := pg_catalog.translate(pg_catalog.lower(coalesce(p_text, '')), '013457@$', 'oieastas');
  v_spaced := pg_catalog.btrim(pg_catalog.regexp_replace(v_t, '[^a-z]+', ' ', 'g'));
  v_spaced := (select pg_catalog.string_agg(private.collapse_repeats(w), ' ') from pg_catalog.regexp_split_to_table(v_spaced, ' ') w);
  v_squash := private.collapse_repeats(pg_catalog.regexp_replace(v_t, '[^a-z]+', '', 'g'));
  return not exists (
    select 1 from public.profanity_terms p
     where (p.mode = 'any' and pg_catalog.strpos(v_squash, private.collapse_repeats(p.term)) > 0)
        or (p.mode = 'word' and pg_catalog.strpos(' ' || v_spaced || ' ', ' ' || private.collapse_repeats(p.term) || ' ') > 0)
        or (p.mode = 'phrase' and pg_catalog.strpos(' ' || v_spaced || ' ', ' ' || private.collapse_repeats(p.term) || ' ') > 0));
end $$;

-- a photo that stops being ready takes its reactions and comments with it
create function private.drop_photo_interactions() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from public.photo_reactions r where r.post_id = old.id;
  delete from public.photo_comments c where c.post_id = old.id;
  return new;
end $$;
create trigger daily_posts_drop_interactions after update of status on public.daily_posts
  for each row when (old.status = 'ready' and new.status <> 'ready') execute function private.drop_photo_interactions();

-- ===== reactions =========================================================================================================================
create function private.set_photo_reaction_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_reaction text) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  if p_reaction is not null and p_reaction not in ('heart', 'laugh', 'fire', 'love', 'wow', 'tear') then raise exception 'invalid_request' using errcode = '22023'; end if;
  if private.social_post(p_uid, p_as_of, p_post) is null then raise exception 'not_available' using errcode = 'P0002'; end if;
  if p_reaction is null then
    delete from public.photo_reactions r where r.post_id = p_post and r.user_id = p_uid;
    return;
  end if;
  perform private.take_interaction_slot(p_uid, 'reaction_hour', 3600, 120);
  insert into public.photo_reactions as r (post_id, user_id, reaction) values (p_post, p_uid, p_reaction)
  on conflict (post_id, user_id) do update set reaction = excluded.reaction, updated_at = pg_catalog.now()
   where r.reaction is distinct from excluded.reaction;
end $$;

-- per photo: counts by reaction (people hidden from the viewer are not counted), the viewer's own, and the comment count
create function private.get_photo_social_core(p_uid uuid, p_as_of timestamptz, p_posts uuid[])
returns table (post_id uuid, reactions jsonb, mine text, comment_count integer)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_posts is null or pg_catalog.cardinality(p_posts) > 200 then raise exception 'invalid_request' using errcode = '22023'; end if;
  return query
    with p as (select d.id, d.user_id, d.story_id from public.daily_posts d where d.id = any (p_posts) and d.status = 'ready'),
         ok as materialized (select distinct x.story_id from p x where private.story_viewable(p_uid, x.story_id, p_as_of)),
         vis as (select x.id from p x join ok on ok.story_id = x.story_id where x.user_id = p_uid or not private.hidden_from(p_uid, x.user_id, x.id))
    select v.id,
           coalesce((select pg_catalog.jsonb_object_agg(g.reaction, g.n) from (
                       select r.reaction, pg_catalog.count(*)::integer as n from public.photo_reactions r
                        where r.post_id = v.id and (r.user_id = p_uid or not private.hidden_from(p_uid, r.user_id, null))
                          and exists (select 1 from public.profiles pf where pf.id = r.user_id and pf.deletion_requested_at is null) group by r.reaction) g), '{}'::jsonb),
           (select r.reaction from public.photo_reactions r where r.post_id = v.id and r.user_id = p_uid),
           (select pg_catalog.count(*)::integer from public.photo_comments c
             where c.post_id = v.id and (c.user_id = p_uid or not private.hidden_from(p_uid, c.user_id, null))
               and exists (select 1 from public.profiles pf where pf.id = c.user_id and pf.deletion_requested_at is null)
               and not exists (select 1 from public.comment_reports cr where cr.reporter_id = p_uid and cr.comment_id = c.id))
      from vis v;
end $$;

create function private.list_photo_reactions_core(p_uid uuid, p_as_of timestamptz, p_post uuid)
returns table (user_id uuid, display_name text, reaction text, reacted_at timestamptz)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if private.social_post(p_uid, p_as_of, p_post) is null then raise exception 'not_available' using errcode = 'P0002'; end if;
  return query
    select r.user_id, pr.display_name, r.reaction, r.updated_at
      from public.photo_reactions r join public.profiles pr on pr.id = r.user_id and pr.deletion_requested_at is null
     where r.post_id = p_post and (r.user_id = p_uid or not private.hidden_from(p_uid, r.user_id, null))
     order by r.updated_at desc, r.user_id limit 100;
end $$;

-- ===== comments ==========================================================================================================================
create function private.add_photo_comment_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_body text) returns jsonb
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
declare v_body text := pg_catalog.btrim(coalesce(p_body, '')); v_id uuid; v_at timestamptz; v_name text;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  if pg_catalog.char_length(v_body) < 1 or pg_catalog.char_length(v_body) > 200
     or v_body ~ '^[[:space:]\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]*$'                 -- nothing visible
     or v_body ~ '[\u0001-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]'            -- control and bidi override characters
  then raise exception 'invalid_request' using errcode = '22023'; end if;
  if private.social_post(p_uid, p_as_of, p_post) is null then raise exception 'not_available' using errcode = 'P0002'; end if;
  if not private.comment_allowed(v_body) then raise exception 'comment_not_allowed' using errcode = 'P0001'; end if;
  if (select pg_catalog.count(*) from public.photo_comments c where c.post_id = p_post and c.user_id = p_uid) >= 20 then raise exception 'limit_reached' using errcode = 'P0001'; end if;
  perform private.take_interaction_slot(p_uid, 'comment_10min', 600, 6);
  perform private.take_interaction_slot(p_uid, 'comment_day', 86400, 60);
  insert into public.photo_comments (post_id, user_id, body) values (p_post, p_uid, v_body) returning id, created_at into v_id, v_at;
  select pr.display_name into v_name from public.profiles pr where pr.id = p_uid;
  return pg_catalog.jsonb_build_object('id', v_id, 'user_id', p_uid, 'display_name', v_name, 'body', v_body, 'created_at', v_at, 'mine', true);
end $$;

create function private.list_photo_comments_core(p_uid uuid, p_as_of timestamptz, p_post uuid, p_before timestamptz, p_limit integer)
returns table (id uuid, user_id uuid, display_name text, body text, created_at timestamptz, mine boolean)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if private.social_post(p_uid, p_as_of, p_post) is null then raise exception 'not_available' using errcode = 'P0002'; end if;
  return query
    select c.id, c.user_id, pr.display_name, c.body, c.created_at, (c.user_id = p_uid)
      from public.photo_comments c join public.profiles pr on pr.id = c.user_id and pr.deletion_requested_at is null
     where c.post_id = p_post and (p_before is null or c.created_at < p_before)
       and (c.user_id = p_uid or not private.hidden_from(p_uid, c.user_id, null))
       and not exists (select 1 from public.comment_reports cr where cr.reporter_id = p_uid and cr.comment_id = c.id)
     order by c.created_at desc, c.id desc limit least(greatest(coalesce(p_limit, 30), 1), 50);
end $$;

create function private.delete_photo_comment_core(p_uid uuid, p_comment uuid) returns void
language plpgsql security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  delete from public.photo_comments c where c.id = p_comment and c.user_id = p_uid;         -- only your own; anything else is a silent no-op
end $$;

create function private.report_comment_core(p_uid uuid, p_as_of timestamptz, p_comment uuid, p_reason text, p_note text) returns void
language plpgsql security definer set search_path = '' set lock_timeout = '5s' set statement_timeout = '8s'
as $$
declare v_c public.photo_comments%rowtype; v_post public.daily_posts%rowtype;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform private.lock_active_user(p_uid);
  if p_reason is null or p_reason not in ('sexual', 'violence', 'harassment', 'privacy', 'other') or coalesce(pg_catalog.char_length(p_note), 0) > 500 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if exists (select 1 from public.comment_reports r where r.reporter_id = p_uid and r.comment_id = p_comment) then return; end if;
  select * into v_c from public.photo_comments c where c.id = p_comment and c.user_id <> p_uid;
  if not found or private.social_post(p_uid, p_as_of, v_c.post_id) is null or private.hidden_from(p_uid, v_c.user_id, null) then
    raise exception 'not_available' using errcode = 'P0002';                    -- one answer for missing, hidden, own and forbidden
  end if;
  select * into v_post from public.daily_posts d where d.id = v_c.post_id;
  if (select pg_catalog.count(*) from public.comment_reports r where r.reporter_id = p_uid and r.created_at > p_as_of - interval '24 hours') >= 20 then
    raise exception 'limit_reached' using errcode = 'P0001';
  end if;
  insert into public.comment_reports (reporter_id, comment_id, post_id, reported_user_id, circle_id, body_snapshot, reason, note)
  values (p_uid, v_c.id, v_c.post_id, v_c.user_id, v_post.circle_id, v_c.body, p_reason, nullif(pg_catalog.btrim(p_note), ''))
  on conflict do nothing;
end $$;

-- ===== circle streak =====================================================================================================================
-- A circle day is CLOSED once its story is finalized or empty (every participation window of the day has ended). It COUNTS when at least two
-- members were eligible and every eligible member contributed a ready photo. Eligible = has a window that day and was a member from before the
-- window opened and did not leave before it closed (or contributed anyway), so a same-day joiner or someone who left is never held to the day.
-- The streak is the run of consecutive counting days ending at the latest closed day; an open day never breaks it, and never counts early.
create function private.get_circle_streak_core(p_uid uuid, p_as_of timestamptz, p_circle uuid)
returns table (current_streak integer, longest_streak integer, today_complete boolean, last_complete_date date)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not exists (select 1 from public.circle_memberships m join public.circles c on c.id = m.circle_id and c.deleted_at is null
                  where m.circle_id = p_circle and m.user_id = p_uid and m.left_at is null) then
    raise exception 'not_available' using errcode = 'P0002';
  end if;
  return query
    with st as (select s.id, s.local_date, s.status from public.daily_stories s
                 where s.circle_id = p_circle and s.local_date >= (p_as_of::date - 400)
                   and s.local_date >= coalesce((select m.first_eligible_date from public.circle_memberships m where m.circle_id = p_circle and m.user_id = p_uid and m.left_at is null
                                                  order by m.joined_at desc limit 1), date '9999-12-31')),   -- nothing from before the viewer's own start
         -- people hidden from the viewer (blocks, both ways) and accounts being deleted take no part: the streak never reveals what a block hides
         contrib as (select distinct d.story_id, d.user_id from public.daily_posts d join public.profiles pf on pf.id = d.user_id and pf.deletion_requested_at is null
                      where d.circle_id = p_circle and d.status = 'ready' and (d.user_id = p_uid or not private.hidden_from(p_uid, d.user_id, null))),
         elig as (
           select st.id as story_id, w.user_id,
                  exists (select 1 from contrib k where k.story_id = st.id and k.user_id = w.user_id) as did
             from st join public.member_day_windows w on w.story_id = st.id and w.has_window
             join public.circle_memberships m on m.circle_id = p_circle and m.user_id = w.user_id
              and m.joined_at = (select pg_catalog.max(m2.joined_at) from public.circle_memberships m2
                                  where m2.circle_id = p_circle and m2.user_id = w.user_id and m2.joined_at <= w.closes_at)
            where (w.user_id = p_uid or not private.hidden_from(p_uid, w.user_id, null))
              and ((m.joined_at <= coalesce(w.active_opens_at, w.opens_at) and (m.left_at is null or m.left_at >= w.closes_at))
               or exists (select 1 from contrib k where k.story_id = st.id and k.user_id = w.user_id))),
         per as (select e.story_id, pg_catalog.count(*) as n, pg_catalog.count(*) filter (where e.did) as done from elig e group by e.story_id),
         days as (select st.local_date, st.status in ('finalized', 'empty') as closed, coalesce(per.n >= 2 and per.done = per.n, false) as ok
                    from st left join per on per.story_id = st.id),
         closed as (select d.local_date, d.ok, (d.local_date - (pg_catalog.row_number() over (partition by d.ok order by d.local_date))::integer) as grp
                      from days d where d.closed),
         islands as (select c.grp, c.ok, pg_catalog.count(*)::integer as len, pg_catalog.max(c.local_date) as last_day from closed c group by c.grp, c.ok),
         latest as (select pg_catalog.max(d.local_date) as ld from days d where d.closed)
    select coalesce((select i.len from islands i, latest l where i.ok and i.last_day = l.ld), 0),
           coalesce((select pg_catalog.max(i.len) from islands i where i.ok), 0),
           coalesce((select d.ok from days d, latest l where not d.closed and d.local_date > coalesce(l.ld, date '0001-01-01') order by d.local_date limit 1), false),
           (select pg_catalog.max(c.local_date) from closed c where c.ok);
end $$;

-- ===== weekly rewind =====================================================================================================================
-- The moments of one completed ISO week that THIS viewer may see, chosen fairly: a photo ranks by how many of its author's photos and how many of
-- its day's photos precede it (a stable hash order), so prolific days and people do not crowd out the rest. Empty when the week is not complete
-- for the viewer (a day still open, or a day not yet revealed to them), when they were not a member, or when nothing is visible.
create function private.rewind_pick_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_week date)
returns table (post_id uuid, photo_total integer)
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
declare
  c_pid uuid[]; c_uid uuid[]; c_ld date[]; n integer; used boolean[]; cu jsonb := '{}'::jsonb; cd jsonb := '{}'::jsonb;
  i integer; k integer; best integer; bu integer; bd integer; u integer; d integer;
begin
  if not exists (select 1 from public.circle_memberships m join public.circles c on c.id = m.circle_id and c.deleted_at is null
                  where m.circle_id = p_circle and m.user_id = p_uid and m.left_at is null) then return; end if;
  if extract(isodow from p_week) <> 1 then return; end if;
  if not exists (select 1 from public.circles c where c.id = p_circle and c.frozen_through_date >= p_week + 6) then return; end if;
  if exists (select 1 from public.daily_stories s where s.circle_id = p_circle and s.local_date between p_week and p_week + 6 and s.status in ('open', 'finalizing')) then return; end if;
  if exists (select 1 from public.daily_stories s join public.story_member_reveals r on r.story_id = s.id and r.user_id = p_uid
              where s.circle_id = p_circle and s.local_date between p_week and p_week + 6 and r.reveal_at > p_as_of) then return; end if;
  -- everything this viewer may see in the week, in a stable (hash) order
  with st as materialized (
         select s.id, s.local_date from public.daily_stories s
          where s.circle_id = p_circle and s.local_date between p_week and p_week + 6 and s.status = 'finalized' and private.story_viewable(p_uid, s.id, p_as_of)),
       cand as (
         select v.post_id as pid, v.user_id as uid, st.local_date as ld, pg_catalog.md5(v.post_id::text) as h
           from st cross join lateral private.story_visible_posts(st.id) v
          where v.user_id = p_uid or not private.hidden_from(p_uid, v.user_id, v.post_id))
  select pg_catalog.array_agg(c.pid order by c.h), pg_catalog.array_agg(c.uid order by c.h), pg_catalog.array_agg(c.ld order by c.h), pg_catalog.count(*)::integer
    into c_pid, c_uid, c_ld, n from cand c;
  if coalesce(n, 0) = 0 then return; end if;
  used := pg_catalog.array_fill(false, array[n]);
  -- up to 12 moments, each time the photo whose author, then whose day, has been used least so far (ties: the stable hash order): fair to
  -- contributors first and spread over the days second, however many photos one person or one day has
  for k in 1 .. least(12, n) loop
    best := 0; bu := 0; bd := 0;
    for i in 1 .. n loop
      continue when used[i];
      u := coalesce((cu ->> c_uid[i]::text)::integer, 0);
      d := coalesce((cd ->> c_ld[i]::text)::integer, 0);
      if best = 0 or u < bu or (u = bu and d < bd) then best := i; bu := u; bd := d; end if;
    end loop;
    used[best] := true;
    cu := pg_catalog.jsonb_set(cu, array[c_uid[best]::text], pg_catalog.to_jsonb(bu + 1), true);
    cd := pg_catalog.jsonb_set(cd, array[c_ld[best]::text], pg_catalog.to_jsonb(bd + 1), true);
    post_id := c_pid[best]; photo_total := n;
    return next;
  end loop;
end $$;

create function private.get_rewind_core(p_uid uuid, p_as_of timestamptz, p_rewind uuid) returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
declare v_w public.weekly_rewinds%rowtype; v_circle text; v_ids uuid[]; v_manifest jsonb; v_posts jsonb; v_people jsonb;
begin
  select * into v_w from public.weekly_rewinds w where w.id = p_rewind;
  if not found then raise exception 'not_available' using errcode = 'P0002'; end if;
  select pg_catalog.array_agg(p.post_id) into v_ids from private.rewind_pick_core(p_uid, p_as_of, v_w.circle_id, v_w.week_start) p;
  if v_ids is null or pg_catalog.cardinality(v_ids) < 1 then raise exception 'not_available' using errcode = 'P0002'; end if;
  select c.name into v_circle from public.circles c where c.id = v_w.circle_id;
  v_manifest := private.manifest_document(private.build_manifest_for_posts_v1(p_rewind, v_w.circle_id, v_w.week_start, v_ids), 1);
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', d.id, 'user_id', d.user_id, 'width', d.width, 'height', d.height, 'caption', d.caption,
           'chapter', case i.chapter when 1 then 'morning' when 2 then 'afternoon' when 3 then 'evening' else 'night' end,
           'order', i.ord) order by i.ord), '[]'::jsonb)
    into v_posts from private.items_for_posts_v1(v_ids) i join public.daily_posts d on d.id = i.post_id;
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('user_id', pr.id, 'display_name', pr.display_name) order by pr.id), '[]'::jsonb)
    into v_people from public.profiles pr where pr.id in (select d.user_id from public.daily_posts d where d.id = any (v_ids));
  return pg_catalog.jsonb_build_object(
    'story_id', p_rewind, 'circle_id', v_w.circle_id, 'circle_name', v_circle, 'local_date', v_w.week_start, 'week_end', v_w.week_start + 6, 'rewind', true,
    'revision', 1, 'updating', false, 'reveal_at', null, 'manifest', v_manifest, 'posts', v_posts, 'contributors', v_people);
end $$;

-- the viewer's completed weeks, newest first, each with a stable rewind id (created on first listing)
create function private.list_week_rewinds_core(p_uid uuid, p_as_of timestamptz, p_circle uuid, p_limit integer)
returns table (rewind_id uuid, circle_id uuid, circle_name text, week_start date, photo_total integer, moment_count integer, cover_post_id uuid)
language plpgsql volatile security definer set search_path = '' set statement_timeout = '8s'
as $$
#variable_conflict use_column
declare r record; v_ids uuid[]; v_total integer; v_id uuid; v_n integer := 0; v_cover uuid;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  for r in
    select c.id as cid, c.name as cname, wk.week_start as ws
      from public.circles c
      join public.circle_memberships m on m.circle_id = c.id and m.user_id = p_uid and m.left_at is null
      cross join lateral (select distinct pg_catalog.date_trunc('week', s.local_date)::date as week_start
                            from public.daily_stories s where s.circle_id = c.id and s.status = 'finalized' and s.local_date >= m.first_eligible_date
                             and s.local_date < p_as_of::date order by 1 desc limit 8) wk
     where c.deleted_at is null and (p_circle is null or c.id = p_circle)
     order by wk.week_start desc, c.name
  loop
    exit when v_n >= least(greatest(coalesce(p_limit, 12), 1), 26);
    select pg_catalog.array_agg(p.post_id), pg_catalog.max(p.photo_total) into v_ids, v_total from private.rewind_pick_core(p_uid, p_as_of, r.cid, r.ws) p;
    continue when v_ids is null or pg_catalog.cardinality(v_ids) < 3;                    -- a quiet week has no rewind (fewer than 3 photos you can see)
    insert into public.weekly_rewinds as w (circle_id, week_start) values (r.cid, r.ws)
      on conflict (circle_id, week_start) do update set week_start = excluded.week_start returning w.id into v_id;
    select i.post_id into v_cover from private.items_for_posts_v1(v_ids) i order by i.ord limit 1;
    rewind_id := v_id; circle_id := r.cid; circle_name := r.cname; week_start := r.ws; photo_total := v_total; moment_count := pg_catalog.cardinality(v_ids); cover_post_id := v_cover;
    v_n := v_n + 1;
    return next;
  end loop;
end $$;

create function private.items_for_posts_v1(p_posts uuid[])
returns table (ord integer, post_id uuid, chapter smallint, scene integer, k integer, landscape boolean)
language sql stable security definer set search_path = ''
as $$
  with items as (
    select d.id, d.user_id, d.local_date as ld,
           private.story_chapter(pg_catalog.timezone(coalesce(mw.tz, 'UTC'), coalesce(d.captured_at, d.committed_at, d.created_at))) as chapter,
           private.story_chapter_key(pg_catalog.timezone(coalesce(mw.tz, 'UTC'), coalesce(d.captured_at, d.committed_at, d.created_at))) as ckey,
           coalesce(d.captured_at, d.committed_at, d.created_at) as t,
           coalesce(d.section, d.slot, 0) as sec,
           coalesce(d.width > d.height, false) as landscape
      from public.daily_posts d
      join public.profiles pr on pr.id = d.user_id and pr.deletion_requested_at is null   -- an author being deleted is out at once (review M2)
      left join public.member_day_windows mw on mw.story_id = d.story_id and mw.user_id = d.user_id
     where d.id = any (p_posts) and d.status = 'ready'),
  ordered as (
    select i.*,
           (pg_catalog.row_number() over (order by i.chapter, i.ld, i.ckey, i.t, i.user_id, i.sec, i.id) - 1)::integer as ord,
           (pg_catalog.row_number() over (partition by i.chapter order by i.ld, i.ckey, i.t, i.user_id, i.sec, i.id) - 1)::integer as ci
      from items i),
  g as (select private.story_group_size(pg_catalog.count(*)::integer) as g from items),
  chap as (   -- ceil(m/g) scenes per chapter; sizes differ by at most one, larger first
    select z.chapter, z.m / z.s as q, z.m % z.s as r
      from (select o.chapter, pg_catalog.count(*)::integer as m, ((pg_catalog.count(*)::integer + g.g - 1) / g.g) as s
              from ordered o cross join g group by o.chapter, g.g) z),
  placed as (
    select o.ord, o.id, o.chapter, o.landscape,
           case when o.ci < (c.q + 1) * c.r then o.ci / (c.q + 1) else c.r + (o.ci - (c.q + 1) * c.r) / c.q end as scene
      from ordered o join chap c on c.chapter = o.chapter)
  select p.ord, p.id, p.chapter, p.scene,
         (pg_catalog.count(*) over (partition by p.chapter, p.scene))::integer as k, p.landscape
    from placed p $$;
alter function private.items_for_posts_v1(uuid[]) owner to postgres;

create function private.build_manifest_for_posts_v1(p_story uuid, p_circle uuid, p_date date, p_posts uuid[]) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_n integer; v_chapters integer; v_title integer; v_budget integer; v_weight integer;
  v_chapter_json jsonb; v_cover uuid; v_total integer; v_order jsonb;
begin
  select pg_catalog.count(*)::integer, pg_catalog.count(distinct i.chapter)::integer into v_n, v_chapters from private.items_for_posts_v1(p_posts) i;
  if v_n = 0 then return null; end if;

  -- pacing: target minus chapter cards (none up to 4 photos, 1.2 s up to 12, then 1.5 s), shared by weight (2 + k), each scene
  -- clamped to 2.8-8.0 s and rounded down to 100 ms (the floor binds only for a single photo inside a 5-12 photo story)
  v_title := case when v_n <= 4 then 0 when v_n <= 12 then 1200 else 1500 end;
  v_budget := private.story_target_ms(v_n) - v_title * v_chapters;
  select pg_catalog.sum(2 + z.k)::integer into v_weight
    from (select distinct i.chapter, i.scene, i.k from private.items_for_posts_v1(p_posts) i) z;

  with sc as (
    select i.chapter, i.scene, i.k,
           (pg_catalog.count(*) filter (where i.landscape))::integer as l,
           case when v_n = 1 then 7000
                else least(8000, greatest(2800, ((v_budget * (2 + i.k)) / v_weight / 100) * 100)) end as ms,
           pg_catalog.jsonb_agg(i.post_id order by i.ord) as posts
      from private.items_for_posts_v1(p_posts) i group by i.chapter, i.scene, i.k),
  ch as (
    select sc.chapter,
           pg_catalog.jsonb_build_object(
             'key', case sc.chapter when 1 then 'morning' when 2 then 'afternoon' when 3 then 'evening' else 'night' end,
             'title_ms', v_title,
             'scenes', pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                         'layout', 'g' || sc.k || 'l' || sc.l,
                         'variant', (sc.chapter + sc.scene) % 4,      -- per chapter, so a deletion elsewhere never changes it
                         'ms', sc.ms,
                         'posts', sc.posts) order by sc.scene)) as obj,
           v_title + pg_catalog.sum(sc.ms)::integer as ms
      from sc group by sc.chapter)
  select pg_catalog.jsonb_agg(ch.obj order by ch.chapter), pg_catalog.sum(ch.ms)::integer into v_chapter_json, v_total from ch;

  select i.post_id into v_cover from private.items_for_posts_v1(p_posts) i order by i.ord limit 1;
  select pg_catalog.jsonb_agg(i.post_id order by i.ord) into v_order from private.items_for_posts_v1(p_posts) i;

  return pg_catalog.jsonb_build_object(
    'manifest_version', 1,
    'generator_version', '1',
    'story_id', p_story,
    'circle_id', p_circle,
    'local_date', p_date,
    'photo_count', v_n,
    'cover_post_id', v_cover,
    'duration_ms', v_total,
    'chapters', v_chapter_json,
    'collage', pg_catalog.jsonb_build_object('order', v_order));
end $$;
alter function private.build_manifest_for_posts_v1(uuid, uuid, date, uuid[]) owner to postgres;

create or replace function private.get_story_core(p_uid uuid, p_as_of timestamptz, p_story uuid) returns jsonb
language plpgsql stable security definer set search_path = '' set statement_timeout = '8s'
as $$
declare v_s public.daily_stories%rowtype; v_circle text; v_manifest jsonb; v_reveal timestamptz; v_posts jsonb; v_people jsonb; v_hidden boolean;
begin
  if p_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_story is not null and exists (select 1 from public.weekly_rewinds w where w.id = p_story) then
    return private.get_rewind_core(p_uid, p_as_of, p_story);                           -- a weekly rewind: same shape, same player, same signing
  end if;
  if p_story is null or not private.story_viewable(p_uid, p_story, p_as_of) then
    raise exception 'not_available' using errcode = 'P0002';                             -- one answer for missing, early and forbidden
  end if;
  select * into v_s from public.daily_stories s where s.id = p_story;
  select c.name into v_circle from public.circles c where c.id = v_s.circle_id;
  select r.reveal_at into v_reveal from public.story_member_reveals r where r.story_id = p_story and r.user_id = p_uid;
  if v_s.manifest_stale_at is null then                                                   -- never serve a stale manifest
    select m.manifest into v_manifest from public.story_manifests m where m.story_id = p_story and m.revision = v_s.current_revision;
  end if;
  v_hidden := exists (select 1 from private.story_visible_posts(p_story) p where private.hidden_from(p_uid, p.user_id, p.post_id));
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', p.post_id, 'user_id', p.user_id, 'width', p.width, 'height', p.height, 'caption', p.caption,
           'chapter', case p.chapter when 1 then 'morning' when 2 then 'afternoon' when 3 then 'evening' else 'night' end,
           'order', p.ord) order by p.ord), '[]'::jsonb)
    into v_posts from private.story_visible_posts(p_story) p where not private.hidden_from(p_uid, p.user_id, p.post_id);
  if v_posts = '[]'::jsonb then raise exception 'not_available' using errcode = 'P0002'; end if;   -- nothing visible: same as no story (review L1)
    -- A viewer with anything hidden gets their OWN manifest, built from the photos they may see only (scenes regrouped, pacing and layouts for that
  -- count), so it names no hidden id or caption and its counts do not reveal a block. Only when the shared manifest is fresh: otherwise 'updating'.
  if v_hidden and v_manifest is not null then
    v_manifest := private.manifest_document(private.build_manifest_for_viewer_v1(p_story, p_uid), v_s.current_revision);
  end if;
  -- a manifest must list exactly the visible photos; otherwise it is withheld and the collage is used (review L1)
  if v_manifest is not null and (select pg_catalog.array_agg(x order by x) from pg_catalog.jsonb_array_elements_text(v_manifest -> 'collage' -> 'order') x)
                             is distinct from (select pg_catalog.array_agg(a.post_id::text order by a.post_id::text) from private.story_visible_posts(p_story) a
                                  where not private.hidden_from(p_uid, a.user_id, a.post_id)) then   -- exactly what THIS viewer may see
    v_manifest := null;
  end if;
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('user_id', pr.id, 'display_name', pr.display_name) order by pr.id), '[]'::jsonb)
    into v_people
    from public.profiles pr
   where pr.id in (select p.user_id from private.story_visible_posts(p_story) p where not private.hidden_from(p_uid, p.user_id, p.post_id));
  return pg_catalog.jsonb_build_object(
    'story_id', v_s.id, 'circle_id', v_s.circle_id, 'circle_name', v_circle, 'local_date', v_s.local_date,
    'revision', v_s.current_revision, 'updating', v_s.manifest_stale_at is not null or (v_manifest is null and not v_hidden),
    'reveal_at', v_reveal, 'manifest', v_manifest, 'posts', v_posts, 'contributors', v_people);
end $$;

-- ===== client functions (the actor is only auth.uid()) ===================================================================================
create function private.api_set_photo_reaction(p_post uuid, p_reaction text) returns void
language sql volatile security definer set search_path = ''
as $$ select private.set_photo_reaction_core((select auth.uid()), pg_catalog.clock_timestamp(), p_post, p_reaction) $$;
create function public.set_photo_reaction(p_post uuid, p_reaction text default null) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_set_photo_reaction(p_post, p_reaction) $$;

create function private.api_get_photo_social(p_posts uuid[]) returns table (post_id uuid, reactions jsonb, mine text, comment_count integer)
language sql stable security definer set search_path = ''
as $$ select * from private.get_photo_social_core((select auth.uid()), pg_catalog.clock_timestamp(), p_posts) $$;
create function public.get_photo_social(p_posts uuid[]) returns table (post_id uuid, reactions jsonb, mine text, comment_count integer)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_get_photo_social(p_posts) $$;

create function private.api_list_photo_reactions(p_post uuid) returns table (user_id uuid, display_name text, reaction text, reacted_at timestamptz)
language sql stable security definer set search_path = ''
as $$ select * from private.list_photo_reactions_core((select auth.uid()), pg_catalog.clock_timestamp(), p_post) $$;
create function public.list_photo_reactions(p_post uuid) returns table (user_id uuid, display_name text, reaction text, reacted_at timestamptz)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_list_photo_reactions(p_post) $$;

create function private.api_add_photo_comment(p_post uuid, p_body text) returns jsonb
language sql volatile security definer set search_path = ''
as $$ select private.add_photo_comment_core((select auth.uid()), pg_catalog.clock_timestamp(), p_post, p_body) $$;
create function public.add_photo_comment(p_post uuid, p_body text) returns jsonb
language sql volatile security invoker set search_path = ''
as $$ select private.api_add_photo_comment(p_post, p_body) $$;

create function private.api_list_photo_comments(p_post uuid, p_before timestamptz, p_limit integer)
returns table (id uuid, user_id uuid, display_name text, body text, created_at timestamptz, mine boolean)
language sql stable security definer set search_path = ''
as $$ select * from private.list_photo_comments_core((select auth.uid()), pg_catalog.clock_timestamp(), p_post, p_before, p_limit) $$;
create function public.list_photo_comments(p_post uuid, p_before timestamptz default null, p_limit integer default 30)
returns table (id uuid, user_id uuid, display_name text, body text, created_at timestamptz, mine boolean)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_list_photo_comments(p_post, p_before, p_limit) $$;

create function private.api_delete_photo_comment(p_comment uuid) returns void
language sql volatile security definer set search_path = ''
as $$ select private.delete_photo_comment_core((select auth.uid()), p_comment) $$;
create function public.delete_photo_comment(p_comment uuid) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_delete_photo_comment(p_comment) $$;

create function private.api_report_comment(p_comment uuid, p_reason text, p_note text) returns void
language sql volatile security definer set search_path = ''
as $$ select private.report_comment_core((select auth.uid()), pg_catalog.clock_timestamp(), p_comment, p_reason, p_note) $$;
create function public.report_comment(p_comment uuid, p_reason text, p_note text default null) returns void
language sql volatile security invoker set search_path = ''
as $$ select private.api_report_comment(p_comment, p_reason, p_note) $$;

create function private.api_get_circle_streak(p_circle uuid) returns table (current_streak integer, longest_streak integer, today_complete boolean, last_complete_date date)
language sql stable security definer set search_path = ''
as $$ select * from private.get_circle_streak_core((select auth.uid()), pg_catalog.clock_timestamp(), p_circle) $$;
create function public.get_circle_streak(p_circle uuid) returns table (current_streak integer, longest_streak integer, today_complete boolean, last_complete_date date)
language sql stable security invoker set search_path = ''
as $$ select * from private.api_get_circle_streak(p_circle) $$;

create function private.api_list_week_rewinds(p_circle uuid, p_limit integer)
returns table (rewind_id uuid, circle_id uuid, circle_name text, week_start date, photo_total integer, moment_count integer, cover_post_id uuid)
language sql volatile security definer set search_path = ''
as $$ select * from private.list_week_rewinds_core((select auth.uid()), pg_catalog.clock_timestamp(), p_circle, p_limit) $$;
create function public.list_week_rewinds(p_circle uuid default null, p_limit integer default 12)
returns table (rewind_id uuid, circle_id uuid, circle_name text, week_start date, photo_total integer, moment_count integer, cover_post_id uuid)
language sql volatile security invoker set search_path = ''
as $$ select * from private.api_list_week_rewinds(p_circle, p_limit) $$;

-- ===== ownership and grants (after every create: the default-deny trigger resets them) ===================================================
alter function private.take_interaction_slot(uuid, text, integer, integer) owner to postgres;
alter function private.social_post(uuid, timestamptz, uuid) owner to postgres;
alter function private.collapse_repeats(text) owner to postgres;
alter function private.comment_allowed(text) owner to postgres;
alter function private.drop_photo_interactions() owner to postgres;
alter function private.set_photo_reaction_core(uuid, timestamptz, uuid, text) owner to postgres;
alter function private.get_photo_social_core(uuid, timestamptz, uuid[]) owner to postgres;
alter function private.list_photo_reactions_core(uuid, timestamptz, uuid) owner to postgres;
alter function private.add_photo_comment_core(uuid, timestamptz, uuid, text) owner to postgres;
alter function private.list_photo_comments_core(uuid, timestamptz, uuid, timestamptz, integer) owner to postgres;
alter function private.delete_photo_comment_core(uuid, uuid) owner to postgres;
alter function private.report_comment_core(uuid, timestamptz, uuid, text, text) owner to postgres;
alter function private.get_circle_streak_core(uuid, timestamptz, uuid) owner to postgres;
alter function private.rewind_pick_core(uuid, timestamptz, uuid, date) owner to postgres;
alter function private.get_rewind_core(uuid, timestamptz, uuid) owner to postgres;
alter function private.list_week_rewinds_core(uuid, timestamptz, uuid, integer) owner to postgres;
alter function private.api_set_photo_reaction(uuid, text) owner to postgres;
alter function private.api_get_photo_social(uuid[]) owner to postgres;
alter function private.api_list_photo_reactions(uuid) owner to postgres;
alter function private.api_add_photo_comment(uuid, text) owner to postgres;
alter function private.api_list_photo_comments(uuid, timestamptz, integer) owner to postgres;
alter function private.api_delete_photo_comment(uuid) owner to postgres;
alter function private.api_report_comment(uuid, text, text) owner to postgres;
alter function private.api_get_circle_streak(uuid) owner to postgres;
alter function private.api_list_week_rewinds(uuid, integer) owner to postgres;

revoke all on function
  private.take_interaction_slot(uuid, text, integer, integer), private.social_post(uuid, timestamptz, uuid), private.collapse_repeats(text), private.comment_allowed(text),
  private.drop_photo_interactions(), private.set_photo_reaction_core(uuid, timestamptz, uuid, text), private.get_photo_social_core(uuid, timestamptz, uuid[]),
  private.list_photo_reactions_core(uuid, timestamptz, uuid), private.add_photo_comment_core(uuid, timestamptz, uuid, text),
  private.list_photo_comments_core(uuid, timestamptz, uuid, timestamptz, integer), private.delete_photo_comment_core(uuid, uuid),
  private.report_comment_core(uuid, timestamptz, uuid, text, text), private.get_circle_streak_core(uuid, timestamptz, uuid),
  private.rewind_pick_core(uuid, timestamptz, uuid, date), private.get_rewind_core(uuid, timestamptz, uuid), private.list_week_rewinds_core(uuid, timestamptz, uuid, integer),
  private.items_for_posts_v1(uuid[]), private.build_manifest_for_posts_v1(uuid, uuid, date, uuid[]),
  private.api_set_photo_reaction(uuid, text), public.set_photo_reaction(uuid, text),
  private.api_get_photo_social(uuid[]), public.get_photo_social(uuid[]),
  private.api_list_photo_reactions(uuid), public.list_photo_reactions(uuid),
  private.api_add_photo_comment(uuid, text), public.add_photo_comment(uuid, text),
  private.api_list_photo_comments(uuid, timestamptz, integer), public.list_photo_comments(uuid, timestamptz, integer),
  private.api_delete_photo_comment(uuid), public.delete_photo_comment(uuid),
  private.api_report_comment(uuid, text, text), public.report_comment(uuid, text, text),
  private.api_get_circle_streak(uuid), public.get_circle_streak(uuid),
  private.api_list_week_rewinds(uuid, integer), public.list_week_rewinds(uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function
  private.api_set_photo_reaction(uuid, text), public.set_photo_reaction(uuid, text),
  private.api_get_photo_social(uuid[]), public.get_photo_social(uuid[]),
  private.api_list_photo_reactions(uuid), public.list_photo_reactions(uuid),
  private.api_add_photo_comment(uuid, text), public.add_photo_comment(uuid, text),
  private.api_list_photo_comments(uuid, timestamptz, integer), public.list_photo_comments(uuid, timestamptz, integer),
  private.api_delete_photo_comment(uuid), public.delete_photo_comment(uuid),
  private.api_report_comment(uuid, text, text), public.report_comment(uuid, text, text),
  private.api_get_circle_streak(uuid), public.get_circle_streak(uuid),
  private.api_list_week_rewinds(uuid, integer), public.list_week_rewinds(uuid, integer)
  to authenticated;
