# `spec-verify` — 기획섹션 기획서 검증기

> **호출**(2026-10-04, `living-init`): 이 도구는 통합 명령으로 부른다 — 프로젝트에서는 `.living/bin/living <도구> … --expect <하네스 버전>`(초기화가 놓는 프로젝트 고정 사본), 제품 저장소에서는 `node tools/living/bin/living.js <도구> …`. 아래 예의 `living`은 그 경로다. 변경 명령은 공통 관문을 거치며 `binding apply`·빌드는 작업 토큰(`--work`)과 체크포인트가 전제다(`tools/living/README.md`).

기획서 HTML 하나를 입력으로 받아 ① 문서 내부 규칙(계약 §4A-2, §4A-5, §4-8)을 검사하고
② `binding verify --ids`에 넘길 식별자 목록을 뽑는다. `binding apply --check`에 그대로 쓰는 명령이다.

- Node 20+ / 직접 의존성 하나: `node-html-parser` (설치: `cd tools/spec-verify && npm install`)
- 문서를 고치지 않는다 — 읽고 검사만 한다.

## 명령

| 명령 | 역할 |
|---|---|
| `ids <spec.html>` | 식별자 목록을 `binding verify --ids` 입력 형식(JSON)으로 표준 출력 |
| `check <spec.html>` | 문서 내부 규칙 검사. 실패 목록을 출력하고 비0 종료 |
| `check <spec.html> --binding <dir> --operation <operationId>` | **apply용**: 위 검사 + `binding verify --room 2 --ids … --operation …` 호출 + 마커 제목(`issue`·`relabel`) 대조, 결과를 합산. `binding apply --check`에 넘기는 형태. 결과 `mode: "apply"` |
| `export <spec.html> [--out <json>]` | **디스크립션 내보내기**(§4B-3) — `check`를 먼저 돌려 실패하면 내보내지 않는다(종료 코드 1). 출력 `{ order, screens }`, `--out`이 없으면 표준 출력. `pub-build --desc` 입력 |
| `check <spec.html> --binding <dir>` | **빌드용**: 위 검사 + `binding verify --room 2 --ids …`(`--operation` 없음 — pending manifest가 남아 있으면 실패, 4분류는 `apply`된 이벤트만) + `apply`된 마커의 제목 대조. 결과 `mode: "build"` |

| 옵션 | 뜻 |
|---|---|
| `--binding <dir>` | 프로젝트의 `binding/` 경로. 주면 바인딩 레지스트리 대조(§4-8 4분류)와 마커 제목 대조까지 한다. `--operation`이 있으면 apply용, 없으면 빌드용 |
| `--scope <prefix,…>` | 퍼블 범위(§4-3·§4-7-8, 2026-09-28) — 화면 ID 접두어 콤마 목록. `binding verify --scope`로 넘기고 **제목 대조도 범위 안 화면으로 제한**한다(결과 JSON에 `scope`). 공용 `binding/`에 접두어가 둘 이상이면 필요(없으면 바인딩이 "`--scope` 필요"로 실패). 문법 위반·빈 목록·빈 항목·중복은 인자 오류, `--binding` 없이·`export`에는 쓸 수 없다 |
| `--operation <operationId>` | 지금 `apply`하려는 작업. `binding verify`에 그대로 넘긴다. `--binding` 없이 주면 오류. `apply`가 넘기는 `BINDING_OPERATION_ID` 환경 변수로 대신하지 않는다 |
| `--room N` | `binding verify`에 넘길 방 번호 (기본 2 = 기획섹션) |
| `--binding-cli <path>` | 바인딩 CLI 경로 (기본 `tools/binding/bin/binding.js`) |
| `--quiet` | 경고를 표준 에러로 출력하지 않는다 |

종료 코드: 통과 0, 실패 1. **경고는 종료 코드에 영향을 주지 않는다.**

## 검사 항목

