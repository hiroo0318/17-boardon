'use strict';

/**
 * 산출물 식별자 목록 — `binding verify --ids` 입력 형식
 * { screens: [...], markers: {screenId:[...]}, states: {screenId:[...]}, overlays: {screenId:[...]} }
 * 마커는 페이지 단위 합집합(모든 섹션 + 오버레이), 상태는 section[data-state](default 제외)다.
 */
function extractIds(model) {
  const ids = { screens: [], markers: {}, states: {}, overlays: {} };

  model.articles.forEach((a) => {
    ids.screens.push(a.screenId);

    const markers = new Set();
    a.sections.forEach((s) => s.markers.forEach((m) => markers.add(String(m.id))));
    a.overlays.forEach((o) => o.markers.forEach((m) => markers.add(String(m.id))));
    ids.markers[a.screenId] = [...markers].sort(byNumberThenText);

    ids.states[a.screenId] = a.stateSections.map((s) => s.state).filter((s) => s !== 'default');
    ids.overlays[a.screenId] = a.overlays.map((o) => o.overlayId);
  });

  return ids;
}

function byNumberThenText(a, b) {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isInteger(na) && Number.isInteger(nb)) return na - nb;
  return String(a).localeCompare(String(b));
}

module.exports = { extractIds };
