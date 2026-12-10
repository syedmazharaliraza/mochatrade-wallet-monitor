#!/usr/bin/env bash
# Opens walletdemo://wallets/<address> on a booted iOS simulator and/or a connected Android device.
set -euo pipefail

usage() {
  echo "Usage: $0 <address> [ios|android|both]" >&2
  exit 2
}

[[ $# -ge 1 && $# -le 2 ]] || usage
address="$1"
platform="${2:-both}"

if [[ ! "$address" =~ ^0x[0-9a-fA-F]{40}$ ]]; then
  echo "Invalid address: expected 0x followed by 40 hex characters" >&2
  exit 2
fi

case "$platform" in
  ios | android | both) ;;
  *) usage ;;
esac

url="walletdemo://wallets/${address}"

if [[ "$platform" == "ios" || "$platform" == "both" ]]; then
  xcrun simctl openurl booted "$url"
fi

if [[ "$platform" == "android" || "$platform" == "both" ]]; then
  adb shell am start -W -a android.intent.action.VIEW -d "\"$url\"" com.mochatrade.walletmonitor
fi
