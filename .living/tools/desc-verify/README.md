# `desc-verify` — 흐름 B 기획 원본(`.desc.md`) 검증기

> **호출**(2026-10-04, `living-init`): 이 도구는 통합 명령으로 부른다 — 프로젝트에서는 `.living/bin/living <도구> … --expect <하네스 버전>`(초기화가 놓는 프로젝트 고정 사본), 제품 저장소에서는 `node tools/living/bin/living.js <도구> …`. 아래 예의 `living`은 그 경로다. 변경 명령은 공통 관문을 거치며 `binding apply`·빌드는 작업 토큰(`--work`)과 체크포인트가 전제다(`tools/living/README.md`).

흐름 B(퍼블 우선, 계약 §4A-6)의 기획 원본 `기획섹션/{page}.desc.md` 폴더를 검사하고, `binding verify --ids`에 넘길 식별자 목록과 §4B-3 내보내기 JSON을 만든다. **`binding apply --check 2=`에 넘기는 명령**이다(§4-8 검증기 4분할 ②). 명령·출력 형식·종료 코드·`--quiet`·`--help`는 `spec-verify`와 같다.

- Node 20+. 의존성은 `yaml`·`marked`(`export` 전용)뿐 — `cd tools/desc-verify && npm install`.
- 다른 도구(`spec-verify`·`pub-common`·`binding`)의 모듈을 import하지 않는다. 바인딩은 CLI로만 부르고, 제목 정규화는 계약 규칙대로 복제한다(`test/desc-verify.test.js`가 `spec-verify` CLI의 결과와 같은 입력 표로 동일성을 고정).
- 폴더를 고치지 않는다. `.desc.md`가 아닌 파일은 무시한다.

## 명령

| 명령 | 역할 |
|---|---|
| `ids <dir>` | 식별자 목록(JSON): `screens` = front-matter `screenId`, `markers` = 헤딩 번호, `states`/`overlays` = front-matter 목록(있으면) ∪ 본문 태그(`default` 제외) |
| `check <dir>` | 문법 검사(아래) |
| `check <dir> --binding <b> --operation <id>` | **apply용**: 위 검사 + `binding verify --room 2 --ids … --operation …`(4분류) + 마커 제목 대조. 결과 `mode: "apply"` |
| `check <dir> --binding <b>` | **빌드용**: 위 검사 + `binding verify --room 2 --ids …`(pending 잔존 시 실패, `apply`된 이벤트만) + `apply`된 마커의 제목 대조. 결과 `mode: "build"` |
| `export <dir> [--out <json>]` | §4B-3 `{ order, screens }` — `check`를 먼저 돌려 실패하면 내보내지 않는다(종료 1). `--out`이면 내보내기 JSON은 파일로, 표준 출력은 요약 `{ ok, dir, out, sourceHash }`. `pub-build --desc-dir`이 부른다 |

| 옵션 | 뜻 |
|---|---|
| `--binding <dir>` | `binding/` 경로 |
| `--scope <prefix,…>` | 퍼블 범위(§4-3·§4-7-8, 2026-09-28) — 화면 ID 접두어 콤마 목록. `binding verify --scope`로 넘기고 **제목 대조도 범위 안 화면으로 제한**한다(결과 JSON에 `scope`). 공용 `binding/`에 접두어가 둘 이상이면 필요 — `pub-build --desc-dir`은 퍼블 종류 `structure.yml` `screenPrefixes`를 넘긴다. 문법 위반·빈 목록·빈 항목·중복은 인자 오류, `--binding` 없이·`export`에는 쓸 수 없다 |
| `--operation <id>` | apply용 검증의 작업. `--binding` 없이 주면 오류. `apply`가 넘기는 `BINDING_OPERATION_ID` 환경 변수로 대신하지 않는다 |
| `--room N` | 기본 2(기획섹션) |
| `--binding-cli <path>` | 바인딩 CLI 경로(기본 `tools/binding/bin/binding.js`) |
| `--out <json>` | `export` 전용 |
| `--quiet` | 경고를 stderr로 내지 않는다 |

종료 코드: 통과 0, 실패 1. 경고는 종료 코드에 영향을 주지 않는다.

## `.desc.md` 문법 (§4A-6 4번, 2026-09-27)

