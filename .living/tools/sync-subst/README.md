# sync-subst — 식별자 치환 보조 도구

> **호출**(2026-10-04, `living-init`): 이 도구는 통합 명령으로 부른다 — 프로젝트에서는 `.living/bin/living <도구> … --expect <하네스 버전>`(초기화가 놓는 프로젝트 고정 사본), 제품 저장소에서는 `node tools/living/bin/living.js <도구> …`. 아래 예의 `living`은 그 경로다. 변경 명령은 공통 관문을 거치며 `binding apply`·빌드는 작업 토큰(`--work`)과 체크포인트가 전제다(`tools/living/README.md`).

계약 `living-plan-design.md` §4B-5 **"치환 — 실패 시 복구 가능한 치환"**과 **"치환 안전성 보강(2026-09-29)"**의 결정적인 부분이다. 동기화 스킬(`living-sync`, `skills/living-sync/SKILL.md`)이 확정된 짝(`미등록 X` → `누락/대기 Y`)을 산출물에 반영할 때 쓴다. AI는 짝 제안과 **자리 목록** 작성만 하고, 자리 유일성·백업·의도 선기록·교체·복구·**직접 재검증**·판정·잠금·예약은 이 도구가 한다.

- **바인딩 로그를 쓰지 않는다.** `binding/`은 읽기만 한다(전역 `binding verify`를 CLI로 부를 뿐). 쓰는 것은 대상 산출물 파일과 `.sync-backup/`뿐이다(테스트가 명령 전후 바인딩 해시로 고정).
- **원자적이 아니다.** 여러 파일을 차례로 고친다. 대신 파일마다 교체가 원자적이고(임시 파일 + `rename`), 쓰기 의도를 먼저 기록하므로 어느 시점에 프로세스가 죽어도 복구할 수 있고, 되돌리기가 남의 수정을 덮지 않는다(충돌 보존).
- **막는 대상은 프로세스 종료다.** 전원 차단(fsync 수준) 내구성은 범위 밖이다.
- **판정은 도구가 직접 실행한 결과로만** 한다. `judge`·`resolve`는 외부에서 넘긴 검증·대조 기록을 받지 않는다(`--diff`·`--verify*`는 인자 오류) — 오래된 기록으로 현재 오류를 완료 처리하는 것을 막는다.
- 자식 프로세스 판정은 `sync-diff`와 **같은 규칙**이다 — `tools/sync-diff/lib/child.js`를 그대로 쓴다(신호 종료·시간 초과는 JSON이 있어도 중단, 빈/잘못된 JSON·필수 필드 누락은 중단, 종료 코드만으로 판정하지 않는다). 시간 제한은 `SYNC_SUBST_TIMEOUT_MS`(기본 60초).
- **화면 ID는 치환하지 않는다**(`kind: screen` 자리는 `prepare` 거부 — 계약 §4B-5). 대상 kind는 marker·state·overlay.

## 경로와 백업

- **프로젝트 폴더** = `binding/`의 부모. 자리의 `file`과 `--input`은 프로젝트 폴더 기준 상대 경로다.
- 대상 파일은 `--input` 안이고, 실체 경로가 프로젝트 안·`binding/`·백업 밖이어야 한다.
- 백업·잠금·실행 기록 위치는 **프로젝트 고정** `{프로젝트}/.sync-backup/` — 프로젝트는 `binding/`의 **실제 경로(realpath)**의 부모다(같은 `binding/`을 심볼릭 링크 등 다른 경로로 지정해도 같은 위치). 위치를 바꾸는 옵션은 없다 — 위치가 둘이면 잠금·예약이 서로 보이지 않는다(`--backup-root`는 인자 오류).

**전환 안내(이전 버전에서 백업 위치를 바꿔 쓴 경우)**: 새 버전을 쓰기 전에 **이전 버전으로** 그 위치의 실행을 모두 종료 상태(`restore`·`discard`·`release`)로 만든다 — 관련 프로세스가 모두 끝났는지 확인하고, 한 번에 하나씩, 정리하는 동안 새 `sync-subst` 명령을 시작하지 않는다. 새 버전은 알 수 없는 이전 위치를 찾지 않는다.

