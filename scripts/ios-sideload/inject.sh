#!/bin/sh
# Puts this checkout's JavaScript and development configuration (.env.local) into the unsigned IPA.
# Usage: scripts/ios-sideload/inject.sh <Ourviyo-unsigned.ipa> <output.ipa>
# The output holds the development project address and publishable key: do not share or upload it.
set -eu
[ $# -eq 2 ] || { echo "usage: $0 <unsigned.ipa> <output.ipa>" >&2; exit 2; }
root=$(cd "$(dirname "$0")/../.." && pwd)
in=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
out=$(cd "$(dirname "$2")" && pwd)/$(basename "$2")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/ipa" "$work/js"

unzip -q "$in" -d "$work/ipa"
app="$work/ipa/Payload/Ourviyo.app"
[ -f "$app/main.jsbundle" ] || { echo "Not an Ourviyo IPA: main.jsbundle is missing." >&2; exit 1; }

cd "$root"
NODE_ENV=production npx expo export:embed --platform ios --dev false --reset-cache \
  --entry-file node_modules/expo-router/entry.js \
  --bundle-output "$work/js/main.js" --assets-dest "$work/js"
"$root/node_modules/hermes-compiler/hermesc/osx-bin/hermesc" -emit-binary -O -w -out "$work/js/main.jsbundle" "$work/js/main.js"

if grep -aq 'placeholder.invalid' "$work/js/main.jsbundle"; then
  echo "The bundle still has the placeholder configuration. Check .env.local." >&2; exit 1
fi
cp "$work/js/main.jsbundle" "$app/main.jsbundle"
[ -d "$work/js/assets" ] && cp -R "$work/js/assets/." "$app/assets/"
rm -f "$out"
(cd "$work/ipa" && zip -qry "$out" Payload)
echo "Wrote $out"
