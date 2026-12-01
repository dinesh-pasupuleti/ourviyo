-- MODIFIES REMOTE STATE: removes the probe's run history (and the probe job if it somehow still exists).
-- One atomic statement; refuses to delete more than 20 history rows.
do $cleanup$
declare n bigint;
begin
  select count(*) into n from cron.job_run_details where command like '%ourviyo_probe_cleanup%';
  if n > 20 then raise exception 'cleanup refused: % probe history rows', n; end if;
  delete from cron.job_run_details where command like '%ourviyo_probe_cleanup%';
  if exists (select 1 from cron.job where jobname = 'ourviyo_probe_cleanup') then
    perform cron.unschedule('ourviyo_probe_cleanup');
  end if;
end
$cleanup$;
