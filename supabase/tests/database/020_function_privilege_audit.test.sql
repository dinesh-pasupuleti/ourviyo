-- Standing guard: authorization audit of every application function (PREPARED, NOT YET RUN).
-- Applies to schemas `public` and `private`; extension-owned and Supabase-managed functions are
-- excluded. Run with: supabase test db --remote=<ref>   (ourviyo-dev only). Rolled back.
--
-- To intentionally expose a function to a role, add it to the allow-list below in a reviewed change,
-- in the same pull request as the migration that grants it.
begin;

set local role postgres;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;

create temp table zz_allowed_execute (fn regprocedure not null, role_name text not null) on commit drop;
-- insert into zz_allowed_execute values ('public.example_rpc(uuid)'::regprocedure, 'authenticated');

-- Migration 1 (app_config_and_identity)
insert into zz_allowed_execute values ('public.max_story_photos()'::regprocedure, 'authenticated');

-- Migration 3 (circles_and_membership): public RPC wrappers (invoker) and the private definer functions they call
insert into zz_allowed_execute values ('public.create_circle(text,smallint)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.create_invite(uuid,integer,integer)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.revoke_invite(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.redeem_invite(text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.leave_circle(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.remove_member(uuid,uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.set_photo_limit(uuid,smallint)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.cancel_pending_limit(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.is_circle_member(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.is_circle_owner(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_create_circle(text,smallint)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_create_invite(uuid,integer,integer)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_revoke_invite(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_redeem_invite(text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_leave_circle(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_remove_member(uuid,uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_set_photo_limit(uuid,smallint)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_cancel_pending_limit(uuid)'::regprocedure, 'authenticated');
-- migration 28: reporting and blocking
insert into zz_allowed_execute values ('private.is_hidden_from_me(uuid,uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.has_hidden_from_me(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_block_member(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.block_member(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_unblock_member(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.unblock_member(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_list_blocked_members()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.list_blocked_members()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_report_photo(uuid,text,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.report_photo(uuid,text,text)'::regprocedure, 'authenticated');

-- Migration 5 (submissions)
insert into zz_allowed_execute values ('public.begin_submission(uuid,uuid,uuid,text,text,integer,smallint,date)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.commit_submission(uuid,integer,integer,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.remove_submission(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.delete_contribution(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.get_submission_options()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_begin_submission(uuid,uuid,uuid,text,text,integer,smallint,date)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_commit_submission(uuid,integer,integer,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_remove_submission(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_delete_contribution(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_submission_options()'::regprocedure, 'authenticated');

-- Migration 6 (access_predicates_and_policies)
insert into zz_allowed_execute values ('public.get_contributor_profiles()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.is_story_viewable(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.is_author_accessible(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.can_see_contributor(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.member_first_eligible(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.is_manifest_servable(uuid,integer)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.can_write_photo(text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_contributor_profiles()'::regprocedure, 'authenticated');

-- Migration 16 (image access; can_read_photo was dropped there)
insert into zz_allowed_execute values ('public.authorize_image_access(uuid[],text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_authorize_image_access(uuid[],text)'::regprocedure, 'authenticated');

-- Migration 23 (story_read_access, Phase 5): read API for highlights and memories
insert into zz_allowed_execute values ('public.get_story(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_story(uuid)'::regprocedure, 'authenticated');
-- Engagement features (20261223090000): reactions, comments, streaks, weekly rewinds
insert into zz_allowed_execute values ('public.set_photo_reaction(uuid,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_set_photo_reaction(uuid,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.get_photo_social(uuid[])'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_photo_social(uuid[])'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.list_photo_reactions(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_list_photo_reactions(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.add_photo_comment(uuid,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_add_photo_comment(uuid,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.list_photo_comments(uuid,timestamptz,integer)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_list_photo_comments(uuid,timestamptz,integer)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.delete_photo_comment(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_delete_photo_comment(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.report_comment(uuid,text,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_report_comment(uuid,text,text)'::regprocedure, 'authenticated');
-- migration 20261226090000: comment replies and social notification preferences
insert into zz_allowed_execute values ('public.add_photo_reply(uuid,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_add_photo_reply(uuid,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.list_photo_threads(uuid,timestamptz,integer)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_list_photo_threads(uuid,timestamptz,integer)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.list_comment_replies(uuid,timestamptz,integer)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_list_comment_replies(uuid,timestamptz,integer)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.locate_comment(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_locate_comment(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.social_notifications_available()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_social_notifications_available()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.set_social_notification_prefs(boolean,boolean)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_set_social_notification_prefs(boolean,boolean)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.get_circle_streak(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_circle_streak(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.list_week_rewinds(uuid,integer)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_list_week_rewinds(uuid,integer)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.get_mystery_photos(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_mystery_photos(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.answer_mystery(uuid,uuid,uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_answer_mystery(uuid,uuid,uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.skip_mystery(uuid,uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_skip_mystery(uuid,uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.mark_story_opened(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_mark_story_opened(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.get_opened_stories(uuid[])'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_opened_stories(uuid[])'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.get_avatars(uuid[])'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_avatars(uuid[])'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.authorize_avatar_access(uuid[])'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_authorize_avatar_access(uuid[])'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.begin_avatar_upload()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_begin_avatar_upload()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.set_avatar(text,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_set_avatar(text,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.set_display_name(text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_set_display_name(text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.can_write_avatar(text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.get_circle_participation(uuid,date)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_circle_participation(uuid,date)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.get_circle_milestones()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_circle_milestones()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.list_memories(uuid,date,uuid,integer)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_list_memories(uuid,date,uuid,integer)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.list_memory_months(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_list_memory_months(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.get_highlight_status()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_highlight_status()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.is_author_active(uuid)'::regprocedure, 'authenticated');

