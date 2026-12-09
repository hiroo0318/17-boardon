# `binding` — 바인딩 로그 CLI

> **호출**(2026-10-04, `living-init`): 이 도구는 통합 명령으로 부른다 — 프로젝트에서는 `.living/bin/living <도구> … --expect <하네스 버전>`(초기화가 놓는 프로젝트 고정 사본), 제품 저장소에서는 `node tools/living/bin/living.js <도구> …`. 아래 예의 `living`은 그 경로다. 변경 명령은 공통 관문을 거치며 `binding apply`·빌드는 작업 토큰(`--work`)과 체크포인트가 전제다(`tools/living/README.md`).

계약 `living-plan-design.md` §4-7(바인딩 로그·레지스트리·잠금·작업 manifest·복구)의 구현이다.
기획섹션·퍼블리싱섹션 스킬과 빌드·동기화 스킬은 이 절차를 직접 수행하지 않고 **이 CLI만 호출한다**(§4-7-8).

- Node 20+ / 외부 의존성 0 (`node:fs`, `node:crypto`, `node:child_process`, `node:test`만 사용)
- 실행: `living binding <명령> [인자] [--dir binding]`
- `--dir`는 `binding/` 폴더 경로(기본값 `binding`). 모든 명령이 받는다.
- 표준 출력은 JSON(‐`pending --format md`만 텍스트), 경고·오류는 표준 에러. 실패는 비0 종료.

## 명령

| 명령 | 역할 | 책임 경계 |
|---|---|---|
| `init` | `binding/` 초기화(빈 로그, `revision:0` 레지스트리, 빈 `pending/`) | 기획섹션 스킬이 사용자 확인 후 호출 |
| `plan <events.json>` | 이벤트 목록(잠정 ID, 자기 섹션 `apply` 포함)을 받아 `pending/{operationId}.json`을 `planned`로 생성 | 이벤트 내용은 스킬이 결정. **`apply`가 하나도 없는 작업은 거부**한다(§4-7-6). `--compensates <원 operationId>`면 보상 manifest로 만든다 |
| `commit <operationId>` | 절차 3~8: 잠금, `revision`/`hash` 대조, 번호 확정(화면 → `screenRef` → 마커, 기존 이벤트는 복원), 변경 이벤트 append(**저장 관문**), 레지스트리 재생성, `registry_committed`, 해제. **`resolvedIds`를 출력** | 상태·오버레이 충돌, 로그 무효, 관문 거부, 잠금 실패는 phase·manifest·로그를 바꾸지 않고 사유 반환 |
| `apply <operationId> --check {room}=<cmd> [--check {room}=<cmd>]` | 절차 10~12를 **섹션별로**: manifest에 `apply`가 정의된 섹션마다 그 섹션의 검증기를 돌리고, 통과한 섹션의 `apply`만 두 번째 잠금에서 **재판정 후** append·레지스트리 재생성하며 `applyStatus`를 갱신한다. 모든 섹션이 `committed`면 `apply_committed` → manifest 삭제, 아니면 `source_applied` 유지 | 검증 실패한 섹션은 `pending`으로 남기고 사유 반환(비0 종료). **`--check`가 없는 섹션은 처리하지 않는다** — 검증 없는 `apply`는 없다. 재실행은 멱등. **경합 패배**(재판정에서 보상 발견)는 검증 실패와 구분해 `reason: "compensation_race"`·`refusedBy`로 반환하고 로그·phase를 바꾸지 않는다. **수동 확인 게이트**(아래 "수동 확인 게이트") — 수동 확인 유형 원본이 `--confirm`에 없으면 검증기를 돌리지 않고 `pending`. 검증기의 stdout은 받아 두었다가 **실패일 때만** stderr로 내보내고(성공이면 화면에 내지 않는다), 검증기 stderr(경고)는 성공·실패 모두 그대로 보인다 — `apply`의 stdout에는 결과 JSON만 남는다 |
| `cancel <operationId> [--version {room}=<versionId> …]` | `planned`(로그에 쓴 것 없음)면 manifest 삭제. 변경 이벤트가 로그에 있고 committed = 0이면 **철회 보상 manifest를 자동 생성**(원 manifest 보존·차단)하고, 이후는 보상 절차(`commit` → 소스 원복 → `apply --check`). 대상이 보상 manifest면 `planned`일 때만 삭제 | **로그에 직접 쓰지 않는다.** committed ≥ 1이면 거부(실패 섹션 재개 / 수동 보상 안내). `delete`가 포함된 작업은 거부. `--version`은 필요한 섹션 집합과 정확히 일치해야 한다. 재실행은 멱등(`reused: true`), 버전이 다르면 충돌 거부 |
| `verify` | **빌드·버전 확정용**(인자 없음): 로그·레지스트리 검증, pending 잔존 시 실패 | 빌드·버전 확정 전 필수 |
| `verify --room N --ids <ids.json>` | **빌드용 산출물 검증**(`--operation` 없음): 인자 없는 `verify`와 같은 검증(pending 잔존 시 실패) + §4-8 4분류. ②·④ 대상은 **`apply`된 이벤트만** | 빌드 스크립트가 산출물 식별자 목록을 넘겨 부른다. 다채널 레지스트리면 `--scope` 필수(아래 "채널 범위") |
| `verify --room N --ids <ids.json> --operation <operationId>` | **`apply`용**(섹션별 검증기가 호출): 그 작업 manifest 네 조건 확인 + §4-8 4분류(현재 작업의 `issue`는 존재·`delete`는 부재). pending은 경고로만 | 아래 "`verify` 두 용도". `--operation`만 있고 `--ids`가 없으면 거부. 다채널 레지스트리면 `--scope` 필수 |
| `pending --room 2\|3 [--scope <prefix,…>]` | 동기화 대기 목록(§4-7-5)을 §4B-4 형식으로 렌더링. `--scope`면 그 접두어 화면의 항목만 | 파일로 관리하지 않음. 결과에 `revision` |
| `recover` | `pending/`을 훑어 phase별로 처리 | 아래 |

