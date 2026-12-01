-- Scheduler verification, step 1 of 3. MODIFIES REMOTE STATE.
-- Requires the extension migration 20261128051400_enable_scheduler_extensions to be applied.
-- ourviyo-dev only. Run with consent:
--   supabase db query --remote=<ref> -f supabase/verification/scheduler_start.sql --yes
--
-- SELF-EXPIRING (mandatory for every temporary scheduler probe): after the first scheduler probe ran for about
-- eleven hours instead of a few minutes, a temporary job must remove itself. This job unschedules itself the first
-- time it runs after its deadline (10 minutes after creation), so it can never be left running.
-- NOTE: the self-expiry text below was added after that run and has not been executed yet; the next use must
-- confirm in scheduler_check.sql that `job` becomes null by itself, then run scheduler_cleanup.sql.
--
-- Creates ONE temporary job that runs `select 1` every minute until its deadline, and ONE pg_net request to a
-- public URL (HTTP 200 expected), which proves outbound HTTP from the database works. The repository is public,
-- so no project reference or URL is written here. No table, no secret, no product object is created.

select cron.schedule(
  'ourviyo_probe_1min',
  '* * * * *',
  format($c$select case when now() > %L::timestamptz then cron.unschedule('ourviyo_probe_1min')::int else 1 end$c$,
         now() + interval '10 minutes'));

select net.http_get(url := 'https://supabase.com/') as pg_net_request_id;
