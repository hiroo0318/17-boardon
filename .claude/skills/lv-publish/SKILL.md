---
name: lv-publish
description: >-
  확정된 기획서(기획섹션 와이어프레임 + 디스크립션)와 디자인 입력을 받아, 같은 식별자
  (화면 ID·data-m 마커·상태·오버레이)를 가진 퍼블리싱섹션 퍼블 폴더(페이지 HTML +
  resources/ + spec/)를 일반 퍼블 관행대로 저작하는 퍼블리싱섹션 스킬(흐름 A 전용).
  공용 binding/에 퍼블리싱섹션 반영(apply)을 pub-verify 검증과 함께 기록하고,
  리뷰 문서·퍼블리싱 파일 합성은 pub-build 명령을 안내한다. 호출 대상 — 기획서가 확정돼
  디자인·퍼블을 시작할 때, 퍼블리싱섹션 반영 대기 목록(binding pending --room 3)을
  처리할 때, 기획 변경(식별자 추가·삭제·이동·동작 변경)을 퍼블 폴더에 반영할 때.
  호출하지 않는 경우 — 내 퍼블 폴더를 기획 대상으로 등록하는 흐름 B(living-spec의
  publishing-first), 기획서 작성·디스크립션 수정(living-spec), 확정 뒤 별도로 만드는
  고도화 데모·프로토타입(범위 밖), 개념 질문·계약 검토.
---

# living-publish — 퍼블리싱섹션 퍼블 폴더 저작 (Living Plan 계약 기준)

> **말투**: 사용자에게 보이는 말(질문·안내·진행 중 메시지·요약·결과 보고)은 한국어로 쓴다. 식별자·명령·파일 이름·JSON은 그대로 둔다.

> 이 스킬은 `living-plan-design.md`의 퍼블리싱섹션 계약(§4), 공유 식별자·발급 계약(§4-3, §4-7), 바인딩 계약(§4B), 반영 큐(§4-12)를 따른다. 계약이 바뀌면 이 문서도 함께 갱신한다. 스킬은 기존 도구를 **호출만** 한다 — `spec-verify`(기획서 읽기), `binding`(반영 기록), `pub-verify`(검증기), `pub-build`(합성·인계 — 안내만). 도구는 통합 명령 `living`으로만 부른다(아래 "명령 호출").

## 용어 정리

- **퍼블 종류(Front / Admin)**: 퍼블 산출물의 분류(계약 §2-1). 프로젝트마다 Front·Admin이 각각 있을 수도 없을 수도 있고, 종류마다 독립 퍼블 폴더·`spec/`·버전을 가진다. 종류 간 `resources/`를 공유하지 않는다. 기획서는 프로젝트 **하나**(Front·Admin 화면이 함께 있다)이고, 어느 화면이 어느 종류인지는 화면 ID 접두어와 프로젝트 설정이 정한다. 사용자에게 "채널"이라는 말을 쓰지 않는다.
- **화면 페이지 / 미리보기 페이지**: 화면 페이지는 `<body data-screen-id>`와 `spec/{page}.map.yml`을 가진 페이지. 미리보기 페이지는 공통 팝업·얼럿을 따로 보여주는 페이지(`structure.yml`의 `previewPages`) — `data-screen-id`·`data-m`·`map.yml`이 없다.
- **`map.yml`**: 페이지와 기획섹션 식별자의 매핑(§4-5) — `screenId`, `page`, `markers`(번호 → 셀렉터), `overlays`, `states`. 설명은 쓰지 않는다.
- **`states.apply` 시나리오**: 기본 상태에서 그 상태로 가는 동작 목록(`show`/`hide`/`addClass`/`removeClass`/`setValue`/`click`/`call`). 리뷰 문서가 이것을 재생해 상태를 보여준다. **`call`은 `call 함수경로(단순 값 인자, …)` 형태만**(예: `call showLocked()`·`call app.ui.open("x", 1)` — 인자는 문자열·숫자·true·false·null만, 계산·식별자 인자·여러 문장은 빌드 전에 거부된다). **플랫폼은 문자열을 실행하지 않는다** — 이미 올라간 퍼블리싱 화면은 새 버전으로 다시 내보내 올려야 반영된다.
- **대기 목록**: 퍼블리싱섹션이 아직 반영하지 않은 변경 이벤트(`binding pending --room 3`, §4-7-5). 파일로 따로 관리하지 않는다.
- **반영(`apply`)**: "이 섹션이 그 변경을 자기 산출물에 반영했다"는 로그 기록. 검증기(`--check 3=pub-verify`)를 통과해야만 기록된다.
- **임시 / 최종 퍼블리싱 파일**: `pub-build`에 기획섹션 디스크립션(`--desc`)이 없으면 임시 퍼블리싱 파일(`…-draft/`), 있으면 최종 퍼블리싱 파일 + 리뷰 문서(교차 검증 ①~⑥ 통과가 조건).
- **리뷰 문서**(플랫폼·문서 머리에서는 **퍼블리싱 화면**이라 부른다 — 파일 이름은 그대로 `_review_v…`): 그 퍼블 종류의 페이지를 조립하고 기획서에서 그 종류 화면의 디스크립션만 마커로 겹친 단일 HTML — 디자인 이후의 "최종 기획서"(§4-8 출력 1). `pub-build`가 만든다.

## 이 스킬이 만드는 것

§4-1 **퍼블 폴더** 하나다. 기획섹션과 반대로 **생김새를 결정한다**(기획서는 생김새를 정하지 않는다). 식별자·상태·오버레이·동작·데이터는 기획서를 따른다.

```
{퍼블 폴더 — front/ 또는 admin/}/
  {page}.html            화면마다 하나, 평면(하위 폴더 페이지 없음), include 없음
  {popup}.html           공통 팝업·얼럿 미리보기 페이지(previewPages)
  resources/css|js|images|fonts/
  spec/structure.yml     퍼블 구조 설정(1단계에서 사용자와 확정)
  spec/components.md     반복 UI 블록 규율
  spec/{page}.map.yml    화면 페이지마다 하나(파일명 = 페이지 파일명)
```

리뷰 문서·퍼블리싱 파일·`HANDOFF.md`·`CHANGELOG.md`는 **만들지 않는다** — 전부 `pub-build`의 산출물이다. 고칠 것이 있으면 원본(페이지·`spec/`)을 고치고 다시 빌드한다. 시작 템플릿은 이 스킬의 `assets/`에 있다(`structure.yml`, `components.md`, `page.html`, `page.map.yml`, `alert-popup.html`, `manifest.sync.json`).

## 명령 호출 — 통합 명령 `living` (계약 §3-4-3·§3-4-4)