| 규칙 | 내용 |
|---|---|
| `screen-id` | `data-screen-id`는 `<article>`에만, 문서 전체 유일, `AA-BB-11-00` 형식(마지막 자리 `00`), 값에 `:` 없음, `temp-` 없음 |
| `section` | 페이지마다 기본 `<section>` 정확히 하나, `data-state` 값 유일, `data-state="default"` 금지 |
| `marker` | `data-m`은 한 섹션(·오버레이) 안에서 유일, 잠정 ID 없음, 페이지 단위 합집합이 `.ls-desc-item[data-m]`과 1:1, **상태 목록·오버레이 태그가 실제 배치와 정확히 일치**, 같은 번호가 섹션과 오버레이에 겹치지 않음 |
| `overlay` | `data-overlay-id`는 `{pageId}--{feature}` 형식·문서 전체 유일·`ls-overlays` 영역 안, 모든 `data-open-overlay`·`data-close-overlay`가 같은 페이지의 오버레이를 가리킴, 인라인 `onclick`으로 오버레이를 여닫지 않음 |
| `goto` | `data-goto`가 존재하는 페이지를, `data-goto-state`가 있으면 그 조합의 섹션을 가리킴. `data-goto-state="default"` 금지 |
| `desc-panel` | `.ls-desc-panel[data-for-screen]`이 페이지마다 정확히 하나, 그 역도 성립 |
| `legacy` | `ls:setMode`·`demo-root`·`spec-layer`·`data-spec-only`·`data-spec-version`·`JSZip` 문자열이 없음 |
| `version` | 헤더 버전 태그(`.ls-tag`)와 `<meta name="living-spec-version">`이 일치 |
| `mobile-viewport` | `<meta name="ls-mobile-viewport">`가 있으면 `360x800` 같은 `WxH` 정수 형식 |
| `prose` (경고) | 목업 안 텍스트에 `※`·`TODO`·`(참고`·`정책:` 등 설명성 표현이 보이면 경고 |
| `marker` (경고) | 모든 섹션에 있는 공통 마커를 `data-state` 목록으로 다 나열한 경우(생략을 권장) |

마커 태그 판정 기준(§4A-5 디스크립션 필터). `data-state`는 **공백 구분 목록**이며 기본 섹션은 `default`로 센다.

- 마커가 실제로 존재하는 섹션 집합 = 항목의 `data-state` 목록이어야 한다 (`data-state="default error"` = 기본·오류 섹션에 있음)
- 기본 + 모든 상태에 있는 마커 → 항목에 `data-state` 없음(공통). 목록으로 다 적어도 통과하지만 경고가 붙는다
- 오버레이 안에만 있는 마커 → 항목에 `data-overlay="{overlayId}"`, 상태 태그는 붙이지 않는다(오버레이는 페이지 단위라 모든 상태에서 보인다)
- 같은 번호가 섹션과 오버레이 양쪽에 있으면 실패 — 마커는 요소 하나다

## 바인딩 대조 (`--binding [--operation]`, §4-8, 2026-09-24)

제목 대조는 **두 시점**에 돌린다. `apply` 직전(`--operation`)에는 현재 작업까지 보고, `apply`가 끝나 manifest가 사라진 뒤(빌드)에는 `--operation` 없이 `apply`된 마커만 본다 — 그래야 `apply` 후에 바뀐 HTML 제목도 잡힌다.

- **4분류**는 `binding verify --room N --ids <추출 목록> --operation <id>`가 판정한다: 그 작업 manifest가 존재·`registry_committed`/`source_applied`·요청 섹션 `apply` 사전 정의·그 섹션 `pending`이어야 하고(아니면 실패), 현재 작업의 `issue`는 기획서에 존재·`delete`는 부재여야 한다. 다른 작업의 미반영 번호는 허용된다. 자기 pending manifest는 경고로만 보고된다.
- **마커 제목 대조**(`issue`·`relabel` 전부): 각 `.ls-desc-item`의 제목 = 항목 `<b>`의 텍스트 중 `.no`·`.ls-tagline` 자손을 뺀 것을 앞뒤 공백 제거·연속 공백 한 칸으로 정규화한 값. 이것을 바인딩의 마커 표시명과 **정확히** 비교하고, 다르면 실패 `title 미반영: {screenId}/{id} 산출물 "…" ≠ 레지스트리 "…"`.
  - 대상: 현재 작업 이벤트 집합(`binding verify` 출력의 `operation.events`)의 마커 `issue`·`relabel` + 이 섹션이 이미 `apply`한 마커 `issue`·`relabel`. 다른 작업의 미반영 이벤트는 허용한다. `payload.target`은 대조하지 않는다(`pub-verify` 몫).
  - 기대값: 그 마커의 대상 이벤트 중 로그상 마지막 것의 값(`issue`는 `payload.title`, `relabel`은 `newTitle`). 결번 처리된 마커·삭제된 화면은 건너뛴다.
  - 바인딩 로그·`registry.json`은 읽기만 한다.
- `relabel`(screen/state/overlay)·`change`는 검사하지 않고 경고도 내지 않는다 — `binding apply --confirm`(수동 확인 게이트)이 맡는다.
- **바인딩 상태 일관성**(§4-8 ①, 2026-09-27 — `pub-verify`와 같은 규칙): 제목 대조에 쓸 `registry.json`·로그를 한 번 읽어 `binding verify` 결과의 `revision`/`hash`와 대조한다. 읽지 못함·값 없음은 `[binding] 레지스트리 상태를 대조할 수 없다(…) — 레지스트리 확인·복구 후 재시도(§4-7-4)`, 다르면 `[binding] 검증 중 레지스트리가 바뀌었다(revision A → B, …) — 재시도`, 로그 길이 ≠ revision도 재시도. 대조를 통과한 값만 결과 JSON의 `bindingRevision`·`bindingHash`에 싣는다. 제목 대조는 그 같은 읽기를 쓴다.

