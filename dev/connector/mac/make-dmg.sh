#!/bin/zsh
# 보드온 연결 Mac 받기 파일(.dmg) 만들기 — build.sh 다음에 실행.
# 열면 앱과 '응용 프로그램' 바로가기가 나란히 보이고, 앱을 끌어 놓으면 설치된다.
# 받은 파일·다운로드 폴더에서 바로 켜도 앱이 응용 프로그램 폴더로 옮길지 묻는다(main.swift offerMove).
set -e
cd "$(dirname "$0")"
APP="build/BoardOn Connector.app"
OUT="../../web/downloads/boardon-connector-mac.dmg"
[ -d "$APP" ] || { echo "먼저 build.sh를 실행하세요"; exit 1; }
ST=$(mktemp -d)
trap 'rm -rf "$ST"' EXIT
ditto "$APP" "$ST/BoardOn Connector.app"
ln -s /Applications "$ST/응용 프로그램"
rm -f "$OUT"
hdiutil create -quiet -volname "BoardOn Connector" -srcfolder "$ST" -fs HFS+ -format UDZO -ov "$OUT"
echo "만듦: $PWD/$OUT"