```
.sync-backup/
  sync.lock              잠금({pid, host, nonce, at, command} — 임시 파일에 다 쓴 뒤 link로 게시)
  sync.lock.unlock       unlock의 보조 잠금(같은 방식)
  unlock.log             unlock 기록(누가·언제·무엇을)
  {runId}/
    plan.json            실행 기록(= 예약): seq·섹션·입력·범위·자리·확정 시점 바인딩·파일별 해시와 쓰기 의도·기준선·상태·판정·이력
    original/{file}      원본(prepare 때)
    substituted/{file}   치환본(apply 때, 교체 전)
    conflict/{file}.original|.substituted|.current   복원 충돌 시 세 벌
```

`plan.json`은 임시 파일 + `rename`으로 저장하고 저장할 때마다 `seq`를 1 올린다. 저장 중 종료로 `plan.json.tmp-*`만 남으면 다음 명령은 이전 `plan.json`으로 동작한다.

## 자리 형식 (`sites.json`, AI가 작성)

```json
{
  "binding": { "revision": 54, "hash": "sha256:…" },
  "diffFileHashes": { "front/login.html": "bc9d…", "front/spec/login.map.yml": "805e…" },
  "sites": [
    { "file": "front/login.html", "section": 3, "screenId": "SVC-WB-01-00", "kind": "marker", "from": "9", "to": "4",
      "before": "id=\"loginError\" data-m=\"9\"", "after": "id=\"loginError\" data-m=\"4\"" }
  ]
}
```

- `before`/`after`는 자리를 **정확히 한 곳** 가리키는 문자열 조각(치환 전·후). 줄 번호를 쓰지 않는다. 두 곳 이상에 매칭되면 앞뒤 문맥으로 넓힌다.
- `binding`·`diffFileHashes`는 **대조(`sync-diff diff`) 시점** 값 — `snapshot`이 뼈대를 만든다.
- **한 실행 = 한 섹션**(모든 자리의 `section` = `--section`). 기획서의 표시 번호(디스크립션 항목의 번호 표시)도 자리에 포함한다.

## 명령

```
sync-subst snapshot <file…> --diff <대조 결과> --binding <dir>
sync-subst capture --out <file> [--timeout <ms>] -- <명령> [인자…]
sync-subst prepare <sites.json> --binding <dir> --section 2|3 --input <기획서 파일 | .desc.md 폴더 | 퍼블 폴더> [--scope <prefix,…>]
sync-subst apply | check-sites | judge | resolve | restore | discard | status <runId> --binding <dir>
sync-subst release <runId> --binding <dir> --confirmed-by <이름>
sync-subst unlock --binding <dir> --confirmed-by <이름>
sync-subst list --binding <dir>
```