`recover`의 출력은 `{operations: [{operationId, phase, action, ...}]}`이며 `action`은 다섯 값 중 하나다(§4-7-8): `committed`(commit 재개) / `applied`(apply 재개, 성공 여부는 `ok`·`applyStatus`로 확인) / `cleared`(정리) / `skipped`(같은 회차에 이미 정리됨) / `none`(소스 반영 필요 또는 검증기 없음). 보상 관계는 `compensates`·`blockedBy`·`clearedOriginal`로 드러난다.

`recover`의 경계 — **자동 복구**와 **다음 수행 단계 안내**를 구분한다. CLI는 로그·레지스트리·manifest는 복구하지만 중단된 HTML·디스크립션 편집은 손대지 않는다.

- `planned` → `commit` 재개(자동).
- `registry_committed` → `resolvedIds`와 "소스 반영 필요"를 반환하고 멈춘다. 소스 반영은 스킬(세션)이 한 뒤 `apply`를 호출한다. 보상 manifest면 `next: "apply after source rollback"`과 함께 "소스 원복" 안내를 낸다. 보상이 진행 중인 원 작업은 `blockedBy`로 표시하고 건드리지 않는다.
- `source_applied` → `applyStatus`를 **로그로 다시 계산**한 뒤, `pending`인 섹션 중 `--check`가 주어진 것만 `apply` 재개(자동). 주어지지 않았으면 `{operationId, pendingRooms, next:"apply with --check"}`를 출력하고 멈춘다.
- `apply_committed` → manifest 삭제(자동, 보상 manifest면 원 manifest부터).

## 체크포인트 대조 (계약 §3-4-5, 2026-10-03)

실행 파일의 `apply`는 공통 관문 세션을 통해 **작업 토큰의 마지막 체크포인트가 같은 작업의 반영 전 체크포인트**(`living checkpoint <토큰> --for apply --operation <op>`)일 때만 진행한다. 바인딩 도구는 저작 입력을 모르므로 관문 세션의 확인 함수(`living/lib/guard.js` `assertCheckpoint`)를 세 지점에서 부른다: ① 첫 내부 쓰기(`setApplyStatus`) 전 — 종류·작업 id·`--check` 요청 섹션 ⊆ 대상 섹션·입력 동일·반영 이벤트 화면 ⊆ 승인 화면, ② 섹션마다 검증기 실행 직전, ③ 섹션마다 `commitRoomApplies` 잠금 안 `appendEvents` 직전 — 저작 입력 = 체크포인트, 바인딩 = 체크포인트 로그 바이트 + **이 호출이 실제로 추가한 텍스트**(`appendEvents`가 쓴 텍스트를 돌려준다). ②·③ 거부는 앞 섹션만 기록된 부분 성공이며 선언 없는 반영 전 재체크포인트로 재개한다. 관문 세션이 없으면(내부 모듈 테스트) 아무것도 하지 않는다. 상세: `tools/living/README.md` 4B절.

## 섹션별 `apply`와 `applyStatus` (§4-7-6)

한 작업이 두 섹션의 산출물을 함께 고칠 수 있다(퍼블 우선 최초 등록 §4A-6). manifest는 섹션마다 `apply`를 사전 정의하고(`actorRoom: 2` = 기획섹션, `3` = 퍼블리싱섹션), 각 섹션의 `apply`는 **그 섹션의 검증기가 통과해야만** 기록된다.

- `applyStatus`는 `{"2":"committed"|"pending","3":…}` 형태로 manifest에 있지만 **캐시**다. 진실은 로그(그 섹션의 사전 정의된 `apply.eventId`가 있는가)이며, `apply`·`cancel`·`recover`·`verify`는 모두 시작할 때 로그로 다시 계산한다.
- 검증기는 CLI가 모른다 — `--check 2=…`에 §4-8의 `spec-verify`/`desc-verify`를, `--check 3=…`에 `pub-verify`를 넘긴다.
- 부분 성공(한 섹션만 `committed`) 상태에서 `cancel`은 거부된다. 기본 경로는 실패한 섹션을 고쳐 `apply`를 재개하는 것이고, 되돌리려면 역연산 이벤트로 보상 manifest를 직접 작성해 `plan --compensates`로 계획한다(아래).
- 기획 우선의 일반 작업은 섹션이 하나뿐이라 `--check 2=…` 하나면 되고 동작이 달라지지 않는다.
- **모든 작업은 최소 한 섹션의 `apply`를 사전 정의해야 한다.** `plan`이 이를 거부하므로 "산출물에 반영됐다"는 기록 없이 닫히는 작업은 없다.

