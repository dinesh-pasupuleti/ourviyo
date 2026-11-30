-- Scheduler verification, step 1 of 3 (PREPARED, NOT RUN). MODIFIES REMOTE STATE.
-- Requires the extension migration 20261128051400_enable_scheduler_extensions to be applied.
-- Needs explicit owner approval before it is run against ourviyo-dev only:
--   supabase db query --remote -f supabase/verification/scheduler_start.sql
--
-- Creates ONE temporary job that runs `select 1` every minute, and ONE pg_net request to a
-- public URL (HTTP 200 expected), which proves outbound HTTP from the database works. The repository
-- is public, so no project reference or URL is written here. No table, no secret, no product
-- object is created.

select cron.schedule('ourviyo_probe_1min', '* * * * *', $$select 1$$);

select net.http_get(url := 'https://supabase.com/') as pg_net_request_id;
