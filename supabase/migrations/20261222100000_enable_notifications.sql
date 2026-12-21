-- Turns notifications on for production (release of 22 December 2026): Android (Expo push) and the iPhone web app (Web Push).
-- Run on production only after the Edge Function secrets exist (EXPO_ACCESS_TOKEN and the WEB_PUSH_* set) and send-notifications is deployed.
-- Development already has both on. Rollback: supabase/rollback/20261222100000_enable_notifications.sql
update public.app_config set notifications_enabled = true, web_push_enabled = true where true;
