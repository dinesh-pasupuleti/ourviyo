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
  * Scenarios 13-16 (cleanup consumer, migration 17) call the private claim/complete/fail functions directly as the connection
    role (no impersonation) on synthetic queue rows whose paths use the date 2099-07-07 and whose next_attempt_at is in 2099;
    every call passes an as-of time in 2099, so the REAL scheduled worker (which uses the real clock) can never claim them.
    Their cleanup deletes only rows matching that exact path pattern (and, in a normal run, only the ids this run created),
    refuses to delete more than 500, and also runs in --cleanup-only. Scenario 16 runs entirely inside ONE transaction so the
    dead rows it creates are never visible to the live tick.
Camera captures (docs/PHASE4_PLAN.md section 0.11, strict windows): every camera begin, public or core, passes a capture time
(UTC wall clock, offset 0) consistent with its as-of: the server clock for public calls, an instant at or just before the explicit
as-of for core calls. The suite therefore needs the camera-capture-eligibility migration deployed.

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
    # The CLI prints a box-drawing TABLE in an ordinary terminal and JSON only when it detects an agent, so the format is requested
    # explicitly (scripts/lib/db-query.mjs): success is a bare JSON array of rows, failure is {"_tag":"Error","error":{"message":...}}.
    cmd = ["supabase", "db", "query", f"--remote={REF}", "--agent", "no", "--output-format", "json", "-f", path]
    cmd += ["--read-only"] if readonly else ["--yes"]
    p = subprocess.run(cmd, capture_output=True, text=True, timeout=180, stdin=subprocess.DEVNULL)
    out = p.stdout + p.stderr
    start = re.search(r"^[\[{]", out, re.M)      # banner lines come before the JSON and a version notice after it
    try:
        d, _ = json.JSONDecoder().raw_decode(out[start.start():]) if start else (None, 0)
    except Exception:
        d = None
    if d is None:
        return None, "unparseable: " + out[:300].replace("\n", " ")
    if isinstance(d, list):
        return d, None
    if "rows" in d:
        return d["rows"], None
    msg = (d.get("error") or {}).get("message", "")
    m = re.search(r"ERROR:\s+(\w+):\s+(.*?)(?:\\n|\s+CONTEXT:|\s+LINE \d|$)", msg)
    return None, f"{m.group(1)} {m.group(2)}".strip() if m else msg[:300]


TRANSIENT = re.compile(r"unexpected status 5\d\d|unparseable|502|503|504|bad gateway|timed out", re.I)


def must(sql, readonly=False):
    # Read-only checks and DELETE-only cleanup statements are idempotent, so a transient platform failure (a gateway 5xx page,
    # a timeout) is retried; setup statements that create fixtures are NOT retried, to avoid a duplicate if the first call ran.
    low = sql.lower()
    idempotent = readonly or "insert into" not in low and ("delete from" in low or low.lstrip().startswith("select"))
    attempts = 4 if idempotent else 1
    for attempt in range(1, attempts + 1):
        rows, err = query(sql, readonly)
        if not err:
            return rows
        if attempt == attempts or not TRANSIENT.search(err):
            raise RuntimeError("setup/verify failed: " + err)
        time.sleep(4 * attempt)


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


def cleanup(saved_cfg, only_created=True):
    q_cleanup(only_created)   # synthetic queue rows (path date 2099-07-07) first; guarded and capped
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
      delete from public.push_deliveries where user_id in (select id from auth.users where email like '{EMAIL_LIKE}');
      update public.app_config set max_circle_members = {saved_cfg['max_circle_members']},
                                   max_circles_per_user = {saved_cfg['max_circles_per_user']},
                                   notifications_enabled = {saved_cfg.get('notifications_enabled', False)},
                                   daily_notification_cap = {saved_cfg.get('daily_notification_cap', 10)};
      update public.notification_state set last_dispatch_at = least(last_dispatch_at, pg_catalog.clock_timestamp()), credential_error_at = null;   -- scenarios use explicit instants; never leave a future liveness mark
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
    """Create a circle and (migration 19, strict sections) move its window so that section 1 of 4 is open NOW with about an
    hour left: the window is 8 hours long, section 1 = [now - 1h, now + 1h), section length 2h. Independent of the time of day."""
    circle = as_user(owner, "select private.api_create_circle('Conc', null::smallint)::text as id")[0]["id"]
    must(f"update public.member_day_windows w set opens_at = now() - interval '2 hours', active_opens_at = now() - interval '1 hour', "
         f"closes_at = now() + interval '7 hours' where w.story_id in (select s.id from public.daily_stories s where s.circle_id = '{circle}');")
    return circle


def section1_end(circle):
    """Instant (text, microsecond precision) at which section 1 of the circle's open window ends."""
    return must(f"select (w.active_opens_at + (w.closes_at - w.active_opens_at) / 4)::text as e from public.member_day_windows w "
                f"join public.daily_stories s on s.id = w.story_id where s.circle_id = '{circle}' limit 1", readonly=True)[0]["e"]


def local_text(ts_expr):
    """SQL expression: the instant `ts_expr` as the app sends a capture time (UTC wall clock text; pass offset 0 with it)."""
    return f"to_char(({ts_expr}) at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US')"


NOW_LOCAL = local_text("clock_timestamp()")   # "captured now": evaluated before the call, so never ahead of the clock read under the locks


def camera_args(captured=NOW_LOCAL):
    """The (source, captured local, offset) arguments of a camera begin."""
    return f"'camera', {captured}, 0"


def begin_expr(circle, req, replaces=None, captured=NOW_LOCAL):
    rep = f"'{replaces}'::uuid" if replaces else "null::uuid"
    return f"select (select post_id::text || '|' || status from public.begin_submission('{circle}'::uuid, '{req}'::uuid, {rep}, {camera_args(captured)}))"


def api_begin(circle, replaces=None):
    """Setup SELECT (run with as_user): a camera begin captured now through the definer implementation; returns the post id as `id`."""
    rep = f"'{replaces}'::uuid" if replaces else "null::uuid"
    return f"select post_id::text as id from private.api_begin_submission('{circle}'::uuid, '{uuidlib.uuid4()}'::uuid, {rep}, {camera_args()})"


def core_begin_from(user, as_of, circle, captured_at, req=None):
    """FROM item: a camera begin through the core with an explicit as-of; `captured_at` is a timestamptz expression consistent with it."""
    return (f"private.begin_submission_core('{uid(user)}', {as_of}, '{circle}'::uuid, '{req or uuidlib.uuid4()}'::uuid, null, "
            f"{camera_args(local_text(captured_at))})")


def fake_objects(post):
    must(f"insert into storage.objects (bucket_id, name) select 'photos', display_path from public.daily_posts where id = '{post}' "
         f"union all select 'photos', thumb_path from public.daily_posts where id = '{post}';")


def ready_post(owner, circle):
    r = as_user(owner, api_begin(circle))[0]["id"]
    fake_objects(r)
    as_user(owner, f"select private.api_commit_submission('{r}'::uuid, 1080, 1440, null) as s")
    return r


def s_submit_capacity():
    """Strict sections: six parallel new submissions in ONE section: exactly one pending (slot = section = 1), five section_in_progress."""
    setup_users(2)
    circle = new_circle(1)
    res = race([(1, begin_expr(circle, uuidlib.uuid4())) for _ in range(6)])
    ok = [r for r in res if r.endswith("|pending")]
    lost = [r for r in res if r == "ERR P0001 section_in_progress"]
    rows = must(f"select string_agg(slot::text || '/' || section::text, ',') as s from public.daily_posts where circle_id = '{circle}' and status = 'pending'", readonly=True)[0]["s"]
    return len(ok) == 1 and len(lost) == 5 and rows == "1/1", f"pending={len(ok)} refused={len(lost)} slot/section={rows} raw={sorted(set(res) - set(ok))}"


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
    post = as_user(1, api_begin(circle))[0]["id"]
    fake_objects(post)
    res = race([(1, f"select public.commit_submission('{post}'::uuid, 1080, 1440, 'x')") for _ in range(3)])
    r = must(f"select (select count(*) from public.daily_posts where id = '{post}' and status = 'ready') as ready, "
             f"(select count(*) from public.daily_contributions where circle_id = '{circle}') as contrib", readonly=True)[0]
    return res == ["ready"] * 3 and r["ready"] == 1 and r["contrib"] == 1, f"results={res} ready={r['ready']} contributions={r['contrib']}"


def s_commit_vs_delete():
    """A commit of a replacement races deletion of its target: either the replacement lands (target replaced) or
    commit fails replacement_target_gone and the target stays deleted; never two ready photos for one slot."""
    setup_users(2)
    circle = new_circle(1)
    target = ready_post(1, circle)
    rep = as_user(1, api_begin(circle, target))[0]["id"]
    fake_objects(rep)
    res = race([(1, f"select public.commit_submission('{rep}'::uuid, 1080, 1440, null)"),
                (1, f"select public.delete_contribution('{target}'::uuid)::text")])
    r = must(f"select count(*) filter (where status = 'ready') as ready, count(*) filter (where status = 'ready' and slot = 1) as slot1 "
             f"from public.daily_posts where circle_id = '{circle}'", readonly=True)[0]
    ok = (r["ready"] <= 1 and r["slot1"] == r["ready"] and
          ((res[0] == "ready" and r["ready"] == 1) or (res[0] == "ERR P0001 replacement_target_gone" and r["ready"] == 0)))
    return ok, f"commit={res[0]} delete={res[1][:30]} ready={r['ready']}"


