# sync-diff — 동기화 현황·드리프트 대조 (읽기 전용)

> **호출**(2026-10-04, `living-init`): 이 도구는 통합 명령으로 부른다 — 프로젝트에서는 `.living/bin/living <도구> … --expect <하네스 버전>`(초기화가 놓는 프로젝트 고정 사본), 제품 저장소에서는 `node tools/living/bin/living.js <도구> …`. 아래 예의 `living`은 그 경로다. 변경 명령은 공통 관문을 거치며 `binding apply`·빌드는 작업 토큰(`--work`)과 체크포인트가 전제다(`tools/living/README.md`).

계약 `living-plan-design.md` §3-1(동기화 스킬)·§4B-5(재매핑 절차)·§4-7-8(`verify` 구조화 결과)의 결정적인 부분이다. 동기화 스킬(`living-sync`)이 이 도구의 출력을 읽는다.

**읽기 전용이다.** 바인딩 로그·레지스트리·`pending/`·산출물 어느 것도 쓰지 않는다(테스트가 전후 해시로 고정). **짝을 정하지 않는다**(제안은 스킬, 확정은 사람). **제목 대조를 하지 않는다**(섹션 검증기 `check --binding`의 몫). **활성 ID 맞바꿈은 탐지하지 않는다**(§4B-5 범위 밖 — 두 식별자가 서로 뒤바뀌면 양쪽 모두 `일치`).

다른 도구는 **CLI로만** 호출한다(`binding verify`·`pending`, `spec-verify ids`, `desc-verify ids`, `pub-verify ids`). 바인딩 모듈을 import하지 않는다.

## 명령

```
sync-diff status --binding <dir> [--scope <prefix,…>] [--format md|json] [--timeout <ms>]
sync-diff diff   --binding <dir> [--room2 <spec.html | .desc.md 폴더>] [--room3 <퍼블 폴더>]
                 [--scope <prefix,…>] [--format md|json] [--timeout <ms>]
```

### `status` — 현황

퍼블 종류(화면 ID 접두어)마다 두 대기 목록과 진행 중 작업을 보여 준다.

| 항목 | 출처 |
|---|---|
| **⑤ 대상** | `pending --room 2`의 `actorRoom: 3` — 퍼블리싱섹션이 발생시킨 변경의 기획섹션 미반영 |
| **⑥ 대상** | `pending --room 3`의 `actorRoom: 2` — 기획섹션이 발생시킨 변경의 퍼블리싱섹션 미반영 |
| 기획섹션 미완료 / 퍼블리싱섹션 미완료 | 각각 `actorRoom`이 자기 섹션인 자기 작업의 미완료(막지 않는다) |
| 진행 중 작업 | 전역 `verify`의 `pendingManifests` — **범위와 무관하게 모든 퍼블 종류의 빌드를 막는다**(§4-8) |

판정 줄: `최종 인계 가능(바인딩 기준)` 또는 `막힘 — ⑤ n건 · ⑥ m건 · 진행 중 작업 k건`. "바인딩 기준"은 산출물 검사(①~④)를 포함하지 않는다는 뜻이다. `--scope`가 없으면 레지스트리의 모든 접두어. 종료 코드는 성공이면 막힘 여부와 무관하게 0(보고용).

### `diff` — 드리프트 대조

레지스트리와 각 섹션 산출물의 실제 식별자(`ids` 명령의 `{screens, markers, states, overlays}`)를 대조해 식별자 `(screenId, kind, id)`마다 섹션별로 분류한다. `--room2`가 파일이면 `spec-verify ids`, 폴더(`.desc.md`, 흐름 B)면 `desc-verify ids`, `--room3`은 `pub-verify ids`. 둘 중 하나 이상 필요.

| 분류 | 조건 | 드리프트 |
|---|---|---|
| `일치` | 레지스트리 활성, 산출물에 있음 | 아니오 |
| `대기` | 활성, 산출물에 없음, 그 섹션 대기 목록에 그 식별자의 `issue`가 있음(`relabel`/`change`만 대기면 `누락`) | 아니오 |
| `대기(삭제)` | 결번(`deleted`) 또는 삭제된 화면의 식별자, 산출물에 있음, 그 섹션 대기에 그 식별자(화면 삭제면 그 화면)의 `delete`가 있음 | 아니오 |
| `누락` | 활성, 산출물에 없음, 대기 아님 | **예** |
| `결번 잔존` | 결번·삭제 화면, 산출물에 있음, 대기 아님 | **예** |
| `미등록` | 산출물에 있음, 레지스트리에 없음(화면이 미등록이면 그 하위도 전부) | **예** |

