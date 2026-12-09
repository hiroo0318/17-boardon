'use strict';

const { canonicalJson, sha256, writeJsonAtomic, readJson } = require('./util');

const SCREEN_ID_RE = /^(.+)-(\d+)-00$/;

function parseScreenId(screenId) {
  const m = SCREEN_ID_RE.exec(String(screenId));
  if (!m) return null;
  return { prefix: m[1], no: Number(m[2]) };
}

function formatScreenId(prefix, no) {
  return `${prefix}-${String(no).padStart(2, '0')}-00`;
}

function emptyScreen(event) {
  return {
    name: (event && event.payload && event.payload.name) || null,
    path: (event && event.payload && event.payload.path) || null,
    issuedBy: event ? event.eventId : null,
    markers: {},
    nextAvailable: 1,
    states: {},
    overlays: {}
  };
}

function ensureScreen(registry, screenId) {
  if (!registry.screens[screenId]) registry.screens[screenId] = emptyScreen(null);
  return registry.screens[screenId];
}

function bucketOf(screen, kind) {
  if (kind === 'marker') return screen.markers;
  if (kind === 'state') return screen.states;
  if (kind === 'overlay') return screen.overlays;
  return null;
}

/** 로그를 재생해 레지스트리 본문(해시 제외)을 만든다. */
function replay(events) {
  const registry = { revision: events.length, nextScreenNo: {}, screens: {} };

  for (const event of events) {
    if (event.op === 'apply' || event.op === 'change') continue;

    if (event.kind === 'screen') {
      const screenId = event.id;
      if (event.op === 'issue') {
        const existing = registry.screens[screenId];
        const record = emptyScreen(event);
        if (existing) {
          record.markers = existing.markers;
          record.states = existing.states;
          record.overlays = existing.overlays;
          record.nextAvailable = existing.nextAvailable;
        }
        registry.screens[screenId] = record;
        const parsed = parseScreenId(screenId);
        if (parsed) {
          const current = registry.nextScreenNo[parsed.prefix] || 1;
          registry.nextScreenNo[parsed.prefix] = Math.max(current, parsed.no + 1);
        }
      } else if (event.op === 'relabel') {
        const screen = ensureScreen(registry, screenId);
        screen.name = event.payload && event.payload.newTitle !== undefined ? event.payload.newTitle : screen.name;
      } else if (event.op === 'delete') {
        const screen = ensureScreen(registry, screenId);
        screen.deleted = true;
        screen.deletedBy = event.eventId;
        // 화면 삭제는 하위 마커·상태·오버레이를 개별 이벤트 없이 함께 비활성으로 파생시킨다
        for (const kind of ['markers', 'states', 'overlays']) {
          for (const record of Object.values(screen[kind])) {
            if (!record.deleted) {
              record.deleted = true;
              record.deletedBy = event.eventId;
            }
          }
        }
      }
      continue;
    }

    const screen = ensureScreen(registry, event.screenId);
    const bucket = bucketOf(screen, event.kind);
    if (!bucket) continue;
    const id = String(event.id);

    if (event.op === 'issue') {
      const payload = event.payload || {};
      bucket[id] = {
        title: event.kind === 'marker' ? payload.title || null : undefined,
        label: event.kind === 'marker' ? undefined : payload.label || null,
        actorRoom: event.actorRoom,
        issuedBy: event.eventId
      };
      if (event.kind === 'marker') {
        const num = Number(id);
        if (Number.isInteger(num)) screen.nextAvailable = Math.max(screen.nextAvailable, num + 1);
      }
      if (screen.deleted) {
        bucket[id].deleted = true;
        bucket[id].deletedBy = screen.deletedBy;
      }
    } else if (event.op === 'relabel') {
      const record = bucket[id] || (bucket[id] = { actorRoom: event.actorRoom, issuedBy: null });
      const next = event.payload && event.payload.newTitle;
      if (event.kind === 'marker') record.title = next !== undefined ? next : record.title;
      else record.label = next !== undefined ? next : record.label;
    } else if (event.op === 'delete') {
      const record = bucket[id] || (bucket[id] = { actorRoom: event.actorRoom, issuedBy: null });
      record.deleted = true;
      record.deletedBy = event.eventId;
    }
  }

  // undefined 필드 제거 (정규 JSON·해시 안정성)
  for (const screen of Object.values(registry.screens)) {
    for (const kind of ['markers', 'states', 'overlays']) {
      for (const [id, record] of Object.entries(screen[kind])) {
        for (const key of Object.keys(record)) if (record[key] === undefined) delete record[key];
        screen[kind][id] = record;
      }
    }
  }

  return registry;
}

function hashOf(registry) {
  const body = { ...registry };
  delete body.hash;
  return sha256(canonicalJson(body));
}

/** 해시가 붙은 완성 레지스트리. */
function build(events) {
  const registry = replay(events);
  registry.hash = hashOf(registry);
  return registry;
}

function emptyRegistry() {
  return build([]);
}

function writeRegistry(file, registry) {
  writeJsonAtomic(file, registry);
}

function readRegistry(file) {
  return readJson(file);
}

/** 활성(삭제되지 않은) 식별자인지. */
function isActive(record) {
  return !!record && record.deleted !== true;
}

module.exports = {
  parseScreenId,
  formatScreenId,
  replay,
  build,
  hashOf,
  emptyRegistry,
  writeRegistry,
  readRegistry,
  isActive,
  bucketOf
};
