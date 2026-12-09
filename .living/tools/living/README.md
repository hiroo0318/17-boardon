# living — 통합 명령과 공통 관문·프로젝트 잠금·작업 등록

> **호출**(2026-10-04, `living-init`): 이 도구는 통합 명령으로 부른다 — 프로젝트에서는 `.living/bin/living <도구> … --expect <하네스 버전>`(초기화가 놓는 프로젝트 고정 사본), 제품 저장소에서는 `node tools/living/bin/living.js <도구> …`. 아래 예의 `living`은 그 경로다. 변경 명령은 공통 관문을 거치며 `binding apply`·빌드는 작업 토큰(`--work`)과 체크포인트가 전제다(`tools/living/README.md`).

계약 `living-plan-design.md` §3-4-3(통합 명령과 공통 관문)·§3-4-4(프로젝트 잠금·작업 등록, 설치 진입·첫 설치·복구)·§3-4-5(완료 선언·체크포인트·공개)·§3-4-6(초기화)의 구현이다. 초기화 스킬 문서는 `skills/living-init/SKILL.md`.
초기화 스킬·`.living/` 생성(§3-4-6)은 이 도구의 범위 밖이다(다음 브리프).

```
tools/living/
  bin/living.js        통합 명령
  lib/gate.js          공통 관문(파일을 바꾸는 코드 앞에서 부르는 함수)
  lib/commands.js      경로 역할 표 · 변경 범위 계산
  lib/record.js        .living/ 기록 · 프로젝트 판별 · 관리 영역 · 링크 탐지
  lib/lock.js          프로젝트 잠금 · withInstallLock(초기화·업그레이드 진입)
  lib/file-lock.js     잠금 게시 공용 구현(sync-subst의 sync.lock도 이 모듈을 쓴다)
  lib/work.js          작업 등록 · 실행 등록 · 판정 · inspect/release
  lib/guard.js         읽기 시점 대조·체크포인트 대조의 연결점(도구가 정해진 지점에서 부른다)
  lib/snapshot.js      체크포인트 입력 스냅숏 · 화면별 구성물 · 바인딩 부분(파일 목록은 sync-subst 입력 스냅숏 함수를 공용으로 쓴다)
  lib/checkpoint.js    기준선 · work plan · 체크포인트(빌드 전/반영 전) · 빌드·반영 대조(①②③)
  lib/install.js       초기화(init 첫 설치·재초기화·재개·미리보기) · kind add · agent add · upgrade(구조 전환 포함) · doctor 설치 점검
  lib/layout.js        프로젝트 구성(기획서 하나 + 퍼블 종류 Front·Admin) · 섹션 키 2 · 3/front · 3/admin · 접두어 → 종류
  lib/convert.js       이전 구조(채널마다 기획서 — 기록 형식 1) → 새 구조 전환(upgrade가 부른다)
  lib/version.js       하네스 버전(하나 — --expect·호환 표)
  lib/fixture.js       테스트 픽스처(임시 폴더에 최소 .living/ 기록)
  lib/testpoint.js     테스트 전용 지점(장벽·강제 종료)
```

의존성 없음(`npm install` 불필요). Node 20 이상. 테스트: `npm test`.

## 1. 통합 명령

```sh
living <도구> <하위 명령> [인자…] --expect <버전> [--work <토큰>]
```

| 이름 | 실행 파일 |
|---|---|
| `binding` | `tools/binding/bin/binding.js` |
| `spec-verify`(`spec`) | `tools/spec-verify/bin/spec-verify.js` |
| `desc-verify`(`desc`) | `tools/desc-verify/bin/desc-verify.js` |
| `pub-verify` | `tools/pub-verify/bin/pub-verify.js` |
| `build`(`pub-build`) | `tools/pub-build/bin/pub-build.js` — `living build <퍼블 폴더> --version …` |
| `sync-diff` | `tools/sync-diff/bin/sync-diff.js` |
| `sync-subst` | `tools/sync-subst/bin/sync-subst.js` |

`living binding … --check {섹션}=<명령>`(2026-11-04 `check-command-windows`): 바인딩은 값을 셸(macOS sh·Windows cmd.exe)로 그대로 실행하므로, 값의 **맨 앞 토큰이 정확히 `living`**이면 통합 명령이 지금 실행 중인 Node와 이 `bin/living.js`의 따옴표 절대 경로 호출로 바꿔 넘긴다(OS별 형식 불필요). 다른 값·인자는 그대로, 바인딩 도구는 바꾸지 않는다. 시험: `test/check-command.test.js`.

`pub-common`은 라이브러리라 실행 파일이 없다(진입점 7개). 통합 명령은 인자를 그대로 넘겨 그 실행 파일을 실행한다 —
**관문은 실행 파일 안에서** 같은 함수(`gate.enterOrExit`)로 거친다. 그래서 `living …`으로 부르든 `node tools/*/bin/*.js`로
직접 부르든 검사는 같고, 직접 실행이 관문을 건너뛰는 경로가 없다. 스킬 문서는 `living …`만 부른다.

공통 인자 `--expect <버전>`·`--work <토큰>`은 관문이 떼어 내고 도구에는 넘기지 않는다. `--` 뒤(예: `sync-subst capture … -- <명령>`)는
건드리지 않으므로 `--expect`는 `--` **앞**에 둔다.

```sh
living work start --binding <dir> --scope <2 | 3/front | 3/admin | binding,…> --owner <세션> --expect <버전>
living work end <토큰> --binding <dir> --expect <버전>
living work extend <토큰> --binding <dir> --scope <2 | 3/front | 3/admin | binding,…> --expect <버전>
living work list --binding <dir> --expect 1.0
living work plan <토큰> --binding <dir> --screens <화면,…> --change <구성물,…> [--expect-result "<문장>" [--both-sections]] [--add] --expect <버전>
living checkpoint <토큰> --binding <dir> [--for apply --operation <op> [--room <섹션,…>]] [--confirm <result:n|ob-nnn,…> --confirmed-by <이름> --evidence "<메모>"] --expect <버전>
living confirm <ob-id,…> --binding <dir> --confirmed-by <이름> --evidence "<메모>" --expect <버전>
living confirm <ob-id,…> --binding <dir> --withdraw --reason "<사유>" --confirmed-by <이름> --expect <버전>
living obligations --binding <dir> [--kind front|admin] [--format json|md]
living obligations start --binding <dir> --confirmed-by <이름> --evidence "<메모>" --expect <버전>
living obligations restore --binding <dir> --confirmed-by <이름> --evidence "<메모>" --expect <버전>
living obligations resolve-intent --binding <dir> (--adopt | --discard) --confirmed-by <이름> --evidence "<메모>" --expect <버전>
living obligations resurvey --binding <dir>
living obligations resurvey --binding <dir> --screen <화면|*> [--kind front|admin|spec] (--candidate <c-…,…> | --register "<문장>" … | --none) --confirmed-by <이름> --evidence "<메모>" --expect <버전>
living queue check <큐.json> --binding <dir>
living queue accept <큐.json> --binding <dir> --confirmed-by <이름> --expect <버전>
living queue list --binding <dir> [--target spec|front|admin]
living queue decide <큐 항목>=spec|front|admin[@<화면 ID>][,…] --binding <dir> --reason "<이유>" --confirmed-by <이름> --expect <버전>
living queue resolve <rf-…> --binding <dir> --resolution "<해결 내용>" --resolve-evidence "<근거>" [--scope <대상 추가>] --confirmed-by <이름> --expect <버전>
living queue withdraw <rf-…> --binding <dir> --reason "<사유>" --confirmed-by <이름> --expect <버전>
living queue defer <rf-…> --binding <dir> --version <퍼블 버전> --approved-by <이름> --reason "<…>" --expect <버전>
living queue pending --binding <dir> [--target spec|front|admin]            # 반영 확인 한 번의 재료(읽기 전용)
living export spec --version <기획서 버전> --out <dir> --binding <dir> --confirmed-by <이름> [--force] --expect <버전>
living work plan <토큰> --binding <dir> --screens <화면> --change <구성물,…> --queue-item <rf-…,…> --expect <버전>
living checkpoint <토큰> --binding <dir> [--resolve <rf-…> --resolution "<해결 내용>" --resolve-evidence "<근거>" [--scope <대상 추가>] …] --confirmed-by <이름> --expect <버전>
living work inspect <id> --binding <dir> --expect 1.0
living work release <id> --binding <dir> --confirmed-by <이름> --seen <지문> --expect <버전>
living unlock --binding <dir> --confirmed-by <이름> --expect <버전>
living doctor --binding <dir> [--expect <버전>]
living init <프로젝트 폴더> --flow A|B --agent claude|codex [--plan <기획서>] [--front <접두어,…> [--front-dir <폴더|none>]] [--admin <접두어,…> [--admin-dir <폴더|none>]] … [--preview | --resume]
living kind add front|admin --project <폴더> --prefixes AA-BB,… [--dir <폴더|none>] [--preview] --expect <버전>
living agent add claude|codex --project <폴더> --expect <버전>
living upgrade <프로젝트 폴더> [--preview] [--kind <옛 채널>=front|admin …] [--confirmed-by <이름> --evidence "<메모>"(이전 구조 기록 전환 때)]
```

`work`·`unlock`·`doctor`는 프로젝트를 `--project <프로젝트 폴더>` 또는 `--binding <dir>`의 실제 경로로 찾는다(현재 작업 폴더를 쓰지 않는다).
`doctor`는 이번 단계에서 프로젝트·상태·버전·호환 표·잠금·등록(공개 id)·해제 미완·관리 영역 링크를 출력한다(다음 브리프에서 확장).
`work end`·`extend`는 **토큰**으로, `work inspect`·`release`는 **공개 id**로 지정한다(죽은 세션의 토큰은 아무도 모른다).

종료 코드: **0** 성공 / **1** 거부(등록 충돌·범위 밖·인자 오류) / **2** 중단(프로젝트·기록·상태·버전·경로·링크·잠금).
관문이 막으면 stdout에 `{ "ok": false, "gate": true, "error": …, "code": … }`, stderr에 `오류: [living 관문] …`.

## 2. 공통 관문

변경 명령은 **파일을 바꾸기 전에** 다음을 검사하고, 하나라도 걸리면 아무것도 바꾸지 않고 끝난다.

1. **대상 프로젝트** — 변경 대상 인자의 실제 경로(`realpath`, 아직 없는 경로는 가장 가까운 존재하는 상위 폴더의 실제 경로)에서 `.living/`을 가진 가장 가까운 상위 폴더. 현재 작업 폴더는 쓰지 않는다. 찾지 못하면 중단.
2. **기록** — `.living/project.json`이 없거나 읽을 수 없거나 형식이 틀리면 중단. 기록은 작업 환경 만들기만 만든다 — 비하네스 프로젝트는 지원하지 않는다.
3. **상태** — `ready`가 아니면 중단(`installing` → "작업 환경 만들기가 끝나지 않음 — 재개 또는 복구").
4. **기대 버전** — `--expect`가 없거나 기록의 호환 표(`compat.expect`)에 없으면 중단.
5. **경로 역할**(아래 표) — 변경 대상은 모두 같은 프로젝트(`--binding`은 A, 퍼블 폴더는 B면 중단), 읽기 입력은 프로젝트 밖도 허용(다른 하네스 프로젝트 안이면 경고), 출력 목적지는 **어느 프로젝트든 관리 영역 안은 거부**(자기 프로젝트 포함 — 산출물이 입력을 덮지 않게; 링크를 거쳐 도달해도 실제 경로로 판정).
   **프로젝트 기록에 없는 퍼블 폴더·기획서 경로·화면 접두어는 중단**한다(퍼블 종류·접두어 추가는 초기화 쪽 `kind add`로).
6. **관리 영역 안 심볼릭 링크** — 바인딩·퍼블 폴더·기획서·`.sync-backup/`·`.living/` 안에 링크가 하나라도 있으면 중단.

그 뒤 프로젝트 잠금 안에서 1~6과 **변경 범위·변경 대상·범위 근거 해시를 다시 계산**해 잠금 밖 값과 같을 때만 작업 판정·실행 등록을 한다(다르면 종료 2 "대기 중 대상이 바뀌었다 — 다시 실행", 등록 없음). 4절·6절.

**우회 옵션·환경변수는 없다.** 관문을 끄거나 검사를 건너뛰는 인자·환경변수·설정은 두지 않았고, 테스트가 소스에서 그런 이름을 찾아 없음을 고정한다(`test/gate.test.js`). `LIVING_TEST_*`는 장벽·강제 종료·획득 순서 기록처럼 **멈추거나 기록하는** 테스트 지점일 뿐 검사를 생략하지 않는다. `LIVING_LOCK_RETRIES`·`LIVING_LOCK_INTERVAL_MS`는 잠금 대기 횟수·간격이다.

**읽기 전용 조합**은 변경 검사를 생략하고 프로젝트·버전 판별만 한다. 대상이 하네스 프로젝트 안인데 `--expect`가 없으면, 프로젝트의 기록·상태·버전에 문제가 있으면, `--expect`를 줬는데 프로젝트를 찾지 못했거나 호환 표와 다르면 stderr에 `경고: [living] …`를 내고 계속한다(종료 코드는 도구 그대로). 프로젝트 밖 파일을 `--expect` 없이 읽는 경우는 조용하다.

### 경로 역할 표 (`lib/commands.js`)

키는 (도구, 하위 명령, 쓰기 옵션). **표에 없는 조합은 변경으로 간주**한다(모든 경로 인자가 변경 대상).
"입력 집합"은 그 명령이 읽는 입력이다(다음 브리프의 스냅숏이 쓴다). "토큰"은 작업 토큰(`--work`)으로 통과하는 명령인지다.

| 조합 | 구분 | 변경 대상 | 읽기 입력 | 출력 목적지 | 입력 집합 | 변경 범위 | 토큰 |
|---|---|---|---|---|---|---|---|
| `binding init` | 변경 | `--dir` | | | — | `binding` | O |
| `binding plan` | 변경 | `--dir` | manifest 파일 | | dir, manifest | manifest 이벤트 | O |
| `binding commit`·`apply`·`cancel` | 변경 | `--dir` | | | dir | 그 작업 manifest의 이벤트 | O |
| `binding recover` | 변경 | `--dir` | | | dir | 모든 pending manifest의 이벤트 | O |
| `binding verify`·`pending` | 읽기 | | | | dir(, ids) | | |
| `spec-verify`·`desc-verify` `ids`·`check`·`export` | 읽기 | | | | 원본(, binding) | | |
| `spec-verify`·`desc-verify` `export --out` | 변경 | 원본 | | `--out`(경로 예약) | 원본 | 없음 + 출력 경로 | O |
| `pub-verify ids`·`check` | 읽기 | | | | 퍼블 폴더(, binding) | | |
| `pub-build`(`build`) | 변경 | 퍼블 폴더, `--binding` | `--desc`·`--desc-dir`·`--prev` | `--out` | 퍼블 폴더, binding, desc, descDir, prev | `3/{종류}` + 출력 폴더·버전 | O |
| `sync-diff status`·`diff` | 읽기 | | | | binding(, room2, room3) | | |
| `sync-subst snapshot`·`check-sites`·`status`·`list` | 읽기 | | | | binding(, diff) | | |
| `sync-subst capture --out` | 변경 | | | `--out`(프로젝트 판별 기준, 경로 예약) | — | 없음 + 출력 경로 | O |
| `sync-subst prepare` | 변경 | `--binding`, `--input` | sites 파일 | | binding, input, sites | 입력·자리 파일의 섹션 항목(`2` · `3/{종류}`) | O |
| `sync-subst apply`·`judge`·`resolve`·`restore`·`discard`·`release` | 변경 | `--binding` | | | binding | 그 실행의 입력·자리 파일의 섹션 항목(`2` · `3/{종류}`) | O |
| `sync-subst unlock` | 변경 | `--binding` | | | — | 없음 | X(토큰 없이) |

