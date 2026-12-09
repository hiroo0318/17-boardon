'use strict';

const fs = require('node:fs');
const { BindingError, ensureInitialized, readJson, parseRoomArg } = require('../util');
const logLib = require('../log');
const registryLib = require('../registry');
const manifestLib = require('../manifest');
const scopeLib = require('../scope');

const CHANGE_OPS = ['issue', 'relabel', 'delete', 'change'];

/**
 * 세 형태(§4-7-8, 2026-09-24).
 * - 빌드·버전 확정용(인자 없음): 로그·레지스트리 검증 + pending 잔존 시 실패.
 * - 빌드용 산출물 검증(`--room N --ids <ids.json>`, `--operation` 없음): 위 검증 + §4-8 4분류.
 *   ②·④의 대상은 apply된 이벤트만이다(현재 작업 집합 없음).
 * - apply용(`--room N --ids <ids.json> --operation <operationId>`): pending은 경고로만 보고하고,
 *   그 작업 manifest의 네 조건을 확인한 뒤 현재 작업 이벤트 집합까지 넣어 §4-8 4분류를 본다.
 * 채널 범위 `--scope <prefix,…>`(2026-09-28)는 산출물 검증 두 형태에만 붙는다. 전역 검증은 범위와 무관하고,
 * pending manifest 차단도 범위와 무관하게 전역이다(§4-8 정책).
 */
function run(paths, options = {}) {
  ensureInitialized(paths);
  const failures = [];
  const warnings = [];
  const forApply = !!options.ids && !!options.operation;
  if (options.room !== undefined && options.room !== null) parseRoomArg(options.room, '--room'); // 허용값 2|3만
  if (options.operation && !options.ids) {
    throw new BindingError('--operation은 apply용 검증(--room N --ids <ids.json> --operation <operationId>)에서만 씁니다.');
  }
  const scopeGiven = Object.prototype.hasOwnProperty.call(options, 'scope');
  const scope = scopeGiven ? scopeLib.parseScopeArg(options.scope) : null; // 문법 위반은 인자 오류
  if (scopeGiven && !options.ids) {
    throw new BindingError('--scope는 산출물 검증(--room N --ids <ids.json> [--operation <operationId>])에서만 씁니다 — 인자 없는 전역 검증은 범위와 무관합니다(§4-7-8).');
  }

  let events = [];
  try {
    events = logLib.readLog(paths.logFile).events;
  } catch (err) {
    if (!(err instanceof BindingError)) throw err;
    const result = { ok: false, failures: [err.message], warnings, revision: null };
    if (!options.ids) {
      // 전역 형태의 구조화 결과(§4-7-8, 2026-09-29): 로그를 읽지 못한 것은 무결성 실패다
      result.hash = null;
      result.integrity = { ok: false, failures: [err.message] };
      result.pendingManifests = describePending(paths, []);
    }
    return result;
  }

  const validated = logLib.validateEvents(events);
  failures.push(...validated.failures);
  warnings.push(...validated.warnings);
  const replayed = registryLib.build(events);

  if (!fs.existsSync(paths.registryFile)) {
    failures.push(`registry.json이 없습니다: ${paths.registryFile}`);
  } else {
    const onDisk = registryLib.readRegistry(paths.registryFile);
    if (onDisk.revision !== replayed.revision) {
      failures.push(`registry.json의 revision(${onDisk.revision})이 로그 재생 결과(${replayed.revision})와 다릅니다.`);
    }
    if (onDisk.hash !== replayed.hash) {
      failures.push(`registry.json의 hash가 로그 재생 결과와 다릅니다 (파일 ${onDisk.hash} / 재생 ${replayed.hash}).`);
    }
    const bodyHash = registryLib.hashOf(onDisk);
    if (bodyHash !== onDisk.hash) {
      failures.push(`registry.json 본문이 hash 필드와 어긋납니다 (본문 ${bodyHash} / 필드 ${onDisk.hash}) — 손으로 편집된 것으로 보입니다.`);
    } else if (bodyHash !== replayed.hash) {
      failures.push('registry.json 본문이 로그 재생 결과와 다릅니다. 로그가 원본이므로 commit 시 재생성됩니다.');
    }
  }
  const integrityFailures = failures.slice(); // 무결성 실패 = 로그 검증 + 레지스트리 대조 (진행 중 작업 줄은 아래에서 따로 붙는다)

  const pendingManifests = manifestLib.list(paths);
  const blockers = forApply ? warnings : failures;
  if (pendingManifests.length) {
    const described = pendingManifests.map((m) => {
      const status = manifestLib.deriveApplyStatus(m, events);
      const rooms = Object.keys(status);
      const applyPart = rooms.length ? `; apply ${rooms.map((r) => `${r}=${status[r]}`).join(',')}` : '';
      const compensatePart = m.compensates ? ` (compensates ${m.compensates})` : '';
      return `${m.operationId}(${m.phase}${applyPart})${compensatePart}`;
    });
    blockers.push(
      (forApply
        ? `진행 중인 작업 manifest ${pendingManifests.length}건(apply용 검증이라 차단하지 않음): `
        : `진행 중인 작업 manifest가 ${pendingManifests.length}건 남아 있어 빌드·버전 확정을 차단합니다: `) + described.join(', ')
    );
  }

  let operation;
  if (options.ids) {
    const filter = resolveScope(scope, replayed, failures);
    if (options.room === undefined || options.room === null) {
      failures.push('--ids를 쓰려면 --room(2 또는 3)이 필요합니다.');
    } else if (filter === false) {
      // 범위를 정할 수 없으면(미등록 접두어·다채널인데 --scope 없음) 4분류를 돌리지 않는다 — 사유는 이미 failures에
    } else if (!forApply) {
      failures.push(...checkArtifact(readJson(options.ids), events, replayed, parseRoomArg(options.room, '--room'), new Set(), filter));
    } else {
      const room = parseRoomArg(options.room, '--room');
      const current = currentOperation(paths, options.operation, room, events);
      failures.push(...current.failures);
      operation = { operationId: options.operation, room, events: current.eventIds };
      const outside = filter ? outOfScopeEvents(events, current.eventIds, filter) : [];
      failures.push(...outside);
      if (!current.failures.length && !outside.length) {
        failures.push(...checkArtifact(readJson(options.ids), events, replayed, room, new Set(current.eventIds), filter));
      }
    }
  }

  const result = { ok: failures.length === 0, failures, warnings, revision: replayed.revision, hash: replayed.hash };
  if (!options.ids) {
    // 전역 형태의 구조화 결과(§4-7-8, 2026-09-29). 불변식: ok === (integrity.ok && pendingManifests.length === 0),
    // failures = integrity.failures + 진행 중 작업 줄. 호출자는 종료 코드가 아니라 이 필드로 둘을 구분한다.
    result.integrity = { ok: integrityFailures.length === 0, failures: integrityFailures };
    result.pendingManifests = describePending(paths, pendingManifests);
  }
  if (scope) result.scope = scope;
  if (operation) result.operation = operation;
  return result;
}

