'use strict';

const fs = require('node:fs');
const { BindingError, ensureInitialized, isTempId, nowIso } = require('../util');
const logLib = require('../log');
const registryLib = require('../registry');
const lockLib = require('../lock');
const manifestLib = require('../manifest');

/** 절차 3~8: 잠금 → 로그·해시 대조 → 번호 확정 → append → 레지스트리 재생성 → registry_committed → 해제. */
function run(paths, options = {}) {
  ensureInitialized(paths);
  const operationId = options.operationId;
  if (!operationId) throw new BindingError('commit에는 operationId가 필요합니다: binding commit <operationId>');

  const manifest = manifestLib.read(paths, operationId);

  const compensation = manifestLib.findCompensation(paths, operationId);
  if (compensation) {
    throw new BindingError(
      `보상 manifest \`${compensation.operationId}\`(${compensation.phase})가 진행 중이라 이 작업은 더 진행하지 않습니다 — 보상 작업을 끝내면 이 manifest는 CLI가 정리합니다.`
    );
  }

  if (manifest.phase !== 'planned') {
    throw new BindingError(
      `phase가 planned가 아닙니다 (${manifest.phase}). 이 작업은 이미 commit됐습니다 — \`binding recover\`로 다음 단계를 확인하세요.`
    );
  }

  const warnings = [];
  const release = lockLib.acquire(paths.lockFile, operationId, options.lock);
  try {
    // 잠금 안 재판정(§4-7-6 제약): 원 manifest와 보상 관계를 다시 읽는다
    if (!manifestLib.exists(paths, operationId)) {
      throw new BindingError(`작업 manifest \`${operationId}\`가 그 사이 사라졌습니다 — 다른 세션이 취소·정리했을 수 있습니다.`);
    }
    const current = manifestLib.read(paths, operationId);
    if (current.phase !== 'planned') {
      throw new BindingError(`phase가 그 사이 ${current.phase}로 바뀌었습니다 — commit을 진행하지 않았습니다. \`binding recover\`로 확인하세요.`);
    }
    const racing = manifestLib.findCompensation(paths, operationId);
    if (racing) {
      throw new BindingError(
        `보상 manifest \`${racing.operationId}\`(${racing.phase})가 진행 중이라 이 작업은 더 진행하지 않습니다 — 보상 작업을 끝내면 이 manifest는 CLI가 정리합니다.`
      );
    }

    const { events: logEvents } = logLib.readLog(paths.logFile);
    const { failures: problems, warnings: logWarnings } = logLib.validateEvents(logEvents);
    if (problems.length) {
      throw new BindingError('로그가 무효합니다. 자동 복구하지 않고 중단합니다:\n- ' + problems.join('\n- '));
    }
    warnings.push(...logWarnings);

    let registry = registryLib.build(logEvents);
    const onDisk = fs.existsSync(paths.registryFile) ? registryLib.readRegistry(paths.registryFile) : null;
    if (!onDisk || onDisk.hash !== registry.hash || onDisk.revision !== registry.revision || registryLib.hashOf(onDisk) !== registry.hash) {
      registryLib.writeRegistry(paths.registryFile, registry);
      warnings.push(
        `registry.json이 로그 재생 결과와 달라 잠금 안에서 재생성했습니다 (파일 revision ${onDisk ? onDisk.revision : '없음'} → ${registry.revision}). 레지스트리는 캐시이고 로그가 원본입니다.`
      );
    }

    const logById = new Map(logEvents.map((e) => [e.eventId, e]));
    const { resolvedIds, screenIds } = resolve(manifest, registry, logById);

    const toAppend = [];
    for (const event of manifest.events) {
      if (event.op === 'apply') continue;
      if (logById.has(event.eventId)) continue;
      toAppend.push(finalize(event, manifest, resolvedIds, screenIds));
    }

    // 저장 관문(§4-7-3)을 manifest를 건드리기 전에 먼저 통과시킨다 — 실패하면 phase·레지스트리·manifest·로그 모두 그대로다
    logLib.checkAppendable(paths.logFile, toAppend);

    manifest.resolvedIds = resolvedIds;
    manifestLib.write(paths, manifest);

    logLib.appendEvents(paths.logFile, toAppend);
    registry = registryLib.build(logEvents.concat(toAppend));
    registryLib.writeRegistry(paths.registryFile, registry);
    manifestLib.setPhase(paths, manifest, 'registry_committed');

    return { operationId, resolvedIds, appended: toAppend.map((e) => e.eventId), revision: registry.revision, warnings };
  } finally {
    release();
  }
}

