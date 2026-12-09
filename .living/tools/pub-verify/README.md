# `pub-verify` — 퍼블리싱섹션 검증기

> **호출**(2026-10-04, `living-init`): 이 도구는 통합 명령으로 부른다 — 프로젝트에서는 `.living/bin/living <도구> … --expect <하네스 버전>`(초기화가 놓는 프로젝트 고정 사본), 제품 저장소에서는 `node tools/living/bin/living.js <도구> …`. 아래 예의 `living`은 그 경로다. 변경 명령은 공통 관문을 거치며 `binding apply`·빌드는 작업 토큰(`--work`)과 체크포인트가 전제다(`tools/living/README.md`).

채널 폴더(페이지 HTML + `resources/` + `spec/`)를 검사하고 `binding verify --ids`에 넘길 식별자 목록을 뽑는다. **`binding apply --check 3=`에 넘기는 명령**이다(계약 §4-8 검증기 4분할 ③). `spec-verify`와 같은 두 명령·출력 형식·종료 코드를 쓴다.

- Node 20+. 의존성은 `../pub-common`이 소유한다 — 먼저 `cd tools/pub-common && npm install`.
- 채널 폴더를 고치지 않는다.

## 명령

| 명령 | 역할 |
|---|---|
| `ids <channel>` | 식별자 목록(JSON): `screens` = 화면 페이지의 `data-screen-id`, `markers` = `data-m`, `states` = `map.yml` `states` 키, `overlays` = `map.yml` `overlays` 키. 미리보기 페이지는 제외 |
| `check <channel>` | 구조·`map.yml`·금지 흔적·경로·로드 순서 검사 |
| `check <channel> --binding <dir> --operation <id>` | **apply용** — 위 검사 + `binding verify --room 3 --ids … --operation …`(4분류, 현재 작업의 `issue` 존재·`delete` 부재) |
| `check <channel> --binding <dir>` | **빌드용** — 위 검사 + `binding verify --room 3 --ids …`(pending 잔존 시 실패, `apply`된 이벤트만 대상). `pub-build`가 이 형태를 부른다 |

| 옵션 | 뜻 |
|---|---|
| `--binding <dir>` | `binding/` 경로. 주면 식별자 ↔ 레지스트리 4분류를 더한다. 결과 JSON에 `mode: "apply" \| "build"` |
| `--operation <id>` | apply용 검증의 작업. `--binding`과 함께만 |

**채널 범위(§4-3·§4-5·§4-7-8, 2026-09-28)**: `spec/structure.yml`의 선택 키 `screenPrefixes: [HVM-MO]`(접두어 목록 — 비어 있지 않음·문법 `^[A-Za-z0-9]+-[A-Za-z0-9]+$`·중복 없음)가 있으면 화면 페이지의 `data-screen-id` 접두어가 전부 그 안이어야 하고(아니면 `[structure]` 실패), `--binding` 검증에 `binding verify … --scope <목록>`을 넘긴다(결과 JSON에 `scope`). 없으면 넘기지 않는다 — 공용 `binding/`에 접두어가 둘 이상이면 바인딩이 "`--scope` 필요"로 실패시킨다(조용히 통과하지 않는다). CLI 인자 `--scope`는 없다 — 범위는 채널 폴더가 정한다.
| `--room N` | 기본 3(퍼블리싱섹션) |
| `--binding-cli <path>` | 바인딩 CLI 경로(기본 `tools/binding/bin/binding.js`) |
| `--quiet` | 경고를 stderr로 내지 않는다 |

종료 코드: 통과 0, 실패 1. 경고는 종료 코드에 영향을 주지 않는다.
출력(JSON): `{ ok, channel, mode?, bindingRevision?, bindingHash?, operation?, failures, warnings, passed: [{rule, label}] }` — `passed`는 실패가 없는 규칙 목록이며 `pub-build`가 `HANDOFF.md` "정적 점검 결과"에 쓴다.

## 검사 항목

