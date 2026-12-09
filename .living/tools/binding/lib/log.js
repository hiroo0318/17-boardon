'use strict';

const fs = require('node:fs');
const { BindingError, canonicalJson, roomProblem, versionIdProblem, isAllowedRoom } = require('./util');

const OPS = ['issue', 'relabel', 'delete', 'change', 'apply'];
const KINDS = ['screen', 'marker', 'state', 'overlay'];
const INCOMPLETE_HINT =
  '자동으로 무시하지 않습니다. 그 발급이 두 섹션 어디에도 반영되지 않았는지 확인한 뒤 사람이 해당 줄을 제거하세요.';

/**
 * 자동 검증 / 수동 확인 분류(§4-7-3 표, 2026-09-24). 원본 변경 이벤트 → 'auto' | 'manual'.
 * 입력(`apply --confirm`)·저장(`validateEvents`) 두 경계가 이 함수 하나만 쓴다.
 */
function confirmKind(event) {
  if (!event) return 'auto';
  if (event.op === 'issue' || event.op === 'delete') return 'auto';
  if (event.op === 'relabel') return event.kind === 'marker' ? 'auto' : 'manual';
  if (event.op === 'change') return 'manual';
  return 'auto';
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** apply의 manualConfirm 검사. 문제가 없으면 null. */
function manualConfirmProblem(event, source, at) {
  const confirm = event.payload && event.payload.manualConfirm;
  const kind = confirmKind(source);
  if (kind === 'auto') {
    if (confirm !== undefined) {
      return `${at}: 원본 ${source.eventId}(${source.op} ${source.kind})는 자동 검증 유형이라 manualConfirm을 둘 수 없습니다(§4-7-3).`;
    }
    return null;
  }
  const label = `${at}: 원본 ${source.eventId}(${source.op} ${source.kind})는 수동 확인 유형이라`;
  if (!confirm || typeof confirm !== 'object' || Array.isArray(confirm)) {
    return `${label} payload.manualConfirm{by, at}이 필요합니다(§4-7-3).`;
  }
  if (typeof confirm.by !== 'string' || confirm.by.trim() === '') {
    return `${label} manualConfirm.by(비어 있지 않은 문자열)가 필요합니다.`;
  }
  if (typeof confirm.at !== 'string' || !ISO_RE.test(confirm.at) || Number.isNaN(Date.parse(confirm.at))) {
    return `${label} manualConfirm.at(ISO 시각 문자열)이 필요합니다 (받은 값: ${JSON.stringify(confirm.at)}).`;
  }
  if (confirm.note !== undefined && typeof confirm.note !== 'string') {
    return `${label} manualConfirm.note는 문자열이어야 합니다.`;
  }
  return null;
}

/** 이벤트의 식별자 키. 같은 키를 서로 다른 eventId가 issue하면 충돌. */
function eventKey(event) {
  if (event.kind === 'screen') return `screen|${event.id}`;
  return `${event.screenId}|${event.kind}|${event.id}`;
}

/**
 * 로그를 읽어 이벤트 배열을 만든다.
 * 마지막 줄이 불완전하면(개행 없음 또는 파싱 실패) 오류 + 줄 번호 + 안내.
 * 같은 eventId가 내용까지 같으면 재시도로 보고 한 번만 남긴다.
 */
function readLog(logPath) {
  if (!fs.existsSync(logPath)) {
    throw new BindingError(`바인딩 로그가 없습니다: ${logPath}. 먼저 \`binding init\`을 실행하세요.`);
  }
  const raw = fs.readFileSync(logPath, 'utf8');
  if (raw === '') return { events: [], lineCount: 0 };

  const lines = raw.split('\n');
  const hasTrailingNewline = lines[lines.length - 1] === '';
  if (hasTrailingNewline) lines.pop();
  if (!hasTrailingNewline) {
    throw new BindingError(
      `로그 마지막 줄(${lines.length}번째 줄)이 개행 없이 끊겼습니다: ${logPath}. ${INCOMPLETE_HINT}`,
      { line: lines.length }
    );
  }

  const events = [];
  const seen = new Map();
  lines.forEach((line, index) => {
    const lineNo = index + 1;
    if (line.trim() === '') {
      throw new BindingError(`로그 ${lineNo}번째 줄이 비어 있습니다: ${logPath}. ${INCOMPLETE_HINT}`, { line: lineNo });
    }
    let event;
    try {
      event = JSON.parse(line);
    } catch (err) {
      throw new BindingError(
        `로그 ${lineNo}번째 줄이 불완전하거나 JSON이 아닙니다: ${logPath} — ${err.message}. ${INCOMPLETE_HINT}`,
        { line: lineNo }
      );
    }
    if (!event || typeof event !== 'object' || Array.isArray(event)) {
      throw new BindingError(`로그 ${lineNo}번째 줄이 이벤트 객체가 아닙니다: ${logPath}. ${INCOMPLETE_HINT}`, { line: lineNo });
    }
    if (!event.eventId) {
      throw new BindingError(`로그 ${lineNo}번째 줄에 eventId가 없습니다: ${logPath}.`, { line: lineNo });
    }
    const body = canonicalJson(event);
    const prior = seen.get(event.eventId);
    if (prior) {
      if (prior.body !== body) {
        throw new BindingError(
          `같은 eventId(${event.eventId})가 서로 다른 내용으로 두 번 기록됐습니다 (${prior.line}번째 줄, ${lineNo}번째 줄).`,
          { line: lineNo }
        );
      }
      return; // 같은 내용의 재시도 — 한 번만 센다
    }
    seen.set(event.eventId, { body, line: lineNo });
    events.push(event);
  });

  return { events, lineCount: lines.length };
}

/**
 * 로그 내용 검증. `{ failures, warnings }`를 반환한다(던지지 않음).
 * 허용값(§4-7-3)은 실패다 — 어느 섹션의 변경인지 알 수 없는 데이터는 손상이다.
 */
function validateEvents(events) {
  const problems = [];
  const warnings = [];
  const issuedBy = new Map();
  const byId = new Map();
  const issuedScreens = new Set();

  events.forEach((event, index) => {
    const at = `이벤트 ${index + 1} (${event.eventId})`;
    if (!event.operationId) {
      problems.push(`${at}: operationId가 없습니다 — 어느 작업이 남긴 이벤트인지 알 수 없습니다(§4-7-3).`);
    }
    const roomIssue = roomProblem(event.actorRoom, at);
    if (roomIssue) problems.push(roomIssue);
    const versionIssue = versionIdProblem(event.versionId, at);
    if (versionIssue) problems.push(versionIssue);
    if (!OPS.includes(event.op)) {
      problems.push(`${at}: 알 수 없는 op \`${event.op}\` (허용: ${OPS.join('/')})`);
      return;
    }
    byId.set(event.eventId, index);

    if (event.op === 'apply') {
      const source = event.payload && event.payload.sourceEventId;
      if (!source) {
        problems.push(`${at}: apply에 payload.sourceEventId가 없습니다.`);
      } else if (!byId.has(source) || byId.get(source) >= index) {
        problems.push(`${at}: apply의 sourceEventId \`${source}\`가 앞선 실제 이벤트를 가리키지 않습니다.`);
      } else {
        const confirmIssue = manualConfirmProblem(event, events[byId.get(source)], at);
        if (confirmIssue) problems.push(confirmIssue);
      }
      return;
    }

    // applyRooms(§4-7-3): 변경 이벤트에 필수, 원소는 허용값만
    if (!Array.isArray(event.applyRooms) || event.applyRooms.length === 0) {
      problems.push(`${at}: 변경 이벤트에 applyRooms(비어 있지 않은 정수 배열)가 없습니다 (받은 값: ${JSON.stringify(event.applyRooms)}).`);
    } else {
      const bad = event.applyRooms.filter((r) => !isAllowedRoom(r));
      if (bad.length) {
        problems.push(`${at}: applyRooms에 허용되지 않은 값 ${JSON.stringify(bad)}가 있습니다 — 허용값: 2(기획섹션) · 3(퍼블리싱섹션)(정수).`);
      }
    }

    if (!KINDS.includes(event.kind)) {
      problems.push(`${at}: 알 수 없는 kind \`${event.kind}\` (허용: ${KINDS.join('/')})`);
      return;
    }
    if (event.id === undefined || event.id === null || event.id === '') {
      problems.push(`${at}: id가 없습니다.`);
      return;
    }
    if (event.kind === 'screen') {
      if (event.screenId) problems.push(`${at}: kind:screen 이벤트에는 screenId 필드를 두지 않습니다.`);
      if (event.op === 'issue' && event.actorRoom !== 2) {
        problems.push(`${at}: 화면 ID는 기획섹션(2번)만 발급합니다 (actorRoom=${event.actorRoom}).`);
      }
    } else if (!event.screenId) {
      problems.push(`${at}: kind:${event.kind} 이벤트에 screenId가 없습니다.`);
      return;
    } else if (!issuedScreens.has(event.screenId)) {
      problems.push(`${at}: 발급되지 않은 화면 \`${event.screenId}\`을 참조합니다.`);
    }
    if (event.screenRef) problems.push(`${at}: screenRef는 manifest 전용 필드이며 로그에 나타날 수 없습니다.`);

    if (event.op === 'issue') {
      const key = eventKey(event);
      const prior = issuedBy.get(key);
      if (prior && prior !== event.eventId) {
        problems.push(`${at}: 식별자 충돌 — \`${key}\`를 이미 이벤트 ${prior}가 발급했습니다.`);
      } else {
        issuedBy.set(key, event.eventId);
      }
      if (event.kind === 'screen') issuedScreens.add(event.id);
    }
  });

  return { failures: problems, warnings };
}

/**
 * 결번 무효화 판정용 색인(§4-7-5): `(screenId, kind, id)`별 마지막 `delete` 위치와
 * 화면별 `delete` 위치. 그 이전의 해당 식별자 이벤트는 "미반영"이 아니라 "무효화"다.
 */
function deletionIndexes(events) {
  const byKey = new Map();
  const byScreen = new Map();
  events.forEach((event, index) => {
    if (event.op !== 'delete') return;
    byKey.set(eventKey(event), index);
    if (event.kind === 'screen') byScreen.set(event.id, index);
  });
  return { byKey, byScreen };
}

/** 이 이벤트가 이후의 `delete`로 무효화됐는가. `delete` 이벤트 자신은 무효화되지 않는다. */
function isInvalidated(event, index, indexes) {
  const deletedAt = indexes.byKey.get(eventKey(event));
  if (deletedAt !== undefined && index < deletedAt) return true;
  const screenId = event.kind === 'screen' ? event.id : event.screenId;
  const screenDeletedAt = indexes.byScreen.get(screenId);
  return screenDeletedAt !== undefined && index < screenDeletedAt;
}

/**
 * 추가하려는 이벤트가 로그 규칙을 지키는지 — 기존 로그 + 추가분 전체 후보를 검증한다(§4-7-3 저장 관문).
 * 실패하면 BindingError를 던지고 아무것도 쓰지 않는다. 쓰기 전 사전 점검에도 쓴다.
 */
function checkAppendable(logPath, events) {
  const { events: existing } = readLog(logPath);
  const { failures } = validateEvents([...existing, ...events]);
  if (failures.length) {
    throw new BindingError(
      '로그 관문: 추가하려는 이벤트가 로그 규칙을 어겨 아무것도 쓰지 않았습니다(로그 길이 불변):\n- ' + failures.join('\n- '),
      { failures }
    );
  }
}

/**
 * **로그 append의 유일한 관문**(§4-7-3). 호출자가 registry.lock을 쥔 상태에서 부른다.
 * 기존 로그를 읽어 `[...기존, ...추가]` 전체를 검증하고, 실패가 하나라도 있으면 쓰지 않는다.
 * commit·apply(와 이를 부르는 recover)의 모든 로그 쓰기가 이 함수만 쓴다.
 */
/** 로그에 덧붙이고 **실제로 쓴 텍스트**를 돌려준다(체크포인트 반영 중 대조의 기대 로그 = 체크포인트 로그 바이트 + 이 텍스트). */
function appendEvents(logPath, events) {
  if (events.length === 0) return '';
  checkAppendable(logPath, events);
  const text = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
  const fd = fs.openSync(logPath, 'a');
  try {
    fs.appendFileSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return text;
}

module.exports = { OPS, KINDS, confirmKind, eventKey, readLog, validateEvents, checkAppendable, appendEvents, deletionIndexes, isInvalidated };
