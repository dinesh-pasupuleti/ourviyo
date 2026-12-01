#!/usr/bin/env python3
"""Read the output of `supabase db query` for a wrapped pgTAP request and report PASS/FAIL (exit 0 / 1)."""
import json, re, sys

raw = sys.stdin.read()
first = raw.splitlines()[0] if raw else ""
print(first)
i = raw.find("\n{")
msg = ""
try:
    d = json.loads(raw[i + 1:]) if i >= 0 else {}
    msg = (d.get("error") or {}).get("message", "") or json.dumps(d)[:400]
except Exception:
    msg = raw[:900]
msg = msg.replace("\\n", " ")
m = re.search(r"TAP planned=(\S+) ran=(\S+) failed=(.*?)(?: CONTEXT:|\"\}|$)", msg)
if m:
    planned, ran, failed = m.group(1), m.group(2), m.group(3).strip()
    ok = planned == ran and failed.split()[0] == "0"
    print(f"{'PASS' if ok else 'FAIL'}: planned={planned} ran={ran} failed={failed}")
    sys.exit(0 if ok else 1)
print("ERROR (no TAP report; a SQL error stopped the request):")
print(msg[:1200])
sys.exit(2)
