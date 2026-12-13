#!/usr/bin/env python3
"""Show, or with --push apply, the PRODUCTION Auth and API configuration.

  python3 -I scripts/setup/prod-config.py <production-project-ref>          # diff only
  python3 -I scripts/setup/prod-config.py <production-project-ref> --push   # apply, after reading the diff

It derives the production settings from supabase/config.jsonc in a temporary directory, so the development settings are
never pushed to production by accident. Set up the custom email sender (SMTP) in the dashboard FIRST. The project
reference is passed on the command line and written nowhere."""
import pathlib, re, shutil, subprocess, sys, tempfile

root = pathlib.Path(__file__).resolve().parents[2]
args = [a for a in sys.argv[1:] if a != "--push"]
if len(args) != 1 or not re.fullmatch(r"[a-z]{20}", args[0]):
    sys.exit(__doc__)
ref = args[0]
dev = root / "supabase/.temp/project-ref"
if not dev.exists():
    sys.exit("refusing: supabase/.temp/project-ref is missing, so the development project cannot be ruled out")
if dev.read_text().strip() == ref:
    sys.exit("refusing: that is the linked development project")

text = (root / "supabase/config.jsonc").read_text()


def change(old, new):
    global text
    if text.count(old) != 1:
        sys.exit(f"config.jsonc changed; expected exactly one {old!r}")
    text = text.replace(old, new)


change('"site_url": "http://localhost:3000"', '"site_url": "ourviyo://"')
change('"email_sent": 2,', '"email_sent": 30,')                                  # the custom sender's allowance for 12 testers
change('"totp": {\n        "enroll_enabled": true,\n        "verify_enabled": true',
       '"totp": {\n        "enroll_enabled": false,\n        "verify_enabled": false')   # the app has no MFA screen
change('"hook": {\n      "custom_access_token": {',
       '"hook": {\n      "before_user_created": {\n        "enabled": true,\n        "uri": "pg-functions://postgres/private/before_user_created_hook"\n      },\n      "custom_access_token": {')

with tempfile.TemporaryDirectory() as tmp:
    work = pathlib.Path(tmp) / "supabase"
    work.mkdir()
    (work / "config.jsonc").write_text(text)
    for name in ("templates", "functions"):
        shutil.copytree(root / "supabase" / name, work / name)
    action = ["push", "--yes"] if "--push" in sys.argv else ["diff"]
    sys.exit(subprocess.run(["supabase", "config", *action, f"--remote={ref}", "--workdir", tmp]).returncode)
