'use strict';

const { spawnSync } = require('node:child_process');
const { BindingError, ensureInitialized, nowIso, parseRoomArg } = require('../util');
const logLib = require('../log');
const registryLib = require('../registry');
const lockLib = require('../lock');
const manifestLib = require('../manifest');
// 체크포인트 반영 중 대조(계약 §3-4-5 ①②③): 저작 입력은 바인딩 도구가 모르므로 관문 세션이 대조한다(세션이 없으면 아무것도 하지 않는다)
const { assertCheckpoint } = require('../../../living/lib/guard');

/**
 * 절차 10~12를 **섹션별로** 수행한다(§4-7-6).
 * 섹션마다 그 섹션의 검증기(`--check {room}=<cmd>`)가 통과해야만 그 섹션의 `apply`를 기록한다.
 * 모든 섹션이 committed일 때만 `apply_committed` → manifest 삭제. 재실행은 멱등이다.
 */
function run(paths, options = {}) {
  ensureInitialized(paths);
  const operationId = options.operationId;
  if (!operationId) throw new BindingError('apply에는 operationId가 필요합니다: binding apply <operationId> --check 2=<cmd>');

  const manifest = manifestLib.read(paths, operationId);

  const compensation = manifestLib.findCompensation(paths, operationId);
  if (compensation) {
    throw new BindingError(
      `보상 manifest \`${compensation.operationId}\`(${compensation.phase})가 진행 중이라 이 작업은 더 진행하지 않습니다 — 보상 작업을 끝내면 이 manifest는 CLI가 정리합니다.`
    );
  }

  if (manifest.phase !== 'registry_committed' && manifest.phase !== 'source_applied') {
    throw new BindingError(
      `phase가 ${manifest.phase}입니다. apply는 registry_committed 또는 source_applied에서만 실행합니다 — 먼저 \`binding commit\`을 마치세요.`
    );
  }

  const checks = parseChecks(options.check);
  const rooms = manifestLib.applyRooms(manifest);
  const logAtStart = logLib.readLog(paths.logFile).events;
  const confirms = parseConfirms(options, manifest, logAtStart);
  if (rooms.length === 0) {
    // plan이 막지만 손으로 만든 manifest를 대비한다 — 검증 없이 닫히는 경로를 두지 않는다(§4-7-6)
    throw new BindingError(
      `manifest에 apply 이벤트가 하나도 없습니다 — 모든 작업은 최소 한 섹션의 apply를 사전 정의해야 합니다(§4-7-6).`
    );
  }

  // ① 첫 내부 쓰기 전: 마지막 체크포인트가 이 작업의 반영 전 체크포인트이고, --check로 요청한 섹션 ⊆ 대상 섹션,
  //   반영 이벤트 화면 ⊆ 승인 화면, 저작 입력·바인딩 부분 = 체크포인트
  assertCheckpoint('apply:①', { operation: operationId, rooms: [...checks.keys()], manifest });
  let appended = ''; // 이 호출이 로그에 실제로 쓴 텍스트(②③의 기대 로그 = 체크포인트 로그 바이트 + appended)

  // applyStatus는 캐시다 — 시작할 때 로그로 다시 계산해 manifest에 반영한다
  let status = manifestLib.deriveApplyStatus(manifest, logAtStart);
  manifestLib.setApplyStatus(paths, manifest, status);

  const sections = {};
  for (const room of rooms) {
    if (status[room] === 'committed') {
      sections[room] = { status: 'committed', skipped: true, reason: '이미 로그에 기록돼 있어 검증기를 다시 실행하지 않았습니다.' };
      continue;
    }
    const command = checks.get(room);
    if (!command) {
      sections[room] = { status: 'pending', reason: `--check ${room}=<cmd>가 없어 이 섹션은 처리하지 않았습니다(검증 없는 apply는 없습니다).` };
      continue;
    }

    // 수동 확인 게이트(§4-7-3·§4-7-8): 아직 append되지 않은 apply의 원본 중 수동 확인 유형은
    // --confirm에 전부 있어야 한다. 없으면 검증기를 돌리지 않고 pending으로 남긴다.
    const missing = manualSourcesToConfirm(manifest, room, logAtStart).filter((e) => !confirms.rooms.get(room)?.has(e.eventId));
    if (missing.length) {
      sections[room] = {
        status: 'pending',
        reason:
          `수동 확인이 필요한 원본 이벤트가 --confirm ${room}=…에 없습니다(검증기 결과와 무관하게 대기): ` +
          missing.map((e) => e.eventId).join(', '),
        needsConfirm: missing.map(summarizeForConfirm)
      };
      continue;
    }

    // ② 검증기 실행 직전: 저작 입력 = 체크포인트, 바인딩 = 체크포인트 + 이 호출이 추가한 텍스트
    assertCheckpoint('apply:②', { appended, room });
    // 검증기의 stdout은 받아 둔다 — apply의 stdout은 결과 JSON 하나만 담아야 기계가 읽을 수 있다.
    // 성공(종료 0)이면 화면에 내지 않고, 실패면 받아 둔 stdout을 stderr로 내보낸다.
    // 검증기의 stderr(경고·오류)는 성공·실패 모두 그대로 보인다.
    const result = spawnSync(command, {
      shell: true,
      stdio: ['inherit', 'pipe', 2],
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, BINDING_DIR: paths.dir, BINDING_OPERATION_ID: operationId, BINDING_ROOM: room }
    });
    const checkerStdout = result.stdout ? result.stdout.toString() : '';
    if (result.error) {
      if (checkerStdout) process.stderr.write(checkerStdout);
      sections[room] = { status: 'pending', reason: `검증 명령 실행 실패: ${command} — ${result.error.message}` };
      continue;
    }
    if (result.status !== 0) {
      if (checkerStdout) process.stderr.write(checkerStdout);
      sections[room] = { status: 'pending', reason: `소스↔레지스트리 검증 실패: \`${command}\` 종료 코드 ${result.status}` };
      continue;
    }

    // 검증기는 잠금 밖에서 돌았다 — 그 사이 다른 세션이 보상을 확정했을 수 있으므로
    // append 잠금 안에서 원 manifest·phase·보상 부재·applyStatus를 다시 판정한다(§4-7-6 제약).
    const outcome = commitRoomApplies(paths, manifest, room, { ...options, confirmation: confirms, appended });
    appended += outcome.text || '';
    if (outcome.refusedBy) {
      sections[room] = {
        status: 'pending',
        reason: `보상 manifest \`${outcome.refusedBy}\`가 먼저 확정돼 이 섹션의 apply를 기록하지 않았습니다(경합 패배).`
      };
      return {
        operationId,
        ok: false,
        reason: 'compensation_race',
        refusedBy: outcome.refusedBy,
        phase: manifestLib.exists(paths, operationId) ? manifestLib.read(paths, operationId).phase : manifest.phase,
        applyStatus: status,
        sections
      };
    }
    status = { ...status, [room]: 'committed' };
    manifestLib.setApplyStatus(paths, manifest, status);
    sections[room] = { status: 'committed', applied: outcome.applied };
  }

  const allCommitted = rooms.every((room) => status[room] === 'committed');
  let clearedOriginal = null;
  if (allCommitted) {
    // 정리 순서는 crash-safe여야 한다(§4-7-6): apply_committed 기록 → 원 manifest 삭제 → 자기 삭제.
    // 반대 순서면 중간에 끊겼을 때 원 작업이 되살아나 되돌린 변경과 반대되는 apply를 남길 수 있다.
    manifestLib.setPhase(paths, manifest, 'apply_committed');
    if (manifest.compensates) {
      manifestLib.remove(paths, manifest.compensates);
      clearedOriginal = manifest.compensates;
    }
    manifestLib.remove(paths, operationId);
  }

  const result = {
    operationId,
    ok: allCommitted,
    phase: allCommitted ? 'apply_committed' : manifest.phase,
    applyStatus: status,
    sections,
    applied: Object.values(sections).reduce((acc, s) => acc.concat(s.applied || []), [])
  };
  if (manifest.compensates) result.compensates = manifest.compensates;
  if (clearedOriginal) result.clearedOriginal = clearedOriginal;
  return result;
}