/** 진행 중 작업 요약(구조화 결과) — `rooms`는 apply가 정의된 섹션, `screenIds`는 변경 이벤트의 화면(잠정 화면은 잠정 ID 그대로). */
function describePending(paths, list) {
  let manifests = list;
  if (!manifests.length) {
    try {
      manifests = manifestLib.list(paths);
    } catch (_) {
      manifests = [];
    }
  }
  return manifests.map((m) => {
    const screenIds = [];
    (m.events || []).forEach((e) => {
      if (e.op === 'apply') return;
      const screenId = e.kind === 'screen' ? e.id : e.screenId || e.screenRef;
      if (screenId && !screenIds.includes(String(screenId))) screenIds.push(String(screenId));
    });
    return {
      operationId: m.operationId,
      phase: m.phase,
      rooms: manifestLib.applyRooms(m).map(Number),
      screenIds
    };
  });
}

/**
 * 산출물 검증의 범위 결정(§4-7-8). 반환: 범위 필터 / null(단일 접두어 이하 레지스트리에서 범위 생략 — 현행) /
 * false(실패 — 사유를 failures에 넣었다).
 */
function resolveScope(scope, registry, failures) {
  if (scope) {
    const missing = scopeLib.unregisteredPrefixes(scope, registry);
    if (missing.length) {
      failures.push(scopeLib.unregisteredMessage(missing, registry));
      return false;
    }
    return { prefixes: scope, has: scopeLib.makeInScope(scope) };
  }
  const prefixes = scopeLib.registryPrefixes(registry);
  if (prefixes.length >= 2) {
    failures.push(
      `다채널 레지스트리(접두어 ${prefixes.join(', ')}) — 산출물 검증에는 \`--scope <prefix,…>\`가 필요합니다. ` +
        '범위 없이 로그 전체를 보면 다른 채널의 반영을 이 산출물의 누락으로 판정합니다(§4-7-8).'
    );
    return false;
  }
  return null;
}