/** ① 화면 → ② screenRef 치환 → ③ 마커. 로그에 이미 있는 이벤트는 로그의 확정 ID를 복원한다. */
function resolve(manifest, registry, logById) {
  const resolvedIds = { ...(manifest.resolvedIds || {}) };
  const screenIds = new Map();
  const nextScreenNo = { ...registry.nextScreenNo };
  const nextMarker = {};
  const reserved = new Set();

  const screenIdOf = (event) => {
    if (event.kind === 'screen') return resolvedIds[event.id] || event.id;
    if (event.screenId) return event.screenId;
    const ref = event.screenRef;
    if (!ref) return null;
    return resolvedIds[ref] || (isTempId(ref) ? null : ref);
  };

  // ① 화면
  for (const event of manifest.events) {
    if (event.op !== 'issue' || event.kind !== 'screen') continue;
    const logged = logById.get(event.eventId);
    if (logged) {
      resolvedIds[event.id] = logged.id;
      continue;
    }
    let finalId = event.id;
    if (isTempId(event.id)) {
      const channel = (event.payload && event.payload.channel) || manifest.channel;
      if (!channel) {
        throw new BindingError(
          `${event.eventId}: 잠정 화면 ID를 확정할 채널 접두어가 없습니다 (payload.channel 또는 manifest.channel).`
        );
      }
      const no = nextScreenNo[channel] || 1;
      finalId = registryLib.formatScreenId(channel, no);
      nextScreenNo[channel] = no + 1;
      resolvedIds[event.id] = finalId;
    }
    if (registry.screens[finalId] || reserved.has(`screen|${finalId}`)) {
      throw new BindingError(`${event.eventId}: 화면 ID 충돌 — \`${finalId}\`는 이미 발급됐습니다 (결번도 재사용하지 않습니다).`);
    }
    reserved.add(`screen|${finalId}`);
  }

  // ② screenRef 치환 · 화면 존재 확인
  for (const event of manifest.events) {
    if (event.op === 'apply') continue;
    const screenId = screenIdOf(event);
    if (!screenId || isTempId(screenId)) {
      throw new BindingError(`${event.eventId}: screenRef \`${event.screenRef}\`를 확정된 화면 ID로 치환하지 못했습니다.`);
    }
    screenIds.set(event.eventId, screenId);
    const known = registry.screens[screenId] || reserved.has(`screen|${screenId}`);
    if (!known) {
      throw new BindingError(`${event.eventId}: 발급되지 않은 화면 \`${screenId}\`을 참조합니다.`);
    }
  }

  // ③ 마커 번호 확정 + 상태·오버레이 충돌 검사 + 삭제된 대상 검사
  for (const event of manifest.events) {
    if (event.op === 'apply') continue;
    const screenId = screenIds.get(event.eventId);
    const screen = registry.screens[screenId];

    if (event.op === 'issue') {
      const logged = logById.get(event.eventId);
      if (logged) {
        resolvedIds[event.id] = logged.id;
        continue;
      }
      if (event.kind === 'screen') continue;

      let finalId = String(event.id);
      if (event.kind === 'marker' && isTempId(event.id)) {
        if (nextMarker[screenId] === undefined) nextMarker[screenId] = screen ? screen.nextAvailable : 1;
        finalId = String(nextMarker[screenId]);
        nextMarker[screenId] += 1;
        resolvedIds[event.id] = finalId;
      } else if (isTempId(event.id)) {
        throw new BindingError(`${event.eventId}: ${event.kind} ID는 자동 발급하지 않습니다 (\`${event.id}\`).`);
      }

      const key = `${screenId}|${event.kind}|${finalId}`;
      const bucket = screen ? registryLib.bucketOf(screen, event.kind) : null;
      if ((bucket && bucket[finalId]) || reserved.has(key)) {
        throw new BindingError(
          `${event.eventId}: ${event.kind} ID 충돌 — \`${finalId}\`는 ${screenId}에서 이미 발급됐습니다. 사람이 이름·번호를 다시 확정해야 합니다.`
        );
      }
      reserved.add(key);
      if (event.kind === 'marker' && !isTempId(event.id)) {
        const num = Number(finalId);
        if (Number.isInteger(num) && nextMarker[screenId] !== undefined && num >= nextMarker[screenId]) {
          nextMarker[screenId] = num + 1;
        }
      }
      continue;
    }

    // relabel / delete / change — 대상이 존재하고 활성이어야 한다
    const targetId = resolvedIds[event.id] || String(event.id);
    const record =
      event.kind === 'screen' ? registry.screens[targetId] : screen ? registryLib.bucketOf(screen, event.kind)[targetId] : null;
    const issuedHere =
      reserved.has(event.kind === 'screen' ? `screen|${targetId}` : `${screenId}|${event.kind}|${targetId}`);
    if (!record && !issuedHere) {
      throw new BindingError(`${event.eventId}: ${event.op} 대상 \`${targetId}\`(${event.kind})가 레지스트리에 없습니다.`);
    }
    if (record && record.deleted) {
      throw new BindingError(`${event.eventId}: ${event.op} 대상 \`${targetId}\`(${event.kind})는 이미 삭제된 결번입니다.`);
    }
    if (event.kind !== 'screen' && screen && screen.deleted) {
      throw new BindingError(`${event.eventId}: 화면 \`${screenId}\`이 삭제돼 하위 식별자를 변경할 수 없습니다.`);
    }
  }

  return { resolvedIds, screenIds };
}

/** manifest 이벤트 → 로그 한 줄 (screenRef 제거, 확정 ID 적용). */
function finalize(event, manifest, resolvedIds, screenIds) {
  const id = event.kind === 'screen' ? resolvedIds[event.id] || event.id : String(resolvedIds[event.id] || event.id);
  const line = {
    eventId: event.eventId,
    op: event.op,
    actorRoom: event.actorRoom,
    versionId: event.versionId,
    at: event.at || nowIso(),
    operationId: manifest.operationId,
    // 변경 이벤트에만 싣는다(§4-7-3) — 원 manifest가 없어도 로그만으로 "원래 몇 섹션의
    // 반영이 필요했는가"를 알기 위함(§4-7-6 보상 자격 판정에 쓰인다). apply 이벤트에는 없다.
    applyRooms: manifestLib.applyRooms(manifest).map(Number),
    queueItemId: event.queueItemId !== undefined ? event.queueItemId : manifest.queueItemId || null,
    kind: event.kind,
    id
  };
  if (event.kind !== 'screen') line.screenId = screenIds.get(event.eventId) || event.screenId;
  const payload = { ...(event.payload || {}) };
  delete payload.channel;
  line.payload = payload;
  return line;
}

module.exports = { run };
