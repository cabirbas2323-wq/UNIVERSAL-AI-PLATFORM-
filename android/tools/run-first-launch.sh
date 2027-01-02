#!/usr/bin/env bash
# Run while emulator-runner still owns the device. Its script lines run in separate shells.
set -euo pipefail
capture="$RUNNER_TEMP/uap-android-capture"
mkdir -p "$capture"
status=0
android/gradlew --no-daemon -p android connectedDebugAndroidTest || status=$?
adb logcat -d -v threadtime UapProbe:I AndroidRuntime:E chromium:W TestRunner:E '*:S' > "$RUNNER_TEMP/uap-android-logcat.txt" || echo "logcat unavailable"
cat "$RUNNER_TEMP/uap-android-logcat.txt"
# Gradle may have uninstalled the package. Prefer its exported instrumentation outputs.
for name in plain-before-js packaged-before-js android-first-launch; do
  saved=$(find android/app/build/outputs -name "$name.png" -print -quit)
  if [[ -n "$saved" ]]; then
    cp "$saved" "$capture/$name.png"
  else
    adb exec-out run-as com.cabirbas.uap.mobile.debug cat "cache/$name.png" > "$capture/$name.tmp" || true
    if file "$capture/$name.tmp" | grep -q 'PNG image'; then
      mv "$capture/$name.tmp" "$capture/$name.png"
    else
      echo "Missing capture: $name"
      if [[ $status == 0 ]]; then status=1; fi
    fi
  fi
done
exit "$status"
