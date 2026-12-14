#!/usr/bin/env python3
"""The sample circle that app-store reviewers use: synthetic people and drawn pictures only. OWNER-RUN.

  python3 -I scripts/ops/demo.py seed <project-ref> [days-open]   create or refresh the circle with a week of memories and
                                                                  switch the reviewer sign-in on (default 30 days)
  python3 -I scripts/ops/demo.py enable <project-ref> <days>      extend the reviewer sign-in
  python3 -I scripts/ops/demo.py disable <project-ref>            KILL SWITCH: no demo account can sign in or refresh
  python3 -I scripts/ops/demo.py rehearse                         development only: run the data script in a
                                                                  transaction that is rolled back

`seed` prints the reviewer's password once, for App Store Connect. It is not stored; seeding again replaces it.
Demo accounts can never share a circle with real accounts (migration 32)."""
import datetime, getpass, importlib.util, json, pathlib, re, secrets, subprocess, sys, tempfile, urllib.error, urllib.parse, urllib.request, uuid

_spec = importlib.util.spec_from_file_location("ourviyo_common", pathlib.Path(__file__).with_name("common.py"))
common = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(common)
stop, psql, backup = common.stop, common.psql, common.backup

ROOT = pathlib.Path(__file__).resolve().parents[2]
PHOTOS = pathlib.Path(__file__).with_name("demo-photos")
PEOPLE = {"reviewer": ("review@demo.example.invalid", "Alex"), "maya": ("maya@demo.example.invalid", "Maya"),
          "sam": ("sam@demo.example.invalid", "Sam"), "priya": ("priya@demo.example.invalid", "Priya")}
# one list per past day, newest first: (who, picture, caption)
DAYS = [
    [("maya", "sunrise-hills", "Up early for this one"), ("sam", "coffee-table", "Second cup already"), ("priya", "window-plant", "New leaf!")],
    [("sam", "sea-sail", "Out on the water"), ("maya", "fruit-bowl", "Market haul"), ("reviewer", "bicycle-wall", "Found my old bike")],
    [("priya", "city-dusk", "The walk home"), ("maya", "forest-path", "Quiet trail"), ("sam", "picnic", "Lunch outside")],
    [("maya", "mountain-lake", "Worth the climb"), ("priya", "rainy-window", "Staying in")],
    [("sam", "campfire-night", "Stories by the fire"), ("priya", "coffee-table", "Slow morning"), ("reviewer", "sunrise-hills", None)],
    [("maya", "window-plant", "Sunny desk"), ("sam", "city-dusk", "Late train")],
    [("priya", "sea-sail", "Weekend"), ("maya", "picnic", "Cherries are in"), ("sam", "forest-path", "Long way round")],
]


def plan(ids, today=None):
    """Fresh ids for one seeding. Returns (circle id, days with story ids and posts)."""
    today = today or datetime.datetime.now(datetime.timezone.utc).date()
    circle, days = str(uuid.uuid4()), []
    for n, posts in enumerate(DAYS, start=1):
        date, rows, slots = (today - datetime.timedelta(days=n)).isoformat(), [], {}
        for who, picture, caption in posts:
            post = str(uuid.uuid4())
            slots[who] = slots.get(who, 0) + 1
            base = f"{circle}/{date}/{ids[who]}/{post}"
            rows.append({"id": post, "user": ids[who], "slot": slots[who], "caption": caption, "picture": picture, "base": base})
        days.append({"story": str(uuid.uuid4()), "date": date, "posts": rows})
    return circle, days


def quote(text):
    return "null" if text is None else "'" + text.replace("'", "''") + "'"


