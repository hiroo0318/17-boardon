'use strict';

const { BindingError, readJson, newId, ensureInitialized, isTempId, roomProblem, versionIdProblem } = require('../util');
const { assertScope } = require('../../../living/lib/guard');
const logLib = require('../log');
const manifestLib = require('../manifest');
const { inverseProblems } = require('../inverse');
const lockLib = require('../lock');

const CHANGE_OPS = ['issue', 'relabel', 'delete', 'change'];

/**
 * 이벤트 목록(잠정 ID·screenRef·자기 방 apply 포함)을 받아
 * pending/{operationId}.json을 phase: planned로 만든다. 로그는 건드리지 않는다.
 */
function run(paths, options = {}) {
  ensureInitialized(paths);
  if (!options.file) throw new BindingError('plan에는 이벤트 파일 경로가 필요합니다: binding plan <events.json>');

  const input = readJson(options.file);
  assertScope('manifest-file', input); // 읽기 시점 대조 — 등록 때의 범위 결정 부분과 같아야 한다
  const events = Array.isArray(input) ? input : input.events;
  if (!Array.isArray(events) || events.length === 0) {
    throw new BindingError(`이벤트 배열이 비어 있습니다: ${options.file}`);
  }

  const queueItemId =
    options.queueItem !== undefined ? options.queueItem : (Array.isArray(input) ? null : input.queueItemId) || null;
  const channel = options.channel || (Array.isArray(input) ? null : input.channel) || null;
  const compensates = options.compensates || (Array.isArray(input) ? null : input.compensates) || null;

  const prepared = events.map((event) => ({ ...event, eventId: event.eventId || newId() }));
  validate(paths, prepared, channel);

  const manifest = {
    operationId: options.operationId || newId(),
    queueItemId,
    channel,
    compensates,
    phase: 'planned',
    resolvedIds: {},
    applyStatus: {},
    events: prepared
  };
  // 섹션별 apply(§4-7-6): manifest에 apply가 정의된 섹션만 pending으로 초기화한다
  manifestLib.applyRooms(manifest).forEach((room) => {
    manifest.applyStatus[room] = 'pending';
  });
  // 보상 manifest는 "원 작업당 하나"라는 공용 불변식을 만드는 쓰기다 — 자격 판정 → 기존 보상 확인 →
  // 생성이 한 잠금 구간이어야 한다(§4-7-6 제약). 일반 plan은 공용 불변식을 만들지 않으므로 잠금 없이 만든다.
  let eligibility = null;
  const create = () => {
    if (compensates) eligibility = validateCompensation(paths, prepared, compensates);
    return manifestLib.create(paths, manifest);
  };
  const file = compensates ? lockLib.withLock(paths.lockFile, manifest.operationId, create, options.lock) : create();
  const result = { operationId: manifest.operationId, manifest: file, events: prepared.length };
  if (compensates) result.compensates = compensates;
  if (eligibility && eligibility.committed.length === 0) {
    result.note = `원 작업은 아직 어느 섹션에도 반영되지 않았습니다 — 이런 철회 보상은 \`binding cancel ${compensates} --version {room}=<versionId>\`가 자동으로 만들어 줍니다.`;
  }
  return result;
}