## 허용값과 저장 관문 (§4-7-3)

- `actorRoom`은 **모든 이벤트**(변경·`apply`)에 필수이며 **정수 2(기획섹션)·3(퍼블리싱섹션)만** 허용한다(`kind: screen`은 2만). 변경 이벤트의 `applyRooms` 원소도 같다. 누락·범위 밖·문자열(`"2"`)은 경고가 아니라 **실패**다. `operationId`가 없는 로그 이벤트도 실패다.
- **`versionId`(비어 있지 않은 문자열)도 모든 이벤트(변경·`apply`)에 필수**다 — 없으면 어느 버전의 변경인지 알 수 없어 `cancel --version`이 섹션별 버전을 강제하는 것과 비대칭이 된다. 누락·빈 문자열·비문자열은 `actorRoom`과 같은 경계(입력·저장·저장 결과)에서 실패다.
- 같은 허용값을 **네 경계**가 같은 함수(`lib/util.js`의 `roomProblem`·`parseRoomArg`)로 검사한다: 입력(`plan`), 저장(`log` 검증·append 관문), 저장 결과(`verify`), CLI 인자(`apply --check {room}=`, `cancel --version {room}=`, `pending --room`, `verify --room` — 문자열 `2`/`3`만 받아 정수로 바꾼다).
- **로그 append는 관문 하나만 지난다**(`lib/log.js`의 `appendEvents`): 잠금 안에서 기존 로그를 읽어 `[...기존, ...추가]` 전체를 검증하고, 실패가 하나라도 있으면 **아무것도 쓰지 않는다**(로그 길이 불변). `commit`·`apply`(와 이를 부르는 `recover`)의 로그 쓰기는 모두 여기를 지나며, 손으로 고친 manifest도 여기서 걸린다. `commit`·`apply`는 manifest·phase를 바꾸기 전에 같은 검사를 먼저 돌리므로 관문 거부 시 phase·레지스트리·manifest도 그대로다.

## 잠금 구간 (§4-7-6 제약, 2026-09-23)

**공용 상태(로그 + `pending/` 디렉터리)를 읽어 내리는 판정이 공용 상태 쓰기로 이어지면, 읽기부터 쓰기까지 `registry.lock` 안에서 한다.** 한 사람이 세션을 여러 개 띄우는 것이 현실 조건이므로 동시 실행을 전제한다.

| 명령 | 잠금 안 | 잠금 밖 |
|---|---|---|
| `cancel` | 로그·`pending/` 읽기 → 자격 판정 → 기존 보상 확인 → 보상 manifest 생성(또는 `planned` manifest 삭제) | `--version` 등 인자 검증 |
| `plan --compensates` | 자격 판정 → 기존 보상 확인 → manifest 생성 | 입력 파일 읽기·이벤트 검증 |
| `apply` | **재판정**(원 manifest 존재·phase·보상 부재·`applyStatus`) → append → 레지스트리 재생성 → phase 전이 | 섹션 검증기 실행 |
| `commit` | 원 manifest·보상 관계 재확인 → 번호 확정 → append → 레지스트리 재생성 | manifest 최초 읽기 |
| `pending`·`verify` | — | 읽기 전용이라 잠금을 잡지 않는다 |

- 일반 `plan`은 공용 불변식을 만들지 않으므로 잠금을 잡지 않는다. 자기 작업 manifest의 `phase`·`applyStatus` 갱신도 잠금 없이 atomic rename으로 한다.
- **`apply`의 경합 패배**: 검증기는 잠금 밖에서 도는 동안 다른 세션이 보상을 확정할 수 있다. 잠금 안 재판정에서 보상이 발견되면 append 없이 지며, 검증 실패와 구분되는 결과를 낸다 — stdout `{"ok": false, "refusedBy": "<보상 operationId>", "reason": "compensation_race", …}`, stderr `보상 경합 패배: … 검증 실패가 아닙니다`, 종료 코드 1, 로그·레지스트리·phase 불변.
- **`cancel`의 멱등은 동시 실행에서도 성립한다**: 같은 원 작업에 `cancel`이 동시에 둘 들어와도 보상 manifest는 하나만 생기고, 나중 것은 같은 `operationId`를 `reused: true`로 돌려받는다. 동시 `plan --compensates` 둘은 하나만 성공하고 다른 하나는 "원 작업당 하나"로 거부된다.
- 이 잠금 방식은 **한 머신** 안에서만 유효하다. 프로젝트 폴더를 여러 머신에 동기화하는 경우 레지스트리 쓰기는 한 머신에서만 한다.

## 작업 취소 `cancel` (§4-7-6, 2026-09-22 재정의)

`cancel`은 **로그에 직접 쓰지 않는다** — CLI는 소스가 그 사이 편집됐는지 알 수 없으므로 취소도 검증된 반영 절차를 탄다. 동작은 로그로 재계산한 `applyStatus`로 갈린다.