# ----- strict-section scenarios (migration 19). NOT RUN yet: they need the migration deployed to the dev project. ----------------
def s_replace_vs_remove():
    """A replacement begin races remove_submission of its target: no deadlock or lock timeout, at most one ready row; if the removal
    won, the target is deleted (a later commit of the replacement would fail replacement_target_gone)."""
    setup_users(2)
    circle = new_circle(1)
    target = ready_post(1, circle)
    res = race([(1, begin_expr(circle, uuidlib.uuid4(), target)), (1, f"select public.remove_submission('{target}'::uuid)::text")])
    r = must(f"select (select status from public.daily_posts where id = '{target}') as t, "
             f"(select count(*) from public.daily_posts where circle_id = '{circle}' and status = 'ready') as ready", readonly=True)[0]
    bad = [x for x in res if "40P01" in x or "55P03" in x or "unexpected status" in x]
    removed = not res[1].startswith("ERR")
    began = res[0].endswith("|pending")
    # begin: either it ran before the removal (pending replacement) or after it (the target is gone: not_found); never anything else
    begin_ok = began or res[0] == "ERR P0002 not_found"
    ok = not bad and begin_ok and r["ready"] <= 1 and ((removed and r["t"] == "deleted") or (not removed and r["t"] == "ready")) and (removed or began)
    return ok, f"begin={res[0][:40]} remove={res[1][:40]} target={r['t']} ready={r['ready']}"


def s_commit_vs_boundary():
    """Two commits of one pending post at the same wall-clock instant but different as-of values (one microsecond before the section
    end, and exactly the end): the early one is always 'ready'; the late one is 'ready' (no-op after the early one) or section_closed."""
    setup_users(2)
    circle = new_circle(1)
    end = section1_end(circle)
    as_of = f"'{end}'::timestamptz - interval '5 minutes'"
    shot = f"'{end}'::timestamptz - interval '6 minutes'"                  # captured a minute before the as-of, inside section 1
    post = must(f"select post_id::text as id from {core_begin_from(1, as_of, circle, shot)}")[0]["id"]
    fake_objects(post)
    early = f"select private.commit_submission_core('{uid(1)}', '{end}'::timestamptz - interval '1 microsecond', '{post}'::uuid, 1080, 1440, null)"
    late = f"select private.commit_submission_core('{uid(1)}', '{end}'::timestamptz, '{post}'::uuid, 1080, 1440, null)"
    res = race_raw([early, late])
    n = must(f"select count(*) as n from public.daily_posts where id = '{post}' and status = 'ready'", readonly=True)[0]["n"]
    ok = res[0] == "ready" and res[1] in ("ready", "ERR P0001 section_closed") and n == 1
    return ok, f"as_of early={end}-1us late={end}: early={res[0]} late={res[1]} ready_rows={n}"


def s_sweeper_vs_commit():
    """The expiry sweeper (as-of = the section end) races a commit one microsecond earlier: the post ends 'ready' (commit won) or
    'expired' (sweeper won, commit then fails not_pending); never both, never a lost update."""
    setup_users(2)
    circle = new_circle(1)
    end = section1_end(circle)
    as_of = f"'{end}'::timestamptz - interval '5 minutes'"
    shot = f"'{end}'::timestamptz - interval '6 minutes'"                  # captured a minute before the as-of, inside section 1
    post = must(f"select post_id::text as id from {core_begin_from(1, as_of, circle, shot)}")[0]["id"]
    fake_objects(post)
    res = race_raw([f"select private.commit_submission_core('{uid(1)}', '{end}'::timestamptz - interval '1 microsecond', '{post}'::uuid, 1080, 1440, null)",
                    f"select private.sweep_expired_pending('{end}'::timestamptz)::text"])
    st = must(f"select status from public.daily_posts where id = '{post}'", readonly=True)[0]["status"]
    ok = (res[0] == "ready" and st == "ready") or (res[0] == "ERR P0001 not_pending" and st == "expired")
    return ok, f"as_of commit={end}-1us sweeper={end}: commit={res[0]} sweeper={res[1]} status={st}"


def s_cross_circle_begins():
    """One member begins in two different circles at once: both succeed (independent sections), no deadlock or lock timeout."""
    setup_users(2)
    a, b = new_circle(1), new_circle(1)
    res = race([(1, begin_expr(a, uuidlib.uuid4())), (1, begin_expr(b, uuidlib.uuid4()))])
    bad = [x for x in res if "40P01" in x or "55P03" in x or "unexpected status" in x]
    return not bad and all(r.endswith("|pending") for r in res), f"results={[x[:40] for x in res]}"


def s_setlimit_vs_begin():
    """set_photo_limit races a begin: today's frozen story keeps its section count (4) and the begin lands in section 1."""
    setup_users(2)
    circle = new_circle(1)
    res = race([(1, f"select public.set_photo_limit('{circle}'::uuid, 6::smallint)::text"), (1, begin_expr(circle, uuidlib.uuid4()))])
    r = must(f"select (select string_agg(distinct photo_limit::text, ',') from public.daily_stories where circle_id = '{circle}') as lim, "
             f"(select string_agg(section::text, ',') from public.daily_posts where circle_id = '{circle}') as sec", readonly=True)[0]
    took = must(f"select count(*) as n from public.circle_photo_limits l where l.circle_id = '{circle}' and l.photo_limit = 6 and l.effective_from_date > "
                f"(select min(s.local_date) from public.daily_stories s where s.circle_id = '{circle}')", readonly=True)[0]["n"]
    return r["lim"] == "4" and res[1].endswith("|pending") and r["sec"] == "1" and took == 1 and not res[0].startswith("ERR"), (
        f"set_limit={res[0][:30]} (took effect on a later date: {took}) begin={res[1][:30]} story_limits={r['lim']} sections={r['sec']}")


# ----- more strict-section scenarios (migration 19 review). NOT RUN: they need the migration deployed. -------------------------------------
def add_member_today(circle, n):
    """Make synthetic user n a member who is eligible TODAY, with a copy of the owner's strict window (a real joiner is eligible from the next date)."""
    must(f"insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) select '{circle}', '{uid(n)}', 'member', s.local_date "
         f"from public.daily_stories s where s.circle_id = '{circle}' order by s.local_date desc limit 1;")
    must(f"insert into public.member_day_windows (story_id, user_id, tz, has_window, opens_at, closes_at, active_opens_at) "
         f"select w.story_id, '{uid(n)}', w.tz, w.has_window, w.opens_at, w.closes_at, w.active_opens_at from public.member_day_windows w "
         f"join public.daily_stories s on s.id = w.story_id where s.circle_id = '{circle}' and w.user_id <> '{uid(n)}' limit 1;")


def bad_results(res):
    return [x for x in res if "40P01" in x or "55P03" in x or "57014" in x or "unexpected status" in x]


def s_same_request_race():
    """One request id sent from two sessions at once: exactly one row, both sessions get the same post id."""
    setup_users(2)
    circle = new_circle(1)
    req = uuidlib.uuid4()
    shot = must(f"select {NOW_LOCAL} as t", readonly=True)[0]["t"]      # one literal instant: a retry must repeat the same capture
    res = race([(1, begin_expr(circle, req, captured=f"'{shot}'")), (1, begin_expr(circle, req, captured=f"'{shot}'"))])
    n = must(f"select count(*) as n from public.daily_posts where circle_id = '{circle}'", readonly=True)[0]["n"]
    ids = {x.split("|")[0] for x in res}
    return n == 1 and len(ids) == 1 and all(x.endswith("|pending") for x in res), f"results={[x[:40] for x in res]} rows={n}"


def _member_removed_commit(how):
    setup_users(3)
    circle = new_circle(1)
    add_member_today(circle, 2)
    post = as_user(2, api_begin(circle))[0]["id"]
    fake_objects(post)
    away = (1, f"select public.remove_member('{circle}'::uuid, '{uid(2)}'::uuid)::text") if how == "remove" else (2, f"select public.leave_circle('{circle}'::uuid)::text")
    res = race([(2, f"select public.commit_submission('{post}'::uuid, 1080, 1440, null)"), away])
    late = must(f"select count(*) as n from public.daily_posts d join public.circle_memberships m on m.circle_id = d.circle_id and m.user_id = d.user_id "
                f"where d.id = '{post}' and d.status = 'ready' and m.left_at is not null and d.committed_at > m.left_at", readonly=True)[0]["n"]
    return not bad_results(res) and late == 0, f"commit={res[0][:40]} {how}={res[1][:30]} ready_after_leaving={late}"


def s_commit_vs_remove_member():
    """A commit races the removal of the member: it is never ready AFTER the removal."""
    return _member_removed_commit("remove")


def s_commit_vs_leave():
    """A commit races the member leaving the circle: it is never ready AFTER they left."""
    return _member_removed_commit("leave")


def s_boundary_adjacent_begins():
    """Two begins of one member at end-1us and at end (as-of core): sections 1 and 2 both succeed, no deadlock."""
    setup_users(2)
    circle = new_circle(1)
    end = section1_end(circle)
    def core(t_expr):      # each begin is captured at exactly its own as-of: the last microsecond of section 1 and the first instant of section 2
        return f"select (select post_id::text || '|' || status from {core_begin_from(1, t_expr, circle, t_expr)})"
    res = race_raw([core(f"'{end}'::timestamptz - interval '1 microsecond'"), core(f"'{end}'::timestamptz")])
    secs = must(f"select string_agg(section::text, ',' order by section) as s from public.daily_posts where circle_id = '{circle}'", readonly=True)[0]["s"]
    return not bad_results(res) and all(x.endswith("|pending") for x in res) and secs == "1,2", f"as_of {end}-1us and {end}: sections={secs} results={[x[:30] for x in res]}"


