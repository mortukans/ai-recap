#!/bin/bash
# Compiles the real recorder sources (with `private` lifted and a stub for ExpoModulesCore) into a small
# simulator program and runs it. Usage: run.sh <booted simulator id>
set -euo pipefail
cd "$(dirname "$0")"
SIM="${1:?simulator id}"
OUT="$(mktemp -d)"
SDK="$(xcrun --sdk iphonesimulator --show-sdk-path)"
SWIFTC=(xcrun --sdk iphonesimulator swiftc -sdk "$SDK" -target arm64-apple-ios17.0-simulator -swift-version 5)
"${SWIFTC[@]}" -parse-as-library -emit-library -static -emit-module -module-name ExpoModulesCore \
  -emit-module-path "$OUT/ExpoModulesCore.swiftmodule" -o "$OUT/libExpoModulesCore.a" ExpoModulesCoreStub/Stub.swift
sed -E 's/^( *)private (static |let|var|func)/\1\2/' ../ios/RecordingEngine.swift > "$OUT/RecordingEngine.swift"
"${SWIFTC[@]}" -I "$OUT" -L "$OUT" -lExpoModulesCore -o "$OUT/recorder-tests" \
  "$OUT/RecordingEngine.swift" ../ios/RecapStorage.swift ../ios/LiveSpeech.swift ../ios/SpeechTranscription.swift main.swift
xcrun simctl spawn "$SIM" "$OUT/recorder-tests"