| 상태 | 동작 |
|---|---|
| `planned` — 로그에 쓴 것이 없음 | manifest만 삭제(`action: "deleted"`). `--version`은 있어도 없어도 된다 |
| 변경이 로그에 있고 **committed = 0** | **철회 보상 manifest를 자동 생성**(`action: "compensation_planned"`). 원 manifest는 보존되고 보상이 끝날 때까지 `commit`·`apply`·`cancel`이 막힌다. 이후 `commit` → 소스 원복 → `apply --check` |
| committed ≥ 1 | 거부 — 실패 섹션을 고쳐 `apply` 재개, 또는 (pending ≥ 1일 때) 수동 보상 |
| 원 작업에 `delete` 포함 | 거부 — `delete`의 역연산은 재발급인데 결번은 재사용하지 않는다 |
| 대상이 보상 manifest | `planned`면 보상만 삭제(원 작업은 이전 phase 그대로 재개 가능), `registry_committed` 이후는 거부(끝까지 `apply`) |

```sh
living binding cancel <operationId> --version 2=front-2-0.8.1 --version 3=front-3-1.2.1 --expect 1.0
# → {"operationId": "<보상 id>", "action": "compensation_planned", "compensates": "<원 id>", "reused": false,
#    "next": "commit → 소스 원복 → apply --check"}
living binding commit <보상 id> --expect 1.0
# 되돌린 상태로 소스를 원복한다(CLI는 소스를 고치지 않는다)
living binding apply <보상 id> --check 2=<cmd> --check 3=<cmd> --expect 1.0 --work <토큰>   # 원 → 보상 순으로 manifest 삭제
```

- **`--version {room}=<versionId>`**: 철회 이벤트에는 원 작업 시점 버전을 재사용하지 않고 섹션별 새 버전을 받는다. 필요한 섹션 집합 = 원 `applyRooms` ∪ 변경 이벤트의 `actorRoom`이며, 입력과 **정확히 일치**해야 한다(누락·초과·같은 섹션 반복 모두 거부, 기대 집합을 보여 준다). 역연산 이벤트도 `apply`도 **각자 자기 `actorRoom`의 버전**을 갖는다.
- 역연산은 **나중 변경부터** 되돌린다 — 같은 식별자를 여러 번 바꾼 작업도 원래 값으로 돌아간다.
- **멱등**: 같은 원 작업에 보상 manifest가 이미 있으면(자동이든 수동이든) 섹션별 버전이 같을 때 그것을 돌려주고(`reused: true`), 다르면 새로 만들거나 덮어쓰지 않고 충돌로 거부한다.
- **자기 검증**: 생성 결과를 `plan`의 입력 검증과 보상 검증(`validateCompensation`)에 다시 통과시키며, 실패하면 파일을 만들지 않는다. 역연산 정의는 `lib/inverse.js`의 표 하나를 생성기와 검증기가 공유한다.
- 원 manifest가 없어도 로그의 `operationId`·`applyRooms`로 원 변경 이벤트와 섹션 집합을 복원한다.

## 보상 manifest (§4-7-6)

되돌리기는 **보상 manifest**로 한다 — 일반 manifest이되 `compensates: <원 operationId>`를 가지며, 원 식별자에 `delete`를 남길 뿐 재발급하지 않는다. 미반영 작업(committed = 0)의 보상은 `cancel --version`이 자동으로 만들고, 부분 성공한 작업(committed ≥ 1 ∧ pending ≥ 1)의 보상은 직접 작성해 `plan --compensates`로 계획한다.

```sh
living binding plan compensate.json --compensates <원 operationId> --expect 1.0
living binding commit <보상 operationId> --expect 1.0
living binding apply <보상 operationId> --check 2=<cmd> --check 3=<cmd> --expect 1.0 --work <토큰>
```

