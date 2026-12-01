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
import argparse, concurrent.futures as cf, json, os, re, subprocess, sys, tempfile, time, uuid as uuidlib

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
    must(f"update public.profiles set onboarded_at = now(), age_confirmed_at = now() where id in (select id from auth.users where email like '{EMAIL_LIKE}');")


def cleanup(saved_cfg):
    must(f"""do $c$ declare n int; begin
      select count(*) into n from auth.users where email like '{EMAIL_LIKE}';
      if n > 40 then raise exception 'cleanup refused: % synthetic users', n; end if;
      -- Storage blocks direct deletes unless this transaction-local flag is set; only synthetic FAKE rows (no file exists in
      -- the Storage backend) whose first path segment is a synthetic circle id are removed.
      perform set_config('storage.allow_delete_query', 'true', true);
      delete from storage.objects where bucket_id = 'photos' and split_part(name, '/', 1) in
        (select c.id::text from public.circles c where c.owner_id in (select id from auth.users where email like '{EMAIL_LIKE}'));
      delete from public.storage_cleanup_queue where split_part(path, '/', 1) in
        (select c.id::text from public.circles c where c.owner_id in (select id from auth.users where email like '{EMAIL_LIKE}'));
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


def new_circle(owner):
    return as_user(owner, "select private.api_create_circle('Conc', null::smallint)::text as id")[0]["id"]


def begin_expr(circle, req, replaces=None):
    rep = f"'{replaces}'::uuid" if replaces else "null::uuid"
    return f"select (select post_id::text || '|' || status from public.begin_submission('{circle}'::uuid, '{req}'::uuid, {rep}))"


def fake_objects(post):
    must(f"insert into storage.objects (bucket_id, name) select 'photos', display_path from public.daily_posts where id = '{post}' "
         f"union all select 'photos', thumb_path from public.daily_posts where id = '{post}';")


def ready_post(owner, circle):
    r = as_user(owner, f"select post_id::text as id from private.api_begin_submission('{circle}'::uuid, '{uuidlib.uuid4()}'::uuid, null)")[0]["id"]
    fake_objects(r)
    as_user(owner, f"select private.api_commit_submission('{r}'::uuid, 1080, 1440, null, null) as s")
    return r


def s_submit_capacity():
    """Six parallel new submissions against a limit of 4: exactly four pending, two daily_limit_reached, slots 1..4."""
    setup_users(2)
    circle = new_circle(1)
    res = race([(1, begin_expr(circle, uuidlib.uuid4())) for _ in range(6)])
    ok = [r for r in res if r.endswith("|pending")]
    lost = [r for r in res if r == "ERR P0001 daily_limit_reached"]
    slots = must(f"select string_agg(slot::text, ',' order by slot) as s from public.daily_posts where circle_id = '{circle}' and status = 'pending'", readonly=True)[0]["s"]
    return len(ok) == 4 and len(lost) == 2 and slots == "1,2,3,4", f"pending={len(ok)} refused={len(lost)} slots={slots} raw={sorted(set(res) - set(ok))}"


def s_replace_race():
    """Three parallel replacements of one ready photo: exactly one pending replacement, two replacement_in_progress."""
    setup_users(2)
    circle = new_circle(1)
    target = ready_post(1, circle)
    res = race([(1, begin_expr(circle, uuidlib.uuid4(), target)) for _ in range(3)])
    ok = [r for r in res if r.endswith("|pending")]
    lost = [r for r in res if r == "ERR P0001 replacement_in_progress"]
    n = must(f"select count(*) as n from public.daily_posts where replaces_post_id = '{target}' and status = 'pending'", readonly=True)[0]["n"]
    return len(ok) == 1 and len(lost) == 2 and n == 1, f"ok={len(ok)} in_progress={len(lost)} pending_rows={n} raw={sorted(set(res) - set(ok))}"


def s_double_commit():
    """Three parallel identical commits of one pending post: all succeed as 'ready', exactly one ready row and contribution."""
    setup_users(2)
    circle = new_circle(1)
    post = as_user(1, f"select post_id::text as id from private.api_begin_submission('{circle}'::uuid, '{uuidlib.uuid4()}'::uuid, null)")[0]["id"]
    fake_objects(post)
    res = race([(1, f"select public.commit_submission('{post}'::uuid, 1080, 1440, null, 'x')") for _ in range(3)])
    r = must(f"select (select count(*) from public.daily_posts where id = '{post}' and status = 'ready') as ready, "
             f"(select count(*) from public.daily_contributions where circle_id = '{circle}') as contrib", readonly=True)[0]
    return res == ["ready"] * 3 and r["ready"] == 1 and r["contrib"] == 1, f"results={res} ready={r['ready']} contributions={r['contrib']}"


def s_commit_vs_delete():
    """A commit of a replacement races deletion of its target: either the replacement lands (target replaced) or
    commit fails replacement_target_gone and the target stays deleted; never two ready photos for one slot."""
    setup_users(2)
    circle = new_circle(1)
    target = ready_post(1, circle)
    rep = as_user(1, f"select post_id::text as id from private.api_begin_submission('{circle}'::uuid, '{uuidlib.uuid4()}'::uuid, '{target}'::uuid)")[0]["id"]
    fake_objects(rep)
    res = race([(1, f"select public.commit_submission('{rep}'::uuid, 1080, 1440, null, null)"),
                (1, f"select public.delete_contribution('{target}'::uuid)::text")])
    r = must(f"select count(*) filter (where status = 'ready') as ready, count(*) filter (where status = 'ready' and slot = 1) as slot1 "
             f"from public.daily_posts where circle_id = '{circle}'", readonly=True)[0]
    ok = (r["ready"] <= 1 and r["slot1"] == r["ready"] and
          ((res[0] == "ready" and r["ready"] == 1) or (res[0] == "ERR P0001 replacement_target_gone" and r["ready"] == 0)))
    return ok, f"commit={res[0]} delete={res[1][:30]} ready={r['ready']}"


def s_limit_vs_freeze():
    """A limit change races a request-time freeze: the change must never touch a started (frozen) date. The circle is
    made two dates behind; whichever racer wins, the new limit takes effect on the next UNFROZEN date and every frozen
    story keeps the old limit."""
    setup_users(2)
    circle = new_circle(1)
    must(f"""do $s$ begin
      delete from public.daily_stories where circle_id = '{circle}';
      update public.circles set frozen_through_date = frozen_through_date - 2 where id = '{circle}';
      update public.circle_photo_limits set effective_from_date = effective_from_date - 2 where circle_id = '{circle}';
      update public.circle_memberships set first_eligible_date = first_eligible_date - 2 where circle_id = '{circle}';
    end $s$;""")
    res = race([(1, f"select public.set_photo_limit('{circle}'::uuid, 6::smallint)::text"),
                (1, begin_expr(circle, uuidlib.uuid4()))])
    r = must(f"""select (select frozen_through_date::text from public.circles where id = '{circle}') as fz,
                        (select string_agg(effective_from_date::text || '=' || photo_limit, ',' order by effective_from_date) from public.circle_photo_limits where circle_id = '{circle}') as lim,
                        (select string_agg(distinct photo_limit::text, ',') from public.daily_stories where circle_id = '{circle}') as story_limits,
                        (select count(*) from public.daily_stories where circle_id = '{circle}') as stories""", readonly=True)[0]
    eff = res[0]
    ok = (r["story_limits"] == "4" and r["stories"] == 2 and r["lim"].endswith("=6") and r["lim"].split(",")[-1].startswith(eff)
          and eff > r["fz"])
    return ok, f"set_photo_limit effective={eff} frozen_through={r['fz']} schedule={r['lim']} story_limits={r['story_limits']} stories={r['stories']} begin={res[1][:24]}"


def s_lock_order():
    """Five operations (including accepting an ownership transfer) that take the user and circle locks in different combinations race on one circle: no deadlock
    (40P01), no lock timeout (55P03), exactly one open owner, owner_id consistent."""
    setup_users(5)
    circle, code = circle_and_invite(1, uses=5)
    for n in (2, 3):
        assert as_user(n, f"select (select status from public.redeem_invite('{code}')) as s")[0]["s"] == "ok"
    req = as_user(1, f"select private.api_request_ownership_transfer('{circle}'::uuid, '{uid(2)}'::uuid)::text as id")[0]["id"]
    res = race([(2, f"select public.accept_ownership_transfer('{req}'::uuid)"),
                (2, f"select public.leave_circle('{circle}'::uuid)::text"),
                (1, f"select public.remove_member('{circle}'::uuid, '{uid(3)}'::uuid)::text"),
                (4, redeem(code)),
                (3, begin_expr(circle, uuidlib.uuid4()))])
    r = must(f"""select (select count(*) from public.circle_memberships where circle_id = '{circle}' and role = 'owner' and left_at is null) as owners,
                        (select count(*) from public.circles c where c.id = '{circle}' and c.owner_id = (select user_id from public.circle_memberships m where m.circle_id = c.id and m.role = 'owner' and m.left_at is null)) as consistent""", readonly=True)[0]
    bad = [x for x in res if "40P01" in x or "55P03" in x or "deadlock" in x.lower() or "unexpected status" in x]
    return not bad and r["owners"] == 1 and r["consistent"] == 1, f"results={[x[:40] for x in res]} owners={r['owners']} consistent={r['consistent']} bad={bad}"


def s_transfer_race():
    """Accept, cancel, remove-the-recipient and leave race on ONE pending ownership request: no deadlock (40P01), no lock
    timeout (55P03), exactly one open owner, owner_id consistent, and the request ends resolved exactly once; if it was
    accepted the recipient is the owner, otherwise the requester still is."""
    setup_users(4)
    circle, code = circle_and_invite(1, uses=5)
    for n in (2, 3):
        assert as_user(n, f"select (select status from public.redeem_invite('{code}')) as s")[0]["s"] == "ok"
    req = as_user(1, f"select private.api_request_ownership_transfer('{circle}'::uuid, '{uid(2)}'::uuid)::text as id")[0]["id"]
    res = race([(2, f"select public.accept_ownership_transfer('{req}'::uuid)"),
                (1, f"select public.cancel_ownership_transfer('{circle}'::uuid)::text"),
                (1, f"select public.remove_member('{circle}'::uuid, '{uid(2)}'::uuid)::text"),
                (3, f"select public.leave_circle('{circle}'::uuid)::text")])
    r = must(f"""select (select count(*) from public.circle_memberships where circle_id = '{circle}' and role = 'owner' and left_at is null) as owners,
                        (select owner_id::text from public.circles where id = '{circle}') as owner_id,
                        (select user_id::text from public.circle_memberships where circle_id = '{circle}' and role = 'owner' and left_at is null) as owner_member,
                        (select status from public.ownership_transfer_requests where id = '{req}') as status""", readonly=True)[0]
    bad = [x for x in res if "40P01" in x or "55P03" in x or "deadlock" in x.lower() or "unexpected status" in x]
    expected_owner = uid(2) if r["status"] == "accepted" else uid(1)
    ok = (not bad and r["owners"] == 1 and r["owner_id"] == r["owner_member"] == expected_owner and r["status"] != "pending")
    return ok, f"results={[x[:34] for x in res]} status={r['status']} owners={r['owners']} owner_ok={r['owner_id'] == expected_owner} bad={bad}"


SCENARIOS = {f.__name__[2:]: f for f in (s_join_at_limit, s_circle_cap, s_double_redeem_same_user,
                                         s_single_use_two_users, s_redeem_vs_create_at_cap, s_submit_capacity,
                                         s_replace_race, s_double_commit, s_commit_vs_delete, s_limit_vs_freeze, s_lock_order, s_transfer_race)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repeat", type=int, default=1)
    ap.add_argument("--cleanup-only", action="store_true", help="remove leftover synthetic rows (after an interrupted run) and exit")
    ap.add_argument("names", nargs="*")
    a = ap.parse_args()
    names = a.names or list(SCENARIOS)
    saved = must("select max_circle_members, max_circles_per_user from public.app_config", readonly=True)[0]
    u0, c0 = leftovers()
    if a.cleanup_only:
        cleanup(saved)
        print("cleanup done; leftovers (synthetic users, circles):", leftovers())
        return 0
    if u0 != 0:
        print(f"refusing to start: {u0} synthetic users already exist; run cleanup first"); return 2
    failed = 0
    try:
        for rep in range(1, a.repeat + 1):
            for name in names:
                t = time.time()
                for attempt in (1, 2):
                    try:
                        ok, detail = SCENARIOS[name]()
                    except Exception as e:  # noqa: BLE001 - report and continue to cleanup
                        ok, detail = False, f"exception: {e}"
                    finally:
                        cleanup(saved)
                    # a racer that got a platform 5xx from the query API never reached Postgres: it tested nothing, retry once
                    if ok or "unexpected status 5" not in detail or attempt == 2:
                        break
                    print(f"      (platform 5xx on a racer in {name}; retrying the scenario once)")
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
