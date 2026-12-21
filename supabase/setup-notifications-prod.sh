#!/usr/bin/env bash
# OWNER-RUN, PRODUCTION project only. Sets the Edge Function secrets that notifications need on production:
#   WEB_PUSH_VAPID_PUBLIC_KEY, WEB_PUSH_VAPID_PRIVATE_KEY, WEB_PUSH_SUBJECT, WEB_ALLOWED_ORIGINS   (iPhone web app, docs/PWA.md)
#   EXPO_ACCESS_TOKEN                                                                                (Android, Expo enhanced push security)
#
#   bash supabase/setup-notifications-prod.sh <web app origin> <subject>
#   e.g. bash supabase/setup-notifications-prod.sh https://ourviyo.expo.app mailto:someone@example.com
#
# The production project is the ref in ~/OurviyoBackups/.prod-ref; the script refuses if that is the development ref.
# <web app origin> is scheme + host, no path and no trailing slash. <subject> is a mailto: or https: contact the push services can see.
# Nothing secret is printed or kept: the VAPID private key goes through a 0600 temporary file that is deleted on exit, and the Expo token
# is read at a hidden prompt (create it at expo.dev, Account settings, Access tokens, and give it only what push needs).
# A VAPID pair that already exists is NOT replaced (rotating it stops every subscription); the Expo token is asked for only when absent.
# The PUBLIC key is written to ~/.ourviyo-pwa-push-prod.txt (mode 0600) for the web build and printed once: it is not a secret.
# This script does not turn notifications on. That is a separate, reviewed step.
set -euo pipefail
set +x
umask 077

if [ $# -ne 2 ]; then sed -n '2,14p' "$0"; exit 2; fi
origin=$1 subject=$2

prod=$(tr -d '[:space:]' < "$HOME/OurviyoBackups/.prod-ref")
dev=$(tr -d '[:space:]' < "$HOME/Developer/ourviyo/supabase/.temp/project-ref" 2>/dev/null || true)
if ! [[ $prod =~ ^[a-z0-9]{10,40}$ ]]; then echo "Refused: the production ref cannot be read." >&2; exit 1; fi
if [ -n "$dev" ] && [ "$prod" = "$dev" ]; then echo "Refused: the production and development refs are the same." >&2; exit 1; fi
if ! [[ $origin =~ ^https://[a-z0-9.-]+(:[0-9]+)?$ ]]; then echo "Refused: the origin must look like https://host (no path, no trailing slash)." >&2; exit 1; fi
if ! [[ $subject =~ ^(mailto:[^[:space:]@\"]+@[^[:space:]@\"]+|https://[^[:space:]\"]+)$ ]]; then echo "Refused: the subject must be a mailto: or https: address." >&2; exit 1; fi

# the CLI names the project reference in its output, so that output is never shown
names=$(supabase secrets list --remote="$prod" --agent no --output-format json --yes 2>/dev/null | grep -oE '"name": ?"[A-Z_]+"' || true)
has() { printf '%s' "$names" | grep -q "\"$1\""; }

read -r -p "Set notification secrets on the PRODUCTION project (nothing is turned on)? Type yes: " answer
if [ "$answer" != "yes" ]; then echo "Nothing was changed."; exit 1; fi

env_file=$(mktemp)
trap 'rm -f "$env_file"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

if has WEB_PUSH_VAPID_PRIVATE_KEY && has WEB_PUSH_VAPID_PUBLIC_KEY; then
  echo "A VAPID key pair already exists on production: kept. Only the subject and allowed origin are set."
  printf 'WEB_PUSH_SUBJECT=%s\nWEB_ALLOWED_ORIGINS=%s\n' "$subject" "$origin" >> "$env_file"
  public_key=""
else
  public_key=$(node -e '
const { createECDH } = require("node:crypto");
const e = createECDH("prime256v1");
e.generateKeys();
let d = e.getPrivateKey();
if (d.length < 32) d = Buffer.concat([Buffer.alloc(32 - d.length), d]);
const pub = e.getPublicKey().toString("base64url");
require("node:fs").appendFileSync(process.argv[1],
  `WEB_PUSH_VAPID_PUBLIC_KEY=${pub}\nWEB_PUSH_VAPID_PRIVATE_KEY=${d.toString("base64url")}\nWEB_PUSH_SUBJECT=${process.argv[2]}\nWEB_ALLOWED_ORIGINS=${process.argv[3]}\n`);
process.stdout.write(pub);
' "$env_file" "$subject" "$origin")
fi

if has EXPO_ACCESS_TOKEN; then
  echo "EXPO_ACCESS_TOKEN already exists on production: kept."
else
  read -rs -p "Expo access token (hidden, then Enter): " expo_token; echo
  if ! [[ $expo_token =~ ^[A-Za-z0-9_-]{20,200}$ ]]; then echo "Refused: that does not look like an Expo access token." >&2; exit 1; fi
  printf 'EXPO_ACCESS_TOKEN=%s\n' "$expo_token" >> "$env_file"
  unset expo_token
fi

if ! supabase secrets set --remote="$prod" --env-file "$env_file" --yes >/dev/null 2>&1; then
  echo "supabase secrets set failed (are you logged in?). Nothing is known to be set; run: supabase secrets list --remote=\"\$(cat ~/OurviyoBackups/.prod-ref)\"" >&2
  exit 1
fi
if [ -n "$public_key" ]; then
  printf 'EXPO_PUBLIC_VAPID_PUBLIC_KEY=%s\n' "$public_key" > "$HOME/.ourviyo-pwa-push-prod.txt"
  echo "Done. Public key saved to ~/.ourviyo-pwa-push-prod.txt (not a secret)."
else
  echo "Done."
fi
