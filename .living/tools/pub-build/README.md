# `pub-build` — 퍼블리싱섹션 빌드

> **호출**(2026-10-04, `living-init`): 이 도구는 통합 명령으로 부른다 — 프로젝트에서는 `.living/bin/living <도구> … --expect <하네스 버전>`(초기화가 놓는 프로젝트 고정 사본), 제품 저장소에서는 `node tools/living/bin/living.js <도구> …`. 아래 예의 `living`은 그 경로다. 변경 명령은 공통 관문을 거치며 `binding apply`·빌드는 작업 토큰(`--work`)과 체크포인트가 전제다(`tools/living/README.md`).

퍼블 폴더에서 빌드 산출물(계약 §4-8 출력 1~4)을 만든다: **리뷰 문서**(`--desc`가 있을 때만), **인계본**(깨끗한 폴더), **`HANDOFF.md`**(인계 가이드), **`CHANGELOG.md`**(변경 목록). AI 호출 없음.

- Node 20+. 필수 의존성은 `../pub-common`이 소유한다 — 먼저 `cd tools/pub-common && npm install`.
- `--desc-dir`(흐름 B)은 `desc-verify`를 CLI로 부르므로 `cd tools/desc-verify && npm install`도 필요하다(`yaml`·`marked`).
- `--headless`용 **선택 의존성** `playwright`는 `cd tools/pub-build && npm install`로 설치한다(없어도 나머지 전부 동작). 번들 Chromium이 없으면 설치된 Chrome(`channel: 'chrome'`)으로 연다 — `npx playwright install chromium`은 필요할 때만.
- 저작 원본(퍼블 폴더)과 `binding/`은 읽기만 한다.

## 사용법

```sh
# 기획서 HTML → 디스크립션 내보내기(§4B-3) → 리뷰 문서 + 최종 퍼블리싱 파일
living spec-verify export 기획서_v0.7.0.html --out desc.json --expect 1.0
living build PUBLISH/front --version 1.2.0 --out dist --binding binding \
  --desc desc.json --room2-version 0.7.0 [--no-inline] [--headless] [--prev dist/front_v1.1.0] [--force] --expect 1.0 --work <토큰>
```

| 옵션 | 뜻 |
|---|---|
| `<channel>` | 퍼블 폴더 |
| `--version <v>` | 퍼블 종류 버전(영문·숫자·`.`·`_`·`-`). 폴더명·front-matter·`?v=`에 같은 값(§4-13) |
| `--out <dir>` | 산출물 폴더 — 그 아래 내보내기 폴더 `{종류}_v{version}[-draft]/`가 생긴다 |
| `--binding <dir>` | `binding/`. 빌드 전 `pub-verify check --binding`(빌드용)을 통과해야 한다 |
| `--prev <dir>` | 직전에 플랫폼에 올린 퍼블리싱 파일 폴더 — `CHANGELOG.md` 비교 대상("직전 업로드본으로 지정한 v… 대비"). 최종 내보내기에 미리보기용(`-draft`) 폴더를 주면 거부된다 |
| `--desc <json>` | 흐름 A 기획 원본 — 디스크립션 내보내기(§4B-3, `spec-verify export`). **`--desc`·`--desc-dir` 둘 다 없으면 임시 퍼블리싱 파일** |
| `--desc-dir <dir>` | 흐름 B 기획 원본 — 기획섹션 폴더(`*.desc.md`). 내부에서 `desc-verify export`를 **CLI로** 불러 임시 JSON(운영체제 임시 폴더)을 만들고 이후는 `--desc`와 같다. `--desc`와 배타, export 실패는 빌드 중단 |
| `--force` | 같은 이름의 산출물이 있으면 교체(인계본 폴더·리뷰 문서 파일에 함께 적용) |
| `--room2-version <v>` | 리뷰 문서 — 기획섹션 기획서 버전(**흐름 A `--desc` 전용**). `<meta name="ls-binding" content="room2=…;room3={--version};descHash=…">`. **`--desc`가 있으면 필수**(없으면 인자 오류·산출물 없음 — §4-8 추가 세부 ⑥). **흐름 B(`--desc-dir`)에는 쓰지 않는다**(넣으면 인자 오류 — 2026-11-06 `flow-b-pilot`, §4A-6): 디스크립션은 퍼블과 같은 버전이라 `room2` = `--version`이고, HANDOFF 머리에 `descMode: publishing-first` + 줄 "디스크립션: 퍼블과 함께 작성(흐름 B) · {종류} 화면 n개"("기준 기획서" 줄·`specVersion` 없음), 리뷰 문서 설명 패널의 화면 정보는 `desc-verify export`의 `screen.infoItems`로 흐름 A와 같은 표(화면 ID·경로 항상, 그룹·핵심 기능·접근 권한·연결 화면·상태는 값이 있을 때 — 연결 화면은 같은 리뷰 문서 안 화면이면 이동 링크, 아니면 ID 글자 — 아래에 자유 문단·상태 정보; 2026-11-06 저녁 정정), 리뷰 문서에 `<meta name="ls-desc-mode" content="publishing-first">`와 머리 표시 "디스크립션: 퍼블과 함께 작성(흐름 B)"("기획 v…" 대신), 발행 기록에 `descMode` |
| `--inline` | 리뷰 문서 — 단일 파일. 페이지 CSS·JS·이미지·CSS `url()`을 data URI로 인라인(`<base href>` 없음). **`--desc`·`--desc-dir`가 있으면 기본값**(§4-8 "빌드 보강" 버전 고정 — 퍼블 폴더를 읽지 않아 이후 수정이 이 버전 리뷰 문서에 보이지 않는다). 외부 URL 자원이 남으면 "버전 고정 불완전"(리뷰 문서·경고·HANDOFF) |
| `--no-inline` | 끈다 — `<base href>`로 퍼블 폴더를 읽는다. 이후 수정(CSS·JS·이미지)이 이 버전 리뷰 문서에 보인다("버전 고정 안 됨" 경고). 라이브러리 호출은 `inline: false` |
| `--headless` | 리뷰 문서 — Playwright로 열어 모든 화면·상태·오버레이 진입, 콘솔·페이지 에러 0 확인. 결과는 아래 "headless 결과 분류" — 패키지 없음만 경고로 계속, 나머지 실패는 빌드 중단 |
| `--headless-timeout <초>` | 리뷰 문서 — headless 검사 시간 제한. 1~3600 정수, 기본 180. 범위 밖·정수 아님(`0`·`-1`·`abc`·`3601`)은 인자 오류(산출물 없음). 초를 밀리초로 바꿔 실행기(`spawnHeadless`)의 `timeout`으로 전달 |
| `--mobile-viewport WxH` | 리뷰 문서 — 모바일 미리보기 치수(기본 `393x852`) |

리뷰 문서 옵션은 `--desc`와 함께만 쓴다(임시 퍼블리싱 파일에는 리뷰 문서가 없다).

stdout JSON: `{ ok, output, name, channel, version, draft, review: {output, name, screens, descHash, inline, mismatches} | null, headless: {ran, ok?, visited?, reason?} | null, bindingRevision, bindingHash, scope: [prefix…] | null, verify: {mode, passed, warnings}, warnings }`. 실패하면 `{ ok: false, error, … }`와 비0 종료, 산출물은 만들지 않는다.

## 체크포인트 (계약 §3-4-5, 2026-10-03)

실행 파일(`living build`)은 공통 관문을 거치며, 빌드는 **작업 토큰(`--work`)의 마지막 빌드 전 체크포인트**(`living checkpoint <토큰>`)와 현재 입력(체크포인트 범위의 저작 파일 + 바인딩 로그·레지스트리·pending manifest)이 같아야 시작한다("체크포인트 이후 변경됨"이면 종료 2). 공개(rename) 직전 — 공개 직전 `binding verify` 재실행 바로 뒤 — 다시 대조해 다르면 산출물을 만들지 않는다. 반영 전 체크포인트만 있으면 거부한다. HANDOFF "7. 체크포인트" 절·정적 점검 결과·stdout `checkpoint`에 체크포인트 id와 확인 종류별 건수(자동 대조·수동 확인·미검증)를 적는다. 관문을 거치지 않는 내부 호출(`build()` 직접)에는 체크포인트가 없다.

