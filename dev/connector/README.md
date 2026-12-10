# 보드온 연결 프로그램 — 준비 안내

사이트 안 AI 창에 쓴 말을 **내 PC의 Claude Code(본인 계정)** 가 처리하게 해 주는 작은 프로그램입니다.
내 PC가 사이트에 접속해 본인 요청만 가져가고, 사이트가 PC로 접속하지 않습니다.
대화 내용은 사이트에 남지 않습니다(전달 즉시 삭제). Claude Code도 대화를 저장하지 않게 실행합니다.

> 시연용(2026-12-10). 구독 계정 Claude Code로 실행합니다 — 팀원 실사용으로 넓히기 전에 팀 계정이나 API 키로 바꿉니다.

## 한 번만 하는 준비

1. **Claude Code 설치·로그인** — 터미널에서 `claude`를 실행해 본인 계정으로 로그인합니다.
   확인: `claude auth status` 에서 `loggedIn: true`.
2. **Node.js 18 이상** — `node --version` 으로 확인합니다.
3. **보드온 연결 키 발급** — 사이트 > AI 연동 > 발급. 키는 발급 직후 한 번만 보이니 바로 복사합니다.
   (보드온 MCP는 이 프로그램이 이 키로 직접 붙입니다. AI 창만 쓸 거라면 Claude Code에 따로 등록하지 않아도 됩니다.)
4. **설정 파일 만들기** — `connector.example.json`을 `~/.boardon/connector.json`으로 복사하고 고칩니다.
   - `key`: 3에서 복사한 연결 키
   - `pcName`: 사이트 AI 창에 보일 PC 이름
   - `allowedTools`: Claude Code가 쓸 수 있는 도구 목록(아래)
5. **확인** — `node boardon-connector.mjs --check`
   `✓ Claude Code 로그인됨`, `✓ 사이트 연결·연결 키 확인됨` 이 나오면 준비 끝입니다.

## 쓸 때

```bash
node boardon-connector.mjs
```

켜 둔 동안 사이트 어느 화면에서든 AI 창을 열어 쓸 수 있습니다. 끄면(Ctrl+C) AI 창에 '연결 안 됨'이 보입니다.

## 위클리 AI 요약을 맡는 PC (시연 PC 한 대만)

팀·본부 위클리와 전사 정리의 'AI 요약'은 이 연결 프로그램이 처리합니다. 요약을 맡을 PC 한 대에만 설정합니다.

1. 관리자가 Supabase SQL Editor에서 `dev/db/019_demo_connector.sql`을 실행하고, 결과의 token 값을 복사합니다.
2. 그 PC의 `~/.boardon/connector.json`에 `"summaryToken": "<복사한 값>"`을 더하고 연결 프로그램을 다시 켭니다.
3. 시작 줄에 `위클리 요약 처리: 켬`이 보이면 됩니다. 요약은 도구·MCP 없이 사이트가 넘긴 기록만으로 만듭니다.

## 허용 도구(allowedTools)

- Claude Code의 기본 도구(파일 읽기·쓰기, 명령 실행, 웹 가져오기 등)는 **모두 끈 채** 실행합니다.
- `allowedTools`에 적은 **MCP 도구만** 쓸 수 있고, 나머지는 묻지 않고 거절합니다. '전부 허용'으로는 실행하지 않습니다.
- 기본값은 `mcp__boardon`(보드온 MCP 전체)뿐입니다.
- 메일·Jira·위키를 불러오려면, 그 로컬 MCP를 Claude Code에 먼저 연결해 두고(지금 쓰는 그대로) **조회 도구만** 하나씩 더합니다.
  서버 전체(`mcp__서버`)를 넣으면 보내기·수정 도구까지 열리니 넣지 않습니다.

예 — 네이버웍스 메일·Jira 조회만 더할 때(서버·도구 이름은 각자 Claude Code에 등록한 이름에 맞춥니다):

```json
"allowedTools": [
  "mcp__boardon",
  "mcp__naverworks-mail__list_mails",
  "mcp__naverworks-mail__get_mail",
  "mcp__mcp-atlassian-jira__jira_search",
  "mcp__mcp-atlassian-jira__jira_get_issue"
]
```

등록한 MCP 서버·도구 이름은 Claude Code에서 `/mcp` 로 볼 수 있습니다.

## 문제가 생기면

| 보이는 것 | 할 일 |
|---|---|
| `연결 키가 맞지 않거나 폐기됐어요` | 사이트 > AI 연동에서 키를 재발급하고 설정의 `key`를 바꿉니다 |
| `Claude Code 로그인 안 됨` | 터미널에서 `claude` 로 다시 로그인합니다 |
| `Claude Code를 찾지 못했어요` | 설정의 `claudePath`에 claude 전체 경로(`which claude`)를 넣습니다 |
| AI 창 답에 `사용 한도에 닿았어요` | 구독 한도입니다. 잠시 뒤 다시 보냅니다 |