function validate(paths, events, channel) {
  const problems = [];
  const ids = new Set();
  const { events: logEvents } = logLib.readLog(paths.logFile);
  const logIds = new Set(logEvents.map((e) => e.eventId));

  events.forEach((event, index) => {
    const at = `이벤트 ${index + 1} (${event.eventId})`;
    if (ids.has(event.eventId)) problems.push(`${at}: manifest 안에서 eventId가 중복됩니다.`);
    ids.add(event.eventId);

    if (!logLib.OPS.includes(event.op)) {
      problems.push(`${at}: 알 수 없는 op \`${event.op}\` (허용: ${logLib.OPS.join('/')})`);
      return;
    }

    // 허용값(§4-7-3): 모든 이벤트(변경·apply)에 actorRoom 필수, {2, 3}만, 정수만
    const roomIssue = roomProblem(event.actorRoom, at);
    if (roomIssue) problems.push(roomIssue);
    // versionId 필수(§4-7-3): 모든 이벤트(변경·apply)에 비어 있지 않은 문자열
    const versionIssue = versionIdProblem(event.versionId, at);
    if (versionIssue) problems.push(versionIssue);

    if (event.op === 'apply') {
      const source = event.payload && event.payload.sourceEventId;
      if (!source) problems.push(`${at}: apply에 payload.sourceEventId가 없습니다.`);
      else if (!ids.has(source) && !logIds.has(source) && !events.some((e) => e.eventId === source)) {
        problems.push(`${at}: apply의 sourceEventId \`${source}\`가 이 manifest에도 로그에도 없습니다.`);
      }
      return;
    }

    if (!logLib.KINDS.includes(event.kind)) {
      problems.push(`${at}: 알 수 없는 kind \`${event.kind}\` (허용: ${logLib.KINDS.join('/')})`);
      return;
    }
    if (event.id === undefined || event.id === null || event.id === '') problems.push(`${at}: id가 없습니다.`);

    if (event.kind === 'screen') {
      if (event.actorRoom !== 2 && !roomIssue) problems.push(`${at}: 화면 ID는 기획섹션(2번)만 발급·변경합니다 (actorRoom=${event.actorRoom}).`);
      if (event.screenId) problems.push(`${at}: kind:screen 이벤트에는 screenId를 두지 않습니다 (id가 곧 화면 ID).`);
      if (event.op === 'issue' && isTempId(event.id)) {
        const eventChannel = (event.payload && event.payload.channel) || channel;
        if (!eventChannel) {
          problems.push(
            `${at}: 잠정 화면 ID를 확정하려면 채널 접두어가 필요합니다 — payload.channel(예: "HVM-MO") 또는 manifest의 channel을 넣으세요.`
          );
        }
      }
    } else if (!event.screenId && !event.screenRef) {
      problems.push(`${at}: kind:${event.kind} 이벤트에 screenId 또는 screenRef가 필요합니다.`);
    }

    if (event.op === 'issue' && (event.kind === 'state' || event.kind === 'overlay') && isTempId(event.id)) {
      problems.push(`${at}: 상태·오버레이 ID는 자동 발급하지 않습니다. 확정된 이름을 넣으세요.`);
    }
    if (event.op === 'change') {
      const payload = event.payload || {};
      if (!['move', 'behavior', 'membership'].includes(payload.changeType)) {
        problems.push(`${at}: change에는 payload.changeType(move|behavior|membership)이 필요합니다.`);
      }
      if (payload.before === undefined || payload.after === undefined) {
        problems.push(`${at}: change에는 payload.before와 payload.after가 필요합니다(역연산 검증 근거, §4-7-3).`);
      }
    }
  });

  if (!events.some((e) => e.op === 'apply')) {
    problems.push(
      '모든 작업은 최소 한 섹션의 apply를 사전 정의해야 합니다(§4-7-6) — "산출물에 반영됐다"는 기록 없이 닫히는 작업을 두지 않습니다.'
    );
  }

  if (problems.length) {
    throw new BindingError('plan 검증 실패:\n- ' + problems.join('\n- '));
  }
}

/**
 * 보상 manifest(§4-7-6). 자격은 phase가 아니라 **로그로 재계산한 applyStatus**로 판정하고,
 * 원 작업의 모든 변경 이벤트에 정확히 하나의 역연산 이벤트가 대응해야 통과한다.
 *
 * 원 manifest가 `pending/`에 없으면(파일 유실 등) §4-7-3의 `operationId`로 로그에서
 * 원 작업의 변경 이벤트 집합을 복원해 같은 검증을 수행한다(§4-7-6 마지막 문장).
 */