- **자격은 `phase`가 아니라 로그로 재계산한 `applyStatus`로 판정한다(4분기)**: ① 원 작업이 로그에 쓴 변경이 없음(`planned`) → 거부(`binding cancel`로 단순 삭제) ② 변경이 로그에 있고 committed = 0 → 허용(수동 작성도 되지만 `cancel --version`이 만들어 준다고 `note`로 안내) ③ committed ≥ 1 ∧ pending ≥ 1 → 허용 ④ pending = 0 → 거부(완료 작업이라 `binding recover` 정리 대상).
- **원 manifest가 `pending/`에 없어도(파일 유실 등) 보상할 수 있다.** `--compensates <원 operationId>`를 주면, 로그에서 그 `operationId`를 남긴 변경 이벤트(`issue`/`relabel`/`delete`/`change`)를 모아 원 작업의 변경 집합으로 삼는다(§4-7-3의 `operationId` 필드 덕분에 가능하다). 원래 필요했던 섹션 집합은 그 이벤트들의 `applyRooms`(전부 같아야 하며, 다르면 로그 손상으로 거부)에서 정확히 읽어 committed/pending을 판정한다 — 시스템에 존재할 수 있는 섹션을 가정하지 않는다. 로그에도 그 `operationId`가 없거나, 이 기능 이전에 남아 `applyRooms`가 없는 로그면 거부한다.
- 원 작업당 보상 manifest는 **하나**다.
- **이벤트는 원 작업의 역연산이어야 하고 CLI가 검증한다.** 보상 이벤트마다 `payload.compensatesEventId`(원 작업의 변경 이벤트)가 필수이며, 원 작업의 **모든** 변경 이벤트에 정확히 하나가 대응해야 한다(일부만 되돌리는 보상은 없다). `issue`는 쓸 수 없다.
- **보상 manifest의 `apply` 섹션 집합은 원 작업의 `applyRooms` 전체와 정확히 일치해야 한다** — committed였던 섹션은 반영을 되돌리고, pending이던 섹션도 되돌림을 반영했다고 기록해야 대기 목록에서 사라진다. 부분 집합·초과 집합은 `plan`이 기대 집합과 실제 집합을 보여주며 거부한다.
- **같은 식별자를 여러 번 바꾼 원 작업의 역연산은 원 순서의 정확한 역순이어야 한다** — 나중 변경부터 되돌려야 레지스트리 최종 값이 원래대로 돌아간다. `plan`이 식별자(`screenId`·`kind`·`id`)별로 순서를 검사해 어긋나면 기대·실제 순서를 보여주며 거부한다. `cancel`의 자동 생성은 이 순서로 만든다.

  | 원 이벤트 | 보상 이벤트 |
  |---|---|
  | `issue` | 같은 `(screenId, kind, id)`의 `delete` |
  | `relabel {previousTitle: A, newTitle: B}` | `relabel {previousTitle: B, newTitle: A}` (같은 대상) |
  | `change {changeType: T, before: X, after: Y}` | `change {changeType: T, before: Y, after: X}` (같은 대상) |
  | `delete` | 없음 — 결번은 재사용하지 않으므로 `delete`를 포함한 작업은 보상 대상이 아니다 |

  ```json
  { "eventId": "c1", "op": "delete", "actorRoom": 2, "kind": "marker", "screenId": "HVM-MO-01-00", "id": "6",
    "payload": { "reason": "퍼블 반영 실패로 철회", "compensatesEventId": "e7" } }
  ```

- **정리 순서는 crash-safe다**: 보상 manifest를 `apply_committed`로 기록 → **원 manifest 삭제** → 보상 manifest 삭제. 중간에 끊기면 `recover`가 `apply_committed`인 보상 manifest를 보고 원 manifest(남아 있으면)를 지운 뒤 자신을 지운다. 반대 순서면 원 작업이 되살아나 되돌린 변경과 반대되는 `apply`를 남길 수 있다.
- 보상이 진행 중인 동안 원 작업의 `commit`·`apply`·`cancel`은 거부된다. 보상 manifest는 **`planned`일 때만** 취소할 수 있고(원 작업은 이전 phase 그대로 재개), `registry_committed` 이후에는 거부된다 — 역연산이 이미 로그에 있으므로 끝까지 `apply`한다.
- `recover`는 차단된 원 작업을 `blockedBy`로, `verify`는 pending 목록에 `(compensates <id>)`로 표시한다. 결과에 `clearedOriginal`이 있으면 원 manifest가 정리된 것이다.

## 옵션

| 옵션 | 쓰는 명령 | 뜻 |
|---|---|---|
| `--dir <경로>` | 전부 | `binding/` 폴더 (기본 `binding`) |
| `--queue-item <ID>` | `plan` | 이벤트의 출처 큐 항목 |
| `--channel <AA-BB>` | `plan` | 잠정 화면 ID를 확정할 채널 접두어 (파일의 `channel` 또는 `payload.channel`로도 줄 수 있다) |
| `--compensates <operationId>` | `plan` | 부분 성공한 작업을 되돌리는 보상 manifest로 계획한다 (파일 최상위 `compensates`로도 줄 수 있다) |
| `--check {room}=<명령>` | `apply`, `recover` | 그 섹션의 검증기. 종료 코드 0이면 통과. 섹션마다 한 번씩 줄 수 있고, 주지 않은 섹션은 처리하지 않는다. `room`은 2·3만 |
| `--version {room}=<versionId>` | `cancel` | 철회 보상에 쓸 섹션별 새 버전. 필요한 섹션 집합과 정확히 일치해야 한다. `room`은 2·3만 |
| `--confirm {room}=<eventId,…>` | `apply`, `recover` | 수동 확인 유형 원본의 확인 선언. 반복 가능. `room`은 2·3만 |
| `--confirmed-by <이름>` | `apply`, `recover` | 확인한 사람. `--confirm`이 있으면 필수(빈 문자열 거부), `--confirm` 없이 단독으로 주면 거부 |
| `--confirm-note <문장>` | `apply`, `recover` | 선택. `manualConfirm.note`로 남는다 |
| `--room 2\|3` | `pending`, `verify` | 대상 섹션. 그 밖의 값은 거부 |
| `--format md\|json` | `pending` | 기본 `md`(§4B-4 형식) |
| `--ids <ids.json>` | `verify` | 산출물의 식별자 목록. §4-8 4분류를 검사. `--operation`이 없으면 빌드용, 있으면 apply용 |
| `--operation <operationId>` | `verify` | apply용 검증의 대상 작업. `--ids`와 함께만 쓴다(`--ids` 없이는 거부) |
| `--scope <prefix,…>` | `verify`(`--ids`와 함께), `pending` | 채널 범위 — 화면 ID 접두어 콤마 목록(아래 "채널 범위 `--scope`"). 전역 `verify`에 주면 거부 |