- `export`(표준 출력)는 읽기, `export --out`은 쓰기다.
- `capture --out`은 변경 대상 인자가 없어 **출력 경로**로 프로젝트를 판별한다(프로젝트 안, 관리 영역 밖 — 예: `.sync-work/`).
- 빌드의 `--out`은 프로젝트 밖이어도 되지만 어느 프로젝트의 관리 영역 안이면 거부된다.
- **출력 경로 예약**: 범위가 비는 쓰기 명령(`export --out`·`capture --out`)도 출력 경로의 실제 경로(`out:<경로>`)를 변경 대상으로 등록해 같은 경로의 동시 쓰기를 거부한다. 빌드는 `out:<폴더>|<범위>|v<버전>`(같은 출력 폴더·같은 버전만 거부). 빌드 내부의 `desc-verify export`는 고유 임시 폴더로 쓰므로 사용자 `export --out`과 충돌하지 않는다.

### 변경 범위

범위 항목은 기획 `2`(프로젝트 기획서 하나 — 퍼블 종류 없음), 퍼블 `3/front`·`3/admin`, 또는 `binding`이다(계약 §2-1, 2026-10-23). 경로는 기록의 `plan`(섹션 2)·`publish.{종류}.dir`(섹션 3), 화면 ID 접두어 → 종류 귀속은 `publish.{종류}.prefixes`. **기록에 없는 경로·접두어는 중단**한다(종료 2 — "프로젝트 기록에 없는 퍼블 종류·접두어·경로다"). 이전 키 `2/{채널}`은 받지 않는다(안내와 함께 거부).

`binding plan·commit·apply·cancel·recover`의 범위는 **manifest 이벤트**로 계산한다: 변경 이벤트는 기획(actorRoom 2)이면 `2`, 퍼블(3)이면 `3/{화면 접두어의 종류}`, `apply` 이벤트는 반영하는 섹션의 같은 규칙(원본 이벤트 화면 — 원본이 manifest에 없으면 바인딩 로그에서 찾는다).

## 2A. 프로젝트 구성 — 기획서 하나 + 퍼블 종류 Front·Admin (계약 §2-1, 2026-10-23)

- **기록 형식 2**(`.living/project.json`): `schema: 2`, `plan`(흐름 A 기획서 파일 / 흐름 B 기획섹션 폴더), `publish: { front?: { dir, prefixes }, admin?: { dir, prefixes } }`. 퍼블 종류는 Front·Admin 둘뿐이고 각각 있을 수도 없을 수도 있다(`dir: null` = 퍼블 폴더 없음 — 기획서만). 접두어는 한 종류에만 귀속된다. 기획서의 모든 화면 접두어는 설정된 것 중 하나여야 한다 — 체크포인트의 `spec-verify check --prefixes <설정된 접두어 전부>`가 확인한다.
- **섹션 키**: 기획 `2`, 퍼블 `3/front`·`3/admin`(`lib/layout.js`). 작업 범위·선언·체크포인트·확인 의무 장부·소스 지문(`living-sources/2`, 빌드의 `kind`)·반영 항목이 모두 이 키를 쓴다. 화면 단위 규칙은 그대로 — 어느 종류 화면인지는 접두어로 안다.
- **흐름 B 기획섹션 폴더**: 종류별 하위 폴더 `<기획섹션>/front`·`<기획섹션>/admin`(페이지 파일 이름이 종류마다 겹칠 수 있어서)을 그 종류 접두어로 따로 검사한다. 하위 폴더 없이 `.desc.md`가 바로 있으면 그 폴더를 모든 접두어로 한 번 검사한다. 빌드의 `--desc-dir`는 기획섹션 폴더 또는 `<기획섹션>/<종류>`.
- **새 프로젝트 기본값(2026-11-02, 브리프 `project-defaults`)**: 기획서 기본 경로 흐름 A `SB/spec.html`·흐름 B `SB`(기존 기록의 `plan`은 그대로 — `upgrade`가 건드리지 않는다). `init`이 기록에 `rules: { specVersion: "N.N.N" }`을 써서 `living export spec`이 `--version`·meta 둘 다 세 자리를 요구한다(규칙 없는 기존 프로젝트는 그대로, `upgrade --spec-version-rule`로만 올라탄다 — 다른 도구는 자릿수를 보지 않는다). `init`·`kind add`는 **등록만** 하고 퍼블 폴더·`SB/`를 만들지 않는다 — 첫 작업 안에서 스킬이 만든다(`doctor`·`--handover`·`work start/plan/end`는 없는 폴더를 통과, 그 종류의 `checkpoint`·`build`·`handoff verify`는 "퍼블 폴더가 없다"로 거부). `--agent claude|codex`(필수, 하나) → 기록 `agents`, 스킬 사본은 `.living/skills` + 등록한 도구 폴더만. `living agent add`가 프로젝트의 `.living/skills`에서 사본을 더하고(같으면 그대로, 다르면 충돌), `doctor`는 등록 도구 사본 없음·미등록 사본 있음을 문제로 본다. `agents` 없는 기록은 `upgrade`가 있는 사본 폴더로 추론해 기록한다(결과 `agents`·`agentsInferred`).
- **초기화**: `living init <폴더> --flow A|B --agent claude|codex [--plan …] --front <접두어,…> [--front-dir <폴더|none>] --admin <접두어,…> [--admin-dir …]`(하나 이상). 기획서만이면 `--front <접두어> --front-dir none`. 종류 추가는 `living kind add front|admin --prefixes … [--dir …]`. "채널" 자유 등록 경로는 없다(`--channel`·`channel add`는 안내와 함께 거부).
- **종류별 내보내기**(`pub-build`): 프로젝트 기획서의 내보내기에서 그 종류 접두어 화면의 디스크립션만 쓴다. 기록의 다른 종류 화면은 조용히 빼고 개수만 HANDOFF에 보고하며, 어느 종류에도 없는 접두어 화면만 교차 검사 ③ 오류다. 기준 기획서 버전(`--room2-version`)은 HANDOFF 앞부분 `specVersion`·"기준 기획서:" 줄·퍼블리싱 화면 머리 `기획 …` 태그·발행 기록에 남는다 — 기획서 파일의 버전과 달라도 막지 않고 경고로 알린다.
- **반영 큐**(§4-12 재정의): 프로젝트 단위 큐(`format: living-review-queue`, `formatVersion: 2`, 항목마다 `source` = spec·front·admin 문서와 버전 id `spec-{버전}`·`front-3-{버전}`·`admin-3-{버전}`). `queue accept`는 큐 항목만 등록하고(대상 미결정), `queue decide <큐 항목>=spec|front|admin[@<화면 ID>][,…] --reason`이 대상마다 반영 항목 `rf-…`를 만든다(같은 `commentId` 묶음). **대상별 앵커 화면**(§4-12, 2026-10-24): 댓글 화면과 다른 종류의 퍼블 대상은 `admin@SVC-BO-01-00`처럼 고칠 화면을 함께 지정해야 하고(없거나 그 종류의 활성 화면이 아니면 거부 — 아무것도 등록하지 않는다), 같은 종류·기획서 대상은 지정하지 않으면 댓글 화면을 쓴다(지정하면 같아야 한다). 반영 항목에는 **대상 화면**(`anchor` — 선언·`--queue-item`·체크포인트·반영 확인·확인 대상 기본값의 기준)과 **원 댓글 위치**(`origin` — 처리 결과·HANDOFF 반영 항목 절·큐 재접수 대조·판정의 기준)가 따로 남고 `queue list`·HANDOFF에 "원 댓글: Front SVC-WB-01-00 → 대상: Admin SVC-BO-01-00"로 둘 다 보인다. 대상 화면만 바꾸는 것도 다시 정하기다(선언·처리 전일 때만). **두 미정 상태**(§4-12): ① **대상 미결정**(`decide` 전) — 모든 종류의 최종 내보내기를 막는다. ② **화면 미정**(`admin@?`) — 고칠 종류는 정해졌지만 화면이 없거나 못 정한 경우로, 다른 종류 퍼블 대상에만 쓴다(같은 종류·`spec`에 `@?`는 거부). `@?` 대상은 반영 항목을 만들지 않고 큐 항목 `decision.pending`에 남으며 **그 종류만** 막는다 — 같은 `decide`의 다른 대상(spec·front)은 바로 반영 항목이 생겨 진행된다. 나중에 `decide <큐 항목>=…,admin@<화면 ID>`로 채우면 그 대상의 항목만 생기고 이미 있는 항목은 그대로다(`@?`로 되돌리기는 선언·처리 전일 때만). `@?`가 남아 있는 큐 항목은 "반영 확인(모든 대상)"이 되지 않고 "일부 반영 · Admin 화면 미정"이며 HANDOFF의 "같은 댓글의 대상별 상태"에 "Admin: 화면 미정"으로 보인다. **`@?`는 두 종류를 함께 내야 한다는 공동 발행 스위치가 아니다.** 반영된 항목의 판정("확인 필요" — 자동 비교 근거 없음)은 접수 때 참고 표시라 `queue list`에 "접수 때: …"로 보인다. 미결정 항목이 있으면 `work plan --queue-item`과 최종 내보내기를 거부한다. 발행 차단은 그 종류 대상 항목과 미결정 항목만 — `spec` 대상은 퍼블 발행을 막지 않는다. 옛 형식 큐(머리에 `channel`·`targetRoom`)는 거부("플랫폼에서 반영 목록을 다시 내려받으세요").
- **처리 결과**(브리프 platform-review-loop-v2, 2026-10-27 — 형식 `living-review-results` v1, 봉투 `{ format, formatVersion, project, document, version, buildId, generatedAt, items }`): 결과 항목 `{ queueItemId, commentId, target, result: applied|deferred|withdrawn|pending-screen, resolution, evidence, confirmedBy, confirmedAt, checkpoint, version, buildId, anchor, origin, targets }`. `targets`는 그 큐 항목의 **현재 결정 대상 전체 스냅숏**(`[{ target, screen|"?", state: applied|open|deferred|withdrawn|pending-screen, version?, reason? }]`) — `queue decide` 다시 정하기로 빠진 대상(오분류 정정 — 철회 기록에 `redecided`)은 넣지 않고, `withdrawn`은 `queue withdraw`의 실제 철회만이다. 담는 항목 = 그 문서가 대상인 항목 중 **반영됨·실제 철회는 이후 모든 내보내기에 계속**(2026-10-28 — 로컬은 업로드됐는지 모른다, 플랫폼이 재수신을 무시한다), 이 버전 범위 제외·(퍼블) 화면 미정은 그 버전만. 항목의 `firstIncludedIn`(처음 담은 지점)은 기록(퍼블 `firstFinal`, 기획서 `includedIn`)이 있으면 그 값, 없으면 이번 버전 — 발행·폴더 완성이 성공한 뒤에만 기록으로 확정한다(표시용 — 제외 조건 아님). 한 봉투가 플랫폼 한도(2,000건)를 넘으면 최종 내보내기·`export spec`이 먼저 거부한다(`LIVING_TEST_RESULTS_LIMIT`로 시험). 퍼블은 최종 내보내기의 HANDOFF "7. 체크포인트" 반영 항목 절 아래 고정 구간(`<!-- ls:results-begin -->` … `<!-- ls:results-end -->`, `<`는 `\u003c`), 기획서는 `living export spec`의 `out/spec_v{버전}/spec_results_v{버전}.json`. 철회 항목도 최종 발행 뒤 `firstFinal`이 기록된다(처음 담은 지점 표시용). `living queue pending`은 확인 대기·재확인 필요 항목과 초안 재료(원문·답글·체크포인트·바뀐 구성물·`--resolve` 틀), 선언·체크포인트가 없는 대기 항목을 낸다(스킬의 "반영 확인 한 번" 절차). `living export spec`은 기획서 버전(`living-spec-version`, 앞의 v 무시)이 `--version`과 같고 `spec-verify check`가 정상일 때만 폴더를 만들고(같은 폴더는 `--force`), 담은 기획서 대상 항목에 `includedIn`을 남긴다. 같은 폴더에 **기획서 변경 이력 `CHANGELOG.md`**(2026-10-29 `handoff-change-notes`)도 쓴다 — 재료는 모든 화면 히스토리 표(`.ls-hist-table`, 일자·버전·내용·작성자 — spec-verify 파서로 글자만)뿐, 이번 버전 → 이전 버전(뷰어와 같은 버전 비교, 내림차순) → 버전 미표기 순, 화면 ID·이름, 끝에 한계 한 줄. 이번 버전 행이 없으면 안내 한 줄(내보내기는 성공 — 결과 `changelog.warning`). **기획서 사본에는 요소 번호 `ls-e1`과 요소 응답 스크립트**가 들어간다(계약 §4-10·§4-11 2026-11-18, 브리프 `element-anchor-doc` — `tools/pub-common/lib/element-number.js` `numberSpec`): 작업 원본은 그대로이고, 변경 이력·처리 결과·버전 검사는 원본 글자로 계산한다. 번호 속성과 `data-ls-anchor` 스크립트를 걷어내면 사본이 원본과 바이트가 같다. 결과 JSON에 `elements: { scheme: "ls-e1", count }`. `living spec export <html>`은 `spec-verify export`(별칭 `spec`) 그대로이고, 옛 이름(`spec export`에 `--version`을 준 것)은 새 이름을 알려 주며 거부한다. 시험: `test/review-results.test.js`.
- **기존 기록 전환**(`living upgrade`): 기록 형식 1(`channels[]`)이면 설치 파일 교체 뒤 전환한다. 전 조건 — 열린 작업 등록·진행 중 manifest·보류 치환·열린 반영 항목·화면 없는 열린 확인 의무·끊긴 장부가 없고, 채널마다 기획서가 다르지 않으며, 채널 이름이 front·admin이 아니면 `--kind <채널>=front|admin`. `--confirmed-by`·`--evidence` 필수. 옛 기록(기록·장부·쓰기 기록·발행 기록·작업 기록)은 `.living/legacy-channel/{시각}/`에 원형 보존(CONVERSION.json — 비교에 쓰지 않는다), 발행 기록은 제자리에도 남는다(`--prev`·`handoff verify`). 새 장부는 새 기준선으로 시작하고 **화면 단위** 확인 의무만 옮긴다(확인됨은 닫힘 유지 — 지문은 새로 뜨고 "이전 구조에서 확인됨" 표시). 화면 없는 의무·닫힌 반영 항목은 보존만 한다.

## 3. 프로젝트 잠금 `.living/project.lock`

`sync.lock`과 같은 구현(`lib/file-lock.js`)이다 — `sync-subst/lib/lock.js`는 이 모듈을 그대로 불러 쓴다(복제 없음).

- 같은 폴더의 임시 파일에 `{pid, host, nonce, at, command}`를 쓰고 `link`로 게시한다(게시 뒤 수정하지 않는다). `link`를 쓸 수 없는 파일 시스템이면 중단한다.
- 해제는 nonce가 일치할 때만 한다. **자동 회수는 없다.**
- 보유자가 살아 있으면 기다린다(시간 초과는 종료 2). **보유자가 죽었으면 기다리지 않고 중단**하며 pid·호스트·시각·명령과 `living unlock --project <프로젝트 폴더> --confirmed-by <이름> --expect <버전>`을 안내한다. 다른 머신의 잠금은 해제하지 않는다(한 머신 한정).
- 잠금 파일을 읽을 수 없거나 `unlock`이 도중에 죽어 보조 잠금이 남으면 모든 명령이 중단하고 수동 정리 절차를 안내한다.
- `unlock`은 잠금만 푼다 — 작업·실행 등록은 남으므로 `living work list`로 확인한다.

**도구 잠금과 중첩하지 않는다.** 일반 변경 명령은 프로젝트 잠금을 짧게 잡아 재확인·등록만 하고 **놓은 뒤** 도구 잠금(`registry.lock`·`sync.lock`) 아래에서 일하고, 도구 잠금을 모두 놓은 뒤(프로세스 종료 시점) 다시 프로젝트 잠금을 잡아 실행 등록을 지운다. 획득 순서는 테스트가 기록으로 고정한다(`프로젝트 → 놓음 → 도구 → 놓음 → 프로젝트`).

`withInstallLock(root, command, fn)`(초기화·업그레이드용, 이번 단계는 함수와 테스트만): 잠금을 잡고 작업·실행 등록이 하나라도 있으면 거부, 없으면 기록을 `installing`으로 바꾸고 `fn`을 실행한 뒤 `ready`를 임시 파일 + `rename`으로 확정할 때까지 쥔다. `fn`이 실패하면 `installing`으로 남는다.

