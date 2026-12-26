#!/usr/bin/env bash
# Capture the screen of the connected Android device or emulator for the UX
# scorecard (ADR 0073): pages/<screen>/settled.png plus its uiautomator dump,
# so the scorer reads the screen's words and buttons.
#
#   ./android-capture.sh welcome          # one screen, after you opened it
#   ./android-capture.sh sign-up 2        # wait 2 s first (default 1.5)
#   OUT=./captures ANDROID_SERIAL=emulator-5554 ./android-capture.sh home
#   APP_ID=com.example.app ./android-capture.sh home   # also records the app's version (build.json)
#
# Then: npx @mushi-mushi/ux upload ./captures --platform android --source adb --device "<model>"
#
# Run in bash or Git Bash, never Windows PowerShell 5.1: its `>` re-encodes
# the bytes of `adb exec-out screencap -p` and corrupts the PNG.
set -euo pipefail

name="${1:?usage: android-capture.sh <screen-name> [wait-seconds]}"
wait="${2:-1.5}"
out="${OUT:-./captures}"
case "$name" in
  *[!a-zA-Z0-9._-]*|'') echo "screen name: letters, digits, dot, dash, underscore only" >&2; exit 2 ;;
esac
command -v adb >/dev/null || { echo "adb not found (Android platform-tools)" >&2; exit 2; }

dir="$out/pages/$name"
mkdir -p "$dir"

# about 1 s in: loading and placeholder states
adb exec-out screencap -p > "$dir/early.png"
sleep "$wait"
adb exec-out screencap -p > "$dir/settled.png"
# the screen's text and tappable labels; a dump can fail on a busy screen, so it is optional
if ! adb exec-out uiautomator dump /dev/tty 2>/dev/null | sed -n 's/.*\(<?xml.*<\/hierarchy>\).*/\1/p' > "$dir/window.xml" || [ ! -s "$dir/window.xml" ]; then
  rm -f "$dir/window.xml"
  echo "note: no uiautomator dump for $name; it will be scored on pixels only" >&2
fi

# PNG check: the first 8 bytes are the PNG signature.
if [ "$(head -c 8 "$dir/settled.png" | od -An -tx1 | tr -d ' \n')" != "89504e470d0a1a0a" ]; then
  echo "$dir/settled.png is not a PNG (is the device unlocked and connected?)" >&2
  exit 1
fi

# Which build the screens show: with APP_ID set, the installed app's versionName and
# versionCode, the Android version and the device model go in <out>/build.json, which
# the Screen scores page and `mushi-ux upload` read. OTA_ID and GITHUB_SHA are added when set.
if [ -n "${APP_ID:-}" ]; then
  pkg="$(adb shell dumpsys package "$APP_ID" 2>/dev/null | tr -d '\r')"
  vname="$(printf '%s\n' "$pkg" | sed -n 's/.*versionName=\([^ ]*\).*/\1/p' | head -1)"
  vcode="$(printf '%s\n' "$pkg" | sed -n 's/.*versionCode=\([0-9]*\).*/\1/p' | head -1)"
  osver="$(adb shell getprop ro.build.version.release 2>/dev/null | tr -d '\r')"
  model="$(adb shell getprop ro.product.model 2>/dev/null | tr -d '\r')"
  json_str() { printf '%s' "$1" | tr -d '"\\' | head -c 120; }
  {
    printf '{'
    printf '"capturedAt":"%s"' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    [ -n "$vname" ] && printf ',"appVersion":"%s"' "$(json_str "$vname")"
    [ -n "$vcode" ] && printf ',"buildNumber":"%s"' "$vcode"
    [ -n "$osver" ] && printf ',"osVersion":"Android %s"' "$(json_str "$osver")"
    [ -n "$model" ] && printf ',"deviceModel":"%s"' "$(json_str "$model")"
    [ -n "${OTA_ID:-}" ] && printf ',"otaId":"%s"' "$(json_str "$OTA_ID")"
    [ -n "${GITHUB_SHA:-}" ] && printf ',"commitSha":"%s"' "$(json_str "$GITHUB_SHA")"
    printf '}\n'
  } > "$out/build.json"
fi
echo "captured $dir"
