# `pub-common` — 퍼블리싱섹션 채널 폴더 공통 파서

> **호출**(2026-10-04, `living-init`): 이 도구는 통합 명령으로 부른다 — 프로젝트에서는 `.living/bin/living <도구> … --expect <하네스 버전>`(초기화가 놓는 프로젝트 고정 사본), 제품 저장소에서는 `node tools/living/bin/living.js <도구> …`. 아래 예의 `living`은 그 경로다. 변경 명령은 공통 관문을 거치며 `binding apply`·빌드는 작업 토큰(`--work`)과 체크포인트가 전제다(`tools/living/README.md`).

`pub-verify`·`pub-build`가 **상대경로로 import**하는 라이브러리다. CLI는 없다. 계약 §4-1(폴더 구조)·§4-4(허용 흔적)·§4-5(`spec/`)·§4-6(데모 표시).

- Node 20+. **의존성 소유자**: `node-html-parser`·`yaml`은 이 패키지의 `package.json`이 소유한다. `pub-verify`·`pub-build`는 자체 `dependencies`가 없고 여기서 해결한다(`YAML`은 `lib/channel.js`가 재수출).
- 설치: `cd tools/pub-common && npm install` (세 도구 모두 이것 하나로 동작한다)
- 파일을 고치지 않는다.

## `lib/channel.js`

| 함수 | 역할 |
|---|---|
| `loadChannel(dir)` | 채널 폴더 → 모델 `{ dir, files, structure, pages, maps, failures }`. 페이지 = 채널 루트의 `*.html`(하위 폴더 HTML은 페이지가 아님). 페이지마다 `<body>`의 `data-screen-id`, 모든 `data-screen-id` 위치, `data-m` 요소, `<link rel=stylesheet>`·`<script src>` 순서, `href`·`src` 참조, 요소 `id`. `spec/structure.yml`·`spec/*.map.yml`을 YAML로 읽는다 |
| `checkStructure(structure)` | `structure.yml` 최소 스키마: 필수 `channel`·`css`·`js`, 선택 `pageCss`·`pageJs`·`previewPages`·`cacheBusting(query\|none)`·`screenPrefixes`(채널 범위 — 비어 있지 않은 접두어 목록, 2026-09-28). 그 외 키는 무시 |
| `screenPrefixesOf(structure)` | 올바른 `screenPrefixes` 목록이면 배열, 없거나 틀리면 `null`. 화면 페이지 접두어가 목록 밖이면 `checkStructureAndMaps`가 `[structure]` 실패 |
| `lib/scope.js` | 채널 범위 접두어 문법(`PREFIX_RE` — 계약 §4-3 리터럴, spec-verify·desc-verify에 복제), `prefixOf`, `listProblems`, `sameScope`. `verifyWithBinding(ids, { scope })`는 `--scope`로 넘긴다 |
| `checkStructureAndMaps(model)` | 미리보기 페이지(`previewPages`)에 `data-screen-id`·`data-m`·`map.yml` 금지 / 화면 페이지는 `<body data-screen-id>`와 `map.yml`이 **둘 다** / `data-screen-id`는 `<body>`에만 한 곳 / 화면 ID 유일 / `map.yml` ↔ 페이지 1:1 / `map.yml`의 `screenId`·`page` 일치, `markers` ↔ `data-m` 양방향, 마커 셀렉터가 **정확히 그 번호의 `data-m` 요소 하나**(§4-8 `target` 규칙), `overlays` 셀렉터 실재·`{pageId}--{feature}` 형식, `states.*.apply` 어휘·셀렉터 실재(`call`은 검사 안 함) |
| `parseScenarioLine(line)` | `show\|hide\|addClass\|removeClass\|setValue\|click\|call` 한 줄 → `{verb, args}`(`call`은 `{verb, args:[원문], call:{path, params}}`). 인자는 `"…"`/`'…'` 또는 공백 없는 토큰. `call <함수 경로>(<단순 값 인자>, …)` — 함수 경로는 점으로 이은 식별자(`showLocked`·`app.ui.open`), 인자는 문자열(`"…"`·`'…'`)·숫자·`true`·`false`·`null`만(인자 없음 허용). 계산·식별자 인자·여러 문장·괄호 없음·배열·객체·화살표는 빌드 전에 거부된다 — **플랫폼은 문자열을 실행하지 않는다**(§4-5 직접 호출 형태만, 2026-10-28) — `parseCall(rest)`·`CALL_FORM_ERROR`. 리뷰 화면의 브라우저용 사본(`pub-build/lib/review/logic.js`)과 같은 규칙(같은 표 시험) |
| `specTraces(root, file)` | §4-4 금지 흔적: `data-spec-*`, `data-state-*`, `data-goto(-*)`, `data-open-overlay`, `ls-` 접두어 클래스, `#spec-layer`, `<meta name="living-spec-*">` |
| `collectNotes(model)` | `DEMO:`/`TBD:`/`CHG v{버전}:` 주석 수집 — HTML `<!-- -->`, 인라인 `<script>`/`<style>` 안 주석, CSS `/* */`, JS `/* */`·`//`. 문자열 리터럴 안의 주석 모양은 제외. `{kind, file, line, text, demo, replace}` · 변경 주석(2026-10-29)은 `{kind: 'CHG', file, line, text, version}`(`version`은 앞 v를 뗀 값, `CHG` 뒤에 `v{버전}:`이 없으면 null) |
| `loadOrder(page)` | 페이지의 `resources/css/`·`resources/js/` 기준 로드 목록(쿼리 제거) |
| `localTarget(ref, from)` | 참조 → 채널 기준 경로. 외부 URL·`#`·`javascript:`·`mailto:` 등은 `null` |