**확인 의무 장부**(계약 §3-4-5, 2026-10-08 — D-01): 미검증은 체크포인트 항목이 아니라 **빌드 퍼블 종류의 장부에서 열린 의무**(`.living/obligations.json`, 확인 뒤 대상이 바뀌어 다시 열린 것 포함)다 — 관문 세션이 `build:start`에서 재개방을 다시 계산해(프로젝트 잠금 안) 요약에 싣는다. 미리보기용·임시 퍼블리싱 파일은 경고·목록, 최종 퍼블리싱 파일은 열린 의무가 있으면 거부(항목별 `--accept-unverified`만). 장부가 없거나 "확인 상태 불명"·"유실"(재조사 전·중)·"장부 손상"(쓰기 기록과 맞지 않음)·"판정 보류"(끊긴 쓰기 의도가 결정되지 않음)이면 최종 퍼블리싱 파일은 거부(손상은 `living obligations restore`, 유실은 `living obligations resurvey`, 보류는 `living obligations resolve-intent`로 푼다는 안내), 미리보기용은 경고. HANDOFF "7. 체크포인트"에는 장부 복원 이력(복원자·사유·손상 사유·되돌린 장부 봉인)·끊긴 쓰기 결정 이력(결정자·선택·살린 의무·증거)·유실 뒤 재조사(시작·처리 단위·완료)도 적는다. **예외 승인은 발행 전에 기록한다**(계약 §3-4-5 "빌드" 2026-10-08 정정 — 관문 세션 `guard.recordBuild`·`guard.verifyBuild`): 임시 위치에 산출물을 완성하고 지문(폴더 이름을 최종 이름으로 맞춘 파일 목록·해시 + 리뷰 문서 해시)을 계산한 뒤 ① 승인 대상 전부를 장부에 완료까지 기록한다(대상이 장부에 없거나 열린 의무가 아니면 기록하지 않고 빌드 중단 — 건너뛰지 않는다) ② **발행 직전 현재 장부를 다시 읽어** 장부 상태가 정상(손상·유실·불명·보류 아님)이고 승인 대상 전부가 이 빌드(버전 이름·빌드 id·입력·산출물 지문)의 승인 기록과 함께 있는지 확인한다(최종본은 이 퍼블 종류의 열린 의무가 승인 대상뿐인지도) ③ 하나라도 어긋나면 임시 산출물을 지우고 발행하지 않는다. 기록 직후 끊기면 산출물은 발행되지 않고 승인 기록은 존재하지 않는 빌드에 대한 기록으로 남으며 재사용되지 않는다(빌드마다 다른 id). 장부 기록 없이 발행된 인계본은 생기지 않으므로 HANDOFF의 예외 승인 목록은 장부의 그 빌드 승인 기록과 같다. **발행 여부 표시**: 예외 승인이 있는 빌드의 HANDOFF "7. 체크포인트"에는 **빌드 ID**(`- 빌드 ID: \`<uuid>\``, 승인 기록과 같은 값 — HANDOFF를 쓰기 전에 정하므로 산출물 지문에 들어가도 순환이 없다)를 적고(승인이 없는 빌드는 적지 않는다), 승인 기록에는 출력 위치가 함께 남는다. 조회(`living obligations`)·`doctor`가 기록된 출력 위치의 인계본을 같은 이름·같은 산출물 지문·같은 빌드 ID로 대조해 "발행됨 / 발행 확인 안 됨"을 표시한다(`tools/living/README.md` §4D). HANDOFF "7. 체크포인트"에는 그 버전 시점의 **의무 전체 상태** — 유효한 확인(확인자·시각·증거), 이 빌드에만 적용된 예외 승인, 열림(재개방이면 바뀐 대상), 철회(사유).
**반영 항목**(계약 §4-12, 2026-10-12 — `tools/living/README.md` 4E): 최종 퍼블리싱 파일은 빌드 퍼블 종류의 반영 항목 중 대기·확인 대기·재확인 필요(그 `--version`의 범위 제외는 통과)나 같은 댓글(`commentId`)의 닫히지 않은 짝 항목이 있으면 거부한다 — `--accept-unverified`로 넘기지 못한다. 미리보기용·임시 퍼블리싱 파일은 경고·목록. 발행 직전 장부 재검사에도 들어가고, HANDOFF "7. 체크포인트"에 반영 항목 절(반영됨·이 버전 범위 제외·철회·열림·짝 상태)을 적는다. **처리 결과 고정 구간**(2026-10-27 — 플랫폼이 읽는다): 최종 퍼블리싱 파일이면 그 절 아래에 경계 주석 `<!-- ls:results-begin -->` … `<!-- ls:results-end -->` 사이 JSON 한 덩이(형식 `living-review-results` v1 — 항목은 관문 세션의 장부에서, 버전·빌드 ID는 이 빌드의 값, `<`는 `\u003c`)를 쓴다. 결과가 없어도 봉투는 쓴다(`items: []`). 닫힌 결과(반영 확인·철회)는 이후 최종 내보내기마다 다시 싣고(`firstIncludedIn` = 처음 담은 버전, 사람용 절에 "이번 내보내기에 다시 실음"), 한도 2,000건을 넘으면 최종 내보내기를 거부한다(2026-10-28). 미리보기용·관문 밖 내부 호출에는 없다. 읽기: `lib/docs.js` `readResultsBlock`. 최종 발행 뒤 반영됨 항목에 처음 들어간 최종 버전을 기록한다. 알 수 없는 지문 방식 버전의 확인 의무(판정 불가)도 최종 거부·예외 승인 불가.
**빌드별 화면 소스 지문**(§4-8, 2026-10-12): 모든 빌드가 발행 의도 기록에 체크포인트 스냅숏의 화면별 두 섹션 지문(`sources`)과 `room2Version`을 싣는다 — 반영 큐의 오래된 큐 판정이 기준 버전 지문으로 쓴다.
**미리보기와 최종 내보내기(계약 §3-2-1, 2026-10-21)**: `--draft`로 만든 미리보기용 파일은 이 PC에서 화면을 확인하는 용도이고 플랫폼에 올리지 않는다(HANDOFF 첫머리에 "미리보기용 — 플랫폼에 올리지 않는다"). 올릴 것은 `--draft` 없이 한 최종 내보내기뿐이다. 승인된 미검증 항목이 있으면 HANDOFF 첫머리에 "미검증 N건 포함(기획자 승인)"과 앞부분 `unverified: N`이 적힌다(없으면 `unverified: 0`) — 플랫폼이 그 건수를 읽어 경고로 보인다.

**`--prev` 판정**(2026-10-13 결정): 원본이든 이름이 다른 복사본이든 발행 판정이 "확인 필요"·"미완성 발행"이면 `--prev`를 거부하고 산출물을 만들지 않는다 — 복사 뒤 고친 복사본도 예외 없다. 내용이 완료 기록과 같은 그대로의 복사본은 쓸 수 있다.

| 옵션 | 뜻 |
|---|---|
| `--accept-unverified <항목,…>` | 최종 퍼블리싱 파일(`--desc`·`--desc-dir`)에서 **미검증** = 빌드 퍼블 종류 확인 의무 장부의 열린 의무(`ob-nnn`, 재개방 포함)를 항목별로 이 빌드에만 예외 승인한다 — `all`·`*` 같은 일괄 승인은 없다. **의무는 닫히지 않는다**: 장부 이력에 승인자·버전 이름·빌드 id·빌드 입력 지문·산출물 지문이 **발행 전에** 남고, 다음 빌드(같은 버전 `--force` 포함)는 다시 확인하거나 승인해야 한다. HANDOFF "이 빌드에만 적용된 예외 승인" |
| `--confirmed-by <이름>` | `--accept-unverified`의 승인자(필수) |
| `--draft` | 미리보기용(`--desc`·`--desc-dir`와 함께): 리뷰 문서 `{channel}_review_v{version}-draft.html`과 임시 퍼블리싱 파일 `{channel}_handoff_v{version}-draft`를 만들고, 미검증 항목은 경고·목록으로 허용한다. 리뷰 문서 머리의 `lsr-draft` 표시(+ `<meta name="ls-review-draft">`)와 HANDOFF 머리에 "미리보기용(-draft)·미검증 n건". 최종 규칙(`--draft` 없음)은 그대로 |

미검증 정책: 임시 퍼블리싱 파일은 경고와 목록(HANDOFF "미검증 항목")으로 허용, 최종 퍼블리싱 파일은 미검증 0건이 기본(남으면 실패, 산출물 없음). 이 빌드는 리뷰 문서를 최종 퍼블리싱 파일과 함께 만들므로 미검증이 남은 상태에서는 리뷰 문서도 만들어지지 않는다(열린 질문으로 보고).

**기획 입력 대조·이전 인계본(2026-10-03, `living-checkpoint-fix`)**: `--desc`·`--desc-dir`가 있으면(`--draft` 무관) 마지막 빌드 전 체크포인트가 그 퍼블 종류의 `2`을 덮어야 한다(아니면 종료 2 "기획 입력의 원본이 체크포인트 범위에 없다"). 흐름 A는 `--desc` JSON을 파싱해 키 정렬 직렬화(공백·키 순서만 무시, `order` 배열 순서 유지)한 해시가 체크포인트가 기록한 `spec-verify export` **전체 결과** 해시와 같아야 하고(`order`·화면 추가/삭제·문구 수정 모두 거부), 흐름 B는 `--desc-dir`의 실제 경로가 체크포인트가 덮는 `2` 기획 폴더여야 한다. 시점은 빌드 시작(`build:start`)과 공개 직전(`build:publish`). `--desc` 없는 임시 퍼블리싱 파일은 `3/{종류}`만 덮어도 된다. `--prev`는 체크포인트의 승인 대상이 아니라 변경 목록의 비교 기준이라, 빌드 시작에 그 폴더의 파일 목록·해시를 잡고 공개 직전에 다시 대조한다(다르면 산출물 없음, 종료 1).