/** apply용: 현재 작업 이벤트(이 섹션 apply가 참조하는 원본)의 화면이 범위 밖이면 건너뛰지 않고 실패(§4-7-8). */
function outOfScopeEvents(events, eventIds, filter) {
  const ids = new Set(eventIds);
  return events
    .filter((e) => ids.has(e.eventId) && !filter.has(scopeLib.screenOfEvent(e)))
    .map(
      (e) =>
        `현재 작업 이벤트가 범위 밖입니다: ${e.eventId}(${e.op} ${e.kind} \`${scopeLib.screenOfEvent(e)}${e.kind === 'screen' ? '' : `/${e.id}`}\`) — ` +
        `--scope ${filter.prefixes.join(',')}. 이 작업의 대상 채널 범위로 다시 검증하세요.`
    );
}

/**
 * apply용 검증의 manifest 네 조건(§4-7-8): 존재 / phase ∈ {registry_committed, source_applied} /
 * 요청 섹션의 apply 사전 정의 / 로그로 재계산한 그 섹션 applyStatus = pending.
 * 통과하면 현재 작업 이벤트 집합 = 그 섹션의 사전 정의 apply가 참조하는 원본 eventId(로그 순서).
 */
function currentOperation(paths, operationId, room, events) {
  const failures = [];
  const label = `--operation ${operationId}`;
  if (!manifestLib.exists(paths, operationId)) {
    return { failures: [`${label}: 작업 manifest가 없습니다 — 진행 중인 작업이 아니므로 apply용 검증을 할 수 없습니다.`], eventIds: [] };
  }
  const manifest = manifestLib.read(paths, operationId);
  if (manifest.phase !== 'registry_committed' && manifest.phase !== 'source_applied') {
    failures.push(`${label}: phase가 ${manifest.phase}입니다 — apply용 검증은 registry_committed·source_applied에서만 합니다.`);
  }
  const roomKey = String(room);
  if (!manifestLib.applyRooms(manifest).includes(roomKey)) {
    failures.push(`${label}: 이 작업은 ${room}번 섹션의 apply를 사전 정의하지 않았습니다.`);
  } else if (manifestLib.deriveApplyStatus(manifest, events)[roomKey] !== 'pending') {
    failures.push(`${label}: ${room}번 섹션은 이미 committed입니다 — 다시 검증할 apply가 없습니다.`);
  }
  if (failures.length) return { failures, eventIds: [] };

  const sources = new Set(
    manifest.events
      .filter((e) => e.op === 'apply' && String(e.actorRoom) === roomKey)
      .map((e) => e.payload && e.payload.sourceEventId)
  );
  const eventIds = events.filter((e) => CHANGE_OPS.includes(e.op) && sources.has(e.eventId)).map((e) => e.eventId);
  const missing = [...sources].filter((id) => !eventIds.includes(id));
  if (missing.length) {
    failures.push(`${label}: ${room}번 섹션 apply의 원본 ${missing.join(', ')}가 로그에 없습니다 — commit을 마치세요.`);
  }
  return { failures, eventIds };
}

/**
 * §4-8 식별자 ↔ 레지스트리 4분류. 판단 단위는 식별자가 아니라 이벤트다.
 * ②·④의 대상 = 이 섹션이 apply한 변경 이벤트 ∪ 현재 작업 이벤트 집합(`current`, apply 직전 검증).
 * 다른 작업의 미반영 번호는 같은 섹션 발급이라도 ③처럼 허용한다.
 * `scope`(선택, `{prefixes, has(screenId)}`): ① 산출물 식별자는 범위 안이어야 하고, ②~④는 범위 안 화면의
 * 이벤트만 본다 — 다른 채널의 반영 대기는 허용(§4-8 정책). 범위 안 화면이 산출물에 통째로 없으면 ②·④가 잡는다.
 */
