'use strict';

const { BindingError, ensureInitialized, newId, parseRoomArg } = require('../util');
const logLib = require('../log');
const manifestLib = require('../manifest');
const { inverseOf, isReversible } = require('../inverse');
const lockLib = require('../lock');
const plan = require('./plan');

const CHANGE_OPS = ['issue', 'relabel', 'delete', 'change'];
const NEXT = 'commit → 소스 원복 → apply --check';

/**
 * 작업 취소(§4-7-6, 2026-09-22 재정의). 로그에 직접 쓰지 않는다 — 취소도 검증된 반영 절차를 탄다.
 *  - planned(로그에 쓴 것이 없음)      → manifest만 삭제
 *  - 변경 이벤트가 로그에 있고 committed = 0 → 보상 manifest 자동 생성(원 manifest 보존·차단)
 *  - committed ≥ 1                     → 거부
 *  - 대상이 보상 manifest               → planned일 때만 삭제, registry_committed 이후는 거부
 */
function run(paths, options = {}) {
  ensureInitialized(paths);
  const operationId = options.operationId;
  if (!operationId) throw new BindingError('cancel에는 operationId가 필요합니다: binding cancel <operationId> [--version {room}=<versionId> …]');

  // 잠금 밖에서는 인자 검증만 한다(§4-7-6 제약, 2026-09-23):
  // 공용 상태(로그 + pending/)를 읽어 내리는 판정이 공용 상태 쓰기(보상 manifest 생성·manifest 삭제)로
  // 이어지므로 읽기부터 쓰기까지 한 잠금 구간이다.
  const versions = parseVersions(options.version);
  return lockLib.withLock(paths.lockFile, operationId, () => decide(paths, operationId, versions), options.lock);
}

