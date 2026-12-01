-- Scheduler verification, step 3 of 3. MODIFIES REMOTE STATE (removes the probe's artifacts).
--   supabase db query --remote=<ref> -f supabase/verification/scheduler_cleanup.sql --yes
--
-- ONE atomic statement: removes the probe job's run history, the pg_net response created during the probe
-- window, and the probe job itself. Safety: it refuses (and changes nothing) if more than 5 pg_net responses
-- would be deleted, so it can never wipe real pg_net history.
do $cleanup$
declare
  jid bigint;
  t0 timestamptz;
  n bigint;
begin
  select jobid into jid from cron.job where jobname = 'ourviyo_probe_1min';
  select min(start_time) into t0 from cron.job_run_details where jobid = jid;

  select count(*) into n from net._http_response
   where created >= coalesce(t0, now() - interval '30 minutes') - interval '10 minutes';
  if n > 5 then
    raise exception 'cleanup refused: % pg_net responses fall in the probe window', n;
  end if;

  delete from net._http_response
   where created >= coalesce(t0, now() - interval '30 minutes') - interval '10 minutes';
  delete from cron.job_run_details where jobid = jid;
  if jid is not null then
    perform cron.unschedule(jid);
  end if;
end
$cleanup$;