```markdown
---
screenId: HVM-MO-01-00      # 필수, §4-3 문법
page: login.html            # 필수, 파일명과 대응(login.desc.md ↔ login.html)
name: 로그인                 # 선택(리뷰 문서 화면목록 표시)
path: /login                # 선택
group: 회원                  # 선택
states:                     # 선택(2026-09-27) — 태그 없는 상태(시나리오만)도 등록할 수 있다
  - error                   #   문자열 id, 또는
  - {id: locked, label: "잠금 상태"}  #   {id, label}(label은 리뷰 문서 표시용)
overlays:                   # 선택, 형식은 같다
  - HVM-MO-01-00--find-id
---

## 화면 정보
## 요소 설명
### [1] 이메일 입력
본문(다음 ### 또는 ## 전까지)
### [2] 비밀번호 입력 (state: default, error)
### [5] 아이디 찾기 제목 (overlay: HVM-MO-01-00--find-id)
## 정책
## 인터랙션/케이스
## 히스토리
```

## 검사 항목(`check`)

| 규칙 | 내용 |
|---|---|
| `front-matter` | YAML front-matter 존재·매핑, 필수 키 `screenId`·`page`, 선택 키 `name`·`path`·`group`은 문자열 |
| `screen-id` | `screenId`가 §4-3 문법(`^[A-Za-z0-9]+-[A-Za-z0-9]+-\d{2,}-00$`), 폴더 안 유일 |
| `page` | `page` = 파일명에서 `.desc.md`를 `.html`로 바꾼 것 |
| `section` | `## 화면 정보` → `## 요소 설명` → `## 정책` → `## 인터랙션/케이스` → `## 히스토리` 다섯 절이 이 순서로(내용은 비어도 된다), 중복·알 수 없는 `##` 절 없음. 코드 블록 안의 `##`·`###`는 제목이 아니다 |
| `screen-info` | (2026-11-06, `flow-b-pilot` — 저녁 정정으로 넷) `## 화면 정보`의 선택 목록 줄 `- 핵심 기능: …`·`- 접근 권한: …`·`- 상태 정보: …`·`- 연결 화면: <화면 ID, …>`(줄 머리 들여쓰기 0~3칸). 값이 빈 줄·같은 줄 두 번은 실패. `- 연결 화면:`은 쉼표로 나눈 각 항목이 화면 ID 문법(§4-3)인지만 본다(실재는 보지 않는다 — 다른 퍼블 종류의 화면일 수 있다 — 빈 항목·이름은 실패). 자유 문단은 보지 않는다. 코드 블록 안은 제외 |
| `history` | (2026-11-06) `## 히스토리`가 표면 흐름 A `ls-hist-table`과 같은 네 열 `\| 일자 \| 버전 \| 내용 \| 작성자 \|` — 표의 모든 줄(머리·구분·행)이 네 칸인지만 본다(`\|`는 칸 나눔 아님). 비어 있으면 표 없이 비워 둔다(통과). 열 이름·값 형식은 보지 않는다 |
| `marker` | 요소 설명 절의 `###`가 계약 정규식 `^### \[(\d+)\] (.+?)(?: \(state: ([^)]+)\))?(?: \(overlay: ([^)]+)\))?$`에 맞음, 태그 순서(state 다음 overlay), 번호 파일당 유일, 요소명 비어 있지 않음 |
| `front-matter` (계속) | `states`/`overlays` 목록은 배열이어야 하고 항목은 문자열 id 또는 `{id, label}`, id는 §4-3 문법(overlays) 또는 영문 소문자 케밥(states), 예약어 `default` 금지, 목록 안에서 중복 금지 |
| `temp-id` | 잠정 번호(`temp-`) 잔존 없음(front-matter·헤딩) |
| `tag` | `(state:)`는 콤마 목록·각 항목 영문 소문자 케밥·빈 항목·중복 없음, `(overlay:)`는 `{pageId}--{feature}` 형식, 오버레이 항목에는 상태 태그를 붙이지 않는다(§4A-5). front-matter `states`/`overlays` 목록이 있으면 본문 태그가 전부 그 목록 안에 있어야 한다(없는 것은 "목록에 없는 상태/오버레이") |
| `file` | 폴더에 `*.desc.md`가 하나 이상 |

`(state: default)` 단독이 상태 섹션 없는 화면에서만 허용되는지는 퍼블 페이지를 모르므로 검사하지 않는다(경고도 없음).

## 바인딩 대조(`--binding`)