/** 잠금 안: 로그·pending/을 다시 읽어 판정하고, 필요하면 보상 manifest를 만든다. */
function decide(paths, operationId, versions) {
  const logEvents = logLib.readLog(paths.logFile).events;
  const original = manifestLib.exists(paths, operationId) ? manifestLib.read(paths, operationId) : null;

  if (original && original.compensates) return cancelCompensation(paths, original, logEvents);

  const own = collectOperation(original, logEvents, operationId);

  // ① planned — 로그에 쓴 것이 없다. --version은 있어도 없어도 삭제만 한다
  if (own.loggedChanges.length === 0) {
    if (!original) {
      throw new BindingError(`작업 \`${operationId}\`의 manifest도, 로그에 남은 이벤트도 없습니다 — operationId를 확인하세요.`);
    }
    manifestLib.remove(paths, operationId);
    return { operationId, action: 'deleted', phase: original.phase, note: '로그에 쓴 것이 없어 manifest만 지웠습니다.' };
  }
  if (original && original.phase === 'planned') {
    throw new BindingError(
      `작업 \`${operationId}\`은 phase가 planned인데 변경 이벤트가 이미 로그에 있습니다(commit이 중간에 끊긴 상태) — \`binding recover\`로 commit을 마친 뒤 다시 cancel하세요.`
    );
  }
  if (own.loggedChanges.length < own.plannedChanges.length) {
    throw new BindingError(
      `작업 \`${operationId}\`의 변경 이벤트 일부만 로그에 있습니다(${own.loggedChanges.length}/${own.plannedChanges.length}) — \`binding recover\`로 commit을 마친 뒤 다시 cancel하세요.`
    );
  }

  // committed ≥ 1 — 자동 생성은 미반영 작업 전용이다
  if (own.committedRooms.length) {
    const running = manifestLib.findCompensation(paths, operationId);
    if (running) {
      throw new BindingError(
        `보상 manifest \`${running.operationId}\`(${running.phase})가 진행 중이라 이 작업을 취소할 수 없습니다 — 보상 작업을 끝내면 이 manifest는 CLI가 정리합니다.`
      );
    }
    const pendingRooms = own.applyRooms.filter((r) => !own.committedRooms.includes(r));
    throw new BindingError(
      `이미 ${own.committedRooms.map((r) => r + '번 섹션').join(', ')}의 apply가 로그에 기록돼 취소할 수 없습니다` +
        (pendingRooms.length ? ` (대기: ${pendingRooms.map((r) => r + '번 섹션').join(', ')})` : '') +
        '.\n' +
        '- 기본 경로: 실패한 섹션의 산출물을 고친 뒤 `binding apply <operationId> --check {room}=<cmd>`로 재개하세요.\n' +
        '- 정말 되돌리려면: 대기 섹션이 남아 있을 때(pending ≥ 1) 역연산 이벤트로 보상 manifest를 직접 작성해 `binding plan <file> --compensates <operationId>`로 계획하세요.',
      { committedRooms: own.committedRooms }
    );
  }

  // delete는 되돌릴 수 없다 — 재발급이 유일한 길인데 번호 재사용이 금지돼 있다
  const irreversible = own.loggedChanges.filter((e) => !isReversible(e.op));
  if (irreversible.length) {
    throw new BindingError(
      `작업 \`${operationId}\`에 delete 이벤트(${irreversible.map((e) => e.eventId).join(', ')})가 있어 취소할 수 없습니다 — delete의 역연산은 재발급인데 결번은 재사용하지 않습니다. 필요한 식별자는 새 작업으로 다시 발급하세요.`
    );
  }

  // 섹션별 새 버전 — 필요한 room 집합 = 원 applyRooms ∪ 변경 이벤트의 actorRoom, 입력과 정확히 일치
  const required = [...new Set([...own.applyRooms, ...own.loggedChanges.map((e) => e.actorRoom)])].sort((a, b) => a - b);
  const expected = required.map((r) => `--version ${r}=<versionId>`).join(' ');
  if (versions.size === 0) {
    throw new BindingError(
      `변경 이벤트가 로그에 있는 작업의 취소는 섹션별 새 버전을 받아 철회 보상 manifest를 만듭니다 — 필요한 입력: ${expected}`
    );
  }
  const given = [...versions.keys()].sort((a, b) => a - b);
  const missing = required.filter((r) => !versions.has(r));
  const extra = given.filter((r) => !required.includes(r));
  if (missing.length || extra.length) {
    throw new BindingError(
      `--version의 섹션 집합이 필요한 집합과 다릅니다 — 기대 [${required.join(', ')}], 받은 값 [${given.join(', ')}]` +
        (missing.length ? `, 누락 [${missing.join(', ')}]` : '') +
        (extra.length ? `, 초과 [${extra.join(', ')}]` : '') +
        `. 필요한 입력: ${expected}`
    );
  }

  // 재시도 멱등 — 이미 보상 manifest가 있으면 버전이 모두 같을 때 그것을 반환, 다르면 충돌
  const existing = manifestLib.findCompensation(paths, operationId);
  if (existing) {
    const conflicts = versionConflicts(existing, versions);
    if (conflicts.length) {
      throw new BindingError(
        `작업 \`${operationId}\`에는 이미 보상 manifest \`${existing.operationId}\`(${existing.phase})가 있고 섹션별 버전이 입력과 다릅니다 — 새로 만들거나 덮어쓰지 않습니다.\n- ` +
          conflicts.join('\n- ')
      );
    }
    return { operationId: existing.operationId, action: 'compensation_planned', compensates: operationId, reused: true, phase: existing.phase, next: NEXT };
  }

  const events = generate(own, versions);

  // 자기 검증 — 생성 결과를 plan의 입력 검증과 보상 검증에 다시 통과시킨다(검증기와 생성기는 역연산 표를 공유한다)
  try {
    plan.validate(paths, events, null);
    plan.validateCompensation(paths, events, operationId);
  } catch (err) {
    throw new BindingError(`내부 오류: 자동 생성한 보상 manifest가 보상 검증을 통과하지 못해 만들지 않았습니다 — ${err.message}`);
  }

  const manifest = {
    operationId: newId(),
    queueItemId: null,
    channel: null,
    compensates: operationId,
    phase: 'planned',
    resolvedIds: {},
    applyStatus: {},
    events
  };
  manifestLib.applyRooms(manifest).forEach((room) => {
    manifest.applyStatus[room] = 'pending';
  });
  manifestLib.create(paths, manifest);

  return {
    operationId: manifest.operationId,
    action: 'compensation_planned',
    compensates: operationId,
    reused: false,
    events: events.length,
    next: NEXT
  };
}

/** 대상이 보상 manifest인 경우 — planned일 때만(역연산이 아직 로그에 없을 때만) 취소한다. */
function cancelCompensation(paths, comp, logEvents) {
  const loggedIds = new Set(logEvents.map((e) => e.eventId));
  const written = (comp.events || []).some((e) => CHANGE_OPS.includes(e.op) && loggedIds.has(e.eventId));
  if (comp.phase === 'planned' && !written) {
    manifestLib.remove(paths, comp.operationId);
    return {
      operationId: comp.operationId,
      action: 'deleted',
      compensates: comp.compensates,
      note: '보상을 포기했습니다 — 원 작업은 이전 phase 그대로 재개할 수 있습니다.'
    };
  }
  throw new BindingError(
    `보상 manifest \`${comp.operationId}\`는 phase ${comp.phase}라 취소할 수 없습니다 — 역연산이 이미 로그에 있습니다(보상은 planned일 때만 취소). ` +
      '원복하지 말고 보상 작업을 끝까지 `binding apply`하세요. 두 manifest와 로그는 그대로입니다.'
  );
}