- **통합 명령 경로**: 이 문서의 `living`은 macOS `.living/bin/living`, Windows `.living/bin/living.cmd`(확장자까지 적어 부른다 — 프로젝트 루트 기준 — PATH에 기대지 않는다; `--check`·`capture --` 안의 명령도 같은 경로)다. 하네스 1.0 고정 사본(원본 `living-publish`). <!-- living:command-path -->
- 도구는 **통합 명령 `living`으로만** 부른다: `living <도구> <하위 명령> … --expect 1.0`. 이 스킬의 기대 버전은 **`1.0`**이며 모든 명령에 `--expect 1.0`을 붙인다. 도구 실행 파일을 직접 부르지 않는다. 아래 절차에서 `binding pending …`·`pub-verify check …`처럼 도구 이름만 적은 명령도 같은 형태로 부른다(`pub-build`는 `living build <퍼블 폴더> …`). `--check`에 넘기는 검증기 명령도 `living … --expect 1.0`이다. **`--check`에 넘기는 검증기 명령의 `living`은 바꾸지 않고 그대로 적는다** — 통합 명령이 이 PC에서 실행 가능한 호출로 바꿔 넘긴다(Windows 포함). 바깥의 `living binding apply …`만 프로젝트 명령(macOS `.living/bin/living`, Windows `.living/bin/living.cmd`)으로 부른다.
- **작업 등록**: 저작을 시작할 때(0단계 확인과 3단계 1번 `binding recover` 뒤, 퍼블 폴더·바인딩을 바꾸기 전) 작업 토큰을 받는다 — `living work start --binding binding --scope 3/<종류> --owner <사람 이름> --expect 1.0`. `--owner`는 **사람 이름**이다 — 대화·`PROJECT_CONTEXT.md`에 있는 그 기획자의 이름을 쓰고, 없으면 작업을 시작할 때 **한 번** 묻고 그 프로젝트에서 재사용한다. 확인자(`--confirmed-by`)와 같다고 가정해 자동으로 넣지 않는다. `<종류>`는 `front` 또는 `admin`이다(`living doctor --binding binding`의 `publish` — 퍼블 폴더가 있는 종류만).
  - 이후 이 작업의 변경 명령(`binding plan`·`commit`·`apply`·`cancel`, `spec-verify export --out`, 빌드)에는 `--work <토큰>`을 붙인다. 명령의 실제 변경 범위(`binding apply`는 manifest 이벤트의 섹션·화면 접두어 — 이 스킬의 manifest는 `actorRoom: 3`뿐이라 `3/<종류>`)가 토큰 범위 밖이면 거부된다.
  - `binding recover`는 **작업 등록 전에 토큰 없이** 부른다(범위가 이 작업보다 넓을 수 있다).
  - 저작이 끝나면(5단계 `apply`와 검증 뒤, 또는 작업을 멈출 때) `living work end <토큰> --binding binding --expect 1.0`. 실행 중인 명령이 있으면 거부되므로 끝난 뒤 다시 부른다. 토큰은 PID와 무관하게 남으므로 **반드시 `work end`로 해제한다.** 같은 출력 폴더·같은 버전의 빌드는 동시에 하나만 돈다.
- **프로젝트 판별**: 현재 작업 폴더가 아니라 **인자 경로의 실제 경로**에서 `.living/`을 가진 가장 가까운 상위 폴더다. `.living/` 기록이 없거나 읽을 수 없거나, 상태가 `ready`가 아니거나(초기화 미완), 기대 버전이 호환 표에 없거나, 관리 영역 안에 심볼릭 링크가 있으면 명령은 **아무것도 바꾸지 않고 중단**한다(종료 2) — 사유를 그대로 사용자에게 전하고 멈춘다. 우회 옵션·환경변수는 없다.
- **거부·잠금**: 같은 범위에 다른 등록이 있으면 명령이 거부된다(종료 1) — `living work list --binding <binding/>`의 결과(공개 id·소유자·경과 시간·실행 등록·해제 미완)를 사용자에게 보이고 멈춘다. 거부 문구와 목록에는 등록의 **공개 id**(`w-…`·`a-…`)만 나온다 — 이것은 토큰이 아니며 `--work`에 넣지 않는다(넣어도 통과하지 않는다). 대상이 바뀌었다는 중단(종료 2, "대기 중 대상이 바뀌었다"·"등록 뒤 범위 근거 입력이 바뀌었다")은 다른 세션이 같은 입력을 바꾼 것이다 — 사유를 전하고 상태를 다시 확인한 뒤 다시 실행한다.
- **죽은 등록의 수동 해제**(실행 등록의 프로세스가 죽어 같은 범위가 막힌 경우): ① `living work inspect <id> --binding <binding/>`로 부분 변경 상태(치환 실행 기록·빌드 임시 폴더·pending manifest)와 상태 지문을 얻어 **그 결과를 사용자에게 보인다**(지문은 그 상태가 확인 뒤 바뀌지 않았음만 보장하며 산출물 내용의 옳고 그름은 보지 않는다) ② 사용자가 확인하면 `living work release <id> --binding <binding/> --confirmed-by <이름> --seen <지문> --expect 1.0` — 확인 뒤 상태가 바뀌었으면 거부되므로 ①부터 다시 한다 ③ 부분 변경은 각 도구의 복구 명령(`binding recover`, `sync-subst restore` 등)으로 처리한다. `work list`가 "해제 미완"을 보이면 그 안내(완료 기록 보충 또는 `inspect`부터 재조사)를 따른다. 보유자가 죽은 프로젝트 잠금(`living unlock --binding <binding/> --confirmed-by <이름> --expect 1.0`)도 **사용자가 확인한 뒤에만** 정리한다.
- **토큰은 권한 증명이 아니라 소유 선언이다** — 인증이 아니라 실수로 인한 작업 탈취를 줄이는 장치다. 토큰은 **`work start` 출력에서만** 받아 이 세션의 `--work`에만 쓴다(목록·거부 문구·파일에서 얻으려 하지 않는다 — 거기에는 없다). 관문은 다른 세션이 토큰을 쓰는 것을 막지 못한다. **관리 영역(`binding/`·퍼블 폴더·기획 원본·`.sync-backup/`·`.living/`) 편집은 스킬(작업 등록)을 통해서만 한다 — 관문은 이를 강제하지 못한다**(도구를 거치지 않는 손 편집은 관문이 보지 못한다).

## 완료 선언·체크포인트 (계약 §3-4-5)

해시는 "이후 바뀌지 않았다"의 증거이지 "할 일을 다 했다"의 증거가 아니다. **자동 검증은 구성물의 존재·형식·변경 여부까지이며 기획적 완성도는 증명하지 못한다 — 완료 선언은 작업자(이 스킬과 사용자)의 책임이다.** `living work start`가 범위 안 입력 전체를 **기준선**으로 기록한다.