## 전역 `verify`의 구조화 결과 (§4-7-8, 2026-09-29)

인자 없는 `verify`는 기존 `ok`·`failures`·`revision`·`hash`에 더해 다음을 낸다(`--ids` 형태의 출력은 그대로).

- `integrity: { ok, failures }` — 로그 검증(`validateEvents`)·`registry.json` 존재·revision·hash·본문 hash 대조 실패만. 로그를 읽지 못하면(마지막 줄 잘림 등) 그 사유가 여기 들어가고 `revision`·`hash`는 `null`이다.
- `pendingManifests: [{ operationId, phase, rooms, screenIds }]` — `rooms` = `apply`가 정의된 섹션(정수), `screenIds` = 변경 이벤트의 `screenId`/화면 `id`(잠정 화면은 잠정 ID 그대로).
- **불변식**: `ok === (integrity.ok && pendingManifests.length === 0)`. `failures`는 `integrity.failures`(먼저)와 진행 중 작업 줄(마지막) 외에 없다. 호출자(`sync-diff`)는 종료 코드가 아니라 이 필드로 "무결성 실패(중단)"와 "정상 진행 중 작업(차단 항목)"을 구분한다. 종료 코드는 그대로(둘 다 1).

## `verify` 세 형태 (§4-7-8, 2026-09-24)

`apply --check 2="spec-verify … --binding binding"` → `spec-verify`가 `binding verify --ids`를 부르는 체인에서, `apply` 시점엔 자기 manifest가 반드시 pending이므로 빌드용 검사(pending 잔존 = 실패)를 쓰면 **정상 흐름의 `apply`가 항상 실패**한다. 그래서 apply용을 따로 두고, 빌드 시 산출물 4분류를 위한 `--room --ids`(`--operation` 없음)도 남긴다.

| 용도 | 호출 | pending manifest | 4분류 |
|---|---|---|---|
| 빌드·버전 확정 | `verify` (인자 없음) | 하나라도 있으면 **실패** | — |
| 빌드용 산출물 검증 | `verify --room N --ids <ids.json>` | 하나라도 있으면 **실패** | ②·④ 대상 = 이 섹션이 `apply`한 변경만(현재 작업 집합 없음) |
| `apply` 직전 | `verify --room N --ids <ids.json> --operation <operationId>` | `warnings`로만 보고 | ②·④ 대상 = 이 섹션이 `apply`한 변경 ∪ **현재 작업 이벤트 집합** |

- `--operation`의 manifest가 ① 존재 ② `phase ∈ {registry_committed, source_applied}` ③ 요청 섹션의 `apply`를 사전 정의 ④ 로그로 재계산한 그 섹션 `applyStatus = pending` — 넷 중 하나라도 어긋나면 **실패**다(경고 아님). 임의의 `operationId`로 우회할 수 없다.
- **현재 작업 이벤트 집합** = 그 manifest에서 `--room` 섹션의 사전 정의 `apply`가 `sourceEventId`로 가리키는 변경 이벤트(로그 순서). 이중 반영 작업에서 다른 섹션만 담당하는 변경은 빠진다. `issue` → 산출물에 존재, `delete` → 부재.
- ②·④는 식별자가 아니라 **이벤트** 단위다 — 같은 섹션이 발급했더라도 `apply`가 없고 현재 작업도 아닌 번호(다른 세션의 commit만 된 작업)는 ③처럼 허용한다.
- 출력에 `operation: { operationId, room, events: [eventId…] }`가 붙는다. 섹션별 검증기(`spec-verify`)는 이 `events`로 `relabel`(marker) 대조 대상을 정한다.
- `relabel`(표시명)·`change`(위치·동작)의 실제 반영은 `verify`가 보지 않는다 — `relabel` marker는 섹션별 검증기가 대조하고, 나머지는 수동 확인 게이트가 맡는다.

## 채널 범위 `--scope` (§4-3·§4-7-8, 2026-09-28)

공용 `binding/`에 채널이 둘 이상(Front `HVM-MO` + Admin `HVM-BO` 등)이면, 로그 전체를 보는 4분류는 다른 채널이 반영한 이벤트를 이 산출물의 누락으로 판정한다. 그래서 산출물 검증은 **채널 범위**로 나눈다.

- **범위의 단위** = 화면 ID 접두어 `AA-BB`(`HVM-MO-01-00` → `HVM-MO`). 문법 `^[A-Za-z0-9]+-[A-Za-z0-9]+$`. "그 채널에 속해야 하는 전체 화면" = 레지스트리에서 그 접두어를 가진 모든 화면이며, 산출물에 있는 화면에서 범위를 유도하지 않는다(화면이 통째로 빠져도 잡기 위해).
- **인자**: 콤마 목록(`--scope HVM-MO` 또는 `--scope HVM-MO,HVM-AP`). 빈 목록·빈 항목·중복·문법 위반은 **인자 오류**(결과 JSON 없이 비0). **레지스트리에 화면이 하나도 없는 접두어**가 하나라도 있으면 실패 — "검사 대상 없음"으로 통과시키지 않는다.

