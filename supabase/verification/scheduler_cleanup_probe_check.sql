-- READ ONLY single SELECT: did the probe job run the cleanup function successfully, and has it removed itself?
select jsonb_pretty(jsonb_build_object(
  'probe_job_still_scheduled', (select count(*) from cron.job where jobname = 'ourviyo_probe_cleanup'),
  'permanent_cleanup_job', (select jsonb_build_object('schedule', schedule, 'active', active, 'username', username, 'command', command)
                              from cron.job where jobname = 'ourviyo_cleanup_daily'),
  'probe_runs', (select jsonb_build_object('total', count(*), 'succeeded', count(*) filter (where status = 'succeeded'),
                                           'failed', count(*) filter (where status = 'failed'))
                   from cron.job_run_details where command like '%ourviyo_probe_cleanup%'),
  'last_probe_error', (select return_message from cron.job_run_details where command like '%ourviyo_probe_cleanup%' and status = 'failed' order by start_time desc limit 1),
  'cron_jobs_total', (select count(*) from cron.job),
  'checked_at', now())) as probe_check;
