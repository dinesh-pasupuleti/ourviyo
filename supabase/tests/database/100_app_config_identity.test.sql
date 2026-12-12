-- Migration 1: app_config_and_identity.
-- SQL-level tests (role impersonation with request.jwt.claims). Real client API tests come in Phase 2.
-- Runs on its own connection inside begin/rollback; all data is synthetic and rolled back.
begin;
set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

select plan(40);

-- scratch table that impersonated roles can write results into
create temp table zz_out (k text primary key, v text);
grant all on zz_out to anon, authenticated;

-- ===== app_config ==========================================================================
select has_table('public', 'app_config', '1 app_config exists');
select is((select relrowsecurity from pg_class where oid = 'public.app_config'::regclass), true, '2 app_config has RLS enabled');
select is((select (max_circle_members, max_circles_per_user, photo_limit_options, default_photo_limit,
                   reveal_local_time, pending_upload_ttl_minutes)::text from public.app_config),
          '(20,5,"{1,4,6}",4,08:00:00,30)', '3 exactly one row with the approved defaults');
select is((select count(*) from public.app_config), 1::bigint, '4 single row');
select is(public.max_story_photos(), 120, '5 max_story_photos() is derived: 20 x 6 = 120');
select throws_ok($$insert into public.app_config default values$$, '23505', null, '6 a second config row is rejected');
select throws_ok($$update public.app_config set photo_limit_options = '{2}', default_photo_limit = 2$$, '23514', null, '7 photo limit 2 rejected');
select throws_ok($$update public.app_config set photo_limit_options = '{1,4,6,8}'$$, '23514', null, '8 photo limit 8 rejected');
select throws_ok($$update public.app_config set photo_limit_options = '{}'$$, '23514', null, '9 empty option set rejected');
select throws_ok($$update public.app_config set photo_limit_options = '{1,6}'$$, '23514', null, '10 default must be one of the options');
select throws_ok($$update public.app_config set max_circle_members = 0$$, '23514', null, '11 member cap must be >= 1');
select throws_ok($$update public.app_config set max_circles_per_user = 0$$, '23514', null, '12 circle cap must be >= 1');
select lives_ok($$update public.app_config set photo_limit_options = '{1,4}', default_photo_limit = 1$$, '13 a narrower valid option set is accepted');
select is(public.max_story_photos(), 80, '14 max_story_photos() follows the config (20 x 4)');
update public.app_config set photo_limit_options = '{1,4,6}', default_photo_limit = 4;   -- restore for later files

-- ===== timezone validation =================================================================
select is(private.is_valid_timezone('Europe/London'), true, '15 IANA zone accepted');
select is(private.is_valid_timezone('Pacific/Kiritimati'), true, '16 UTC+14 zone accepted');
select is(private.is_valid_timezone('UTC'), true, '17 UTC accepted');
select is(private.is_valid_timezone('GMT+1'), false, '18 non-IANA device string GMT+1 rejected');
select is(private.is_valid_timezone('europe/london'), false, '19 non-canonical case rejected');
select is(private.is_valid_timezone('posix/Europe/London'), false, '20 posix/ alias rejected');
select is(private.is_valid_timezone(null), false, '21 null rejected');
select is(private.is_valid_timezone(''), false, '22 empty rejected');

-- ===== profile creation from auth.users ====================================================
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000000a1', 'zz-a@example.invalid', '{"display_name":"  Asha  ","timezone":"Pacific/Kiritimati"}'),
  ('00000000-0000-4000-8000-0000000000b2', 'zz-b@example.invalid', '{"timezone":"GMT+1"}'),
  ('00000000-0000-4000-8000-0000000000c3', 'zz-c@example.invalid', null);

select is((select (display_name, timezone)::text from public.profiles where id = '00000000-0000-4000-8000-0000000000a1'),
          '(Asha,Pacific/Kiritimati)', '23 sign-up creates a profile from trimmed, valid metadata');
select is((select (display_name, timezone)::text from public.profiles where id = '00000000-0000-4000-8000-0000000000b2'),
          '("New member",UTC)', '24 invalid metadata timezone falls back to UTC without blocking sign-up');
select is((select (display_name, timezone, deletion_requested_at is null)::text from public.profiles where id = '00000000-0000-4000-8000-0000000000c3'),
          '("New member",UTC,t)', '25 null metadata gives defaults');
select is((select count(*) from public.notification_prefs where user_id in
          ('00000000-0000-4000-8000-0000000000a1','00000000-0000-4000-8000-0000000000b2','00000000-0000-4000-8000-0000000000c3')),
          3::bigint, '26 each profile gets a notification_prefs row');
select throws_ok($$update public.profiles set timezone = 'Mars/Base' where id = '00000000-0000-4000-8000-0000000000a1'$$,
                 '22023', null, '27 invalid timezone cannot be saved');
