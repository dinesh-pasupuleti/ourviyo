#!/usr/bin/env python3
"""Concurrency tests against ourviyo-dev (synthetic data only, committed, always cleaned up).

  python3 -I scripts/concurrency/run.py [--repeat N] [scenario ...]

How it works (no extra dependency, no password: it uses the already-authorized `supabase db query`):
  * Each racer is ONE `supabase db query` request = one session and one transaction (verified).
  * A shared absolute start instant (server clock + lead time) is the barrier: every racer runs
    `pg_sleep_until(start)` first, so they contend at the same moment.
  * Each racer holds its transaction open for HOLD seconds AFTER the RPC returns (pg_sleep in the same SELECT),
    so the loser always overlaps the winner's locks and must wait on the circle/user lock. Bounded waits:
    HOLD * racers stays below the RPC lock_timeout (5 s).
  * Racers impersonate a user with request.jwt.claims + `set local role authenticated` and call the public RPCs.
  * Setup and cleanup are plain requests. Cleanup deletes only rows owned by users whose email matches
    zz-conc-*@example.invalid, refuses to delete more than 40 users, and restores app_config. It runs in `finally`.
The project reference is read from supabase/.temp/project-ref at run time and is never printed or committed.
"""
import argparse, concurrent.futures as cf, json, os, re, subprocess, sys, tempfile, time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
REF = open(os.path.join(ROOT, "supabase", ".temp", "project-ref"), encoding="utf-8").read().strip()
TMP = tempfile.mkdtemp(prefix="ov_conc_")
HOLD = 1.0
LEAD = 14        # seconds between "now" and the shared start instant (covers CLI start-up of all racers)
EMAIL_LIKE = "zz-conc-%@example.invalid"


def uid(n):
    return f"00000000-0000-4000-8000-0000000c{n:04x}"


_seq = 0


def query(sql, readonly=False):
    """Run one request. Returns (rows, error_message)."""
    global _seq
    _seq += 1
    path = os.path.join(TMP, f"q{_seq}.sql")
    open(path, "w", encoding="utf-8").write(sql)
    cmd = ["supabase", "db", "query", f"--remote={REF}", "-f", path]
    cmd += ["--read-only"] if readonly else ["--yes"]
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    out = p.stdout + p.stderr
    i = out.find("{")
    try:
        d, _ = json.JSONDecoder().raw_decode(out[i:])
    except Exception:
        return None, "unparseable: " + out[:300].replace("\n", " ")
    if "rows" in d:
        return d["rows"], None
    msg = (d.get("error") or {}).get("message", "")
    m = re.search(r"ERROR:\s+(\w+):\s+(.*?)(?:\\n|\s+CONTEXT:|\s+LINE \d|$)", msg)
    return None, f"{m.group(1)} {m.group(2)}".strip() if m else msg[:300]


def must(sql, readonly=False):
    rows, err = query(sql, readonly)
    if err:
        raise RuntimeError("setup/verify failed: " + err)
    return rows


def claims(n):
    return f"select set_config('request.jwt.claims', '{{\"sub\":\"{uid(n)}\",\"role\":\"authenticated\"}}', true);"


def as_user(n, final_select):
    """Setup helper: run a SELECT as user n via the definer implementation (committed)."""
    return must(claims(n) + "\n" + final_select)


def racer_sql(start_epoch, n, expr):
    """Wait for the barrier, impersonate user n, run `expr` (a SELECT returning res), hold the txn open."""
    return (f"select pg_sleep_until(to_timestamp({start_epoch}));\n"
            f"set local role authenticated;\n"
            + claims(n) + "\n"
            f"select ({expr}) as res, pg_sleep({HOLD});")


def race(specs):
    """specs: list of (user number, SELECT-expression). Returns list of result strings in spec order."""
    now = must("select extract(epoch from clock_timestamp())::float8 as t", readonly=True)[0]["t"]
    start = round(now + LEAD, 3)
    with cf.ThreadPoolExecutor(max_workers=len(specs)) as ex:
        futs = [ex.submit(query, racer_sql(start, n, e)) for n, e in specs]
        res = [f.result() for f in futs]
    return [("ERR " + err) if err else str(rows[0]["res"]) for rows, err in res]


def setup_users(count):
    must(f"insert into auth.users (id, email) select ('00000000-0000-4000-8000-0000000c' || lpad(to_hex(n), 4, '0'))::uuid, "
         f"'zz-conc-' || n || '@example.invalid' from generate_series(1, {count}) n;")


def cleanup(saved_cfg):
    must(f"""do $c$ declare n int; begin
      select count(*) into n from auth.users where email like '{EMAIL_LIKE}';
      if n > 40 then raise exception 'cleanup refused: % synthetic users', n; end if;
      delete from public.circles where owner_id in (select id from auth.users where email like '{EMAIL_LIKE}');
      delete from auth.users where email like '{EMAIL_LIKE}';
      update public.app_config set max_circle_members = {saved_cfg['max_circle_members']},
                                   max_circles_per_user = {saved_cfg['max_circles_per_user']};
    end $c$;""")


def leftovers():
    r = must(f"select (select count(*) from auth.users where email like '{EMAIL_LIKE}') as u, "
             f"(select count(*) from public.circles) as c", readonly=True)[0]
    return r["u"], r["c"]


def circle_and_invite(owner, uses=20):
    r = as_user(owner, f"with c as (select private.api_create_circle('Conc', null::smallint) as id) "
                       f"select c.id::text as id, private.api_create_invite(c.id, 24, {uses}) as code from c;")[0]
    return r["id"], r["code"]


def redeem(code):
    return f"select (select status from public.redeem_invite('{code}'))"