/**
 * 잠금 안에서 **다시 판정**하고, 통과하면 그 섹션의 apply 중 로그에 없는 것만 append한다.
 * 보상이 먼저 확정됐으면 `{ refusedBy }`를 돌려주고(예외 아님) 로그·phase를 건드리지 않는다.
 */
function commitRoomApplies(paths, manifest, room, options) {
  const release = lockLib.acquire(paths.lockFile, manifest.operationId, options.lock);
  try {
    if (!manifestLib.exists(paths, manifest.operationId)) {
      throw new BindingError(
        `작업 manifest \`${manifest.operationId}\`가 그 사이 사라졌습니다 — 다른 세션이 정리했을 수 있습니다. \`binding recover\`로 상태를 확인하세요.`
      );
    }
    const current = manifestLib.read(paths, manifest.operationId);
    const compensation = manifestLib.findCompensation(paths, manifest.operationId);
    if (compensation) return { refusedBy: compensation.operationId };
    if (current.phase !== 'registry_committed' && current.phase !== 'source_applied') {
      throw new BindingError(
        `작업 manifest의 phase가 그 사이 ${current.phase}로 바뀌었습니다 — append 없이 멈췄습니다. \`binding recover\`로 상태를 확인하세요.`
      );
    }

    const { events: logEvents } = logLib.readLog(paths.logFile);
    const { failures: problems } = logLib.validateEvents(logEvents);
    if (problems.length) {
      throw new BindingError('로그가 무효합니다. 자동 복구하지 않고 중단합니다:\n- ' + problems.join('\n- '));
    }
    const fresh = manifestLib.deriveApplyStatus(current, logEvents);
    if (fresh[room] === 'committed') return { applied: [] }; // 다른 세션이 이미 기록 — 멱등

    const toAppend = roomAppliesToAppend(current, room, logEvents, options.confirmation);
    // ③ 바인딩 잠금 안 로그 기록 직전: 저작 입력 = 체크포인트, 바인딩 = 체크포인트 + 이 호출이 앞 섹션에서 추가한 텍스트
    assertCheckpoint('apply:③', { appended: options.appended || '' });
    const text = logLib.appendEvents(paths.logFile, toAppend); // 저장 관문(§4-7-3)
    registryLib.writeRegistry(paths.registryFile, registryLib.build(logEvents.concat(toAppend)));
    // 첫 기록 시점에 phase를 source_applied로 올린다(절차 10~11)
    if (current.phase === 'registry_committed') manifestLib.setPhase(paths, manifest, 'source_applied');
    else manifest.phase = current.phase;
    return { applied: toAppend.map((e) => e.eventId), text };
  } finally {
    release();
  }
}

