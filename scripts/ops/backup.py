#!/usr/bin/env python3
"""Back up and restore accounts, app data and photos. OWNER-RUN, in your own terminal.

  python3 -I scripts/ops/backup.py save <project-ref>              write ~/OurviyoBackups/<date>-<ref>/
  python3 -I scripts/ops/backup.py rehearse <backup-dir>           development backups only: load it inside a
                                                                   transaction that is ROLLED BACK, then check counts
  python3 -I scripts/ops/backup.py restore <backup-dir> <ref>      into a project with NO accounts yet

The database password and the secret key are typed at hidden prompts; they are never stored, printed or passed as
command arguments. A production backup holds email addresses and photos: keep it on an encrypted disk, never in Git.
Sessions are not backed up (people sign in again). Project settings, functions and secrets are rebuilt from the
repository and docs/LAUNCH_CHECKLIST.md."""
import datetime, getpass, hashlib, json, os, pathlib, re, shutil, subprocess, sys, tempfile, urllib.parse, urllib.request, uuid

ROOT = pathlib.Path(__file__).resolve().parents[2]
HOME = pathlib.Path.home() / "OurviyoBackups"
KEEP_DAYS = 35                                   # promised in the privacy policy
BUCKET = "photos"
TABLES = ["auth.users", "auth.identities", "public.*", "private.*"]


def stop(msg):
    sys.exit("STOP: " + msg)


def dev_ref():
    return (ROOT / "supabase/.temp/project-ref").read_text().strip()


def tool(name):
    found = shutil.which(name) or f"/opt/homebrew/opt/libpq/bin/{name}"
    if not os.access(found, os.X_OK):
        stop(f"{name} not found (brew install libpq)")
    return found


def connection(ref):
    pooler = ROOT / "supabase/.temp/pooler-url"
    if ref == dev_ref() and pooler.exists():
        host = urllib.parse.urlparse(pooler.read_text().strip()).hostname
    else:
        print("Dashboard > Connect > Session pooler shows the host, like aws-0-<region>.pooler.supabase.com")
        host = input("Session pooler host: ").strip()
    if not re.fullmatch(r"[a-z0-9-]+\.pooler\.supabase\.com", host or ""):
        stop("that is not a session pooler host")
    env = {**os.environ, "PGHOST": host, "PGPORT": "5432", "PGUSER": f"postgres.{ref}", "PGDATABASE": "postgres",
           "PGSSLMODE": "require", "PGPASSWORD": getpass.getpass("Database password (hidden): ")}
    return env


def storage(ref):
    key = getpass.getpass("Secret key, sb_secret_... (hidden): ").strip()
    if not key.startswith("sb_secret_"):
        stop("that is not a secret key")

    def call(method, path, body=None, headers=None):
        req = urllib.request.Request(f"https://{ref}.supabase.co/storage/v1/{path}", data=body, method=method,
                                     headers={"apikey": key, "Authorization": f"Bearer {key}", **(headers or {})})
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.read()
    return call


def list_objects(call, prefix=""):
    offset = 0
    while True:
        body = json.dumps({"prefix": prefix, "limit": 100, "offset": offset, "sortBy": {"column": "name", "order": "asc"}})
        page = json.loads(call("POST", f"object/list/{BUCKET}", body.encode(), {"content-type": "application/json"}))
        for item in page:
            path = f"{prefix}/{item['name']}" if prefix else item["name"]
            if item.get("id") is None:           # a folder
                yield from list_objects(call, path)
            else:
                yield path
        if len(page) < 100:
            return
        offset += 100


def safe(base, path):
    target = (base / path).resolve()
    if base.resolve() not in target.parents:
        stop("unsafe object path in the backup")
    return target


def upload(call, path, data):
    call("POST", f"object/{BUCKET}/{urllib.parse.quote(path)}", data, {"content-type": "image/webp", "x-upsert": "true"})


def rows_per_table(sql_text):
    counts, table = {}, None
    for line in sql_text.split("\n"):
        if table is None:
            m = re.match(r'COPY ((?:"?\w+"?)\.(?:"?\w+"?)) .*FROM stdin;$', line)
            if m:
                table = m.group(1)
                counts[table] = 0
        elif line == "\\.":
            table = None
        else:
            counts[table] += 1
    return counts


def psql(env, script):
    p = subprocess.run([tool("psql"), "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"], input=script, env=env,
                       capture_output=True, text=True, timeout=600)
    if p.returncode:
        errors = [x for x in p.stderr.splitlines() if "ERROR:" in x]   # CONTEXT and DETAIL lines can quote rows
        stop("database error: " + (errors[0][:300] if errors else "connection failed"))
    return p.stdout