- **변경 의도 선언**: 저작을 시작할 때(작업 등록 직후) `living work plan <토큰> --binding binding --screens <화면 ID,…> --change <구성물,…> [--expect-result "<확인할 결과>"] --expect 1.0`. 구성물은 퍼블 페이지 `page`·`spec/{page}.map.yml` `map`, 공통 자원(공통 CSS·JS·이미지·미리보기 페이지 등)은 `channel-assets`다. 자동 대조가 없는 확인(문구 톤·동작 의미 등)은 `--expect-result`로 "확인할 결과"를 적는다. 도중에 바꿀 화면·구성물이 늘면 `--add`로 더한다 — 기준은 기준선(또는 직전 체크포인트)이며 추가 시점 파일로 바뀌지 않는다. 퍼블 폴더의 **첫 페이지**를 만드는 작업(공통 CSS·JS·이미지가 새로 생김)에서는 `page`·`map`과 함께 `channel-assets`도 선언한다.
- **단위 완료마다 체크포인트**: `living checkpoint <토큰> --binding binding --expect 1.0`(빌드 전 — 빌드용 검증기). 선언한 구성물이 기준에서 실제로 바뀌었는지(그대로면 "선언했으나 그대로인 구성물"), 선언 밖 변경이 없는지("선언 밖 변경" — 의도한 변경이면 `work plan --add`로 명시), 검증기를 통과하는지 확인하고 스냅숏을 남긴다. 거부 사유를 그대로 사용자에게 전하고 저작을 마치거나 선언을 고친다. "검증 중 입력이 바뀜 — 재시도"(종료 2)면 한 번 다시 부른다. 체크포인트가 생기면 선언은 닫힌다 — 다음 저작은 새 `work plan`으로 시작한다.
- **반영 전**: `binding apply` 직전에 `living checkpoint <토큰> --for apply --operation <operationId> --binding binding --expect 1.0`(대상 섹션 = 그 작업의 남은 섹션, 섹션마다 반영용 검증기; manifest 반영 이벤트의 화면은 선언 화면 안이어야 한다). `apply`는 같은 작업의 반영 전 체크포인트와 입력이 같을 때만 진행하고(빌드 전 체크포인트·다른 작업의 체크포인트로는 거부), 도중(검증기 실행 직전·로그 기록 직전)에 입력이 바뀌면 그 섹션을 기록하지 않는다.
- **부분 반영 재개**: 앞 섹션만 기록되고 중단됐으면 선언 없는 `living checkpoint <토큰> --for apply --operation <operationId> --binding binding --expect 1.0`(대상 = 남은 섹션, 승인 화면은 직전 반영 전 체크포인트에서 승계 — 넓히지 못한다)를 만든 뒤 **남은 섹션만** `--check`로 다시 `apply`한다. 저작물을 더 바꿨다면 새 `work plan`부터 한다.
- **반영 뒤 빌드 전**: 선언 없는 `living checkpoint <토큰> --binding binding --expect 1.0`를 만든다(반영이 바인딩을 바꿨으므로 반영 전 체크포인트는 빌드에 쓰이지 않는다). 선언 없는 체크포인트는 저작물 변경이 없을 때만 생긴다.
- **변경 주석(`CHG`, 계약 §4-6 — 2026-10-29)**: 퍼블 소스를 고칠 때마다(**댓글 반영이든 기획자 직접 수정이든 모두**) 사람이 인계받아 찾아야 할 변경 단위마다 고친 요소·규칙·블록 **바로 앞**에 한 줄 — HTML `<!-- CHG v{버전}: 바뀐 내용 -->`, CSS·JS `/* CHG v{버전}: 바뀐 내용 */`. 버전은 **이 변경이 실려 나갈 퍼블 버전**(이번에 내보낼 버전 — 정책만 바뀌어도 버전을 올린다), 끝에 `(rf-003)`처럼 반영 항목 번호를 붙일 수 있다(필수 아님). 같은 자리를 다음 버전에서 다시 고치면 옛 `CHG`를 새 버전의 것으로 **바꾼다**(한 자리에 최신 하나). **문장은 "어느 영역의 무엇이 어떻게"를 사람 말로 한 줄**(계약 §4-6 문장 규칙, 2026-11-17) — 좋은 예 `조회 조건 옆에 도움말 추가` · `만료 쿠폰을 숨기지 않고 '만료' 상태로 표시`, 나쁜 예 `마커 추가` · `rf-001 반영` · `수정`. 여러 화면에 같은 변경이면 **같은 문장**을 쓴다(빌드가 한 줄로 묶는다). 화면 이름은 빌드가 붙이므로 문장에 쓰지 않고, 내부 번호(마커·기록 번호)도 쓰지 않는다. 최종 내보내기 전에 빌드 경고 "설명 없는 수정"을 없앤다 — 실제 변경을 확인해 주석을 보충한다(추측으로 쓰지 않는다). 디스크립션만 바뀐 변경은 소스가 그대로라 주석이 없다. 빌드가 이번 버전 `CHG`를 `CHANGELOG.md`의 "바뀐 내용"(같은 문장은 화면을 묶어 한 줄)과 "바뀐 곳"(파일·바뀐 줄 옆)에 모으고 주석은 인계본에 남는다 — `CHG` 뒤에 `v{버전}:`이 없으면 `pub-verify`가 실패(`chg-format`)로 잡는다. 변경 범위(바뀐 줄)는 빌드가 이전 인계본과 비교해 적으므로 끝 표시나 같은 주석의 반복은 쓰지 않는다 — `CHG`는 왜·무엇 한 줄이면 된다.
- **빌드 전제**: `living build … --work <토큰>`은 그 작업의 마지막 빌드 전 체크포인트와 입력이 같아야 시작하고 공개 직전에 다시 대조한다 — "체크포인트 이후 변경됨"이면 편집을 마치고 체크포인트를 다시 만든다.
- **미검증·수동 확인(확인 의무 장부)**: `--expect-result`의 결과는 선언하는 순간 장부에 열림(`ob-nnn`)으로 생기고 체크포인트·반영·`work end`를 거쳐도 남는다. 확인 시점은 **체크포인트 뒤** — 사용자가 기획서·리뷰 문서를 열어 결과를 직접 본 뒤 `living confirm <ob-id,…> --binding binding --confirmed-by <이름> --evidence "<무엇을 보고 확인했나>" --expect 1.0`(반영·`work end` 뒤에도 가능; 같은 작업의 열린 선언이면 그 체크포인트에 `--confirm <ob-id> --confirmed-by <이름> --evidence "<메모>"`도 된다 — 증거 필수). 선언 오류·화면 삭제는 `living confirm <ob-id> --withdraw --reason "<사유>" --confirmed-by <이름> --binding binding --expect 1.0`, 현황은 `living obligations --binding binding`. 의무의 **대상은 선언한 작업 범위의 섹션**이다 — 기획 작업(`2/…`)이면 그 화면의 기획 구성물과 기획 원본의 공통 부분, 퍼블 작업(`3/…`)이면 그 화면의 페이지·`map.yml`과 그 페이지가 쓰는 공통 CSS·JS·이미지(퍼블 폴더 안에서 정적으로 찾은 파일뿐 — 외부 URL·실행 중 로드 경로는 추적하지 않는다). 다른 섹션의 결과까지 함께 확인해야 하면 선언할 때 `--both-sections`를 붙인다(두 섹션이 모두 체크포인트로 덮인 뒤에만 확인된다). 열린 의무(확인 뒤 대상이 바뀌어 다시 열린 것 포함)가 미검증이다 — 미리보기용은 경고, 최종 퍼블리싱 파일은 거부. 사용자가 미검증인 채 넘기기로 하면 그 빌드에만 항목별 `--accept-unverified <ob-id> --confirmed-by <이름>`(의무는 닫히지 않는다). 사용자 확인 없이 `confirm`·`--confirm`·`--accept-unverified`를 하지 않는다. 장부가 **손상**(되돌림·바꿔치기·손 편집 — `living obligations`·`doctor`가 알린다)이면 작업을 멈추고 사용자에게 경위를 확인한 뒤 `living obligations restore --binding binding --confirmed-by <이름> --evidence "<경위>" --expect 1.0`(쓰기 기록의 마지막 완료 내용으로 복원 — 손으로 장부를 고치지 않는다). 장부 파일이 없는 프로젝트(장부 도입 전)에서는 `--expect-result` 선언이 거부된다(종료 1 — 선언은 바뀌지 않는다): 업그레이드나 `living obligations start --confirmed-by <이름> --evidence "<메모>"`로 장부를 먼저 만든 뒤 선언한다. 장부가 **판정 보류**(`living obligations`·`doctor`가 끊긴 쓰기 의도를 알린다 — 명령이 중간에 끊긴 뒤 두 파일로 구별할 수 없는 상태)이면 작업을 멈추고 사용자에게 조회에 보이는 의무별 변경(새 의무는 살릴 수 있고 확인·철회는 살릴 수 없다)을 보여 준 뒤, 사용자가 정한 대로 `living obligations resolve-intent --binding binding (--adopt | --discard) --confirmed-by <이름> --evidence "<경위>" --expect 1.0`(`--adopt`는 새 의무만 더하고 확인은 필요하면 `living confirm`으로 다시 한다). **유실**이면 `living obligations resurvey --binding binding`로 화면별 후보를 보여 주고, 화면마다 사용자가 정한 대로(후보 재등록·새 문장·"다시 확인할 결과 없음") `--screen <화면> … --confirmed-by <이름> --evidence "<메모>"`로 하나씩 처리한다(일괄 처리·임의 판단 없음).

