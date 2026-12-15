#!/usr/bin/env bash
# Owner-run: prepare the EAS "preview" environment and build the Android APK. Uploads ONLY the four public client variables (never the
# whole env file) and the Firebase client file as a secret file variable. Prints no values.
#   bash scripts/setup/android-build.sh [path/to/google-services.json]      (default: ~/Downloads/google-services.json)
#   DRY_RUN=1 runs the checks and shows the commands without contacting Expo.
set -euo pipefail
cd "$(dirname "$0")/../.."
ENV_FILE="${ENV_FILE:-.env.local}"
GS="${1:-$HOME/Downloads/google-services.json}"
EAS=(npx --yes eas-cli@latest)
fail() { echo "STOP: $*" >&2; exit 1; }

[ -f "$ENV_FILE" ] || fail "$ENV_FILE not found"
grep -Eq '^EXPO_PUBLIC_SUPABASE_URL=https://' "$ENV_FILE" || fail "EXPO_PUBLIC_SUPABASE_URL is missing in $ENV_FILE"
grep -Eq '^EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY="?sb_publishable_' "$ENV_FILE" || fail "EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY (sb_publishable_...) is missing in $ENV_FILE"
grep -Eq '^EXPO_PUBLIC_TURNSTILE_SITE_KEY="?[0-9A-Za-z_-]{10,}' "$ENV_FILE" || fail "EXPO_PUBLIC_TURNSTILE_SITE_KEY is missing in $ENV_FILE (docs/CAPTCHA_SETUP.md)"
grep -Eq '^EXPO_PUBLIC_TURNSTILE_ORIGIN="?https://' "$ENV_FILE" || fail "EXPO_PUBLIC_TURNSTILE_ORIGIN is missing in $ENV_FILE (docs/CAPTCHA_SETUP.md)"
[ -f "$GS" ] || fail "google-services.json not found at $GS"
grep -q '"com.ourviyo.app"' "$GS" || fail "that google-services.json is not for the package com.ourviyo.app"
grep -q 'private_key' "$GS" && fail "that file holds a PRIVATE KEY (the service-account file). Use google-services.json"

tmp="$(mktemp)"; trap 'rm -f "$tmp"' EXIT; chmod 600 "$tmp"
grep -E '^(EXPO_PUBLIC_SUPABASE_URL|EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY|EXPO_PUBLIC_TURNSTILE_SITE_KEY|EXPO_PUBLIC_TURNSTILE_ORIGIN)=' "$ENV_FILE" > "$tmp"

run() { if [ -n "${DRY_RUN:-}" ]; then echo "would run: ${*//$tmp/<public-variables>}"; else "$@"; fi; }
run "${EAS[@]}" env:push --environment preview --path "$tmp" --force
run "${EAS[@]}" env:set --environment preview --name GOOGLE_SERVICES_JSON --type file --visibility secret --value "$GS" --non-interactive
run "${EAS[@]}" build --platform android --profile preview
