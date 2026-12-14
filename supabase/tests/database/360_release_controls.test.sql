-- Migration 32: demo-account sign-in, demo/real isolation, registration and storage caps, no highlight push when all hidden.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(24);

update public.app_config set max_circle_members = 20, max_circles_per_user = 5, registration_mode = 'invite', max_accounts = 100000,
  storage_total_limit_mb = 900, storage_user_limit_mb = 100;

create function pg_temp.zr_u(n int) returns uuid language sql immutable as $$ select ('00000000-0000-4000-8000-00000360' || lpad(to_hex(n), 4, '0'))::uuid $$;
create function pg_temp.zr_try(p_sql text) returns text language plpgsql as $f$
begin execute p_sql; return 'ok'; exception when others then if sqlstate in ('57014', '40P01', '40001') then raise; end if; return sqlerrm; end $f$;
create function pg_temp.zr_token(n int, method text) returns text language sql as
$$ select coalesce(private.custom_access_token_hook(jsonb_build_object('user_id', pg_temp.zr_u(n), 'authentication_method', method)) -> 'error' ->> 'message', 'allowed') $$;
create function pg_temp.zr_signup(p_email text) returns text language sql as
$$ select coalesce(private.before_user_created_hook(jsonb_build_object('user', jsonb_build_object('email', p_email))) -> 'error' ->> 'message', 'allowed') $$;

-- users: 1, 2 real; 3 demo reviewer; 4 demo friend
insert into auth.users (id, email, raw_user_meta_data)
  select pg_temp.zr_u(g), 'zr-' || g || '@example.invalid', '{"timezone":"UTC"}'::jsonb from generate_series(1, 4) g;
insert into private.demo_accounts (user_id, login_until) values (pg_temp.zr_u(3), now() + interval '1 day'), (pg_temp.zr_u(4), null);

select is(pg_temp.zr_token(1, 'password'), 'Password sign-in is disabled. Use an email code.', '1 a real account still cannot use a password');
select is(pg_temp.zr_token(1, 'otp'), 'allowed', '2 a real account signs in by code');
select is(pg_temp.zr_token(3, 'password'), 'allowed', '3 the switched-on demo account signs in with its password');
select is(pg_temp.zr_token(4, 'password'), 'This sample account is switched off.', '4 a sample friend never signs in');
update private.demo_accounts set login_until = now() - interval '1 minute' where user_id = pg_temp.zr_u(3);
select is(pg_temp.zr_token(3, 'password'), 'This sample account is switched off.', '5 expiry ends it');
select is(pg_temp.zr_token(3, 'token_refresh'), 'This sample account is switched off.', '6 and ends an open session at its next refresh');

-- isolation
insert into public.circles (id, name, owner_id, current_photo_limit) values
  (pg_temp.zr_u(101), 'Real', pg_temp.zr_u(1), 4), (pg_temp.zr_u(102), 'Demo', pg_temp.zr_u(4), 4);
create function pg_temp.zr_join(c int, n int, r text) returns text language sql as
$$ select pg_temp.zr_try(format('insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) values (%L, %L, %L, current_date - 3)', pg_temp.zr_u(c), pg_temp.zr_u(n), r)) $$;
select is(pg_temp.zr_join(101, 1, 'owner') || ',' || pg_temp.zr_join(101, 2, 'member'), 'ok,ok', '7 real accounts share a circle');
select is(pg_temp.zr_join(102, 4, 'owner') || ',' || pg_temp.zr_join(102, 3, 'member'), 'ok,ok', '8 demo accounts share a circle');
select is(pg_temp.zr_join(101, 3, 'member'), 'not_available', '9 a demo account cannot join a real circle');
select is(pg_temp.zr_join(102, 2, 'member'), 'not_available', '10 a real account cannot join a demo circle');

