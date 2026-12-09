'use strict';

const { BindingError, ensureInitialized, parseRoomArg } = require('../util');
const logLib = require('../log');
const registryLib = require('../registry');
const scopeLib = require('../scope');

const CHANGE_OPS = ['issue', 'relabel', 'delete', 'change'];
const KIND_LABEL = { screen: '화면', marker: '마커', state: '상태', overlay: '오버레이' };

function screenIdOf(event) {
  return event.kind === 'screen' ? event.id : event.screenId;
}

/**
 * 섹션 R의 대기 목록 = 변경 이벤트 중 R의 apply가 없는 것.
 * 화면이 삭제된 식별자의 이전 이벤트는 제외한다.
 */
function pendingItems(events, room) {
  const appliedByRoom = new Set();
  events.forEach((event) => {
    if (event.op === 'apply' && Number(event.actorRoom) === Number(room)) {
      appliedByRoom.add(event.payload && event.payload.sourceEventId);
    }
  });

  // 결번 처리된 식별자·삭제된 화면의 이전 이벤트는 대기에서 제외한다(§4-7-5)
  const indexes = logLib.deletionIndexes(events);

  // 보상된 원 이벤트: 그것을 되돌리는 보상 이벤트(payload.compensatesEventId)를 이 섹션이 반영했으면
  // 원 이벤트도 이 섹션의 대기에서 사라진다(§4-7-6 — "pending이던 섹션도 되돌림을 반영했다고 기록해야
  // 대기에서 사라진다"). delete로 되돌린 issue는 결번 규칙으로도 빠지지만, relabel·change는 이 규칙으로만 빠진다.
  const compensatedByRoom = new Set();
  events.forEach((event) => {
    const original = event.payload && event.payload.compensatesEventId;
    if (original && CHANGE_OPS.includes(event.op) && appliedByRoom.has(event.eventId)) compensatedByRoom.add(original);
  });

  const items = [];
  events.forEach((event, index) => {
    if (!CHANGE_OPS.includes(event.op)) return;
    if (appliedByRoom.has(event.eventId)) return;
    if (compensatedByRoom.has(event.eventId)) return;
    if (logLib.isInvalidated(event, index, indexes)) return;
    const screenId = screenIdOf(event);
    items.push({
      eventId: event.eventId,
      op: event.op,
      kind: event.kind,
      id: String(event.id),
      screenId,
      actorRoom: event.actorRoom,
      versionId: event.versionId || null,
      queueItemId: event.queueItemId || null,
      payload: event.payload || {}
    });
  });
  return items;
}

function titleOf(registry, item) {
  if (item.kind === 'screen') {
    const screen = registry.screens[item.id];
    return (screen && screen.name) || (item.payload && item.payload.name) || '';
  }
  const screen = registry.screens[item.screenId];
  const record = screen ? registryLib.bucketOf(screen, item.kind)[item.id] : null;
  if (record) return record.title || record.label || '';
  return (item.payload && (item.payload.title || item.payload.label)) || '';
}

function renderBullet(registry, item) {
  const who = `(${({2:'기획섹션',3:'퍼블리싱섹션'})[item.actorRoom] || item.actorRoom+'번'}, ${item.versionId || '버전 미상'})`;
  const label = KIND_LABEL[item.kind] || item.kind;
  const title = titleOf(registry, item);
  const quoted = title ? ` "${title}"` : '';
  const head = `${label} ${item.id}${quoted}`;
  const payload = item.payload || {};

  if (item.op === 'issue') {
    const note = payload.note || payload.description || '';
    return `- [issue ${item.eventId}] ${head}${note ? ` — ${note}` : ''} ${who}`;
  }
  if (item.op === 'relabel') {
    return `- [relabel ${item.eventId}] ${label} ${item.id} "${payload.previousTitle || ''}" → "${payload.newTitle || ''}" ${who}`;
  }
  if (item.op === 'delete') {
    return `- [delete ${item.eventId}] ${head}${payload.reason ? ` — ${payload.reason}` : ''} ${who}`;
  }
  const detail =
    payload.before !== undefined || payload.after !== undefined
      ? `before: ${payload.before || '-'} / after: ${payload.after || '-'}`
      : payload.description || '';
  const tag = payload.changeType ? `change ${item.eventId} ${payload.changeType}` : `change ${item.eventId}`;
  return `- [${tag}] ${head}${detail ? ` — ${detail}` : ''} ${who}`;
}

function renderMarkdown(registry, items, room, scope = null) {
  const scopePart = scope ? ` · 범위 ${scope.join(', ')}` : '';
  const lines = [`# ${({2:'기획섹션',3:'퍼블리싱섹션'})[room] || room+'번 섹션'} 반영 대기 — binding revision ${registry.revision} 기준${scopePart}`];
  if (items.length === 0) {
    lines.push('', '대기 중인 항목이 없습니다.');
    return lines.join('\n') + '\n';
  }

  const order = [];
  const grouped = new Map();
  for (const item of items) {
    if (!grouped.has(item.screenId)) {
      grouped.set(item.screenId, []);
      order.push(item.screenId);
    }
    grouped.get(item.screenId).push(item);
  }

  for (const screenId of order) {
    const group = grouped.get(screenId);
    const screenIssue = group.find((i) => i.kind === 'screen' && i.op === 'issue');
    const screen = registry.screens[screenId];
    const name = (screen && screen.name) || (screenIssue && screenIssue.payload.name) || '';
    const suffix = screenIssue ? ` (신규 화면, issue ${screenIssue.eventId})` : '';
    lines.push(`## ${screenId}${name ? ` ${name}` : ''}${suffix}`);
    for (const item of group) {
      if (item === screenIssue) continue;
      lines.push(renderBullet(registry, item));
    }
  }
  return lines.join('\n') + '\n';
}

function run(paths, options = {}) {
  ensureInitialized(paths);
  if (options.room === undefined || options.room === null) throw new BindingError('pending에는 --room이 필요합니다 (2 또는 3).');
  const room = parseRoomArg(options.room, '--room');
  const format = options.format || 'md';
  if (!['md', 'json'].includes(format)) throw new BindingError(`알 수 없는 --format ${format} (md|json)`);
  // 채널 범위 필터(§4-7-8, 2026-09-28): 선택. 없으면 전체(불변). 문법 위반·미등록 접두어는 오류
  const scope = Object.prototype.hasOwnProperty.call(options, 'scope') ? scopeLib.parseScopeArg(options.scope) : null;

  const { events } = logLib.readLog(paths.logFile);
  const registry = registryLib.build(events);
  let items = pendingItems(events, room);
  if (scope) {
    const missing = scopeLib.unregisteredPrefixes(scope, registry);
    if (missing.length) throw new BindingError(scopeLib.unregisteredMessage(missing, registry));
    const inScope = scopeLib.makeInScope(scope);
    items = items.filter((item) => inScope(item.screenId));
  }

  if (format === 'json') return scope ? { room, revision: registry.revision, scope, items } : { room, revision: registry.revision, items };
  return { __text: renderMarkdown(registry, items, room, scope) };
}

module.exports = { run, pendingItems, renderMarkdown };
