#!/usr/bin/env bash
# Docker-free pgTAP runner for the hosted development database (ourviyo-dev).
#
#   scripts/test-db.sh                       run every file in supabase/tests/database
#   scripts/test-db.sh path/to/one.test.sql  run selected files
#   DRY_RUN=1 scripts/test-db.sh             check the guards and print the target, connect to nothing
#   PROVE_FLAGS= scripts/test-db.sh          compact output (default is verbose TAP)
#
# How it works: `prove` (the Perl TAP harness that ships with macOS) runs `psql` once per test file, each on
# its own connection, so every file's own `begin; ... rollback;` is a real transaction and nothing persists.
# `ON_ERROR_STOP` makes any SQL error fail the file, and `prove` exits non-zero on any `not ok`, plan
# mismatch or error. This is what `pg_prove` does; it replaces `supabase test db --remote`, which needs Docker.
#
# Credentials: the database password is typed at a hidden prompt (or already exported as PGPASSWORD by the
# caller). It is never written to a file, never printed, and is unset on exit. Run this in your OWN terminal.
set -euo pipefail
cd "$(dirname "$0")/.."

EXPECTED_PROJECT_NAME="ourviyo-dev"           # the only project these tests may ever run against
export PATH="${LIBPQ_BIN:-/opt/homebrew/opt/libpq/bin}:$PATH"

fail() { echo "ERROR: $*" >&2; exit 1; }

command -v psql >/dev/null  || fail "psql not found (brew install libpq)"
command -v prove >/dev/null || fail "prove not found (ships with macOS Perl)"
[ -f supabase/.temp/pooler-url ] || fail "project not linked (supabase link --project-ref <ref>)"
[ -f supabase/.temp/linked-project.json ] || fail "project not linked (missing linked-project.json)"
[ -f supabase/.temp/project-ref ] || fail "project not linked (missing project-ref)"

NAME=$(sed -n 's/.*"name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' supabase/.temp/linked-project.json | head -n 1)
[ "$NAME" = "$EXPECTED_PROJECT_NAME" ] || fail "linked project is '$NAME', expected '$EXPECTED_PROJECT_NAME'; refusing to run"

URL=$(cat supabase/.temp/pooler-url)
case "$URL" in *://*:*@*) fail "pooler-url unexpectedly contains a password; refusing to continue" ;; esac
PGUSER=$(echo "$URL" | sed -E 's#^postgres(ql)?://([^@:/]+).*#\2#')
PGHOST=$(echo "$URL" | sed -E 's#.*@([^:/]+):([0-9]+)/.*#\1#')
PGPORT=$(echo "$URL" | sed -E 's#.*@([^:/]+):([0-9]+)/.*#\2#')
REF=$(tr -d '[:space:]' < supabase/.temp/project-ref)
[ "$PGUSER" = "postgres.$REF" ] || fail "pooler user does not match the linked project; refusing to run"
case "$PGHOST" in *.pooler.supabase.com) ;; *) fail "unexpected host '$PGHOST'; refusing to run" ;; esac
export PGUSER PGHOST PGPORT PGDATABASE=postgres PGSSLMODE=require PGCONNECT_TIMEOUT=20

if [ "$#" -eq 0 ]; then set -- supabase/tests/database/*.test.sql; fi
for f in "$@"; do [ -f "$f" ] || fail "test file not found: $f"; done

echo "Target : project '$NAME' via the IPv4 session pooler ($PGHOST:$PGPORT, database $PGDATABASE)"
echo "Files  : $#"
if [ "${DRY_RUN:-}" = "1" ]; then echo "DRY_RUN: guards passed; nothing was connected."; exit 0; fi

trap 'unset PGPASSWORD' EXIT
if [ -z "${PGPASSWORD:-}" ]; then
  [ -t 0 ] || fail "no terminal for the password prompt; run this in your own terminal"
  printf 'Database password for %s (input hidden): ' "$NAME" >&2
  read -rs PGPASSWORD; echo >&2
  export PGPASSWORD
fi

echo "--- connectivity check ---"
psql -X -q -A -t -P pager=off -v ON_ERROR_STOP=1 -c "select 'connected as ' || current_user || ' to ' || current_database() || ', server ' || current_setting('server_version')"

echo "--- running pgTAP files (each on its own connection, each rolled back) ---"
# shellcheck disable=SC2086
prove ${PROVE_FLAGS-"-v"} -e 'psql -X -q -A -t -P pager=off -v ON_ERROR_STOP=1 -f' "$@"