## 0단계. 진입 확인

시작 전에 `AGENTS.md` Living 작업 규칙의 **목적을 기준으로** 항목대로 `.codex/PROJECT_CONTEXT.md`의 서비스 목적과 현재 방향을 읽는다.

아래를 확인하고, 하나라도 없으면 사용자에게 알리고 멈춘다.

1. **기획서**가 `living spec-verify check <기획서.html> --expect 1.0`을 통과한다(흐름 A — 기획섹션이 먼저 끝나 있다).
2. **공용 `binding/`**이 있고, 기획서의 식별자가 등록돼 있다(`binding pending --room 3`에 항목이 보이거나 이미 반영돼 있다). 없으면 만들지 않는다 — 초기화·등록은 기획서 스킬의 일이다(§4-7-2).
3. **디자인 입력**: 시안·디자인 시스템·브랜드 가이드 중 무엇이 있는지 확인한다. 없으면 **"기획자가 결정"**을 사용자에게 명시적으로 받는다 — 임의로 디자인을 정하지 않는다.
4. **퍼블 종류**: Front·Admin 중 어느 종류의 퍼블인지 확정한다(프로젝트 설정의 `publish`). 설정에 그 종류·퍼블 폴더가 없으면 만들지 않고 `living-init`의 퍼블 종류 추가(`kind add`)로 보낸다.
5. **도구 설치**: `tools/binding`·`tools/pub-common`·`tools/pub-verify`·`tools/pub-build`·`tools/spec-verify`에서 `npm install`이 끝나 있어야 한다(의존성이 있는 `pub-common`·`spec-verify`는 `node_modules/`가 있어야 한다). 없으면 알리고 멈춘다. `pub-build`의 Playwright는 선택(`--headless`에만 쓴다).
6. **흐름 B가 아닌지**: 이미 있는 내 퍼블 폴더를 기획 대상으로 등록하려는 것이면 이 스킬이 아니라 living-spec `publishing-first`다.

## 1단계. 퍼블 폴더 준비 (종류마다 최초 1회)

1. 초기화는 종류를 등록만 하므로 폴더는 **첫 작업 안에서** 만든다. 순서: **작업 등록**(`work start --scope 3/{종류}`) → **변경 의도 선언**(`work plan … --change page,map,channel-assets`) → **폴더·뼈대 생성** — §4-1 폴더(폴더 이름은 `.living/project.json`의 `publish.{종류}.dir`)를 만든다(`assets/`의 시작 템플릿 `structure.yml`·`components.md`·`resources/css|js`를 복사해 채운다). `structure.yml`의 `channel`·`screenPrefixes`는 `.living/project.json`의 기록 값으로 채운다. 템플릿의 `템플릿 안내(복사 후 삭제)` 주석은 지운다 — 주석도 퍼블리싱 파일에 그대로 실린다.
2. **`spec/structure.yml`을 사용자와 확정한다**(§4-5 최소 스키마). 그 외 키는 자유이며 빌드가 무시한다.

```yaml
channel: front                        # 퍼블 종류(front | admin) — 산출물 이름에 들어간다
css: [reset.css, base.css, service.css]   # resources/css/ 기준 로드 순서 — 모든 화면 페이지가 이 순서·이 집합
js: [common.js]                       # resources/js/ 기준 로드 순서
pageCss: { home.html: [home.css] }    # 선택 — 페이지 전용 파일(공통 뒤에 로드)
pageJs: {}
previewPages: [alert-popup.html]      # 선택 — 여기 없는 페이지는 전부 화면 페이지
screenPrefixes: [HVM-MO]              # 이 종류의 화면 ID 접두어 — 프로젝트 설정의 그 종류 접두어와 같게. 공용 binding/에 접두어가 둘 이상이면 필수
cacheBusting: query                   # query(?v=) | none — 버전은 빌드가 주입
```

3. `spec/components.md` 초안 — 반복 인터랙션 UI(버튼·입력·모달·탭 등)를 블록으로 기록한다(마크업 패턴·클래스·상태 클래스·동작). 블록 CSS는 **토큰만 참조**한다. 페이지 고유 표현 영역은 등록하지 않는다.
4. 디자인 토큰(색·타이포 스케일·간격)과 공통 앱 셸(헤더·탭바·사이드바)을 CSS로 만든다(파일 분할은 1단계 확정값).

## 2단계. 입력 읽기 — 세 가지를 구분한다

| 읽기 | 명령 | 쓰는 곳 |
|---|---|---|
| ① 전체 식별자 — `spec-verify ids` | `living spec-verify ids <기획서.html> --expect 1.0` | 화면·마커·상태·오버레이 **목록**. 상태·오버레이는 디스크립션 태그가 없어도 존재하므로 ②만으로는 빠질 수 있다 — 식별자는 반드시 ①로 |
| ② 디스크립션 — `spec-verify export` | `living spec-verify export <기획서.html> --expect 1.0` | 요소별 동작·데이터·케이스·정책을 **읽는** 용도(마커 제목·본문, 상태·오버레이 태그) |
| ③ 반영할 변경 — `binding pending --room 3` | `living binding pending --room 3 --dir binding --format json --expect 1.0` | 퍼블리싱섹션이 반영해야 할 이벤트(결과 JSON의 `items[]` — `eventId`·`op`·`kind`·`id`·`screenId`·`payload`). 반영이 끝났으면 `items`가 비어 있다 |

- 기획서의 **생김새는 따르지 않는다**(와이어프레임이다). 따르는 것: 식별자, 상태·오버레이 구성, 요소의 의미·동작, 데이터·케이스, 페이지 간 이동.
- ③의 `change`(요소 이동·동작 변경·소속 변경)는 `payload.description`·`before`/`after`를 읽어 무엇을 바꿀지 파악한다. `delete`면 그 식별자를 페이지·`map.yml`에서 지운다.

## 3단계. 새 식별자 계획과 발급 — 소스 작성 **전**

0. 작업 등록 뒤 `living work plan <토큰> --screens <이번에 고칠 화면,…> --change page,map[,channel-assets]`로 변경 의도를 선언한다("완료 선언·체크포인트" 절).
1. **먼저 `binding recover`**(`living binding recover --dir binding --expect 1.0` — 작업 등록 **전**에 토큰 없이 부른다) — 중단된 작업(pending manifest)이 있으면 그것부터 처리한다(커밋까지 됐으면 확정 번호로 소스를 마저 쓰고 5단계 `apply`, 원인이 불분명하면 사용자에게 알린다). 그다음 `living work start --scope 3/<종류>`로 작업 토큰을 받는다("명령 호출" 절).
2. **기존 식별자는 그대로 쓴다** — 2단계 ①의 화면 ID·마커 번호·상태·오버레이 ID.
3. **디자인 때문에 새로 생긴 마커·상태·오버레이만** 발급한다(§3-1 발급 범위). 마커는 잠정 ID(`temp-marker-1`), 상태·오버레이는 확정 이름으로 `actorRoom: 3` `issue`를 계획한다.
   - **화면은 발급하지 않는다**(화면 ID는 기획섹션만, §4B-1). 새 화면이 필요하면 기획섹션에 요청한다.
   - **기획섹션 식별자의 이름 변경·삭제·이동은 하지 않는다** — 반영 목록(대상 기획서)으로 기획섹션에 요청한다(§4-12, `originRoom: 3`, `targetRoom: 2`).