## 순서

1. `--out`에, 또는 이번 내보내기 폴더(`--out/{종류}_v{version}[-draft]/`)에 `.tmp-*`·`.bak-*`가 있으면 **거부**("이전 빌드 잔여물 — 사람이 확인 후 삭제") — 두 층을 본다. 자동 정리하지 않는다.
2. `pub-verify check <channel> --binding <dir>`(빌드용 — pending 잔존·4분류·정적 검증). 실패하면 중단.
   레지스트리·로그를 읽은 뒤 **빌드 교차 검증 ①~⑥**(아래) — 실패하면 중단. 모든 단계는 **퍼블 범위**(아래 "퍼블 범위")로 한다.
   `--desc-dir`이면 이 단계 **앞에** 사전 검증을 한다(아래 "`--desc-dir` 사전 검증과 시점 대조").
3. 내보내기 폴더 `{channel}_v{version}[-draft]/` 안에 최종 이름 `{channel}_handoff_v{version}[-draft]`(과 `--desc`면 `{channel}_review_v{version}[-draft].html`·옆 사본) 중 하나라도 이미 있으면 `--force` 없이는 실패("같은 버전의 내보내기 폴더가 이미 있다") — 검사는 **내보내기 폴더 이름별**이라 미리보기용(`-draft`)이 있어도 같은 버전 최종본은 `--force` 없이 만들 수 있다.
4. `--out/{종류}_v{version}/.tmp-{uuid}/`(내보내기 폴더 안) 안에서 **인계본 `handoff/`와 리뷰 문서 `review.html`을 분리해** 완성한다 — `data-m`을 담은 리뷰 HTML이 인계본 폴더에 한순간도 들어가지 않는다.
   - 인계본: `spec/` 제외 복사(인계본에는 spec 흔적이 0건이다. `--desc`·`--desc-dir`가 있으면 그 빌드가 **읽은 디스크립션 내보내기**는 인계본 밖 옆 파일 `{인계본 이름}.desc.json`(미리보기용 `-draft`)으로 남는다 — 봉투 `{format:'living-desc-copy/1', buildId, channel, version, draft, descSha256, desc:<원문 문자열>}`이라 원문 바이트와 빌드 ID를 함께 지킨다. HANDOFF front-matter에 `buildId`(모든 빌드)·`descCopySha256`(디스크립션 빌드)을 이동 전에 적는다) → HTML에서 `data-m`·`data-screen-id` **속성만** 제거(요소·공백·주석·들여쓰기·script/style 본문 보존) → `cacheBusting: query`면 로컬 `<link rel=stylesheet>`·`<script src>`의 `?v=`를 `?v={version}`으로 통일(없으면 추가) → `HANDOFF.md`·`CHANGELOG.md` 작성.
   - 리뷰 문서(아래 "리뷰 문서"): 조립 → `--inline`이면 단일 파일 검사 → `--headless`면 브라우저 검사.
5. **자기 검증**: `spec/`·`data-m`·`data-screen-id`·§4-4 금지 흔적 0건, `?v=` 통일. 실패하면 임시 폴더를 지우고 중단. 이어 공개 직전 바인딩 재확인.
   - **예외 승인 기록·발행 직전 장부 재검사**(관문 세션이 있을 때): `--accept-unverified`가 있으면 승인 대상 전부를 장부에 완료까지 기록한다(대상이 장부에 없거나 열린 의무가 아니면 기록하지 않고 중단). 이어 — 승인이 없는 최종본도 — 발행 직전 현재 장부를 다시 읽어 장부 상태·승인 기록(·최종본의 열린 의무)을 확인하고 어긋나면 발행하지 않는다.
6. **공동 발행**: ① 기존 대상(폴더·파일)을 각각 `.bak-{uuid}`로 옮김 ② 폴더 rename → 파일 rename ③ 백업 삭제. ②에서 폴더 rename이 실패하면 백업을 복원하고, **파일 rename이 실패하면 방금 옮긴 폴더까지 되돌리고** 두 백업을 모두 복원한다. 임시 폴더는 지운다.

어느 단계에서 실패해도 최종 경로는 이전 상태로 남는다.

### 두 rename 사이에 프로세스가 죽었을 때(수동 복구)

폴더 rename과 파일 rename 사이의 종료는 원자적이지 않다(§8 알려진 한계). 이때 내보내기 폴더(`--out/{channel}_v{version}/`)에 `.tmp-*`·`.bak-*`가 남고 다음 빌드는 1단계에서 거부한다(이전 배치로 만든 출력이면 `--out` 바로 아래에 남는다 — 두 층을 본다). 아래 이름은 모두 그 내보내기 폴더 안이다. 사람이 이름으로 판별해 정리한다:

- `{channel}_handoff_v{version}/`이 있고 `.tmp-{uuid}/review.html`이 남아 있음 → 새 인계본은 공개됐고 새 리뷰 문서는 공개되지 않은 상태. `.tmp-{uuid}/review.html`을 `{channel}_review_v{version}.html`로 옮기거나(새 산출물 완성), 새 인계본 폴더를 지우고 `.bak-*`를 원래 이름으로 되돌린다(이전 상태 복원).
- `.bak-{uuid}`(폴더면 이전 인계본, 파일이면 이전 리뷰 문서)는 내용으로 구분한다 — 폴더 안 `HANDOFF.md` front-matter의 `version`·`builtAt`, 파일의 `<meta name="ls-review-built">`·`ls-binding`.
- 정리 후 `.tmp-*`·`.bak-*`를 모두 지우면 다음 빌드가 진행된다.

## 임시 퍼블리싱 파일 (`--desc` 없음)

화면별 인수 기준을 만들 수 없으므로 폴더명 `…-draft/`, front-matter `draft: true`, 본문 머리에 "디스크립션 미포함 임시 퍼블리싱 파일 — 최종 인계는 `--desc`로 다시 빌드". `--desc`가 있으면 최종 퍼블리싱 파일(`draft: false`).

## 리뷰 문서 (`--desc`가 있을 때만, §4-8 출력 1·§4-9·§4-11)

`{out}/{종류}_v{version}/{종류}_review_v{version}.html` — 흐름 A의 "디자인 이후 최종 기획서". 퍼블 종류의 화면 페이지(미리보기 페이지 제외)를 `<iframe srcdoc>`으로 인라인하고, 기획섹션 디스크립션(§4B-3)을 마커 번호로 겹친다.

- **`--desc` 입력**: `spec-verify export` 출력 봉투 `{ order, screens }`를 그대로 넣는다. 옛 맵 `{ 화면 ID: … }`도 받는다(`order` = 키 순서). 봉투의 `order`가 `screens` 키와 집합·길이가 다르면(중복·누락·초과) 오류.
- **자원 경로**: `srcdoc`의 `<head>` 맨 앞에 `<base href="{리뷰 문서 → 퍼블 폴더 상대경로}/">`를 주입한다(`--no-inline`일 때만 — 리뷰 문서를 옮기면 깨지고 이후 수정이 보인다. 기본값은 `--inline`). 페이지 iframe은 문서 안 `<template>`에 들어 있고, 뷰어가 그 화면에 처음 진입할 때 상대 `base`를 **이 문서 기준 절대 URL로 바꿔** 불러온다 — Chrome 프리로드 스캐너가 srcdoc 안의 상대 `<base>`를 무시하고 리뷰 문서 기준으로 한 번 더 요청(404)하는 문제를 피하기 위해서다.
- **`--inline`**: 참조는 `pub-verify`와 **같은 수집기**(`pub-common/lib/refs.js`)의 분류를 따른다 — 자원(`link href`, `script/img/source/video/audio/input/track/embed src`, `img/source srcset` 각 후보, `video poster`, `object data`, `style` 속성·`<style>` 본문·CSS 파일의 `url()`·`@import`(따옴표·`url()`·무따옴표, 재귀))은 전부 data URI로 바꾸고, 페이지 이동 `a[href]`는 인라인하지 않는다(뷰어가 화면 이동으로 가로챈다).
  - **버전 고정 판정**(`review.freeze`·결과 `review.frozen`, F-20): `--inline`이고 **외부 가변 참조가 0건**이어야 "고정"이다. 외부 가변 참조 = 정적으로 찾은 절대 URL 자원 — `link href`(`preconnect`·`dns-prefetch`·`prefetch` 힌트 제외), `script/img/source/video/audio/input/track/embed src`, `srcset` 후보, `video poster`, `object data`, `iframe/frame src`, CSS `url()`·`@import "…"`(문자열 형식 포함). 하나라도 남으면 리뷰 문서 불일치 패널·경고·HANDOFF 경고에 **"오프라인 단일 파일 아님 … 버전 고정 불완전"**과 목록이 나오고 고정으로 판정하지 않는다(결과 `frozen: false`). **알려진 한계**: 스크립트가 실행 중에 조립·요청하는 URL(`fetch`·동적 `import`·문자열로 만든 `src`)은 추적하지 않는다. `--no-inline`은 고정 아님("버전 고정 안 됨" 경고).
  - **경로 봉쇄 두 번째 방어선**: 파일을 **읽기 직전마다** 다시 판정한다 — `..` 이탈·루트 절대 경로·퍼블 폴더 밖으로 향하는 심볼릭 링크(실체 경로 기준)는 실패, 퍼블 폴더 안을 가리키는 심볼릭 링크는 허용. 검증기(첫 번째 방어선)를 통과한 뒤 파일이 바뀌어도 여기서 잡는다.
  - **명시적 실패**(원본 참조를 남기지 않는다): 없는 파일, 순환 `@import`(경로 체인 표시, 예 `service.css → loop-a.css → loop-b.css → loop-a.css`), 변환 뒤 같은 수집기로 다시 모았을 때 자원 참조가 남는 경우(지원하지 않는 형식).
  - 이어 **단일 파일 검사**(최종 방어선) — 로컬 자원 참조(`link href`·`script src`·`img src`·`srcset`·CSS `url()` 중 `data:`·절대 URL·`#`·`javascript:`가 아닌 것)가 남으면 빌드 실패. 절대 HTTPS 자원이 있으면 머리에 "오프라인 단일 파일 아님" 경고.
  - 어느 실패든 산출물을 만들지 않는다.