| 호출 | 범위 없음 | `--scope` |
|---|---|---|
| `verify`(인자 없음, 전역) | 현행 그대로 | 주면 인자 오류 — 전역 검증은 범위와 무관 |
| `verify --room N --ids …`(빌드용·apply용) | 레지스트리 접두어가 **하나 이하**면 현행, **둘 이상**이면 실패("다채널 레지스트리 — `--scope` 필요") — 접두어는 삭제 여부와 무관하게 등록된 모든 화면 기준 | ① 산출물 식별자(화면 목록과 마커·상태·오버레이의 소속 화면)는 레지스트리에 있고 **범위 안**이어야 한다. ②~④는 **범위 안 화면의 이벤트만**(`kind: screen`은 `id`, 그 외는 `screenId`의 접두어). 범위 안 화면이 산출물에서 통째로 빠지면 ②·④가 잡는다. apply용에서 **현재 작업 이벤트가 범위 밖이면 건너뛰지 않고 실패**. 결과에 `scope: [prefix…]` |
| `pending --room N` | 전체(현행) | 범위 안 화면의 항목만. `revision`은 범위 없음과 같다. JSON에 `scope`, md 머리글에 `· 범위 …` |

**정책**(§4-8): 산출물 검증은 채널 범위로 나뉘며 **다른 채널의 반영 대기는 허용**한다. **진행 중 작업(pending manifest)은 전역으로 모든 빌드를 차단**한다 — 한 작업이 여러 접두어에 걸칠 수 있어 작업 단위 무결성을 채널별로 쪼개지 않는다. 그래서 `--scope`가 있어도 빌드용 `verify --ids`는 다른 채널의 진행 중 작업에 막힌다(apply용은 지금처럼 경고).

## 수동 확인 게이트 (§4-7-3 분류표, §4-7-8 `apply --confirm`, 2026-09-24)

원본 이벤트 유형별로 **자동 검증 / 수동 확인**을 고정한다. 입력(`apply --confirm`)·저장(`validateEvents`) 두 경계가 같은 함수 `confirmKind`(`lib/log.js`)를 쓴다.

| 원본 이벤트 | 분류 | 근거 |
|---|---|---|
| `issue`·`delete`(모든 kind) | 자동 | 식별자 존재·부재를 섹션 검증기 + `verify --ids`가 판정 |
| `relabel`(marker) | 자동 | 디스크립션 항목 제목을 레지스트리 `title`과 대조(§4-8, `spec-verify`) |
| `relabel`(screen/state/overlay) | **수동 확인** | 표시명 속성이 선택 사항이라 대조 불가 |
| `change`(move/behavior/membership) | **수동 확인** | `before`/`after`가 자유 형식이고 산출물 구조 비교 규약이 없음 |

```sh
living binding apply <operationId> --check 2=<cmd> \
  --confirm 2=<eventId>,<eventId> --confirmed-by 완순 [--confirm-note "화면에서 위치 이동 확인"] --expect 1.0 --work <토큰>
```

- 그 섹션의 **아직 append되지 않은** `apply`가 참조하는 원본 중 수동 확인 유형이 `--confirm {room}=`에 전부 있어야 그 섹션을 진행한다. 부족하면 검증기를 돌리지 않고 `pending`으로 남기며, `sections[room].reason`과 `needsConfirm`에 누락 eventId와 `op`·`kind`·`description`·`before`/`after` 요약을 싣는다(stderr에도 한 줄씩).
- 인자 거부: `--confirm`이 있는데 `--confirmed-by`가 없거나 빈 문자열, `--confirm` 없이 `--confirmed-by`(또는 `--confirm-note`)만 있는 경우, 같은 eventId 중복(반복 `--confirm` 포함), 그 섹션 `apply`가 참조하지 않는 eventId, 자동 유형 eventId — 어느 것인지 표시한다.
- 이미 로그에 있는 `apply`의 원본은 재확인 대상이 아니다(재시도 멱등). 그 eventId를 다시 넘겨도 거부하지 않는다.
- append 시 해당 `apply`의 `payload`에 `manualConfirm: { by, at, note? }`를 붙인다. `at`은 append 시점이며 사전 정의 `eventId`·`sourceEventId`는 그대로다.
- 저장 경계: 원본이 수동 유형인 `apply`에 `manualConfirm`(비어 있지 않은 `by`, ISO `at`)이 없거나, 자동 유형인 `apply`에 `manualConfirm`이 있으면 `validateEvents` 실패 — append 관문과 `verify`에 그대로 실린다.
- **`--confirm`은 호출자가 사용자 확인을 받았다고 선언한 기록이지 승인의 증명이 아니다.** 로컬 CLI는 승인 자체를 검증할 수 없다. 경고만 내고 조용히 반영하는 경로는 없다.

## 결번 무효화 (§4-7-5)

대기 목록과 `verify --ids`의 4분류는 **결번 처리된 식별자의 이전 이벤트를 제외**한다 — `(screenId, kind, id)`별 마지막 `delete` 이전의 이벤트, 그리고 화면 `delete` 이전의 그 화면 전체 이벤트. 보상으로 지워진 식별자의 미완 `apply`는 "미반영"이 아니라 "무효화"이기 때문이다. `delete` 이벤트 자체는 상대 섹션이 반영해야 하므로 대기에 남는다.