/** 그 섹션의 apply 중 로그에 없는 것을 로그 한 줄 형태로 만든다(sourceEventId가 로그에 있어야 한다). */
function roomAppliesToAppend(manifest, room, logEvents, confirmation) {
  const logIds = new Set(logEvents.map((e) => e.eventId));
  const logById = new Map(logEvents.map((e) => [e.eventId, e]));
  const toAppend = [];
  for (const event of manifest.events) {
    if (event.op !== 'apply' || String(event.actorRoom) !== room) continue;
    if (logIds.has(event.eventId)) continue;
    const source = event.payload && event.payload.sourceEventId;
    if (!logIds.has(source)) {
      throw new BindingError(`${event.eventId}: apply의 sourceEventId \`${source}\`가 아직 로그에 없습니다.`);
    }
    const payload = { sourceEventId: source };
    if (logLib.confirmKind(logById.get(source)) === 'manual') {
      // 호출자가 사용자 확인을 받았다고 선언한 기록 — 승인의 증명이 아니다(§4-7-3). at은 append 시점
      if (!confirmation || !confirmation.rooms.get(room) || !confirmation.rooms.get(room).has(source)) {
        throw new BindingError(`${event.eventId}: 원본 \`${source}\`는 수동 확인 유형인데 --confirm ${room}=${source}가 없습니다.`);
      }
      payload.manualConfirm = { by: confirmation.by, at: nowIso() };
      if (confirmation.note !== undefined) payload.manualConfirm.note = confirmation.note;
    }
    toAppend.push({
      eventId: event.eventId,
      op: 'apply',
      actorRoom: event.actorRoom,
      versionId: event.versionId,
      at: event.at || nowIso(),
      operationId: manifest.operationId,
      queueItemId: event.queueItemId !== undefined ? event.queueItemId : manifest.queueItemId || null,
      payload
    });
  }
  return toAppend;
}

/** 그 섹션의 아직 로그에 없는 apply가 참조하는 원본 중 수동 확인 유형(로그 순서). */
function manualSourcesToConfirm(manifest, room, logEvents) {
  const logIds = new Set(logEvents.map((e) => e.eventId));
  const logById = new Map(logEvents.map((e) => [e.eventId, e]));
  const found = [];
  for (const event of manifest.events || []) {
    if (event.op !== 'apply' || String(event.actorRoom) !== room || logIds.has(event.eventId)) continue;
    const source = logById.get(event.payload && event.payload.sourceEventId);
    if (source && logLib.confirmKind(source) === 'manual' && !found.includes(source)) found.push(source);
  }
  return found;
}

/** 수동 확인 대기 항목을 사람이 읽을 수 있게 요약한다. */
function summarizeForConfirm(event) {
  const payload = event.payload || {};
  const summary = { eventId: event.eventId, op: event.op, kind: event.kind, id: event.id };
  if (event.screenId) summary.screenId = event.screenId;
  if (event.op === 'change') {
    summary.changeType = payload.changeType;
    summary.description = payload.description;
    summary.before = payload.before;
    summary.after = payload.after;
  } else if (event.op === 'relabel') {
    summary.before = payload.previousTitle;
    summary.after = payload.newTitle;
  }
  return summary;
}

