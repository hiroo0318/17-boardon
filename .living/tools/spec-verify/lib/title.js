'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * 마커 제목 대조(§4-8): 디스크립션 항목 제목 ↔ 바인딩의 마커 표시명.
 * 대상 = 현재 작업 이벤트 집합(`binding verify` 출력의 operation.events)의 marker issue·relabel
 *      ∪ 이 섹션이 이미 apply한 marker issue·relabel. 다른 작업의 미반영 이벤트는 허용(③)한다.
 * 기대값은 그 마커의 대상 이벤트 중 로그상 마지막 것의 값(issue.payload.title 또는 relabel.payload.newTitle)이다.
 * 결번 처리된 마커·삭제된 화면은 건너뛴다(§4-7-5). `payload.target`은 범위 밖(pub-verify 몫).
 * relabel(screen/state/overlay)·change는 검사하지 않는다 — 게이트는 `apply --confirm`이 담당한다.
 * 바인딩 로그·레지스트리는 읽기만 한다.
 * `options.inScope(screenId)`(선택, 채널 범위 §4-8 2026-09-28): 범위 밖 화면의 마커는 대조하지 않는다.
 */
function checkTitles(model, options) {
  // 호출자가 대조에 쓴 로그·레지스트리를 넘기면 그것을 쓴다(바인딩 상태 일관성 — 같은 읽기로 대조·검사)
  const events = options.events || readLog(path.join(options.dir, 'binding.log.jsonl'));
  const registry = options.registry || JSON.parse(fs.readFileSync(path.join(options.dir, 'registry.json'), 'utf8'));
  const room = Number(options.room || 2);
  const current = new Set(options.operationEvents || []);
  const applied = new Set(
    events.filter((e) => e.op === 'apply' && Number(e.actorRoom) === room).map((e) => e.payload && e.payload.sourceEventId)
  );

  const expected = new Map(); // `${screenId}\u0000${id}` → { screenId, id, title }
  events.forEach((e) => {
    if ((e.op !== 'relabel' && e.op !== 'issue') || e.kind !== 'marker') return;
    if (!current.has(e.eventId) && !applied.has(e.eventId)) return;
    if (options.inScope && !options.inScope(e.screenId)) return; // 다른 채널의 마커
    const title = e.payload && (e.op === 'relabel' ? e.payload.newTitle : e.payload.title);
    expected.set(`${e.screenId}\u0000${e.id}`, { screenId: e.screenId, id: String(e.id), title });
  });

  const failures = [];
  for (const { screenId, id, title } of expected.values()) {
    const screen = registry.screens && registry.screens[screenId];
    const record = screen && screen.markers && screen.markers[id];
    if (!screen || screen.deleted || !record || record.deleted) continue;
    const want = normalize(title);
    const panel = model.panels.find((p) => p.screenId === screenId);
    const items = panel ? panel.items.filter((i) => i.id === id) : [];
    if (items.length === 0) {
      failures.push(`title 미반영: ${screenId}/${id} 디스크립션 항목이 없다 (레지스트리 "${want}")`);
      continue;
    }
    items.forEach((item) => {
      if (item.title !== want) {
        failures.push(`title 미반영: ${screenId}/${id} 산출물 "${item.title === null ? '' : item.title}" ≠ 레지스트리 "${want}"`);
      }
    });
  }
  return failures;
}

function normalize(text) {
  return String(text === undefined || text === null ? '' : text).replace(/\s+/g, ' ').trim();
}

function readLog(file) {
  const raw = fs.readFileSync(file, 'utf8');
  return raw
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
}

module.exports = { checkTitles };
