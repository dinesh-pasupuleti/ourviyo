#!/usr/bin/env python3
"""Key-free dispatch chain check against ourviyo-dev: scheduler tick -> pg_net -> deployed send-notifications -> Data API (where
`safeupdate` applies, unlike this runner's direct SQL) -> Expo with FAKE tokens. Synthetic data only, always cleaned up.

  python3 -I scripts/concurrency/chain.py

The kill switch is ON only while waiting and is restored to OFF on every exit path. It complements notify-e2e.mjs --chain (which also
needs the privileged key); it does not replace that suite's authorization checks."""
import os, sys, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import run as r  # noqa: E402 - the runner's fixtures and guarded cleanup

WAIT = 240


def main():
    saved = r.must("select max_circle_members, max_circles_per_user, notifications_enabled, daily_notification_cap from public.app_config", readonly=True)[0]
    if saved["notifications_enabled"]:
        print("refusing to start: the kill switch is not OFF"); return 2
    if r.leftovers()[0] or r.must("select count(*) as n from public.push_tokens", readonly=True)[0]["n"]:
        print("refusing to start: synthetic users or device tokens already exist (a real token must never be in scope)"); return 2
    checks = []
    try:
        last = r.must("select coalesce(max(id), 0) as n from net._http_response", readonly=True)[0]["n"]
        _, story, _ = r.notify_story([1, 2])
        r.must(f"update public.story_member_reveals set reveal_at = now() - interval '1 minute' where story_id = '{story}';")
        print(f"kill switch ON; waiting for the scheduled tick (up to {WAIT} s)")
        t0, st = time.time(), None
        while time.time() - t0 < WAIT:
            st = r.must(f"select count(*) as n, count(*) filter (where notify_status in ('pending', 'claimed')) as open, "
                        f"string_agg(notify_status || ':' || coalesce(notify_skip_reason, '-'), ',') as s from public.story_member_reveals where story_id = '{story}'", readonly=True)[0]
            if st["open"] == 0:
                break
            time.sleep(10)
        left = r.must(f"select (select count(*) from public.push_tokens) as tokens, (select count(*) from public.notification_claims where {r.SYN} and state in ('claimed', 'dispatching')) as stuck", readonly=True)[0]
        http = r.must(f"select string_agg(distinct coalesce(status_code::text, 'none'), ',') as s from net._http_response where id > {last} and content like '%ok%'", readonly=True)[0]["s"]
        bad = r.must(f"select count(*) as n from net._http_response where id > {last} and status_code >= 400", readonly=True)[0]["n"]
        checks = [("both highlight notifications reached a final state", st["n"] == 2 and st["open"] == 0, st),
                  ("Expo answered for both fake tokens", st["s"] is not None and all(x in ("sent:-", "skipped:no_registered_device") for x in st["s"].split(",")), st["s"]),
                  ("no claim stuck; unregistered tokens removed", left["stuck"] == 0 and ("no_registered_device" not in (st["s"] or "") or left["tokens"] == 0), left),
                  ("the deployed function answered 200 and never an error", http == "200" and bad == 0, f"ok-status={http} errors={bad}")]
    finally:
        r.cleanup(saved)
        end = r.must(f"select (select notifications_enabled from public.app_config) as enabled, (select count(*) from public.push_tokens) as tokens", readonly=True)[0]
        checks.append(("cleanup: no synthetic user or token, kill switch OFF", r.leftovers()[0] == 0 and end["tokens"] == 0 and end["enabled"] is False, end))
        for name, ok, detail in checks:
            print(f"{'PASS' if ok else 'FAIL'}  {name}  [{detail}]")
    return 0 if len(checks) == 5 and all(ok for _, ok, _ in checks) else 1


if __name__ == "__main__":
    sys.exit(main())
