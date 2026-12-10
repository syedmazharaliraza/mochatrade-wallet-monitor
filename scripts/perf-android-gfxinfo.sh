#!/usr/bin/env bash
# Frame-time measurement for the open wallet screen on an Android emulator/device.
#
# Prerequisite: the release build is installed, signed in, and the wallet trade list is on screen.
# Usage: scripts/perf-android-gfxinfo.sh scroll [runs]     scripted scroll: 20 swipes down the list, then 20 back
#        scripts/perf-android-gfxinfo.sh typing [runs]     types into the focused symbol filter, then clears it
# Each run resets gfxinfo, performs the gesture, and prints the raw "Total frames ... 99th percentile"
# block. Raw output is also appended to $OUT (default /tmp/gfxinfo-<mode>.txt).
set -euo pipefail

mode="${1:?mode: scroll|typing}"
runs="${2:-3}"
package="com.mochatrade.walletmonitor"
adb="${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools/adb"
out="${OUT:-/tmp/gfxinfo-$mode.txt}"
: >"$out"

scroll_gesture() {
  "$adb" shell '
    for i in $(seq 1 20); do input swipe 540 1800 540 400 150; sleep 0.25; done
    for i in $(seq 1 20); do input swipe 540 400 540 1800 150; sleep 0.25; done'
}

typing_gesture() {
  "$adb" shell '
    for text in ETH BTC SOL ZEC HYPE; do
      input text "$text"; sleep 0.6
      for c in 1 2 3 4; do input keyevent KEYCODE_DEL; done; sleep 0.6
    done'
}

for run in $(seq 1 "$runs"); do
  "$adb" shell dumpsys gfxinfo "$package" reset >/dev/null
  if [[ "$mode" == "scroll" ]]; then scroll_gesture; else typing_gesture; fi
  {
    echo "=== run $run ($mode) $(date '+%F %T') ==="
    "$adb" shell dumpsys gfxinfo "$package" | sed -n '/Total frames rendered/,/Number Frame deadline missed/p'
  } | tee -a "$out"
done