| 규칙 | 내용 |
|---|---|
| `structure` | `spec/structure.yml` 최소 스키마(§4-5) |
| `screen-id` | `data-screen-id`는 `<body>` 한 곳에만(§4-4), 화면 페이지에 필수, 화면 ID 유일, **§4-3 문법** `^[A-Za-z0-9]+-[A-Za-z0-9]+-\d{2,}-00$`(`map.yml` `screenId`도 같다 — 100번 화면은 `HVM-MO-100-00`, `HVM-MO-1-00`은 실패) |
| `overlay-id-format` | 오버레이 ID = 화면 ID 문법 + `--` + 소문자 케밥(`HVM-MO-05-00--delete-confirm`). **`--binding` 여부와 무관하게 항상** 검사 — 바인딩 CLI는 발급 시 형식을 보지 않는다 |
| `overlay-id-prefix` | 오버레이 ID 접두어 = 현재 페이지 ID. **`--binding`이 없을 때만** 검사(있으면 공유 오버레이 여부를 `binding verify` ①이 판정) |
| `overlay-id-owner` | 오버레이 ID 접두어 화면(원 발급 화면)이 실재. **ⓐ 항상**: 채널의 화면 페이지로 존재하고 그 `map.yml`이 같은 오버레이를 선언(현재 페이지가 소유자면 자동 충족). **ⓑ `--binding`**: 레지스트리에서 소유 화면이 활성이고 그 화면 아래 오버레이 기록도 활성(`registry.json` 읽기 전용). 소유 화면을 삭제하려면 사용 페이지가 남아 있는 한 **먼저 새 ID 발급·재매핑**을 마친다 — 바인딩 CLI는 강제하지 않고, 위반 시 사용 페이지에서 이 규칙이 실패한다(4분류 ①은 잡지 못한다) |
| `preview` | `previewPages`의 페이지에 `data-screen-id`·`data-m`·`map.yml` 없음 |
| `map` | 화면 페이지 ↔ `spec/{page}.map.yml` 1:1, `screenId`·`page` 일치, `overlays` ID 검사는 `overlay-id-*` 참고 |
| `marker` | 페이지 `data-m` ↔ `map.yml` `markers` 양방향 일치(페이지가 진실), 페이지 내 `data-m` 유일 |
| `selector` | 마커 셀렉터가 **그 번호의 `data-m` 요소 하나**로 해석(0개·2개 이상·다른 요소면 실패, §4-8 `target` 규칙), `overlays` 셀렉터(확장 형태의 `open`·`close` 시나리오 셀렉터 포함) 실재 |
| `scenario` | `states.*.apply`가 `show\|hide\|addClass\|removeClass\|setValue\|click\|call` 어휘·인자 개수, 셀렉터 실재, `call`은 **직접 호출 형태**(`call 함수경로(단순 값 인자, …)`)인지(형태 위반이면 `[scenario]` 실패로 빌드 거부 — 함수가 페이지에 실제로 있는지는 묻지 않는다, 리뷰 화면이 실행 때 알린다) |
| `spec-trace` | §4-4 금지 흔적(`data-spec-*`, `data-state-*`, `data-state`, `data-goto`, `data-open-overlay`, `data-overlay-id`, `data-close-overlay`, `ls-` 클래스, `#spec-layer`, `<meta name="living-spec-*">`) |
| `demo-format` | `DEMO:` 주석은 `\| 교체: …`가 있어야 한다(§4-6) — 없으면 실패(파일·줄 표시). `pub-build`는 이 검증을 먼저 돌리므로 형식 위반이면 빌드가 중단된다 |
| `chg-format` | 변경 주석은 `CHG v{버전}: …`(§4-6, 2026-10-29) — `CHG` 뒤에 버전이 없으면 실패(파일·줄 표시, CHANGELOG에 모을 수 없다) |
| `temp-id` | 잠정 번호(`temp-`)가 `data-m`·`data-screen-id`·`map.yml`에 없음 |
| `duplicate-id` | 페이지 내 중복 `id` |
| `href` | `<a href>`가 실제 파일을 가리킴(외부 URL·`#`·`javascript:` 제외, 쿼리·해시 무시). **`<area href>`는 실패** — 리뷰 문서 뷰어가 다루지 않는다(`a[href]`로 바꾼다) |
| `resource` | 자원 실재 + **모든 로컬 참조(페이지 이동 포함)의 경로 봉쇄** — 아래 "로컬 참조의 분류와 경로 봉쇄" |
| `load-order` | 모든 화면 페이지의 `resources/css`·`resources/js` 로드 목록 = `structure.yml` `css`/`js` + 그 페이지의 `pageCss`/`pageJs`(공통 뒤). **미리보기 페이지**(`previewPages`)는 공통 `css`/`js` 순서의 **부분 수열**이면 통과하고, 순서가 뒤바뀌거나 `structure.yml`에 없는 `resources/css\|js/` 파일을 로드하면 실패 |

제목 대조는 없다(`map.yml`에 설명을 쓰지 않는다, §4-8). 결번 재사용은 `binding verify`의 4분류(①)가 잡는다.

## 로컬 참조의 분류와 경로 봉쇄 (§4-8, 2026-09-27)

참조는 `pub-common/lib/refs.js`의 **수집기 하나**(`collectLocalRefs`)로 모으고, 리뷰 문서 인라인 단계(`pub-build --inline`)도 같은 수집기를 쓴다.

| 분류 | 대상 | 검사 |
|---|---|---|
| 페이지 이동(`link`) | `a[href]` | 존재·봉쇄 |
| 거부 | `area[href]` | 항상 `[href]` 실패 |
| 자원(`resource`) | `link href`, `script/img/source/video/audio/input/track/embed src`, `img/source srcset`(후보마다, `data:` 안의 쉼표를 구분으로 보지 않음), `video poster`, `object data`, 인라인 `style` 속성·`<style>` 본문·CSS 파일의 `url()`·`@import`(`"x.css"`·`url(x.css)`·`url("x.css")`·무따옴표, CSS 파일은 재귀·순환은 한 번만 방문) | 존재·봉쇄 |

외부 URL·`#`·`javascript:`·`data:`는 수집하지 않는다. CSS 주석 안의 `url()`은 무시한다.