## 4. 작업 등록·실행 등록

```
.living/active/{공개 id}/work.json        작업 등록: 공개 id·토큰 해시·범위·소유자·시작 시각 — PID·토큰 원문 없음
.living/active/{공개 id}/runs/{id}.json   실행 등록: pid·host·명령·변경 범위·변경 대상·범위 근거 해시·시작 시각
.living/released/{공개 id}/               수동 해제된 등록(해제 = active/에서 released/로 rename)
.living/work-release.log                  해제 의도·완료 기록(확인자·시각·지문·죽은 실행·부분 변경 상태)
```

**공개 식별자**: 등록마다 토큰과 무관한 무작위 id(`w-…` 작업, `a-…` 토큰 없는 짧은 작업)를 만든다. 폴더 이름·거부 문구·JSON 필드(`conflict`·`active`·`id`)·`work list`·`doctor`·로그·실행 등록 파일은 공개 id와 소유자만 쓴다. 토큰은 `work.json`에 **해시**(`sha256:…`)로만 저장하고 원문은 `work start` 출력에만 나온다 — 파일을 읽어도 토큰을 얻을 수 없다. `--work <토큰>`은 해시 대조로 판정하며, 공개 id나 해시 값을 `--work`에 넣어도 통과하지 않는다. 범위 밖 거부의 안내는 `living work extend <토큰> --scope …`처럼 자리표만 쓴다.

- **작업 등록**은 스킬이 저작을 시작할 때 `living work start`로 만든다. CLI는 끝나도 AI 저작은 계속되므로 PID를 기록하지 않고 **`work end`로만** 해제한다. 범위가 다른 등록과 겹치면 거부된다.
- **실행 등록**은 변경 명령이 프로젝트 잠금 안에서 남기고, 명령 프로세스가 끝날 때(도구 작업과 그 하위 프로세스 — 검증기 등 — 가 끝난 뒤) 잠금 안에서 지운다.
- **판정**(변경 명령마다, 프로젝트 잠금 안):
  - `--work <토큰>`이 있으면: 등록이 있어야 하고, 명령의 변경 범위 ⊆ 토큰 범위, 다른 등록과 겹치지 않아야 한다. 범위 밖이면 거부 — `living work extend`로 넓힌다(다른 등록과 겹치면 확장도 거부).
  - 토큰이 없고 범위가 어떤 등록과 겹치면 거부.
  - 토큰이 없고 겹치지 않으면 명령이 스스로 짧은 작업(`a-…`)으로 등록하고, 끝나면 지운다.
  - 같은 **변경 대상**(빌드의 출력 폴더 + 버전, `--out` 경로)을 쥔 실행이 있으면 같은 토큰이어도 거부.
- `work end`는 실행 등록이 남아 있으면 거부한다(실행 중이면 끝난 뒤 다시, 죽은 실행이면 `work inspect` → `work release`).
- `work list`는 등록(공개 id)마다 범위·소유자·경과 시간·실행 등록(pid·생존 여부·명령)·죽은 실행 수, 그리고 **해제 미완**을 보인다.

### 수동 해제: `work inspect` → `work release --seen`

**죽은 등록은 자동으로 지우지 않는다.** 사람이 확인한 뒤에만 정리한다.

1. `work inspect <id>` — 그 범위의 **부분 변경 상태**(끝나지 않은 치환 실행 기록 · 실행 등록이 쥔 빌드 출력 폴더의 `.tmp-*`/`.bak-*` · pending manifest)와 죽은 실행 등록, 그리고 **상태 지문**을 출력한다. 출력의 `covers`가 "이 지문이 확인한 것" 목록이다: pending manifest 내용 해시, 치환 실행 기록(`plan.json`) 내용 해시, 빌드 임시 항목의 파일 목록·크기·해시, 죽은 실행 등록 내용. **산출물 내용의 옳고 그름은 지문의 범위가 아니다.** 등록은 건드리지 않는다.
2. `work release <id> --confirmed-by <이름> --seen <지문>` — 프로젝트 잠금 안에서 ① 살아 있는 실행이 있으면 거부 ② 상태를 다시 계산해 지문이 다르면 거부("확인한 뒤 상태가 바뀌었다" — 등록 유지) ③ `work-release.log`에 **해제 의도** 기록 ④ 등록 폴더를 `active/`에서 `released/`로 `rename`(**이것이 해제**) ⑤ **해제 완료** 기록. `--seen`이 없으면 거부한다. 의도 기록이 실패하면 등록은 `active/`에 그대로다.
3. **해제 미완**(의도만 있고 완료가 없음)은 `work list`·`doctor`가 보인다. 판정 기준은 로그가 아니라 **폴더 위치**다: 등록이 `released/`에 있으면 해제된 것이므로 `work release <id> --confirmed-by <이름>` 재호출이 완료 기록을 보충하고, `active/`에 있으면 해제되지 않았으므로 `work inspect`부터 다시 한다. 겹치는 범위의 새 작업은 등록이 `active/`에 있을 때만 거부된다.
4. 부분 변경 자체는 고치지 않는다 — 각 도구의 복구 명령(`binding recover`, `sync-subst restore` 등)으로 처리한다.
- 병행: 범위가 다르면 함께 돈다(Front 빌드 ∥ Admin 치환, 바인딩 반영 ∥ 다른 종류 빌드). `binding/`은 자체 잠금으로 직렬화된다.

### 토큰의 성격

토큰은 **권한 증명이 아니라 소유 선언**이다 — 인증이 아니라 AI 세션의 실수로 인한 작업 탈취(거부 문구에 보인 값을 `--work`에 붙이는 일 등)를 줄이는 장치다. 거부 문구·목록·로그·`.living/` 파일에는 나오지 않지만, 토큰은 **`work start` 출력과 `--work` 인자(프로세스 목록)에는 나타난다.** 토큰이 막는 것은 "같은 범위를 두 세션이 모르고 함께 바꾸는 일"이지 악의적 사용이 아니다.

## 4A. 범위 재판정과 읽기 시점 대조

**범위 해시는 다른 작업 영역으로의 이탈을 막는다. 동일 범위 내 내용·상태 변화의 안전성은 명령별 재판정으로 확인한다.**

- 관문은 잠금 밖에서 계산한 변경 범위·변경 대상·범위 근거 해시를 잠금 안에서 **다시 계산**해 같을 때만 등록한다.
- 범위가 파일 내용에서 나오는 변경 명령은 범위 근거 입력의 **범위 결정 부분 해시**를 실행 등록(`runs/{id}.json`의 `basis`)에 기록한다. 범위 결정 부분은 범위 계산 함수가 읽는 필드와 **같은 필드**다(`lib/commands.js`의 `manifestBasis`·`runBasis` — 범위 계산 `scopeFromManifestBasis`·`scopeFromRunBasis`는 이 부분만 읽는다; `test/fix.test.js`가 대조): manifest는 이벤트의 `eventId`·`op`·`actorRoom`·`kind`·`screenId`·`screenRef`·화면 이벤트의 `id`·`payload.channel`·apply의 `payload.sourceEventId`와 manifest의 `channel`, 치환은 실행 기록·자리 목록의 `section`·`input.path`·자리마다의 `file`·`section`. `phase`·`applyStatus`·`resolvedIds`·`seq`·`state`·`history`처럼 명령이 정상적으로 갱신하는 값은 넣지 않는다.
- 도구는 그 입력을 **읽을 때마다**(최종 쓰기 직전 읽기 포함) `assertScope(이름, 읽은 내용, {id: 요청한 식별자})`(`lib/guard.js` → 관문 세션)를 부른다. 등록 때와 다르면 `GateError`(종료 2)를 던지고 — 도구의 잠금은 `finally`로 풀린다 — 쓰기 전에 멈춘다. 등록 때 없던 manifest가 새로 보이면(`recover`) 그 범위가 등록 범위 안이어야 한다.
- **대조 키 = 도구가 요청한 식별자**(2026-10-02, `living-gate-fix2`): 파일 이름에서 온 `operationId`·`runId`다. 요청한 식별자가 등록 대상이면(`manifest`는 대상 작업, `manifests`(`recover`)는 등록 때 기록한 파일 이름 키, `run`은 대상 `runId`) 반드시 대조하고, **읽은 내용 안의 식별자가 요청한 식별자와 다르면 `GateError`(종료 2, "읽은 내용의 식별자가 요청한 식별자와 다르다")**다 — 내용 안의 식별자로 대조 대상을 고르거나, 다르다고 조용히 건너뛰지 않는다(`lib/gate.js` `assertScope`). 등록 대상이 아닌 읽기(보상 manifest 찾기 등)는 범위 대조 대상이 아니다. `recover`의 `list`는 파일 이름이 키이고 등록 때 없던 파일이 나타나면 범위 ⊆ 등록 범위로 판정한다.
- **도구 읽기 함수의 이중 확인**: 관문 세션 유무와 무관하게 `binding/lib/manifest.js`의 `read`·`list`는 내용의 `operationId`가 파일 이름과 다르면 `BindingError`, `sync-subst/lib/plan.js`의 `loadPlan`은 `plan.runId`가 요청한 `runId`와 다르면 `SubstError`(종료 2)다. 관문 세션이 있으면 같은 불일치를 `assertScope`가 먼저 종료 2로 막는다.
- **유효 접두어(잠정 화면의 화면 ID 접두어) 산정은 함수 하나**(`lib/commands.js` `effectiveChannel`): 잠정 화면은 `payload.channel` → `plan --channel`(CLI) → manifest 파일의 `channel`(바인딩의 `plan.js`·`commit.js`와 같은 순서). `binding.js`가 `plan`의 `--channel`을 관문 호출 정보 `args.channel`로 넘기고(`cliChannelOf` — `plan`에서만), 범위 계산(`scopeOf`)·등록 근거(`basisOf` → `manifestBasis`)·읽기 시점 대조(`contentEntry`)·등록 때 없던 입력의 범위 판정(`scopeOfContent`)·잠금 안 재계산(`check`)이 **같은 호출 인자**로 쓴다(관문 세션이 등록 때의 CLI 인자를 들고 대조에 넘긴다). 유효 채널은 basis의 `channel`에 들어가므로 "범위 계산은 basis만 읽는다"는 원칙은 그대로다.
- **`?` 범위 중단**: 변경 명령의 범위에 퍼블 종류를 특정하지 못한 항목(`섹션/?`)이 있으면 관문 진입에서(`check`) 종료 2("변경 범위의 퍼블 종류를 특정하지 못했다"), 읽기 시점에 새로 나타난 입력이 그렇게 판정되면 `assertScope`가 종료 2로 멈춘다. `work start`·`work extend`의 `--scope`는 `?`를 인자 오류(종료 1)로 거부하고, 거부 안내는 `?`를 담은 `work extend` 명령을 제안하지 않는다(퍼블 종류를 특정하지 못한 범위는 안내하지 않고 사유만 낸다).
- **내용 일관성**(`content: true` 명령 — 아래 표 ⑤): 동일 범위 내 내용 변경 시험에서 바뀐 내용이 그대로 기록된 명령은 범위 결정 부분에 더해 **내용 해시**(정상 갱신 값 제외)도 등록하고 같은 지점에서 대조한다. 정상적인 재개(`recover` 뒤 이어 가기)는 새 명령이 새 등록으로 해시를 다시 잡으므로 막히지 않는다.

### 명령별 표

| 명령 | ① 범위 결정 필드 | ② 범위 근거 입력을 읽는 지점(모두 대조) | ③ 최종 쓰기 직전 대조 | ④ 방식 | ⑤ 최종 읽기에서 도구 자체의 재판정 / 동일 범위 내 내용 변경 시험 |
|---|---|---|---|---|---|
| `binding plan` | 입력 파일 이벤트의 섹션·화면(위 manifest 필드) + **유효 접두어**(`payload.channel` → `--channel` → 파일 `channel`, `args.channel`로 넘어온 CLI 값) | `binding/lib/commands/plan.js:20`(입력 파일 읽기 → `:21` 대조). `--compensates`의 원 manifest 읽기(`:166`)는 범위 근거가 아니다(대조 대상 아님) | `:21` — 읽은 내용을 메모리에 들고 그대로 manifest로 만든다 | 한 번 읽고 그대로 쓴다 | 입력 검증(`validate`)·보상 검증. 시험 대상 아님(범위 대조만) |
| `binding commit` | 그 작업 manifest(위 필드) | `binding/lib/manifest.js:38`(`read`) ← `commit.js:16`(잠금 밖), `commit.js:38`(잠금 안); `findCompensation`(`manifest.js:102` `list`)은 대상 작업만 대조 | `commit.js:38`(잠금 안 재읽기) — 이후 `:79`·`:81`·`:84` 쓰기 | 재읽기마다 대조 + **내용 일관성** | 잠금 안 재판정은 phase·보상만 보고 쓰기는 잠금 밖에서 읽은 사본을 쓴다. 시험(내용 대조 없이): 등록 뒤·첫 읽기 전에 바꾼 제목·잠정 번호가 **로그에 기록됨 → 결함**; 첫 읽기와 잠금 안 재읽기 사이 변경은 기록되지 않았지만 다른 세션의 변경을 사본으로 덮어씀. → `content: true`(둘 다 종료 2, 로그·manifest 무변경) |
| `binding apply` | 그 작업 manifest(위 필드 — apply의 `sourceEventId` 포함) | `manifest.js:38` ← `apply.js:20`(잠금 밖, 검증기 전), `apply.js:152`(잠금 안, 검증기 후), `apply.js:104`(보상 경합 응답); `findCompensation` 대상만 | `apply.js:152`(잠금 안 재읽기) — 이후 `:170` 로그 append | 재읽기마다 대조 + **내용 일관성** | 잠금 안에서 phase·보상·로그 유효성·applyStatus를 재판정하고 append는 재읽은 내용을 쓴다. 시험(내용 대조 없이): 검증기가 도는 동안 같은 퍼블 폴더 안에서 사전 정의 apply의 `versionId`를 바꾸면 **검증하지 않은 값이 로그에 기록됨 → 결함**(`sourceEventId` 변경은 범위 결정 부분이라 범위 대조가 막는다). → `content: true` |
| `binding cancel` | 그 작업 manifest | `cancel.js:35`(잠금 안 — `manifest.js:38`) | `cancel.js:35` — 같은 잠금 안에서 읽은 내용으로 삭제·보상 생성 | 한 번 읽고 같은 잠금 안에서 쓴다 | 잠금 안에서 로그로 작업 상태를 다시 계산(`collectOperation`). 시험 대상 아님 |
| `binding recover` | 모든 pending manifest | `recover.js:19`(`list` — `manifest.js:102`, 각 manifest를 `:112`에서 파일 이름 키로 대조), 안에서 부르는 `commit.run`의 읽기(위 commit 지점) | commit 경로의 잠금 안 재읽기 | 재읽기마다 대조(새로 나타난 manifest는 등록 범위 안이어야) | 각 phase 처리가 commit·보상 판정을 다시 한다. 시험 대상 아님 |
| `sync-subst prepare` | 자리 목록의 섹션·파일 + `--section`·`--input` | `sync-subst/lib/commands.js:109`(sites 읽기 → `:110` 대조) | `:110` — 읽은 내용을 메모리에 들고 잠금 안(`:134`)에서 그대로 실행 기록으로 쓴다 | 한 번 읽고 그대로 쓴다 | 잠금 안에서 예약 겹침·입력 스냅숏을 재확인. 시험 대상 아님 |
| `sync-subst apply` | 실행 기록의 섹션·입력·자리 파일 | `sync-subst/lib/plan.js:53`(`loadPlan` 읽기 → `:60` 대조) ← `commands.js:227`(치환 잠금 안) | `commands.js:227` — 같은 잠금 안에서 그 내용으로 쓴다(`:249`~`:293`) | 한 번 읽고 그대로 쓴다 + **내용 일관성** | 쓰기 직전 바인딩 revision·대상 파일 해시·자리 유일성을 재확인. 시험(내용 대조 없이): 등록 뒤 같은 파일 자리의 `after`를 바꾸면 **바뀐 치환이 파일에 쓰임 → 결함**. → `content: true` |
| `sync-subst judge`·`resolve` | 실행 기록(위) | `commands.js:430`·`:479`(잠금 밖 시작), `:415`(`recordUnderLock` 잠금 안) — 모두 `plan.js:60` | `:415`(잠금 안 재읽기) | 재읽기마다 대조 | 잠금 안에서 `seq` 변화로 재시도 판정(기존 계약). 시험 대상 아님 |
| `sync-subst restore`·`discard`·`release` | 실행 기록(위) | `commands.js:303`·`:322`·`:339`(잠금 안 — `plan.js:60`) | 같은 지점 | 한 번 읽고 같은 잠금 안에서 쓴다 | 상태 규칙·파일 해시 판정(기존). 시험 대상 아님 |

