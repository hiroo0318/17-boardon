#!/bin/zsh
# 보드온 연결(Mac 메뉴 막대 앱) 빌드 — Xcode 명령줄 도구(swiftc)만 있으면 된다. Apple 칩(arm64) 전용.
set -e
cd "$(dirname "$0")"
APP="build/BoardOn Connector.app"
rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
swiftc -O -swift-version 5 -target arm64-apple-macos13 -o "$APP/Contents/MacOS/BoardOnConnector" main.swift
cp Info.plist "$APP/Contents/Info.plist"
codesign --force --sign - "$APP"
echo "만듦: $PWD/$APP"