def s_camera_previous_section_race():
    """Camera previous section races the new section (as-of core, one second into section 2): two begins carrying captures of section 1
    (a minute and a microsecond before its end) are refused capture_outside_section and never create a row, in whatever order they run,
    while a concurrent begin captured inside section 2 succeeds; the only row is that one, in section 2, stored as camera_client with
    exactly its capture instant."""
    setup_users(2)
    circle = new_circle(1)
    end = section1_end(circle)
    as_of = f"'{end}'::timestamptz + interval '1 second'"
    good = f"'{end}'::timestamptz + interval '500 milliseconds'"
    stale = [f"'{end}'::timestamptz - interval '1 minute'", f"'{end}'::timestamptz - interval '1 microsecond'"]
    reqs = [uuidlib.uuid4() for _ in range(3)]
    res = race_raw([f"select (select post_id::text || '|' || status from {core_begin_from(1, as_of, circle, shot, req)})"
                    for shot, req in zip([stale[0], good, stale[1]], reqs)])
    r = must(f"select count(*) as n, count(*) filter (where request_id = '{reqs[1]}' and section = 2 and status = 'pending' "
             f"and captured_at_source = 'camera_client' and captured_at = {good}) as good, "
             f"count(*) filter (where request_id in ('{reqs[0]}', '{reqs[2]}')) as stale "
             f"from public.daily_posts where circle_id = '{circle}'", readonly=True)[0]
    refused = [res[0], res[2]] == ["ERR P0001 capture_outside_section"] * 2
    ok = not bad_results(res) and refused and res[1].endswith("|pending") and r["n"] == 1 and r["good"] == 1 and r["stale"] == 0
    return ok, f"as_of {end}+1s: results={[x[:40] for x in res]} rows={r['n']} good_row={r['good']} stale_rows={r['stale']}"


def s_two_members_same_section():
    """Two members of one circle begin in the same section at once: both succeed (one live contribution PER MEMBER)."""
    setup_users(3)
    circle = new_circle(1)
    add_member_today(circle, 2)
    res = race([(1, begin_expr(circle, uuidlib.uuid4())), (2, begin_expr(circle, uuidlib.uuid4()))])
    return not bad_results(res) and all(x.endswith("|pending") for x in res), f"results={[x[:40] for x in res]}"


def s_delete_vs_begin():
    """delete_contribution of the ready post of the open section races a new begin in that section: either order is legal (the
    begin is refused section_already_used, or lands after the delete); never two live posts in the section, no deadlock."""
    setup_users(2)
    circle = new_circle(1)
    target = ready_post(1, circle)
    res = race([(1, f"select public.delete_contribution('{target}'::uuid)::text"), (1, begin_expr(circle, uuidlib.uuid4()))])
    live = must(f"select count(*) as n from public.daily_posts where circle_id = '{circle}' and section = 1 and (status = 'ready' or (status = 'pending' and replaces_post_id is null))", readonly=True)[0]["n"]
    ok = not bad_results(res) and live <= 1 and (res[1].endswith("|pending") or res[1] == "ERR P0001 section_already_used")
    return ok, f"delete={res[0][:20]} begin={res[1][:40]} live_in_section={live}"


def s_begin_vs_circle_deletion():
    """A begin races the deletion of its circle: no deadlock or lock timeout; the circle ends deleted. The live cron tick may already have
    removed the soft-deleted row (the deletion job runs within a minute), so "deleted" means: soft-deleted OR already gone."""
    setup_users(2)
    circle = new_circle(1)
    res = race([(1, begin_expr(circle, uuidlib.uuid4())), (1, f"select public.delete_circle('{circle}'::uuid, 'Conc')::text")])
    r = must(f"select count(*) as n, count(*) filter (where deleted_at is not null) as soft from public.circles where id = '{circle}'", readonly=True)[0]
    d = r["n"] == 0 or r["soft"] == 1
    posts = must(f"select count(*) as n from public.daily_posts where circle_id = '{circle}' and status in ('ready')", readonly=True)[0]["n"]
    return not bad_results(res) and d and posts == 0, f"begin={res[0][:40]} delete={res[1][:40]} circle_rows={r['n']} soft_deleted={r['soft']} ready_posts={posts}"


def _candidate_setup():
    setup_users(2)
    circle = new_circle(1)
    must(f"insert into public.push_tokens (token, user_id, platform) values ('zz-conc-token-' || '{uid(1)}', '{uid(1)}', 'ios');")
    must(f"update public.notification_prefs set push_opt_in_at = now() where user_id = '{uid(1)}';")      # the reminder claim requires the in-app opt-in (migration 27)
    end = section1_end(circle)
    # new_circle moved the window AFTER the freeze, so the reminders still follow the original window: rebuild them from the moved one
    must(f"delete from public.capture_reminders r using public.daily_stories s where s.id = r.story_id and s.circle_id = '{circle}';")
    must(f"select private.insert_section_reminders(s.id, null, now() - interval '1 day') from public.daily_stories s where s.circle_id = '{circle}';")
    due = f"'{end}'::timestamptz - interval '20 minutes'"      # send_at = end - 30 minutes has passed, the section is still open
    return circle, end, due


def s_candidates_vs_commit_remove_sweeper():
    """The reminder candidate query races a commit, a removal (abandoning) and the expiry sweeper on ONE pending post of the member whose
    reminder is due: no deadlock, every call completes. The section is open, so the removal succeeds in either order (abandoning a pending
    post, or removing the just-committed one) and the post ends deleted with no contribution left; the commit is 'ready' if it ran first
    (committed_at set) and not_pending if the removal ran first (never committed). The post is not expired, so the sweeper is a no-op."""
    circle, end, due = _candidate_setup()
    # not readonly=True: the function is definer-only (the read-only role has no EXECUTE) and it also marks rows of ended sections skipped
    before = must(f"select count(*) as n from private.capture_reminder_candidates({due})")[0]["n"]
    post = must(f"select post_id::text as id from {core_begin_from(1, due, circle, f'{due} - make_interval(mins => 1)')}")[0]["id"]
    fake_objects(post)
    res = race_raw([f"select count(*)::text from private.capture_reminder_candidates({due})",
                    f"select private.commit_submission_core('{uid(1)}', {due}, '{post}'::uuid, 1080, 1440, null)",
                    f"select private.delete_post_core('{uid(1)}', {due}, '{post}'::uuid, true)::text",
                    f"select private.sweep_expired_pending({due})::text"])
    r = must(f"select d.status, d.committed_at is not null as committed, (select count(*) from public.daily_contributions c where c.circle_id = d.circle_id "
             f"and c.user_id = d.user_id and c.local_date = d.local_date) as contrib from public.daily_posts d where d.id = '{post}'", readonly=True)[0]
    committed_first = res[1] == "ready"
    ok = (not bad_results(res) and before == 1 and res[0] in ("0", "1") and (committed_first or res[1] == "ERR P0001 not_pending")
          and not res[2].startswith("ERR") and res[3] == "0" and r["status"] == "deleted" and r["committed"] == committed_first and r["contrib"] == 0)
    return ok, (f"as_of end-20min of {end}: candidates={res[0]} (before the post: {before}) commit={res[1][:30]} remove={res[2][:30] or 'ok'} "
                f"sweeper={res[3]} final={r['status']} committed_at_set={r['committed']} contributions={r['contrib']}")


def s_two_candidate_calls():
    """Two simultaneous reminder candidate calls: no deadlock, both complete with the same candidate count."""
    circle, end, due = _candidate_setup()
    res = race_raw([f"select count(*)::text from private.capture_reminder_candidates({due})"] * 2)
    return not bad_results(res) and all(x.isdigit() for x in res), f"as_of end-20min of {end}: counts={res}"


def s_claim_race():
    """Two sessions claim section reminders at once: exactly one of them gets the due reminder (never a duplicate); a later claim, and a
    claim after removing a contribution, never returns it again. Guard: refuses to run if any NON-synthetic reminder would be claimable
    (claiming marks rows; the owner's rows must never be touched)."""
    circle, end, due = _candidate_setup()
    synthetic = f"'{uid(1)}'::uuid"
    foreign = must(f"select count(*) as n from private.capture_reminder_candidates({due}) c where c.user_id <> {synthetic}")[0]["n"]
    if foreign != 0:
        return False, f"guard: {foreign} non-synthetic reminders are claimable at the as-of instant; not claiming anything"
    expr = f"select count(*)::text from private.claim_section_reminders({due}, 100) c where c.user_id = {synthetic}"
    res = race_raw([expr, expr])
    again = must(f"select count(*) as n from private.claim_section_reminders({due}, 100) c where c.user_id = {synthetic}")[0]["n"]
    rows = must(f"select count(*) as n from public.capture_reminders r join public.daily_stories s on s.id = r.story_id where s.circle_id = '{circle}' and r.status = 'claimed'", readonly=True)[0]["n"]
    ok = not bad_results(res) and sorted(res) == ["0", "1"] and again == 0 and rows == 1
    return ok, f"as_of end-20min of {end}: claims={res} later_claim={again} claimed_rows={rows}"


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


# ----- cleanup-consumer scenarios (migration 17) -----------------------------------------------------------
QPATH = r"^[0-9a-f-]{36}/2099-07-07/[0-9a-f-]{36}/[0-9a-f-]{36}/(display|thumb)\.webp$"
QDUE = "2099-01-01 00:00:00+00"      # next_attempt_at of every synthetic row: never due for the real clock
T0 = "2099-01-02 00:00:00+00"        # base as-of time passed to every claim
_qids = set()


def q_rows(n):
    """Insert n synthetic queue rows (valid immutable path pattern, random UUIDs, due only in 2099). Returns ids."""
    r = must(f"""with i as (insert into public.storage_cleanup_queue (bucket, path, next_attempt_at)
                   select 'photos', gen_random_uuid() || '/2099-07-07/' || gen_random_uuid() || '/' || gen_random_uuid() || '/display.webp', '{QDUE}'
                     from generate_series(1, {n}) returning id)
                 select string_agg(id::text, ',' order by id) as ids from i;""")[0]["ids"]
    ids = [int(x) for x in r.split(",")]
    _qids.update(ids)
    return ids


def q_cleanup(only_created=True):
    ids = "" if not only_created else f"and q.id = any (array[{','.join(str(i) for i in sorted(_qids)) or '0'}]::bigint[])"
    must(f"""do $c$ declare n int; begin
      select count(*) into n from public.storage_cleanup_queue q where q.bucket = 'photos' and q.path ~ '{QPATH}' {ids};
      if n > 500 then raise exception 'queue cleanup refused: % rows', n; end if;
      delete from public.storage_cleanup_queue q where q.bucket = 'photos' and q.path ~ '{QPATH}' {ids};
    end $c$;""")
    _qids.clear()