4. **manifest를 만든다**(§4B-2 "상대 섹션 변경의 반영" — apply-only manifest):
   - 대기 항목(2단계 ③)마다 **`apply`만** 담는다 — `sourceEventId`는 로그에 이미 있는 그 이벤트, `actorRoom: 3`. 원 이벤트를 다시 쓰지 않는다.
   - 새 발급이 있으면 같은(또는 별도) manifest에 그 `issue`와 **자기 섹션(3) `apply`**를 더한다. **상대 섹션(2) `apply`는 넣지 않는다** — 기획섹션은 자기 대기 목록으로 알게 된다(6단계).
   - 모든 이벤트에 `actorRoom`(정수 3)·`versionId`(퍼블 버전 문자열, 예 `front-1.0.0`)가 필수다.

```json
{
  "events": [
    { "eventId": "p3-a-m0-1", "op": "apply", "actorRoom": 3, "versionId": "front-1.0.0",
      "payload": { "sourceEventId": "m0-1" } },
    { "eventId": "p3-remember", "op": "issue", "actorRoom": 3, "versionId": "front-1.0.0",
      "kind": "marker", "screenId": "SVC-WB-01-00", "id": "temp-marker-1",
      "payload": { "title": "아이디 저장", "target": "#rememberField" } },
    { "eventId": "p3-remember-a", "op": "apply", "actorRoom": 3, "versionId": "front-1.0.0",
      "payload": { "sourceEventId": "p3-remember" } }
  ]
}
```

5. 순서는 **plan → commit**:
   - `living binding plan manifest.json --dir binding --expect 1.0 --work <토큰>` → `operationId`
   - `living binding commit <operationId> --dir binding --expect 1.0 --work <토큰>` → **`resolvedIds`**(예 `{"temp-marker-1": "7"}`)로 확정 번호를 받는다. apply만 있는 manifest도 commit을 거친다(`resolvedIds`는 빈 객체).
6. **commit 전에는 소스에 새 번호를 쓰지 않는다.** 잠정 ID를 페이지에 쓰면 `pub-verify`가 `temp-` 잔존으로 실패한다.

## 4단계. 페이지·`map.yml` 저작 — 확정 ID로

**페이지**(화면마다 `{slug}.html`)

- 파일명은 의미 있는 슬러그(`login.html`) — 화면 ID를 파일명으로 쓰지 않는다.
- `<body data-screen-id="{화면 ID}">` — **`<body>`에만** 한 곳.
- 기획서 마커와 **같은 의미의 요소**에 같은 `data-m`(페이지 안에서 유일). void 요소(`input`·`img` 등)에는 직접 붙이지 않고 감싸는 컨테이너에 붙인다.
- CSS/JS는 `structure.yml`의 순서·집합 그대로(페이지 전용 파일은 공통 뒤).
- 페이지 간 이동은 `href="members.html"`(퍼블 관행). 오버레이는 요소 id/클래스 + `hidden` + 페이지 JS로 열고 닫는다. 상태는 요소 `hidden`·클래스 토글·데모 JS로 구현한다 — 상태를 선언하는 속성을 두지 않는다.
- 오버레이 요소 id는 `{화면 ID}--{기능}` 오버레이 이름과 따로 정해도 된다(연결은 `map.yml overlays`가 한다).
- 공통 팝업·얼럿은 미리보기 페이지로 따로 두고, 쓰는 페이지에도 마크업을 그대로 넣는다(마크업 공유 체계 없음).
- 데모 동작은 `DEMO: {데모 동작} | 교체: {실제 구현 지침}` 한 줄(HTML `<!-- -->`, CSS/JS `/* */`·`//` 모두 같은 형식, `| 교체:` 필수), 운영 확정이 필요한 곳은 `TBD: {항목}`(§4-6). 인계 문서가 이것을 모은다.

**금지**(검증기가 막는다)

- §4-4 흔적: `data-spec-*`, `data-state`/`data-state-*`, `data-overlay-id`, `data-goto`/`data-goto-*`, `data-open-overlay`/`data-close-overlay`, `ls-` 접두어 클래스, `#spec-layer`, `<meta name="living-spec-*">`, spec 전용 `<style>`/`<script>`.
- 설명성 텍스트(부제·기획 노트·정책 배너 — 설명은 기획섹션 디스크립션에만).
- 리뷰 문서가 지원하지 않는 이동 수단: 로컬 `form[action]`, 로컬 `iframe`, `<area href>`.
- data URI 저작(실제 이미지 파일을 쓴다), 퍼블 폴더 밖 경로(`../` 탈출)·퍼블 폴더 밖을 가리키는 심볼릭 링크.

**`spec/{page}.map.yml`**(화면 페이지마다, 설명 없음)

```yaml
screenId: SVC-WB-01-00
page: login.html
markers:                       # 셀렉터가 정확히 그 번호의 data-m 요소 하나로 해석돼야 한다
  1: "#emailField"
  4: "#loginError"
overlays:                      # 문자열 셀렉터, 또는 { selector, open: [시나리오…], close: [시나리오…] }
  SVC-WB-02-00--delete-confirm:
    selector: "#deleteModal"
    close:                     # 리뷰 문서 뷰어가 팝업을 닫을 때 실행하고 실제로 닫혔는지 확인한다
      - click "#deleteCancel"
states:                        # 기본(default)은 쓰지 않는다 — 페이지를 그대로 연 모습이 기본
  error:
    apply:                     # show|hide|addClass|removeClass|setValue|click|call — 셀렉터는 페이지에 실재
      - setValue "#password" "0000"
      - click "#loginSubmit"
```

- `markers` 키 = 페이지의 `data-m` 집합(양방향), `overlays`·`states` 키 = 기획서의 오버레이·상태(2단계 ①)와 같다.
- **팝업마다 대응표에 `close`를 적는다**(§4-5) — 닫기 버튼 클릭 같은 시나리오. 없으면 리뷰 중 팝업을 닫아야 할 때(문서 안 "뒤로", 팝업 밖 요소 설명 선택) 화면을 다시 불러오는데 입력값이 초기화돼 "다시 불러오기 / 취소"를 묻는다. `close`가 실제로 팝업을 닫지 못하면 리뷰 문서가 오류를 보이고 이동하지 않으니, `pub-verify`가 선택자 존재만 검사한다는 점을 기억하고 리뷰 문서에서 한 번 닫아 본다.
- 상태 시나리오는 **기본 상태에서 출발해** 그 상태를 실제로 재현해야 한다(리뷰 문서는 페이지를 기본 상태로 다시 불러온 뒤 재생한다).

## 5단계. 반영 기록 (`apply`)

소스 작성이 끝나면 `binding apply`로 퍼블리싱섹션 반영을 기록한다(3단계의 `operationId` 그대로). 그 직전에 반영 전 체크포인트 `living checkpoint <토큰> --for apply --operation <operationId> --binding binding --expect 1.0`를 만든다("완료 선언·체크포인트" 절 — 저작 시작 때 `work plan --screens … --change page,map[,channel-assets]`로 선언해 두었어야 한다).

```sh
living binding apply <operationId> --dir binding --expect 1.0 --work <토큰> \
  --check 3="living pub-verify check <퍼블 폴더> --binding binding --operation <operationId> --quiet --expect 1.0"
```

- **(Front·Admin이 함께 있는 프로젝트일 때)** `pub-verify`는 `--scope`를 받지 않고 `spec/structure.yml` `screenPrefixes`를 `binding verify --scope <종류 접두어>`로 넘긴다 — 공용 `binding/`에 화면 접두어가 둘 이상인데 `screenPrefixes`가 없으면 "`--scope` 필요"로 실패한다.