select throws_ok($$update public.profiles set display_name = '' where id = '00000000-0000-4000-8000-0000000000a1'$$,
                 '23514', null, '28 empty display name rejected');
select throws_ok($$update public.profiles set display_name = repeat('x', 51) where id = '00000000-0000-4000-8000-0000000000a1'$$,
                 '23514', null, '29 over-long display name rejected');

-- ===== grants (exact sets) =================================================================
select is((select coalesce(string_agg(x, ',' order by x), '') from (
             select c.relname || ':' || a.privilege_type as x
               from pg_class c join pg_namespace n on n.oid = c.relnamespace,
                    lateral aclexplode(c.relacl) a join pg_roles r on r.oid = a.grantee
              where n.nspname = 'public' and c.relkind = 'r' and r.rolname = 'authenticated'
                and c.relname in ('app_config', 'profiles', 'timezone_changes', 'notification_prefs', 'push_tokens')
             union all
             select c.relname || '.' || t.attname || ':' || a.privilege_type
               from pg_class c join pg_namespace n on n.oid = c.relnamespace
                    join pg_attribute t on t.attrelid = c.oid and t.attacl is not null,
                    lateral aclexplode(t.attacl) a join pg_roles r on r.oid = a.grantee
              where n.nspname = 'public' and r.rolname = 'authenticated'
                and c.relname in ('app_config', 'profiles', 'timezone_changes', 'notification_prefs', 'push_tokens')) s),
          'app_config:SELECT,notification_prefs:SELECT,profiles.display_name:UPDATE,profiles:SELECT',
          '30 authenticated holds exactly the reviewed privileges on this migration''s tables (migration 26 revoked every client UPDATE on notification_prefs)');
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace,
                  lateral aclexplode(c.relacl) a left join pg_roles r on r.oid = a.grantee
            where n.nspname = 'public' and c.relkind in ('r','S') and coalesce(r.rolname, 'PUBLIC') in ('anon', 'service_role', 'PUBLIC')
              and c.relname not in ('storage_cleanup_queue', 'deletion_jobs', 'job_runs', 'storage_cleanup_queue_id_seq', 'job_runs_id_seq')),   -- worker tables: pinned in 160
          0::bigint, '31 anon, service_role and PUBLIC hold nothing on the new tables');
select is((select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity), 0::bigint, '32 every table has RLS enabled');
select is((select string_agg(p.proname || ':' || has_function_privilege('anon', p.oid, 'execute')::text || ':' || has_function_privilege('authenticated', p.oid, 'execute')::text, ',' order by p.proname)
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'max_story_photos'),
          'max_story_photos:false:true', '33 max_story_photos is executable by authenticated only (the global audit is 020)');
select is((select string_agg(p.proname || ':' || has_function_privilege('anon', p.oid, 'execute')::text || has_function_privilege('authenticated', p.oid, 'execute')::text, ',' order by p.proname)
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname in ('handle_new_user', 'is_valid_timezone', 'profiles_validate')),
          'handle_new_user:falsefalse,is_valid_timezone:falsefalse,profiles_validate:falsefalse', '34 private functions are not executable by clients');