def q_leftovers():
    return must(f"select count(*) as n from public.storage_cleanup_queue where bucket = 'photos' and path ~ '{QPATH}'", readonly=True)[0]["n"]


def race_raw(exprs):
    """Like race(), but each racer runs as the connection role (no impersonation): a list of SELECT expressions."""
    now = must("select extract(epoch from clock_timestamp())::float8 as t", readonly=True)[0]["t"]
    start = round(now + LEAD, 3)
    with cf.ThreadPoolExecutor(max_workers=len(exprs)) as ex:
        futs = [ex.submit(query, f"select pg_sleep_until(to_timestamp({start}));\nselect ({e}) as res, pg_sleep({HOLD});") for e in exprs]
        res = [f.result() for f in futs]
    return [("ERR " + err) if err else str(rows[0]["res"]) for rows, err in res]


def claim_expr(as_of, limit=50):
    return (f"select count(distinct c.claim_id)::text || '|' || coalesce(string_agg(c.id::text, ',' order by c.id), '') "
            f"from private.claim_cleanup_core('{as_of}'::timestamptz, {limit}) c")


def parse_claim(res):
    if res.startswith("ERR"):
        return None, set()
    n, ids = res.split("|", 1)
    return int(n), {int(x) for x in ids.split(",") if x}


def qstate(ids):
    return must(f"select id, attempts, claim_id::text as claim, claimed_until::text as lease, last_error_class as err, dead_at is not null as dead "
                f"from public.storage_cleanup_queue where id = any (array[{','.join(str(i) for i in ids)}]::bigint[]) order by id", readonly=True)


def s_claim_skip_locked():
    """13: two sessions claim the same 20 due rows at the same instant. Limit 10 each: disjoint, 10 + 10, union = all, one
    claim id per session, every row attempts=1. Then limit 50 each: still disjoint with union = all (the winner may take all)."""
    ids = q_rows(20)
    allset = set(ids)
    a, b = race_raw([claim_expr(T0, 10), claim_expr(T0, 10)])
    (na, sa), (nb, sb) = parse_claim(a), parse_claim(b)
    st = qstate(ids)
    claims = {r["claim"] for r in st}
    ok1 = (na == 1 and nb == 1 and not (sa & sb) and len(sa) == 10 and len(sb) == 10 and (sa | sb) == allset
           and len(claims) == 2 and all(r["attempts"] == 1 and r["claim"] for r in st))
    d1 = f"limit10: sizes={len(sa)}/{len(sb)} overlap={len(sa & sb)} union_ok={(sa | sb) == allset} claim_ids={len(claims)} raw={[a[:30], b[:30]] if not ok1 else 'ok'}"
    must(f"update public.storage_cleanup_queue set claim_id = null, claimed_until = null, attempts = 0 where id = any (array[{','.join(map(str, ids))}]::bigint[]);")
    a, b = race_raw([claim_expr(T0, 50), claim_expr(T0, 50)])
    (na, sa), (nb, sb) = parse_claim(a), parse_claim(b)
    st = qstate(ids)
    ok2 = (not (sa & sb) and (sa | sb) == allset and all(r["attempts"] == 1 for r in st) and (na or 0) + (nb or 0) in (1, 2))
    d2 = f"limit50: sizes={len(sa)}/{len(sb)} overlap={len(sa & sb)} union_ok={(sa | sb) == allset} attempts_all_1={all(r['attempts'] == 1 for r in st)}"
    return ok1 and ok2, d1 + " | " + d2


def s_lease_fencing():
    """14: W1 claims; W2 cannot claim inside the lease; after expiry (as-of +6 min) W2 re-claims; W1's stale complete and
    fail (old claim id) change nothing; then a stale complete, a stale fail and W2's complete race: 0, 'stale', 3."""
    ids = q_rows(3)
    arr = f"array[{','.join(map(str, ids))}]::bigint[]"
    n1, s1 = parse_claim(must(f"select ({claim_expr(T0)}) as res")[0]["res"])
    c1 = {r["claim"] for r in qstate(ids)}
    n_in, s_in = parse_claim(must(f"select ({claim_expr('2099-01-02 00:04:00+00')}) as res")[0]["res"])
    n2, s2 = parse_claim(must(f"select ({claim_expr('2099-01-02 00:06:00+00')}) as res")[0]["res"])
    st2 = qstate(ids)
    c2 = {r["claim"] for r in st2}
    old = next(iter(c1))
    stale_c = must(f"select private.api_complete_cleanup('{old}'::uuid, {arr}) as res")[0]["res"]
    stale_f = must(f"select private.fail_cleanup_core('{T0}'::timestamptz, '{old}'::uuid, {ids[0]}, 'timeout') as res")[0]["res"]
    st3 = qstate(ids)
    unchanged = [(r["claim"], r["attempts"], r["err"], r["lease"]) for r in st3] == [(r["claim"], r["attempts"], r["err"], r["lease"]) for r in st2]
    new = next(iter(c2))
    res = race_raw([f"select private.api_complete_cleanup('{old}'::uuid, {arr})::text",
                    f"select private.fail_cleanup_core('{T0}'::timestamptz, '{old}'::uuid, {ids[1]}, 'timeout')",
                    f"select private.api_complete_cleanup('{new}'::uuid, {arr})::text"])
    left = must(f"select count(*) as n from public.storage_cleanup_queue where id = any ({arr})", readonly=True)[0]["n"]
    ok = (n1 == 1 and s1 == set(ids) and len(c1) == 1 and n_in == 0 and not s_in and n2 == 1 and s2 == set(ids) and len(c2) == 1 and c1 != c2
          and all(r["attempts"] == 2 for r in st2) and stale_c == 0 and stale_f == "stale" and unchanged
          and res == ["0", "stale", "3"] and left == 0)
    return ok, (f"w1_claimed={len(s1)} in_lease_claim={len(s_in)} w2_reclaimed={len(s2)} attempts={[r['attempts'] for r in st2]} stale_complete={stale_c} "
                f"stale_fail={stale_f} rows_unchanged={unchanged} race={res} rows_left={left}")


def s_complete_vs_fail():
    """15: complete and fail on the same claim at the same instant, four rounds on fresh rows: exactly one outcome per round,
    either (complete=1, fail='stale', row gone) or (complete=0, fail='retry', row kept with last_error_class and backoff)."""
    seen, bad = [], []
    for i in range(4):
        (rid,) = q_rows(1)
        n, s = parse_claim(must(f"select ({claim_expr(T0)}) as res")[0]["res"])
        claim = qstate([rid])[0]["claim"]
        pair = [f"select private.api_complete_cleanup('{claim}'::uuid, array[{rid}]::bigint[])::text",
                f"select private.fail_cleanup_core('{T0}'::timestamptz, '{claim}'::uuid, {rid}, 'storage_error')"]
        # alternate which racer is submitted first so both orders get a chance to win the row lock
        res = race_raw(pair) if i % 2 == 0 else race_raw(pair[::-1])[::-1]
        row = qstate([rid])
        if res == ["1", "stale"] and not row:
            seen.append("complete-first")
        elif (res == ["0", "retry"] and len(row) == 1 and row[0]["claim"] is None and row[0]["err"] == "storage_error"
              and row[0]["attempts"] == 1 and not row[0]["dead"]):
            seen.append("fail-first")
        else:
            bad.append((res, [dict(r) for r in row]))
        if n != 1 or s != {rid}:
            bad.append(("claim", n, s))
    return not bad, f"outcomes={seen} bad={bad}"


def s_dead_letter_requeue():
    """16 (one transaction, invisible to the live tick): rows claimed 10 times reach attempts=10; the next claim dead-letters
    them as attempts_exhausted and hands out nothing; a fail at attempts=10 reports 'dead'; an invalid path is dead-lettered as
    invalid_path on first claim and never handed out; the operator requeue revives only dead rows (attempts 0) and is
    idempotent; an oversized requeue is refused; everything is deleted again inside the transaction."""
    sql = f"""
    create function pg_temp.t16() returns text language plpgsql as $f$
    declare r text := ''; a bigint; b bigint; c bigint; bad bigint; n integer; x integer; res text; claim uuid; t timestamptz;
            p text := '/2099-07-07/' || gen_random_uuid() || '/' || gen_random_uuid() || '/display.webp';
    begin
      insert into public.storage_cleanup_queue (bucket, path, next_attempt_at) values ('photos', gen_random_uuid() || p, '{QDUE}') returning id into a;
      insert into public.storage_cleanup_queue (bucket, path, next_attempt_at) values ('photos', gen_random_uuid() || p, '{QDUE}') returning id into b;
      insert into public.storage_cleanup_queue (bucket, path, next_attempt_at) values ('photos', gen_random_uuid() || p, '{QDUE}') returning id into c;
      insert into public.storage_cleanup_queue (bucket, path, next_attempt_at) values ('photos', 'not/a/valid/path', '{QDUE}') returning id into bad;
      -- ten leases that each expire before the next claim: attempts count at CLAIM time
      for i in 1..10 loop
        t := '{T0}'::timestamptz + (i * interval '10 minutes');
        select count(*) into n from private.claim_cleanup_core(t, 50) k where k.id in (a, b, c);
        if n <> 3 then r := r || 'claim' || i || '_handed=' || n || ' '; end if;
      end loop;
      select attempts into x from public.storage_cleanup_queue where id = a;
      if x <> 10 then r := r || 'attempts_after_10=' || x || ' '; end if;
      -- invalid path: dead-lettered on its first claim, never handed out
      if exists (select 1 from public.storage_cleanup_queue where id = bad and (dead_at is null or last_error_class <> 'invalid_path' or attempts <> 0)) then r := r || 'invalid_path_not_dead '; end if;
      -- a fail at attempts=10 is terminal
      select q.claim_id into claim from public.storage_cleanup_queue q where q.id = c;
      res := private.fail_cleanup_core('{T0}'::timestamptz + interval '101 minutes', claim, c, 'storage_error');
      if res <> 'dead' then r := r || 'fail_at_10=' || res || ' '; end if;
      -- 11th claim: a and b are dead-lettered (attempts_exhausted), nothing is handed out
      select count(*) into n from private.claim_cleanup_core('{T0}'::timestamptz + interval '200 minutes', 50) k where k.id in (a, b, c, bad);
      if n <> 0 then r := r || 'handed_out_after_dead=' || n || ' '; end if;
      if (select count(*) from public.storage_cleanup_queue q where q.id in (a, b, c) and q.dead_at is not null) <> 3 then r := r || 'not_all_dead '; end if;
      if (select last_error_class from public.storage_cleanup_queue where id = a) <> 'attempts_exhausted' then r := r || 'class_a '; end if;
      select count(*) into n from private.claim_cleanup_core('{T0}'::timestamptz + interval '300 minutes', 50) k where k.id in (a, b, c, bad);
      if n <> 0 then r := r || 'dead_reclaimed=' || n || ' '; end if;
      -- oversized requeue refused
      begin
        perform private.api_requeue_dead_cleanup(array(select g::bigint from generate_series(1, 501) g));
        r := r || 'oversize_requeue_accepted ';
      exception when sqlstate '22023' then null; end;
      -- operator requeue: only dead rows, attempts reset, then claimable again; second call revives nothing
      n := private.api_requeue_dead_cleanup(array[a, b, bad]);
      if n <> 3 then r := r || 'requeued=' || n || ' '; end if;
      if exists (select 1 from public.storage_cleanup_queue where id in (a, b, bad) and (dead_at is not null or attempts <> 0 or claim_id is not null or last_error_class is not null)) then r := r || 'requeue_state '; end if;
      n := private.api_requeue_dead_cleanup(array[a, b]);
      if n <> 0 then r := r || 'requeue_not_idempotent=' || n || ' '; end if;
      select count(*) into n from private.claim_cleanup_core('2099-02-01'::timestamptz, 50) k where k.id in (a, b, bad);
      if n <> 2 then r := r || 'reclaim_after_requeue=' || n || ' '; end if;      -- a and b; the invalid path dead-letters again
      if (select attempts from public.storage_cleanup_queue where id = a) <> 1 then r := r || 'attempts_after_requeue '; end if;
      delete from public.storage_cleanup_queue where id in (a, b, c, bad);
      return case when r = '' then 'ok' else r end;
    end $f$;
    select pg_temp.t16() as res;"""
    res = must(sql)[0]["res"]
    return res == "ok", f"in-transaction result={res}; rows left={q_leftovers()}"


