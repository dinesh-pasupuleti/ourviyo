-- Notification reliability (audit of 17 December 2026, development). Two replaced functions, each with its previous body except:
--   * invoke_notifications waits 30 seconds for the dispatcher instead of 5. A cold dispatcher takes 6 to 8 seconds, so the scheduler
--     hung up before every reminder of the audited day was sent; they went out only because the runtime let the request finish.
--   * drop_unsendable_reminders records a reminder whose section already has a ready photo as `section_filled`. It was recorded as
--     `late`, the same as a reminder that was really missed. Which rows are closed, and when, is unchanged.
-- Rollback: supabase/rollback/20261221090000_notification_reliability.sql
set local role postgres;

create or replace function private.drop_unsendable_reminders(p_as_of timestamptz) returns integer
language plpgsql security definer set search_path = ''
as $$
declare v_n integer;
begin
  update public.capture_reminders x
     set status = 'skipped', skip_reason = case
           when x.send_at > p_as_of - interval '35 minutes' then 'quiet_hours'
           when exists (select 1 from public.daily_stories s join public.daily_posts d on d.circle_id = s.circle_id and d.local_date = s.local_date
                         where s.id = x.story_id and d.user_id = x.user_id and d.section = x.k and d.status = 'ready') then 'section_filled'
           else 'late' end
   where x.status = 'pending' and x.send_at <= p_as_of
     and (x.send_at <= p_as_of - interval '35 minutes'
          or exists (select 1 from public.member_day_windows w join public.notification_prefs np on np.user_id = x.user_id and np.quiet_hours_start is not null
                      where w.story_id = x.story_id and w.user_id = x.user_id and w.has_window
                        and (private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, p_as_of)
                             or private.in_quiet_hours(np.quiet_hours_start, np.quiet_hours_end, w.tz, x.send_at))));
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create or replace function private.invoke_notifications(p_as_of timestamptz default pg_catalog.clock_timestamp()) returns text
language plpgsql security definer set search_path = '' set statement_timeout = '10s'
as $$
declare v_url text; v_nonce text;
begin
  if not private.notify_work_due(p_as_of) then return null; end if;                              -- no work: no nonce, no request
  begin
    select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'notify_function_url';
  exception when others then return 'notify_vault_unreadable';
  end;
  if v_url is null or v_url !~ '^https://' then return 'notify_url_missing'; end if;
  v_nonce := private.notify_issue_nonce(p_as_of);
  if v_nonce is null then return 'notify_nonce_outstanding'; end if;
  begin
    perform net.http_post(url := v_url, body := '{}'::jsonb,
                          headers := pg_catalog.jsonb_build_object('Content-Type', 'application/json', 'x-notify-nonce', v_nonce),
                          timeout_milliseconds := 30000);
  exception when others then return 'notify_http_failed';
  end;
  return 'notify_invoked';
end $$;

revoke all on function private.drop_unsendable_reminders(timestamptz), private.invoke_notifications(timestamptz)
  from public, anon, authenticated, service_role;
