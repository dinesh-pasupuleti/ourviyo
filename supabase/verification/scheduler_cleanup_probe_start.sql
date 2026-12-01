-- Verifies that pg_cron really executes private.cleanup_job_history(). MODIFIES REMOTE STATE (one temporary job).
-- ourviyo-dev only, run with consent:  supabase db query --remote=<ref> -f supabase/verification/scheduler_cleanup_probe_start.sql --yes
-- SELF-EXPIRING (mandatory): the job runs every minute and unschedules ITSELF the first time it runs after its
-- deadline (3 minutes after creation). Check with scheduler_cleanup_probe_check.sql after about 4-5 minutes, then
-- remove its run history with scheduler_cleanup_probe_cleanup.sql. No secret, no URL, no table is created.
select cron.schedule(
  'ourviyo_probe_cleanup',
  '* * * * *',
  format($c$select case when now() > %L::timestamptz then cron.unschedule('ourviyo_probe_cleanup')::int else private.cleanup_job_history() end$c$,
         now() + interval '3 minutes'));