- **문서 머리**: `<meta name="ls-binding" content="room2=…;room3=…;descHash=sha256:…">`(`descHash` = 입력 JSON의 정규 JSON SHA-256, §4-7-4와 같은 정의), `<meta name="living-review-version">`, **`<meta name="living-build-id">`(2026-10-18 — HANDOFF·옆 사본과 같은 빌드 ID. 플랫폼 업로드가 묶음 일관성을 확인한다, 계약 §3-2-1. 인계본 폴더 안에는 넣지 않는다)**, 퍼블 종류·버전·빌드 시각, **불일치 목록**(화면별 — 페이지 `data-m` ∉ `map.yml` / `map.yml` 마커 ∉ 디스크립션 / 디스크립션 마커 ∉ 페이지 / 디스크립션에만 있는 화면). 불일치는 경고이며 빌드는 계속된다.
- **내장 데이터**: `<script type="application/json" id="ls-desc">`(디스크립션), `id="ls-map"`(화면 순서·`map.yml`의 `states`·`overlays`·페이지 파일 ↔ 화면 ID). `<`는 `\u003c`로 이스케이프.
- **뷰어**(`lib/review/viewer.js`·`viewer.css`, 판정은 `logic.js`): 모드 토글(기본 = 선택 페이지만 / 기획서 = 화면목록·iframe·배지·디스크립션), 화면목록(페이지 → 상태·오버레이, 종류 표시)·접기, PC/모바일 폭(기본 393×852), 문서 검색, 딥링크 `#pageId[:state]`, 진입 순서(페이지 → 상태면 기본 상태로 다시 불러온 뒤 `states.apply` 실행 → 오버레이 열기 → 디스크립션 필터 → 배지·rect), 없는 상태·오버레이는 이동하지 않고 토스트 + `ls:error`(최초 로드만 기본으로 정정). 페이지 안 `<a href="다른화면.html">`은 리뷰 문서 안 이동으로 바꾼다. 댓글 UI·플랫폼 코드는 없다.
  - 화면목록의 상태·오버레이 항목은 기획 원본(`.desc.md` front-matter `states`/`overlays` 목록, §4A-6 4번)에 라벨이 있으면 그것을, 없으면 id(오버레이는 feature 부분)를 보여준다(`viewer.js`의 `descLabel`).
  - 페이지 안 `a[href]` 클릭은 `logic.js`의 `pageFileOf(href, fromFile)` **하나**로 해석한다 — 검증기의 `refs.targetOf`와 같은 규칙으로 **퍼블 폴더 기준 정규화 전체 경로**(외부·`#`·`javascript:`·빈 값 → 기본 동작, 경로 부분만 한 번 퍼센트 디코딩 후 `fromFile`의 디렉터리 기준으로 풀어 `.`/`..` 정규화, 잘못된 인코딩·퍼블 폴더 밖 이탈 → "잘못된 링크" 토스트)를 만들어 `spec.pageFiles`를 경로 전체로 조회한다(`resources/help.html`은 루트 `help.html`이 아니다). `fromFile`은 **클릭한 iframe의 화면 파일**(`data-screen` → `spec.screens[id].file`)이며 전역 `current`는 쓰지 않는다(전환 중에는 이전 화면일 수 있다). `test/review-logic.test.js`가 두 해석을 전체 경로로 교차 비교한다.
- **`map.yml` `overlays` 확장 형태**: `{ id: { selector, open?: [시나리오…], close?: [시나리오…] } }` — 페이지 JS로만 열리는 오버레이. 문자열이면 셀렉터 요소의 `hidden` 제거·`aria-hidden="false"`.
- **`call` 시나리오(직접 호출 형태만, §4-5 2026-10-28)**: `call <함수 경로>(<단순 값 인자>, …)` — 함수 경로는 점으로 이은 식별자(`showLocked`·`app.ui.open`), 인자는 문자열(`"…"`·`'…'`)·숫자·`true`·`false`·`null`만(인자 없음 허용). 계산·식별자 인자·여러 문장·괄호 없음·배열·객체·화살표는 빌드 전에 거부된다 — **플랫폼은 문자열을 실행하지 않는다**(§4-5 직접 호출 형태만, 2026-10-28). 리뷰 화면은 `win`에서 경로를 따라 함수를 찾아 소유 객체를 `this`로 `fn.apply`한다(상태 `apply`·오버레이 `open`·`close` 공통) — 없으면 "페이지에 함수 `경로`가 없습니다."를 알리고 다른 줄은 계속 실행한다. 뷰어 코드에 `Function(`·`eval(`은 없다(플랫폼 미리보기 출처의 보안 설정은 `unsafe-eval`을 허용하지 않는다). **이미 올라간 퍼블리싱 화면(리뷰 HTML)에는 옛 실행기가 들어 있어 고쳐지지 않는다 — 새 버전으로 다시 내보내 올린다.**
- **팝업(오버레이) 동작(계약 §4A-5 "페이지가 연 오버레이·닫기·배지", 2026-10-13 `viewer-overlay`)**: ① 뷰어는 대응표 선택자로 팝업 열림·닫힘을 **직접 감지**해 화면목록·디스크립션 필터·창 틀·`ls:location`을 맞춘다(페이지 버튼으로 열어도). 표시 판정은 `hidden` 속성·display(렌더 박스 없음)·visibility·실효 투명도(조상 곱)를 구분하고, 요소·조상·후손에 진행 중인 전환·애니메이션(Web Animations `getAnimations`, 없으면 두 표본의 위치·투명도 비교)이 있으면 판정을 보류했다가(최대 25×60ms) 끝난 뒤 다시 판정한다. 열림 감지는 뒤로가기 기록에 쌓지 않는다. 둘 이상 동시에 보이면 상태를 정하지 않고 경고 + `overlayState: "ambiguous"`(`overlayId` null). ② 닫아야 할 때(문서 안 "뒤로", 팝업 밖 요소 설명 선택, 다른 팝업 열기) `close`가 있으면 실행하고 **1.5초 안에 실제로 닫혔는지**(40ms 주기 확인, 전환이 끝나 닫힘으로 판정될 때까지) 확인한다 — 안 닫히면 팝업 상태 유지·이동 중단·오류. `close`가 없으면 자동 재로드 없이 "이 팝업을 닫으려면 화면을 다시 불러와야 하며 입력값이 초기화된다" [다시 불러오기] [취소 — 팝업 유지]를 묻는다(취소 = 이동 중단, 요소 설명 선택이면 "팝업 뒤 요소" 안내). ③ 팝업이 열린 동안 그 팝업의 마커만 그리고 뒤쪽 배지는 숨긴다 — `ls:location`에는 뒤쪽 마커를 `visible: false, hiddenReason: "covered-by-overlay"`로 남긴다(스크롤 밖은 `"clipped"`). `ls:location`은 `overlayState: none|open|ambiguous`를 싣는다.
- **마커 표시**(2026-10-22 ③-2a — 기획서 뷰어와 같은 체크, 헤더의 문서 검색 바로 다음, 기본 켜짐): 끄면 문서 마커 배지만 숨고(`body.lsr-mk-off`) 화면목록·디스크립션은 그대로. 플랫폼의 댓글 핀 표시와는 별개.
- **preview 어댑터**(`lib/review/adapter.js`): 쿼리 `?ls_platform_origin=…&ls_nonce=…`가 있을 때만 활성. 수신 `ls:goto {nonce, screenId, state?, overlayId?, markerId?}`(2026-10-22 ③-2a: `markerId`가 있으면 진입 뒤 그 마커 요소가 보이게 문서 안에서만 스크롤 — 페이지 안 스크롤 영역 → 페이지 창 → 뷰어 화면 영역 순서. 양의 정수(숫자·숫자 문자열)가 아니면 메시지 전체 무시, 그 마커가 그려지지 않으면 진입만)·`ls:setMode {nonce, mode: "basic"|"spec"}`, 송신 `ls:location {nonce, screenId, state, overlayId, markers:[{markerId, rect, visible}], content?}`(`content {rect, scroll, size}` = 활성 화면 페이지의 내용 영역 위치·페이지 스크롤 위치·내용 크기(scroll 너비·높이) — 플랫폼 자유 댓글의 좌표 변환·재배치 경고용, 계약 §4-11 2026-10-05; DOM에서 읽지 못하면 필드를 뺀다)·`ls:error {nonce, reason, …}`. `origin`·`source`·`nonce` 모두 검증, `targetOrigin`은 항상 플랫폼 origin.
- **headless**(`--headless`): 리뷰 문서를 열어 모든 화면·상태·오버레이에 진입하며 콘솔·페이지 에러 0과 위치 상태를 확인한다. 자식 프로세스(`lib/review/headless-run.js`)로 돌리고 결과를 분류한다(§4-8 결과 분류):

  | 갈래 | 판정 | 결과 |
  |---|---|---|
  | ⓐ 패키지 없음 | `require('playwright')`가 `MODULE_NOT_FOUND`이고 찾지 못한 대상이 `playwright` 자체 | 경고 + HANDOFF "headless 미실행 — playwright 패키지가 설치돼 있지 않다", 빌드 계속 |
  | ⓑ 로딩 고장 | 패키지는 있으나 내부 의존성 없음·로딩 예외 | 빌드 실패 |
  | ⓒ 브라우저 실행 실패 | 번들 Chromium·설치된 Chrome 두 시도 모두 실패 | 빌드 실패(시도한 브라우저와 `npx playwright install chromium` 안내) |
  | ⓓ 실행 중 오류 | 시간 초과·비정상 종료(**JSON을 냈어도 종료 코드가 0이 아니면**)·출력 파싱 불가 | 빌드 실패(종료 코드·stderr 첫 줄) |
  | ⓔ 검사 실패 | 실행했으나 에러·위치 불일치 | 빌드 실패 |

  통과하면 HANDOFF 정적 점검 결과에 `- [x] 리뷰 문서 headless 검사(…)`. `--headless`를 주지 않으면 "headless 미실행 — --headless를 주지 않았다"를 stdout 경고와 HANDOFF에 남긴다. 빌드 실패는 모두 산출물 없음.

