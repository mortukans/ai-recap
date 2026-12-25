#!/bin/bash
# Compiles the real recorder sources (with `private` lifted and a stub for ExpoModulesCore) into a small
# simulator program and runs it. Usage: run.sh <booted simulator id>
set -euo pipefail
cd "$(dirname "$0")"
SIM="${1:?simulator id}"
OUT="$(mktemp -d)"
SDK="$(xcrun --sdk iphonesimulator --show-sdk-path)"
SWIFTC=(xcrun --sdk iphonesimulator swiftc -sdk "$SDK" -target "$(uname -m)-apple-ios17.0-simulator" -swift-version 5)
"${SWIFTC[@]}" -parse-as-library -emit-library -static -emit-module -module-name ExpoModulesCore \
  -emit-module-path "$OUT/ExpoModulesCore.swiftmodule" -o "$OUT/libExpoModulesCore.a" ExpoModulesCoreStub/Stub.swift
sed -E 's/^( *)private (static |let|var|func)/\1\2/' ../ios/RecordingEngine.swift > "$OUT/RecordingEngine.swift"
# Without a usage description iOS kills any process that touches the microphone.
cat > "$OUT/Info.plist" <<'P'
<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>lv.airecap.recordertests</string>
<key>NSMicrophoneUsageDescription</key><string>tests</string></dict></plist>
P
"${SWIFTC[@]}" -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "$OUT/Info.plist" -I "$OUT" -L "$OUT" -lExpoModulesCore -o "$OUT/recorder-tests" \
  "$OUT/RecordingEngine.swift" ../ios/RecapStorage.swift ../ios/LiveSpeech.swift ../ios/SpeechTranscription.swift main.swift
xcrun simctl spawn "$SIM" "$OUT/recorder-tests"