## 디스크립션 내보내기 (`export`, §4B-3, 2026-09-27)

```sh
living spec-verify export 기획서_v0.7.0.html --out desc.json --expect 1.0
living build PUBLISH/front --version 1.2.0 --out dist --binding binding --desc desc.json --room2-version 0.7.0 --expect 1.0 --work <토큰>
```

```json
{ "order": ["SVC-WB-01-00", "SVC-WB-02-00"],
  "screens": { "SVC-WB-01-00": { "screen": { "name": "로그인", "path": "/login", "info": "<table…>" },
                                 "markers": { "1": { "title": "이메일 입력", "body": "<p>…</p>", "state": null, "overlay": null },
                                              "2": { "title": "비밀번호 입력", "body": "<p>…</p>", "state": "default error", "overlay": null } },
                                 "policy": "<ul…>", "cases": "<table…>", "history": "<ul…>" } } }
```

- `order` = `article` 문서 순서. `screen.name`/`path` = `data-spec-name`/`data-spec-path`(없으면 null).
- `info`·`policy`·`cases`·`history` = 그 화면 디스크립션 패널의 `<h3>화면 정보</h3>`·`<h3>정책</h3>`·`<h3>인터랙션/케이스</h3>`·`<h3>히스토리</h3>` 다음부터 다음 `<h3>`(또는 패널 끝)까지의 HTML(없으면 `""`).
- `markers[n]`: `title` = §4-8 제목 규칙(`.no`·`.ls-tagline` 제외·공백 정규화), `body` = 항목에서 `<b>` 제목 요소를 뺀 나머지 HTML, `state` = `data-state` 원문(공백 구분 목록 그대로, 없으면 null), `overlay` = `data-overlay`(없으면 null).
- 기획서 트리거 속성(`data-goto`·`data-goto-state`·`data-open-overlay`)은 제거하지 않는다 — 리뷰 문서 뷰어가 같은 딥링크 규칙으로 해석한다.
- `--out`은 `export` 전용이고, `export`는 바인딩 옵션(`--binding` 등)을 받지 않는다.

## 식별자 목록 형식

```json
{ "screens": ["SVC-WB-01-00"],
  "markers":  { "SVC-WB-01-00": ["1", "2"] },
  "states":   { "SVC-WB-01-00": ["error"] },
  "overlays": { "SVC-WB-01-00": ["SVC-WB-01-00--find-id"] } }
```

마커는 페이지 단위 합집합(모든 섹션 + 오버레이), 상태는 `section[data-state]`(예약어 `default` 제외)다.

## 바인딩 절차에서 쓰는 법

기획서를 확정 번호로 작성한 뒤(§4-7-6의 9단계), 소스↔레지스트리 검증으로 이 명령을 넘긴다.

```sh
living binding apply <operationId> \
  --check 2="living spec-verify check 프로젝트_spec_v0.1.0.html --binding binding --operation <operationId> --quiet --expect 1.0" --expect 1.0 --work <토큰>
```

## 테스트

```sh
cd tools/spec-verify && npm test
```

규칙별 통과/실패 샘플, 식별자 추출, CLI 종료 코드, `skills/living-spec/assets/template.html`이 `check`를 통과하는지,
그리고 **실제 체인**(`binding plan → commit → 기획서 반영 → binding apply --check 2="spec-verify check … --binding … --operation …"`)을
임시 프로젝트에서 돌린다 — 정상 통과, 발급 마커 누락·현재 작업 `delete` 잔존·`relabel` 미반영·`--operation` 누락·잘못된 `--operation`
실패(로그 길이 불변), 다른 작업의 미반영 번호 허용(`test/binding-integration.test.js`).

**`export`의 `states`·`overlays`(계약 §4B-3, 2026-10-15 `viewer-remaining-fix`)**: 화면별로 `states: [{id, label}]`·`overlays: [{id, label}]`를 싣는다 — 흐름 B(`desc-verify`)와 같은 모양, `label`은 상태 섹션의 `data-state-label`·오버레이의 `data-overlay-label`(없으면 null), `default` 제외, 문서 순서, 같은 id는 처음 것만. 리뷰 문서 화면목록이 이 값으로 표시명을 보인다. **확인 근거 지문에서는 이 두 키를 뺀다**(`tools/living/lib/snapshot.js` `fingerprintScreen` — 흐름 A의 표시명은 화면 `article` 지문이 이미 덮고, 빼야 기존 v1·v2 확인 기록·빌드별 소스 지문 값이 그대로다). 반면 체크포인트의 내보내기 전체 해시 ↔ 빌드 `--desc` 파일 대조(파일 동일성)는 두 키를 포함해 엄격히 비교한다.