## 산출물 구조 — 내보내기 한 번 = 내보내기 폴더 하나(계약 §4-8, 2026-10-25)

```
{out}/{종류}_v{version}[-draft]/                         내보내기 폴더(플랫폼에는 이것 하나를 올린다)
  {종류}_review_v{version}[-draft].html                   퍼블리싱 화면(--desc가 있을 때만, data-m 포함)
  {종류}_handoff_v{version}[-draft].desc.json             디스크립션 옆 사본(--desc가 있을 때만 — 퍼블리싱 파일 폴더 밖)
  {종류}_handoff_v{version}[-draft]/                      퍼블리싱 파일 폴더(개발자에게 넘기는 것 — spec 흔적 없음)
    *.html                 data-m·data-screen-id 제거, ?v= 통일
    resources/…            그대로
    HANDOFF.md
    CHANGELOG.md
```

- 안의 이름은 이전과 같다(`{종류}` = `structure.yml`의 `channel` — 퍼블 종류 front·admin). `out/` 바로 아래에는 내보내기 폴더만 생긴다 — Front·Admin·여러 버전이 쌓여도 폴더가 나란히 있을 뿐이다.
- 발행 위치(발행 기록 `outDir`·백업 `.bak-…`·임시 폴더 `.tmp-…`)는 내보내기 폴더다. 잔여물 검사는 `--out`과 내보내기 폴더 두 층, 같은 버전 검사·`--force`는 내보내기 폴더 이름으로.
- `--prev`는 내보내기 폴더도, 그 안의 퍼블리싱 파일 폴더도 받는다. 이전 배치(`out/` 바로 아래에 세 산출물이 나란히 — 2026-10-25 전 발행본)의 퍼블리싱 파일 폴더도 그대로 받는다(옆 사본은 두 배치 모두 퍼블리싱 파일 폴더의 형제). 내보내기 폴더 안에 퍼블리싱 파일 폴더가 없거나 둘 이상이면 거부.
- `--no-inline` 퍼블리싱 화면의 `<base href>`는 내보내기 폴더에서 퍼블 폴더까지의 상대 경로(한 층 깊어져 `../../front/` 모양).

**`HANDOFF.md`** — front-matter `version`·`channel`·`draft`·`builtAt`·`bindingRevision`·`bindingHash`(`registry.json`), 절 6개:
1. 폴더 구조 — 실제 파일 목록, 화면 페이지 표(페이지·화면 ID·`--desc`가 있으면 화면명), 미리보기 페이지
2. CSS/JS 로드 순서와 유지 원칙 — `structure.yml`
3. 화면별 인수 기준 — `--desc`의 `screen.info`·`cases`를 텍스트로(표 행은 `a | b`). 임시 퍼블리싱 파일이면 "인수 기준 없음"
4. 데모용 동작 — 반드시 교체 — `DEMO:` 주석(파일·줄·데모 동작·교체 지침)
5. 운영 데이터 확정 필요 항목 — `TBD:` 주석
6. 정적 점검 결과 — `pub-verify` 통과 항목·경고

**`CHANGELOG.md`** — `--prev`가 없으면 "최초 버전". 있으면:
- 파일 추가·수정·삭제(인계본끼리, `HANDOFF.md`·`CHANGELOG.md`·디스크립션 사본 `spec/desc.json` 제외). HTML의 `?v=` 값만 바뀐 파일은 수정으로 세지 않는다.
  - **바뀐 줄**(2026-10-29 `handoff-change-notes-fix`): **수정** 파일마다 이전 인계본의 같은 파일과 줄 단위(`lib/line-diff.js` — 의존성 없는 Myers)로 비교해 `- 바뀐 줄: 18, 21, 66–68, 40(앞에서 삭제), 끝(삭제)` 한 줄을 `CHG` 줄들 **앞**에 적는다(새 인계본 줄 번호, 연속은 엔 대시). `\n`·`\r\n`은 같은 개행이고 HTML의 `?v=` 값만 다른 줄은 세지 않으며 공백만 다른 줄은 센다. 바뀐 줄(추가·변경·삭제 자리)이 새 파일 줄 수의 절반 이상이면 `대부분 바뀜(312줄 중 190줄) — 파일 전체를 본다` 한 줄. 변경 주석 없는 수정 파일에도 적고, 추가·삭제·그대로 파일과 이진 파일(0 바이트가 든 것)에는 적지 않는다. 편집 거리가 3000을 넘는 파일은 가운데 구간 전체를 바뀐 것으로 본다(`대부분 바뀜`).
  - **변경 위치**(2026-10-29 `handoff-change-notes`, §4-6 `CHG`): 추가·수정 파일 아래 그 파일의 **이번 빌드 버전** `CHG v{버전}:` 주석(글 · 인계본 안의 줄 · 끝의 `(rf-…)`), 화면 페이지면 파일 옆에 화면 ID·이름. 다른 버전 `CHG`는 적지 않는다. 수정 파일에 이번 버전 `CHG`가 없으면 "변경 주석 없음", 바뀌지 않은 파일에 이번 버전 `CHG`가 있으면 "그대로" 줄 아래 "주석 버전 확인"(막지 않는다). 주석은 인계본에 그대로 남는다.
- **디스크립션 변경**(F-15): 디스크립션은 바인딩 이벤트가 아니고 퍼블 폴더 파일이 아니어서 위 둘로는 보이지 않는다(정책만 바뀐 버전이 "변경 없음"이 됐다). 이전 인계본의 `spec/desc.json`과 이번 빌드의 사본을 비교해 화면별로 **정책·동작 변경**(화면 이름·경로·그룹·화면 정보, 요소 설명 마커의 추가·삭제·제목·설명·상태 태그·오버레이, 정책, 인터랙션/케이스)과 **기록 변경**(히스토리)을 나눠 보인다 — 바뀐 텍스트 줄의 추가·삭제만 요약하고 전문은 사본에 있다. 화면 추가·삭제도 표시. 이전 인계본에 사본이 없으면 "디스크립션 비교 기준 없음", 이 빌드가 임시 퍼블리싱 파일이면 비교하지 않는다고 적는다. **정책만 바뀌어도 퍼블 종류 버전을 올린다**(§4-13, 보통 패치).
- 화면·마커 변경: 이전 `HANDOFF.md` front-matter의 `bindingRevision` 이후 로그에서 **퍼블리싱섹션 `apply`가 참조한 `issue`/`delete`**를 화면별로. 이전 `HANDOFF.md`에 front-matter가 없으면(구형) 생략하고 그 사실을 적는다.

