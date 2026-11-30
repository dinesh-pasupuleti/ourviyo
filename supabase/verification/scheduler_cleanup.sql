-- Scheduler verification, step 3 of 3 (PREPARED, NOT RUN). MODIFIES REMOTE STATE.
-- Needs explicit owner approval, ourviyo-dev only:
--   supabase db query --remote -f supabase/verification/scheduler_cleanup.sql
--
-- Removes the probe job and its run history so the project returns to its baseline.

delete from cron.job_run_details
 where jobid = (select jobid from cron.job where jobname = 'ourviyo_probe_1min');

select cron.unschedule('ourviyo_probe_1min');

-- Confirm nothing is left.
select count(*) as remaining_probe_jobs from cron.job where jobname = 'ourviyo_probe_1min';