**보장하는 것**: 관문·등록을 거친 명령이 읽는 범위 근거 입력은 읽는 모든 시점에 등록 당시와 같은 범위다(내용 일관성 명령은 같은 내용). **보장하지 않는 것**: 잠금·등록을 따르지 않는 변경(다른 세션의 직접 편집) — 대조 지점 사이면 다음 대조에서 발견되지만 **마지막 대조와 쓰기 사이**는 막지 못한다. 도구 잠금은 같은 잠금을 따르는 경로끼리만 보호한다. 범위 근거 입력이 아닌 파일(산출물 자체)의 내용 변화는 각 도구의 검증·재판정 몫이다.

## 4B. 완료 선언·체크포인트(§3-4-5)

해시는 "이후 바뀌지 않았다"의 증거이지 "할 일을 다 했다"의 증거가 아니다. 체크포인트 = **완료 선언(변경 의도) + 검증 통과 + 스냅숏**이며, 빌드·반영은 체크포인트와 같은 입력에서만 시작하고 도중에 입력을 다시 대조한다. 자동 검증은 구성물의 존재·형식·변경 여부까지이고 기획적 완성도는 증명하지 못한다(완료 선언은 작업자 책임).

```
.living/active/{공개 id}/baseline.json          기준선 — work start(토큰 있는 작업)가 범위 안 입력 전체를 기록, work extend는 새 항목만 더한다
.living/active/{공개 id}/plan.json              열린 완료 선언(work plan) — 체크포인트가 생성되면 닫힌다(체크포인트 기록의 declaration으로 옮겨진다)
.living/active/{공개 id}/checkpoints/{n}.json   체크포인트(id `{공개 id}#{n}`) — 토큰 원문·해시 없음. 마지막 체크포인트가 다음 대조 기준
```

**입력 스냅숏**(`lib/snapshot.js`): 작업 범위 항목의 입력 — `3/{종류}` = 퍼블 폴더(`publish`), `2` = 기획서(`plan`: 흐름 A 기획서 파일 / 흐름 B 기획섹션 폴더) — 의 파일 목록·해시(`sync-subst/lib/snapshot.js` `inputFiles`와 같은 함수, 입력 밖을 가리키는 링크는 중단) + **바인딩 부분**(로그 바이트 크기·해시, `registry.json` 바이트 해시, pending manifest 파일별 내용 해시 — 반영 전 체크포인트의 작업 manifest는 `phase`·`applyStatus`·`resolvedIds`·`updatedAt`을 뺀 나머지). `.living/`·`.sync-backup/`·`.sync-work/`·`binding/`·임시 파일(`.tmp-*`·`.bak-*`·치환 임시 파일)은 뺀다. 빌드 출력은 관리 영역 밖이라(관문이 거부) 애초에 들어오지 않는다.

**구성물**(대조 단위 — 파일이 아니라 화면별 내용과 공통 자원·화면 밖 부분):

| 범위 항목 | 구성물 | 귀속 |
|---|---|---|
| `3/{종류}` 퍼블 폴더 | `page` | `<body data-screen-id>`의 페이지 파일 |
| | `map` | `spec/*.map.yml`의 `screenId` |
| `2` 흐름 A 기획서 | `article` | 그 화면 `<article data-screen-id>`의 HTML |
| | `desc` | `spec-verify export`의 그 화면 내용 |
| `2` 흐름 B 기획섹션 폴더 | `descmd` | front-matter `screenId`의 `.desc.md` |
| 모든 항목 | `channel-assets` | 화면에 귀속되지 않은 나머지(공통 CSS·JS·이미지·미리보기 페이지·structure.yml / 흐름 A는 화면 밖 HTML) |

**`work plan`**: 화면마다 구성물(또는 "확인할 결과" `--expect-result` → `result:n` + 확인 의무 `ob-nnn` — 아래 4D)을 선언하고 각 구성물의 **기준 해시**(직전 체크포인트, 없으면 기준선)를 기록한다. `--add`는 열린 선언에 더하며 이미 선언한 구성물의 기준은 바꾸지 않는다(추가 시점 파일을 기준으로 삼지 않는다). 기준에 없던 구성물은 "신규"(존재·형식만 확인). `channel-assets`는 선언 화면의 퍼블 종류(화면이 없으면 작업 범위 전체)의 각 항목이며, 그중 하나라도 바뀌면 이행으로 본다. 화면의 구성물이 작업 범위 밖 항목에 속하면 거부한다.

**체크포인트**(`living checkpoint`): 스냅숏 → 확인 → 검증기 → 스냅숏 재확인(다르면 종료 2 "검증 중 입력이 바뀜 — 재시도") → 기록.
- 확인(실패는 종료 1, 생성 없음): **필수 구성물**(선언 화면의 구성물 존재) / **선언 이행**(선언한 구성물이 기준에서 바뀜 — 그대로면 "선언했으나 그대로인 구성물"을 화면별로) / **선언 밖 변경**(기준 대비 바뀌었는데 선언하지 않은 구성물 — `work plan --add`로 명시) / **등록 범위 밖 변경**(범위 항목 안에서 다른 퍼블 종류 화면의 구성물이 바뀜). `binding/`은 이 판정에서 빼고 스냅숏 동일성에만 넣는다. 선언이 없으면 저작물 변경이 없을 때만 생성된다.
- 종류: **빌드 전**(`checkpoint <토큰>`) — 범위 항목마다 빌드용 검증기(`pub-verify check --binding` / `spec-verify·desc-verify check --binding [--scope 종류 접두어]` — pending은 실패). **반영 전**(`--for apply --operation <op> [--room …]`) — 대상 섹션 = 로그로 다시 계산한 그 작업의 남은 섹션(또는 `--room`으로 고른 일부, committed 섹션 불가), 대상 섹션마다 반영용 검증기(`… --operation <op>`), **승인 화면 집합** = 선언 화면(manifest 반영 이벤트의 화면 ⊆ 승인 화면이어야 생성). 선언 없는 반영 전 재체크포인트는 같은 작업의 직전 반영 전 체크포인트에서 승인 화면을 **승계**하며 넓히지 못한다(다른 작업은 승계 없음).
- 기록 항목: `auto`(자동 대조 — 선언 구성물의 기준 → 현재 해시, 형식 검증 — 검증기별), `manual`(수동 확인 — `--confirm <result:n|ob-nnn> --confirmed-by <이름> --evidence "<메모>"`(증거 필수 — `living confirm`과 같다, 2026-10-08), 확인자·시각·증거 — 장부 확인으로도 기록된다), `unverified`(이 체크포인트 시점에 확인하지 않은 결과 — 빌드의 미검증은 이것이 아니라 장부의 열린 의무다, 4D). 형식 검증과 결과 확인은 별개 항목이다.

**빌드 연동**(`pub-build`, 관문 세션 경유): `build:start` — 작업 토큰의 마지막 체크포인트가 빌드 전이고 현재 입력(체크포인트 범위 항목의 파일 + 바인딩 부분)이 그 스냅숏과 같아야 시작("체크포인트 이후 변경됨"). `build:publish` — 공개(rename) 직전(기존 공개 직전 `binding verify` 재실행 바로 뒤) 다시 대조해 다르면 산출물을 만들지 않는다. HANDOFF "7. 체크포인트" 절과 정적 점검 결과에 체크포인트 id·확인 종류별 건수. **미검증 정책**(4D): 미검증 = 빌드 종류 장부의 열린 의무 — 임시 인계본·미리보기용은 경고 + 목록, 최종 퍼블리싱 파일(`--desc`·`--desc-dir`)은 열린 의무 0건(장부 "시작됨")이 기본이며 `--accept-unverified <ob-id,…> --confirmed-by <이름>`(항목별, `all`·`*` 없음, 그 빌드에만)으로만 — HANDOFF에 의무 전체 상태.

**반영 연동**(`binding apply`, 대조 지점 ①②③ — `binding/lib/commands/apply.js`):

| 지점 | 위치 | 대조 |
|---|---|---|
| ① | 첫 내부 쓰기(`setApplyStatus`) 전 | 마지막 체크포인트가 **같은 작업의 반영 전** 체크포인트 · `--check` 요청 섹션 ⊆ 대상 섹션 · 저작 입력·바인딩 부분 = 체크포인트 · manifest 반영 이벤트 화면 ⊆ 승인 화면 |
| ② | 섹션마다 검증기 실행 직전 | 저작 입력 = 체크포인트 · 바인딩 = 체크포인트 + **이 호출이 실제로 추가한 텍스트**(기대 로그 = 체크포인트 로그 바이트 + 추가 텍스트, 레지스트리는 로그 줄 수와 같은 revision) |
| ③ | 섹션마다 `commitRoomApplies` 잠금 안 `appendEvents` 직전 | ②와 같다 |

`log.appendEvents`는 실제로 쓴 텍스트를 돌려주고 `commitRoomApplies`가 그것을 돌려준다. ②·③ 거부는 앞 섹션만 기록된 부분 성공이며(`applyStatus` 규칙) 선언 없는 반영 전 재체크포인트(대상 = 남은 섹션)로 재개한다. 반영 뒤 빌드 전에는 선언 없는 빌드 전 체크포인트가 필요하다(반영이 바인딩을 바꿔 반영 전 체크포인트는 빌드에 쓰이지 않는다). 관문 세션이 없으면(내부 모듈 단위 테스트) 대조 함수는 아무것도 하지 않는다 — 실행 파일 경로는 언제나 관문을 거친다.

**빌드의 기획 입력·미리보기용·이전 인계본·레지스트리 재생**(2026-10-03, `living-checkpoint-fix`):
- 체크포인트(두 종류 모두)는 흐름 A 범위 항목 `2`마다 기획서의 `spec-verify export` **전체 결과를 정규화한 해시**(`snapshot.js`의 `exportHashOf` — 키 정렬 직렬화, `order` 배열 순서 유지)를 `snapshot.exports`에 기록한다(화면별 `desc` 해시는 선언 이행 판정용으로 그대로). `lib/checkpoint.js`의 `checkBuildInput`이 `build:start`·`build:publish`에서 `--desc`/`--desc-dir`가 있으면(`--draft` 무관) `2` 포함 여부·흐름 A 해시·흐름 B 폴더 실제 경로를 대조한다(`pub-build`가 `{desc, descDir, channelDir}`를 `assertCheckpoint`에 넘긴다).
- `--desc --draft` 미리보기용·이름별 같은 버전 검사·`--prev` 공개 직전 대조는 `tools/pub-build/README.md`.
- 반영 중 ②·③의 레지스트리 대조는 revision 수가 아니라 **기대 로그(체크포인트 로그 바이트 + 이 호출의 추가 텍스트)를 `binding/lib/registry.js` 재생 함수로 재생한 결과**와 `registry.json` 전체(revision·hash·본문)의 비교다(`snapshot.js` `bindingDifferences` — 바인딩 수정 없이 불러 쓴다).
- 테스트 래퍼(`lib/fixture.js`)의 픽스처 체크포인트는 `--desc`·`--desc-dir`가 있는 빌드에서 그 입력을 해당 퍼블 종류 `2`의 **inputs에만** 적는다(범위 항목·스냅숏 파일에는 넣지 않는다 — 기존 도구 테스트는 기획서을 기록에 선언하지 않는다). 제품 명령에는 이 경로가 없다.

**남는 창**: ③의 저작 입력 대조와 로그 기록 사이, 공개 직전 대조와 rename 사이의 변경은 막지 못한다(§3-4-4 "마지막 대조와 쓰기 사이"와 같은 종류). 체크포인트와 반영 사이에 다른 작업(다른 퍼블 종류 포함)의 commit이 로그를 바꾸면 반영은 거부되고 선언 없는 재체크포인트가 필요하다(안전한 쪽).

## 4C. 초기화·재실행·업그레이드(§3-4-1·§3-4-2·§3-4-4 "설치 진입·첫 설치·복구"·§3-4-6)

`init`·`upgrade`·`kind add`는 **설치된 제품의** `living`(설치자 — `~/.living/product/tools/living/bin/living.js`, 개발 중에는 저장소의 같은 파일)으로 실행한다 — 프로젝트 사본에는 스킬·템플릿 원본이 없다(`lib/install.js`가 이 파일 옆에 원본이 없으면 중단).

**제품 설치**(`lib/product.js`, 계약 §3-4-2 "제품 설치" — 브리프 `product-install` 2026-11-03): `living bundle --out <폴더> [--force]`(개발자)가 `living-plan-{호환 버전}-{YYYYMMDD}-{HHMM}-{os}/`(와 `.zip`)을 만든다 — `product/`(스킬 원본 5종 `PRODUCT_SKILLS`·도구 9개 `PRODUCT_TOOLS`, 의존이 있는 도구의 `node_modules`(`.bin`·잠금 파일 제외 — 설치 뒤 네트워크 없이 초기화), `README.md`·`product.json`; `test/`·임시 파일 제외) + `설치.command`(macOS 더블클릭·`sh 설치.command`) + 안내. 사용자는 `설치.command`(= `living install-product`)만 실행한다 — 묻지 않고 Node(20 이상)를 확인한 뒤 고정 위치 `~/.living/product/`를 갈고(직전 내용은 `~/.living/product.prev/` 한 단계), 전역 입구 스킬 `living-plan`·`lv-init`(원본 폴더 `skills/living-init` → 설치 이름 `lv-init`, 2026-11-04 — 제품 표시가 있는 옛 `living-init` 폴더는 지우고, 표시 없는 옛 폴더는 두고 알린다)을 `~/.claude/skills/`·`~/.agents/skills/` 둘 다에 쓴다(폴더 안 `.living-product.json` 표시. 같은 이름의 다른 스킬 폴더 — 이름이 다르거나 Living 스킬이 아님 — 는 덮지 않고 알림, 예전 손 복사본은 갈아 끼운다). 결과는 한 문단(`--json`이면 JSON). 업데이트 판단은 버전이 아니라 항목별 해시다 — 같은 호환 버전 안의 수정도 설치 재실행 → 프로젝트 `upgrade`로 전달된다. 묶음 이름의 개정 표시는 배포본 구별용이다. 설치가 끝난 프로젝트의 일상 명령은 프로젝트 사본 `.living/bin/living`(프로젝트 루트 기준, PATH에 기대지 않는다)으로 부른다.

**Windows·Node 동봉**(브리프 `windows-install` 2026-11-04 — 계약 §3-4-2 "제품 설치" 보강): `living bundle --out <폴더> [--os mac|win|all]`이 OS별 묶음 `living-plan-{호환 버전}-{YYYYMMDD}-{HHMM}-{mac|win}/`(+ 같은 이름 `.zip`)을 만든다. **이름**(2026-11-04): 시각은 묶음을 만든 PC의 현지 시각(한 번 실행에 하나 — 두 OS가 같다)이고, 커밋 해시는 이름에 넣지 않는다 — `product/product.json`의 `revision`(`{날짜}-{커밋}`)과 `읽어 주세요.txt`의 "개정:" 줄에만 남는다. 같은 분에 다시 만들면 같은 이름이라 `--force`가 필요하다. `LIVING_BUNDLE_STAMP`(`YYYYMMDD-HHMM`)는 시험용 고정값이다. 각 묶음의 `product/node/`에 nodejs.org 공식 배포본 Node(macOS Apple Silicon·Windows x64 — 버전은 아래 "동봉 Node 버전")를 **SHASUMS256.txt 체크섬으로 확인해** 넣는다(받은 것은 `~/.living/cache/node/` — `LIVING_NODE_CACHE`로 바꿀 수 있다; 만드는 PC는 네트워크·`curl`·`tar`·`unzip` 필요). 사용자 PC의 Node는 검사·안내하지 않는다.

**동봉 Node 버전**(브리프 `node-version-policy` 2026-11-04 — 계약 §3-4-2): 큰 버전만 고정한다(`NODE_MAJOR = 24`, 지원 하한 20). `bundle`은 nodejs.org 목록(`index.json`)에서 큰 버전 24 중 두 OS 배포본이 다 있는 **최신 패치**를 골라 두 묶음에 같은 버전을 넣고 `product/product.json`의 `node`에 남긴다. 목록을 못 받으면 "묶음을 만드는 PC는 네트워크가 필요하다" 한 줄로 멈춘다(캐시된 옛 버전으로 만들지 않는다). 특정 버전으로 다시 만들 때는 `--node 24.x.y`(큰 버전이 다르면 거부 — 큰 버전 올림은 사람이 정한다: 상수 변경 + Windows 확인). **시험 관문**: 묶음을 쓰기 전에 macOS 동봉 Node로 저장소 도구 시험 전부를 돌리고(지금 약 4분 반) 하나라도 실패하면 묶음을 남기지 않고 종료 1·실패한 시험 한 줄. 통과하면 `tested: true`, 개발 중 빨리 만들 때 `--skip-tests`면 `tested: false`. 관문 안에서는 `LIVING_BUNDLE_GATE=1`이라 묶음을 다시 만드는 시험(`product.test.js`·`bundle-gate.test.js`)은 건너뛴다. 사용자 PC의 Node는 자동 갱신하지 않는다 — **운영 규칙(§8 9-3)**: 기능 변경이 없어도 Node 보안 공지가 있을 때 또는 분기마다 묶음을 다시 만들어 배포하고, 기획자는 설치만 다시 실행하며 프로젝트는 `living upgrade`로 따라온다.
- 설치 실행 파일(ASCII 이름): macOS `Install-LivingPlan.command`, Windows `Install-LivingPlan.cmd`(CRLF) — 둘 다 동봉 Node로 `install-product`. `읽어 주세요.txt`에 Gatekeeper·SmartScreen 한 줄(서명·공증 없음). 압축은 직접 쓴다(모든 항목에 UTF-8 이름 표시 — macOS `zip`은 붙이지 않아 Windows 탐색기에서 한글 이름이 깨질 수 있다; 유닉스 실행 권한 유지).
- 제품 실행기: `~/.living/product/bin/living`(sh)·`living.cmd` — 동봉 Node로 제품의 `tools/living`. `doctor`가 보이는 복구 명령도 설치된 제품이면 이 실행기를 쓴다.
- 프로젝트 명령: `.living/bin/living`은 sh·Node 겸용 한 파일(sh로 부르면 `$HOME/.living/product/node/node`로 같은 파일을 다시 실행, Node로 부르면 **프로젝트의 도구 사본** `../tools/living` 실행 — 제품 폴더의 도구는 쓰지 않는다), Windows는 짝 파일 `.living/bin/living.cmd`(CRLF, `%USERPROFILE%\.living\product\node\node.exe`). 제품이 없으면 둘 다 "Living Plan이 이 PC에 설치되지 않았다 — 공유받은 묶음의 설치를 실행하세요." 한 줄·종료 2. `doctor`도 기록의 설치자 경로와 제품이 모두 이 PC에 없으면 같은 줄을 문제로 보인다.
- `.gitattributes` 관리 구간(`.gitignore`와 같은 방식): `.living`·도구별 스킬 폴더·`binding` 아래는 기본 `-text`(바이너리 그대로), 텍스트 확장자 `eol=lf`, `.cmd` `eol=crlf`, `.living/bin/living`·정책 파일·`.gitignore`·`.gitattributes`는 LF. 해시 계산은 줄바꿈을 무시하지 않는다. 기록·인계의 상대 경로는 `record.relPosix`로 `/` 구분자.
- 시험: `test/product.test.js`(OS별 묶음·동봉 Node·PATH에 node 없이 설치→작업 환경→`export spec`→체크포인트→빌드·프로젝트 사본 실행·제품 없는 PC), `test/windows.test.js`(.cmd·`.gitattributes` 실제 Git 왕복·`/` 경로). Windows 실제 동작은 사람 확인.

**설치 항목**(`buildPlan`)과 소유 분류(§3-4-1):

| 항목 | 종류 | 분류 | 재실행 대조 |
|---|---|---|---|
| `.living/tools/{도구 8 + living}` | 폴더(test/ 제외, 필수 의존성 node_modules 복사 — `.bin` 링크 제외, 원본에 없으면 `npm install` 실패 시 중단) | 불변 설치 파일 | 전체 해시 |
| `.living/bin/living` | 파일(Node 실행 파일 — `../tools/living/bin/living.js`를 부른다) | 불변 | 전체 해시 |
| `.living/skills/lv-*`, 등록한 도구의 `.claude/skills/lv-*`·`.agents/skills/lv-*` | 폴더(스킬 사본 + 템플릿) | 불변 | 전체 해시 |
| `AGENTS.md`·`CLAUDE.md` | 하네스 관리 구간(`<!-- living:start -->`~`<!-- living:end -->`) — 없으면 문서를 만들고(AGENTS.md는 기본 층 본문 + 구간), 있으면 구간만 덧붙인다 | 관리 구간 | 구간만 |
| `.codex/PROJECT_CONTEXT.md`·`.codex/DECISIONS.md`·`requirements.md` | 없을 때만 만든다(흐름 문장 포함) | 사용자 소유 | 대조 없음 — 있으면 덧붙일 흐름 문장을 `appendSuggestions`로 안내만 |
| `.sync-backup/`(퍼블 폴더·`SB/`는 작업을 시작할 때 스킬이 만든다 — 2026-11-02) | 없을 때만 | 사용자 소유 | 대조 없음 |
| `binding/` | 설치 중 내부 호출(`binding/lib/commands/init.js`를 같은 프로세스에서 임시 폴더에 → 예정 해시 대조 → rename) + 읽기 검증 | 바인딩 | 재개 때만 예정 해시 대조(같으면 이어 감). 설치 뒤에는 바인딩 CLI의 것 — 재초기화는 읽기 검증만. 이미 있던 `binding/`은 보존하고 읽기 검증만 |

스킬 사본은 원본에서 세 가지만 바꾼다: `name`(`lv-spec`·`lv-publish`·`lv-sync` — 전역·동기화 스킬과 겹치지 않는 이름), **통합 명령 경로 정의 한 줄**(`<!-- living:command-path -->`이 붙은 줄 → `.living/bin/living`), `--expect 1.0` → 하네스 버전. 본문의 `living …` 표기는 바꾸지 않는다.

**진입 모드**(`lib/lock.js` `withInstallLock(root, command, fn, {mode})` — 모드 셋, 함수 하나: 프로젝트 잠금, 살아 있는 작업·실행 등록이 있으면 거부, `installing`부터 `ready` 확정까지 잠금을 쥔다):
- `first`(`living init`): ① `mkdir .living/` 선점(이미 있으면 빈 폴더·링크·파일 무엇이든 **건드리지 않고 거부** — 상태별 안내; 진 쪽은 잠금을 잡지 않고 아무것도 쓰지 않는다) ② 설치 계획(항목별 예정 해시) ③ 프로젝트 잠금 ④ 잠금 안에서 최초 기록(`installing` + 설치 의도: 흐름·퍼블 종류·항목별 예정 해시·nonce·설치자 실행 파일 경로·버전)을 임시 파일 + `link`로 게시(링크 미지원이면 중단) ⑤ 항목마다 대조 → 쓰기(폴더는 임시 폴더에 다 쓴 뒤 rename, 파일은 임시 파일 + rename) ⑥ 바인딩 읽기 검증 ⑦ `ready`.
- `resume`(`living init --resume`): 기록이 `installing`이고 요청 설정(흐름·퍼블 종류 — 생략하면 설치 의도의 것)이 설치 의도와 같을 때만. 지금 원본의 예정 해시가 설치 의도와 다르면 거부(같은 원본으로 재개). 끝난 항목은 유지, 없는 항목만 만든다. 기록 없는 `.living/`은 거부 — 사람이 확인한 뒤 `.living/`을 지우고 다시 초기화한다.
- `existing`(`ready` 프로젝트의 `living init` 재초기화·`channel add`·`upgrade`): `installing`으로 바꾼 뒤 진행. 재초기화는 같으면 유지, 없으면 만들고, **다르면 충돌**(종료 1, 덮지 않음 — 상태는 `ready`로 돌아가고 `doctor`가 계속 보인다). 설치 원본이 기록과 달라졌다는 것은 `upgrade`의 일이다.

**`unlock`**(제한된 복구 명령): 상태 `ready` 또는 `installing`에서 허용. `installing`이면 `--expect`를 설치 의도의 설치자 버전과 대조하고, 결과의 `next`에 재개 명령을 준다. 같은 호스트·보유 프로세스 종료·잠금 내용 불변·`--confirmed-by`는 그대로. 다른 변경 명령은 `ready`에서만. 실패 안내·`doctor`의 복구 명령(`recovery.unlock`·`recovery.resume`)은 **기록의 설치자 실행 파일**(`install.installer.path`)로 출력한다.

**`doctor` 설치 점검**(`install.installChecks`): 설치 항목 대조(불변·관리 구간), 정책 파일(`AGENTS.md` 관리 구간·`CLAUDE.md`의 `@AGENTS.md`)과 등록한 도구에서 읽히는지 확인하는 절차(사람이 수행), 통합 명령, 검증기 동작(프로젝트 사본 `--help`), 프로젝트 스킬 사본, 동명·유사 개인 스킬(`~/.claude/skills`·`~/.agents/skills`·`~/.codex/skills` — 같은 이름이면 문제로, 비슷하면 알림; 전역은 건드리지 않는다, claude.ai 동기화 스킬은 나열 불가 안내), 재로드 안내, 기본 층 원본 대조(같음 / 다름 / 원본 접근 불가면 **비교 불가**), 설치 중이면 복구 명령.

**`kind add front|admin --prefixes … [--dir <폴더|none>]`**: `existing` 모드로 기록의 퍼블 종류에 접두어(와 퍼블 폴더)를 더한다 — 등록만, 뼈대는 첫 작업에서(`--preview`로 먼저 보인다). 기록에 없는 종류·접두어는 관문이 중단하므로 이 명령으로만 더한다. 이미 있는 퍼블 폴더의 `spec/structure.yml`(사용자 소유)의 `screenPrefixes`가 기록과 다르면 고치지 않고 `notes`로 안내한다(공용 바인딩에 접두어가 둘 이상이면 산출물 검증에 범위가 필요하다). 옛 `channel add`는 안내와 함께 거부한다.

**`upgrade`**: 명시적 명령만. `--preview`는 항목별 `keep`·`replace`·`conflict`(설치 파일이 기록과 다름 — 손으로 고침)와 막는 일을 보인다. 진행 중 바인딩 작업(pending manifest)·보류·미완 치환·살아 있는 등록이 있으면 중단, 충돌이 있으면 중단. 바꿀 항목을 `.living/backups/upgrade-<시각>/`에 백업한 뒤 교체하고, 교체 중 실패하면 백업에서 되돌린다(기록은 이전 버전 그대로 `ready`, 결과 `restored: true`). 전환 안내: 이전 버전에서 위치를 바꿔 쓴 치환(`--backup-root`)은 업그레이드 전에 이전 버전으로 모두 종료 상태로 만든다(`skills/living-init/SKILL.md` 0단계). 새 버전에는 위치 변경 옵션이 없다.

**테스트 지점**(검사를 생략하지 않는다): `init:before-mkdir`·`init:after-mkdir`(fail도)·`install:record-published`·`install:locked`·`install:before-write`·`install:before-bin`·`install:after-bin`·`install:after-binding`(fail도)·`install:link`(fail)·`upgrade:after-item`(fail), `LIVING_TEST_TRACE=<파일>`(지점 통과 기록 — 진 쪽이 쓰기 지점에 가지 않았음 확인).

## 4D. 확인 의무 장부(§3-4-5, 2026-10-08 — D-01, 후속 `living-obligations-fix`)

선언의 "확인할 결과"를 선언·체크포인트·작업과 분리해 사람이 확인할 때까지 들고 간다(`lib/obligations.js`). 예전에는 선언이 체크포인트에서 닫히고 빌드가 그 작업의 마지막 체크포인트만 봐서, 반영을 거치는 정상 흐름에서 확인할 결과가 사라졌다(D-01).

```
.living/obligations.json            장부 — state(started 시작됨 / unknown 확인 상태 불명 / lost 유실 — 재조사 중), items[ob-nnn], restores(복원 이력), intentDecisions(끊긴 쓰기 결정 이력), resurvey(재조사), seal(내용 봉인)
.living/obligations.journal.jsonl   쓰기 기록(2단계) — {type:intent, id, seal, ledger(새 장부 내용 전체)} → 장부 교체 → {type:commit, id, seal}; 끊긴 의도는 {type:void, id}
.living/project.json obligations.introducedAt   장부 도입 시각(처음 장부를 쓸 때 한 번) — 장부·기록이 모두 없을 때 유실(도입 뒤)과 불명(도입 전)을 가른다
.living/obligations-damaged/        복원 때 옮겨 둔 손상된 장부(지우지 않는다)
.living/obligations-lost/{시각}/    유실 재조사를 시작할 때 옮겨 둔 신뢰할 수 없는 장부·쓰기 기록(지우지 않는다)
.living/history/{공개 id}/          work end로 끝낸 작업의 기준선·선언·체크포인트(토큰 원문·해시 없음 — work.json은 공개 id·범위·소유자·시각만)
```

- **항목**: `ob-nnn`·문장·화면 목록·퍼블 종류·**대상 섹션**(`sections` — `[2]` 기획, `[3]` 퍼블, `[2,3]` 두 섹션; `sectionsFrom` — `work-scope`·`widened`·`source-work`·`resurvey-candidate`·`unknown(두 섹션)`)·출처(작업 공개 id·선언 시각, 재조사면 후보·이전 번호)·상태(`open` 열림 / `confirmed` 확인됨 / `withdrawn` 철회)·확인 기록(누가·언제·증거·경로·**확인 시점 대상 지문**)·이력(created·confirmed·reopened·withdrawn·accepted-unverified).
- **생성**: `work plan --expect-result`가 선언하는 순간(잠금 안) 만든다 — **장부 파일이 있을 때만**(계약 §3-4-5 "첫 쓰기 경계"): 장부가 없으면(장부 도입 전 프로젝트) 거부한다(종료 1, 선언·장부·쓰기 기록 무변경 — "업그레이드나 `living obligations start`로 장부를 먼저 만든다"). 재조사 등록도 유실 장부가 있을 때만이다. 장부를 처음 만드는 경로(초기화·업그레이드·재초기화·`obligations start`·재조사 첫 처리)의 첫 쓰기에는 의무가 들어가지 않는다. 퍼블 종류 = 지정 화면들의 퍼블 종류(둘 이상이면 거부), 화면이 없으면 작업 범위가 한 퍼블 종류일 때만(여러 퍼블 종류이면 거부 — 화면이나 한 퍼블 범위로). 체크포인트 없이 `work end`해도 남는다.
- **대상 섹션**: 선언한 작업의 범위 중 그 종류의 섹션(`2`만이면 기획, `3/{종류}`만이면 퍼블, 둘 다면 두 섹션 — 범위에 그 종류이 없으면 두 섹션). `--both-sections`(그 `work plan`의 `--expect-result` 전부에 적용)는 한 섹션 작업에서 두 섹션으로 **명시적으로 넓힌다** — 넓힌 의무는 두 섹션이 모두 체크포인트로 덮인 뒤에만 확인된다. 대상 섹션 기록이 없는 기존 장부 항목은 출처 작업(`active`·`history`·`released`의 `work.json`)의 범위로 정하고, 알 수 없으면 두 섹션으로 둔다(다음 잠금 안 쓰기에서 기록). 이전 확인 지문에 대상 밖 섹션의 키가 있어도 그것으로 재개방하지 않는다.
- **대상과 지문**(`targetKeys`·`partsFrom` — 스냅숏 구성물·파일 해시 재사용): 기획 섹션 = 그 화면의 기획 구성물(흐름 A `article`·`desc`, 흐름 B `descmd`) + 기획서의 화면 밖 공통 부분(`2|channel-assets|*`), 퍼블 섹션 = 그 화면의 `page`·`map` + **그 페이지가 쓰는 공통 자원**(`resourcesOf`: `spec/structure.yml`, 그 `css`·`js`와 그 페이지의 `pageCss`·`pageJs`, 페이지가 `link`·`script`·`img`·`source` 등으로 직접 참조하는 로컬 파일(이동 링크 `a`·`area`·`form` 제외), 그 CSS의 `url()`·`@import`). 화면이 없으면 대상 섹션 항목의 구성물 전체. **알려진 한계**: 공통 자원은 퍼블 폴더 안에서 **정적으로 찾은 파일**뿐이다 — 외부 URL과 스크립트가 실행 중에 조립·로드하는 경로는 추적하지 않는다(퍼블 종류 단위로 선언해도 마찬가지).
- **확인** `living confirm <ob-id,…> --confirmed-by <이름> --evidence "<메모>"`: 작업 등록 불필요, 관문(기록·ready·`--expect`)·프로젝트 잠금 필수, `all`·`*` 거부. 거부: 장부가 시작되지 않음(불명·유실) / 손상(중단, 종료 2) / 대상 섹션의 각 범위 항목이 **그 항목을 덮은 마지막 체크포인트**(active·history·released 전체에서 가장 최근)와 다름(체크포인트 뒤 손댄 흔적 — 바뀐 대상 목록) / 그 항목을 덮은 체크포인트가 없음 / 같은 화면(퍼블 종류 의무면 그 종류)을 다루는 **열린 선언**(`active/*/plan.json`) / 이미 확인됨·철회됨. 하나라도 거부면 아무것도 기록하지 않는다. 체크포인트 `--confirm`(같은 작업의 열린 선언 결과 — `result:n` 또는 `ob-nnn`, **`--evidence` 필수**)도 같은 장부 확인을 남기며 그 체크포인트 스냅숏이 확인 대상이다(검증기 전에 장부·다른 작업 선언을 먼저 확인).
- **철회** `living confirm <ob-id,…> --withdraw --reason "<사유>" --confirmed-by <이름>` — 사유·확인자 필수(하위 명령을 따로 두지 않고 `confirm`의 선택지로 정했다).
- **재개방**: 확인된 의무의 현재 대상 지문이 확인 시점 지문과 다르면 열림으로 본다(바뀐 대상 목록 = 사유). 조회(`obligations`·`doctor`)는 현재 입력으로 다시 계산해 보이고, 잠금을 쥐는 쓰기(선언·체크포인트·확인·철회·빌드 시작·복원)는 재개방을 장부 이력에 기록한다. 다른 화면만 바뀌면, 또는 대상 밖 섹션만 바뀌면 열리지 않는다.
- **조회** `living obligations [--channel] [--format json|md]`(읽기 전용) — 상태별 목록·대상 섹션·재개방 사유·복원 이력·이력. `doctor`에 장부 상태와 열림·재개방·확인·철회 수·복원 이력·재조사 진행, 불명·없음·손상·유실은 문제로.
- **빌드**: 4B "빌드 연동"과 `tools/pub-build/README.md` — 미검증 = 빌드 종류의 열린 의무, 예외 승인은 장부를 닫지 않고 그 빌드(버전 이름 + 빌드 입력 지문 = 체크포인트 스냅숏 해시 + 산출물 지문 + 빌드 id)만의 이력. 장부가 시작되지 않았거나(불명·유실) 손상·판정 보류이면 최종 퍼블리싱 파일 거부, 미리보기용은 경고. HANDOFF "7. 체크포인트"에 복원·끊긴 쓰기 결정·재조사 이력.
- **발행 여부 표시**(계약 §3-4-5 "빌드", `obligations.publicationOf` — 표시만, 아무것도 막지 않는다): 인계본 `HANDOFF.md`에는 예외 승인이 있는 빌드만 **빌드 ID**(`- 빌드 ID: \`<uuid>\``, 승인 기록과 같은 값)를 적는다(승인이 없는 빌드는 적지 않는다 — 같은 입력 → 같은 HANDOFF). 승인 기록에는 출력 위치(`outDir` — 프로젝트 안이면 프로젝트 기준 상대 경로, 밖이면 절대 경로)가 함께 남는다. 조회(`living obligations`, 이력 항목의 `publication`·`--format md`의 "예외 승인 기록")·`doctor`(`obligations.acceptances`)는 승인 기록마다 기록된 출력 위치의 `{이름}` 인계본을 대조한다 — 같은 이름 + 같은 산출물 지문(`lib/fingerprint.js` `outputFingerprint` — 빌드와 같은 함수) + 인계본 HANDOFF의 같은 빌드 ID면 **"발행됨"**, 없거나 지문·ID가 다르면 **"발행 확인 안 됨"**(예: 승인 기록 직후 끊긴 빌드, 발행 뒤 인계본을 고침, 같은 버전 `--force` 재빌드의 앞 기록), 이름·지문은 같은데 인계본에서 빌드 ID를 확인할 수 없으면(이전 형식) **"일치하는 산출물 있음 — 이 승인으로 발행됐는지 미확정"**, 출력 위치가 기록에 없으면(이전 기록) **"위치 기록 없음"**. **지문과 빌드 ID의 관계**: 빌드 ID는 HANDOFF를 쓰기 전에 정하고(`build.js`) HANDOFF(빌드 ID 줄 포함)가 산출물 지문에 들어간다 — ID가 지문보다 먼저 정해지므로 기록 순서상 순환이 없다. 그 결과 같은 내용의 재빌드도 지문이 달라 앞 기록은 지문부터 "발행 확인 안 됨"이 되고, ID 대조는 인계본의 ID 줄을 고쳐도 지문이 달라지게 하는 이중 확인이다(이전 형식 인계본만 ID 없이 지문으로 판정).
- **예외 승인 기록 순서**(계약 §3-4-5 "빌드" 2026-10-08 정정, `obligations.recordAccepted`·`verifyBuild`, 관문 세션 `recordBuild`·`verifyBuild`): 산출물을 임시 위치에 완성하고 지문(폴더 이름을 최종 이름으로 맞춘 파일 목록·해시 + 리뷰 문서 해시)을 계산 → 승인 대상 전부를 장부에 **완료까지 기록**(한 번의 쓰기 — 대상이 장부에 없거나 열린 의무가 아니면 아무것도 기록하지 않고 거부 = 빌드 중단, 건너뛰지 않는다. 손상·유실·보류·불명이면 쓰기 자체가 거부) → **발행 직전 현재 장부를 다시 읽어**(프로젝트 잠금 안) 장부 상태가 정상(손상·유실·불명·보류 아님)이고 승인 대상 전부가 **이 빌드**(버전 이름·빌드 id·입력·산출물 지문)의 승인 기록과 함께 있는지, 최종본이면 이 퍼블 종류의 열린 의무가 승인 대상뿐인지 확인 → 하나라도 어긋나면 발행 거부(임시 산출물 정리) → 발행. 시작 때 읽어 둔 장부 상태로 판정하지 않는다. 기록 직후 끊기면 산출물은 발행되지 않고(임시 잔여물만 — 사람이 확인·삭제하는 기존 규칙) 장부의 승인 기록은 존재하지 않는 빌드에 대한 기록으로 남으며 재사용되지 않는다(빌드마다 다른 id). 시험용 지점: `build:before-accept-record`·`build:after-accept-record`.
- **작업 종료**: 체크포인트 기록(선언 포함)을 `.living/history/{공개 id}/`로 옮긴다(임시 폴더에 복사 → rename → active 삭제). 열린 의무가 있으면 목록을 경고로 보이고 종료는 허용.
- **설치·업그레이드·재초기화**: 새 초기화(첫 설치·재개)는 설치 초입(잠금 안)에 빈 장부(`started`). 업그레이드·재초기화는 장부가 없으면 — 장부 도입 전이면 `unknown` 장부, 도입 뒤(도입 시각이 있다)면 `lost` 장부(재조사 시작), 쓰기 기록으로 복원할 수 있으면(손상) 만들지 않는다(미리보기에 표시). 설치 명령은 기록을 마지막에 다시 쓰므로 장부 도입 시각을 그 기록에 싣는다(`withIntroduced`). `living obligations start --confirmed-by <이름> --evidence "<메모>"`가 `unknown`(또는 장부 도입 전) → `started` 1회 기록(과거 확인 이력이 없음을 사람이 인정) — **유실은 풀지 않는다**. 테스트 픽스처(`lib/fixture.js` `initProject`)는 초기화처럼 빈 장부를 만들고, `ledger: false`·`'unknown'`으로 기존 프로젝트를 흉내 낸다.
- **2단계 쓰기와 읽기 판정**(`save`·`read`): 쓰기 = 쓰기 기록에 의도(새 장부 내용 전체·봉인) → 장부 교체(임시 파일 + rename) → 완료. 읽기: 장부 봉인(= 봉인 필드를 뺀 정규 직렬화 해시, 내용과 같아야 한다) = 마지막 완료 → 정상 / = 완료되지 않은 마지막 의도 → 교체 뒤 끊김(정상, 다음 잠금 안 접근이 완료를 이어 붙인다) / = 마지막 완료이고 그 뒤 완료되지 않은 의도 → **판정 보류**(아래 — 자동으로 버리지 않는다) / **그 밖**(직전 사본으로 되돌림·다른 장부로 바꿔치기·손 편집·형식 오류·장부 없음) → **장부 손상**. 끊김 복구 기록(교체 뒤 끊김의 완료 이어 붙임)은 조회가 아니라 잠금 안의 다음 쓰기·복원·재조사·업그레이드가 덧붙인다. 덧붙이다 끊긴 마지막 줄 조각은 일어나지 않은 쓰기로 보고 다음 쓰기가 잘라 낸다. 시험용 끊김 지점: `obligations:after-intent`·`obligations:after-replace`(`LIVING_TEST_KILL`).
- **장부 파일이 없는 첫 쓰기 의도**(`pending`, `ledgerState: missing`): 장부 파일이 없고 쓰기 기록에 끝나지 않은 의도만 있을 때 — 그 의도의 장부 내용에 **의무가 하나라도 있으면** 같은 판정 보류(교체 뒤 끊김 + 장부 파일 삭제와 교체 전 끊김을 구별할 수 없다), 의무가 없으면(빈 장부 만들기) 일어나지 않은 쓰기(다음 쓰기가 무효 표시). 프로젝트 기록에 장부 도입 시각이 있으면 이 경로가 아니라 유실(재조사)이 먼저다. `--adopt`는 현재 장부가 없으므로 **빈 "불명" 장부를 먼저 만들고** 열림 변경만 더한다 — 살린 장부의 상태는 "확인 상태 불명"(의도의 `start`는 닫힘 변경이라 살리지 않는다): 살린 의무는 열림, 최종 빌드는 `obligations start` 1회 인정 전까지 거부. `--discard`도 결정 기록을 둘 같은 빈 불명 장부를 만든다. 업그레이드·재초기화(`ensure`)는 이 상태에서 빈 장부를 만들지 않고 보류를 유지한다(미리보기 `keep(판정 보류 …)`).
- **판정 보류 → 결정** `living obligations resolve-intent (--adopt | --discard) --confirmed-by <이름> --evidence "<메모>"`(계약 §3-4-5 "장부의 무결성과 복구" 2026-10-08 정정, `kind: pending`): **교체 전 끊김**과 **교체 뒤 끊김 + 장부만 이전 사본으로 되돌림**은 두 파일(장부·쓰기 기록)로 구별할 수 없다 — 뒤의 경우면 새 의무가 사라진 것이므로 자동으로 의도를 버리지 않는다(이전 구현은 "정상 — 의도 무효"로 읽었다). 상태 `pending`(`ledgerState`는 현재 장부의 상태): 조회·`doctor`·거부 문구가 끊긴 의도를 현재 장부와 비교한 **의무별 변경**으로 보인다 — 열림 변경(`new` 새 의무 — 문장·화면·대상 섹션·번호 충돌 여부, `reopened` 재개방 — 결정 뒤 재계산이 다시 판정) / 닫힘 변경(`confirmed` 확인 — 확인자·증거, `withdrawn` 철회 — 사유, `start` 1회 인정) / 예외 승인 기록(빌드 이름) / 그 밖(장부 상태·메타). 한 문장 요약 예: "이 쓰기를 살리면 ob-004가 새로 생긴다. ob-002 확인은 살릴 수 없다 — 필요하면 정상 명령으로 다시". 보류 동안: 장부를 바꾸는 명령(`--expect-result` 선언·`confirm`·철회·`obligations start|restore|resurvey`·체크포인트 `--confirm`·예외 승인 기록)은 거부(종료 2, 결정 안내), 최종 빌드 거부·미리보기용 경고, 장부를 건드리지 않는 일반 작업(체크포인트·`--change`만의 선언·`work end`)은 막지 않는다(`refreshLedger`는 건너뛴다). **`--adopt`** = **열림 변경만** 현재 장부에 더한다(새 의무 — 장부 전체 사본을 복원하지 않는다: 같은 쓰기에 섞인 확인·철회가 되살아나지 않는다). 새 의무 번호가 현재 장부의 다른 의무와 겹치면 다음 번호로 다시 매기고 `renumbered`로 보고한다. 닫힘 변경·예외 승인 기록·그 밖의 변경은 적용하지 않고 결과의 `notApplied`(적용하지 않은 변경)와 `redo`(다시 할 명령 — 예: `living confirm ob-002 …`, 정상 명령이 현재 대상·체크포인트·증거를 다시 검사한다)로 보인다. 살린 의무는 열림으로 시작하고 이력에 `adopted`(누가·증거·의도 id)가 붙는다. **`--discard`** = 의도를 버린다(장부는 그대로). 둘 다 증거·확인자 필수이며 결정(누가·언제·증거·선택·적용/제외 변경 목록·번호 재매김)을 장부 `intentDecisions`와 쓰기 기록(`resolve-intent:<선택>` 의도 항목의 `decision`·`resolves`)에 남기고 HANDOFF(`끊긴 쓰기 결정 n건`)·`doctor`·조회에 보인다. 결정 뒤 재개방을 다시 계산한다. 결정 쓰기도 2단계 기록을 거치므로 도중에 끊겨도 다시 결정할 수 있다(끊긴 결정 흔적은 건너뛰고 원래 의도로 비교).
- **장부 손상 → 복원** `living obligations restore --confirmed-by <이름> --evidence "<메모>"`: 손상일 때만. 쓰기 기록의 마지막 완료 내용으로 장부를 되돌리고(그 뒤의 끝나지 않은 의도는 무효), 손상된 장부는 `.living/obligations-damaged/`로 옮기며, 장부 `restores`(누가·언제·왜·손상 사유·되돌린 장부의 봉인·파일 해시·복원한 봉인)와 쓰기 기록(`action: restore`)에 남긴 뒤 재개방을 다시 계산한다. 복원 전에는 장부를 바꾸는 명령·확인이 중단(종료 2)되고 최종 빌드는 거부된다. 단순 재봉인은 없다(빠진 의무를 굳히므로).
- **유실 → 재조사**: 쓰기 기록까지 신뢰할 수 없으면(없음·읽을 수 없는 줄·마지막 완료에 맞는 의도 없음·마지막 완료 봉인 ≠ 기록된 내용, 또는 이전 형식 기록이라 복원할 내용이 없음) 상태 "유실"(`lost`). 장부·기록이 모두 없을 때는 프로젝트 기록의 장부 도입 시각으로 판정한다(없으면 "불명"). 유실 동안 최종 빌드 거부·미리보기용 경고·확인 거부·새 의무 거부, `obligations start` 거부. `living obligations resurvey`(읽기 전용)는 처리할 단위 — 퍼블 종류마다 현재 화면 전부(기획·퍼블 입력의 구성물 키에서) + 화면 없이 선언된 과거 결과가 있으면 "퍼블 종류 공통"(`--screen '*'`) — 와 단위별 후보(`.living/active|history|released/{id}/`의 열린 선언과 체크포인트 기록의 선언에서 모은 과거 "확인할 결과", 같은 결과는 하나로, 후보 id `c-…`는 내용 해시)를 보인다. 처리 `--screen <화면|*> (--candidate <c-…,…> | --register "<문장>" … | --none) --confirmed-by --evidence`는 한 단위씩(일괄 처리 없음): 재등록한 의무는 **열림**으로 시작하고(과거 확인을 되살리지 않는다, 번호는 과거 번호 다음부터), "없음"도 확인자·증거와 함께 기록한다. 첫 처리는 남은 장부·기록을 `.living/obligations-lost/{시각}/`로 옮기고 재조사 장부(`lost`)를 만든다. 모든 단위가 처리되면 `started`. 후보로 고른 의무의 대상 섹션은 그 출처 작업 범위, 새 문장은 두 섹션.
- **이전 형식 쓰기 기록**(앞 브리프 — 봉인만): 예전 규칙(장부 봉인 = 마지막 또는 바로 앞 봉인)으로 읽고, 잠금 안의 첫 접근(쓰기·업그레이드·재초기화)에서 지금 장부 내용 전체를 의도(`migrate-journal`)·완료로 한 번 덧붙여 옮긴다(이전 줄은 남는다). 그 뒤로는 2단계 규칙만 쓴다. 옮기기 전에 장부가 기록과 맞지 않으면 복원할 내용이 없으므로 유실이다.
- **알려진 한계**: 탐지이지 방지가 아니다 — 장부·쓰기 기록·프로젝트 기록(`.living/project.json`)을 **함께 같은 과거 사본으로** 되돌리면(폴더 전체 백업 복원 등) 이 파일들만으로는 알아낼 수 없다. **장부·쓰기 기록·프로젝트 기록을 함께** 되돌린 경우는 위 한계 그대로다. (앞 구현의 한계였던 "교체 뒤 끊김 + 장부만 직전 사본으로 되돌림"은 판정 보류로 사람이 결정하게 해 새 의무가 조용히 사라지지 않는다.) 장부 파일이 없는 첫 쓰기의 끊김은 의무가 든 의도면 판정 보류, 의무가 없으면 일어나지 않은 쓰기(위 "장부 파일이 없는 첫 쓰기 의도").
- **쓰기 기록 크기**: 쓸 때마다 장부 전체를 쌓는다 — 의무 1건 ≈ 2.5KB(확인 지문 12키·이력 4건 기준), 의무 100건 장부 ≈ 250KB, 의무 100건·쓰기 500회면 쓰기 기록 ≈ 60~110MB(의무가 고르게 늘면 약 60MB, 처음 100회에 다 생기면 약 110MB), 읽기 판정(끝에서부터 마지막 완료까지) ≈ 0.2초(124MB, Apple Silicon). 압축·정리 규칙은 열린 질문(구현하지 않았다).
- **검사 없이 장부를 바꾸는 경로 없음**: 장부 쓰기(`obligations.save`)는 이 프로세스가 프로젝트 잠금을 쥐고 있어야 쓴다(`assertLocked`). 장부를 바꾸는 명령은 역할 표(`lib/commands.js` `LIVING_COMMANDS`, `obligations: true`)의 `write` — `work plan`·`checkpoint`·`confirm`·`obligations start|restore|resolve-intent|resurvey`(관문 `mutate` — `resurvey`는 `--screen` 없이 부르면 읽기 전용 조회), `init`·`upgrade`(`withInstallLock`), 빌드(관문 세션). `test/obligations.test.js`가 잠금 밖 쓰기 중단·장부 파일을 쓰는 코드가 `lib/obligations.js`뿐·`--expect` 없는 명령 중단을 고정한다.