## 빌드 교차 검증 (§4-8 정의, 2026-09-27)

`lib/cross.js`. 두 섹션을 모두 읽는 유일한 지점이라 여기서만 가능하다. **최종 퍼블리싱 파일(`--desc`/`--desc-dir`)에서만**, `pub-verify` 통과·레지스트리/로그 읽기 뒤·산출물 생성 전에 실행하며 레지스트리(`registry.json`, 읽기만)가 심판이다. 실패는 `BuildError`(산출물 없음), 통과 항목은 HANDOFF 정적 점검 결과에 `- [x] 교차 검증 ①…④`.

| | 검사 | 실패 예 |
|---|---|---|
| ① | 화면별 마커 집합 삼중 일치: 페이지 `data-m` = `map.yml` `markers` 키 = 기획 원본 `markers` 키(양방향 차이를 화면·번호로) | `① SVC-MO-02-00 마커 2: 페이지 data-m O / map.yml O / 기획 원본 X.` |
| ② | `map.yml` `states` 키 = 레지스트리 활성 상태, `overlays` 키 = 레지스트리 활성 오버레이(화면별, 양방향); 원본 항목의 `state` 태그 ∈ 그 집합 ∪ {default}, `overlay` 태그 ∈ 그 집합 | `② SVC-MO-01-00 마커 3: 기획 원본 태그 (state: empty)가 레지스트리 활성 상태(error, locked ∪ default)에 없다.` |
| ③ | 원본 화면 집합 = 퍼블 종류 화면 집합(양방향), 흐름 B면 `.desc.md` front-matter `page` = `map.yml` `page` | `③ SVC-MO-09-00: 기획 원본에만 있는 화면이다 — 퍼블 폴더에 화면 페이지가 없다.` |
| ④ | 양쪽 반영: 두 섹션 모두 `apply`한 **화면·마커** `issue` → 양쪽 원본에 존재, `delete` → 양쪽 부재(ⓐ 상태·오버레이는 원본에서 태그로만 나타나 시나리오만 있는 상태가 정당하므로 보지 않는다 — ②가 판정). ⓑ **빌드 제목 대조**: 기획섹션(2)이 `apply`한 모든 활성 마커(`relabel` 유무 무관) — 원본 제목(정규화) = 기획섹션 `apply`가 기록된 `issue`/`relabel` 중 로그상 마지막 값, 항목이 없어도 실패. 흐름 A·B 공통이며 빌드 경로에서 제목을 보는 실제 지점이다. 결번 처리로 무효화된 이벤트는 보지 않는다(§4-7-5) | `④ m1-1(issue marker SVC-MO-02-00/1): 기획 원본 제목 "메인 배너" ≠ 기획섹션 apply의 로그상 마지막 값 "대표 이미지".` |
| ⑤ | **역방향 반영**(2026-09-28): 퍼블 범위의 화면에 속하는 퍼블리싱섹션 발생 이벤트(`actorRoom: 3`)가 `binding pending --room 2 --scope <범위> --format json`에 남아 있으면 실패(항목 나열). 판정은 **그 CLI 결과만** 쓴다(결번 무효화·보상 해소 기준이 대기 목록과 같다 — 빌드가 다시 계산하지 않는다). 결과 `revision` ≠ 빌드가 검증한 revision이면 "검증 중 레지스트리가 바뀌었다 — 재시도", CLI 비정상 종료·파싱 실패·`items`/`revision` 누락은 빌드 실패. 기획섹션 발생 항목(`actorRoom: 2`)은 대상이 아니다 | `⑤ p3-promo(issue state HVM-BO-01-00/promo): 퍼블리싱섹션이 발생시킨 변경을 기획섹션이 반영(apply)하지 않았다 — …` |
| ⑥ | **정방향 반영**(2026-09-28): ⑤와 대칭 — 퍼블 범위의 화면에 속하는 **기획섹션 발생** 이벤트(`actorRoom: 2`, 특히 `change`의 이동·동작 변경)가 `binding pending --room 3 --scope <범위> --format json`에 남아 있으면 실패(항목 나열). ①(마커)·②(상태·오버레이)가 덮지 못하는 반영 누락을 막는다. 판정·`revision` 대조·CLI 실패 처리·주입점(`hooks.beforeForwardCheck`, `hooks.spawnPending` 공용 — 인자의 `--room`으로 구분)은 ⑤와 같다. 퍼블리싱섹션 발생 항목은 대상이 아니다. 이벤트가 없는 디스크립션 텍스트 변경은 막지 않는다. 해소는 퍼블리싱섹션이 apply-only manifest로 반영(수동 확인 유형이면 `--confirm 3=`) | `⑥ p2-move(change marker HVM-BO-01-00/1): 기획섹션이 발생시킨 변경을 퍼블리싱섹션이 반영(apply)하지 않았다 — …` |

- 리뷰 문서의 "불일치" 목록(경고)은 코드에 남아 있지만, 최종 퍼블리싱 파일에서는 ①·③이 먼저 실패하므로 경고 경로에 이르지 않는다. HANDOFF의 "디스크립션 내보내기에 이 화면이 없다" 경고도 같다(③이 먼저).
- ②의 "레지스트리에 없는 `map.yml` 상태"는 대개 `pub-verify`(빌드용 `binding verify` ①)가 먼저 잡는다.

### `--desc-dir` 사전 검증과 시점 대조 (§4-8, 2026-09-27)

흐름 B는 두 방어선이다 — ⑴ 빌드 초입의 `desc-verify check <dir> --binding <b>`(빌드용: pending 잔존·4분류·제목 대조·상태 일관성), ⑵ 교차 검증 ①~⑥. 흐름 A(`--desc <json>`)는 원본 HTML이 없으므로 사전 검증 없이 ④ⓑ의 제목 대조로만 덮는다.

1. `desc-verify check --binding`(CLI) — 실패하면 중단(이후 단계·훅은 부르지 않는다).
2. `desc-verify export --out <운영체제 임시 JSON>` — 실패하면 중단.
3. 원본 해시 대조: `check`와 `export`의 `sourceHash`가 다르면 "검증 중 원본이 바뀌었다 — 재시도".
4. `pub-verify check --binding`(빌드용).
5. 레지스트리·로그 읽기 → **세 값 대조**: `desc-verify check`·`pub-verify`·빌드 자신의 레지스트리가 보고한 `revision/hash`가 모두 같아야 한다 — 하나라도 없으면 "바인딩 상태를 대조할 수 없다(…) — 레지스트리 확인·복구 후 재시도", 다르면 "검증 중 레지스트리가 바뀌었다 — 재시도(desc-verify check revision … / pub-verify revision … / 빌드 레지스트리 revision …)". 어느 쪽이든 산출물 없음.
6. 교차 검증 → 이후 현행.

`desc-verify` 실행이 `Cannot find module`로 실패하면 빌드 오류에 "`tools/desc-verify`에서 `npm install`" 안내를 덧붙인다. 원본 해시 대조와 `export` 사이의 짧은 창은 닫히지 않는다(§8 알려진 한계). 테스트 주입점(CLI 인자로 노출하지 않음): `hooks.afterDescCheck(checkResult)`(check 직후·export 직전), `hooks.afterDescExport({ file, sourceHash })`(export 직후·pub-verify 직전), `hooks.afterPubVerify(verifyResult)`, `hooks.descVerifyBin`(실행기 교체).

## 퍼블 종류별 내보내기·기준 기획서 버전 (계약 §2-1·§4-8, 2026-10-23)

기획서는 프로젝트 하나(Front·Admin 화면이 함께 있다)이고 퍼블 종류는 Front·Admin이다(`tools/living/README.md` 2A).

