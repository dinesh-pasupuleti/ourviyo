#!/usr/bin/env python3
"""Real Auth requests against ourviyo-dev for open registration, CAPTCHA and the full/paused answers. Sends NO email and creates NO
account (every request below is refused before a message could be sent). Needs the development project to use Cloudflare's
published test secret for Turnstile (docs/CAPTCHA_SETUP.md), whose dummy token always passes.

  set -a; source .env.local; set +a; python3 -I scripts/integration/registration-e2e.py      (OWNER-RUN)

The publishable key (public) comes from the environment: the owner loads .env.local into their own shell. The project
reference is read from supabase/.temp/project-ref. max_accounts and registration_mode are restored in `finally`."""
import importlib.util, json, os, sys, urllib.error, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
spec = importlib.util.spec_from_file_location("ourviyo_conc", os.path.join(ROOT, "scripts", "concurrency", "run.py"))
run = importlib.util.module_from_spec(spec)
spec.loader.exec_module(run)

ref = run.REF
KEY = os.environ.get("EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "")
if not KEY.startswith("sb_publishable_"):
    sys.exit("export EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY first (set -a; source .env.local; set +a)")
TOKEN = "XXXX.DUMMY.TOKEN.XXXX"           # Cloudflare's documented test token (accepted by its test secret only)
failed = False


def call(method, path, body=None):
    req = urllib.request.Request(f"https://{ref}.supabase.co/{path}", method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={"apikey": KEY, "content-type": "application/json", "Authorization": f"Bearer {KEY}"})
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw or b"{}")
        except ValueError:
            return e.code, {"message": raw[:100].decode("utf-8", "replace")}


def words(body):
    return " ".join(str(body.get(k)) for k in ("error_code", "code", "msg", "message") if isinstance(body, dict) and body.get(k))


def check(name, ok, detail=""):
    global failed
    failed |= not ok
    print(("PASS  " if ok else "FAIL  ") + name + ("" if ok else f"  [{detail}]"))


def otp(email, create, token=TOKEN):
    body = {"email": email, "create_user": create}
    if token:
        body["gotrue_meta_security"] = {"captcha_token": token}
    return call("POST", "auth/v1/otp", body)


def users():
    return run.must("select count(*) as n from auth.users")[0]["n"]


stranger = "zz-reg-e2e-stranger@example.invalid"
saved = run.must("select registration_mode as m, max_accounts as a from public.app_config", readonly=True)[0]
try:
    before = users()
    st, body = call("POST", "rest/v1/rpc/registration_status", {})
    check("signed out, the status is readable and open", st == 200 and body == "open", f"{st} {body}")

    st, b_new = otp(stranger, True, token=None)
    st2, b_old = otp("review@demo.example.invalid", True, token=None)
    check("no CAPTCHA token: refused for a new address", st >= 400 and "captcha" in words(b_new).lower(), f"{st} {words(b_new)}")
    check("no CAPTCHA token: the same refusal for any other address", st2 == st and words(b_old) == words(b_new), f"{st2} {words(b_old)}")
    st, body = call("POST", "auth/v1/token?grant_type=password", {"email": "review@demo.example.invalid", "password": "x" * 24})
    check("password sign-in without a token is refused by CAPTCHA first", st >= 400 and "captcha" in words(body).lower(), f"{st} {words(body)}")

    st, body = otp(stranger, False)
    check("open, existing-only request for an unknown address: token accepted, no account made", st == 422 and "otp_disabled" in words(body), f"{st} {words(body)}")

    run.must("update public.app_config set max_accounts = (select count(*) from auth.users u where not private.is_demo_account(u.id))")
    st, body = call("POST", "rest/v1/rpc/registration_status", {})
    check("full: the status says so", body == "full", f"{body}")
    st, body = otp(stranger, True)
    check("full: sign-up is refused by the hook", st == 403 and "signup_full" in words(body), f"{st} {words(body)}")
    st, body = otp(stranger, False)
    check("full: an existing-only request creates nothing", st == 422 and "otp_disabled" in words(body), f"{st} {words(body)}")

    run.must("update public.app_config set registration_mode = 'closed'")
    st, body = call("POST", "rest/v1/rpc/registration_status", {})
    check("paused: the status says so", body == "paused", f"{body}")
    st, body = otp(stranger, True)
    check("paused: sign-up is refused by the hook", st == 403 and "signup_closed" in words(body), f"{st} {words(body)}")
    check("no account was created by any request", users() == before, f"{before} -> {users()}")
finally:
    run.must(f"update public.app_config set registration_mode = '{saved['m']}', max_accounts = {saved['a']}")
print("FAILED" if failed else "ALL PASSED")
sys.exit(1 if failed else 0)
