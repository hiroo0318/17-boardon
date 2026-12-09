'use strict';

const fs = require('node:fs');
const { SyncDiffError, callPending, callIds } = require('./child');
const { readConsistentRegistry } = require('./registry');
const { verifyIntegrity, checkRevisions } = require('./status');
const scopeLib = require('./scope');

const CLASSES = ['일치', '대기', '대기(삭제)', '누락', '결번 잔존', '미등록'];
const DRIFT = new Set(['누락', '결번 잔존', '미등록']);
const BUCKET = { marker: 'markers', state: 'states', overlay: 'overlays' };

const keyOf = (screenId, kind, id) => `${screenId}\u0000${kind}\u0000${id}`;

function artifactEntries(ids) {
  const map = new Map();
  ids.screens.forEach((screenId) => map.set(keyOf(screenId, 'screen', screenId), { screenId, kind: 'screen', id: screenId }));
  for (const [kind, field] of [['marker', 'markers'], ['state', 'states'], ['overlay', 'overlays']]) {
    for (const [screenId, list] of Object.entries(ids[field])) {
      list.forEach((id) => map.set(keyOf(screenId, kind, String(id)), { screenId, kind, id: String(id) }));
    }
  }
  return map;
}

function registryEntries(registry, inScope) {
  const map = new Map();
  for (const [screenId, screen] of Object.entries(registry.screens)) {
    if (!inScope(screenId)) continue;
    map.set(keyOf(screenId, 'screen', screenId), { screenId, kind: 'screen', id: screenId, deleted: screen.deleted === true, title: screen.name || null });
    for (const [kind, field] of Object.entries(BUCKET)) {
      for (const [id, record] of Object.entries(screen[field] || {})) {
        map.set(keyOf(screenId, kind, id), { screenId, kind, id, deleted: record.deleted === true, title: (kind === 'marker' ? record.title : record.label) || null });
      }
    }
  }
  return map;
}

/** 섹션 대기 목록의 (식별자 → op 집합). 화면 `delete`는 그 화면 키에 걸린다. */
function pendingOps(items) {
  const map = new Map();
  for (const item of items) {
    const key = keyOf(item.screenId, item.kind, item.id);
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(item.op);
  }
  return map;
}

/** 계약 §4B-5 분류 표 그대로. 섹션별로 독립 판정한다. */
function classify(reg, art, pending) {
  const has = (key, op) => pending.has(key) && pending.get(key).has(op);
  const items = [];
  const keys = new Set([...reg.keys(), ...art.keys()]);
  for (const key of keys) {
    const r = reg.get(key);
    const a = art.get(key);
    const base = r || a;
    let cls;
    if (!r) cls = '미등록';
    else if (!r.deleted) cls = a ? '일치' : has(key, 'issue') ? '대기' : '누락';
    else if (!a) continue; // 결번이고 산출물에도 없다 — 정상
    else cls = has(key, 'delete') || has(keyOf(base.screenId, 'screen', base.screenId), 'delete') ? '대기(삭제)' : '결번 잔존';
    items.push({ screenId: base.screenId, kind: base.kind, id: base.id, class: cls, registryTitle: r ? r.title : null });
  }
  const order = (i) => [i.screenId, scopeLib.KIND_ORDER.indexOf(i.kind), i.kind === 'screen' ? '' : i.id];
  items.sort((x, y) => {
    const [ax, bx, cx] = order(x);
    const [ay, by, cy] = order(y);
    return ax < ay ? -1 : ax > ay ? 1 : bx - by || String(cx).localeCompare(String(cy), 'en', { numeric: true });
  });
  return items;
}

/** 같은 섹션·화면·종류에서 `미등록`과 (`누락` ∪ `대기`)가 둘 다 있으면 후보 묶음. 짝을 정하지 않는다. */
function candidatesOf(section, items) {
  const groups = new Map();
  for (const item of items) {
    if (!['미등록', '누락', '대기'].includes(item.class)) continue;
    const screenId = item.kind === 'screen' ? null : item.screenId;
    const key = `${screenId}\u0000${item.kind}`;
    if (!groups.has(key)) groups.set(key, { section, screenId, kind: item.kind, unregistered: [], absent: [] });
    const group = groups.get(key);
    if (item.class === '미등록') group.unregistered.push(item.id);
    else group.absent.push({ id: item.id, class: item.class, registryTitle: item.registryTitle });
  }
  return [...groups.values()].filter((g) => g.unregistered.length && g.absent.length);
}

function readInput(context, room2, room3) {
  const inputs = [];
  if (room2) {
    let stat;
    try {
      stat = fs.statSync(room2);
    } catch (err) {
      throw new SyncDiffError(`인자 오류: --room2 경로를 읽지 못했다(${room2}): ${err.message}`);
    }
    const isDir = stat.isDirectory();
    inputs.push({ section: 2, kind: isDir ? 'desc-dir' : 'spec-html', path: room2, ids: callIds(context, isDir ? 'desc-verify' : 'spec-verify', room2) });
  }
  if (room3) inputs.push({ section: 3, kind: 'channel', path: room3, ids: callIds(context, 'pub-verify', room3) });
  return inputs;
}

/** 레지스트리와 두 섹션 산출물의 식별자를 대조한다(§4B-5). 읽기 전용, 제목 대조·짝 정하기 없음. */
function diff(context, { binding, room2, room3, scope: scopeArg }) {
  if (!room2 && !room3) throw new SyncDiffError('인자 오류: --room2·--room3 중 하나 이상이 필요하다.');
  if (room3 && scopeArg) throw new SyncDiffError('인자 오류: --room3이 있으면 범위는 퍼블 폴더 structure.yml screenPrefixes다 — --scope를 함께 줄 수 없다(범위의 출처는 하나).');

  const verified = verifyIntegrity(context, binding);
  const registry = readConsistentRegistry(binding, verified);
  if (context.hooks && context.hooks.afterRegistryRead) context.hooks.afterRegistryRead(registry);

  const candidate = room3 ? scopeLib.channelScope(room3) : scopeArg || null;
  const scope = scopeLib.resolveScope(registry, candidate, room3 ? '퍼블 폴더 structure.yml screenPrefixes' : '--scope');
  const inScope = scopeLib.makeInScope(scope);

  const inputs = readInput(context, room2, room3);
  const pendings = {};
  const lists = [];
  for (const input of inputs) {
    pendings[input.section] = callPending(context, binding, input.section, scope);
    lists.push(pendings[input.section]);
  }
  checkRevisions(verified, lists);

  const reg = registryEntries(registry, inScope);
  const sections = {};
  const items = [];
  const candidates = [];
  const outOfScope = {};
  for (const input of inputs) {
    const all = artifactEntries(input.ids);
    const art = new Map([...all].filter(([, e]) => inScope(e.screenId)));
    outOfScope[input.section] = all.size - art.size;
    const classified = classify(reg, art, pendingOps(pendings[input.section].items));
    const counts = Object.fromEntries(CLASSES.map((c) => [c, 0]));
    classified.forEach((i) => (counts[i.class] += 1));
    sections[input.section] = { counts, input: { kind: input.kind, path: input.path, identifiers: art.size } };
    classified.forEach((i) => items.push({ section: input.section, ...i }));
    candidates.push(...candidatesOf(input.section, classified));
  }
  const drift = items.some((i) => DRIFT.has(i.class));
  return {
    ok: !drift,
    revision: verified.revision,
    hash: verified.hash,
    scope,
    pendingManifests: verified.pendingManifests,
    sections,
    items,
    candidates,
    outOfScope,
    registry
  };
}

module.exports = { diff, classify, CLASSES, DRIFT };