- 검증기(`pub-verify check … --operation`)를 통과한 경우에만 퍼블리싱섹션 `apply`가 기록된다. 실패하면 사유 문구대로 퍼블 폴더를 고치고 같은 명령을 다시 실행한다(재실행은 안전하다).
- **수동 확인 유형**(`change` 전부, 마커가 아닌 `relabel`)이 섞여 있으면, 각 이벤트의 `description`·`before`/`after`를 사용자에게 보여 **확인받은 것만** 나열한다: `--confirm 3=<eventId,…> --confirmed-by <확인한 사람>`. 이것은 확인을 받았다는 선언이지 증명이 아니므로, 확인 없이 붙이지 않는다.
- 작업을 포기하면 `living binding cancel <operationId> --dir binding --expect 1.0 --work <토큰>`(commit 후라면 섹션별 새 버전 `--version 3=<새 versionId>`도 준다). 어느 섹션이든 반영된 뒤에는 취소가 거부된다 — 실패 원인을 고쳐 `apply`를 재개한다.
- **화면 삭제**: 기획섹션이 화면을 삭제하면(반영 대기의 `delete` 화면) 그 화면을 변경 선언에 넣고(`living work plan <토큰> --screens <삭제할 화면> --change page,map`) 페이지와 `spec/{페이지}.map.yml`을 **모두** 지운다(하나만 지우면 체크포인트가 "부분 삭제"로 거부한다). manifest에 그 `delete`의 퍼블리싱섹션 `apply`를 넣으면 반영 전 체크포인트가 그 누락을 "선언대로 삭제됨"으로 인정한다. 실수로 사라진 페이지는 이 길로 통과하지 않는다 — 바인딩에 그 화면의 삭제가 이 작업의 반영 대상으로 있어야 한다. 퍼블리싱섹션이 반영하기 전에는 빌드가 막힌다(삭제된 화면의 기록이 퍼블 폴더에 남아 검증기가 거부한다).
- 저작이 끝나면 `living work end <토큰>`으로 작업 등록을 해제한다("명령 호출" 절).

## 6단계. 기획섹션 역방향 반영 안내

퍼블리싱섹션이 발급한 식별자(`actorRoom: 3`)는 **기획섹션의 대기 목록**(`binding pending --room 2`)에 나타난다. 기획섹션이 기획서에 그 식별자(와이어프레임 요소 + 디스크립션 항목)를 반영하고 **자기 `apply`를 기록한 뒤에야 최종 퍼블리싱 파일**을 만들 수 있다 — 교차 검증 ⑤(역방향 반영)가 퍼블 종류 범위의 `binding pending --room 2`에 퍼블리싱섹션 발생 항목이 남아 있으면 실패시키고(마커·상태·오버레이 모두), 마커는 ①도 기획 원본에 그 마커를 요구한다(`① … 기획 원본 X`). 기획섹션 대기는 퍼블리싱섹션의 빌드용 검사(`pub-verify`)와 임시 퍼블리싱 파일을 막지 않는다 — 막는 것은 최종 빌드의 교차 검증이다. 다른 퍼블 종류의 대기는 이 종류의 빌드를 막지 않는다. 그 전에는 **임시 퍼블리싱 파일**(`--desc` 없음)까지만 가능하다고 사용자에게 알린다. 역방향 반영은 기획서 스킬(living-spec)의 일이다 — 이 스킬은 기획서를 고치지 않는다.

## 7단계. 검증·합성 안내

스킬은 아래 명령을 **안내만** 한다(합성·인계는 `pub-build`의 일). 빌드 전에 빌드 전 체크포인트(반영 뒤라면 선언 없는 `living checkpoint <토큰> --binding binding --expect 1.0`)가 있어야 하고 빌드에는 `--work <토큰>`을 붙인다("완료 선언·체크포인트" 절). 미검증 항목이 있으면 최종 퍼블리싱 파일은 거부된다 — 사용자 확인·승인 절차는 같은 절. 미검증이 남은 채 리뷰만 보여야 하면 `--desc … --draft`로 미리보기용(`…-draft`)을 만든다 — 최종 퍼블리싱 파일이 아니다.

```sh
# 구조 검사(바인딩 없이)
living pub-verify check <퍼블 폴더> --expect 1.0
# 빌드용 — pending 잔존·식별자 4분류까지
living pub-verify check <퍼블 폴더> --binding binding --expect 1.0

# 임시 퍼블리싱 파일(기획섹션 역방향 반영 전)
living build <퍼블 폴더> --version <v> --out <dir> --binding binding --expect 1.0 [--work <토큰>]

# 리뷰 문서 + 최종 퍼블리싱 파일(역방향 반영 후) — 교차 검증 ①~⑥ 포함
living spec-verify export <기획서.html> --out desc.json --expect 1.0
living build <퍼블 폴더> --version <v> --out <dir> --binding binding --expect 1.0 [--work <토큰>] \
  --desc desc.json --room2-version <기획서 버전> [--prev <직전에 올린 내보내기 폴더>] [--no-inline] [--headless]
```

- **내보내기 폴더**(계약 §4-8, 2026-10-25): 내보내기 한 번은 `--out` 아래 **폴더 하나**다 — `out/{종류}_v{버전}/`(미리보기용은 `out/{종류}_v{버전}-draft/`) 안에 퍼블리싱 파일 폴더(`{종류}_handoff_v{버전}/`)·퍼블리싱 화면(`{종류}_review_v{버전}.html`)·디스크립션 옆 사본(`{종류}_handoff_v{버전}.desc.json`)이 들어 있다. Front·Admin이나 여러 버전을 내보내도 `out/`에는 내보내기 폴더가 나란히 쌓일 뿐이다. 사용자에게 결과를 알릴 때는 **내보내기 폴더 경로**(예: `out/front_v1.0.1/`)를 말한다. 2026-10-25 전에 만든 결과는 `out/` 바로 아래에 세 산출물이 나란히 있다 — 그대로 둔다(옮기지 않는다, `--prev`·`handoff verify`가 그대로 읽는다).