# ----- Phase 5 scenarios (migration 22: finalization barrier, regeneration, deletion lock fix) ----------------------------------------
# The synthetic story's finalize_after is moved to 2099 so the LIVE tick never finalizes it; racers call the cores with an as-of in
# 2099. The barrier is NOWAIT: a finalizer or regenerator that meets a held lock fails with 55P03 (busy, retried on the next tick), so
# 55P03 is an allowed outcome for THOSE racers only; a deadlock (40P01) or a lock timeout of a user request is always a failure.
FAR = "'2099-01-01 00:00:00+00'::timestamptz"


def story_of(circle):
    return must(f"select id::text as id from public.daily_stories where circle_id = '{circle}' order by local_date desc limit 1", readonly=True)[0]["id"]


def park_story(story):
    must(f"update public.daily_stories set finalize_after = {FAR} where id = '{story}';")


def manifest_vs_ready(story):
    """(status, stale, manifest post ids, ready post ids) of a story."""
    r = must(f"""select s.status, s.manifest_stale_at is not null as stale,
                        (select string_agg(p, ',' order by p) from public.story_manifests m, jsonb_array_elements(m.manifest -> 'chapters') c,
                                jsonb_array_elements(c -> 'scenes') sc, jsonb_array_elements_text(sc -> 'posts') p
                          where m.story_id = s.id and m.revision = s.current_revision) as man,
                        (select string_agg(d.id::text, ',' order by d.id::text) from public.daily_posts d where d.story_id = s.id and d.status = 'ready') as ready,
                        (select count(*) from public.story_manifests m where m.story_id = s.id) as revs
                   from public.daily_stories s where s.id = '{story}'""", readonly=True)[0]
    return r


def busy_ok(x):
    return x.startswith("ERR 55P03") or x.startswith("ERR lock_not_available") or "could not obtain lock" in x


def finalized_story_with(posts_by):
    """A circle whose story is finalized (as of 2099) with one ready post per listed user. Returns (circle, story, {user: post})."""
    setup_users(max(posts_by) + 1)
    circle = new_circle(posts_by[0])
    for n in posts_by[1:]:
        add_member_today(circle, n)
    posts = {n: ready_post(n, circle) for n in posts_by}
    story = story_of(circle)
    park_story(story)
    assert must(f"select private.finalize_story_core('{story}'::uuid, {FAR}) as r")[0]["r"] == "finalized"
    return circle, story, posts


def s_commit_vs_finalize():
    """A commit races finalization of its story: either the photo lands and a later finalization includes it, or finalization wins and
    the commit is refused; a ready photo is never missing from a finalized manifest, and nothing deadlocks."""
    setup_users(2)
    circle = new_circle(1)
    post = as_user(1, api_begin(circle))[0]["id"]
    fake_objects(post)
    story = story_of(circle)
    park_story(story)
    now = must("select extract(epoch from clock_timestamp())::float8 as t", readonly=True)[0]["t"]
    start = round(now + LEAD, 3)
    with cf.ThreadPoolExecutor(max_workers=2) as ex:
        f1 = ex.submit(query, racer_sql(start, 1, f"select public.commit_submission('{post}'::uuid, 1080, 1440, null)"))
        f2 = ex.submit(query, f"select pg_sleep_until(to_timestamp({start}));\nselect (select private.finalize_story_core('{story}'::uuid, {FAR})) as res, pg_sleep({HOLD});")
        res = [("ERR " + e) if e else str(r[0]["res"]) for r, e in (f1.result(), f2.result())]
    commit, fin = res
    if busy_ok(fin):                                                   # the commit held the story: finalize again now
        fin2 = must(f"select private.finalize_story_core('{story}'::uuid, {FAR}) as r")[0]["r"]
    else:
        fin2 = fin
    m = manifest_vs_ready(story)
    deadlock = [x for x in res if "40P01" in x or "57014" in x or "unexpected status" in x]
    if commit == "ready":                                              # the photo landed first: it must be in revision 1
        consistent = m["status"] == "finalized" and (m["man"] or "") == (m["ready"] or "") and m["revs"] == 1
        ok = consistent and post in (m["man"] or "")
    else:                                                              # finalization won: the late commit is refused; no photo, no story
        consistent = m["status"] == "empty" and m["revs"] == 0 and not m["ready"]
        ok = consistent and commit == "ERR P0001 window_closed" and fin == "empty"
    return ok and not deadlock, f"commit={commit[:40]} finalize={fin[:40]} then={fin2} status={m['status']} manifest==ready={consistent}"


def s_join_vs_finalize_reveal():
    """Simultaneous reveal (migration 20261222150000): a same-day joiner whose window closes LATER races finalization of the open story.
    Either the join lands first (the close moves out, finalization is busy and succeeds on retry, every row carries ONE reveal instant)
    or finalization wins (the story is finalized, the joiner is not admitted to it, the owner's reveal is untouched). Never two instants,
    never a duplicate row, never a deadlock."""
    setup_users(2)
    circle = new_circle(1)
    ready_post(1, circle)
    story = story_of(circle)
    must("update public.profiles set timezone = 'Pacific/Pago_Pago' where id = '" + uid(2) + "';")       # UTC-11: closes hours after a UTC owner
    must(f"insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date) select '{circle}', '{uid(2)}', 'member', s.local_date + 1 "
         f"from public.daily_stories s where s.id = '{story}';")
    # the story closes in 30 minutes (the live tick, which only finalizes due stories, leaves it alone); finalization is called with an as-of after that close
    must(f"update public.daily_stories set finalize_after = now() + interval '30 minutes' where id = '{story}';")
    before = must(f"select finalize_after::text as f, (finalize_after + interval '1 minute')::text as asof from public.daily_stories where id = '{story}'", readonly=True)[0]
    owner_before = must(f"select reveal_at::text as r from public.story_member_reveals where story_id = '{story}'", readonly=True)
    now = must("select extract(epoch from clock_timestamp())::float8 as t", readonly=True)[0]["t"]
    start = round(now + LEAD, 3)
    with cf.ThreadPoolExecutor(max_workers=2) as ex:
        f1 = ex.submit(query, f"select pg_sleep_until(to_timestamp({start}));\nselect (select private.admit_member_to_open_days('{circle}'::uuid, '{uid(2)}'::uuid, pg_catalog.clock_timestamp())::text) as res, pg_sleep({HOLD});")
        f2 = ex.submit(query, f"select pg_sleep_until(to_timestamp({start}));\nselect (select private.finalize_story_core('{story}'::uuid, '{before['asof']}'::timestamptz)) as res, pg_sleep({HOLD});")
        res = [("ERR " + e) if e else str(r[0]["res"]) for r, e in (f1.result(), f2.result())]
    admit, fin = res
    deadlock = [x for x in res if "40P01" in x or "57014" in x or "unexpected status" in x]
    st = must(f"select status, finalize_after::text as f, (finalize_after + interval '1 minute')::text as asof from public.daily_stories where id = '{story}'", readonly=True)[0]
    if st["status"] == "open":                                         # the join held the circle: finalization was busy; run it again after the (extended) close
        fin = must(f"select private.finalize_story_core('{story}'::uuid, '{st['asof']}'::timestamptz) as r")[0]["r"]
    rows = must(f"select user_id::text as u, reveal_at::text as r, (r.reveal_at >= (select s.finalize_after from public.daily_stories s where s.id = r.story_id)) as shared from public.story_member_reveals r where story_id = '{story}'", readonly=True)
    final = must(f"select status from public.daily_stories where id = '{story}'", readonly=True)[0]["status"]
    windows = must(f"select count(*) as n from public.member_day_windows where story_id = '{story}' and user_id = '{uid(2)}'", readonly=True)[0]["n"]
    users = [r["u"] for r in rows]
    distinct = len({r["r"] for r in rows})
    if admit not in ("null", "None", ""):                              # the join landed first
        ok = (final == "finalized" and fin == "finalized" and len(rows) == 2 and len(set(users)) == 2 and distinct == 1
              and all(r["shared"] for r in rows) and windows == 1 and st["f"] > before["f"])
        how = "join first"
    else:                                                              # finalization landed first: the joiner is not admitted to a finalized story
        ok = (final == "finalized" and len(rows) == 1 and distinct == 1 and windows == 0
              and rows[0]["r"] == owner_before[0]["r"])
        how = "finalize first"
    return ok and not deadlock, f"{how}: admit={admit[:12]} finalize={fin[:24]} status={final} rows={len(rows)} distinct_reveals={distinct} joiner_window={windows}"