규칙 위반은 `[규칙] 메시지` 문자열이다(`spec-verify`와 같은 형식).

## `lib/refs.js` — 로컬 참조 수집기·경로 봉쇄(§4-8, 2026-09-27)

`pub-verify`와 `pub-build --inline`이 **같은 수집기**를 쓴다(두 방어선). `pub-verify/lib`·`pub-build/lib`는 `localTarget`을 직접 부르지 않는다.

| 함수 | 역할 |
|---|---|
| `collectLocalRefs(source, channelDir, {followCss})` | 페이지(`{file, html, root?}`)·CSS 파일(`{file}`)·CSS 조각(`{file, css}`)의 로컬 참조 → `{ kind: 'link'|'resource', tag, attr, value, target, from, line }`. 대상 목록은 `pub-verify` README "로컬 참조의 분류와 경로 봉쇄" |
| `resolveInside(channelDir, target)` | `{ ok, abs, exists, real?, reason: 'outside'|'symlink-outside' }` — `..` 이탈·루트 절대 경로·외부로 향하는 심볼릭 링크 거부 |
| `cssRefs(css)` | `@import`(세 형식)·`url()` 위치(주석 제외) |
| `srcsetCandidates(value)`·`srcsetUrls(value)` | HTML 표준 방식 srcset 후보 파싱(`data:` 안의 쉼표 보존) |
| `targetOf(value, from)`·`isLocalRef(value)` | 수집기와 같은 경로 해석 |
| `RESOURCE_ATTRS`·`SRCSET_TAGS`·`LINK_TAGS` | 속성 표(인라인 재작성기도 이 표를 쓴다) |

## `lib/element-number.js`·`lib/element-agent.js` — 요소 번호와 요소 응답 스크립트(계약 §4-10 "요소 연결"·§4-11 "요소 연결 메시지", 2026-11-18)

내보낸 **리뷰용 문서**에만 넣는다 — `living export spec`의 기획서 사본(`numberSpec`)과 퍼블 리뷰 문서의 화면 페이지(`numberPage`, 바깥 틀에는 `reviewAgentScript`). 작업 원본·인계본에는 넣지 않는다. 두 도구가 이 한 구현을 쓴다(기술 검증 `platform/spike/element-anchor/lib/`에서 옮김).

