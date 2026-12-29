#!/usr/bin/env python3
"""Back up and restore accounts, app data and photos. OWNER-RUN, in your own terminal.

  python3 -I scripts/ops/backup.py save <project-ref>              write ~/OurviyoBackups/<date>-<ref>/
  python3 -I scripts/ops/backup.py save <project-ref> --resume <folder>
                                                                   finish an interrupted save in that folder
  python3 -I scripts/ops/backup.py rehearse <backup-dir>           development backups only: load it inside a
                                                                   transaction that is ROLLED BACK, then check counts
  python3 -I scripts/ops/backup.py restore <backup-dir> <ref>      into a project with NO accounts yet

The database password and the secret key are typed at hidden prompts; they are never stored, printed or passed as
command arguments. A production backup holds email addresses and photos: keep it on an encrypted disk, never in Git.
A save prints its progress as it goes, gives every network call a time limit, retries a failed download a few times, and
writes manifest.json (the only thing that makes a folder a backup) ONLY after every file was checked. A folder that holds the
file INCOMPLETE, or has no manifest.json, is never a backup: rehearse and restore refuse it.
Sessions are not backed up (people sign in again). Project settings, functions and secrets are rebuilt from the
repository and docs/LAUNCH_CHECKLIST.md."""
import datetime, getpass, hashlib, http.client, json, os, pathlib, re, shutil, subprocess, sys, tempfile, threading, time, urllib.error, urllib.parse, urllib.request, uuid

ROOT = pathlib.Path(__file__).resolve().parents[2]
HOME = pathlib.Path.home() / "OurviyoBackups"
KEEP_DAYS = 35                                   # promised in the privacy policy
READ_TIMEOUT = 30                                # seconds without a byte from the network before a call gives up
FILE_DEADLINE = 120                              # seconds for one whole download, even if bytes keep trickling in
RETRIES = 4                                      # attempts per download; waits 2, 4, 8 seconds between them
DUMP_IDLE_LIMIT = 240                            # seconds of silence from pg_dump (no table, no growth) before it is stopped
MARK = "PostgreSQL database dump complete"       # pg_dump writes this as the last line of a finished dump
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


def say(message):
    print(message, flush=True)


def storage(ref):
    key = getpass.getpass("Secret key, sb_secret_... (hidden): ").strip()
    if not key.startswith("sb_secret_"):
        stop("that is not a secret key")

    def call(method, path, body=None, headers=None):
        req = urllib.request.Request(f"https://{ref}.supabase.co/storage/v1/{path}", data=body, method=method,
                                     headers={"apikey": key, "Authorization": f"Bearer {key}", **(headers or {})})
        end = time.monotonic() + FILE_DEADLINE
        with urllib.request.urlopen(req, timeout=READ_TIMEOUT) as r:       # the timeout covers the connection and every read
            chunks = []
            while True:
                chunk = r.read(65536)
                if not chunk:
                    return b"".join(chunks)
                chunks.append(chunk)
                if time.monotonic() > end:                                    # a connection that only trickles is stopped too
                    raise TimeoutError("download took longer than the limit")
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


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def dump_is_complete(path):
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            f.seek(max(0, f.tell() - 4096))
            return MARK.encode() in f.read()
    except OSError:
        return False