def load(env, folder, commit):
    text = (folder / "data.sql").read_text()
    expected = rows_per_table(text)
    if not commit:                               # setval is not undone by a rollback
        text = "\n".join(x for x in text.split("\n") if not x.startswith("SELECT pg_catalog.setval("))
    with tempfile.NamedTemporaryFile("w", suffix=".sql", dir=folder) as f:
        f.write(text)
        f.flush()
        script = ["begin;", "set local session_replication_role = replica;"]
        script += [f"delete from {t};" for t in expected]
        script += [f"\\i '{f.name}'"]
        script += [f"select '{t}|' || count(*) from {t};" for t in expected]
        script += ["commit;" if commit else "rollback;"]
        out = psql(env, "\n".join(script) + "\n")
    got = dict((a, int(b)) for a, b in (x.split("|") for x in out.split("\n") if x.count("|") == 1 and x.split("|")[1].isdigit()))
    # the scheduler may add heartbeat rows while this runs
    wrong = [t for t, n in expected.items() if got.get(t) != n and not (t.endswith("job_runs") and got.get(t, 0) >= n)]
    if wrong:
        stop("row counts differ after loading: " + ", ".join(wrong))
    return expected


def save(ref):
    env, call = connection(ref), storage(ref)
    os.umask(0o077)
    folder = HOME / f"{datetime.datetime.now():%Y-%m-%d-%H%M}-{ref}"
    (folder / "photos").mkdir(parents=True)
    cmd = [tool("pg_dump"), "--data-only", "--no-owner", "--no-privileges", "-f", str(folder / "data.sql")]
    for t in TABLES:
        cmd += ["-t", t]
    p = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=900)
    if p.returncode:
        stop("pg_dump failed: " + p.stderr.strip()[-500:])
    photos = {}
    for path in list_objects(call):
        data = call("GET", f"object/{BUCKET}/{urllib.parse.quote(path)}")
        target = safe(folder / "photos", path)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        photos[path] = hashlib.sha256(data).hexdigest()
    counts = rows_per_table((folder / "data.sql").read_text())
    (folder / "manifest.json").write_text(json.dumps({"ref": ref, "photos": photos, "rows": counts}, indent=1))
    print(f"SAVED {folder}\n  accounts: {counts.get('auth.users', 0)}  tables: {len(counts)}  photos: {len(photos)}")
    old = [d for d in HOME.iterdir() if d.is_dir() and re.match(r"\d{4}-\d{2}-\d{2}-", d.name)
           and (datetime.date.today() - datetime.date.fromisoformat(d.name[:10])).days > KEEP_DAYS]
    if old and input(f"Delete {len(old)} backup(s) older than {KEEP_DAYS} days ({', '.join(d.name[:10] for d in old)})? Type yes: ") == "yes":
        for d in old:
            shutil.rmtree(d)


def read_manifest(folder):
    manifest = json.loads((folder / "manifest.json").read_text())
    for path, digest in manifest["photos"].items():
        if hashlib.sha256(safe(folder / "photos", path).read_bytes()).hexdigest() != digest:
            stop("a photo in the backup is damaged")
    return manifest


def rehearse(folder):
    manifest = read_manifest(folder)
    if manifest["ref"] != dev_ref():
        stop("rehearsals use a DEVELOPMENT backup only, so that production data never reaches development")
    env, call = connection(manifest["ref"]), storage(manifest["ref"])
    expected = load(env, folder, commit=False)
    print(f"DATABASE OK: {sum(expected.values())} rows in {len(expected)} tables loaded, then rolled back")
    if not manifest["photos"]:
        print("PHOTOS NOT REHEARSED: the backup has no photos")
        return
    path, digest = next(iter(manifest["photos"].items()))
    copy = f"rehearsal/{uuid.uuid4()}.webp"
    upload(call, copy, safe(folder / "photos", path).read_bytes())
    try:
        same = hashlib.sha256(call("GET", f"object/{BUCKET}/{copy}")).hexdigest() == digest
    finally:
        call("DELETE", f"object/{BUCKET}/{copy}")
    if not same:
        stop("the re-uploaded photo differs from the backup")
    print("PHOTOS OK: one photo re-uploaded, compared and removed")


def restore(folder, ref):
    manifest = read_manifest(folder)
    if (ref == dev_ref()) != (manifest["ref"] == dev_ref()):
        stop("development and production data must never cross")
    print("WARNING: accounts and photos deleted after this backup will come back. You must delete them again before anyone signs in.")
    env = connection(ref)
    if psql(env, "select count(*) from auth.users;\n").strip() != "0":
        stop("the target already has accounts; restore only into a new, empty project")
    if input(f"Restore {len(manifest['photos'])} photos and all data into {ref}? Type the project ref: ").strip() != ref:
        stop("not confirmed")
    call = storage(ref)
    expected = load(env, folder, commit=True)
    for path in manifest["photos"]:
        upload(call, path, safe(folder / "photos", path).read_bytes())
    print(f"RESTORED: {sum(expected.values())} rows, {len(manifest['photos'])} photos")


if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) == 2 and a[0] == "save" and re.fullmatch(r"[a-z]{20}", a[1]):
        save(a[1])
    elif len(a) == 2 and a[0] == "rehearse":
        rehearse(pathlib.Path(a[1]).expanduser())
    elif len(a) == 3 and a[0] == "restore" and re.fullmatch(r"[a-z]{20}", a[2]):
        restore(pathlib.Path(a[1]).expanduser(), a[2])
    else:
        sys.exit(__doc__)