-- Migration 26 (notification_foundation, Phase 6): token registration, quiet hours, account tag
insert into zz_allowed_execute values ('public.set_push_opt_in(boolean)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_set_push_opt_in(boolean)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.set_notification_toggles(boolean,boolean)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_set_notification_toggles(boolean,boolean)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.set_quiet_hours(time,time)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_set_quiet_hours(time,time)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.get_notification_tag()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_notification_tag()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.register_push_token(text,text)'::regprocedure, 'authenticated');
-- owner controls (migration 33): the app's status call, and the request gate every API role runs
insert into zz_allowed_execute values ('public.app_status()'::regprocedure, 'authenticated');
-- Migration 34: signed-out registration status (global state only)
insert into zz_allowed_execute values ('public.registration_status()'::regprocedure, 'anon'), ('public.registration_status()'::regprocedure, 'authenticated'),
  ('private.api_registration_status()'::regprocedure, 'anon'), ('private.api_registration_status()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.api_gate()'::regprocedure, 'anon');
insert into zz_allowed_execute values ('public.api_gate()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.api_gate()'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.refuse_in_maintenance()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_app_status()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_register_push_token(text,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.unregister_push_token(text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_unregister_push_token(text)'::regprocedure, 'authenticated');

-- Migration 27 (notification_dispatch, Phase 6): dispatcher entry points, service_role only (Edge Function send-notifications)
insert into zz_allowed_execute values ('public.notify_claim(text)'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_notify_claim(text)'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('public.notify_recheck(uuid[])'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_notify_recheck(uuid[])'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('public.notify_complete(uuid,jsonb,boolean)'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_notify_complete(uuid,jsonb,boolean)'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('public.notify_release(uuid)'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_notify_release(uuid)'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('public.notify_receipts_due(integer)'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_notify_receipts_due(integer)'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('public.notify_settle_receipts(jsonb)'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_notify_settle_receipts(jsonb)'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('public.notify_status()'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_notify_status()'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('public.notify_note_credential_error()'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_notify_note_credential_error()'::regprocedure, 'service_role');

-- Migration 17 (cleanup consumer): service-role-only RPCs (public invoker wrappers over private definers)
insert into zz_allowed_execute values ('public.claim_cleanup(text)'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('public.complete_cleanup(uuid,bigint[])'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('public.fail_cleanup(uuid,bigint,text)'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('public.requeue_dead_cleanup(bigint[])'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('public.get_cleanup_status()'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_claim_cleanup(text)'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_complete_cleanup(uuid,bigint[])'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_fail_cleanup(uuid,bigint,text)'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_requeue_dead_cleanup(bigint[])'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_get_cleanup_status()'::regprocedure, 'service_role');

-- Migration 18 (capture eligibility): begin/commit signatures replaced above; new read RPCs
insert into zz_allowed_execute values ('public.get_submission_state(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_submission_state(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.list_my_contributions(date,integer,timestamptz,uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_list_my_contributions(date,integer,timestamptz,uuid)'::regprocedure, 'authenticated');

-- Migration 19 (strict sections): get_today_sections; the options, state and list RPCs keep their signatures
insert into zz_allowed_execute values ('public.get_today_sections()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_today_sections()'::regprocedure, 'authenticated');
-- Migration 20261222110000 (late joiner notice): the caller's own circles that have not opened yet
insert into zz_allowed_execute values ('public.get_waiting_circles()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_waiting_circles()'::regprocedure, 'authenticated');
-- travel re-frame (28 December 2026): the caller's own schedule notice
insert into zz_allowed_execute values ('public.get_schedule_notice()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_schedule_notice()'::regprocedure, 'authenticated');

-- Migration 20 (section expectation): begin signatures replaced above (two optional parameters); the read RPCs keep their names and arguments

-- Migration 21 (camera capture eligibility): no new allow-list row. private.claim_section_reminders and the replaced begin core have NO
-- execute grant for any client role, service_role included; the second assertion below fails if one ever appears.

-- Migration 7 (deletion_and_jobs)
insert into zz_allowed_execute values ('public.delete_circle(uuid,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.request_account_deletion()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_delete_circle(uuid,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_request_account_deletion()'::regprocedure, 'authenticated');

-- Migration 8 (onboarding)
insert into zz_allowed_execute values ('public.complete_onboarding(text,text,boolean)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.set_timezone(text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_complete_onboarding(text,text,boolean)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_set_timezone(text)'::regprocedure, 'authenticated');

-- Migration 10 (circle members, rename, gate)
insert into zz_allowed_execute values ('public.get_circle_members(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.rename_circle(uuid,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_circle_members(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_rename_circle(uuid,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.account_is_active(uuid)'::regprocedure, 'authenticated');

-- Migration 12 (account deletion)
insert into zz_allowed_execute values ('public.get_deletion_status()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_deletion_status()'::regprocedure, 'authenticated');

-- Migration 11 (ownership transfer requests)
insert into zz_allowed_execute values ('public.request_ownership_transfer(uuid,uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_request_ownership_transfer(uuid,uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.cancel_ownership_transfer(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_cancel_ownership_transfer(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.decline_ownership_transfer(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_decline_ownership_transfer(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.accept_ownership_transfer(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_accept_ownership_transfer(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.get_circle_transfer_request(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_circle_transfer_request(uuid)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.get_incoming_transfer_requests()'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_get_incoming_transfer_requests()'::regprocedure, 'authenticated');

-- Migration 20261220090000 (web push): two client RPCs for authenticated, two dispatcher entry points for service_role
insert into zz_allowed_execute values ('public.register_web_push_subscription(text,text,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_register_web_push_subscription(text,text,text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.unregister_web_push_subscription(text)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_unregister_web_push_subscription(text)'::regprocedure, 'authenticated');
-- migration 20261221100000: device receipts of web pushes
insert into zz_allowed_execute values ('public.record_web_push_events(jsonb)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('private.api_record_web_push_events(jsonb)'::regprocedure, 'authenticated');
insert into zz_allowed_execute values ('public.notify_claim_transports(text,text[])'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_notify_claim_transports(text,text[])'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('public.notify_recheck_targets(uuid[],text[])'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_notify_recheck_targets(uuid[],text[])'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('public.notify_claim_targets(uuid[])'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_notify_claim_targets(uuid[])'::regprocedure, 'service_role');
-- notification content (28 December 2026)
insert into zz_allowed_execute values ('public.notify_claim_content(uuid[])'::regprocedure, 'service_role');
insert into zz_allowed_execute values ('private.api_notify_claim_content(uuid[])'::regprocedure, 'service_role');

select plan(4);

select is_empty(
  $q$
  select p.oid::regprocedure::text as function_executable_by_public
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'private')
     and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
     and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                  where a.privilege_type = 'EXECUTE' and a.grantee = 0)
  $q$,
  'no application function is executable by PUBLIC'
);

select is_empty(
  $q$
  select p.oid::regprocedure::text || ' -> ' || a.grantee::regrole::text as unlisted_execute_grant
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
   where n.nspname in ('public', 'private')
     and a.privilege_type = 'EXECUTE'
     and a.grantee in ('anon'::regrole, 'authenticated'::regrole, 'service_role'::regrole)
     and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
     and not exists (select 1 from zz_allowed_execute z
                      where z.fn = p.oid::regprocedure and z.role_name = a.grantee::regrole::text)
  $q$,
  'Data API roles can execute only allow-listed application functions'
);

select is_empty(
  $q$
  select p.oid::regprocedure::text as unsafe_security_definer
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where p.prosecdef
     and n.nspname in ('public', 'private')
     and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
     and (pg_get_userbyid(p.proowner)::text <> 'postgres'
          or not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) c
                          where c in ('search_path=""', 'search_path=')))
  $q$,
  'every security definer function is owned by postgres and has an empty search_path'
);

select is_empty(
  $q$
  select p.oid::regprocedure::text as security_definer_in_exposed_schema
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where p.prosecdef
     and n.nspname = 'public'
     and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
  $q$,
  'no security definer function lives in the exposed public schema'
);

select * from finish();
rollback;
