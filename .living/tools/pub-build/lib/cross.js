'use strict';

/**
 * 빌드 교차 검증(§4-8 "빌드 교차 검증 — 정의(2026-09-27 확정)"). 두 섹션을 모두 읽는 유일한 지점.
 * 최종 인계본(--desc/--desc-dir)에서만, pub-verify(빌드용) 통과 뒤·산출물 생성 전에 실행한다. 레지스트리가 심판이다.
 *
 * input: { model(채널), desc: {order, screens}(기획 원본 §4B-3), registry, events(로그), descPages?: {screenId: page}(흐름 B),
 *   scope?: [prefix…](채널 범위 — structure.yml screenPrefixes, §4-8 "①~⑥ 모두 빌드 대상 채널 범위") }
 * 반환: { failures: ["① …", …], passed: [{rule, label}] } — 실패가 하나라도 있으면 호출자가 BuildError(산출물 없음).
 * ⑤(역방향 반영)·⑥(정방향 반영)는 바인딩 CLI `pending` 결과만 쓰므로 build.js가 CLI로 판정한다 — 라벨만 여기 둔다(REVERSE_RULE·FORWARD_RULE).
 */

const { prefixOf } = require('../../pub-common/lib/scope');

const RULES = [
  { rule: 'cross-1', no: '①', label: '교차 검증 ① 화면별 마커 삼중 일치(페이지 `data-m` = `map.yml` markers = 기획 원본 markers)' },
  { rule: 'cross-2', no: '②', label: '교차 검증 ② 상태·오버레이(`map.yml` = 레지스트리 활성 집합, 원본 태그 ∈ 그 집합)' },
  { rule: 'cross-3', no: '③', label: '교차 검증 ③ 화면 ↔ 경로(원본 화면 = 퍼블 화면, 흐름 B는 `.desc.md` page = `map.yml` page, 퍼블 범위 밖 화면 없음)' },
  { rule: 'cross-4', no: '④', label: '교차 검증 ④ 양쪽 반영(두 섹션이 apply한 화면·마커 issue 존재·delete 부재) + 빌드 제목 대조(기획섹션이 apply한 모든 활성 마커) — 퍼블 범위 안 화면만' }
];
const REVERSE_RULE = {
  rule: 'cross-5',
  no: '⑤',
  label: '교차 검증 ⑤ 역방향 반영(퍼블 범위 안 퍼블리싱섹션 발생 변경 중 기획섹션 미반영 0 — `binding pending --room 2 --scope`)'
};
const FORWARD_RULE = {
  rule: 'cross-6',
  no: '⑥',
  label: '교차 검증 ⑥ 정방향 반영(퍼블 범위 안 기획섹션 발생 변경 중 퍼블리싱섹션 미반영 0 — `binding pending --room 3 --scope`)'
};

/** 채널 범위 필터. scope가 없으면 전체(단일 접두어 레지스트리 — 다접두어면 pub-verify가 이미 막았다). */
function scopeFilter(scope) {
  if (!scope) return () => true;
  const set = new Set(scope);
  return (screenId) => set.has(prefixOf(screenId));
}

function normalizeTitle(text) {
  return String(text === undefined || text === null ? '' : text).replace(/\s+/g, ' ').trim();
}

function activeKeys(bucket) {
  return Object.entries(bucket || {}).filter(([, r]) => !r.deleted).map(([k]) => k).sort();
}

function diffList(a, b) {
  return [...a].filter((x) => !b.has(x));
}

/** 채널 화면 페이지 → { screenId: { file, markers:Set, mapMarkers:Set, states:Set, overlays:Set, mapPage } } */
function channelScreens(model) {
  const out = {};
  for (const page of model.pages) {
    if (page.preview || !page.screenId) continue;
    const map = model.maps.get(page.file);
    const data = (map && map.data) || {};
    out[page.screenId] = {
      file: page.file,
      markers: new Set(page.markers.map((m) => String(m.id))),
      mapMarkers: new Set(Object.keys(data.markers && typeof data.markers === 'object' ? data.markers : {}).map(String)),
      states: new Set(Object.keys(data.states && typeof data.states === 'object' ? data.states : {})),
      overlays: new Set(Object.keys(data.overlays && typeof data.overlays === 'object' ? data.overlays : {})),
      mapPage: data.page === undefined ? null : String(data.page)
    };
  }
  return out;
}