- **종류별 추출**: 관문 세션(하네스 프로젝트)에서 빌드하면 `--desc` 내보내기(프로젝트 기획서 전체)에서 **이 퍼블 종류 접두어 화면의 디스크립션만** 쓴다(퍼블 폴더 → 기록의 `publish.{종류}`로 종류를 찾는다). 기록의 다른 종류 접두어 화면은 조용히 빼고 개수만 HANDOFF에 적는다. 어느 종류에도 등록되지 않은 접두어 화면은 남겨 교차 검사 ③이 오류로 잡는다("기획서 화면의 접두어 …가 프로젝트 기록의 어느 퍼블 종류(Front/Admin)에도 없다"). 옆 사본(`.desc.json`)도 거른 내보내기다 — 다음 빌드의 CHANGELOG "디스크립션 변경"이 같은 종류끼리 비교한다.
- **교차 검사 ③**: 퍼블 폴더의 화면은 모두 이 종류 범위 안이어야 한다(밖이면 "퍼블 폴더의 화면이 Front 퍼블 종류 범위(접두어 […]) 밖이다"). 관문 세션 밖(기록 없음)에서는 이전처럼 `structure.yml` `screenPrefixes` 범위 밖 기획서 화면도 오류다.
- **기준 기획서 버전**: `--room2-version`이 HANDOFF front-matter `specVersion`, 앞부분 "기준 기획서: 1.1 · Front 화면 2개의 디스크립션(접두어 SVC-WB) — 기획서의 다른 퍼블 종류 화면 1개는 제외" 줄, 퍼블리싱 화면 머리의 `기획 1.1` 태그, 발행 의도 기록(`specVersion`)에 남는다. 흐름 A 기획서 파일의 `living-spec-version`(앞의 `v`는 무시)과 다르면 막지 않고 경고한다 — 최신 기획서가 v1.2여도 v1.1 기준으로 발행할 수 있다.
- **반영 항목**: 최종 내보내기는 이 종류 대상 반영 항목과 대상 미결정 큐 항목만 본다(`spec` 대상·다른 종류 대상은 막지 않는다 — §4-12). **두 미정 상태**: 대상 미결정(`decide` 전)은 모든 종류를 막고, **이 종류의 화면 미정**(`decide …=admin@?`)은 그 종류만 막는다 — 거부 문구가 둘을 구분한다("대상 미결정 … 먼저 `decide`" / "Admin 화면 미정 … `decide …=admin@<화면 ID>`로 채우세요"). HANDOFF 반영 항목 절의 "같은 댓글의 대상별 상태"에는 화면 미정 대상이 "Admin: 화면 미정"으로 보인다. `@?`는 공동 발행 스위치가 아니다(다른 종류의 `--prev`·버전에 영향 없음).

## 퍼블 범위 (§4-3·§4-5·§4-8, 2026-09-28)

공용 `binding/`에 퍼블 종류가 둘 이상(Front `HVM-MO` + Admin `HVM-BO` 등)이면 퍼블 종류마다 `spec/structure.yml`에 `screenPrefixes: [HVM-MO]`를 둔다(화면 페이지의 `data-screen-id` 접두어는 전부 이 목록 안이어야 한다 — 아니면 `pub-verify` 구조 실패).

- 빌드는 `screenPrefixes`를 **시작할 때 한 번** 읽어 같은 값을 모든 단계에 넘긴다: 흐름 B `desc-verify check --binding --scope` 사전 검사 → `pub-verify`(빌드용 `binding verify --scope`) → 교차 검증 ①~⑥(③ 범위 밖 화면 실패, ④ 존재·제목 대조는 범위 안 화면의 이벤트만, ⑤·⑥ `pending --scope`) → 공개 직전 `binding verify --scope` 재검증. `desc-verify`·`pub-verify`가 실제로 쓴 범위와 빌드가 다시 읽은 퍼블 폴더의 범위를 대조해 다르면 "검증 단계의 퍼블 범위가 다르다 … 재시도"로 중단한다.
- `screenPrefixes`가 없으면 범위를 넘기지 않는다 — 단일 접두어 레지스트리에서는 현행 그대로, **다접두어 레지스트리에서는 `pub-verify`가 "`--scope` 필요"로 실패**한다(조용히 통과하지 않는다).
- **정책**: 다른 퍼블 종류의 반영 대기는 허용한다(Admin의 미반영 변경이 Front 인계를 막지 않는다). **진행 중 작업(pending manifest)은 전역으로 모든 빌드를 차단**한다.
- stdout JSON에 `scope`(범위가 없으면 `null`).

## 바인딩 상태 일관성 (§4-8, 2026-09-26)

한 번의 빌드가 서로 다른 바인딩 상태를 섞어 판정·기록하지 않도록 세 번 대조한다.

1. `pub-verify`(빌드용)가 통과시킨 `bindingRevision`/`bindingHash`와 빌드가 읽는 `registry.json`의 `revision`/`hash`를 대조 — 다르면 흐름 B와 같은 "검증 중 레지스트리가 바뀌었다 — 재시도(값 나열)"로 중단(2026-09-27, `compareBindingStates` 공용).
2. 읽은 로그의 이벤트 수가 그 `revision`과 같은지 확인 — 다르면 "로그 길이와 revision 불일치"로 중단.
3. **공개 직전 재검증**: 임시 폴더 완성·자기 검증 뒤 `rename` 직전에 빌드용 `binding verify --room 3 --ids <같은 ids>`를 다시 실행해 `ok`이고 `revision`/`hash`가 최초 검증값과 같은지 확인 — 아니면(예: 그 사이 `plan`만 생겨 pending이 남음) 임시 폴더를 지우고 중단한다. `HANDOFF.md` front-matter의 `bindingRevision`/`bindingHash`는 이 값과 같다.

중단하면 산출물(최종·`.tmp-*`)이 남지 않는다. **남는 창**: 재검증과 `rename` 사이의 짧은 구간은 남는다(§8 알려진 한계) — 재확인은 창을 줄일 뿐 없애지 못하므로, 빌드는 다른 세션이 바인딩 작업을 하지 않는 때에 돌리는 것이 안전하다. 테스트용 훅(`beforeRegistryRead`·`beforeLogRead`·`beforePublishCheck`)은 `build(options, hooks)`의 옵션 객체로만 받고 CLI 인자로 노출하지 않는다.

## 테스트

- `test/build-id-marker.test.js`(3건, 2026-10-18): 리뷰 문서의 `living-build-id` 표시가 HANDOFF 빌드 ID·옆 사본 빌드 ID와 같다(미리보기용·최종본), 두 빌드는 ID가 다르고 직전 빌드 ID가 이어진다, 인계본 폴더 안(HANDOFF·CHANGELOG 제외)에는 표시가 들어가지 않는다.

```sh
cd tools/pub-build && npm test
```

검증 실패 시 산출물 없음, 자기 검증 실패 주입(속성 제거 스텁) 시 최종·임시 폴더 없음, 같은 버전 거부·`--force` 교체 순서(파일 시스템 상태로 확인), ② rename 실패 주입 시 백업 복원, 잔여물 거부, draft/최종, 인계본 내용(`?v=` 통일·원문 보존), `HANDOFF.md` 절·표, `--prev` 두 번째 빌드의 `CHANGELOG.md`, `--desc` 반영을 확인한다.

흐름 B·교차 검증(`test/flow-b.test.js`, `test/cross.test.js`): 바인딩 CLI + `pub-verify` + `desc-verify`를 모두 CLI로 부르는 흐름 B 실제 체인(정상·`.desc.md`만 반영한 부분 실패 → 재개·제목 불일치), `--desc-dir` 빌드와 교차 검증 ①②③④ 각 실패(흐름 B 사전 검증 + 같은 원본의 흐름 A JSON 경로)·정상, 제목 회귀(relabel 없는 제목 불일치 — 흐름 B 사전 검증·흐름 A ④ⓑ), ④ⓐ 완화(태그 없는 상태), 시점 대조(훅 안에서 실제 `plan → commit → apply`로 revision을 올리는 경계·값 누락 주입·원본 해시), 사전 검증 실패 시 훅 미호출, `desc-verify` 미설치 안내, 그리고 `cross.js` 단위. 최종 퍼블리싱 파일을 만드는 테스트의 기획 원본은 `test/desc-helper.js`가 `desc-verify` fixture를 내보낸 것이며, 마커 제목은 `registerChannel`의 발급 제목(`요소 {n}`)으로 바꿔 퍼블 종류·레지스트리와 일치시킨다. 브라우저 테스트는 고정 대기 없이 조건 대기(활성 iframe·해시·로드 완료·토스트, 어댑터는 표지 메시지 왕복)만 쓴다.

리뷰 문서(`test/review*.test.js`, `test/adapter.test.js`): `spec-verify export` 출력을 **그대로** `--desc`에 넣는 통합(iframe 수·`<base href>`·`ls-binding`·내장 JSON·불일치 경고), 옛 맵 형식·`order` 불일치 거부, `--inline` data URI·단일 파일 검사·오프라인 경고, 공동 발행(파일 rename 실패 시 폴더까지 복원, 폴더만·파일만 있을 때 거부/`--force`, `.bak-*` 파일 잔여물), headless 미실행 경고. 뷰어 순수 함수(딥링크·시나리오 파서·필터·진입 판정·좌표·클리핑)와 어댑터 부정 테스트(잘못된 origin·다른 source·틀린 nonce → 핸들러·송신 없음, 파라미터 없으면 비활성, `targetOrigin` 고정)는 브라우저 없이 돈다. **Playwright가 있으면** 추가로 `--headless` 실제 실행, `--inline` 파일을 옮겨 오프라인으로 열기(콘솔 에러·요청 실패 0), 두 origin(로컬 http 서버 두 개)에서 부모 프레임 ↔ 리뷰 문서 `postMessage` 왕복을 돌린다 — 없으면 `test.skip`으로 사유를 출력한다.