def s_comment_vs_photo_delete():
    """Engagement follow-up (migration 20261223150000): a comment and a reaction race a photo being deleted. The deleting transaction is held open
    (its trigger has already removed the interactions); the writes start meanwhile. They must WAIT for the photo row (shared lock), then find the
    photo gone and refuse: no comment or reaction may be stored on a photo that is no longer ready."""
    setup_users(2)
    circle = new_circle(1)
    story = story_of(circle)
    post = str(uuidlib.uuid4())
    must(f"insert into public.circle_memberships (circle_id, user_id, role, first_eligible_date, joined_at) select '{circle}', '{uid(2)}', 'member', s.local_date, now() - interval '3 days' "
         f"from public.daily_stories s where s.id = '{story}';")
    must(f"insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, captured_at, captured_at_source, width, height, display_path, thumb_path, committed_at) "
         f"select '{post}', s.circle_id, '{uid(1)}', s.id, s.local_date, 1, 1, 'ready', gen_random_uuid(), now(), 'camera_client', 1080, 1440, "
         f"s.circle_id || '/' || '{post}' || '/display.webp', s.circle_id || '/' || '{post}' || '/thumb.webp', now() from public.daily_stories s where s.id = '{story}';")
    must(f"update public.daily_stories set status = 'finalized', finalize_after = now() - interval '2 hours' where id = '{story}';")
    must(f"insert into public.story_member_reveals (story_id, user_id, reveal_at) select '{story}', u, now() - interval '1 hour' from unnest(array['{uid(1)}'::uuid, '{uid(2)}'::uuid]) u "
         f"on conflict (story_id, user_id) do update set reveal_at = excluded.reveal_at;")
    now = must("select extract(epoch from clock_timestamp())::float8 as t", readonly=True)[0]["t"]
    start = round(now + LEAD, 3)
    with cf.ThreadPoolExecutor(max_workers=3) as ex:
        fd = ex.submit(query, f"select pg_sleep_until(to_timestamp({start}));\nupdate public.daily_posts set status = 'deleted' where id = '{post}';\nselect pg_sleep(3);\nselect 1 as x;")
        fc = ex.submit(query, f"select pg_sleep_until(to_timestamp({start + 1.0}));\nselect private.add_photo_comment_core('{uid(2)}'::uuid, clock_timestamp(), '{post}'::uuid, 'late comment')::text as res;")
        fr = ex.submit(query, f"select pg_sleep_until(to_timestamp({start + 1.0}));\nselect private.set_photo_reaction_core('{uid(2)}'::uuid, clock_timestamp(), '{post}'::uuid, 'fire')::text as res;")
        d, c, r = fd.result(), fc.result(), fr.result()
    left = must(f"select (select count(*) from public.photo_comments where post_id = '{post}') as c, (select count(*) from public.photo_reactions where post_id = '{post}') as r", readonly=True)[0]
    errs = [str(x[1]) for x in (c, r)]
    refused = all("not_available" in e for e in errs)
    ok = refused and left["c"] == 0 and left["r"] == 0 and not d[1]
    return ok, f"comment_err={errs[0][:40]} reaction_err={errs[1][:40]} stored_comments={left['c']} stored_reactions={left['r']}"


def s_commit_vs_circle_deletion():
    """A commit races the deletion of its circle: no deadlock or lock timeout; the circle ends deleted (or already purged); its story is
    never finalized (skipped) and nothing of it is ever viewable."""
    setup_users(2)
    circle = new_circle(1)
    post = as_user(1, api_begin(circle))[0]["id"]
    fake_objects(post)
    story = story_of(circle)
    park_story(story)
    res = race([(1, f"select public.commit_submission('{post}'::uuid, 1080, 1440, null)"),
                (1, f"select public.delete_circle('{circle}'::uuid, 'Conc')::text")])
    r = must(f"select count(*) as n, count(*) filter (where deleted_at is not null) as soft from public.circles where id = '{circle}'", readonly=True)[0]
    fin = must(f"select coalesce((select private.finalize_story_core('{story}'::uuid, {FAR})), 'gone') as r")[0]["r"]
    gone = r["n"] == 0 or r["soft"] == 1
    return not bad_results(res) and gone and fin in ("skipped", "gone"), f"commit={res[0][:40]} delete={res[1][:30]} circle_rows={r['n']} soft={r['soft']} finalize={fin}"


def s_two_finalizers():
    """Two finalizers race on one due story: exactly one finalizes, the other is busy (NOWAIT) or finds it no longer due; one revision."""
    setup_users(2)
    circle = new_circle(1)
    ready_post(1, circle)
    story = story_of(circle)
    park_story(story)
    res = race_raw([f"select private.finalize_story_core('{story}'::uuid, {FAR})"] * 2)
    m = manifest_vs_ready(story)
    wins = res.count("finalized")
    others_ok = all(x == "finalized" or x == "not_due" or busy_ok(x) for x in res)
    return wins == 1 and others_ok and m["revs"] == 1 and m["man"] == m["ready"], f"results={[x[:30] for x in res]} revisions={m['revs']}"


def s_two_deletions_finalized_story():
    """Two members delete their photos of the SAME finalized story at once (the deletion lock fix): both succeed, no deadlock, the
    story is stale, and a regeneration then serves exactly the remaining photo."""
    circle, story, posts = finalized_story_with([1, 2, 3])
    res = race([(1, f"select public.delete_contribution('{posts[1]}'::uuid)::text"),
                (2, f"select public.delete_contribution('{posts[2]}'::uuid)::text")])
    m1 = manifest_vs_ready(story)
    regen = must(f"select private.regenerate_story_core('{story}'::uuid, {FAR}) as r")[0]["r"]
    m2 = manifest_vs_ready(story)
    ok = (not bad_results(res) and m1["stale"] and regen == "regenerated" and not m2["stale"] and m2["man"] == m2["ready"] == posts[3] and m2["revs"] == 1)
    return ok, f"deletes={[x[:20] for x in res]} stale_after={m1['stale']} regen={regen} served={'remaining only' if m2['man'] == posts[3] else m2['man']}"


def s_delete_vs_regenerate():
    """A deletion races the regeneration of its (already stale) story: never a servable manifest that still references a deleted photo;
    after any follow-up regeneration the manifest equals the remaining photos."""
    circle, story, posts = finalized_story_with([1, 2, 3])
    as_user(1, f"select public.delete_contribution('{posts[1]}'::uuid)::text as r")          # stale now
    now = must("select extract(epoch from clock_timestamp())::float8 as t", readonly=True)[0]["t"]
    start = round(now + LEAD, 3)
    with cf.ThreadPoolExecutor(max_workers=2) as ex:
        f1 = ex.submit(query, racer_sql(start, 2, f"select public.delete_contribution('{posts[2]}'::uuid)::text"))
        f2 = ex.submit(query, f"select pg_sleep_until(to_timestamp({start}));\nselect (select private.regenerate_story_core('{story}'::uuid, {FAR})) as res, pg_sleep({HOLD});")
        res = [("ERR " + e) if e else str(r[0]["res"]) for r, e in (f1.result(), f2.result())]
    m = manifest_vs_ready(story)
    servable_with_deleted = (not m["stale"]) and m["man"] != m["ready"]
    regen2 = must(f"select private.regenerate_story_core('{story}'::uuid, {FAR}) as r")[0]["r"]
    m2 = manifest_vs_ready(story)
    user_bad = [x for x in res[:1] if "40P01" in x or "55P03" in x or "57014" in x or "unexpected status" in x]
    regen_ok = res[1] in ("regenerated", "not_stale") or busy_ok(res[1])
    ok = not user_bad and regen_ok and not servable_with_deleted and not m2["stale"] and m2["man"] == m2["ready"] == posts[3]
    return ok, f"delete={res[0][:20]} regenerate={res[1][:30]} servable_stale={servable_with_deleted} then={regen2} final_ok={m2['man'] == posts[3]}"


def s_account_deletion_vs_finalize():
    """A member requests account deletion while the story is finalized: no deadlock; the member's photo is never served after the worker
    deletes it (stale, then regenerated without it)."""
    setup_users(3)
    circle = new_circle(1)
    add_member_today(circle, 2)
    ready_post(1, circle)
    p2 = ready_post(2, circle)
    story = story_of(circle)
    park_story(story)
    now = must("select extract(epoch from clock_timestamp())::float8 as t", readonly=True)[0]["t"]
    start = round(now + LEAD, 3)
    with cf.ThreadPoolExecutor(max_workers=2) as ex:
        # the core with a fresh-session instant (the public RPC needs a real recent sign-in, which a SQL racer cannot have)
        f1 = ex.submit(query, f"select pg_sleep_until(to_timestamp({start}));\nselect (select private.request_account_deletion_core('{uid(2)}'::uuid, null, clock_timestamp())::text) as res, pg_sleep({HOLD});")
        f2 = ex.submit(query, f"select pg_sleep_until(to_timestamp({start}));\nselect (select private.finalize_story_core('{story}'::uuid, {FAR})) as res, pg_sleep({HOLD});")
        res = [("ERR " + e) if e else str(r[0]["res"]) for r, e in (f1.result(), f2.result())]
    if busy_ok(res[1]):
        must(f"select private.finalize_story_core('{story}'::uuid, {FAR}) as r")
    # let the worker delete the account's content (as the live tick would), then regenerate
    must(f"select private.process_deletion_jobs(5, clock_timestamp()) as n")
    must(f"select private.regenerate_story_core('{story}'::uuid, {FAR}) as r")
    m = manifest_vs_ready(story)
    leaked = p2 in (m["man"] or "") and not m["stale"]
    must(f"delete from public.deletion_jobs where subject_id = '{uid(2)}';")      # synthetic job row (no foreign key, would outlive cleanup)
    return (not [x for x in res[:1] if "40P01" in x or "57014" in x or "unexpected status" in x] and not leaked
            and (m["man"] or "") == (m["ready"] or "")), f"request={res[0][:30]} finalize={res[1][:30]} status={m['status']} deleted_photo_served={leaked}"