| 명령 | 잠금 | 하는 일 |
|---|---|---|
| `snapshot` | — | sites.json 뼈대 `{binding, diffFileHashes, sites: []}` — `binding`은 대조 결과의 revision·hash, 파일 해시는 지금 값(읽기 전용) |
| `capture` | — | 명령 실행 기록(종료 코드·신호·시간 초과·stdout). **판정 입력이 아니다** — 스킬 2단계에서 사람이 읽을 대조 결과와 `snapshot --diff`용으로 남긴다 |
| `prepare` | 등록 단계 | ① 섹션·입력·범위를 고정(`--scope`는 기획섹션만 — 퍼블 범위는 `structure.yml` `screenPrefixes`) ② 무결성·현재 revision·hash = sites.json(다르면 거부 — "diff부터 다시")·대상 파일 해시 = `diffFileHashes`·자리 유일성(before 1곳·after 0곳, 겹침 없음) ③ **치환 전 기준선을 직접 실행**(섹션 검증기 빌드용 `check --binding` + 그 섹션 입력만 넣은 `sync-diff diff`)해 결과와 입력 스냅숏 저장 — 실행 전후 스냅숏이 다르거나 실행 오류면 중단 ④ 잠금 안에서 **기존 실행 조회 → 예약 겹침 판정 → 새 실행 등록**을 한 번에 |
| `apply` | 전 구간 | 치환 직전 재확인(바인딩·파일 해시) → 상태 `applying` → 파일마다 ① 치환본 백업 ② `plan.json`에 원본·치환본 해시와 `writing: true` ③ 같은 폴더 임시 파일에 쓰고 `rename`(원본 파일 모드 유지) ④ `written: true`. 실패하면 복구 규칙으로 되돌리고 `restored`/`conflict`(쓰기 의도를 하나도 못 남겼으면 `prepared`로) |
| `check-sites` | — | 자리마다 `확인` / `치환 누락`(before가 남음 — 복원 사유) / `확인 불가`(after 0곳·여러 곳·파일 없음 — 보류 사유) |
| `judge` | 기록 단계 | 아래 "직접 재검증과 판정" |
| `resolve` | 기록 단계 | 보류 해소 — 아래 |
| `restore` | 전 구간 | 복구 규칙. 쓰기 도중 상태(`applying`, 의도만 기록)에서도 동작. 복구할 쓰기 기록이 없으면 거부(쓰기 전이면 `discard`) |
| `discard` | 전 구간 | 쓰기 전 `prepared`만 → `discarded`(종료) |
| `release` | 전 구간 | `conflict`만 — 사람이 충돌을 결정한 뒤 `--confirmed-by`와 함께 → `released`(종료). `conflict/` 세 벌은 보존 |
| `unlock` | 보조 잠금 | 보유자가 죽은 잠금을 사람이 해제 — 아래 "잠금" |
| `status` · `list` | — | 실행 기록 요약 · 실행 목록(상태·`seq`·예약 파일) |

## 복구 규칙 (`restore`·`apply` 실패 공통)

`writing` 또는 `written`이 기록되고 원본 복귀가 확인되지 않은 파일마다 현재 해시로 판정한다:

| 현재 파일 | 처리 |
|---|---|
| 원본 해시 | 그대로 두고 복귀 확인 기록(`alreadyOriginal`) — 의도만 기록되고 교체 전에 끝난 경우 |
| 치환본 해시 | 원본으로 되돌림(임시 파일 + `rename`), 복귀 확인 기록(`restored`) |
| 둘 다 아님 | 되돌리지 않는다 — `conflict/`에 원본·치환본·현재본 보존, 상태 `conflict`, 종료 1 |

그 파일의 이전 실행 임시 파일(`.{이름}.sync-tmp-*`)도 지운다. 상태 `restored`는 **쓰기 기록이 있는 파일 전부**가 원본 복귀로 확인됐을 때만이다.

## 직접 재검증과 판정

**입력 스냅숏** = 검증 입력 전체의 경로 목록과 해시(퍼블 폴더 전체 — 페이지·`spec/`·`resources/`; 흐름 A 기획서 파일; 흐름 B `.desc.md` 폴더 전체; 추가·삭제 포함, 입력 밖을 가리키는 링크는 중단, `.sync-backup/`·임시 파일 제외) + 바인딩(전역 `verify`의 무결성·revision·hash).

- 검증기·재대조 실행 **전후** 스냅숏이 같아야 한다 — 다르면 중단(재시도).
- **`judge`**는 추가로 `prepare` 때 스냅숏과 같아야 한다(치환 파일만 치환본 해시) — 다르면 치환 전 기준선과 비교할 수 없으므로 중단, "대조부터 다시".
- **`resolve`**는 `prepare` 스냅숏과의 동일성을 보지 않는다(넘김 처리로 입력이 바뀌는 것이 정상) — ① 현재 무결성 ② 새 재대조 ③ 자리(0곳·여러 곳이면 보류 유지) ④ 검증기 실패 0건을 모두 직접 확인. revision이 바뀐 것은 실패 사유가 아니다.
- **잠금 밖 검증 · 잠금 안 재확인**: 시작할 때 `plan.json`의 `seq`·해시와 입력 스냅숏(바인딩 포함)을 잡고, 검증기는 잠금 밖에서 실행한 뒤, 잠금 안에서 셋을 다시 비교한다. 하나라도 다르면 판정을 기록하지 않고 종료 2 "재시도"(상태 이름과 입력 파일이 같아도 실행 기록이 바뀌었으면 이전 검증으로 판정하지 않는다).