- **마커 제목 대조**(§4-8, `spec-verify`와 같은 정의): 대상 = 현재 작업 이벤트 집합(apply용) ∪ 2번 섹션이 이미 `apply`한 marker `issue`·`relabel`, 기대값 = 대상 중 로그상 마지막 값(`issue.payload.title` | `relabel.payload.newTitle`), 결번·삭제된 화면은 건너뛴다. 불일치는 `title 미반영: {screenId}/{n} 산출물 "…" ≠ 레지스트리 "…"`.
- **바인딩 상태 일관성**(§4-8 ①, `pub-verify`와 같은 방식): 제목 대조에 쓴 `registry.json`·로그와 `binding verify` 결과의 `revision`/`hash`를 대조한다 — 읽지 못함·값 없음은 "레지스트리 상태를 대조할 수 없다 — 확인·복구 후 재시도", 다르면 "검증 중 레지스트리가 바뀌었다 — 재시도", 로그 길이 ≠ revision도 재시도. 대조를 통과한 값만 결과 `bindingRevision`·`bindingHash`에 싣는다.

## 원본 해시 `sourceHash` (2026-09-27)

`check`(성공·실패 모두)와 `export --out` 요약에 싣는다: 폴더의 `*.desc.md`를 파일명 정렬해 각 파일 내용(바이트)의 SHA-256(hex)을 이어 붙인 문자열의 SHA-256(`sha256:…`). `.desc.md`가 아닌 파일은 무관. `pub-build --desc-dir`이 `check`와 `export`의 값을 대조해 다르면 "검증 중 원본이 바뀌었다 — 재시도"로 멈춘다.

## 내보내기(`export`, §4B-3)

- `order` = 파일명 정렬, `screen.name`/`path` = front-matter(없으면 `null`).
- `info`·`policy`·`cases`·`history` = 각 절 Markdown을 `marked`로 변환한 HTML(비면 `""`).
- `screen.infoItems`(2026-11-06 저녁, `flow-b-pilot` 정정) = `## 화면 정보`의 목록 줄을 따로 뺀 구조화 필드 `{ features, access, stateInfo, links, text }` — `features`(핵심 기능)·`access`(접근 권한)·`stateInfo`(상태 정보)는 줄 값의 인라인 HTML(`marked.parseInline`, 줄이 없으면 `null`), `links`(연결 화면)는 화면 ID 배열(없으면 `[]`), `text`는 네 줄을 뺀 나머지의 HTML. `pub-build` 리뷰 문서가 이것으로 흐름 A와 같은 화면 정보 표를 그린다. `info`는 그대로 **절 전체**(인계본 HANDOFF 인수 기준·변경 비교가 쓴다).
- `markers[n]` = `{ title(정규화), body(헤딩 아래 Markdown → HTML), state, overlay }` — `state`는 태그의 콤마 목록을 **공백 구분**으로(`default, error` → `"default error"`, HTML `data-state`와 같은 표기), 없으면 `null`.
- `screens[screenId].states`/`.overlays` = `[{id, label}]`(2026-09-27) — front-matter 목록 ∪ 본문 태그(`default` 제외), 라벨은 목록에서(태그 전용 항목은 `null`). `pub-build`의 리뷰 문서 화면목록이 라벨이 있으면 그것을, 없으면 id를 보여준다.
- 변환 결과에 `<script>`·`<iframe>`·`on*` 이벤트 속성·`javascript:` URL이 있으면 `[unsafe]`로 실패하고 내보내지 않는다(`marked`는 원시 HTML을 그대로 통과시킨다).

## 바인딩 절차에서 쓰는 법(흐름 B 이중 반영, §4A-6 5번)

```sh
living binding apply <operationId> \
  --check 2="living desc-verify check 기획섹션 --binding binding --operation <operationId> --quiet --expect 1.0" \
  --check 3="living pub-verify check PUBLISH/front --binding binding --operation <operationId> --quiet --expect 1.0" --expect 1.0 --work <토큰>
```

리뷰 문서·최종 퍼블리싱 파일은 `pub-build --desc-dir 기획섹션 --room2-version …`(내부에서 `desc-verify export`를 CLI로 부른다).

## 테스트

```sh
cd tools/desc-verify && npm test
```

파서(정규식 경계 — 공백·콤마 목록·태그 순서 뒤바뀜·코드 블록), `ids`, `check` 실패(필수 키·문법·temp-·page 불일치·중복·절 누락·순서·알 수 없는 절·헤딩 형식·번호 중복·태그), `export`(HTML 변환·`state` 표기·위험 마크업 실패), 제목 정규화 동일성(`spec-verify` CLI), 바인딩 두 형태·제목 대조·상태 일관성(바인딩 CLI 호출). 흐름 B 실제 체인과 빌드 교차 검증은 `tools/pub-build/test/flow-b.test.js`에 있다(이 도구의 `test/fixture.js`를 쓴다).