def seed_sql(ids, circle, days, open_days):
    everyone = ", ".join(f"'{i}'" for i in ids.values())
    out = [f"delete from public.circles where owner_id in ({everyone});"]
    for who, (_, name) in PEOPLE.items():
        out.append(f"update public.profiles set display_name = '{name}', timezone = 'UTC', onboarded_at = now(), age_confirmed_at = now() where id = '{ids[who]}';")
        until = f"now() + interval '{int(open_days)} days'" if who == "reviewer" else "null"
        out.append(f"insert into private.demo_accounts (user_id, login_until) values ('{ids[who]}', {until}) on conflict (user_id) do update set login_until = excluded.login_until;")
    first = days[-1]["date"]
    out.append(f"insert into public.circles (id, name, owner_id, current_photo_limit, frozen_through_date) values ('{circle}', 'Weekend Friends', '{ids['maya']}', 4, date '{days[0]['date']}');")
    out.append(f"insert into public.circle_photo_limits (circle_id, effective_from_date, photo_limit, set_by) values ('{circle}', date '{first}', 4, '{ids['maya']}');")
    for who in PEOPLE:
        role = "owner" if who == "maya" else "member"
        out.append(f"insert into public.circle_memberships (circle_id, user_id, role, joined_at, first_eligible_date) values ('{circle}', '{ids[who]}', '{role}', date '{first}' - 1, date '{first}');")
    for day in days:
        d, s = day["date"], day["story"]
        start = f"((date '{d}')::timestamp at time zone 'UTC')"
        out.append(f"insert into public.daily_stories (id, circle_id, local_date, status, photo_limit, freeze_at, finalize_after) values ('{s}', '{circle}', date '{d}', 'open', 4, {start}, now() - interval '1 minute');")
        for who in PEOPLE:
            out.append(f"insert into public.member_day_windows (story_id, user_id, tz, has_window, opens_at, closes_at, active_opens_at) values ('{s}', '{ids[who]}', 'UTC', true, {start} + interval '6 hours', {start} + interval '24 hours', {start} + interval '6 hours');")
            out.append(f"insert into public.story_member_reveals (story_id, user_id, reveal_at, notify_status, notify_skip_reason) values ('{s}', '{ids[who]}', least({start} + interval '32 hours', now() - interval '1 minute'), 'skipped', 'sample_data');")
        for p in day["posts"]:
            taken = f"{start} + interval '{7 + 5 * p['slot']} hours'"
            out.append("insert into public.daily_posts (id, circle_id, user_id, story_id, local_date, slot, section, status, request_id, caption, captured_at, captured_at_source, width, height, display_path, thumb_path, committed_at)"
                       f" values ('{p['id']}', '{circle}', '{p['user']}', '{s}', date '{d}', {p['slot']}, {p['slot']}, 'ready', gen_random_uuid(), {quote(p['caption'])}, {taken}, 'client', 1080, 1350, '{p['base']}/display.webp', '{p['base']}/thumb.webp', {taken});")
            out.append(f"insert into public.daily_contributions (circle_id, user_id, local_date) values ('{circle}', '{p['user']}', date '{d}') on conflict do nothing;")
        out.append(f"select private.finalize_story_core('{s}', now());")
    return "\n".join(out) + "\n"


