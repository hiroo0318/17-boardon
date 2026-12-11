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
cat > "$ST/설치 방법 (꼭 읽어 주세요).txt" <<'TXT'
보드온 연결 설치

1. 'BoardOn Connector'를 옆의 '응용 프로그램'으로 끌어 놓아요.
   (예전 버전이 있으면 '대치'를 눌러요)

2. 응용 프로그램 폴더에서 'BoardOn Connector'를 열어요.

3. "'BoardOn Connector.app'을(를) 열지 않음" 창이 뜨면
   - '휴지통으로 이동'이 아니라 '완료'를 눌러요.
   - 시스템 설정 › 개인정보 보호 및 보안을 열고 아래로 내려
     "'BoardOn Connector'이(가) 차단되었습니다" 옆의 '그래도 열기'를 눌러요.
   - Mac 암호를 넣고, 한 번 더 물으면 '열기'를 눌러요.
   정식 서명이 없는 앱이라 macOS가 막아요. 처음과 새 버전마다 한 번만 하면 돼요.

4. 메뉴 막대(화면 오른쪽 위)에 보드온 아이콘이 보이면 끝이에요.
   처음이면 사이트 › AI 가져오기의 '내 연결 키'를 붙여 넣어요.

설치가 끝나면 이 창을 닫고(꺼내기), 받은 .dmg 파일은 지워도 돼요.
연결 키와 설정은 그대로 남아요.
TXT
rm -f "$OUT"
hdiutil create -quiet -volname "BoardOn Connector" -srcfolder "$ST" -fs HFS+ -format UDZO -ov "$OUT"
echo "만듦: $PWD/$OUT"
