#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/android-sdk}"
ADB="$ANDROID_HOME/platform-tools/adb"
EMU="$ANDROID_HOME/emulator/emulator"
AVD="${KEEL_AVD:-keel-test}"
PORT="${KEEL_E2E_PORT:-8792}"
TOKEN="${KEEL_E2E_TOKEN:-e2e-pair-token}"
DATA_DIR="$(mktemp -d /tmp/keel-android-e2e.XXXXXX)"
APK="$REPO/apps/android/app/build/outputs/apk/debug/app-debug.apk"
EMU_PID=""
DAEMON_PID=""

cleanup() {
  [ -n "$DAEMON_PID" ] && kill "$DAEMON_PID" 2>/dev/null || true
  if [ "${KEEL_KEEP_EMU:-0}" != "1" ] && [ -n "$EMU_PID" ]; then
    kill "$EMU_PID" 2>/dev/null || true
  fi
  rm -rf "$DATA_DIR"
}
trap cleanup EXIT

[ -f "$APK" ] || { echo "APK missing: $APK"; exit 1; }

# 1. Start demo daemon
echo "== starting demo daemon on :$PORT =="
KEEL_E2E_DIR="$DATA_DIR" KEEL_E2E_PORT="$PORT" KEEL_E2E_TOKEN="$TOKEN" \
  bun run "$HERE/demo-daemon.ts" > /tmp/keel-e2e-daemon.log 2>&1 &
DAEMON_PID=$!
for i in $(seq 1 25); do
  curl -sf "http://127.0.0.1:$PORT/api/health" > /dev/null && break
  sleep 0.5
done
curl -sf "http://127.0.0.1:$PORT/api/health" > /dev/null || { cat /tmp/keel-e2e-daemon.log; exit 1; }

# 2. Boot headless emulator (using /dev/kvm)
if ! "$ADB" devices | grep -q "emulator.*device"; then
  echo "== booting headless emulator $AVD =="
  "$EMU" -avd "$AVD" -no-window -no-audio -gpu swiftshader_indirect \
    -no-snapshot -no-boot-anim -no-metrics > /tmp/keel-e2e-emu.log 2>&1 &
  EMU_PID=$!
  for i in $(seq 1 60); do
    boot="$("$ADB" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)"
    [ "$boot" = "1" ] && break
    sleep 2
  done
fi
"$ADB" devices | grep -q "emulator.*device" || { echo "no emulator device"; cat /tmp/keel-e2e-emu.log; exit 1; }
[ "$("$ADB" shell getprop sys.boot_completed | tr -d '\r')" = "1" ] || { echo "emulator did not boot"; exit 1; }
"$ADB" shell input keyevent 82 >/dev/null 2>&1 || true
"$ADB" shell settings put global window_animation_scale 0 >/dev/null 2>&1 || true
"$ADB" shell settings put global transition_animation_scale 0 >/dev/null 2>&1 || true
"$ADB" shell settings put global animator_duration_scale 0 >/dev/null 2>&1 || true
"$ADB" shell settings put secure show_ime_with_hard_keyboard 0 >/dev/null 2>&1 || true
sleep 2

# 3. Install APK
echo "== installing APK =="
"$ADB" install -r "$APK" > /dev/null

# 4. Run main UI + 18 screenshots
echo "== driving Android E2E main phase =="
rm -f "$HERE/screenshots/"*.png
"$ADB" logcat -c >/dev/null 2>&1 || true
export ADB E2E_PAIR_URL="http://10.0.2.2:$PORT/?pair=$TOKEN" SCREENSHOT_DIR="$HERE/screenshots"
python3 "$HERE/e2e.py" main

# 5. Kill daemon -> verify offline -> restart daemon -> verify clean reconnect
echo "== testing daemon restart & reconnect =="
kill -9 "$DAEMON_PID" 2>/dev/null || true
pkill -9 -f "demo-daemon.ts" 2>/dev/null || true
wait "$DAEMON_PID" 2>/dev/null || true
DAEMON_PID=""
python3 "$HERE/e2e.py" offline

KEEL_E2E_DIR="$DATA_DIR" KEEL_E2E_PORT="$PORT" KEEL_E2E_TOKEN="$TOKEN" \
  bun run "$HERE/demo-daemon.ts" >> /tmp/keel-e2e-daemon.log 2>&1 &
DAEMON_PID=$!
for i in $(seq 1 25); do
  curl -sf "http://127.0.0.1:$PORT/api/health" > /dev/null && break
  sleep 0.5
done
python3 "$HERE/e2e.py" reconnect

# 6. Fail on any uncaught AndroidRuntime crash
if "$ADB" logcat -d -s AndroidRuntime:E | grep -q "FATAL EXCEPTION"; then
  echo "AndroidRuntime FATAL EXCEPTION detected:"
  "$ADB" logcat -d -s AndroidRuntime:E
  exit 1
fi

echo "== ANDROID E2E PASS =="