분류 표의 원본은 계약 §4B-5다. 결번이면서 산출물에도 없는 식별자는 정상이라 항목에 넣지 않는다. 그 섹션이 화면을 통째로 갖지 않으면 화면과 하위가 각각 `누락`(또는 `대기`)이다.

**재매핑 후보 묶음**: 섹션·화면·종류가 같은 `미등록` 목록과 (`누락` ∪ `대기`) 목록이 **둘 다** 비어 있지 않으면 묶음 하나(종류가 `screen`이면 화면이 없는 묶음). 각 항목에 레지스트리 `title`/`label`을 싣는다. 짝을 정하거나 순위를 매기지 않는다.

출력(md): 요약(섹션별 분류 개수) → 드리프트(화면별) → 대기(드리프트 아님) → 후보 묶음 → 범위 밖 → 진행 중 작업. JSON: `{ ok, revision, hash, scope, pendingManifests, sections: {"2"|"3": {counts, input}}, items: [{section, screenId, kind, id, class, registryTitle}], candidates: [{section, screenId, kind, unregistered, absent}], outOfScope }`. `items`에는 `일치`도 들어간다(스킬이 치환 후 재대조에 쓴다). md는 `일치`를 개수만 보인다.

종료 코드: 드리프트 없음 0 · 있음 1 · 오류 2.

## 무결성 선행과 일관성

1. **무결성**: 전역 `binding verify`의 구조화 결과(`integrity`·`pendingManifests`, `tools/binding/README.md`)를 먼저 읽는다. `integrity.ok`가 아니면 종료 2(`바인딩 무결성 실패 — 대조 불가`). 정상 진행 중 manifest는 오류가 아니다 — `status`는 차단 항목으로, `diff`는 결과의 `pendingManifests`로 싣는다(대조는 막지 않는다). `binding/pending/*.json`을 직접 읽지 않는다.
2. **레지스트리 대조**: `registry.json`을 읽어 revision·hash가 `verify` 결과와 같고, **본문을 정규화해 계산한 hash**(§4-7-4)도 같아야 한다. 어긋나면 종료 2(`읽는 사이 바인딩이 바뀌었다 — 재시도`), 없음·손상·필드 누락은 종료 2(`대조 불가`).
3. **대기 목록**: `binding pending --room 2|3 --format json --scope …`의 `revision`이 모두 같아야 한다(다르면 종료 2 `재시도`).

## 범위

- `--room3`이 있으면 퍼블 종류 `spec/structure.yml`의 `screenPrefixes`가 범위이며 `--scope`를 함께 주면 인자 오류(범위의 출처는 하나). 없으면 `--scope`.
- 레지스트리 접두어가 둘 이상인데 정할 수 없으면 종료 2(`범위 필요 — structure.yml screenPrefixes 또는 --scope`). 레지스트리에 화면이 없는 접두어는 종료 2.
- 범위 밖 산출물 식별자는 분류하지 않고 섹션별 개수(`outOfScope`)만 보인다. 문법 밖 화면 ID는 접두어가 없어 범위 안으로 두고 `미등록`으로 드러낸다.

## 자식 프로세스 판정 규칙

종료 코드만으로 판정하지 않는다 — 검증기·바인딩 모두 예외도 종료 1이다.

- **중단(종료 2)**: 신호 종료, 시간 초과(기본 60초, `--timeout <ms>`), stdout 비었음·JSON 파싱 실패, 필수 필드·자료형 불일치. 신호 종료·시간 초과는 **JSON이 있어도** 중단한다. 메시지에 명령·종료 코드/신호·stderr 요지를 싣는다.
- **허용**: 종료 0 + 정상 JSON. 종료 1은 계약상 결과 JSON을 내는 전역 `verify`에서만(필수 필드 `ok`·`failures`·`integrity`·`pendingManifests`·`revision`·`hash`가 자료형까지 맞고 불변식·종료 코드와 일치할 때).
- `ids`(세 검증기)·`binding pending`은 종료 0만 허용한다.
- 테스트 주입점(CLI 인자로 노출하지 않는다): `hooks.spawn(name, args, {timeout})`, `hooks.afterVerify`, `hooks.afterRegistryRead`.

## 테스트

`npm test` — 실제 바인딩 CLI와 실제 `ids` 명령으로 만든 픽스처(`examples/sample/` 복사본, pub-common 퍼블 종류 픽스처의 2퍼블 종류 공용 바인딩). 원본 샘플은 해시 비교로 무변경을 확인한다.
