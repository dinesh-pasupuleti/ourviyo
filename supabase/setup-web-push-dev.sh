#!/usr/bin/env bash
# OWNER-RUN, development project only. Creates a VAPID key pair and sets the Web Push and CORS secrets of the Edge Functions
# (docs/PWA.md): WEB_PUSH_VAPID_PUBLIC_KEY, WEB_PUSH_VAPID_PRIVATE_KEY, WEB_PUSH_SUBJECT, WEB_ALLOWED_ORIGINS.
#
#   bash supabase/setup-web-push-dev.sh <linked checkout> <web app origin> <subject>
#   e.g. bash supabase/setup-web-push-dev.sh ~/Developer/ourviyo https://my-preview.example mailto:someone@example.com
#
# <linked checkout> is a folder whose supabase/.temp is linked to ourviyo-dev. <web app origin> is scheme + host (+ port), no path and no
# trailing slash; several are separated by commas. <subject> is a mailto: or https: contact that the push services can see.
# The private key is never printed: it goes through a 0600 temporary file that is deleted on exit. Only the PUBLIC key is printed (the web
# build needs it as EXPO_PUBLIC_VAPID_PUBLIC_KEY). Running it again ROTATES the pair, and every existing subscription stops working.
set -euo pipefail
set +x
umask 077

if [ $# -ne 3 ]; then sed -n '2,11p' "$0"; exit 2; fi
link_dir=$1 origins=$2 subject=$3

name=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["name"])' "$link_dir/supabase/.temp/linked-project.json" 2>/dev/null || true)
if [ "$name" != "ourviyo-dev" ]; then echo "Refused: that folder is not linked to ourviyo-dev." >&2; exit 1; fi
origin_re='https://[a-z0-9.-]+(:[0-9]+)?'
if ! [[ $origins =~ ^$origin_re(,$origin_re)*$ ]]; then echo "Refused: origins must look like https://host (no path, no trailing slash, comma separated)." >&2; exit 1; fi
if ! [[ $subject =~ ^(mailto:[^[:space:]@\"]+@[^[:space:]@\"]+|https://[^[:space:]\"]+)$ ]]; then echo "Refused: the subject must be a mailto: or https: address." >&2; exit 1; fi

read -r -p "Create a NEW VAPID key pair and set 4 secrets on ourviyo-dev (existing web subscriptions will stop working)? Type yes: " answer
if [ "$answer" != "yes" ]; then echo "Nothing was changed."; exit 1; fi

env_file=$(mktemp)
trap 'rm -f "$env_file"' EXIT
trap 'exit 129' HUP   # a signal exits, and the EXIT trap removes the file
trap 'exit 130' INT
trap 'exit 143' TERM
public_key=$(node -e '
const { webcrypto, createECDH } = require("node:crypto");
const e = createECDH("prime256v1");
e.generateKeys();
let d = e.getPrivateKey();
if (d.length < 32) d = Buffer.concat([Buffer.alloc(32 - d.length), d]);
const pub = e.getPublicKey().toString("base64url");
require("node:fs").writeFileSync(process.argv[1],
  `WEB_PUSH_VAPID_PUBLIC_KEY=${pub}\nWEB_PUSH_VAPID_PRIVATE_KEY=${d.toString("base64url")}\nWEB_PUSH_SUBJECT=${process.argv[2]}\nWEB_ALLOWED_ORIGINS=${process.argv[3]}\n`);
process.stdout.write(pub);
' "$env_file" "$subject" "$origins")

# the CLI names the project reference in its output, so that output is not shown
if ! supabase secrets set --workdir "$link_dir" --env-file "$env_file" --yes >/dev/null 2>&1; then
  echo "supabase secrets set failed (are you logged in?). Check with: supabase secrets list --workdir <linked checkout>" >&2
  exit 1
fi
echo "Done. Public key for the web build (not a secret):"
echo "EXPO_PUBLIC_VAPID_PUBLIC_KEY=$public_key"