-- registration
insert into public.signup_allowlist (email_sha256) values (sha256(convert_to('zr-friend@example.invalid', 'UTF8')));
select is(pg_temp.zr_signup('ZR-Friend@example.invalid'), 'allowed', '11 invite mode admits a listed address');
select is(pg_temp.zr_signup('zr-stranger@example.invalid'), 'signup_not_allowed', '12 and refuses others');
update public.app_config set max_accounts = (select count(*) from auth.users u where not private.is_demo_account(u.id));
select is(pg_temp.zr_signup('zr-friend@example.invalid'), 'signup_full', '13 the account cap applies');
update public.app_config set max_accounts = max_accounts + 1;
select is(pg_temp.zr_signup('zr-friend@example.invalid'), 'allowed', '14 demo accounts do not count against it');
select is(pg_temp.zr_try($$update public.app_config set registration_mode = 'open'$$) like '%check constraint%', true, '15 registration cannot be opened to everyone');
update public.app_config set registration_mode = 'closed';
select is(pg_temp.zr_signup('zr-friend@example.invalid'), 'signup_closed', '16 closed mode admits nobody');
select is(has_table_privilege('authenticated', 'private.demo_accounts', 'select'), false, '17 clients cannot read the demo list');

-- storage caps: one ready photo of 2 MiB for user 1, then new upload requests
insert into public.daily_stories (id, circle_id, local_date, status, photo_limit, freeze_at, finalize_after, current_revision)
  values (pg_temp.zr_u(201), pg_temp.zr_u(101), current_date - 2, 'finalized', 4, now() - interval '3 days', now() - interval '1 day', 1);
create function pg_temp.zr_post(p int, n int, p_status text) returns text language sql as $$
  select pg_temp.zr_try(format($q$insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, captured_at, captured_at_source, width, height, display_path, thumb_path, committed_at, expires_at)
    values (%L, %L, %L, %L, current_date - 2, %s, %s, %L, gen_random_uuid(), now() - interval '2 days', 'camera_client', 100, 100, 'zr/%s/display.webp', 'zr/%s/thumb.webp', %s, now() + interval '1 hour')$q$,
    pg_temp.zr_u(p), pg_temp.zr_u(101), pg_temp.zr_u(n), pg_temp.zr_u(201), 1 + (p % 4), 1 + (p % 4), p_status, p, p, case when p_status = 'ready' then 'now()' else 'null' end)) $$;
select is(pg_temp.zr_post(301, 1, 'ready'), 'ok', '18 fixture photo');
insert into storage.objects (bucket_id, name, metadata) values ('photos', 'zr/301/display.webp', '{"size": 2097152}'::jsonb);
update public.app_config set storage_user_limit_mb = 2;
select is(pg_temp.zr_post(302, 1, 'pending'), 'user_storage_full', '19 an account at its cap cannot upload more');
select is(pg_temp.zr_post(303, 2, 'pending'), 'ok', '20 others still can');
update public.app_config set storage_total_limit_mb = 2;
select is(pg_temp.zr_post(304, 2, 'pending'), 'storage_full', '21 the project-wide cap stops everyone');

-- highlight push: user 2 has blocked user 1, whose photo is the only one in the story
insert into public.story_member_reveals (story_id, user_id, reveal_at) values
  (pg_temp.zr_u(201), pg_temp.zr_u(1), now() - interval '1 hour'), (pg_temp.zr_u(201), pg_temp.zr_u(2), now() - interval '1 hour');
insert into public.member_blocks (blocker_id, blocked_id) values (pg_temp.zr_u(2), pg_temp.zr_u(1));
update public.story_member_reveals set notify_status = 'claimed', notify_claimed_at = now(), notify_claim_id = gen_random_uuid() where story_id = pg_temp.zr_u(201);
select is((select notify_status from public.story_member_reveals where story_id = pg_temp.zr_u(201) and user_id = pg_temp.zr_u(1)), 'claimed', '22 the author is still notified');
select is((select notify_status || ':' || notify_skip_reason from public.story_member_reveals where story_id = pg_temp.zr_u(201) and user_id = pg_temp.zr_u(2)), 'skipped:all_hidden', '23 someone who sees nothing is not');
select is((select count(*)::int from private.demo_accounts d join auth.users u on u.id = d.user_id where d.user_id in (pg_temp.zr_u(3), pg_temp.zr_u(4))), 2, '24 fixtures intact');

select * from finish();
rollback;