네 칸 판정(계약 §4B-5 판정표 — 위에서부터 먼저 걸리는 것):

| 판정 | 조건 | 처리 |
|---|---|---|
| 중단 | 검증기·재대조 실행 오류(신호·시간 초과·JSON·필드), 바인딩 무결성 실패, 검증 중 입력 변경, (`judge`) `prepare` 뒤 입력 변경 | 판정표에 넣지 않는다. 파일 그대로, 상태 `중단`(치환본이 남아 예약 유지, 다시 `judge` 가능). 종료 2 |
| 복원 | 치환 누락, 재대조에서 X가 남음(`일치`·`대기(삭제)`·`결번 잔존`·`미등록`) 또는 Y가 `일치`/`대기`가 아님, 검증기 실패 줄이 **치환 전 기준선**보다 늘어남(줄 그대로 다중집합) | 상태 `복원` — **권고**일 뿐 종료 상태가 아니다. `restore`. 종료 1 |
| 보류 | 복원 조건 아님 + 검증기 실패 1건 이상(또는 자리 확인 불가) | 자동 복원하지 않는다. `remainingFailures`는 **설명**(가림 추정 없음). 종료 1 |
| 완료 | 복원 조건 아님 + 검증기 실패 0건 + 자리 전부 확인 | 종료 상태. 종료 0 |

## 잠금·예약·종료 상태 (동시 실행)

- **잠금 하나**: 상태를 바꾸는 모든 명령(`prepare`·`apply`·`restore`·`discard`·`release`, `judge`·`resolve`의 기록 단계)이 `.sync-backup/sync.lock`을 쓴다. 각 명령은 잠금을 얻은 뒤 **최신 `plan.json`을 읽고** 상태를 판정한다.
- **게시**: 잠금 내용 `{pid, host, nonce(획득마다 새 무작위), at, command}`을 같은 폴더의 임시 파일(`sync.lock.tmp-{pid}-{rand}`)에 다 쓴 뒤 `link`로 `sync.lock`에 게시하고 임시 파일을 지운다 — 대상이 있으면 실패하므로 배타와 완전성을 함께 얻는다. 게시 뒤에는 내용을 고치지 않는다. `link`를 쓸 수 없는 폴더(`EPERM`·`ENOTSUP`·`EXDEV`·`ENOSYS` 등)면 배타 생성 후 쓰기로 **되돌아가지 않고** 중단한다("로컬 디스크에서 실행"). 자기 pid의 남은 임시 파일만 정리한다.
- **해제**: `sync.lock`의 nonce가 자기 것일 때만 지운다(아니면 지우지 않고 경고).
- **대기**: 보유자가 살아 있으면 기다린다 — 재시도·간격 `SYNC_SUBST_LOCK_RETRIES`(기본 200)·`SYNC_SUBST_LOCK_INTERVAL_MS`(기본 50), 시간 초과면 종료 2. 다른 호스트의 잠금은 해제하지 않고 알린다(한 머신 한정).
- **자동 회수 없음**: 보유자가 같은 호스트에서 죽은 잠금을 만나면 **기다리지 않고 중단**(종료 2)하고 보유자 pid·호스트·시각·명령과 해제 명령을 알린다. 사람이 그 프로세스가 끝났음을 확인한 뒤 `sync-subst unlock --binding <dir> --confirmed-by <이름>`으로 해제한다: 보조 잠금 `sync.lock.unlock`을 같은 `link` 방식으로 잡고 → `sync.lock`이 같은 호스트·pid 없음인지 확인 → **처음 읽은 내용(nonce 포함)과 지금 내용이 같을 때만** 지우고 → `unlock.log`에 남긴다. 살아 있는 pid·다른 호스트·내용 변경·다른 unlock 진행 중이면 거부한다. **예약(실행 기록)은 건드리지 않는다** — 끊긴 실행은 이어서 `restore`한다.
- **수동 정리**: `sync.lock`이 읽을 수 없거나(JSON 아님·필수 필드 없음 — 이전 버전·손상·사람이 만든 파일) 보조 잠금의 보유자가 죽었으면, 일반 명령과 `unlock` 모두 자동으로 지우지 않고 중단하며 절차를 안내한다: ① `sync-subst` 관련 프로세스가 모두 끝났는지 확인(예: `pgrep -fl sync-subst`) ② 정리하는 동안 새 명령을 시작하지 않는다 ③ 잠금 파일 내용을 확인하고 손으로 지운다 ④ `list`로 미복구 실행을 확인하고 한 번에 하나씩 처리한다.
- **예약** = 실행 기록 자체. 종료 상태가 아니면서 ① 원본 복귀가 확인되지 않은 쓰기 의도·치환 기록이 있거나 ② 쓰기 전 `prepared`이거나 ③ `보류`인 실행은 그 대상 파일을 예약한다(상태 이름 목록이 아니라 미복구 변경으로 판단 — `중단`·`복원` 권고 상태도 치환본이 남으면 예약). 같은 파일을 겨냥한 새 `prepare`는 거부("실행 X가 파일 Y를 예약").
- **종료 상태**: `완료`·`restored`·`discarded`·`released`. 종료된 실행에는 `apply`·`restore`·`judge`·`resolve`·`discard`·`release`를 모두 거부하고 기록은 보존한다.