def api(ref, key, method, path, body=None, content_type="application/json"):
    req = urllib.request.Request(f"https://{ref}.supabase.co/{path}", data=body, method=method,
                                 headers={"apikey": key, "Authorization": f"Bearer {key}", "content-type": content_type, "x-upsert": "true"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, b""


def seed(ref, open_days):
    env = backup.connection(ref)
    key = getpass.getpass("Secret key, sb_secret_... (hidden): ").strip()
    if not key.startswith("sb_secret_"):
        stop("that is not a secret key")
    # the allow-list first: the sign-up hook may also apply to accounts created by the admin API
    import hashlib
    psql(env, "".join(f"insert into public.signup_allowlist (email_sha256) values (decode('{hashlib.sha256(e.encode()).hexdigest()}', 'hex')) on conflict do nothing;\n" for e, _ in PEOPLE.values()))
    ids, password = {}, secrets.token_urlsafe(18)
    for who, (email, _) in PEOPLE.items():
        found = psql(env, f"select u.id, (d.user_id is not null) from auth.users u left join private.demo_accounts d on d.user_id = u.id where u.email = '{email}';\n").strip()
        new = {"password": password if who == "reviewer" else secrets.token_urlsafe(32), "email_confirm": True}
        if found:
            user, ours = found.split("|")
            if ours != "t":   # never adopt an account this script did not create
                stop(f"an account for {who} exists that is not a sample account; delete it in the dashboard, then run seed again")
            status, _ = api(ref, key, "PUT", f"auth/v1/admin/users/{user}", json.dumps(new).encode())
        else:
            status, body = api(ref, key, "POST", "auth/v1/admin/users", json.dumps({**new, "email": email, "user_metadata": {"timezone": "UTC"}}).encode())
            user = json.loads(body)["id"] if status == 200 else ""
        if status != 200 or not user:
            stop(f"could not create the sample account for {who} (HTTP {status})")
        ids[who] = common.uuid_arg(user)
        psql(env, f"insert into private.demo_accounts (user_id) values ('{user}') on conflict (user_id) do nothing;\n")
    # the invite-list entries were only needed to create the accounts
    psql(env, "".join(f"delete from public.signup_allowlist where email_sha256 = decode('{hashlib.sha256(e.encode()).hexdigest()}', 'hex');\n" for e, _ in PEOPLE.values()))
    old = psql(env, "select name from storage.objects o where bucket_id = 'photos' and exists (select 1 from public.daily_posts d where d.user_id in (select user_id from private.demo_accounts) and o.name in (d.display_path, d.thumb_path));\n").split()
    circle, days = plan(ids)
    for day in days:
        for p in day["posts"]:
            for variant in ("display", "thumb"):
                data = (PHOTOS / f"{p['picture']}.{variant}.webp").read_bytes()
                status, _ = api(ref, key, "POST", f"storage/v1/object/photos/{urllib.parse.quote(p['base'])}/{variant}.webp", data, "image/webp")
                if status != 200:
                    stop(f"a sample picture did not upload (HTTP {status})")
    psql(env, "begin;\n" + seed_sql(ids, circle, days, open_days) + "commit;\n")
    for path in old:
        api(ref, key, "DELETE", f"storage/v1/object/photos/{urllib.parse.quote(path)}")
    print(f"\nSample circle ready.\n  Sign in with a password (on the email screen)\n  Email:    {PEOPLE['reviewer'][0]}\n  Password: {password}\n  Valid for {open_days} days. Switch off with: python3 -I scripts/ops/demo.py disable {ref}")


def rehearse():
    """Development only, through the Supabase CLI: everything happens in one transaction that ends in an exception."""
    ids = {who: str(uuid.uuid4()) for who in PEOPLE}
    circle, days = plan(ids)
    migration = ROOT / "supabase/migrations/20261215090000_release_controls.sql"
    applied = f"to_regclass('private.demo_accounts') is not null"
    script = ["begin;"]
    if "--without-migration" not in sys.argv:
        script.append(migration.read_text())
    script.append("set local role postgres;")
    script += [f"insert into auth.users (id, email, raw_user_meta_data) values ('{ids[w]}', 'rehearsal-{ids[w]}@example.invalid', '{{\"timezone\":\"UTC\"}}');" for w in PEOPLE]
    script.append(seed_sql(ids, circle, days, 1))
    script.append(f"""do $r$ declare m int; h text; f int; begin
      select count(*) into m from private.list_memories_core('{ids['reviewer']}', now(), null, null, null, 50);
      select string_agg(state, ',') into h from private.get_highlight_status_core('{ids['reviewer']}', now());
      select count(*) into f from public.daily_stories where circle_id = '{circle}' and status = 'finalized' and current_revision = 1;
      raise exception 'REHEARSAL memories=% highlight=% finalized=%', m, h, f;
    end $r$;""")
    with tempfile.NamedTemporaryFile("w", suffix=".sql") as f:
        f.write("\n".join(script))
        f.flush()
        p = subprocess.run(["supabase", "db", "query", "--linked", "--yes", "-f", f.name], cwd=ROOT, capture_output=True, text=True, timeout=300)
    text = (p.stdout + p.stderr).replace((ROOT / "supabase/.temp/project-ref").read_text().strip(), "<ref>")
    found = re.search(r'(REHEARSAL memories=\d+ highlight=[a-z,]* finalized=\d+|ERROR:[^"\\]{0,300})', text)
    print(found.group(1) if found else text[-600:])


if __name__ == "__main__":
    a = sys.argv[1:]
    if a[:1] == ["rehearse"]:
        rehearse()
    elif len(a) in (2, 3) and a[0] == "seed" and (len(a) == 2 or a[2].isdigit()):
        seed(common.project(a[1]), int(a[2]) if len(a) == 3 else 30)
    elif len(a) == 3 and a[0] == "enable" and a[2].isdigit():
        ref = common.project(a[1])
        print(psql(backup.connection(ref), f"update private.demo_accounts set login_until = now() + interval '{int(a[2])} days' where user_id = (select id from auth.users where email = '{PEOPLE['reviewer'][0]}');\nselect 'on until ' || max(login_until) from private.demo_accounts;\n").strip())
    elif len(a) == 2 and a[0] == "disable":
        ref = common.project(a[1])
        print(psql(backup.connection(ref), "update private.demo_accounts set login_until = null;\ndelete from auth.sessions where user_id in (select user_id from private.demo_accounts);\nselect 'demo sign-in is off';\n").strip())
    else:
        sys.exit(__doc__)