/**
 * `--confirm {room}=<eventId,…>`(반복 가능) + `--confirmed-by <이름>` [+ `--confirm-note <문장>`].
 * 입력 경계의 검사 — 중복·그 섹션 apply가 참조하지 않는 eventId·자동 유형 eventId는 거부한다.
 * 이미 로그에 있는 apply의 원본도 "참조하는 eventId"로 받아 재실행을 멱등하게 둔다.
 */
function parseConfirms(options, manifest, logEvents) {
  const rooms = new Map();
  const list = options.confirm === undefined || options.confirm === null ? [] : [].concat(options.confirm);
  const hasBy = typeof options.confirmedBy === 'string' && options.confirmedBy.trim() !== '';
  if (list.length === 0) {
    if (hasBy || options.confirmNote !== undefined) {
      throw new BindingError(
        `--confirm이 없는데 ${hasBy ? '--confirmed-by' : '--confirm-note'}가 있습니다 — 확인받은 이벤트를 --confirm {room}=<eventId,…>로 함께 넘기세요.`
      );
    }
    return { rooms, by: hasBy ? options.confirmedBy.trim() : null, note: options.confirmNote };
  }
  if (!hasBy) {
    throw new BindingError('--confirm을 쓰려면 --confirmed-by <확인한 사람>(비어 있지 않은 이름)이 필요합니다.');
  }
  if (options.confirmNote !== undefined && typeof options.confirmNote !== 'string') {
    throw new BindingError('--confirm-note는 문장(문자열)이어야 합니다.');
  }
  const logById = new Map(logEvents.map((e) => [e.eventId, e]));
  list.forEach((entry) => {
    if (typeof entry !== 'string') throw new BindingError('--confirm 값은 `{room}=<eventId,…>` 형식의 문자열이어야 합니다.');
    const at = entry.indexOf('=');
    const ids = at > 0 ? entry.slice(at + 1).split(',').map((v) => v.trim()) : [];
    if (at <= 0 || ids.length === 0 || ids.some((v) => v === '')) {
      throw new BindingError(`--confirm은 \`{room}=<eventId,…>\` 형식입니다(예: --confirm 2=e-change-1,e-relabel-2). 받은 값: "${entry}"`);
    }
    const room = String(parseRoomArg(entry.slice(0, at).trim(), '--confirm'));
    const referenced = new Set(
      (manifest.events || [])
        .filter((e) => e.op === 'apply' && String(e.actorRoom) === room)
        .map((e) => e.payload && e.payload.sourceEventId)
    );
    if (!rooms.has(room)) rooms.set(room, new Set());
    const set = rooms.get(room);
    ids.forEach((id) => {
      if (set.has(id)) throw new BindingError(`--confirm ${room}=…에 \`${id}\`가 두 번 있습니다.`);
      if (!referenced.has(id)) {
        throw new BindingError(`--confirm ${room}=${id}: 이 작업의 ${room}번 섹션 apply가 참조하지 않는 eventId입니다.`);
      }
      const source = logById.get(id);
      if (!source) throw new BindingError(`--confirm ${room}=${id}: 원본 이벤트가 아직 로그에 없습니다 — 먼저 commit을 마치세요.`);
      if (logLib.confirmKind(source) !== 'manual') {
        throw new BindingError(
          `--confirm ${room}=${id}: ${source.op} ${source.kind}는 자동 검증 유형이라 수동 확인 대상이 아닙니다(§4-7-3 분류표).`
        );
      }
      set.add(id);
    });
  });
  return { rooms, by: options.confirmedBy.trim(), note: options.confirmNote };
}

/** `--check 2=<cmd> --check 3=<cmd>` → Map<room, cmd>. */
function parseChecks(value) {
  const map = new Map();
  if (value === undefined || value === null) return map;
  const list = Array.isArray(value) ? value : [value];
  list.forEach((entry) => {
    if (typeof entry !== 'string') throw new BindingError('--check 값은 `{room}=<cmd>` 형식의 문자열이어야 합니다.');
    const at = entry.indexOf('=');
    const rawRoom = at > 0 ? entry.slice(0, at).trim() : '';
    const command = at > 0 ? entry.slice(at + 1) : '';
    if (at <= 0 || command === '') {
      throw new BindingError(
        `--check는 \`{room}=<cmd>\` 형식입니다(예: --check 2="node tools/spec-verify/bin/spec-verify.js check spec.html --binding binding"). 받은 값: "${entry}"`
      );
    }
    const room = String(parseRoomArg(rawRoom, '--check'));
    if (map.has(room)) throw new BindingError(`--check ${room}=…가 두 번 주어졌습니다 — 섹션마다 하나만 넘기세요.`);
    map.set(room, command);
  });
  return map;
}

module.exports = { run, parseChecks };
