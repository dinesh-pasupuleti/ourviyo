-- Scheduler verification, step 2 of 3 (PREPARED, NOT RUN). READ ONLY.
-- Run about 3 to 4 minutes after scheduler_start.sql:
--   supabase db query --remote --read-only -f supabase/verification/scheduler_check.sql

-- The job, as registered.
select jobid, jobname, schedule, active, database, username
  from cron.job where jobname = 'ourviyo_probe_1min';

-- Recent runs and the gap between consecutive runs (target: about 60 s; at least 3 runs).
select runid, status, return_message, start_time, end_time,
       end_time - start_time as duration,
       start_time - lag(start_time) over (order by start_time) as gap_from_previous
  from cron.job_run_details
 where jobid = (select jobid from cron.job where jobname = 'ourviyo_probe_1min')
 order by start_time desc
 limit 6;

-- pg_net: the outbound request should have a response (HTTP 200 expected from the public URL).
select id, status_code, error_msg, created
  from net._http_response order by created desc limit 3;

-- Size of the run history (informs the daily cleanup rule) and Vault access (expected 0 secrets).
select count(*) as job_run_details_rows from cron.job_run_details;
select count(*) as vault_secrets from vault.secrets;