## 4E. 반영 큐와 반영 항목(§4-12·§3-4-5 "항목 종류와 지문 버전"·§4-8 "빌드별 화면 소스 지문", 2026-10-12)

확정 댓글이 요구한 수정(반영 항목)을 확인 의무와 **같은 장부 파일**(`.living/obligations.json`의 `reflections`, 공개 번호 `rf-nnn` — 큐의 `queueItemId`로도 찾는다)에 담는다. 같은 2단계 쓰기 기록·손상/유실/판정 보류·손 편집 탐지를 쓰고, 생성·닫힘·차단 규칙은 따로다(`lib/reflections.js`). 끊긴 쓰기의 반영 항목 변경은 판정 보류의 "열림 변경만 살리기"에서도 살리지 않는다 — 큐를 다시 접수하면 같은 내용은 "이미 등록됨"이다.

- **라우팅**(`parseQueue`): 대상 섹션은 `originVersionId`가 가리키는 **댓글이 달린 문서**로 정한다 — 버전 id 형식 `spec-{버전}`(기획서) / `{퍼블 종류}-3-{퍼블 종류 버전}`(리뷰 문서). 정책(`needsPolicyUpdate`) → 기획(2), 소스(`needsSourceUpdate`) → 그 문서의 화면을 가진 섹션. 둘 다 true면 거부(큐에서 나눠야 한다). 형식이 다른 버전 id(문서 종류를 알 수 없음), `originRoom`과 문서 종류 불일치, `targetRoom`·`targetBaseVersionId`가 라우팅과 다르면 접수 거부.
- **접수** `queue accept`(관문·잠금, 작업 등록 불필요): 형식·라우팅 → 항목마다 판정 → **새 항목 전부를 한 번의 장부 쓰기로** 등록(큐 원문·앵커·needs…·대상 섹션·`commentId`·판정·접수 시각·접수자·큐 파일 해시). 같은 `queueItemId`·같은 내용(퍼블 종류·댓글·앵커·원문·needs…·대상 섹션) → "이미 등록됨", 다른 내용 → 접수 전체 거부(차이 표시). 장부가 손상·판정 보류(종료 2)·유실·불명(종료 1)이면 거부. 앵커 없음 항목도 등록한다(처리하지 않고 재요청 → 철회).
- **오래된 큐 판정**(`judgeItem`, `queue check`는 읽기 전용으로 같은 함수): ⓐ 큐 revision 이후 로그 이벤트가 앵커(화면·상태·오버레이·마커)를 `delete`하거나 현재 레지스트리에 없음 → 앵커 없음 ⓑ `relabel`·`change` → 확인 필요 ⓒ 기준 버전(`targetBaseVersionId`)의 화면 소스 지문 ≠ 현재 → 확인 필요(바뀐 부분 키 목록, 히스토리 포함 — 비교는 그대로) ⓓ 근거 없음(기준 버전의 발행 기록이 없음·지문 기록 전 빌드·같은 버전 기록끼리 지문이 다름·큐 revision > 로그 길이·같은 revision에 hash 다름·로그를 읽을 수 없음) → 확인 필요 ⓔ 그 밖 → 진행 가능. 강제 적용은 없다.
- **빌드별 화면 소스 지문**(`sources.screenSources`): 모든 빌드(미리보기용·임시 포함)가 발행 의도 기록(`.living/publish.journal.jsonl` — 봉인 사슬)에 `sources`(`living-sources/1` — 화면별 `{'2': 기획 부분 지문, '3': 퍼블 부분 지문}`, 섹션 공통 부분 `assets`)와 `room2Version`을 싣는다. 값은 빌드가 대조한 체크포인트 스냅숏에서. 판정은 **완료 기록이 있는** 빌드만 기준으로 쓴다(섹션 3 = 퍼블 종류 버전, 섹션 2 = `--room2-version`). 조회 경로 검증: 장부의 예외 승인 기록은 빌드 입력 전체 해시뿐이라 화면별로 쓸 수 없고, `.living/history/` 체크포인트 기록은 화면별 구성물 지문이 있지만 버전과 직접 이어지지 않는다(HANDOFF의 체크포인트 id로만) — 쓰지 않는다. HANDOFF만으로 원문을 복원할 수 없다.
- **부분 키**(`lib/sources.js`): 구성물 키(`article`·`page`·`map`·`channel-assets`), 파일 키(`{item}|file|{경로}` — 페이지가 쓰는 공통 자원), 디스크립션 절별 키(`{item}|desc.screen|desc.policy|desc.cases|desc.history|desc.marker.{번호}|{화면}` — 스냅숏의 보조 기록 `parts`, 흐름 A·B 공통). 절별 지문은 **입력 대조에 쓰지 않는다**(체크포인트·빌드 입력 지문은 그대로 — 히스토리 수정도 작업 변경이다).
- **상태**: 대기 → (`work plan … --queue-item`으로 선언한 작업의 체크포인트에서 대상 섹션·앵커 화면이 기준(직전 체크포인트 또는 기준선) 대비 실제로 바뀜 — 기획은 히스토리만의 변경을 빼고, 퍼블은 페이지·map·그 페이지가 쓰는 공통 자원, 검증기 통과) 확인 대기 → (사람의 반영 확인 — 해결 내용·근거·확인 대상, 체크포인트로 점검된 상태에서만, 같은 화면의 다른 열린 선언 없음) 반영됨 → (확인 대상 지문 변경 — 조회·체크포인트·빌드 때 다시 계산, 잠금 안 쓰기가 기록) 재확인 필요. 철회(`queue withdraw` — 사유·확인자, 닫힘), 이번 버전 범위 제외(`queue defer` — 승인자·사유·버전, 그 버전만, 항목은 열림). 처음 들어간 최종 빌드 버전(`firstFinal`)은 최종 발행 뒤 기록한다.
- **선언 연결** `--queue-item`: `--change` 필요, 항목이 있고 열려 있으며(앵커 없음·철회·반영됨 거부), 대상 섹션이 작업 범위 안, 앵커 화면이 이번 선언의 화면 안. 선언(`plan.json` `queueItems`)과 장부 이력(`linked`)에 남는다.
- **반영 확인**: 체크포인트 `--resolve <rf-…> --resolution … --resolve-evidence … [--scope …]`(묶음 여러 개 — 해결 내용·근거가 빈 묶음은 확인 대기로 남고 `queue.left`에 보인다. **반영 근거는 `--resolve-evidence`로만 받는다**(2026-10-14) — `--resolve` 뒤의 `--evidence`·`queue resolve`의 `--evidence`는 거부하고 바꿀 인자를 안내한다, 확인 의무 `--confirm`의 `--evidence`는 첫 `--resolve` 앞에 그대로)는 **그 선언에 연결된 항목만**, 지금 만드는 체크포인트 스냅숏 기준. `queue resolve`는 그 항목을 덮은 마지막 체크포인트 기준(확인 대상의 구성물·파일 지문이 같아야 한다).
- **확인 대상**: 기본값 — 정책: `{화면}:marker:N`·`info`·`policy`·`cases` / 기획 소스(디자인 전 와이어프레임): `article`·`marker:N` / 퍼블: `{화면}:page`(page·map·그 페이지가 쓰는 공통 자원 — 페이지 단위) / 마커 없는 댓글: `{화면}:screen`(article + 디스크립션 전부, 히스토리 제외). `--scope`로 더하기만(`marker:N`·`info`·`policy`·`cases`·`article`·`screen`·`screen:<같은 퍼블 종류 화면>`·`assets`), `-…`(좁히기)·`history` 거부. 지문은 v2(히스토리 제외).
- **지문 버전**(확인 의무와 반영 항목): 확인 기록에 `fpVersion` — 버전 없음 = v1(구성물 지문, 히스토리 포함 — 과거 근거를 재해석하지 않는다), 새 확인 = v2(디스크립션 절별, 히스토리 제외). 바뀐 대상은 구성물 키로 보이고 v2의 절별 차이는 `detail`. 알 수 없는 버전 → 판정 불가(열림으로 보이되 장부에 쓰지 않음, 최종 빌드 거부, 예외 승인 대상 아님).
- **빌드**: 최종 퍼블리싱 파일은 빌드 종류의 반영 항목 중 대기·확인 대기·재확인 필요(그 버전 범위 제외는 통과)나 같은 `commentId` 묶음 중 닫히지 않은 것(짝 항목 — 다른 퍼블 종류 포함)이 있으면 거부, 예외 승인으로 넘기지 못한다. 미리보기용·임시 인계본은 경고·목록. 발행 직전 장부 재검사(`verifyBuild`)에도 들어간다. HANDOFF "7. 체크포인트"에 반영 항목 절(반영됨 — 해결 내용·근거·확인자·확인 대상·처음 들어간 최종 버전, 이 버전 범위 제외 — 승인자·사유·버전, 철회 — 사유, 열림, 짝 상태).