- 리뷰 문서는 **기본으로 한 파일(`--inline`)**이다 — 퍼블 폴더를 읽지 않아 이후 수정이 이 버전 리뷰 문서에 보이지 않는다(버전 고정). 외부 URL 자원(웹폰트·CDN 스크립트 등)이 남으면 경고·HANDOFF에 **"버전 고정 불완전"**과 목록이 나오니 그 자원은 `resources/`의 실제 파일로 바꾼다. 끄려면 `--no-inline`("버전 고정 안 됨" 경고) — 작업 중 빠른 확인용이며 리뷰 문서가 퍼블 폴더를 그대로 봐서 버전이 고정되지 않으니 개발에 넘길 리뷰 문서에는 쓰지 않는다. `--headless`는 Playwright가 있을 때 리뷰 문서를 실제로 열어 확인한다.
- **기준 기획서 버전**: 최종 내보내기의 `--room2-version`은 이 퍼블리싱 화면이 담는 디스크립션의 **기획서 버전**이다 — HANDOFF 앞부분(`specVersion`, "기준 기획서: …")과 퍼블리싱 화면 머리(`기획 …`)에 남는다. 최신 기획서보다 이전 버전을 기준으로 내보내도 막지 않고 경고로 알린다 — 사용자에게 어느 기획서 버전 기준인지 확인한다. Front 내보내기에는 기획서의 Front 화면만, Admin에는 Admin 화면만 들어간다(다른 종류 화면 수는 HANDOFF에 표시).
- **정책만 바뀌어도 퍼블 버전을 올린다**(보통 패치 번호, 계약 §4-13) — 버전은 개발이 받는 묶음이고 정책 변경도 개발이 받아야 할 변경이다. 최종 빌드는 그 빌드가 쓴 디스크립션 사본을 퍼블리싱 파일 **밖** 옆 파일(`{종류}_handoff_v{버전}.desc.json` — 기획서에서 이 종류 화면만 거른 디스크립션)로 남기고(퍼블리싱 파일에는 spec 흔적이 없다), `--prev <직전 내보내기 폴더>`를 주면(다음 빌드는 **직전 최종 내보내기 폴더를 `--prev`로** 준다 — 새 HANDOFF 앞부분 `prevBuildId`와 발행 기록에 직전 빌드 ID가 남아 플랫폼 업로드 검사의 "직전 빌드"가 된다) `CHANGELOG.md`의 **"바뀐 내용"**에 화면별 정책·동작 변경(화면 정보·요소 설명·정책·케이스)이 함께 나온다(기록 변경 — 히스토리 — 는 적지 않는다) — 이전 퍼블리싱 파일에 사본이 없으면 "설명 변경은 비교하지 못했습니다" 한 줄.
- 두 빌드 모두 먼저 빌드용 검사(`pub-verify check <퍼블 폴더> --binding binding`)를 돌린다 — 이 검사를 막는 것은 **진행 중 작업**(`binding/pending/`의 manifest, 모든 퍼블 종류 공통)이다. 기획섹션 발생 대기(`pending --room 3`의 `actorRoom: 2` 항목)는 빌드용 검사와 임시 퍼블리싱 파일을 막지 않고, **최종 빌드의 교차 검증 ⑥**이 막는다(마커면 ①도 `페이지 data-m X / map.yml X / 기획 원본 O`로 함께 실패). 그래서 2~5단계로 대기 항목을 반영하고 작업을 끝낸(manifest가 없는) 뒤 최종 빌드한다.
- **개발에 넘기기 전 전달 확인**: `living handoff verify <내보내기 폴더>`(읽기 전용 — 그 안의 퍼블리싱 파일 폴더를 판정한다. 퍼블리싱 파일 폴더를 직접 줘도 된다) — "전달 가능"은 정상 발행본이고 디스크립션이 있는 최종본일 때만 나온다. 임시 퍼블리싱 파일·미리보기용(`-draft`)은 "최종 전달 가능"이 아니고, 발행이 끊긴 "미완성 발행"은 `living doctor`가 남은 파일의 크기와 복구 순서를 보인다(지우지 않고 백업 폴더로 옮긴 뒤 다시 빌드). 옆 사본(`.desc.json`)은 전달 범위가 아니다 — 퍼블리싱 파일 폴더만 넘긴다.
- **미리보기와 최종 내보내기를 구분한다**(계약 §3-2-1): `--draft`로 만든 미리보기용 파일(`-draft`)은 이 PC에서 화면을 확인하는 용도이고 **플랫폼에 올리지 않는다**(HANDOFF 첫머리에 "미리보기용 — 플랫폼에 올리지 않는다"가 적혀 있고, 올려도 플랫폼이 거부한다). 올릴 것은 `--draft` 없이 한 **최종 내보내기**의 결과뿐이다.
- **미검증이 있을 때(기획자 승인 흐름)**: 최종 내보내기는 미검증 항목이 있으면 멈춘다. 이때 사용자에게 **미검증 목록을 그대로 보여 주고** "이 항목들을 미검증으로 둔 채 내보낼까요?"를 묻는다. 사용자가 승인하면 그 내보내기에만 예외로 승인을 적용하고(다른 내보내기에는 이어지지 않는다), 승인한 N건은 퍼블리싱 파일의 HANDOFF 첫머리와 인계 가이드에 목록으로 남는다 — 플랫폼에는 "미검증 N건" 경고로 보인다. 승인 없이 임의로 넘기지 않는다.
- **`--prev`(비교 기준) 규칙**: 최종 내보내기의 `--prev`는 **직전에 플랫폼에 올린 내보내기 폴더**(작업 폴더 `out/`의 최종본 `out/{종류}_v{버전}/` 또는 그 안의 퍼블리싱 파일 폴더 — 2026-10-25 전 결과면 `out/` 바로 아래의 퍼블리싱 파일 폴더, 없으면 플랫폼의 현재 버전을 받아 둔 것)여야 한다. 미리보기용 폴더를 주면 거부된다. 그 종류의 첫 업로드면 `--prev` 없이 내보낸다. 변경 내역(CHANGELOG)은 "v… 대비"로 쓰인다.
- **플랫폼에 올리기**(계약 §3-2-1): 최종 내보내기 뒤 `living handoff verify <내보내기 폴더>`가 "전달 가능"이면 사용자에게 **"이 내보내기 폴더(`out/{종류}_v{버전}/`)를 플랫폼에 올리세요"**라고 경로를 들어 안내한다 — 플랫폼 화면(프로젝트 → 올리기)에서 올릴 것(Front·Admin)을 고르고 **내보내기 폴더 하나**를 고른다(그 안의 퍼블리싱 파일 폴더만 고르면 퍼블리싱 화면·옆 사본이 빠져 거부되고, 빠진 파일 이름이 안내된다). **한 버전은 한 번만** 올린다 — 올린 뒤 고칠 곳이 생기면 같은 버전을 다시 올리지 말고 **새 버전으로 내보내** 올린다(플랫폼이 "이미 올라간 버전입니다"로 거부한다). 검토 중/확정 같은 상태는 없고, 퍼블 종류별 가장 최근에 올린 버전이 현재 버전이다. 직전 업로드본과 이어지지 않으면(최신이 아닌 것을 `--prev`로 준 경우) 플랫폼이 거부하니 안내대로 최신 상태를 받아 다시 내보낸다. 빌드 ID가 없는 이전 형식 퍼블리싱 파일은 올릴 수 없다.
- 무엇이 최종 인계를 막는지 한 번에 보거나, 손 편집으로 번호가 어긋난 곳을 바로잡으려면 프로젝트의 동기화 스킬 `lv-sync`를 사용한다.
- 빌드가 실패하면 사유 문구의 규칙(`[marker]`·`[selector]`·`①`~`④` 등)대로 원본을 고치고 다시 빌드한다. 산출물을 손으로 고치지 않는다. 같은 버전을 다시 빌드하면 `--force`가 필요하다.

## 반영 목록 처리 (Front·Admin 대상 항목, 계약 §4-12 — 2026-10-23 재정의)

반영 목록은 **프로젝트 단위**로 온다(형식은 `lv-spec` 9절 — 항목마다 출처 `source`, 고칠 곳은 없다). 접수·대상 나누기는 같은 명령이다 — 이 스킬은 대상이 **이 퍼블 종류**인 항목을 고친다.

