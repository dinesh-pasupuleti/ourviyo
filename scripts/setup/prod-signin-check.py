#!/usr/bin/env python3
"""Check sign-in on a hosted project using only its PUBLIC key.

  python3 -I scripts/setup/prod-signin-check.py <ref> <sb_publishable_...>               public sign-in settings (sends no email, creates no account)
  python3 -I scripts/setup/prod-signin-check.py <ref> <sb_publishable_...> --my-email    OWNER-RUN: code delivery, six digits,
                                                                                         and password sign-in refused

Registration is open, so there is no safe way to test a refusal: the first form only reads the public Auth settings. The second sends one code to the address you type. It leaves a random, unknown password on that account
(it cannot be removed with the public key); clear auth.users.encrypted_password by SQL afterwards."""
import json, re, secrets, sys, urllib.error, urllib.request

args = [a for a in sys.argv[1:] if a != "--my-email"]
if len(args) != 2 or not re.fullmatch(r"[a-z]{20}", args[0]) or not args[1].startswith("sb_publishable_"):
    sys.exit(__doc__)
ref, key = args


def call(method, path, body=None, token=None):
    headers = {"apikey": key, "content-type": "application/json", "Authorization": f"Bearer {token or key}"}
    req = urllib.request.Request(f"https://{ref}.supabase.co/auth/v1/{path}", method=method, headers=headers,
                                 data=None if body is None else json.dumps(body).encode())
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def why(body):                                   # error fields only; never a token
    return " ".join(str(body.get(k)) for k in ("error_code", "code", "msg", "message", "error_description") if body.get(k))[:200]


failed = False


def check(name, ok, detail=""):
    global failed
    failed |= not ok
    print(("PASS  " if ok else "FAIL  ") + name + (f"  [{detail}]" if detail and not ok else ""))


if "--my-email" not in sys.argv:
    status, body = call("GET", "settings")
    check("the public Auth settings can be read", status == 200, str(status))
    external = body.get("external") or {}
    check("email sign-in is on", external.get("email") is True)
    check("phone and social sign-in are off", external.get("phone") is not True and not any(v is True for k, v in external.items() if k not in ("email", "phone")),
          ", ".join(k for k, v in external.items() if v is True))
else:
    email = input("Your email address (it creates an account if it has none): ").strip()
    status, body = call("POST", "otp", {"email": email, "create_user": True})
    check("a sign-in code was sent", status == 200, f"{status} {why(body)}")
    if failed:
        sys.exit(1)
    code = input("Code from the email (check spam): ").strip()
    check("the code has six digits", bool(re.fullmatch(r"\d{6}", code)))
    status, body = call("POST", "verify", {"type": "email", "email": email, "token": code})
    token = body.get("access_token")
    check("the code signs you in", bool(token), f"{status} {why(body)}")
    if not token:
        sys.exit(1)
    password = secrets.token_urlsafe(24)         # random, never shown: unusable afterwards
    status, body = call("PUT", "user", {"password": password}, token)
    check("a password could be set for the test", status == 200, f"{status} {why(body)}")
    if status == 200:
        status, body = call("POST", "token?grant_type=password", {"email": email, "password": password})
        check("password sign-in is refused", status >= 400 and "access_token" not in body, f"{status} {why(body)}")
    call("POST", "logout?scope=local", None, token)
sys.exit(1 if failed else 0)