**봉쇄**(`resolveInside`): 정규화한 경로가 채널 폴더 안이어야 하고(`..` 이탈·루트 절대 경로 거부), 파일이 있으면 실체 경로(`realpath`)도 `realpath(채널 폴더)` 안이어야 한다 — 채널 밖을 가리키는 심볼릭 링크는 거부, 채널 안을 가리키는 심볼릭 링크는 허용. 실패 메시지:

```
[resource] home.html: <img src="../secret.png">가 채널 밖 경로 ../secret.png을 가리킨다.
[resource] home.html: <img src="resources/images/evil.png">가 채널 밖 경로 /…/secret.png을 가리킨다(채널 안 심볼릭 링크 resources/images/evil.png의 실체).
[resource] resources/css/service.css: @import ../../../secret.css가 채널 밖 경로 ../secret.css을 가리킨다.
[href] home.html: <area> 링크는 리뷰 문서가 지원하지 않는다 — <area href="login.html">(a[href]로 바꾼다).
```

## 로컬 참조 — 지원하지 않는 이동 수단·퍼센트 인코딩 (§4-8, 2026-09-27)

- `area[href]`·`form[action]`·`iframe src`·`frame src`(로컬 참조)는 뷰어가 가로채지 못해 srcdoc을 벗어나므로 `[href] {file}: <{tag} {attr}="…">는 리뷰 문서가 지원하지 않는다 — …`로 실패한다(`area`→`a[href]`로 바꾼다 / `form`→제출 동작은 `DEMO` 주석으로 대체 / `iframe`·`frame`→중첩 프레임 불가). 외부 URL·`#`·`javascript:`는 제외.
- 참조의 `#`·`?` 뒤를 분리한 **경로 부분만 한 번** 퍼센트 디코딩(`pub-common/lib/refs.js`가 유일한 해석 지점)한 결과로 존재·봉쇄를 판정한다: `a%20b.png` → `a b.png`, `%2e%2e/x.png` → `../x.png`(채널 밖 실패), `%252e%252e/x.png` → `%2e%2e/x.png`라는 이름의 파일 부재. 잘못된 인코딩(`%zz`)은 `[resource] 잘못된 퍼센트 인코딩` 실패.

## 바인딩 절차에서 쓰는 법

퍼블리싱섹션이 확정 번호로 페이지·`map.yml`을 고친 뒤(§4-7-6의 9단계):

```sh
living binding apply <operationId> \
  --check 3="living pub-verify check PUBLISH/front --binding binding --operation <operationId> --quiet --expect 1.0" --expect 1.0 --work <토큰>
```

빌드 전 확인(pending이 남아 있으면 실패):

```sh
living pub-verify check PUBLISH/front --binding binding --expect 1.0
```

## 바인딩 상태 일관성 (§4-8, 2026-09-26)

`--binding`이 있으면 이 도구는 `registry.json`을 읽고(오버레이 소유자 검사, `overlay-id-owner` ⓑ) 별도로 `binding verify`를 호출한다. 잠금 없이 두 번 읽으므로 그 사이 다른 세션이 바인딩을 바꾸면 서로 다른 상태를 섞어 판정한다. 그래서 소유자 검사에 쓴 레지스트리의 `revision`/`hash`를 `binding verify` 결과의 `revision`/`hash`와 대조하고, 하나라도 없거나 다르면 `[binding] 검증 중 레지스트리가 바뀌었다(revision A → B, hash … → …) — 재시도`로 실패한다. `binding verify`가 pending 등으로 실패해도 대조는 하고 두 실패를 함께 보고한다. **대조 불가와 불일치는 다르다**(2026-09-27): 레지스트리를 읽지 못했거나(삭제·손상) `revision`/`hash`가 빠졌거나 `binding verify` 결과에 값이 없으면 `[binding] 레지스트리 상태를 대조할 수 없다(…) — 레지스트리 확인·복구 후 재시도(§4-7-4)`이고, 값이 둘 다 있는데 다르면 위의 "바뀌었다"다. 두 경우 모두 결과 JSON의 `bindingRevision`/`bindingHash`는 **대조를 통과한 값만** 싣는다(`pub-build`가 이 값을 다시 대조한다). 테스트용 훅(`lib/run.js`의 `checkChannel(model, dir, options, hooks)`의 `beforeBindingVerify`)은 CLI 인자로 노출하지 않는다. 남는 창: 대조 이후에 바뀌는 상태는 이 도구가 잡지 못한다 — 검증은 그 시점의 스냅샷이다.

## 테스트

```sh
cd tools/pub-verify && npm test
```

정상 통과와 실패 9종(`data-m`↔`map.yml` 양방향, 셀렉터가 다른 요소로 해석, 시나리오 어휘, 금지 흔적, 미리보기 페이지 `data-m`, 로드 순서, 깨진 `href`·자원, 중복 `id`, `temp-` 잔존), 그리고 **실제 체인**(`binding plan(actorRoom 3) → commit → 페이지·map.yml 반영 → apply --check 3="pub-verify …"` 정상·미반영 실패·빌드용 형태)을 임시 디렉터리에서 돌린다.
