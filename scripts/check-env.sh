#!/bin/sh
# Read-only report of the toolchain needed for web, Android and iOS builds.
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
JDK_HOME="$HOME/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home"
[ -z "$JAVA_HOME" ] && [ -d "$JDK_HOME" ] && export JAVA_HOME="$JDK_HOME"
[ -n "$JAVA_HOME" ] && PATH="$JAVA_HOME/bin:$PATH"
PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"

report() { printf '%-22s %s\n' "$1" "$2"; }
version_of() { "$@" 2>&1 | head -1; }

report "node" "$(command -v node >/dev/null && node -v || echo MISSING)"
report "npm" "$(command -v npm >/dev/null && npm -v || echo MISSING)"
report "git" "$(command -v git >/dev/null && git --version || echo MISSING)"
report "java (JDK 17)" "$([ -n "$JAVA_HOME" ] && version_of "$JAVA_HOME/bin/java" -version || echo MISSING)"
report "JAVA_HOME" "${JAVA_HOME:-unset}"
report "ANDROID_HOME" "$([ -d "$ANDROID_HOME" ] && echo "$ANDROID_HOME" || echo MISSING)"
report "adb" "$(command -v adb >/dev/null && version_of adb version || echo MISSING)"
report "emulator AVDs" "$(command -v emulator >/dev/null && emulator -list-avds 2>/dev/null | tr '\n' ' ' || echo MISSING)"
report "android platforms" "$(ls "$ANDROID_HOME/platforms" 2>/dev/null | tr '\n' ' ' | grep . || echo MISSING)"
report "xcode" "$(xcodebuild -version 2>/dev/null | head -1 | grep . || echo MISSING)"
report "xcode-select" "$(xcode-select -p 2>/dev/null)"
report "iOS simulators" "$(xcrun simctl list devices available 2>/dev/null | grep -c iPhone) iPhone devices"
report "tmux" "$(command -v tmux >/dev/null && tmux -V || echo MISSING)"
report "disk free (/)" "$(df -h / | awk 'NR==2{print $4}')"
