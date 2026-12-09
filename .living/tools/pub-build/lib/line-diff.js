'use strict';

// 변경 목록 "바뀐 줄"(§4-8 출력 4, 2026-10-29 정정) — 이전 인계본과 새 인계본의 같은 파일을 줄 단위로 비교한다(의존성 없음, Myers).
// 줄 번호는 새 인계본 기준. 추가·바뀐 줄은 번호로, 삭제만 된 자리는 "N(앞에서 삭제)"·"끝(삭제)"로 적는다.
const { normalizeVersionQuery } = require('./transform');

/** 줄 나누기: `\n`·`\r\n` 모두 개행. 끝의 개행 하나는 줄을 하나 더 만들지 않는다. */
function splitLines(text) {
  const lines = text.split(/\r\n|\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

const MAX_EDIT = 3000; // Myers가 찾는 편집 거리 상한(넘으면 가운데 구간을 통째로 바뀐 것으로 본다 — 파일이 사실상 다른 파일)

/**
 * 줄 비교 → 편집 조각들. 앞뒤 같은 줄은 떼고 가운데만 Myers로 비교한다.
 * 반환: [{ at, del, ins }] — at: 새 파일 기준 0-based 시작 줄, del: 지워진 이전 줄 수, ins: 새 줄 수(그 자리에서 at부터 ins줄).
 */
function diffLines(a, b) {
  let lo = 0;
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) lo += 1;
  let ea = a.length;
  let eb = b.length;
  while (ea > lo && eb > lo && a[ea - 1] === b[eb - 1]) { ea -= 1; eb -= 1; }
  const n = ea - lo;
  const m = eb - lo;
  if (n === 0 && m === 0) return [];
  if (n === 0) return [{ at: lo, del: 0, ins: m }];
  if (m === 0) return [{ at: lo, del: n, ins: 0 }];
  const ops = myers(a, lo, ea, b, lo, eb);
  if (!ops) return [{ at: lo, del: n, ins: m }];
  const hunks = [];
  let ai = 0;
  let bi = 0;
  let cur = null;
  const flush = () => { if (cur) { hunks.push(cur); cur = null; } };
  for (const op of ops) {
    if (op === '=') { flush(); ai += 1; bi += 1; continue; }
    if (!cur) cur = { at: lo + bi, del: 0, ins: 0 };
    if (op === '-') { cur.del += 1; ai += 1; } else { cur.ins += 1; bi += 1; }
  }
  flush();
  return hunks;
}

/** Myers 최단 편집 경로. 연산열('=' · '-' · '+')을 돌려주고, 편집 거리가 MAX_EDIT를 넘으면 null. */
function myers(a, a0, a1, b, b0, b1) {
  const n = a1 - a0;
  const m = b1 - b0;
  const max = Math.min(n + m, MAX_EDIT);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3); // v[offset + k] = 대각선 k에서 지금까지 가장 멀리 간 x
  const trace = []; // trace[d] = d단계 시작 전 v의 [-d-1 .. d+1] 조각(인덱스 k + d + 1)
  let found = -1;
  for (let d = 0; d <= max && found < 0; d += 1) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[a0 + x] === b[b0 + y]) { x += 1; y += 1; }
      v[offset + k] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
  }
  if (found < 0) return null;
  const ops = [];
  let x = n;
  let y = m;
  for (let d = found; d >= 0; d -= 1) {
    const prev = trace[d];
    const k = x - y;
    const at = (kk) => prev[kk + d + 1];
    const pk = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const px = at(pk);
    const py = px - pk;
    while (x > px && y > py) { ops.push('='); x -= 1; y -= 1; }
    if (d > 0) { ops.push(x === px ? '+' : '-'); x = px; y = py; }
  }
  return ops.reverse();
}

/**
 * 바뀐 줄 요약 한 줄. 같은 줄만이면 null(호출하는 쪽은 수정 파일에만 부른다).
 * html이면 줄마다 `?v=` 값을 지우고 비교한다(캐시 버스팅 값만 다른 줄은 바뀐 줄이 아니다). 공백만 다른 줄은 바뀐 줄로 센다.
 * 반환: `바뀐 줄: 18, 21, 66–68, 40(앞에서 삭제)` 또는 `대부분 바뀜(312줄 중 190줄) — 파일 전체를 본다`.
 */
function changedLinesNote(prevText, newText, { html = false } = {}) {
  const norm = (t) => splitLines(t).map((l) => (html ? normalizeVersionQuery(l) : l));
  const a = norm(prevText);
  const b = norm(newText);
  const hunks = diffLines(a, b);
  if (!hunks.length) return null;
  const changed = new Set();
  const deleted = []; // 삭제만 된 자리(새 줄 번호 기준 0-based 다음 줄)
  hunks.forEach((h) => {
    if (h.ins > 0) for (let i = 0; i < h.ins; i += 1) changed.add(h.at + i);
    else deleted.push(h.at);
  });
  const total = b.length;
  const count = changed.size + deleted.length;
  if (total > 0 && count * 2 >= total) return `대부분 바뀜(${total}줄 중 ${count}줄) — 파일 전체를 본다`;
  // 번호·삭제 자리를 줄 순서대로: 같은 위치면 삭제 표시가 그 줄 번호보다 앞서지 않도록(삭제 자리는 그 줄 "앞")
  const items = [];
  [...changed].sort((x, y) => x - y).forEach((i) => items.push({ pos: i + 1, kind: 'line' }));
  deleted.forEach((i) => items.push({ pos: i + 1, kind: i >= total ? 'end' : 'del' }));
  items.sort((x, y) => x.pos - y.pos || (x.kind === 'del' ? -1 : 1));
  const parts = [];
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    if (it.kind === 'end') { parts.push('끝(삭제)'); continue; }
    if (it.kind === 'del') { parts.push(`${it.pos}(앞에서 삭제)`); continue; }
    let j = i;
    while (j + 1 < items.length && items[j + 1].kind === 'line' && items[j + 1].pos === items[j].pos + 1) j += 1;
    parts.push(j > i ? `${it.pos}–${items[j].pos}` : String(it.pos));
    i = j;
  }
  return `바뀐 줄: ${parts.join(', ')}`;
}

module.exports = { splitLines, diffLines, changedLinesNote };