def s_finalize_after_commit_in_flight():
    """The commit gets there first (the finalizer starts 0.5 s later, while the commit's transaction is still open): the finalizer meets
    the held story lock, never waits (NOWAIT, 55P03) and a later finalization includes the photo: ready photo present in revision 1."""
    setup_users(2)
    circle = new_circle(1)
    post = as_user(1, api_begin(circle))[0]["id"]
    fake_objects(post)
    story = story_of(circle)
    park_story(story)
    now = must("select extract(epoch from clock_timestamp())::float8 as t", readonly=True)[0]["t"]
    start = round(now + LEAD, 3)
    with cf.ThreadPoolExecutor(max_workers=2) as ex:
        f1 = ex.submit(query, racer_sql(start, 1, f"select public.commit_submission('{post}'::uuid, 1080, 1440, null)"))
        f2 = ex.submit(query, f"select pg_sleep_until(to_timestamp({start + 0.5}));\nselect (select private.finalize_story_core('{story}'::uuid, {FAR})) as res, pg_sleep(0.2);")
        res = [("ERR " + e) if e else str(r[0]["res"]) for r, e in (f1.result(), f2.result())]
    commit, fin = res
    then = must(f"select private.finalize_story_core('{story}'::uuid, {FAR}) as r")[0]["r"] if busy_ok(fin) else fin
    m = manifest_vs_ready(story)
    ok = commit == "ready" and (busy_ok(fin) or fin == "finalized") and then in ("finalized", "not_due") and m["status"] == "finalized" and post in (m["man"] or "") and m["man"] == m["ready"] and m["revs"] == 1
    return ok, f"commit={commit} finalize={fin[:34]} then={then} manifest_has_photo={post in (m['man'] or '')}"


# ----- Phase 6 scenarios (migrations 26 and 27: notification dispatch) ------------------------------------------------------------------
# Synthetic users get a session and a token; the kill switch is turned on only for the scenario and cleanup() restores it (off, cap 10).
# Cores are called with an explicit as-of just after the story's reveal instant, so nothing here depends on the clock and the live
# tick (which sends nothing: the dispatcher function is not triggered while the kill switch is off) never meets these rows.
def sess(n):
    return f"00000000-0000-4000-8000-0000000d{n:04x}"


SYN = f"user_id in (select id from auth.users where email like '{EMAIL_LIKE}')"     # rows belonging to this runner's synthetic users


def give_tokens(users):
    for n in users:
        must(f"insert into auth.sessions (id, user_id) values ('{sess(n)}', '{uid(n)}');")
        must(f"insert into public.push_tokens (token, user_id, platform, session_id) values ('ExponentPushToken[zzconc{n:06d}abcdefghij]', '{uid(n)}', 'ios', '{sess(n)}');")
        must(f"update public.notification_prefs set push_opt_in_at = now() where user_id = '{uid(n)}';")      # the in-app opt-in


def notify_story(users):
    circle, story, posts = finalized_story_with(users)
    # reveal rows are created at freeze time only, and add_member_today adds the later members after it: give them the owner's
    must(f"insert into public.story_member_reveals (story_id, user_id, reveal_at) select r.story_id, u.id, r.reveal_at "
         f"from public.story_member_reveals r join auth.users u on u.id = any (array[{','.join(repr(uid(n)) for n in users)}]::uuid[]) "
         f"where r.story_id = '{story}' and r.user_id = '{uid(users[0])}' on conflict do nothing;")
    give_tokens(users)
    must("update public.app_config set notifications_enabled = true;")
    as_of = must(f"select (max(reveal_at) + interval '1 minute')::text as t from public.story_member_reveals where story_id = '{story}'", readonly=True)[0]["t"]
    return circle, story, f"'{as_of}'::timestamptz"


def s_notify_two_claimers():
    """Two dispatchers claim at the same instant: every user is claimed exactly once in total (SKIP LOCKED), one budget slot each."""
    circle, story, as_of = notify_story([1, 2, 3])
    res = race_raw([f"select count(*)::text from private.notify_claim_work({as_of}, 100)"] * 2)
    total = sum(int(x) for x in res if x.isdigit())
    claims = must(f"select count(*) as n, count(distinct user_id) as u from public.notification_claims where user_id in (select id from auth.users where email like '{EMAIL_LIKE}')", readonly=True)[0]
    budget = must(f"select coalesce(sum(n), 0) as n, count(*) as r from public.notification_daily_counts where user_id in (select id from auth.users where email like '{EMAIL_LIKE}')", readonly=True)[0]
    return total == 3 and claims["n"] == 3 and claims["u"] == 3 and budget["n"] == 3 and budget["r"] == 3, f"claimed per racer={res} claim rows={claims['n']} budget slots={budget['n']}"


def s_notify_budget_cap():
    """Concurrent budget takes never exceed the cap and a reminder can never use the slot reserved for a highlight."""
    setup_users(1)
    must("update public.app_config set daily_notification_cap = 3;")
    take = lambda kind: f"select (private.notification_budget_take('{uid(1)}'::uuid, '2099-03-01 12:00:00+00'::timestamptz, '{kind}') is not null)::text"
    res = race_raw([take("capture")] * 6)
    caps = res.count("true")
    hl = race_raw([take("highlight")] * 3)
    total = must(f"select coalesce(sum(n), 0) as n from public.notification_daily_counts where user_id = '{uid(1)}'", readonly=True)[0]["n"]
    return caps == 2 and hl.count("true") == 1 and total == 3, f"reminders granted={caps} (limit 2) highlights granted={hl.count('true')} (1 slot left) total={total} (cap 3)"


def s_notify_recheck_once():
    """Two dispatchers recheck the same claim: the tokens are handed out exactly once (no duplicate send), the claim is dispatching."""
    circle, story, as_of = notify_story([1])
    must(f"select count(*) from private.notify_claim_work({as_of}, 100)")
    cid = must(f"select claim_id::text as c from public.notification_claims where {SYN}", readonly=True)[0]["c"]
    res = race_raw([f"select count(*)::text from private.notify_recheck_core({as_of}, array['{cid}'::uuid])"] * 2)
    state = must(f"select state from public.notification_claims where {SYN}", readonly=True)[0]["state"]
    return sorted(res) == ["0", "1"] and state == "dispatching", f"rows handed out per racer={res} state={state}"


def s_notify_complete_vs_release():
    """A completion and a release race for one dispatching claim: exactly one wins; the budget matches the outcome (sent keeps its slot,
    released gives it back); never both."""
    circle, story, as_of = notify_story([1])
    must(f"select count(*) from private.notify_claim_work({as_of}, 100)")
    cid = must(f"select claim_id::text as c from public.notification_claims where {SYN}", readonly=True)[0]["c"]
    must(f"select count(*) from private.notify_recheck_core({as_of}, array['{cid}'::uuid])")
    tok = f"ExponentPushToken[zzconc{1:06d}abcdefghij]"
    results = f"jsonb_build_array(jsonb_build_object('token', '{tok}', 'status', 'ok', 'ticket_id', 'ticket-conc-000001'))"
    res = race_raw([f"select private.notify_complete_core({as_of}, '{cid}'::uuid, {results}, false)",
                    f"select private.notify_release_core({as_of}, '{cid}'::uuid)"])
    st = must(f"select c.state, (select coalesce(sum(n), 0) from public.notification_daily_counts where user_id in (select id from auth.users where email like '{EMAIL_LIKE}')) as slots, "
              f"(select count(*) from public.push_deliveries where user_id in (select id from auth.users where email like '{EMAIL_LIKE}')) as deliveries, "
              f"(select notify_status from public.story_member_reveals where user_id in (select id from auth.users where email like '{EMAIL_LIKE}') limit 1) as reveal from public.notification_claims c where c.user_id in (select id from auth.users where email like '{EMAIL_LIKE}')", readonly=True)[0]
    sent = st["state"] == "sent" and st["slots"] == 1 and st["deliveries"] == 1 and st["reveal"] == "sent"
    released = st["state"] in ("released", "skipped") and st["slots"] == 0 and st["deliveries"] == 0 and st["reveal"] in ("pending", "skipped")
    return (sent or released) and not (sent and released), f"results={[x[:30] for x in res]} final={st}"


def s_notify_receipt_lease():
    """Two receipt workers ask for the same due receipts at once: each delivery is handed to exactly one of them."""
    setup_users(1)
    must(f"insert into public.push_deliveries (user_id, token_hash, kind, ticket_id, created_at) select '{uid(1)}', repeat('a', 64), 'highlight', 'ticket-conc-' || g, '2099-03-01 10:00:00+00' from generate_series(1, 5) g;")
    res = race_raw(["select count(*)::text from private.notify_receipts_due_core('2099-03-01 10:20:00+00', 100)"] * 2)
    again = must("select count(*) as n from private.notify_receipts_due_core('2099-03-01 10:25:00+00', 100)")[0]["n"]
    later = must("select count(*) as n from private.notify_receipts_due_core('2099-03-01 10:40:00+00', 100)")[0]["n"]
    return sum(int(x) for x in res if x.isdigit()) == 5 and again == 0 and later == 5, f"handed out={res} within lease={again} after lease={later}"