-- ===== RLS behaviour as an authenticated user =============================================
set local role authenticated;
do $t$
declare n bigint;
begin
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000000a1","role":"authenticated"}', true);
  select count(*) into n from public.profiles;
  insert into zz_out values ('profiles_visible', n::text);
  select count(*) into n from public.profiles where id = '00000000-0000-4000-8000-0000000000b2';
  insert into zz_out values ('other_profile_visible', n::text);
  select count(*) into n from public.app_config;
  insert into zz_out values ('config_visible', n::text);
  select count(*) into n from public.notification_prefs;
  insert into zz_out values ('prefs_visible', n::text);
  update public.profiles set display_name = 'Asha R' where id = '00000000-0000-4000-8000-0000000000a1';
  get diagnostics n = row_count; insert into zz_out values ('own_name_update', n::text);
  update public.profiles set display_name = 'Hacked' where id = '00000000-0000-4000-8000-0000000000b2';
  get diagnostics n = row_count; insert into zz_out values ('other_name_update', n::text);
  -- since migration 26 preferences are written only through the session-checked RPCs: a direct update is refused outright (own row and other rows alike)
  begin update public.notification_prefs set capture_reminders_enabled = false where user_id = '00000000-0000-4000-8000-0000000000a1'; insert into zz_out values ('own_prefs_update', 'allowed');
  exception when others then insert into zz_out values ('own_prefs_update', sqlstate); end;
  begin update public.notification_prefs set capture_reminders_enabled = false where user_id = '00000000-0000-4000-8000-0000000000b2'; insert into zz_out values ('other_prefs_update', 'allowed');
  exception when others then insert into zz_out values ('other_prefs_update', sqlstate); end;
  begin update public.profiles set timezone = 'UTC' where id = '00000000-0000-4000-8000-0000000000a1'; insert into zz_out values ('tz_update', 'allowed');
  exception when others then insert into zz_out values ('tz_update', sqlstate); end;
  begin update public.profiles set avatar_path = 'x' where id = '00000000-0000-4000-8000-0000000000a1'; insert into zz_out values ('avatar_update', 'allowed');
  exception when others then insert into zz_out values ('avatar_update', sqlstate); end;
  begin update public.profiles set deletion_requested_at = now() where id = '00000000-0000-4000-8000-0000000000a1'; insert into zz_out values ('deletion_flag', 'allowed');
  exception when others then insert into zz_out values ('deletion_flag', sqlstate); end;
  begin insert into public.profiles (id, display_name) values ('00000000-0000-4000-8000-0000000000d4', 'x'); insert into zz_out values ('profile_insert', 'allowed');
  exception when others then insert into zz_out values ('profile_insert', sqlstate); end;
  begin delete from public.profiles where id = '00000000-0000-4000-8000-0000000000a1'; insert into zz_out values ('profile_delete', 'allowed');
  exception when others then insert into zz_out values ('profile_delete', sqlstate); end;
  begin update public.app_config set max_circle_members = 99; insert into zz_out values ('config_update', 'allowed');
  exception when others then insert into zz_out values ('config_update', sqlstate); end;
  begin perform 1 from public.timezone_changes; insert into zz_out values ('tzchanges_read', 'allowed');
  exception when others then insert into zz_out values ('tzchanges_read', sqlstate); end;
  begin perform 1 from public.push_tokens; insert into zz_out values ('push_read', 'allowed');
  exception when others then insert into zz_out values ('push_read', sqlstate); end;
  begin update public.notification_prefs set quiet_hours_start = '22:00' where user_id = '00000000-0000-4000-8000-0000000000a1'; insert into zz_out values ('quiet_update', 'allowed');
  exception when others then insert into zz_out values ('quiet_update', sqlstate); end;
  -- a user with no claims at all (auth.uid() is null) sees nothing
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true);
  select count(*) into n from public.profiles;
  insert into zz_out values ('no_sub_profiles', n::text);
end $t$;

set local role anon;
do $t$
begin
  begin perform 1 from public.profiles; insert into zz_out values ('anon_profiles', 'allowed');
  exception when others then insert into zz_out values ('anon_profiles', sqlstate); end;
  begin perform 1 from public.app_config; insert into zz_out values ('anon_config', 'allowed');
  exception when others then insert into zz_out values ('anon_config', sqlstate); end;
end $t$;
set local role postgres;

select is((select string_agg(k || '=' || v, ' ' order by k) from zz_out where k in
           ('profiles_visible','other_profile_visible','config_visible','prefs_visible','no_sub_profiles')),
          'config_visible=1 no_sub_profiles=0 other_profile_visible=0 prefs_visible=1 profiles_visible=1',
          '35 a user sees only their own profile and prefs, the config, and nothing without a subject');
select is((select string_agg(k || '=' || v, ' ' order by k) from zz_out where k in
           ('own_name_update','other_name_update','own_prefs_update','other_prefs_update')),
          'other_name_update=0 other_prefs_update=42501 own_name_update=1 own_prefs_update=42501',
          '36 a user updates only their own display name and prefs');
select is((select string_agg(k || '=' || v, ' ' order by k) from zz_out where k in
           ('tz_update','avatar_update','deletion_flag','profile_insert','profile_delete','quiet_update')),
          'avatar_update=42501 deletion_flag=42501 profile_delete=42501 profile_insert=42501 quiet_update=42501 tz_update=42501',
          '37 no client write to timezone, avatar, deletion flag, insert, delete or quiet hours');
select is((select string_agg(k || '=' || v, ' ' order by k) from zz_out where k in
           ('config_update','tzchanges_read','push_read')),
          'config_update=42501 push_read=42501 tzchanges_read=42501',
          '38 no client access to config writes, timezone_changes or push_tokens');
select is((select string_agg(k || '=' || v, ' ' order by k) from zz_out where k like 'anon_%'),
          'anon_config=42501 anon_profiles=42501', '39 anon has no access');

-- account deletion cascades
delete from auth.users where id = '00000000-0000-4000-8000-0000000000c3';
select is((select count(*) from public.profiles where id = '00000000-0000-4000-8000-0000000000c3')
        + (select count(*) from public.notification_prefs where user_id = '00000000-0000-4000-8000-0000000000c3'),
          0::bigint, '40 deleting the auth user removes the profile and prefs');

select * from finish();
rollback;