## 5. `.living/` 기록 형식

`.living/project.json`(만드는 것은 `living init`, 테스트는 `lib/fixture.js`의 `initProject`). 초기화가 만든 기록에는 아래에 더해 `versions`(하네스·도구 9·스킬 3(원본 해시)·템플릿·계약 해시), `commandPath`(`.living/bin/living`), `base`(기본 층 규칙 복제본의 출처 경로·확인 날짜·복제 당시 원본 해시), `install`(nonce·모드·설치자 경로·버전·설정·항목별 예정 해시 `intent`·충돌·바인딩 읽기 검증 결과)이 있다:

```json
{
  "schema": 1,
  "state": "ready",
  "versions": { "harness": "1.0", "tools": { "binding": "1.0.0" }, "skills": { "lv-spec": { "version": "1.0", "original": "living-spec" } } },
  "compat": { "expect": ["1.0"] },
  "flow": "A",
  "binding": "binding",
  "channels": [
    { "name": "front", "prefixes": ["SVC-WB"], "publish": "front", "plan": "spec.html" }
  ]
}
```

- `state`: `installing` | `ready`. `compat.expect`: 이 프로젝트가 받아들이는 스킬 기대 버전 목록.
- `obligations.introducedAt`(선택): 확인 의무 장부를 처음 쓴 시각 — 장부를 쓰는 명령이 한 번 남긴다(4D 유실·불명 판정).
- `flow`: `A`(기획 우선) | `B`(퍼블 우선). `binding`·`channels[].publish`·`channels[].plan`은 프로젝트 폴더 기준 상대 경로(`plan`은 흐름 A 기획서 파일 또는 흐름 B 기획섹션 폴더, 없을 수 있다).
- **관리 영역** = `.living/` · `.sync-backup/` · `binding` · 기획서(`plan`)·각 퍼블 종류의 폴더(`publish.{종류}.dir`).

