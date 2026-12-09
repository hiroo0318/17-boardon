'use strict';

const { normalizeTitle } = require('./parse');

/**
 * 마커 제목 대조(§4-8, spec-verify와 같은 대상·기대값 정의): 대상 = 현재 작업 이벤트 집합(binding verify 출력의 operation.events)의
 * marker issue·relabel ∪ 이 섹션(2)이 이미 apply한 marker issue·relabel. 기대값 = 그 마커의 대상 이벤트 중 로그상 마지막 값
 * (issue.payload.title | relabel.payload.newTitle). 결번 처리된 마커·삭제된 화면은 건너뛴다(§4-7-5).
 * 원본 제목은 `.desc.md` 헤딩의 요소명(정규화). 로그·레지스트리는 읽기만 한다(호출자가 읽은 값을 넘긴다).
 * `inScope(screenId)`(선택, 채널 범위 §4-8 2026-09-28): 범위 밖 화면의 마커는 대조하지 않는다.
 */
function checkTitles(model, { events, registry, room = 2, operationEvents = [], inScope = null }) {
  const current = new Set(operationEvents);
  const applied = new Set(events.filter((e) => e.op === 'apply' && Number(e.actorRoom) === Number(room)).map((e) => e.payload && e.payload.sourceEventId));
  const expected = new Map();
  events.forEach((e) => {
    if ((e.op !== 'relabel' && e.op !== 'issue') || e.kind !== 'marker') return;
    if (!current.has(e.eventId) && !applied.has(e.eventId)) return;
    if (inScope && !inScope(e.screenId)) return; // 다른 채널의 마커
    const title = e.payload && (e.op === 'relabel' ? e.payload.newTitle : e.payload.title);
    expected.set(`${e.screenId}\u0000${e.id}`, { screenId: e.screenId, id: String(e.id), title });
  });
  const failures = [];
  for (const { screenId, id, title } of expected.values()) {
    const screen = registry.screens && registry.screens[screenId];
    const record = screen && screen.markers && screen.markers[id];
    if (!screen || screen.deleted || !record || record.deleted) continue;
    const want = normalizeTitle(title === undefined || title === null ? '' : title);
    const file = model.files.find((f) => f.screenId === screenId);
    const items = file ? file.markers.filter((m) => m.id === id) : [];
    if (items.length === 0) {
      failures.push(`title 미반영: ${screenId}/${id} 디스크립션 항목이 없다 (레지스트리 "${want}")`);
      continue;
    }
    items.forEach((m) => {
      if (m.title !== want) failures.push(`title 미반영: ${screenId}/${id} 산출물 "${m.title}" ≠ 레지스트리 "${want}"`);
    });
  }
  return failures;
}

module.exports = { checkTitles };
