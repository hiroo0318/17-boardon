# 보드온 연결 프로그램

사이트 AI 창에 쓴 말을 **내 PC의 Claude Code(본인 계정)** 가 처리하게 해 주는 작은 프로그램입니다.
내 PC가 사이트에 접속해 본인 요청만 가져가고, 사이트가 PC로 접속하지 않습니다.
대화 내용은 사이트에 남지 않습니다(전달 즉시 삭제). Claude Code도 대화를 저장하지 않게 실행합니다.

> 시연용(2026-12-10). 구독 계정 Claude Code로 실행합니다 — 팀원 실사용으로 넓히기 전에 팀 계정이나 API 키로 바꿉니다.

| 폴더 | 내용 |
|---|---|
| `mac/` | Mac 메뉴 막대 앱(Swift). `./build.sh` → `build/BoardOn Connector.app` |
| `windows/` | Windows 트레이 앱(PowerShell + `BoardOn Connector.vbs`) |
| `boardon-connector.mjs` | 터미널용(Node) — 개발·점검용. 사내 MCP 불러오기는 없음 |

받기 파일은 `dev/web/downloads/`에 있고, 사이트 > AI 연동 > '사이트 AI 창 준비'에서 받습니다.
앱을 고치면 받기 파일도 다시 만들어 넣습니다(아래 '받기 파일 만들기').

## 설치 (사용자)

사이트 > AI 연동 > '사이트 AI 창 준비'의 안내와 같습니다.

1. **받기·설치**
   - Mac: 'Mac용 받기'(.dmg) → 열린 창에서 'BoardOn Connector'를 '응용 프로그램'으로 끌어 놓기. 다운로드 폴더·DMG에서 바로 켜도 앱이 응용 프로그램 폴더로 옮길지 묻습니다(개발 빌드는 묻지 않음)
   - Windows: 받은 zip 오른쪽 클릭 > 속성 > '차단 해제' → 풀고 'BoardOn Connector.vbs' 두 번 클릭(경고가 뜨면 '실행') → '설치할까요?' '예'. `%LOCALAPPDATA%\Programs\BoardOn Connector`에 설치되고 시작 메뉴·설정 > 앱 목록(제거 가능)에 생깁니다. '아니요'면 그 자리에서 켭니다
   - 설치한 뒤 받은 파일은 지워도 됩니다. 연결 키·설정은 `~/.boardon`(Windows `%USERPROFILE%\.boardon`)에 따로 남습니다(제거해도 남김)
2. **처음 열기**
   - Mac: '확인되지 않은 개발자' → 시스템 설정 > 개인정보 보호 및 보안 > '그래도 열기'(정식 서명이 없어 새 버전마다 한 번)
3. **연결 키 넣기** — 사이트 > AI 연동 > '내 연결 키'에서 발급·복사해 붙여 넣기. 자동으로 켜기를 켜 두면 편합니다.
4. **Claude Code 설치·로그인** — 앱이 확인해서 알아서 묻습니다.
   - 없으면 "Claude Code를 설치할까요?" → 설치(Windows '예'): 터미널(Windows는 PowerShell) 창에서 공식 설치 → (Windows) 경로 등록 → 브라우저 로그인
   - 설치돼 있지만 로그인 안 됐으면 "로그인이 필요해요" → 로그인
   - Claude Code는 터미널용 `claude` 명령입니다. Claude 데스크톱 앱(Code 탭)과는 따로입니다.
5. **확인** — 아이콘이 '연결됨'(Windows는 보라색)이면 끝. 사이트 아무 화면에서 AI 창을 열어 씁니다.

확인한 것(2026-12-10): Mac — Claude Code가 있던 PC에서 연결·카드 등록. Windows — Claude Code 없는 PC에서 설치→경로 등록→로그인→카드 등록. Mac의 자동 설치 흐름은 아직 실제로 돌려 보지 않았습니다.

## 메뉴

- 상태 · PC 이름 · 쓸 수 있는 곳(보드온 · 메일(조회) · Jira · 위키)
- Claude Code 설치… / Claude Code 로그인… (상태에 따라 하나)
- 보드온 사이트 열기 · 연결 키·PC 이름 바꾸기… · 자동으로 켜기
- 더 보기: 위클리 요약 토큰… · 기록 보기 · 다시 연결 · (Windows) Claude Code 위치 지정… · 버전
- 끝내기

사이트의 '연결 프로그램 켜기' 버튼은 `boardon://open`으로 앱을 켭니다(앱을 한 번 열어야 등록됨).

## 쓸 수 있는 도구

- Claude Code의 기본 도구(파일·명령·웹)는 **모두 끈 채** 실행하고, 사용자 설정·플러그인도 읽지 않습니다(`--setting-sources project,local`).
- 보드온 MCP(카드 조회·추가·수정·삭제, KPI 조회 등)와, Claude 데스크톱 앱에 연결해 둔 사내 MCP를 **이름으로 골라 불러옵니다**.
  - `naverworks-mail` — 조회만(목록·읽기·안 읽은 수). 보내기는 막음
  - `mcp-atlassian-jira` — 검색·조회, 부탁할 때만 이슈 만들기·수정·댓글
  - `mcp-atlassian-skmns`(위키) — 검색·조회, 부탁할 때만 페이지 만들기·수정·댓글
  - 삭제·이동 도구는 넣지 않습니다.