function checkArtifact(ids, events, registry, room, current = new Set(), scope = null) {
  const failures = [];
  const artifact = {
    screens: new Set((ids.screens || []).map(String)),
    marker: toSetMap(ids.markers),
    state: toSetMap(ids.states),
    overlay: toSetMap(ids.overlays)
  };

  const has = (kind, screenId, id) =>
    kind === 'screen' ? artifact.screens.has(String(id)) : (artifact[kind].get(screenId) || new Set()).has(String(id));

  // ① 산출물의 모든 식별자가 레지스트리에 있다
  for (const screenId of artifact.screens) {
    if (!registry.screens[screenId]) failures.push(`①  산출물의 화면 \`${screenId}\`이 레지스트리에 없습니다.`);
  }
  for (const kind of ['marker', 'state', 'overlay']) {
    for (const [screenId, set] of artifact[kind]) {
      const screen = registry.screens[screenId];
      if (!screen) {
        failures.push(`①  산출물의 화면 \`${screenId}\`이 레지스트리에 없습니다 (${kind}).`);
        continue;
      }
      for (const id of set) {
        if (!registryLib.bucketOf(screen, kind)[id]) {
          failures.push(`①  산출물의 ${kind} \`${screenId}/${id}\`이 레지스트리에 없습니다.`);
        }
      }
    }
  }
  // ① 범위: 산출물이 가진 화면(식별자 소속 화면 포함)은 모두 범위 안이어야 한다
  if (scope) {
    const referenced = new Set(artifact.screens);
    for (const kind of ['marker', 'state', 'overlay']) for (const screenId of artifact[kind].keys()) referenced.add(screenId);
    for (const screenId of referenced) {
      if (!scope.has(screenId)) {
        failures.push(`①  산출물의 화면 \`${screenId}\`이 범위(--scope ${scope.prefixes.join(',')}) 밖입니다 — 다른 채널의 식별자를 포함할 수 없습니다.`);
      }
    }
  }

  // ② 이 섹션에서 발생한 변경 이벤트 중 이 섹션의 apply가 있는 것 / ④ 상대 섹션 변경 중 이 섹션이 apply한 것
  //   → 산출물에 반영돼 있다(issue → 존재, delete → 부재). 현재 작업 이벤트 집합도 같은 규칙.
  // ③ 이 섹션의 apply가 없는 변경(다른 작업의 미반영 포함)은 미반영이어도 허용 — 검사하지 않는다
  // relabel·change의 실제 반영은 산출물을 파싱하는 섹션별 검증기가 맡는다(§4-8 분담).
  const applied = new Set(
    events.filter((e) => e.op === 'apply' && Number(e.actorRoom) === room).map((e) => e.payload && e.payload.sourceEventId)
  );
  // 결번 처리된 식별자의 이전 이벤트는 "미반영"이 아니라 "무효화"다(§4-7-5)
  const indexes = logLib.deletionIndexes(events);
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    if (!CHANGE_OPS.includes(event.op)) continue;
    if (scope && !scope.has(scopeLib.screenOfEvent(event))) continue; // 다른 채널의 이벤트
    const mine = current.has(event.eventId);
    if (!mine && !applied.has(event.eventId)) continue;
    if (logLib.isInvalidated(event, index, indexes)) continue;
    const tag = Number(event.actorRoom) === room ? '②' : '④';
    const how = mine && !applied.has(event.eventId) ? '현재 작업' : 'apply한';
    const screenId = event.kind === 'screen' ? event.id : event.screenId;
    const id = String(event.id);
    const stillDeleted = isDeleted(registry, event.kind, screenId, id);
    if (event.op === 'issue' && !stillDeleted && !has(event.kind, screenId, id)) {
      failures.push(`${tag}  ${how} ${event.eventId}(issue ${event.kind} \`${screenId}/${id}\`)가 산출물에 없습니다.`);
    }
    if (event.op === 'delete' && has(event.kind, screenId, id)) {
      failures.push(`${tag}  ${how} ${event.eventId}(delete ${event.kind} \`${screenId}/${id}\`)인데 산출물에 남아 있습니다.`);
    }
  }

  return failures;
}

function isDeleted(registry, kind, screenId, id) {
  const screen = registry.screens[screenId];
  if (!screen) return false;
  if (kind === 'screen') return screen.deleted === true;
  const record = registryLib.bucketOf(screen, kind)[id];
  return !!record && record.deleted === true;
}

function toSetMap(value) {
  const map = new Map();
  for (const [screenId, list] of Object.entries(value || {})) {
    map.set(screenId, new Set((list || []).map(String)));
  }
  return map;
}

module.exports = { run, checkArtifact };
