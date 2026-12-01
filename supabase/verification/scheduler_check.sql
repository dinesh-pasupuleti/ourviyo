-- Scheduler verification, step 2 of 3. READ ONLY: one SELECT returning one JSON document.
-- (`supabase db query` returns only the LAST statement's result, so this is a single statement.)
-- Run about 3 to 4 minutes after scheduler_start.sql:
--   supabase db query --remote=<ref> --read-only -f supabase/verification/scheduler_check.sql
-- Never returns response bodies or headers.
select jsonb_pretty(jsonb_build_object(
  'job', (select jsonb_build_object('jobid', jobid, 'schedule', schedule, 'active', active,
                                     'username', username, 'command', command)
            from cron.job where jobname = 'ourviyo_probe_1min'),
  -- most recent runs, with the gap (seconds) from the previous run; target about 60
  'runs', (select coalesce(jsonb_agg(jsonb_build_object('status', r.status, 'start', r.start_time,
                                                        'duration_ms', round(extract(epoch from (r.end_time - r.start_time)) * 1000),
                                                        'gap_s', r.gap) order by r.start_time desc), '[]'::jsonb)
             from (select status, start_time, end_time,
                          round(extract(epoch from (start_time - lag(start_time) over (order by start_time)))::numeric, 1) as gap
                     from cron.job_run_details
                    where jobid = (select jobid from cron.job where jobname = 'ourviyo_probe_1min')
                    order by start_time desc limit 6) r),
  'run_count', (select count(*) from cron.job_run_details
                 where jobid = (select jobid from cron.job where jobname = 'ourviyo_probe_1min')),
  'succeeded', (select count(*) from cron.job_run_details
                 where jobid = (select jobid from cron.job where jobname = 'ourviyo_probe_1min') and status = 'succeeded'),
  -- pg_net: the one outbound request should have a response (HTTP 200 expected); no body or headers returned
  'net_responses', (select coalesce(jsonb_agg(to_jsonb(x) - 'content' - 'headers' order by x.created desc), '[]'::jsonb)
                      from (select * from net._http_response order by created desc limit 3) x),
  'net_queue_rows', (select count(*) from net.http_request_queue),
  'job_run_details_rows_total', (select count(*) from cron.job_run_details),
  'cron_jobs_total', (select count(*) from cron.job),
  'vault_secrets', (select count(*) from vault.secrets),
  'checked_at', now()
)) as scheduler_check;