- **번호 `ls-e1`**(`numberHtml`): 원문 시작 태그 순서(1부터)로 ` data-ls-e="N"`을 태그 이름 바로 뒤에 끼우고 다른 글자는 바꾸지 않는다(다시 직렬화하지 않는다). `<body>` 앞 머리, html·head·body·meta·link·script·style·title·base·noscript·template와 template 안·raw text는 매기지 않는다. 같은 원문이면 같은 결과. 규칙을 바꾸면 방식 이름을 바꾼다.
- **가드**(번호 붙인 문서마다 `<meta charset>` 바로 뒤 — 없으면 `<head>`·`<html>`·doctype 뒤): 번호마다 처음 들어온 요소를 기억해 복제본(같은 번호가 나중에 또 들어옴)을 가려낸다. 댓글 쓰기 모드면 창의 capture 단계 맨 앞에서 사람의 누름(`isTrusted` — 뷰어 시나리오의 클릭은 그대로)을 막고 에이전트에 알린다. 모드는 같은 창이나 같은 출처 부모의 에이전트에게 묻는다(퍼블 화면 페이지를 다시 불러와도 유지).
- **에이전트**(기획서 본문 끝, 퍼블 바깥 틀 본문 끝): 주소에 `ls_platform_origin`·`ls_nonce`가 있고 부모 창이 있을 때만 켜진다. 수신은 origin·source·nonce·모양을 모두 확인. 열리자마자 `ls:elements {elementScheme:"ls-e1", elements:[]}`(지원 알림). `ls:comment-mode {on}` → 적용 뒤 `ls:comment-mode-ack {on}`, 켜진 동안 화면 내용 안(기획서 `article[data-screen-id]`·퍼블 화면 페이지)과 마커 배지의 누름을 막고 `ls:pick {point, element:{n,fp,label}|null, reason?}`(`reason` ∈ no-unit·script-made·script-made-inside·cloned·duplicate) — 화면목록·헤더·디스크립션은 막지 않고 휠·키보드 스크롤도 막지 않는다. `ls:watch {screenId, elements:[{n,fp}]}`(`screenId` 필수·화면 ID 문법, 상한 200 — 없거나 넘거나 모양이 틀리면 무시) → 곧바로, 그 뒤 스크롤·크기·문서 변화 때 `ls:elements {elementScheme, screenId, elements:[{n,status,rect?,visible?}]}`(`screenId` = 지켜보기의 화면, 지원 알림에는 없다)(`status` ∈ shown·changed·not-rendered·absent·duplicate, `rect`는 문서 창 좌표, `visible`은 스크롤 상자·창에 잘리지 않고 보이는 부분이 있는가). 지켜보기의 `screenId` 화면이 **지금 보일 때만** 찾는다 — 아니면 모두 `not-rendered`이고, 그 화면이 보이게 되면 그때부터 찾는다(지켜보기 유지, 계약 §4-11 2026-11-18 정정 `element-anchor-doc-fix` — 퍼블은 번호가 화면 페이지마다 1부터라 다른 화면의 같은 번호를 잡지 않는다). 기획서는 요소가 그 화면 `article[data-screen-id]` 안에 있어야 찾은 것이다(아니면 `absent`). `ls:goto`의 `element`는 뷰어가 진입한 뒤(퍼블은 `__lsReview.idle()`을 기다림) 그 요소가 보이게 안쪽 스크롤 상자·창 순서로 이 문서 안에서만 스크롤한다.
- `stripAnchors(html)` — 번호 속성과 두 스크립트를 걷어낸다(시험: 걷어내면 원본과 같다). `isNumbered(html)`.
- 시험: `test/element-number.test.js`(규칙·검증 구현과 같은 결과·끼우는 자리·걷어내기·스크립트 문법). 브라우저 동작은 `tools/pub-build/test/element-anchor.test.js`.

## `lib/binding.js`

`verifyWithBinding(ids, {dir, room=3, operation?, cli?})` — 식별자 목록을 임시 파일로 써서 `binding verify --room N --ids <file> [--operation <id>]`을 **CLI로** 호출한다(`spec-verify`의 `lib/binding.js`와 같은 방식, 바인딩 모듈 import 없음).

## 테스트

```sh
cd tools/pub-common && npm test
```

`test/fixture.js`(임시 채널 폴더 생성 — 화면 2개·미리보기 1개·`resources/`·`spec/`·DEMO/TBD 주석)와 `test/binding-fixture.js`(바인딩 CLI로 식별자 등록)는 `pub-verify`·`pub-build` 테스트도 같이 쓴다.