상태 흐름: `prepared` → `applying` → `applied` → (judge) `완료` | `보류` | `복원` | `중단` → (restore) `restored` | `conflict` → (release) `released`. `prepared` → (discard) `discarded`. `보류` → (resolve) `완료` | `복원` | 그대로.

종료 코드: 0 성공·완료 / 1 거부·복원·보류·충돌 / 2 중단·재시도(실행 오류·무결성 실패·검증 중 입력 변경·잠금 획득 실패).

## 테스트

```sh
cd tools/sync-subst && npm test
```

`examples/sample/` 복사본(원본은 해시로 무변경 확인)에 실제 바인딩 CLI·실제 섹션 검증기·실제 `sync-diff`로 드리프트를 만든다. 실제 별도 프로세스의 종료·경합은 **테스트 전용 환경변수**로 만든다(CLI 인자로 노출하지 않는다):

- `SYNC_SUBST_TEST_KILL=<지점>` — 그 지점에서 자기 SIGKILL(`apply:after-intent`·`apply:after-rename`·`apply:after-file`·`plan:before-rename` 등)
- `SYNC_SUBST_TEST_BARRIER=<지점>@<폴더>` — 그 지점에서 `ready-*`를 만들고 `go`까지 대기(고정 지연 없는 장벽. `lock:waiting` = 잠금 보유를 보고 처음 기다리기 시작한 지점)
- `SYNC_SUBST_TEST_FAIL_WRITE=<상대 경로>` — 그 파일을 쓸 때 일부만 쓰고 오류(부분 저장 주입)
- `SYNC_SUBST_TEST_LINK_FAIL=<오류 코드>` — 잠금 `link`를 그 코드로 실패시킨다(link 불가 환경 주입)
- `SYNC_SUBST_TEST_HOLD_LOG=<파일>` — 잠금 보유 구간 진입·이탈 기록(겹침 관찰). 잠금 지점: `lock:before-link`·`lock:after-link`·`lock:acquired`·`lock:waiting`·`unlock:after-read`

`test/basic.test.js`(기본 경로·결함 두 가지·직접 재검증·스냅숏·kind), `test/recovery.test.js`(SIGKILL 세 지점·외부 수정 충돌·`plan.json` 저장 중 종료), `test/concurrency.test.js`(동시 `prepare`·`apply`/`restore` 경합 두 순서·`discard`/`release` 대기·`judge` 중 `restore`·검증 중 파일 변경·죽은 잠금 → `unlock` 뒤에도 남는 예약·`중단`/`conflict` 예약과 `release`·종료 상태), `test/lock.test.js`(위치 고정·심볼릭 링크 경로 동시 `prepare`, 해제자가 멈춘 사이 획득 없음·보유 구간 겹침 없음, `link` 전후 SIGKILL, `link` 실패 주입, nonce 해제, `unlock` 규칙·동시 `unlock`, 고아 보조 잠금·읽을 수 없는 잠금의 수동 정리).