/** 기획 원본 → { screenId: { markers:Set, states:Set(태그, default 제외), overlays:Set, titles:{n: title} } } */
function descScreens(desc) {
  const out = {};
  for (const [screenId, entry] of Object.entries(desc.screens || {})) {
    const markers = entry.markers || {};
    const states = new Set();
    const overlays = new Set();
    const tagged = [];
    for (const [n, m] of Object.entries(markers)) {
      const tokens = m && m.state ? String(m.state).split(/\s+/).filter(Boolean) : [];
      tokens.forEach((t) => t !== 'default' && states.add(t));
      if (m && m.overlay) overlays.add(String(m.overlay));
      tagged.push({ n, states: tokens, overlay: m && m.overlay ? String(m.overlay) : null });
    }
    out[screenId] = {
      markers: new Set(Object.keys(markers).map(String)),
      states,
      overlays,
      tagged,
      titles: Object.fromEntries(Object.entries(markers).map(([n, m]) => [String(n), normalizeTitle(m && m.title)]))
    };
  }
  return out;
}

function crossCheck(input) {
  const { model, desc, registry, events } = input;
  const failures = [];
  const fail = (no, m) => failures.push(`${no} ${m}`);
  const ch = channelScreens(model);
  const ds = descScreens(desc);
  const regScreens = (registry && registry.screens) || {};
  const inScope = scopeFilter(input.scope);
  const scopeText = input.scope ? input.scope.join(', ') : '';

  // ③ 범위(계약 §2-1, 2026-10-23): 퍼블 폴더의 화면은 모두 이 퍼블 종류 범위 안이어야 한다. 기획서(프로젝트 하나)에는 다른 종류 화면이 있을 수 있다 —
  // 기록의 다른 종류 접두어 화면은 오류가 아니다(빌드가 디스크립션을 이 종류로 거를 때 이미 뺐고, 여기 남아도 조용히 뺀다). 어느 종류에도 등록되지 않은 접두어 화면만 오류다.
  // 범위 밖 화면은 ①②③④ 비교에서 뺀다. registered가 없으면(관문 세션 밖 — structure.yml 범위만) 이전처럼 기획 원본의 범위 밖 화면도 오류다.
  const registered = input.registered ? new Set(input.registered) : null;
  const where = input.kindLabel ? `${input.kindLabel} 퍼블 종류 범위(접두어 [${scopeText}])` : `퍼블 범위(structure.yml screenPrefixes [${scopeText}])`;
  for (const id of Object.keys(ds)) {
    if (inScope(id)) continue;
    if (registered && registered.has(prefixOf(id))) { delete ds[id]; continue; }
    fail('③', registered ? `${id}: 기획서 화면의 접두어 ${prefixOf(id) || '?'}가 프로젝트 기록의 어느 퍼블 종류(Front/Admin)에도 없다.` : `${id}: 기획서의 화면이 ${where} 밖이다.`);
    delete ds[id];
  }
  for (const id of Object.keys(ch)) {
    if (inScope(id)) continue;
    fail('③', `${id}(${ch[id].file}): 퍼블 폴더의 화면이 ${where} 밖이다.`);
    delete ch[id];
  }

  // ③ 화면 ↔ 경로(먼저 보고 — 짝이 없는 화면은 ①·②에서 비교할 수 없다)
  const chIds = new Set(Object.keys(ch));
  const dsIds = new Set(Object.keys(ds));
  diffList(dsIds, chIds).forEach((id) => fail('③', `${id}: 기획 원본에만 있는 화면이다 — 퍼블 폴더에 화면 페이지가 없다.`));
  diffList(chIds, dsIds).forEach((id) => fail('③', `${id}(${ch[id].file}): 퍼블 폴더에만 있는 화면이다 — 기획 원본에 없다.`));
  if (input.descPages) {
    for (const [id, page] of Object.entries(input.descPages)) {
      if (!ch[id]) continue;
      if (page !== ch[id].mapPage) fail('③', `${id}: .desc.md page \`${page}\` ≠ map.yml page \`${ch[id].mapPage}\`(${ch[id].file}).`);
    }
  }

  for (const id of [...chIds].filter((x) => dsIds.has(x)).sort()) {
    const c = ch[id];
    const d = ds[id];
    // ① 마커 삼중 일치 — 양방향 차이를 번호로
    const all = new Set([...c.markers, ...c.mapMarkers, ...d.markers]);
    for (const n of [...all].sort((a, b) => Number(a) - Number(b))) {
      const where = [c.markers.has(n), c.mapMarkers.has(n), d.markers.has(n)];
      if (where.every(Boolean)) continue;
      const mark = (v) => (v ? 'O' : 'X');
      fail('①', `${id} 마커 ${n}: 페이지 data-m ${mark(where[0])} / map.yml ${mark(where[1])} / 기획 원본 ${mark(where[2])}.`);
    }
    // ② 상태·오버레이 — map.yml 키 = 레지스트리 활성 집합, 원본 태그 ∈ 그 집합(∪ default)
    const reg = regScreens[id] && !regScreens[id].deleted ? regScreens[id] : null;
    const regStates = new Set(reg ? activeKeys(reg.states) : []);
    const regOverlays = new Set(reg ? activeKeys(reg.overlays) : []);
    diffList(c.states, regStates).forEach((s) => fail('②', `${id}: map.yml 상태 \`${s}\`가 레지스트리 활성 상태가 아니다.`));
    diffList(regStates, c.states).forEach((s) => fail('②', `${id}: 레지스트리 활성 상태 \`${s}\`가 map.yml states에 없다.`));
    diffList(c.overlays, regOverlays).forEach((o) => fail('②', `${id}: map.yml 오버레이 \`${o}\`가 레지스트리 활성 오버레이가 아니다.`));
    diffList(regOverlays, c.overlays).forEach((o) => fail('②', `${id}: 레지스트리 활성 오버레이 \`${o}\`가 map.yml overlays에 없다.`));
    for (const t of d.tagged) {
      t.states.filter((s) => s !== 'default' && !regStates.has(s)).forEach((s) => fail('②', `${id} 마커 ${t.n}: 기획 원본 태그 (state: ${s})가 레지스트리 활성 상태(${[...regStates].join(', ') || '없음'} ∪ default)에 없다.`));
      if (t.overlay && !regOverlays.has(t.overlay)) fail('②', `${id} 마커 ${t.n}: 기획 원본 태그 (overlay: ${t.overlay})가 레지스트리 활성 오버레이에 없다.`);
    }
  }

  // ④ 두 섹션이 모두 apply한 이벤트의 양쪽 반영
  failures.push(...bothSidesApplied({ events, ch, ds, regScreens, inScope }));

  const failedNos = new Set(failures.map((f) => f.slice(0, 1)));
  const passed = RULES.filter((r) => !failedNos.has(r.no)).map(({ rule, label }) => ({ rule, label }));
  return { failures, passed };
}