def export_database(env, folder):
    target = folder / "data.sql"
    cmd = [tool("pg_dump"), "-v", "--data-only", "--no-owner", "--no-privileges", "-f", str(target)]
    for t in TABLES:
        cmd += ["-t", t]
    say("DATABASE: exporting (pg_dump)")
    proc = subprocess.Popen(cmd, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
    state = {"last": time.monotonic(), "size": 0, "tables": 0, "stalled": False}

    def watchdog():
        while proc.poll() is None:
            time.sleep(5)
            size = target.stat().st_size if target.exists() else 0
            if size != state["size"]:
                state["size"], state["last"] = size, time.monotonic()
            if time.monotonic() - state["last"] > DUMP_IDLE_LIMIT:
                state["stalled"] = True
                proc.kill()
                return
    threading.Thread(target=watchdog, daemon=True).start()
    errors = []
    for line in proc.stderr:                                                   # only table names and errors; no row data
        state["last"] = time.monotonic()
        if "dumping contents of table" in line:
            state["tables"] += 1
            say(f"  table {state['tables']}: {line.split('table', 1)[1].strip().strip(chr(34))}")
        elif "error" in line.lower():
            errors.append(line.strip()[:300])
    code = proc.wait()
    if state["stalled"]:
        stop(f"pg_dump made no progress for {DUMP_IDLE_LIMIT} seconds and was stopped. Run the same command again with --resume.")
    if code or not dump_is_complete(target):
        stop("pg_dump failed: " + ("; ".join(errors[-2:]) or f"exit code {code}"))
    counts = rows_per_table(target.read_text())
    say(f"DATABASE: done, {sum(counts.values())} rows in {len(counts)} tables, {target.stat().st_size // 1024} KB")
    return counts


def download(call, path, expected, destination):
    """One object into `destination`, through a temporary name, with bounded retries. Returns the sha256."""
    last = "unknown error"
    for attempt in range(1, RETRIES + 1):
        try:
            data = call("GET", f"object/{BUCKET}/{urllib.parse.quote(path)}")
            if expected is not None and len(data) != expected:
                raise ValueError(f"size {len(data)} instead of {expected}")
            part = destination.with_name(destination.name + ".part")
            part.write_bytes(data)
            os.replace(part, destination)
            return hashlib.sha256(data).hexdigest()
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                stop("the secret key was refused by storage (check it is the project's secret key)")
            if e.code == 404:
                raise FileNotFoundError(path)
            last = f"HTTP {e.code}"
        except (urllib.error.URLError, TimeoutError, ConnectionError, http.client.HTTPException, OSError, ValueError) as e:
            last = type(e).__name__ + (": " + str(e)[:80] if isinstance(e, ValueError) else "")
        if attempt < RETRIES:
            wait = 2 ** attempt
            say(f"  retry {attempt}/{RETRIES - 1} in {wait}s ({last})")
            time.sleep(wait)
    raise RuntimeError(last)


def list_stored(env):
    out = psql(env, f"select name || '|' || coalesce(metadata->>'size', '') from storage.objects where bucket_id = '{BUCKET}' order by name;\n")
    objects = {}
    for line in out.splitlines():
        name, _, size = line.rpartition("|")
        if name:
            objects[name] = int(size) if size.isdigit() else None
    return objects


def save(ref, resume=None):
    env, call = connection(ref), storage(ref)
    os.umask(0o077)
    if resume:
        folder = pathlib.Path(resume).expanduser().resolve()
        if folder.parent != HOME.resolve() or not folder.name.endswith(f"-{ref}") or not folder.is_dir():
            stop("--resume needs a folder inside ~/OurviyoBackups that belongs to this project")
        if (folder / "manifest.json").exists():
            stop("that backup is already complete; nothing to resume")
        say("RESUMING an interrupted backup; files already downloaded are kept and checked")
    else:
        folder = HOME / f"{datetime.datetime.now():%Y-%m-%d-%H%M}-{ref}"
        folder.mkdir(parents=True)
    (folder / "photos").mkdir(exist_ok=True)
    (folder / "INCOMPLETE").write_text("This folder is an unfinished backup. It is not a backup until manifest.json exists.\n")
    started = time.monotonic()

    if resume and dump_is_complete(folder / "data.sql"):
        counts = rows_per_table((folder / "data.sql").read_text())
        say(f"DATABASE: already exported ({sum(counts.values())} rows in {len(counts)} tables), kept")
    else:
        counts = export_database(env, folder)

    photos = {}
    for sweep in range(1, 4):                                                  # a second look catches photos added or removed meanwhile
        stored = list_stored(env)
        total = sum(v or 0 for v in stored.values())
        say(f"PHOTOS: {len(stored)} stored objects, {total / 1048576:.1f} MB" + ("" if sweep == 1 else f" (sweep {sweep})"))
        failed, done_bytes, retried_at = [], 0, time.monotonic()
        for i, (path, size) in enumerate(stored.items(), 1):
            target = safe(folder / "photos", path)
            target.parent.mkdir(parents=True, exist_ok=True)
            if path in photos and target.exists():
                done_bytes += size or 0
            else:
                try:
                    if target.exists() and size is not None and target.stat().st_size == size:
                        photos[path] = sha256_file(target)                      # kept from the interrupted run
                    else:
                        photos[path] = download(call, path, size, target)
                except FileNotFoundError:
                    stored_now = list_stored(env)
                    if path in stored_now:
                        failed.append((path, "storage says it exists but would not serve it"))
                    else:
                        say("  one photo was deleted while the backup ran; it is not part of this backup")
                    continue
                except RuntimeError as e:
                    failed.append((path, str(e)))
                    say(f"  FAILED after {RETRIES} attempts: {str(e)[:60]} (object {i} of {len(stored)})")
                    continue
                done_bytes += size or 0
            if i == len(stored) or time.monotonic() - retried_at >= 5:
                retried_at = time.monotonic()
                say(f"  photos {i}/{len(stored)} ({100 * i // max(len(stored), 1)}%), {done_bytes / 1048576:.1f} of {total / 1048576:.1f} MB, {int(time.monotonic() - started)}s elapsed")
        if failed:
            say(f"INCOMPLETE: {len(failed)} photo(s) could not be downloaded. Nothing was marked as a backup.")
            say(f"Run the same command again with:  --resume {folder}")
            sys.exit(1)
        if set(list_stored(env)) == set(stored):
            break
    else:
        stop("photos keep changing; run the backup again in a quieter moment")
    photos = {p: h for p, h in photos.items() if p in stored}

    say("VERIFYING: every photo is read back and compared with what storage reported")
    on_disk = {str(x.relative_to(folder / "photos")) for x in (folder / "photos").rglob("*") if x.is_file()}
    if on_disk != set(photos):
        stop("the photos folder does not match the list of stored objects (stray or missing files)")
    for path, digest in photos.items():
        if sha256_file(safe(folder / "photos", path)) != digest or (stored[path] is not None and safe(folder / "photos", path).stat().st_size != stored[path]):
            stop(f"verification failed for a photo; nothing was marked as a backup. Run again with --resume {folder}")
    if rows_per_table((folder / "data.sql").read_text()) != counts or not dump_is_complete(folder / "data.sql"):
        stop("verification failed for the database export")
    (folder / "manifest.json").write_text(json.dumps({"ref": ref, "photos": photos, "rows": counts, "complete": True,
                                                       "created": f"{datetime.datetime.now():%Y-%m-%d %H:%M}"}, indent=1))
    read_manifest(folder)                                                      # re-reads and re-hashes everything once more
    (folder / "INCOMPLETE").unlink()
    say(f"SAVED {folder}\n  accounts: {counts.get('auth.users', 0)}  tables: {len(counts)}  photos: {len(photos)}  took {int(time.monotonic() - started)}s")
    old = [d for d in HOME.iterdir() if d.is_dir() and re.match(r"\d{4}-\d{2}-\d{2}-", d.name)
           and (datetime.date.today() - datetime.date.fromisoformat(d.name[:10])).days > KEEP_DAYS]
    if old and input(f"Delete {len(old)} backup(s) older than {KEEP_DAYS} days ({', '.join(d.name[:10] for d in old)})? Type yes: ") == "yes":
        for d in old:
            shutil.rmtree(d)


def read_manifest(folder):
    if (folder / "INCOMPLETE").exists() or not (folder / "manifest.json").exists():
        stop("that folder is an unfinished backup; resume it with: save <ref> --resume <folder>")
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
    elif len(a) == 4 and a[0] == "save" and re.fullmatch(r"[a-z]{20}", a[1]) and a[2] == "--resume":
        save(a[1], a[3])
    elif len(a) == 2 and a[0] == "rehearse":
        rehearse(pathlib.Path(a[1]).expanduser())
    elif len(a) == 3 and a[0] == "restore" and re.fullmatch(r"[a-z]{20}", a[2]):
        restore(pathlib.Path(a[1]).expanduser(), a[2])
    else:
        sys.exit(__doc__)