또한 **보상된 원 이벤트**는 그것을 되돌리는 보상 이벤트(`payload.compensatesEventId`)를 섹션 R이 반영하면 R의 대기에서도 빠진다(§4-7-6 "pending이던 섹션도 되돌림을 반영했다고 기록해야 대기에서 사라진다"). `delete`로 되돌린 `issue`는 결번 규칙으로도 빠지지만, `relabel`·`change`는 이 규칙으로만 빠진다.

## 입력 형식

`plan`의 입력은 이벤트 배열 또는 `{ "channel": "HVM-MO", "queueItemId": null, "events": [...] }`다.
이벤트는 §4-7-3의 필드를 쓰되, manifest 단계에서만 다음이 추가로 허용된다.

- 잠정 ID: `temp-screen-n`(화면), `temp-marker-n`(마커). 상태·오버레이 ID는 자동 발급하지 않으므로 확정된 이름을 넣는다.
- `screenRef`: 잠정 화면 ID 또는 실제 화면 ID. 로그에 기록될 때 확정 `screenId`로 치환되고 `screenRef`는 사라진다.
- `payload.channel`(화면 `issue`): 잠정 화면 ID를 `AA-BB-11-00`으로 확정할 채널 접두어. 로그에는 남지 않는다.
- `eventId`가 없으면 CLI가 부여한다. 자기 섹션 `apply`도 이 목록에 미리 넣는다(§4-7-6). **`apply`가 하나도 없는 작업은 거부된다.**
- **`actorRoom`은 모든 이벤트에 정수 2 또는 3으로** 넣는다(위 "허용값과 저장 관문").
- `operationId`는 넣지 않는다 — `commit`·`apply`가 로그에 append할 때 그 작업의 manifest `operationId`를 자동으로 싣는다(§4-7-3). 로그에 `operationId`가 없는 이벤트는 `verify` 실패다.
- `applyRooms`도 넣지 않는다 — 변경 이벤트(`issue`/`relabel`/`delete`/`change`)를 append할 때 `commit`이 manifest의 `apply` 섹션 집합을 정수 배열로 자동으로 싣는다(§4-7-3). `apply` 이벤트에는 없다. 원 manifest가 사라져도 로그의 `applyRooms`만으로 "원래 몇 섹션의 반영이 필요했는가"를 정확히 복원할 수 있다(위 "보상 manifest" 참고). 변경 이벤트에 `applyRooms`가 없거나 원소가 허용값 밖이면 `verify` 실패다.

```json
{ "eventId": "e2", "op": "issue", "actorRoom": 2, "versionId": "front-2-0.7.0", "at": "2026-09-20T10:00:00+09:00",
  "operationId": "05ab775d-340f-4f2e-a0b2-c564e373edc4", "applyRooms": [2, 3], "queueItemId": null,
  "screenId": "HVM-MO-01-00", "kind": "marker", "id": "6", "payload": { "title": "자동로그인", "target": "#autoLogin" } }
```
- `change` 이벤트는 `payload`에 `changeType`과 함께 **`before`/`after`가 필수**다(역연산 검증 근거, §4-7-3):
  `{ "changeType": "move", "description": "비밀번호 입력을 소셜 버튼 아래로", "before": "이메일 아래", "after": "소셜 로그인 버튼 아래" }`

`verify --ids`의 입력:

```json
{ "screens": ["HVM-MO-01-00"],
  "markers":  { "HVM-MO-01-00": ["1", "2"] },
  "states":   { "HVM-MO-01-00": ["error"] },
  "overlays": { "HVM-MO-01-00": ["HVM-MO-01-00--find-id"] } }
```

## 전형적인 흐름 (기획섹션 기준)

```sh
living binding init --expect 1.0                        # 프로젝트에 binding/이 없을 때 1회
living binding plan ops/new-screen.json --expect 1.0    # → {"operationId": "..."}
living binding commit <operationId> --expect 1.0        # → {"resolvedIds": {...}}
# 확정 번호로 기획서 HTML·디스크립션을 작성한다 (CLI는 소스를 건드리지 않는다)
living binding apply <operationId> --check 2="living spec-verify check 기획서.html --binding binding --operation <operationId> --quiet --expect 1.0" --expect 1.0 --work <토큰>
#   change·relabel(screen/state/overlay)이 있으면 사용자 확인 후 --confirm 2=<eventId,…> --confirmed-by <이름>
living binding pending --room 3 --expect 1.0            # 퍼블리싱섹션이 반영할 목록
living binding verify --expect 1.0                      # 빌드·버전 확정 전 (pending 잔존 시 실패)
```

세션을 시작할 때는 먼저 `recover`로 `pending/`을 훑는다. `pending/`에 manifest가 남아 있으면 빌드·버전 확정을 차단한다.

## 테스트

```sh
cd tools/binding && npm test
```

`npm test`는 `node --test "test/*.test.js"`다. (Node 22에서는 디렉터리 인자 `node --test test/`가
테스트 파일 탐색 대신 디렉터리를 모듈로 실행하려 해 실패한다. `cd tools/binding && node --test`
또는 위 글롭 형태를 쓴다.)
