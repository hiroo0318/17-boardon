'use strict';

const { validListEntries } = require('./parse');
const { STATE_RE, OVERLAY_ID_RE } = require('./checks');

/**
 * `binding verify --ids` 입력(§4-7-8): screens = front-matter screenId, markers = 헤딩 번호,
 * states = (state:) 태그에서 `default`(디스크립션 필터 예약어, §4A-5)를 뺀 집합, overlays = (overlay:) 태그 집합.
 */
function extractIds(model) {
  const ids = { screens: [], markers: {}, states: {}, overlays: {} };
  for (const f of model.files) {
    if (!f.screenId) continue;
    const screenId = f.screenId;
    ids.screens.push(screenId);
    ids.markers[screenId] = [...new Set(f.markers.map((m) => m.id))].sort((a, b) => Number(a) - Number(b));
    const states = new Set();
    const overlays = new Set();
    f.markers.forEach((m) => {
      (m.states || []).forEach((s) => s && s !== 'default' && states.add(s));
      if (m.overlay) overlays.add(m.overlay);
    });
    // front-matter states/overlays 목록(§4A-6 4번) ∪ 태그(2026-09-27)
    validListEntries(f.frontStates, STATE_RE).forEach((e) => states.add(e.id));
    validListEntries(f.frontOverlays, OVERLAY_ID_RE).forEach((e) => overlays.add(e.id));
    ids.states[screenId] = [...states];
    ids.overlays[screenId] = [...overlays];
  }
  return ids;
}

module.exports = { extractIds };