/** 작업의 계획된 변경 이벤트·로그의 확정 변경 이벤트·apply 섹션 집합·committed 섹션. */
function collectOperation(original, logEvents, operationId) {
  const logById = new Map(logEvents.map((e) => [e.eventId, e]));
  if (original) {
    const plannedChanges = (original.events || []).filter((e) => CHANGE_OPS.includes(e.op));
    const loggedChanges = plannedChanges.map((e) => logById.get(e.eventId)).filter(Boolean);
    const status = manifestLib.deriveApplyStatus(original, logEvents);
    return {
      plannedChanges,
      loggedChanges,
      applyRooms: manifestLib.applyRooms(original).map(Number),
      committedRooms: Object.keys(status).filter((r) => status[r] === 'committed').map(Number)
    };
  }

  // 원 manifest가 없다 — 로그의 operationId·applyRooms로 복원한다(§4-7-6)
  const ownEvents = logEvents.filter((e) => e.operationId === operationId);
  const loggedChanges = ownEvents.filter((e) => CHANGE_OPS.includes(e.op));
  if (loggedChanges.length === 0) return { plannedChanges: [], loggedChanges: [], applyRooms: [], committedRooms: [] };
  const roomSets = new Set(loggedChanges.map((e) => JSON.stringify((e.applyRooms || []).slice().sort((a, b) => a - b))));
  if (roomSets.size > 1) {
    throw new BindingError(
      `로그의 operationId \`${operationId}\` 변경 이벤트들의 applyRooms가 서로 다릅니다(${[...roomSets].join(' / ')}) — 로그가 손상됐을 수 있어 복원을 거부합니다.`
    );
  }
  const applyRooms = JSON.parse([...roomSets][0]);
  const committedRooms = [...new Set(ownEvents.filter((e) => e.op === 'apply').map((e) => e.actorRoom))].filter((r) => applyRooms.includes(r));
  return { plannedChanges: loggedChanges, loggedChanges, applyRooms, committedRooms };
}

/**
 * 역연산 이벤트 + 섹션별 apply. 역연산은 **나중 변경부터** 되돌린다(같은 식별자를 여러 번 바꾼 작업도 원래 값으로 돌아간다).
 * 역연산도 apply도 각자 자기 actorRoom에 입력된 버전을 갖는다.
 */
function generate(own, versions) {
  const inverses = own.loggedChanges
    .slice()
    .reverse()
    .map((orig) => ({ eventId: newId(), actorRoom: orig.actorRoom, versionId: versions.get(orig.actorRoom), ...inverseOf(orig) }));
  const applies = [];
  own.applyRooms.forEach((room) => {
    inverses.forEach((inv) => {
      applies.push({ eventId: newId(), op: 'apply', actorRoom: room, versionId: versions.get(room), payload: { sourceEventId: inv.eventId } });
    });
  });
  return [...inverses, ...applies];
}

/** 기존 보상 manifest의 이벤트별 versionId가 입력과 다른 곳. */
function versionConflicts(existing, versions) {
  const out = [];
  (existing.events || []).forEach((event) => {
    const wanted = versions.get(event.actorRoom);
    if (wanted === undefined) out.push(`${event.eventId}: ${event.actorRoom}번 섹션 버전이 입력에 없습니다(기존 ${event.versionId}).`);
    else if (event.versionId !== wanted) out.push(`${event.eventId}: ${event.actorRoom}번 섹션 버전 — 기존 ${event.versionId}, 입력 ${wanted}.`);
  });
  return out;
}

/** `--version 2=<v> --version 3=<v>` → Map<int, string>. 섹션 반복은 값이 같아도 거부한다. */
function parseVersions(value) {
  const map = new Map();
  if (value === undefined || value === null) return map;
  const list = Array.isArray(value) ? value : [value];
  list.forEach((entry) => {
    const text = String(entry);
    const at = text.indexOf('=');
    const version = at > 0 ? text.slice(at + 1).trim() : '';
    if (at <= 0 || version === '') {
      throw new BindingError(`--version은 \`{room}=<versionId>\` 형식입니다(예: --version 2=front-2-0.8.1). 받은 값: "${text}"`);
    }
    const room = parseRoomArg(text.slice(0, at), '--version');
    if (map.has(room)) {
      throw new BindingError(`--version ${room}=…가 두 번 주어졌습니다(${map.get(room)}, ${version}) — 섹션마다 하나만 넘기세요.`);
    }
    map.set(room, version);
  });
  return map;
}

module.exports = { run, generate, parseVersions };
