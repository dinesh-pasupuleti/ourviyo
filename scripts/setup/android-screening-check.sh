#!/usr/bin/env bash
# Runs the app's real photo pipeline (resize, encode, on-device screening) inside a RELEASE APK on an Android emulator, offline.
# Unit tests cannot catch failures that exist only in a release build (bundled assets become resources, native loaders).
#
#   bash scripts/setup/android-screening-check.sh <release.apk>
#
# The JavaScript comes from the working tree; native code and resources come from the APK. A copy of the APK is modified and
# debug-signed in a temporary directory; the file itself is not touched. Needs the Android SDK (emulator, build-tools, an
# arm64 AVD named by AVD, default Pixel_8_API_35, started read-only) and a JDK. Exit status 0 only if the photo is accepted.
set -euo pipefail
[ $# = 1 ] && [ -f "$1" ] || { sed -n '2,10p' "$0"; exit 2; }
apk="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
cd "$(dirname "$0")/../.."
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
BT="$SDK/build-tools/$(ls "$SDK/build-tools" | sort -V | tail -1)"
[ -n "${JAVA_HOME:-}" ] || { [ -d /opt/homebrew/opt/openjdk ] && export JAVA_HOME=/opt/homebrew/opt/openjdk/libexec/openjdk.jdk/Contents/Home; }
ADB=("$SDK/platform-tools/adb" -s emulator-5580)
tmp="$(mktemp -d)"; emulator_pid=""
cleanup() {
  rm -f .screening-check.js .screening-check-image.js
  [ -z "$emulator_pid" ] || kill "$emulator_pid" 2>/dev/null || true
  rm -rf "$tmp"
}
trap cleanup EXIT

sips -s format jpeg -Z 1200 "/System/Library/Desktop Pictures/Pro Black.heic" --out "$tmp/photo.jpg" >/dev/null
w="$(sips -g pixelWidth "$tmp/photo.jpg" | awk '/pixelWidth/{print $2}')"
h="$(sips -g pixelHeight "$tmp/photo.jpg" | awk '/pixelHeight/{print $2}')"
printf "export const B64 = '%s';\n" "$(base64 -i "$tmp/photo.jpg")" > .screening-check-image.js
cat > .screening-check.js <<JS
import 'expo';
import React from 'react';
import { AppRegistry, Text } from 'react-native';
import { File, Paths } from 'expo-file-system';
import { B64 } from './.screening-check-image';
import { processPickedPhoto } from './src/features/photos/processing-expo';
import { initTempFiles } from './src/features/photos/temp-files-expo';
const log = (m) => console.log('SCREENING-CHECK ' + m);
(async () => {
  try {
    initTempFiles();
    const f = new File(Paths.cache, 'screening-check.jpg');
    f.write(Uint8Array.from(atob(B64), (c) => c.charCodeAt(0)));
    const r = await processPickedPhoto({ uri: f.uri, width: $w, height: $h });
    log(r.ok ? 'PASS an ordinary photo was screened and accepted' : 'FAIL ' + r.kind + ': ' + r.message);
  } catch (e) { log('FAIL ' + String(e).slice(0, 500)); }
})();
AppRegistry.registerComponent('main', () => () => React.createElement(Text, null, 'screening check'));
JS
EXPO_NO_DOTENV=1 npx expo export:embed --platform android --dev false --entry-file .screening-check.js \
  --bundle-output "$tmp/index.android.bundle" --assets-dest "$tmp/assets-out" > "$tmp/metro.log" 2>&1 || { tail -30 "$tmp/metro.log"; exit 1; }
python3 -I - "$apk" "$tmp/index.android.bundle" "$tmp/unaligned.apk" <<'PY'
import sys, zipfile
src, bundle, out = sys.argv[1:]
with zipfile.ZipFile(src) as a, zipfile.ZipFile(out, 'w') as b:
    for i in a.infolist():
        if i.filename.startswith('META-INF/') and i.filename.upper().endswith(('.SF', '.RSA', '.EC', '.MF')):
            continue
        data = open(bundle, 'rb').read() if i.filename == 'assets/index.android.bundle' else a.read(i)
        b.writestr(i, data, compress_type=i.compress_type)
PY
"$BT/zipalign" -P 16 4 "$tmp/unaligned.apk" "$tmp/test.apk"
"$BT/apksigner" sign --ks "$HOME/.android/debug.keystore" --ks-pass pass:android "$tmp/test.apk"

if [ "$("${ADB[@]}" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" != 1 ]; then
  "$SDK/emulator/emulator" -avd "${AVD:-Pixel_8_API_35}" -port 5580 -read-only -no-window -no-audio -no-boot-anim -no-snapshot > "$tmp/emulator.log" 2>&1 &
  emulator_pid=$!
  for _ in $(seq 1 60); do
    [ "$("${ADB[@]}" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break
    perl -e 'sleep 3'
  done
fi
"${ADB[@]}" shell svc wifi disable   # offline: the APK's backend is never contacted and no over-the-air update can load
"${ADB[@]}" shell svc data disable
"${ADB[@]}" uninstall com.ourviyo.app >/dev/null 2>&1 || true
"${ADB[@]}" install "$tmp/test.apk" >/dev/null
"${ADB[@]}" logcat -c
"${ADB[@]}" shell monkey -p com.ourviyo.app -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
result=""
for _ in $(seq 1 45); do
  result="$("${ADB[@]}" logcat -d -s 'ReactNativeJS:*' 2>/dev/null | grep -oE 'SCREENING-CHECK (PASS|FAIL).*' | head -1 || true)"
  [ -n "$result" ] && break
  perl -e 'sleep 2'
done
"${ADB[@]}" uninstall com.ourviyo.app >/dev/null 2>&1 || true
echo "${result:-SCREENING-CHECK FAIL no result from the app within 90 seconds}"
case "$result" in "SCREENING-CHECK PASS"*) exit 0;; *) exit 1;; esac