- 데스크톱 앱 설정 위치: Mac `~/Library/Application Support/Claude/claude_desktop_config.json`, Windows `%APPDATA%\Claude\claude_desktop_config.json`.
  그 PC에 해당 MCP가 없으면 보드온만 씁니다.
- 만든 설정은 `~/.boardon/mcp-boardon.json`(본인만 읽기)에 씁니다.

## 설정 파일

`~/.boardon/connector.json` (Windows `%USERPROFILE%\.boardon\connector.json`) — 앱이 만들고 고칩니다.

| 키 | 뜻 |
|---|---|
| `key` | 보드온 연결 키 |
| `pcName` | AI 창에 보일 PC 이름 |
| `claudePath` | (선택) claude 위치를 직접 지정 |
| `summaryToken` | (선택) 위클리 AI 요약을 맡는 PC만 |
| `importMcp` / `allowedTools` | (선택) 불러올 사내 MCP·도구를 바꿀 때만. 없으면 위 기본값 |

기록은 `~/.boardon/connector.log`.

## 위클리 AI 요약을 맡는 PC (시연 PC 한 대만)

1. 관리자가 Supabase SQL Editor에서 `dev/db/019_demo_connector.sql`을 실행하고, 결과의 token 값을 복사합니다.
2. 그 PC의 연결 프로그램 > 더 보기 > '위클리 요약 토큰…'에 붙여 넣습니다.
3. 기록에 `위클리 요약 처리: 켬`이 보이면 됩니다. 요약은 도구·MCP 없이 사이트가 넘긴 기록만으로 만듭니다.

## 문제가 생기면

| 보이는 것 | 할 일 |
|---|---|
| 연결 키가 맞지 않거나 폐기됐어요 | 사이트에서 키를 재발급하고 '연결 키·PC 이름 바꾸기…'로 바꿉니다 |
| Claude Code 로그인 필요 | 메뉴 'Claude Code 로그인…' |
| Claude Code를 찾지 못했어요 | 메뉴 'Claude Code 설치…'. 이미 있으면 (Windows) '더 보기 > Claude Code 위치 지정'에서 `%USERPROFILE%\.local\bin\claude.exe` |
| 자동 설치 실패(회사 네트워크 등) | 직접 설치 — Mac `curl -fsSL https://claude.ai/install.sh \| bash`, Windows PowerShell `irm https://claude.ai/install.ps1 \| iex` 뒤 '다시 연결' |
| (Windows) 설치 뒤 터미널에서 `claude`가 안 됨 | 열려 있던 창은 옛 경로를 씁니다. PowerShell을 새로 엽니다 |
| (Mac) '문서 폴더 접근' 창 | 메일 MCP가 문서 폴더에 있어 처음 한 번 뜰 수 있습니다. '허용' |
| AI 창 답에 '사용 한도에 닿았어요' | 구독 한도입니다. 잠시 뒤 다시 보냅니다 |

### 시험용으로 CLI만 지우기 (Windows)

Claude 데스크톱 앱이 같이 쓰는 `%USERPROFILE%\.claude` 폴더는 지우지 않습니다.

```powershell
Remove-Item "$env:USERPROFILE\.local\bin\claude.exe" -Force
Remove-Item "$env:USERPROFILE\.local\share\claude" -Recurse -Force
Remove-Item "$env:USERPROFILE\.claude\.credentials.json" -Force
$bin = "$env:USERPROFILE\.local\bin"; $u = (([Environment]::GetEnvironmentVariable('Path','User') -split ';') | Where-Object { $_ -and $_ -ne $bin }) -join ';'; [Environment]::SetEnvironmentVariable('Path', $u, 'User')
```

## 받기 파일 만들기 (개발)

```bash
cd dev/connector/mac && ./build.sh && ./make-dmg.sh   # → web/downloads/boardon-connector-mac.dmg
# Windows: 'BoardOn Connector' 폴더에 BoardOnConnector.ps1(UTF-8 BOM)·BoardOn Connector.vbs를 넣어 zip
```

연결 프로그램을 바꿔 내보낼 때는 세 곳(main.swift APP_VERSION·Info.plist, BoardOnConnector.ps1 $VERSION, boardon-connector.mjs VERSION)의 버전을 올리고 `web/downloads/version.json`의 latest·min도 같이 올립니다(최신이 아니면 무조건 업데이트 — 2026-12-11 결정).

Mac 앱은 임시 서명이라 처음 열 때 '그래도 열기'가 필요합니다. Windows는 Windows PowerShell 5.1 기준입니다.

## 터미널용(Node) — 개발·점검

```bash
node boardon-connector.mjs --check   # 로그인·연결 키 확인
node boardon-connector.mjs           # 켜기(Ctrl+C로 끄기)
```

설정은 앱과 같은 `~/.boardon/connector.json`을 씁니다. 사내 MCP는 불러오지 않습니다(`allowedTools` 기본 `mcp__boardon`).