1. `living queue check <큐.json> --binding binding` → 항목마다 대상별 판정(진행 가능·확인 필요·앵커 없음) 확인. Front·Admin 대상은 그 종류의 페이지·바인딩 + 출처 빌드(`source.buildId`) 지문으로 본다 — 출처 빌드가 없거나 기획서에 달린 댓글이면 "근거 없음 → 확인 필요". 앵커 없음은 고치지 않고 재요청(`living queue withdraw <rf-…> --reason --confirmed-by`), 확인 필요는 사용자에게 묻는다.
2. `living queue accept <큐.json> --binding binding --confirmed-by <이름> --expect 1.0` — 큐 항목이 대상 미결정으로 등록된다(미결정이 있으면 선언·모든 최종 내보내기가 막힌다).
3. **대상 나누기(작업 전에 보인다)**: 항목마다 고칠 곳(기획서·Front·Admin)을 근거와 함께 먼저 보이고 — **퍼블 대상은 대상별 화면까지**("Admin → SVC-BO-01-00 회원 관리 — 이유") — `living queue decide <큐 항목>=spec|front|admin[@<화면 ID>][,…] --reason "<이유>" --confirmed-by <이름>`로 정한다(승인 절차 없음). **댓글 화면과 다른 종류의 퍼블 대상은 `admin@SVC-BO-01-00`처럼 고칠 화면을 함께 지정한다**(없거나 그 종류의 활성 화면이 아니면 거부). **고칠 화면이 없다고 판단한 대상**(새 화면이 필요하거나 판단이 서지 않음)은 빼고 넘어가지 않고 **그 대상만 `@?`로 넣고 나머지는 진행한다**("Admin → 화면 미정(새 화면이 필요한지 확인해 주세요) — Front·기획서는 진행합니다", 예 `admin@?`) — 그 종류의 최종 내보내기만 막히고 화면이 정해지면 `decide <큐 항목>=…,admin@<화면 ID>`로 채운다(이미 만든 다른 대상 항목은 그대로). `decide`를 하지 않고 두면 대상 미결정이라 모든 종류가 막힌다. `@?`는 공동 발행 스위치가 아니다. 선언은 **대상 화면**을 `--screens`에 넣어 한다(원 댓글 화면이 아니다). 공통 정책 댓글은 여러 대상으로 나뉠 수 있다 — 같은 `commentId` 묶음 항목이 대상마다 생긴다. 기획서 대상은 `lv-spec`의 몫이다.
4. 고칠 화면만 선언: `living work plan <토큰> --screens <앵커 화면> --change page[,map,channel-assets] --queue-item <rf-…>`(앵커 화면은 이 종류의 화면이어야 한다) → 페이지·`map.yml`·공통 자원 수정 → 반영(5단계, 식별자가 바뀔 때만) → 체크포인트.
5. 사용자가 퍼블리싱 화면으로 결과를 대조해 해결을 확인하면 체크포인트에 `--resolve <rf-…> --resolution "<해결 내용>" --resolve-evidence "<근거>" --confirmed-by <이름>`(또는 나중에 `living queue resolve`). 퍼블 항목의 확인 대상은 그 페이지·`map.yml`·그 페이지가 쓰는 공통 자원(페이지 단위)이며 다른 화면·`assets`를 더할 수 있다. 그 뒤 같은 페이지나 공통 CSS가 바뀌면 재확인 필요 — 다시 확인한다.
6. **발행 차단은 그 종류만**: Front 최종 내보내기는 Front 대상 항목과 대상 미결정 항목만 막는다(Admin·기획서 대상의 미처리는 막지 않는다). 이번 버전에서 빼기는 `living queue defer <rf-…> --version <버전> --approved-by <이름> --reason "<…>"`(그 버전만) — 예외 승인(`--accept-unverified`)으로 넘기지 못한다. 묶음 항목의 전체 상태(일부 반영·반영 확인)는 `living queue list`의 `queueItems`로 보인다.
7. **반영 확인은 최종 내보내기 전에 한 번에**(계약 §4-12 "반영 확인을 한 번에" — 사용자가 "플랫폼에 올릴 거야, 내보내줘"라고 하면 빌드보다 먼저): `living queue pending --binding binding --target <front|admin>`(읽기 전용)으로 확인 대기 항목과 초안 재료(원 댓글·답글·대상 화면·체크포인트 번호·바뀐 구성물)를 받아 **항목마다 해결 내용·근거 초안**을 쓰고 번호 목록으로 **한 번** 보인다(예: "1. rf-002 pol-1(Front 로그인 — 세션 24시간) — 해결: 로그인 화면 만료 안내를 12시간으로 · 근거: 체크포인트 w-…#2, login.html"). 사용자가 확인하면 항목마다 `living queue resolve <rf> --resolution … --resolve-evidence … --confirmed-by <사용자> --expect 1.0`(또는 새 체크포인트의 `--resolve` 묶음)으로 기록한다 — 고칠 항목은 번호로 받아 그 초안만 고친다. **빼는 항목**은 확인 대기로 남아 최종 내보내기를 막으므로 "이번 버전 범위 제외로 둘까요?(사유)"를 묻고 그렇다면 `living queue defer <rf> --version <이번 버전> --approved-by <이름> --reason …`. **선언·체크포인트가 없는 항목**(pending의 `waiting`)은 확인할 수 없다 — 먼저 선언·수정·체크포인트를 만든다고 알린다(최종 내보내기가 자동으로 충족하지 않는다).
8. **처리 결과**: 최종 내보내기의 HANDOFF에는 사람이 읽는 "반영 항목" 절 아래에 플랫폼이 읽는 **처리 결과 고정 구간**(`<!-- ls:results-begin -->` … `<!-- ls:results-end -->`)이 자동으로 들어간다 — 이 종류 대상의 반영 확인·철회(앞서 확인된 것도 플랫폼에 올렸는지와 관계없이 이후 내보내기마다 다시 담긴다 — 플랫폼이 중복을 무시한다), 이번 버전 범위 제외·화면 미정(그 버전만), 같은 댓글의 대상별 상태. 손으로 고치지 않는다. 올리면 원 댓글에 "퍼블리싱 파일의 기록: 반영 확인 …(확인자) · 처음 v…에 담음 · 전달"(다른 대상이 남았으면 "일부 반영 · Admin 작업 중" 등)이 연결된다. 결과가 없으면 댓글 상태는 그대로다.
- **디자인 뒤 화면 수정 요청**("기획서에서 바꿔 줘" 포함)은 "기획서는 안 된다"로 거절하지 않는다 — 현재 화면의 원본인 퍼블 파일을 고치고, 관련 기획 설명이 있는 부분은 `lv-spec`에 확인·정정을 이어 요청한다고 **고치기 전에** 안내한다(결과 보고에서 처음 말하지 않는다). 무엇이 바뀔 때 어디를 고치는지의 기준 표는 `lv-spec` 9절 "디자인 뒤 수정 기준"에만 있다(이 스킬은 기획서를 고치지 않는다).
- 디자인 뒤 화면을 처음 만들면 기획서 쪽 표시(`data-spec-designed` — 기획 스킬이 그 화면을 디자인 이후로 알아보고 와이어프레임을 고치지 않는 근거)를 `lv-spec`에 요청하도록 사용자에게 알린다 — 이 스킬은 기획서를 고치지 않는다. 빌드와 `living doctor`가 "디자인 이후 표시 누락" 경고(대응표에 페이지 파일이 있는 화면인데 기획서 `article`에 표시가 없음 — 막지는 않는다)로 같은 것을 알려 준다 — 경고가 나오면 그 화면의 표시를 `lv-spec`에 요청한다.

## 8단계. 체크리스트 — 검증기가 못 보는 것만

- [ ] 디자인 입력(시안·가이드 또는 "기획자가 결정" 합의)과 화면이 일치한다.
- [ ] 색·간격·타이포는 **토큰만** 쓴다, 컴포넌트 블록을 재사용했다(`components.md`).
- [ ] 접근성 최소 기준(대체 텍스트, 레이블, 포커스, 대비)을 지켰다.
- [ ] 모든 데모 동작에 `DEMO: … | 교체: …`, 운영 확정이 필요한 곳에 `TBD:`가 있다.
- [ ] 설명성 텍스트가 없다(사람이 확인).
- [ ] 각 상태 시나리오가 기본 상태에서 출발해 실제 화면 상태를 재현한다.
- [ ] 기획섹션 식별자(화면 ID·마커 번호·상태·오버레이 이름)를 바꾸거나 지우지 않았다 — 필요하면 반영 목록(대상 기획서)으로 요청했다.
- [ ] 새로 발급한 식별자가 있으면 기획섹션에 역방향 반영이 필요하다고 알렸다(6단계).