## 6. 보장 범위

- 관문이 보는 것은 **도구를 거치는 변경**이다. 관리 영역을 손이나 다른 프로그램으로 직접 편집하는 것은 보지 못한다 — "관리 영역 편집은 스킬(작업 등록)을 통해서만"은 규칙이며 관문이 강제하지 못한다.
- 버전 검사는 변경 명령에서 기대 버전의 누락·불일치를 중단하는 호환성 검사다. 잘못 선택된 옛 스킬이 명령을 부르지 않으면 검사도 없다.
- 링크 검사는 명령 시작 시점과 등록 직전의 상태다. 실행 도중 링크가 끼워지는 경우는 막지 못한다(파일 시스템 권한의 영역).
- 잠금·등록은 한 머신 안에서만 유효하다(pid 생존 판정이 같은 호스트에서만 된다). 전원 차단은 다루지 않는다.
- 명령이 강제 종료되면 실행 등록이 죽은 pid로 남고, 같은 범위의 다음 명령은 사람이 `work inspect` → `work release --seen`으로 정리할 때까지 거부된다(자동 회수 없음 — 의도된 동작).
- 토큰 비노출은 인증이 아니다 — 토큰은 `work start` 출력과 `--work` 인자(프로세스 목록)에 나타난다.
- 범위·내용 대조의 보장 범위는 4A절, 체크포인트의 남는 창은 4B절.
- 체크포인트는 구성물의 존재·형식·변경 여부까지만 자동으로 확인한다 — 기획적 완성도는 작업자 책임이다.

## 7. 테스트