def s_notify_token_move_race():
    """Two accounts register the same device token at once: exactly one row, owned by one of them, never both; the loser's own list stays consistent."""
    setup_users(2)
    for n in (1, 2):
        must(f"insert into auth.sessions (id, user_id) values ('{sess(n)}', '{uid(n)}');")
    tok = "ExponentPushToken[zzconcmoveabcdefghij]"
    now = must("select extract(epoch from clock_timestamp())::float8 as t", readonly=True)[0]["t"]
    start = round(now + LEAD, 3)
    def racer(n):
        return (f"select pg_sleep_until(to_timestamp({start}));\nset local role authenticated;\n"
                f"select set_config('request.jwt.claims', '{{\"sub\":\"{uid(n)}\",\"role\":\"authenticated\",\"session_id\":\"{sess(n)}\"}}', true);\n"
                f"select (public.register_push_token('{tok}', 'ios'))::text as res, pg_sleep({HOLD});")
    with cf.ThreadPoolExecutor(max_workers=2) as ex:
        out = [f.result() for f in [ex.submit(query, racer(n)) for n in (1, 2)]]
    rows = must(f"select user_id::text as u, session_id::text as s from public.push_tokens where token = '{tok}'", readonly=True)
    errs = [e for _, e in out if e]
    bound = len(rows) == 1 and rows[0]["s"] == sess(1 if rows[0]["u"] == uid(1) else 2)       # the surviving row is bound to ITS owner's session
    return len(rows) == 1 and rows[0]["u"] in (uid(1), uid(2)) and bound and not errs, f"owners={[r['u'][-4:] for r in rows]} session_matches_owner={bound} errors={errs}"


def s_notify_register_vs_signout():
    """A registration races the sign-out (the session row disappears): whatever the order, a token bound to the dead session is never live."""
    setup_users(1)
    must(f"insert into auth.sessions (id, user_id) values ('{sess(1)}', '{uid(1)}');")
    tok = "ExponentPushToken[zzconcsignoabcdefghij]"
    now = must("select extract(epoch from clock_timestamp())::float8 as t", readonly=True)[0]["t"]
    start = round(now + LEAD, 3)
    reg = (f"select pg_sleep_until(to_timestamp({start}));\nset local role authenticated;\n"
           f"select set_config('request.jwt.claims', '{{\"sub\":\"{uid(1)}\",\"role\":\"authenticated\",\"session_id\":\"{sess(1)}\"}}', true);\n"
           f"select (public.register_push_token('{tok}', 'ios'))::text as res, pg_sleep({HOLD});")
    out = race_raw_queries([reg, f"select pg_sleep_until(to_timestamp({start}));\ndelete from auth.sessions where id = '{sess(1)}';\nselect 'deleted' as res, pg_sleep({HOLD});"])
    live = must(f"select private.has_live_push_token('{uid(1)}'::uuid, clock_timestamp()) as l")[0]["l"]
    reg_ok = out[0] in ("", "None", "null") or out[0].startswith("ERR") and "not_authorized" in out[0]     # registered before the sign-out, or refused after it: both fine
    return live is False and reg_ok, f"results={[x[:40] for x in out]} token live after sign-out={live}"


def race_raw_queries(sqls):
    with cf.ThreadPoolExecutor(max_workers=len(sqls)) as ex:
        res = [f.result() for f in [ex.submit(query, q) for q in sqls]]
    return [("ERR " + e) if e else str(r[0]["res"]) for r, e in res]


def s_notify_reassign_vs_recheck():
    """The device changes hands while the dispatcher rechecks: no error or deadlock; the token ends up with the new account only, and the claim
    is consistent with what was handed out (handed out = dispatching; nothing handed out = released with the highlight back to pending)."""
    circle, story, as_of = notify_story([1, 2])
    must(f"select count(*) from private.notify_claim_work({as_of}, 100)")
    cid = must(f"select claim_id::text as c from public.notification_claims where user_id = '{uid(1)}'", readonly=True)[0]["c"]
    tok = f"ExponentPushToken[zzconc{1:06d}abcdefghij]"
    res = race_raw([f"select count(*)::text from private.notify_recheck_core({as_of}, array['{cid}'::uuid])",
                    f"select (private.register_push_token_core('{uid(2)}'::uuid, clock_timestamp(), '{tok}', 'ios', '{sess(2)}'::uuid))::text"])
    owner = must(f"select user_id::text as u from public.push_tokens where token = '{tok}'", readonly=True)[0]["u"]
    st = must(f"select c.state, (select notify_status from public.story_member_reveals where user_id = '{uid(1)}' limit 1) as reveal from public.notification_claims c where c.claim_id = '{cid}'", readonly=True)[0]
    handed = res[0] == "1"
    consistent = (handed and st["state"] == "dispatching") or (res[0] == "0" and st["state"] == "released" and st["reveal"] == "pending")
    return owner == uid(2) and consistent and not any(x.startswith("ERR") for x in res), f"recheck handed out={res[0]} registration={res[1][:20]} owner_is_new_account={owner == uid(2)} claim={st['state']}/{st['reveal']}"


def s_notify_revoke_vs_recheck():
    """A session is revoked while the dispatcher rechecks: whatever the order, no error; tokens are handed out only if the recheck won, otherwise the claim is released."""
    circle, story, as_of = notify_story([1])
    must(f"select count(*) from private.notify_claim_work({as_of}, 100)")
    cid = must(f"select claim_id::text as c from public.notification_claims where user_id = '{uid(1)}'", readonly=True)[0]["c"]
    now = must("select extract(epoch from clock_timestamp())::float8 as t", readonly=True)[0]["t"]
    wait = f"select pg_sleep_until(to_timestamp({round(now + LEAD, 3)}));\n"
    res = race_raw_queries([f"{wait}select (select count(*)::text from private.notify_recheck_core({as_of}, array['{cid}'::uuid])) as res, pg_sleep({HOLD});",
                            f"{wait}with d as (delete from auth.sessions where id = '{sess(1)}' returning 1) select count(*)::text as res, pg_sleep({HOLD}) from d;"])
    st = must(f"select c.state, (select notify_status from public.story_member_reveals where user_id = '{uid(1)}' limit 1) as reveal from public.notification_claims c where c.claim_id = '{cid}'", readonly=True)[0]
    consistent = (res[0] == "1" and st["state"] == "dispatching") or (res[0] == "0" and st["state"] == "released" and st["reveal"] == "pending")
    live = must(f"select private.can_receive_push('{uid(1)}'::uuid, clock_timestamp()) as l")[0]["l"]
    return consistent and res[1] == "1" and live is False and not any(x.startswith("ERR") for x in res), f"recheck handed out={res[0]} revoked={res[1]} claim={st['state']}/{st['reveal']} deliverable_after={live}"


SCENARIOS = {f.__name__[2:]: f for f in (s_join_at_limit, s_circle_cap, s_double_redeem_same_user,
                                         s_single_use_two_users, s_redeem_vs_create_at_cap, s_submit_capacity,
                                         s_replace_race, s_double_commit, s_commit_vs_delete, s_limit_vs_freeze, s_lock_order, s_transfer_race,
                                         s_replace_vs_remove, s_commit_vs_boundary, s_sweeper_vs_commit, s_cross_circle_begins, s_setlimit_vs_begin,
                                         s_same_request_race, s_camera_previous_section_race, s_commit_vs_remove_member, s_commit_vs_leave, s_boundary_adjacent_begins, s_two_members_same_section,
                                         s_delete_vs_begin, s_begin_vs_circle_deletion, s_candidates_vs_commit_remove_sweeper, s_two_candidate_calls, s_claim_race,
                                         s_claim_skip_locked, s_lease_fencing, s_complete_vs_fail, s_dead_letter_requeue,
                                         s_commit_vs_finalize, s_join_vs_finalize_reveal, s_comment_vs_photo_delete, s_commit_vs_circle_deletion, s_two_finalizers, s_two_deletions_finalized_story,
                                         s_delete_vs_regenerate, s_account_deletion_vs_finalize, s_finalize_after_commit_in_flight,
                                         s_notify_two_claimers, s_notify_budget_cap, s_notify_recheck_once, s_notify_complete_vs_release, s_notify_receipt_lease,
                                         s_notify_token_move_race, s_notify_register_vs_signout, s_notify_reassign_vs_recheck, s_notify_revoke_vs_recheck)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repeat", type=int, default=1)
    ap.add_argument("--allow-late", action="store_true", help="run even between 23:05 and 24:00 UTC (strict-section scenarios use the real clock and a day change breaks them)")
    ap.add_argument("--cleanup-only", action="store_true", help="remove leftover synthetic rows (after an interrupted run) and exit")
    ap.add_argument("names", nargs="*")
    a = ap.parse_args()
    names = a.names or list(SCENARIOS)
    clk = must("select extract(hour from clock_timestamp() at time zone 'UTC')::int as h, extract(minute from clock_timestamp() at time zone 'UTC')::int as m", readonly=True)[0]
    if clk["h"] == 23 and clk["m"] >= 5 and not a.allow_late and not a.cleanup_only:
        print("refusing to start between 23:05 and 24:00 UTC (the strict-section scenarios use the real clock); rerun later or pass --allow-late"); return 2
    saved = must("select max_circle_members, max_circles_per_user, notifications_enabled, daily_notification_cap from public.app_config", readonly=True)[0]
    u0, c0 = leftovers()
    if a.cleanup_only:
        cleanup(saved, only_created=False)
        print("cleanup done; leftovers (synthetic users, circles, queue rows):", leftovers(), q_leftovers())
        return 0
    if q_leftovers() != 0:
        print(f"refusing to start: {q_leftovers()} synthetic queue rows already exist; run --cleanup-only first"); return 2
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
        print(f"cleanup check: synthetic users={u}, circles={c} (circles before: {c0}), synthetic queue rows={q_leftovers()}, config restored to {dict(saved)}")
    print("RESULT:", "ALL PASS" if failed == 0 else f"{failed} FAILED")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
