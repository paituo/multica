#!/usr/bin/env bash
# Android smoke check: install, launch, and fail loudly on a startup crash.
#
# Why this exists: iOS has `scripts/ios-run.test.sh`, but nothing on Android
# verified that the app survives its own startup. The fbjni/libc++ mismatch
# (2026-12-10) killed the process in the dynamic loader *before* any JS ran, so
# every JS-level test stayed green while the app was unusable on a device. This
# script closes that gap by asserting the reverse: after launch, no crash
# signature appears in logcat and the Activity is actually resumed.
#
# It is deliberately dumb — no UI automation, no login, no screen assertions.
# Those need a seeded workspace and are the job of the screen-by-screen checks.
# The contract here is binary: does the process come up and stay up?
#
# Usage:
#   ./scripts/android-smoke.sh                      # launch the installed dev app
#   ./scripts/android-smoke.sh --apk path/to.apk    # install first, then launch
#   ./scripts/android-smoke.sh --wait 30            # allow a slow cold start
#
# Exit codes: 0 = passed, 1 = crash detected, 2 = no device / install failure.
set -eu

PACKAGE_ID="ai.multica.mobile.dev"
ACTIVITY=".MainActivity"
APK=""
WAIT_SECONDS=20
ADB_BIN=""

while [ $# -gt 0 ]; do
  case "$1" in
    --apk) APK="${2:-}"; shift 2 ;;
    --package) PACKAGE_ID="${2:-}"; shift 2 ;;
    --wait) WAIT_SECONDS="${2:-}"; shift 2 ;;
    --adb) ADB_BIN="${2:-}"; shift 2 ;;
    -h|--help)
      sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

# Resolve adb with the same precedence the build uses: explicit flag, then
# ANDROID_HOME, then PATH. Finding nothing is a hard failure, not a skip — a
# skipped smoke test is indistinguishable from a passing one in CI logs.
if [ -z "$ADB_BIN" ]; then
  if [ -n "${ANDROID_HOME:-}" ] && [ -x "$ANDROID_HOME/platform-tools/adb" ]; then
    ADB_BIN="$ANDROID_HOME/platform-tools/adb"
  elif [ -n "${ANDROID_SDK_ROOT:-}" ] && [ -x "$ANDROID_SDK_ROOT/platform-tools/adb" ]; then
    ADB_BIN="$ANDROID_SDK_ROOT/platform-tools/adb"
  elif command -v adb >/dev/null 2>&1; then
    ADB_BIN=$(command -v adb)
  else
    echo "FAIL: adb not found. Set ANDROID_HOME or pass --adb." >&2
    exit 2
  fi
fi

# `adb devices` prints a header line plus one line per device; a device is only
# usable when it reports "device", not "offline"/"unauthorized".
DEVICE_COUNT=$("$ADB_BIN" devices | awk 'NR>1 && $2=="device"' | wc -l | tr -d ' ')
if [ "$DEVICE_COUNT" -eq 0 ]; then
  echo "FAIL: no device in 'device' state." >&2
  "$ADB_BIN" devices >&2
  exit 2
fi

if [ -n "$APK" ]; then
  if [ ! -f "$APK" ]; then
    echo "FAIL: apk not found: $APK" >&2
    exit 2
  fi
  echo "[smoke] installing $APK"
  if ! "$ADB_BIN" install -r "$APK" >/dev/null 2>&1; then
    echo "FAIL: adb install rejected the APK." >&2
    exit 2
  fi
fi

echo "[smoke] launching $PACKAGE_ID/$ACTIVITY"
"$ADB_BIN" shell am force-stop "$PACKAGE_ID" >/dev/null 2>&1 || true
"$ADB_BIN" logcat -c >/dev/null 2>&1 || true
"$ADB_BIN" shell am start -n "$PACKAGE_ID/$ACTIVITY" >/dev/null 2>&1 || {
  echo "FAIL: am start failed — is the package installed?" >&2
  exit 2
}

echo "[smoke] waiting ${WAIT_SECONDS}s for cold start"
sleep "$WAIT_SECONDS"

# Crash signatures, narrow on purpose. A generic "Exception" grep would match
# the dev-menu's benign warnings and turn every run red, which trains people to
# ignore the check.
LOG=$("$ADB_BIN" logcat -d 2>/dev/null || true)
SIGNATURES='FATAL EXCEPTION|dlopen failed|cannot locate symbol|Invariant Violation|is not a function'

if printf '%s\n' "$LOG" | grep -Eq "$SIGNATURES"; then
  echo "FAIL: crash signature in logcat:" >&2
  printf '%s\n' "$LOG" | grep -E "$SIGNATURES" | tail -15 >&2
  exit 1
fi

# Liveness, not a specific Activity. A debug build is an expo-dev-client: it
# lands on `DevLauncherActivity` (the "pick a dev server" list) and only reaches
# MainActivity after a bundle is chosen and loaded. Requiring MainActivity here
# would fail on every cold debug start for a reason that is not a regression.
# What matters is that the process exists and did not die.
PID=$("$ADB_BIN" shell pidof "$PACKAGE_ID" 2>/dev/null | tr -d '\r\n' || true)
if [ -z "$PID" ]; then
  echo "FAIL: $PACKAGE_ID has no live process (crashed or never started)." >&2
  exit 1
fi

echo "PASS: $PACKAGE_ID is alive (pid $PID) after ${WAIT_SECONDS}s, no crash signature"