function validateCompensation(paths, events, compensates) {
  const problems = [];

  const existing = manifestLib.findCompensation(paths, compensates);
  if (existing) {
    throw new BindingError(
      `보상 manifest는 원 작업당 하나입니다 — \`${compensates}\`에 대한 보상 작업 \`${existing.operationId}\`(${existing.phase})이 이미 있습니다.`
    );
  }

  const logEvents = logLib.readLog(paths.logFile).events;
  let originalChanges;
  let committed;
  let pending;

  if (manifestLib.exists(paths, compensates)) {
    const original = manifestLib.read(paths, compensates);
    originalChanges = (original.events || []).filter((e) => CHANGE_OPS.includes(e.op));
    // ① 원 작업이 로그에 아직 아무것도 쓰지 않았다(planned) — 되돌릴 것이 없으니 단순 취소 대상이다
    const loggedIds = new Set(logEvents.map((e) => e.eventId));
    if (!originalChanges.some((e) => loggedIds.has(e.eventId))) {
      throw new BindingError(
        `보상 대상 \`${compensates}\`은 로그에 쓴 변경 이벤트가 없습니다(phase ${original.phase}) — 되돌릴 것이 없으니 \`binding cancel ${compensates}\`으로 manifest만 지우세요.`
      );
    }
    const status = manifestLib.deriveApplyStatus(original, logEvents);
    const rooms = Object.keys(status);
    committed = rooms.filter((room) => status[room] === 'committed');
    pending = rooms.filter((room) => status[room] === 'pending');
  } else {
    // 원 manifest가 없다 — 로그의 operationId로 변경 이벤트 집합을 복원한다.
    const ownEvents = logEvents.filter((e) => e.operationId === compensates);
    originalChanges = ownEvents.filter((e) => CHANGE_OPS.includes(e.op));
    if (originalChanges.length === 0) {
      throw new BindingError(
        `로그에 operationId \`${compensates}\`인 이벤트가 없습니다 — 원 manifest도 없고 로그에서도 복원할 수 없어 보상 대상을 찾지 못했습니다.`
      );
    }
    // 원래 필요했던 섹션 집합은 변경 이벤트의 applyRooms에서 그대로 읽는다(§4-7-3) — 시스템에
    // 존재하는 모든 액터를 미리 가정하지 않고, 로그가 실제로 증언하는 값만 쓴다. 이 작업의
    // 모든 변경 이벤트는 같은 manifest에서 나왔으므로 applyRooms가 전부 같아야 한다 — 다르면 로그 손상이다.
    const roomSets = originalChanges.map((e) => JSON.stringify((e.applyRooms || []).slice().sort((a, b) => a - b)));
    if (new Set(roomSets).size > 1) {
      throw new BindingError(
        `로그의 operationId \`${compensates}\` 변경 이벤트들의 applyRooms가 서로 다릅니다(${[...new Set(roomSets)].join(' / ')}) — 로그가 손상됐을 수 있어 복원을 거부합니다.`
      );
    }
    const allRooms = JSON.parse(roomSets[0] || '[]').map(String);
    if (allRooms.length === 0) {
      throw new BindingError(
        `로그의 operationId \`${compensates}\` 변경 이벤트에 applyRooms가 없습니다 — 이 기능 이전에 남은 로그라 원래 섹션 집합을 복원할 수 없습니다.`
      );
    }
    committed = [...new Set(ownEvents.filter((e) => e.op === 'apply').map((e) => String(e.actorRoom)))].filter((room) =>
      allRooms.includes(room)
    );
    pending = allRooms.filter((room) => !committed.includes(room));
  }

  // 자격(§4-7-6 4분기): ② committed = 0 → 자동 철회 보상(수동 작성도 허용), ③ committed ≥ 1 ∧ pending ≥ 1 → 수동 보상,
  // ④ pending = 0 → 완료 작업이라 보상 대상이 아니라 recover 정리 대상(① planned는 위에서 거부)
  if (pending.length === 0) {
    throw new BindingError(
      `보상 대상 \`${compensates}\`은 모든 섹션의 apply가 기록됐습니다(committed ${JSON.stringify(committed)}) — 보상 대상이 아니라 정리 대상입니다. \`binding recover\`를 쓰세요.`
    );
  }

  // ①-b: 보상 manifest의 apply 섹션 집합은 원 작업의 applyRooms 전체와 정확히 일치해야 한다(§4-7-6)
  // — committed였던 섹션은 반영을 되돌리고, pending이던 섹션도 되돌림을 반영했다고 기록해야
  // 대기 목록에서 사라진다. 부분 집합·초과 집합·빈 집합은 기대 집합을 보여주며 거부한다.
  const expectedRooms = [...committed, ...pending].sort();
  const compRooms = [...new Set(events.filter((e) => e.op === 'apply').map((e) => String(e.actorRoom)))].sort();
  if (JSON.stringify(compRooms) !== JSON.stringify(expectedRooms)) {
    problems.push(
      `보상 manifest의 apply 섹션 집합이 원 작업과 다릅니다 — 기대 ${JSON.stringify(expectedRooms)}, 실제 ${JSON.stringify(compRooms)}.`
    );
  }

  // ② 역연산 대응
  const irreversible = originalChanges.filter((e) => e.op === 'delete');
  if (irreversible.length) {
    throw new BindingError(
      `원 작업 \`${compensates}\`의 delete 이벤트(${irreversible.map((e) => e.eventId).join(', ')})는 되돌릴 수 없습니다 — 결번은 재사용하지 않으므로 이 작업은 보상 대상이 아닙니다.`
    );
  }

  const logById = new Map(logEvents.map((e) => [e.eventId, e]));
  const pairs = new Map();

  events.forEach((event, index) => {
    const at = `이벤트 ${index + 1} (${event.eventId})`;
    if (event.op === 'apply') return;
    if (event.op === 'issue') {
      problems.push(`${at}: 보상 manifest는 식별자를 재발급하지 않습니다 — 원 변경의 역연산(delete/relabel/change)만 씁니다.`);
      return;
    }
    const target = event.payload && event.payload.compensatesEventId;
    if (!target) {
      problems.push(`${at}: payload.compensatesEventId가 필요합니다 — 되돌릴 원 작업의 변경 이벤트를 가리킵니다.`);
      return;
    }
    const origPlanned = originalChanges.find((e) => e.eventId === target);
    if (!origPlanned) {
      problems.push(`${at}: compensatesEventId \`${target}\`가 원 작업 \`${compensates}\`의 변경 이벤트가 아닙니다.`);
      return;
    }
    if (pairs.has(target)) {
      problems.push(`${at}: 원 이벤트 \`${target}\`에 보상 이벤트가 둘 이상입니다 — 하나씩 대응해야 합니다.`);
      return;
    }
    pairs.set(target, event);
    problems.push(...inverseProblems(at, logById.get(target) || origPlanned, event));
  });

  const missing = originalChanges.filter((e) => !pairs.has(e.eventId));
  if (missing.length) {
    problems.push(
      `원 작업의 변경 이벤트 중 보상되지 않은 것이 있습니다: ${missing.map((e) => `${e.eventId}(${e.op})`).join(', ')} — 일부만 되돌리는 보상은 없습니다.`
    );
  }

  // ③ 역연산 순서(§4-7-6): 같은 식별자를 여러 번 바꾼 원 작업은 나중 변경부터 되돌려야
  // 레지스트리 최종 값이 원래대로 돌아간다 — 식별자별로 원 순서의 정확한 역순인지 검사한다.
  const byIdentifier = new Map();
  originalChanges.forEach((e) => {
    const key = logLib.eventKey(logById.get(e.eventId) || e);
    if (!byIdentifier.has(key)) byIdentifier.set(key, []);
    byIdentifier.get(key).push(e.eventId);
  });
  const compIndexOf = new Map(events.map((e, index) => [e.eventId, index]));
  byIdentifier.forEach((origIds, key) => {
    if (origIds.length < 2) return;
    const compIds = origIds.map((id) => pairs.get(id)).filter(Boolean);
    if (compIds.length !== origIds.length) return; // 일부 미대응은 위에서 이미 보고했다
    const expectedCompOrder = [...origIds].reverse().map((id) => pairs.get(id).eventId);
    const actualCompOrder = compIds.map((e) => e.eventId).sort((a, b) => compIndexOf.get(a) - compIndexOf.get(b));
    if (JSON.stringify(actualCompOrder) !== JSON.stringify(expectedCompOrder)) {
      problems.push(
        `${key}: 보상 이벤트 순서가 원 작업의 역순이 아닙니다 — 원 순서 ${JSON.stringify(origIds)}(나중 변경부터 되돌려야 하므로 기대 보상 순서 ${JSON.stringify(expectedCompOrder)}), 실제 보상 순서 ${JSON.stringify(actualCompOrder)}.`
      );
    }
  });

  if (problems.length) {
    throw new BindingError('보상 manifest 검증 실패:\n- ' + problems.join('\n- '));
  }
  return { committed, pending };
}

module.exports = { run, validate, validateCompensation };