def count_open(circle):
    return must(f"select count(*) as n from public.circle_memberships where circle_id = '{circle}' and left_at is null", readonly=True)[0]["n"]


# ----- scenarios ------------------------------------------------------------------------------------
def s_join_at_limit():
    """Four users race for the last slot of a circle capped at 3: exactly one ok, three circle_full."""
    must("update public.app_config set max_circle_members = 3;")
    setup_users(6)
    circle, code = circle_and_invite(1, uses=3)
    assert as_user(2, f"select (select status from public.redeem_invite('{code}')) as s")[0]["s"] == "ok"
    res = race([(n, redeem(code)) for n in (3, 4, 5, 6)])
    used = must(f"select used_count as n from public.circle_invites where circle_id = '{circle}'", readonly=True)[0]["n"]
    ok = sorted(res) == ["circle_full", "circle_full", "circle_full", "ok"] and count_open(circle) == 3 and used == 2
    return ok, f"results={sorted(res)} open={count_open(circle)} used_count={used}"


def s_circle_cap():
    """One user with 4 circles creates 4 more in parallel: exactly one succeeds, the user ends with 5."""
    setup_users(2)
    as_user(1, "select private.api_create_circle('c1', null::smallint), private.api_create_circle('c2', null::smallint), "
               "private.api_create_circle('c3', null::smallint), private.api_create_circle('c4', null::smallint);")
    res = race([(1, "select public.create_circle('race')::text") for _ in range(4)])
    n = must(f"select count(*) as n from public.circle_memberships where user_id = '{uid(1)}' and left_at is null", readonly=True)[0]["n"]
    wins = [r for r in res if re.fullmatch(r"[0-9a-f-]{36}", r)]
    losses = [r for r in res if r == "ERR P0001 circle_limit_reached"]
    return len(wins) == 1 and len(losses) == 3 and n == 5, f"wins={len(wins)} losses={len(losses)} circles={n} raw={sorted(set(res) - set(wins))}"


def s_double_redeem_same_user():
    """One user redeems the same multi-use invite three times at once: one ok, two already_member, one use consumed."""
    setup_users(2)
    circle, code = circle_and_invite(1, uses=5)
    res = race([(2, redeem(code)) for _ in range(3)])
    used = must(f"select used_count as n from public.circle_invites where circle_id = '{circle}'", readonly=True)[0]["n"]
    mine = must(f"select count(*) as n from public.circle_memberships where circle_id = '{circle}' and user_id = '{uid(2)}' and left_at is null", readonly=True)[0]["n"]
    return sorted(res) == ["already_member", "already_member", "ok"] and used == 1 and mine == 1, f"results={sorted(res)} used_count={used} open_periods={mine}"


def s_single_use_two_users():
    """Two users race for a one-use invite: one ok, one invalid, used_count 1, one new member."""
    setup_users(3)
    circle, code = circle_and_invite(1, uses=1)
    res = race([(2, redeem(code)), (3, redeem(code))])
    used = must(f"select used_count as n from public.circle_invites where circle_id = '{circle}'", readonly=True)[0]["n"]
    return sorted(res) == ["invalid", "ok"] and used == 1 and count_open(circle) == 2, f"results={sorted(res)} used_count={used} open={count_open(circle)}"


def s_redeem_vs_create_at_cap():
    """A user at 4 circles redeems an invite and creates a circle at once: exactly one gets the 5th slot."""
    setup_users(3)
    _, code = circle_and_invite(1)
    as_user(2, "select private.api_create_circle('c1', null::smallint), private.api_create_circle('c2', null::smallint), "
               "private.api_create_circle('c3', null::smallint), private.api_create_circle('c4', null::smallint);")
    res = race([(2, redeem(code)), (2, "select public.create_circle('race')::text")])
    n = must(f"select count(*) as n from public.circle_memberships m join public.circles c on c.id = m.circle_id "
             f"where m.user_id = '{uid(2)}' and m.left_at is null and c.deleted_at is null", readonly=True)[0]["n"]
    ok = n == 5 and ((res[0] == "ok" and res[1] == "ERR P0001 circle_limit_reached") or
                     (res[0] == "circle_limit" and re.fullmatch(r"[0-9a-f-]{36}", res[1]) is not None))
    return ok, f"redeem={res[0]} create={res[1][:40]} circles={n}"


SCENARIOS = {f.__name__[2:]: f for f in (s_join_at_limit, s_circle_cap, s_double_redeem_same_user,
                                         s_single_use_two_users, s_redeem_vs_create_at_cap)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repeat", type=int, default=1)
    ap.add_argument("names", nargs="*")
    a = ap.parse_args()
    names = a.names or list(SCENARIOS)
    saved = must("select max_circle_members, max_circles_per_user from public.app_config", readonly=True)[0]
    u0, c0 = leftovers()
    if u0 != 0:
        print(f"refusing to start: {u0} synthetic users already exist; run cleanup first"); return 2
    failed = 0
    try:
        for rep in range(1, a.repeat + 1):
            for name in names:
                t = time.time()
                try:
                    ok, detail = SCENARIOS[name]()
                except Exception as e:  # noqa: BLE001 - report and continue to cleanup
                    ok, detail = False, f"exception: {e}"
                finally:
                    cleanup(saved)
                print(f"{'PASS' if ok else 'FAIL'}  run {rep}  {name}  ({time.time() - t:.0f}s)  {detail}")
                failed += 0 if ok else 1
    finally:
        cleanup(saved)
        u, c = leftovers()
        print(f"cleanup check: synthetic users={u}, circles={c} (circles before: {c0}), config restored to {dict(saved)}")
    print("RESULT:", "ALL PASS" if failed == 0 else f"{failed} FAILED")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
