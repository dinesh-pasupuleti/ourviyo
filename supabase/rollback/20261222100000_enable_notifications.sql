-- Rollback of 20261222100000_enable_notifications.sql: the kill switch. Pending work is kept; nothing is sent while it is off.
update public.app_config set notifications_enabled = false, web_push_enabled = false where true;