```sh
npm test    # test/gate.test.js(관문) · test/work.test.js(잠금·등록) · test/fix.test.js·fix2.test.js(토큰 비노출·inspect/release·범위 재판정·읽기 시점 대조·출력 예약)
            # · test/checkpoint.test.js(work plan·체크포인트·빌드/반영 연동·미검증 — 실제 검증기) · test/init.test.js(초기화·재실행·복구·업그레이드)
            # · test/obligations.test.js(확인 의무 장부 — D-01 재현 경로·확인 조건·재개방·예외 승인·종류 모호·불명 장부·손 편집·관문 경로)
            # · test/obligations-fix.test.js(대상 섹션·명시적 두 섹션·되돌림/바꿔치기 탐지·끊김 복구·복원·유실 재조사·증거 필수·재초기화·이전 형식 기록)
            # · test/queue.test.js(반영 큐 — 라우팅·접수·오래된 큐 판정·빌드별 지문·확인 대기/반영됨·확인 대상·재확인·범위 제외·철회·짝 항목·지문 버전·--prev 복사본)
            # — 실제 별도 프로세스와 장벽
```

각 도구의 e2e는 임시 폴더에 `initProject`로 `.living/` 기록을 만들고 **퍼블 종류를 픽스처가 직접 선언**(`TEST_PUBLISH` 또는 `{ plan, publish: { front: { dir, prefixes } } }`)한 뒤, 실행 파일을 `--expect`를 붙여(도구별 `test/bin-expect.js`) 불러 **관문을 그대로 통과**한다. `lib/fixture.js`의 래퍼(`runBinWithExpect`)는 `--expect`(와 테스트가 준 `--work`)를 붙이는 일만 한다 — 기록에 없는 퍼블 종류는 자동으로 추가되지 않고 관문이 중단시킨다(`tools/living/test/fix.test.js`와 `tools/sync-subst/test/basic.test.js`가 실제 실행 파일로 확인).
`binding apply <op>`·`pub-build <퍼블 폴더>`을 부르는 도구 e2e는 **테스트가 명시적으로** 부르는 검증 생략 도우미 `tools/living/test/support.js`의 `withFixtureCheckpoint`(**테스트 전용** — 제품 `lib/`에는 확인을 건너뛰는 경로가 없다)로 그 명령의 범위에 짧은 작업을 등록하고 생략 체크포인트 기록(`fixture: true`)을 만든 뒤 `--work`를 붙인다(스위트의 `bindApply`·`runBuildFx` 같은 이름 있는 도우미가 부른다 — 래퍼 `test/bin-expect.js`는 `--expect`·`--work`만 붙이고 자동 처리하지 않는다). 기획 입력(`--desc`)의 체크포인트 해시는 **기획서**(`spec-verify export`/`desc-verify export`)의 결과이며, 원본이 없거나 export가 실패하면 도우미가 던진다 — 시험이 `--desc` JSON 내용을 만든 경우에만 `craftedDesc: true`를 명시한다(원본 대조 없음).

**생략 체크포인트를 쓰는 테스트가 검증하지 않는 것**: ① 체크포인트 생성 시의 선언 확인 — 선언 구성물이 실제로 바뀌었는지·선언 밖 변경이 없는지·필수 구성물 존재 ② 체크포인트 생성 시 검증기(spec-verify·desc-verify·pub-verify) 통과 ③ 승인 화면 집합 ⊆ 선언 화면(도우미는 manifest에서 그대로 가져온다). **그대로 검증하는 것**: 관문 진입, 빌드 시작·공개 직전 입력 동일성, 반영 중 대조 ①②③, 기획 입력 대조(원본 export 기준), 각 도구 자체의 검증.

**실제 절차를 맡는 테스트**(`living work start`·`work plan`·`checkpoint`(실제 검증기)·`apply`/`build`): `tools/living/test/checkpoint.test.js`·`checkpoint-fix.test.js`·`fix2.test.js`와 `examples/init/dryrun.js`, 그리고 스위트별 대표 경로 — `tools/pub-build/test/real-path.test.js`(ⓐ 흐름 A `--desc`, ⓑ 흐름 B `--desc-dir`, 각각 체크포인트 뒤 입력 변조 거부), `spec-verify/test/real-path.test.js`·`desc-verify/test/real-path.test.js`(섹션 2 `apply`, 변조 → apply ① 거부), `sync-subst/test/real-path.test.js`(치환 → 반영), `sync-diff/test/real-path.test.js`(섹션 3 반영 한 단계). 산출물 없는 binding·pub-common·pub-verify 테스트는 생략 도우미를 명시 호출하는 방식으로 유지한다. 샘플을 복사하는 픽스처(`sync-diff/test/fixture.js`)는 `.living/tools`·`.living/skills`·`.living/backups`를 빼고 복사한다(테스트는 소스 도구를 쓰고 관문은 기록만 읽는다).

테스트 전용 환경변수(검사를 생략하지 않는다): `LIVING_TEST_BARRIER=<지점>@<폴더>`(그 지점에서 `go` 파일을 기다린다), `LIVING_TEST_KILL=<지점>`(그 지점에서 SIGKILL), `LIVING_TEST_HOLD_LOG=<파일>`(잠금 획득·해제 기록), `LIVING_TEST_LINK_FAIL`(`link` 실패 흉내), `LIVING_TEST_FAIL=<지점>`(해제 로그 쓰기 실패 — `release:intent-log`·`release:complete-log`). 지점: `gate:after-precheck`, `gate:registered`, `gate:before-finish`, `install:locked`, `work:locked`, `lock:before-link`, `lock:after-link`, `lock:acquired`, `lock:waiting`, `unlock:after-read`, `release:after-intent`, `release:after-rename`, `checkpoint:after-verify`(체크포인트 검증기 실행 뒤·스냅숏 재확인 전), `checkpoint:build-started`(빌드 시작 대조 통과 직후), `checkpoint:②:<섹션>`(반영 ② 대조 직전). 바인딩 쪽 `BINDING_TEST_LOCK_WAITING=<파일>`은 `registry.lock`을 기다리기 시작했음을 알리는 신호뿐이다.

**발행 기록·전달 확인(2026-10-13)**: `living handoff verify <내보내기 폴더 | 퍼블리싱 파일 폴더>`(읽기 전용 — 2026-10-25부터 내보내기 폴더 `out/{종류}_v{버전}/`를 주면 안의 퍼블리싱 파일 폴더를 판정, 이전 배치(`out/` 바로 아래 나란히)도 그대로) — 판정(정상 발행본 / 미완성 발행 / 확인 필요 / 기록 이전 발행본)과 "전달 가능"(정상 발행본 + 디스크립션 최종본일 때만). `living doctor`는 `publish`(기록 문제·미완성 발행·정리 필요)를 보이고 남은 파일의 크기·정리 대상·복구 순서(안내된 수동 절차 — 지우지 않고 `.recovered-*` 폴더로 옮김)를 낸다. 발행 단계 시험 지점: `publish:after-intent`·`before-backup:<kind>`·`before-move:<kind>`·`before-hash-check`·`before-commit`·`after-commit`·`cleanup`(`LIVING_TEST_KILL`·`LIVING_TEST_BARRIER`·`LIVING_TEST_FAIL`). 시험: `test/publish-safety.test.js`.

**반영 큐 후속(계약 §4-12, 2026-10-14, `queue-rules-fix`)**: ① **같은 큐의 기준** — `queue accept|check`는 같은 `queueItemId`의 기존 항목(철회된 것 포함, 상태 무관)과 내용(`contentOf`)에 더해 접수 때 저장한 큐 정보(`originVersionId`·`targetBaseVersionId`·`bindingRegistryRevision`·`bindingRegistryHash`)까지 같을 때만 "이미 등록됨"이다. 저장된 큐 정보가 없는 항목과 ID가 같으면 같은 큐로 추정하지 않고 충돌로 거부하며, 충돌 메시지는 다른 필드·값과 "같은 queueItemId는 철회 후에도 다시 쓸 수 없다. 기준이 바뀐 요청은 새 queueItemId로 발행받아야 한다."를 보인다(`contentOf`에 필드를 더하지 않아 이전 장부 변환이 없다). ② **오래된 큐 ⓒ의 히스토리 제외** — 기준·현재 기록이 모두 절별로 분리돼 있을 때(`…|desc.history|…` 키가 둘 다 있음)만 히스토리를 빼고 비교한다(`lib/sources.js` `diffBase`); 한쪽이라도 통합 지문(`…|desc|…`)이면 그대로 비교해 다르면 "확인 필요". 빌드별 지문 기록 형식은 그대로. ③ **`doctor` 경고**(`warnings` 필드 — 막지 않는다): 연결된 반영 항목이 있는 작업의 기준선에 `parts` 키가 없으면(이 기준 도입 전에 시작한 작업) "작업을 끝내고(work end) 다시 시작하라", 디자인 이후 표시 누락(`lib/designed.js` — 같은 화면 ID이고 퍼블 종류 대응표에 페이지 파일이 있는데 기획서 `article`에 `data-spec-designed`가 없는 화면만; 대응을 확인할 수 없는 화면·흐름 B는 세지 않는다). 같은 경고를 빌드(`pub-build`, 관문 세션)도 `warnings`에 낸다. 시험: `test/queue-fix.test.js`.

**GitHub 동기화 준비(계약 §3-2-1, 2026-10-15 `git-sync-ready`)**:
- **`.gitignore` 하네스 관리 구간**: `living init`이 프로젝트 루트 `.gitignore`에 `# living:start … # living:end` 구간을 만든다(정책 파일 구간과 같은 방식 — 구간 밖 사용자 줄은 건드리지 않고, 재초기화는 같으면 그대로 두며, `living upgrade`는 구간이 없으면 추가한다). 구간은 **저장소에 넣지 않을 것**만 적는다: `.living/active/`(작업 등록·토큰 해시)·`project.lock`·`released/`·`work-release.log`·`backups/`(업그레이드 백업), `binding/registry.lock`, `.sync-backup/`·`.sync-work/`, 발행·설치 중 임시물(`**/.tmp-*`·`**/.bak-*`·`**/.recovered-*`·`*.tmp-*`), `.DS_Store`. 마지막 두 줄(`!/.living/tools/**/node_modules/`)은 사용자 `node_modules` 규칙이 설치된 도구 사본의 의존성을 가리지 않게 한다. 그 밖의 하네스 기록은 전부 저장소에 들어간다 — 포함/제외 표는 `.codex/TASKS/2026-10-15-git-sync-ready.md` 완료 보고. 출력 폴더(`out/`·`dist/` 등 사용자가 `--out`으로 정한 이름)는 이름을 모르므로 통째로 무시하지 않고 임시물 패턴만 뺀다 — 다음 빌드가 `--prev`로 마지막 최종 퍼블리싱 파일(과 옆 사본)을 읽어야 해서다.
- **`binding/pending/.gitkeep`**: Git은 빈 폴더를 저장하지 않아 클론 쪽에 `binding/pending/`이 없으면 바인딩 도구가 "초기화되지 않았다"로 멈춘다 — 설치 불변 항목으로 빈 표식 파일을 둔다(바인딩 도구는 `*.json`만 읽는다). `living upgrade`가 이전 프로젝트에도 만든다.
- **`living doctor --handover`**(읽기 전용): 넘길 수 없는 상태를 항목별 이유·해소 명령으로 보인다 — 열린 작업 등록(`open-work`)·진행 중 바인딩 manifest(`pending-manifest`)·보류 치환(`pending-substitution`)·잠금(`lock`)·장부 판정 보류/손상/유실(`ledger`)·미완성 발행(`incomplete-publish`)·`.gitignore`에 걸린 필수 파일(`ignored-required`, `git check-ignore`)·커밋되지 않은 변경(`uncommitted-harness`·`uncommitted-other`)·푸시되지 않은 커밋(`unpushed`). Git이 없거나 Git 작업 트리가 아니면 Git 항목만 건너뛴다(`skipped`). 이 점검은 **이 PC의 기록과 상태만** 본다 — 상대가 pull했는지, 동시 작업이 없었는지, 병합으로 동료의 작업이 사라지지 않았는지는 증명하지 못한다(출력 `handover.note`).
- **경로 독립성**: 발행 기록(`publish.journal.jsonl`)의 출력 위치는 프로젝트 안이면 프로젝트 기준 상대 경로로 남는다(이전에는 절대 경로 — 다른 위치에서 읽으면 어긋났다). `.living/project.json`의 `install.installer.path`(설치한 PC의 제품 저장소 경로)는 기록만 하는 값이며, 다른 PC에서 없어도 `doctor` 문제가 아니다 — 복구 명령 안내는 이 PC의 설치기로 대체하고 `doctor`가 노트로 알린다. `base.source`(`~/.codex/…`)는 원래 접근 불가를 "비교 불가"로 보인다.
- **`doctor` 바인딩 기록 검증**: 로그 유효성(해시 사슬·순번)과 `registry.json` = 로그 재생 결과를 `doctor`가 확인한다(`out.binding`). 병합으로 줄이 섞이거나 어긋나면 여기서 잡힌다.
- **동시 작업 병합의 탐지 범위**(시험 `test/git-sync.test.js`, 같은 커밋에서 두 clone이 각자 확인 의무·바인딩 이벤트를 만든 뒤 병합): 줄 합치기(union)는 장부 JSON 파손(`damaged`)·`registry.json` 파손으로, jsonl만 줄 합치고 JSON은 한쪽 선택한 부분 병합은 `registry.json ≠ 로그 재생`으로 `doctor`가 거부한다. **한쪽 파일을 통째로(`ours`/`theirs`) 고르거나 충돌 조각마다 한쪽을 고르는(`-X theirs`) 병합은 유효한 기록이라 탐지되지 않고, 고르지 않은 쪽의 확인 의무·바인딩 이벤트가 조용히 사라진다** — 운영 규칙(한 번에 한 명·넘기기 점검)으로 관리한다.

**내보내기 형식 추가와 지문 · 도구 갱신 전환(계약 §3-4-5, 2026-10-15 `viewer-remaining-fix`)**:
- **해시 사용처 조사(흐름 A 내보내기)**: ① `snapshot.js` `specComponents`의 화면별 `desc` 구성물 지문 — 확인 근거(v1, 선언 이행·변경 판정) → **두 키 제외**(`fingerprintScreen`) ② 같은 곳의 절별 지문(`screenParts` → v2·큐 ⓒ·반영 항목 확인 대상·빌드별 소스 지문의 `desc.*` 키) — 확인 근거 → **두 키 제외** ③ `sources.js`(빌드별 화면 소스 지문, 발행 기록 `sources`) — ①②에서 파생 → 자동 ④ `snapshot.js` `exportHash` → 체크포인트 `exports` ↔ `checkBuildInput`의 `--desc` 대조 — **파일 동일성** → 두 키 **포함**(변경 없음, 실패 안내에 도구 갱신 문구 추가) ⑤ `checkpoint.js` `recordBuild`의 빌드 입력 지문(예외 승인 기록의 `exports` 해시) — 기록 값(비교에 쓰지 않음) → 그대로 ⑥ `obligations.js` 장부 봉인·`publication.js` 발행 기록 봉인 — 내보내기와 무관. 그 밖의 `exportDesc` 사용: `pub-build`(리뷰 문서·옆 사본 — 파일 바이트)와 흐름 B(`desc-verify`, 지금 그대로 `screen` 지문에 이름이 들어간다).
- **도구 갱신 뒤 체크포인트**: 갱신 전에 만든 체크포인트로 새 내보내기를 빌드하면 파일 동일성 대조가 실패한다(정상) — 오류가 "도구 갱신으로 내보내기 형식이 바뀌었을 수 있다 — `work end`로 끝내고 새 작업에서 체크포인트를 다시 만든다"를 함께 안내한다. `living upgrade`는 **열린 작업 등록이 있으면 거부**하므로(작업이 선언을 가졌든 아니든) 순서는 `work end` → `upgrade` → `work start` → (선언·편집) → `checkpoint` → `build`다. 열린 선언이 있던 작업도 `work end`로 끝낼 수 있고, 선언한 변경은 파일에 남아 새 작업의 기준선이 된다. `upgrade` 성공 출력(`note`)에도 같은 안내가 나온다.
