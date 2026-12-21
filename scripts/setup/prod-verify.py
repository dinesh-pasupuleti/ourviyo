#!/usr/bin/env python3
"""Read-only comparison of the security surface of two projects (development and production).

  python3 -I scripts/setup/prod-verify.py <production-project-ref>

Every statement is a single SELECT. Nothing is changed and no user data is read (only counts). The development reference is
taken from supabase/.temp/project-ref; the production reference is an argument and is written nowhere."""
import json, pathlib, re, subprocess, sys, tempfile

root = pathlib.Path(__file__).resolve().parents[2]
if len(sys.argv) != 2 or not re.fullmatch(r"[a-z]{20}", sys.argv[1]):
    sys.exit(__doc__)
prod = sys.argv[1]
dev = (root / "supabase/.temp/project-ref").read_text().strip()
if prod == dev:
    sys.exit("refusing: that is the linked development project")

SQL = r"""
with ns as (select oid, nspname from pg_namespace where nspname in ('public','private'))
select jsonb_build_object(
 'tables_rls', (select jsonb_agg(n.nspname||'.'||c.relname||' rls='||c.relrowsecurity order by 1) from pg_class c join ns n on n.oid=c.relnamespace where c.relkind in ('r','p','v','m')),
 'policies', (select jsonb_agg(schemaname||'.'||tablename||' '||policyname||' '||cmd||' '||array_to_string(roles,',')||' using='||coalesce(qual,'-')||' check='||coalesce(with_check,'-') order by schemaname,tablename,policyname) from pg_policies where schemaname in ('public','private','storage')),
 'function_grants', (select jsonb_agg(p.oid::regprocedure::text||' '||r.rolname order by 1) from pg_proc p join ns n on n.oid=p.pronamespace cross join (select rolname from pg_roles where rolname in ('anon','authenticated','service_role','supabase_auth_admin')) r where has_function_privilege(r.rolname,p.oid,'execute')),
 'functions', (select jsonb_agg(p.oid::regprocedure::text||' definer='||p.prosecdef||' cfg='||coalesce(array_to_string(p.proconfig,';'),'-')||' src='||md5(p.prosrc) order by 1) from pg_proc p join ns n on n.oid=p.pronamespace),
 'table_grants', (select jsonb_agg(table_schema||'.'||table_name||' '||grantee||' '||privilege_type order by 1) from information_schema.role_table_grants where table_schema in ('public','private') and grantee in ('anon','authenticated','service_role','PUBLIC')),
 'column_grants', (select jsonb_agg(table_schema||'.'||table_name||'.'||column_name||' '||grantee||' '||privilege_type order by 1) from information_schema.column_privileges where table_schema='public' and grantee in ('anon','authenticated','service_role','PUBLIC')),
 'buckets', (select jsonb_agg(id||' public='||public||' limit='||coalesce(file_size_limit,0)||' types='||coalesce(array_to_string(allowed_mime_types,','),'-') order by id) from storage.buckets),
 'cron_jobs', (select jsonb_agg(jobname||' '||schedule||' '||command||' active='||active order by jobname) from cron.job),
 'vault_names', (select jsonb_agg(name order by name) from vault.secrets),
 'extensions', (select jsonb_agg(extname order by extname) from pg_extension),
 'event_triggers', (select jsonb_agg(evtname||' '||evtenabled::text order by evtname) from pg_event_trigger),
 'triggers', (select jsonb_agg(c.relnamespace::regnamespace::text||'.'||c.relname||' '||t.tgname order by 1) from pg_trigger t join pg_class c on c.oid=t.tgrelid where not t.tgisinternal and c.relnamespace::regnamespace::text in ('public','private','auth','storage')),
 'config', (select to_jsonb(a) from public.app_config a)
) as surface,
 jsonb_build_object('users', (select count(*) from auth.users), 'failed_ticks', (select count(*) from public.job_runs where not ok),
   'ticks', (select count(*) from public.job_runs where job='tick'), 'last_note', (select note from public.job_runs order by id desc limit 1),
   'blank_vault', (select count(*) from vault.decrypted_secrets where coalesce(decrypted_secret,'') !~ '^https://')) as health
"""


def run(ref):
    with tempfile.NamedTemporaryFile("w", suffix=".sql") as f:
        f.write(SQL)
        f.flush()
        p = subprocess.run(["supabase", "db", "query", f"--remote={ref}", "--agent", "no", "--output-format", "json", "--yes", "-f", f.name],
                           capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=180)
    if p.returncode:
        sys.exit("query failed: " + p.stderr.strip()[-600:])
    out = p.stdout[p.stdout.index("["):]
    return json.loads(out)[0]


d, p = run(dev), run(prod)
for doc in (d, p):                       # list order from the server is not significant
    doc["surface"] = {k: sorted(v) if isinstance(v, list) else v for k, v in doc["surface"].items()}
bad = 0
for key in d["surface"]:
    a, b = d["surface"][key], p["surface"][key]
    if a == b:
        print(f"SAME   {key} ({len(a) if isinstance(a, (list, dict)) else 0})")
        continue
    bad += 1
    print(f"DIFFER {key}")
    if isinstance(a, dict):
        print("   ", {k: (a.get(k), (b or {}).get(k)) for k in set(a) | set(b or {}) if a.get(k) != (b or {}).get(k)}, "(development, production)")
    else:
        for x in sorted(set(a or []) - set(b or []))[:8]:
            print("    only development:", x[:200])
        for x in sorted(set(b or []) - set(a or []))[:8]:
            print("    only production: ", x[:200])

checks = {
    "every application table has RLS": all(t.endswith("rls=true") for t in p["surface"]["tables_rls"]),
    # exactly: PostgREST's pre-request gate, which does nothing for anon (migration 33), and the signed-out app's question
    # "can a new account be made now", which says nothing about any address (migration 34)
    "only the request gate and registration status are open to anon": sorted(g for g in p["surface"]["function_grants"] if g.endswith(" anon")) == sorted(["api_gate() anon", "private.api_registration_status() anon", "registration_status() anon"]) and not any(" anon " in g for g in p["surface"]["table_grants"] or []),
    "photo bucket is private": all("public=false" in b for b in p["surface"]["buckets"]),
    "no client read or delete policy on stored photos": not any(x.startswith("storage.objects") and x.split()[2] in ("SELECT", "DELETE", "UPDATE", "ALL") for x in p["surface"]["policies"]),
    "pg_graphql is not installed": "pg_graphql" not in p["surface"]["extensions"],
    "notifications are OFF": p["surface"]["config"]["notifications_enabled"] is False,
    "scheduler ticking without failures": p["health"]["ticks"] > 0 and p["health"]["failed_ticks"] == 0,
    "scheduler URLs are https": p["health"]["blank_vault"] == 0,
}
for name, ok in checks.items():
    print(("PASS  " if ok else "FAIL  ") + name)
print("production health:", p["health"])
sys.exit(0 if all(checks.values()) else 1)
