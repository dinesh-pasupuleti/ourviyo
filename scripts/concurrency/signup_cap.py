#!/usr/bin/env python3
"""Strict account cap under a real race (ourviyo-dev only; synthetic accounts, always cleaned up). Two phases:
  A. already-confirmed accounts created at once (the admin API path: insert trigger);
  B. unconfirmed accounts (the code-request path) confirmed at once (confirmation trigger).

  python3 -I scripts/concurrency/signup_cap.py [--racers 8] [--room 2]

Sets max_accounts to (confirmed real accounts + room), then starts `racers` sign-ups at the same instant, each one request = one
transaction holding its insert open for a second so the others must wait on the sign-up lock. Exactly `room` may succeed.
Cleanup (in `finally`) deletes only auth.users rows matching zz-conc-signup-%@example.invalid (refuses more than 40) and
restores max_accounts. Uses the helpers of run.py; the project reference is read from supabase/.temp/project-ref."""
import argparse, concurrent.futures as cf, importlib.util, os, sys

here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("ourviyo_conc", os.path.join(here, "run.py"))
run = importlib.util.module_from_spec(spec)
spec.loader.exec_module(run)

LIKE = "zz-conc-signup-%@example.invalid"
ap = argparse.ArgumentParser()
ap.add_argument("--racers", type=int, default=8)
ap.add_argument("--room", type=int, default=2)
args = ap.parse_args()
if not 2 <= args.racers <= 12 or not 1 <= args.room < args.racers:
    sys.exit("racers 2-12, room 1 up to racers-1")

saved = run.must("select max_accounts as m from public.app_config", readonly=True)[0]["m"]
ok = False
try:
    left = run.must(f"select count(*) as n from auth.users where email like '{LIKE}'", readonly=True)[0]["n"]
    if left:
        sys.exit("synthetic sign-up accounts are left over; clean them first")
    real = run.must("select count(*) as n from auth.users u where u.email_confirmed_at is not null and not private.is_demo_account(u.id)")[0]["n"]
    run.must(f"update public.app_config set max_accounts = {real + args.room}")
    now = run.must("select extract(epoch from clock_timestamp())::float8 as t", readonly=True)[0]["t"]
    start = round(now + run.LEAD, 3)

    def racer(i):
        sql = (f"select pg_sleep_until(to_timestamp({start}));\n"
               f"insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at) values (gen_random_uuid(), 'zz-conc-signup-{i}@example.invalid', '{{\"timezone\":\"UTC\"}}', now());\n"
               f"select 'created' as res, pg_sleep(1.0);")
        rows, err = run.query(sql)
        return "created" if not err else err

    with cf.ThreadPoolExecutor(max_workers=args.racers) as ex:
        results = list(ex.map(racer, range(1, args.racers + 1)))
    made = run.must(f"select count(*) as n from auth.users where email like '{LIKE}'", readonly=True)[0]["n"]
    refused = [r for r in results if r != "created"]
    print(f"racers {args.racers}, room {args.room}: created {results.count('created')}, rows present {made}, refused {len(refused)}")
    print("refusal text:", sorted({r[:70] for r in refused}))
    ok = made == args.room and results.count("created") == args.room and all("signup_full" in r for r in refused)
    # phase B: many unconfirmed accounts (always allowed), then everyone confirms at once
    run.must(f"delete from auth.users where email like '{LIKE}'")
    run.must("insert into auth.users (id, email, raw_user_meta_data) select gen_random_uuid(), 'zz-conc-signup-u' || g || '@example.invalid', '{\"timezone\":\"UTC\"}' "
             f"from generate_series(1, {args.racers}) g")
    unconfirmed_ok = run.must(f"select count(*) as n from auth.users where email like '{LIKE}' and email_confirmed_at is null", readonly=True)[0]["n"] == args.racers
    now = run.must("select extract(epoch from clock_timestamp())::float8 as t", readonly=True)[0]["t"]
    start = round(now + run.LEAD, 3)

    def confirmer(i):
        sql = (f"select pg_sleep_until(to_timestamp({start}));\n"
               f"update auth.users set email_confirmed_at = now() where email = 'zz-conc-signup-u{i}@example.invalid';\n"
               f"select 'confirmed' as res, pg_sleep(1.0);")
        rows, err = run.query(sql)
        return "confirmed" if not err else err

    with cf.ThreadPoolExecutor(max_workers=args.racers) as ex:
        results_b = list(ex.map(confirmer, range(1, args.racers + 1)))
    confirmed = run.must(f"select count(*) as n from auth.users where email like '{LIKE}' and email_confirmed_at is not null", readonly=True)[0]["n"]
    refused_b = [r for r in results_b if r != "confirmed"]
    print(f"phase B: {args.racers} unconfirmed accepted={unconfirmed_ok}, confirmed {results_b.count('confirmed')}, rows confirmed {confirmed}, refused {len(refused_b)} {sorted({r[:40] for r in refused_b})}")
    ok = ok and unconfirmed_ok and confirmed == args.room and results_b.count("confirmed") == args.room and all("signup_full" in r for r in refused_b)
finally:
    run.must(f"""do $c$ declare n int; begin
      select count(*) into n from auth.users where email like '{LIKE}';
      if n > 40 then raise exception 'cleanup refused: % synthetic users', n; end if;
      delete from auth.users where email like '{LIKE}';
      update public.app_config set max_accounts = {saved};
    end $c$;""")
    left = run.must(f"select count(*) as n from auth.users where email like '{LIKE}'", readonly=True)[0]["n"]
    print("cleanup: leftovers", left)
print("PASS" if ok else "FAIL")
sys.exit(0 if ok else 1)