function bothSidesApplied({ events, ch, ds, regScreens, inScope = () => true }) {
  const failures = [];
  const byRoom = { 2: new Set(), 3: new Set() };
  events.forEach((e) => {
    if (e.op === 'apply' && (Number(e.actorRoom) === 2 || Number(e.actorRoom) === 3)) byRoom[Number(e.actorRoom)].add(e.payload && e.payload.sourceEventId);
  });
  const both = (e) => byRoom[2].has(e.eventId) && byRoom[3].has(e.eventId);

  // 결번 무효화(§4-7-5): 이후의 delete(같은 식별자·화면)로 무효화된 issue/relabel은 보지 않는다
  const key = (e) => (e.kind === 'screen' ? `screen|${e.id}` : `${e.screenId}|${e.kind}|${e.id}`);
  const lastDelete = new Map();
  const screenDelete = new Map();
  events.forEach((e, i) => {
    if (e.op !== 'delete') return;
    lastDelete.set(key(e), i);
    if (e.kind === 'screen') screenDelete.set(e.id, i);
  });
  const invalidated = (e, i) => {
    const sid = e.kind === 'screen' ? e.id : e.screenId;
    return (lastDelete.has(key(e)) && i < lastDelete.get(key(e))) || (screenDelete.has(sid) && i < screenDelete.get(sid));
  };

  // ⓐ 정정(2026-09-27): 기획 원본 쪽 상태·오버레이 존재 검사는 하지 않는다 — 원본에서 상태·오버레이는 마커 항목의
  // 태그로만 나타나므로 전용 항목 없이 시나리오만 있는 상태가 정당하다. 상태·오버레이는 ②(map.yml = 레지스트리)가 판정한다.
  const present = (side, e) => {
    const sid = e.kind === 'screen' ? e.id : e.screenId;
    const s = side[sid];
    if (e.kind === 'screen') return !!s;
    if (!s) return false;
    return (s.markers || new Set()).has(String(e.id));
  };
  const label = (e) => (e.kind === 'screen' ? `화면 ${e.id}` : `${e.kind} ${e.screenId}/${e.id}`);

  // 채널 범위(§4-8 2026-09-28): 범위 밖 화면의 이벤트는 다른 채널의 것이다 — 존재·제목 모두 보지 않는다
  const screenOf = (e) => (e.kind === 'screen' ? e.id : e.screenId);

  events.forEach((e, i) => {
    if (!both(e) || invalidated(e, i)) return;
    if (e.kind !== 'screen' && e.kind !== 'marker') return;
    if (!inScope(screenOf(e))) return;
    if (e.op === 'issue') {
      const inChannel = present(ch, e);
      const inDesc = present(ds, e);
      if (!inChannel || !inDesc) fail(`${e.eventId}(issue ${label(e)}): 두 섹션이 apply했는데 ${[!inDesc && '기획 원본', !inChannel && '퍼블 폴더'].filter(Boolean).join('·')}에 없다.`);
    } else if (e.op === 'delete') {
      const inChannel = present(ch, e);
      const inDesc = present(ds, e);
      if (inChannel || inDesc) fail(`${e.eventId}(delete ${label(e)}): 두 섹션이 apply했는데 ${[inDesc && '기획 원본', inChannel && '퍼블 폴더'].filter(Boolean).join('·')}에 남아 있다.`);
    }
  });

  // ⓑ 빌드 제목 대조(2026-09-27): 기획섹션(2)이 apply한 모든 활성 마커 — relabel 유무 무관. 기대값 = 기획섹션 apply가
  // 기록된 issue/relabel 중 로그상 마지막 값(정규화), 비교 대상 = 기획 원본 markers[n].title(정규화). 흐름 A·B 공통.
  // 빌드 경로에서는 섹션 검증기의 제목 검사가 돌지 않으므로 이것이 빌드 시 제목 대조의 실제 지점이다.
  const expectedTitle = new Map();
  events.forEach((e, i) => {
    if (e.kind !== 'marker' || (e.op !== 'issue' && e.op !== 'relabel')) return;
    if (!byRoom[2].has(e.eventId) || invalidated(e, i)) return;
    if (!inScope(e.screenId)) return;
    const title = e.op === 'relabel' ? e.payload && e.payload.newTitle : e.payload && e.payload.title;
    expectedTitle.set(`${e.screenId}\u0000${e.id}`, { screenId: e.screenId, id: String(e.id), title: normalizeTitle(title), eventId: e.eventId, op: e.op });
  });
  for (const x of expectedTitle.values()) {
    const reg = regScreens[x.screenId];
    const rec = reg && reg.markers && reg.markers[x.id];
    if (!reg || reg.deleted || !rec || rec.deleted) continue; // 결번·삭제된 화면
    const d = ds[x.screenId];
    const got = d ? d.titles[x.id] : undefined;
    if (got === undefined) fail(`${x.eventId}(${x.op} marker ${x.screenId}/${x.id}): 기획섹션이 apply했는데 기획 원본에 그 마커 항목이 없다(기대 제목 "${x.title}").`);
    else if (got !== x.title) fail(`${x.eventId}(${x.op} marker ${x.screenId}/${x.id}): 기획 원본 제목 "${got}" ≠ 기획섹션 apply의 로그상 마지막 값 "${x.title}".`);
  }
  return failures;

  function fail(m) {
    failures.push(`④ ${m}`);
  }
}

module.exports = { crossCheck, RULES, REVERSE_RULE, FORWARD_RULE, channelScreens, descScreens };