## 발행 안전(계약 §4-8, 2026-10-13)

산출물 목록: 디스크립션 빌드 = 인계본 + 리뷰 문서 + 옆 사본, 임시 빌드 = 인계본 하나. 관문 세션 안의 발행은 `.living/publish.journal.jsonl`(해시 사슬)에 의도 기록 → 같은 이름 기존 산출물 이름 바꿔 백업(`.bak-{빌드 ID}-n`) → 전부 이동·해시 확인 → 완료 기록 → 백업 정리 순서로 한다. 완료 기록 전 오류는 백업으로 복원(중단 기록), 완료 기록 뒤 정리 실패는 새 발행본을 유지하고 "정리 필요"로 보고한다. 판정(`living handoff verify`·`doctor`·`--prev`·같은 이름 재발행): 정상 발행본 / 미완성 발행 / 확인 필요 / 기록 이전 발행본 — 기록이 없다는 이유만으로 "기록 이전"으로 보지 않는다(HANDOFF가 새 방식 표시 없는 이전 형식일 때만). `--prev`의 옆 사본은 이전 HANDOFF의 빌드 ID·사본 해시와 짝이 맞을 때만 비교하고(빌드 시작·공개 직전 재대조), 아니면 "디스크립션 비교 기준 없음".

**디자인 이후 표시 누락 경고(계약 §4-12, 2026-10-14)**: 관문 세션(하네스 프로젝트)에서 빌드하면 `warnings`에 "디자인 이후 표시 누락 — Front: …"을 더한다(막지 않는다) — 퍼블 페이지와 대응이 확인된 화면(같은 화면 ID이고 대응표에 그 페이지 파일이 있음)인데 기획서 `article`에 `data-spec-designed`가 없을 때. 대응을 확인할 수 없는 화면은 세지 않는다. 판정 코드는 `tools/living/lib/designed.js`(`living doctor`와 공용).

**남은 뷰어 항목(계약 §4A-5, 2026-10-14 `viewer-remaining`)**: 리뷰 문서 뷰어와 기획서 뷰어(템플릿 뷰어 구간 1.4.0)가 같은 기준으로 ① **화면목록 상태·오버레이 표시명**(F-12) — 표시명이 앞, ID는 보조(`.sid`)로 보이고 표시명이 없으면 두 뷰어 모두 ID(오버레이는 `{화면}--…` 전체) 하나만 보인다. 리뷰 문서는 디스크립션 내보내기의 `states`·`overlays`(`[{id, label}]`, §4B-3)를 읽고 키가 없는 이전 내보내기도 오류 없이 ID로 보인다(빌드 시점의 이름으로 고정). **흐름 A 내보내기가 아직 이 필드를 싣지 않는다** — 싣게 하려면 절별 지문 계산(`tools/living/lib/snapshot.js` `screenParts`)이 새 키를 `screen` 부분 지문에 섞지 않게 막아야 해서 후속 결정 대기 ② **선택 표시**(F-22) — 디스크립션 항목을 누르면 항목(`.sel`)과 대응 배지가 함께 강조되고, 다른 항목을 고르면 옮겨 가며 화면·상태·오버레이가 바뀌면 풀린다(인쇄에서는 보이지 않는다) ③ **배지 추적**(F-19, 기획서 뷰어) — 화면목록 토글·폭 전환 동안 프레임마다 다시 계산하고 `transitionend`(또는 상한 450ms)에 멈춘다(상시 루프 아님, 리뷰 문서는 같은 지연이 재현되지 않았다) ④ **히스토리 최신순**(H-01) — 보일 때만 정렬한다: 버전 내림차순 → 같은 버전은 일자 내림차순 → 버전을 읽을 수 없는 행(`{{VERSION}}`·빈 칸·`-`)은 원래 순서를 뒤집어 맨 아래(`logic.js` `historyOrder`, 템플릿에 같은 함수). 원본 파일·내보내기·지문·CHANGELOG의 행 순서는 그대로이고 실행 중 DOM 행에 `data-orig-index`가 남는다. 시험: `test/viewer-remaining.test.js`.

**직전 빌드 ID(계약 §3-2-1, 2026-10-15 `git-sync-ready`)**: `--prev`로 준 인계본을 정상 발행본으로 판정해 쓸 때(관문 세션 밖의 라이브러리 호출은 판정 없이 HANDOFF의 표시) 그 인계본의 빌드 ID를 새 HANDOFF front-matter `prevBuildId`·본문 한 줄("빌드 ID … · 직전 빌드 ID …")·발행 기록(의도)의 `prevBuildId`와 결과 JSON에 남긴다. `--prev`가 없거나 첫 빌드, 이전 형식 HANDOFF(빌드 ID 표시 없음 — "기록 이전 발행본")는 `null`이다. 판정이 정상이 아니면(미완성 발행·확인 필요) 지금처럼 `--prev`를 거부한다. 플랫폼 업로드 검사 "직전 빌드 = 플랫폼 최신 빌드"(9나-2)가 이 값을 쓴다. 발행 기록의 출력 위치(`outDir`)는 프로젝트 안이면 프로젝트 기준 상대 경로로 남는다(Git 클론·위치 이동에도 맞는다).

**요소 연결(계약 §4-10 "요소 연결"·§4-11 "요소 연결 메시지" 2026-11-18, `element-anchor-doc`)**: 리뷰 문서를 조립할 때 화면 페이지(`srcdoc`)마다 **1부터** 요소 번호 `ls-e1`을 페이지 원문(인라인·`<base>`·이스케이프 전)에 붙이고 가드 스크립트를 머리 앞쪽에 넣는다. 바깥 틀(뷰어 화면)에는 번호가 없고 본문 끝에 요소 응답 스크립트(에이전트) 하나 — 구현은 `tools/pub-common/lib/element-number.js`·`element-agent.js`. 인계본 페이지 파일에는 넣지 않는다. 뷰어 쪽은 `__lsReview.idle()`(진행 중인 진입이 끝나면 풀리는 약속) 하나만 더했다 — 에이전트가 `ls:goto`의 `element`를 진입 뒤에 처리하려고 쓴다. 번호·스크립트를 걷어내면 요소 연결이 없던 빌드 결과와 같다. 플랫폼 쪽(댓글 쓰기 모드·핀)은 `element-anchor-platform` 브리프. 시험: `test/element-anchor.test.js`(구조 · 예제 기획서 둘·퍼블 리뷰 문서 셋을 원본과 나란히 열어 `ls:location`·화면 캡처·DOM 모양·문서 자신의 이동이 같음 · 메시지 — 실제 브라우저, 다른 출처 두 개의 플랫폼 역할 장치 `test/anchor-harness.js`).

**폭 정리(계약 §4A-5 2026-10-29, `viewer-width`)**: 리뷰 문서 뷰어 디스크립션 폭 400 → 360, 헤더 오른쪽 묶음 끝(PC/모바일 전환 뒤)에 **디스크립션 접기** 버튼(`lsr-desc-btn`, `aria-expanded`/`aria-controls`) — 화면목록 접기와 같은 틀(전환 .15s, 배지는 `el.wrap` 크기 관찰로 도중에도 따라감), 기억하지 않고 열림으로 시작, 좁은 창(≤1100px)·인쇄에서는 버튼이 없고 접힘 클래스는 영향이 없다. 접힌 동안 배지로 항목을 고르면 펼친다(자동 펼침은 이 경우뿐). 시험: `test/viewer-width.test.js`.

**뷰어 개선 2차(계약 §4A-5 2026-10-15, `viewer-remaining-fix`)**: ① 리뷰 문서 화면목록이 흐름 A 내보내기의 `states`·`overlays`로 표시명을 보인다(샘플: 로그인 "입력 오류"·"계정 잠김", 회원목록 "삭제 확인") ② **CHANGELOG** "정책·동작 변경"의 화면 정보 줄에 상태·오버레이 표시명 변경(`상태 표시명 변경(error): 입력 오류 → 입력 실패`)이 오른다 — 두 사본 모두 `states`·`overlays`가 있을 때만 비교하고 한쪽에 키가 없으면 변경으로 세지 않는다 ③ **배지 양방향(F-22 확장)** — 배지를 클릭해도 항목과 함께 선택되고(다시 누르면 해제·다른 것을 고르면 이동·화면/상태/오버레이가 바뀌면 해제), 리뷰 문서도 배지에 마우스를 올리면 대응 항목을 강조한다 ④ **마커 색·화면목록 아이콘 통일** — 리뷰 문서를 기획서 뷰어 규칙에 맞춘다: 일반(주황) → 마우스 올림(반투명 + 주황 테두리 2px) → 선택(붉은색 + 붉은 테두리 3px), 화면목록 접기·펴기 아이콘(같은 SVG)과 펼침 상태(`aria-expanded`)·접힘 색. 시험: `test/viewer-remaining.test.js`.
