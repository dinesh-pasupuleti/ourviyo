#!/usr/bin/env python3
"""Wrap pgTAP test files (optionally preceded by migrations) into ONE rollback-only SQL request.

  python3 -I scripts/pgtap-wrap.py [--migration FILE ...] test.sql [test2.sql ...]  > wrapped.sql
  supabase db query --remote=<ref> --agent no --output-format json --yes -f wrapped.sql 2>&1 | python3 -I scripts/pgtap-result.py

Why: `supabase test db --remote` needs Docker. A multi-statement `supabase db query -f` request runs in ONE session
and ONE transaction (verified 2026-12-01), so the wrapper opens a transaction, applies the migrations (rehearsal),
runs the test bodies with a single combined plan, and ends with a DO block that always raises an exception carrying
a compact TAP counter report (pgTAP keeps only plan/curr_test/failed counters, so
run files separately to localize a failure). The exception aborts the transaction, so nothing persists. The test files are not modified.
Files that create objects in `public`/`private` and are audited by the standing guard tests (020, 030) must not be
combined with those guards in one request: run them in their own request.
"""
import argparse, re, sys

REPORT = r"""
do $rep$
declare planned text; ran text; failed text;
begin
  select value::text into planned from __tcache__ where label = 'plan';
  select value::text into ran from __tcache__ where label = 'curr_test';
  select value::text into failed from __tcache__ where label = 'failed';
  raise exception 'TAP planned=% ran=% failed=%', planned, coalesce(ran, '0'), coalesce(failed, '0');
end
$rep$;
"""

REPORT_TRACE = REPORT.replace(
    "raise exception 'TAP planned=% ran=% failed=%', planned, coalesce(ran, '0'), coalesce(failed, '0');",
    "raise exception 'TAP planned=% ran=% failed=% :: %', planned, coalesce(ran, '0'), coalesce(failed, '0'),"
    " left((select coalesce(string_agg(r, ' | ' order by n), 'none') from zz_trace where r like 'not ok%'), 1000);")

ap = argparse.ArgumentParser()
ap.add_argument("--migration", action="append", default=[], help="migration file applied first (rehearsal)")
ap.add_argument("--trace", action="store_true",
                help="record every assertion's TAP line and report the failing ones (statement-per-assertion files)")
ap.add_argument("tests", nargs="+")
a = ap.parse_args()

out = ["begin;"]
for m in a.migration:
    out.append(f"-- ===== migration {m}\n" + open(m, encoding="utf-8").read())

plan_total, bodies = 0, []
for t in a.tests:
    s = open(t, encoding="utf-8").read()
    m = re.search(r"^select plan\((\d+)\);[ \t]*$", s, re.M)
    if not m:
        sys.exit(f"{t}: no 'select plan(n);' line")
    plan_total += int(m.group(1))
    s = s.replace(m.group(0), "")
    for pat in (r"^begin;[ \t]*$", r"^rollback;[ \t]*$", r"^select \* from finish\(\);[ \t]*$",
                r"^create extension if not exists pgtap with schema extensions;[ \t]*$",
                r"^set local search_path = extensions, public, pg_catalog;[ \t]*$"):
        s = re.sub(pat, "", s, flags=re.M)
    if a.trace:
        s = re.sub(r"^(select (?:is|isnt|matches|alike|throws_ok|lives_ok|is_empty|ok|has_table|cmp_ok|bag_eq|set_eq)\(.*?\);)[ \t]*$",
                   lambda m: "insert into zz_trace(r) " + m.group(1), s, flags=re.M | re.S)
    bodies.append(f"-- ===== test {t}\n" + s)

out.append("set local role postgres;\ncreate extension if not exists pgtap with schema extensions;\n"
           "set local search_path = extensions, public, pg_catalog;")
if a.trace:
    out.append("create temp table zz_trace (n serial, r text);")
out.append(f"select plan({plan_total});")
out.extend(bodies)
out.append(REPORT_TRACE if a.trace else REPORT)
sys.stdout.write("\n".join(out))
