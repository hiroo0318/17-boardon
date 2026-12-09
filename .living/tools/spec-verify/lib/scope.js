'use strict';

/**
 * 채널 범위 `--scope <prefix,…>`(계약 §4-3·§4-7-8, 2026-09-28). 바인딩 CLI `--scope`와 같은 문법 검사를 한다 —
 * 콤마 목록, 각 항목 `^[A-Za-z0-9]+-[A-Za-z0-9]+$`, 빈 목록·빈 항목·중복·문법 위반은 인자 오류.
 * (바인딩 CLI는 모듈 import 없이 CLI로만 부르므로 문법을 복제한다 — desc-verify·pub-common에도 같은 정규식.)
 */
const PREFIX_RE = /^[A-Za-z0-9]+-[A-Za-z0-9]+$/;

function parseScopeArg(raw) {
  if (raw === undefined || raw === null) throw new Error('--scope에 접두어 목록이 없다 (예: --scope HVM-MO).');
  const text = String(raw);
  if (text.trim() === '') throw new Error('--scope가 빈 목록이다 — 접두어를 하나 이상 준다 (예: --scope HVM-MO).');
  const problems = [];
  const seen = new Set();
  const items = text.split(',').map((item) => item.trim());
  items.forEach((item, index) => {
    if (item === '') problems.push(`${index + 1}번째 항목이 비어 있다`);
    else if (!PREFIX_RE.test(item)) problems.push(`\`${item}\`는 접두어 문법(${PREFIX_RE.source}, 예: HVM-MO)에 맞지 않는다`);
    else if (seen.has(item)) problems.push(`\`${item}\`가 중복된다`);
    seen.add(item);
  });
  if (problems.length) throw new Error(`--scope 인자 오류: ${problems.join('; ')} (받은 값: "${text}")`);
  return items;
}

/** 화면 ID(§4-3 문법)의 접두어. 문법 밖이면 null. */
function prefixOf(screenId) {
  const m = /^([A-Za-z0-9]+-[A-Za-z0-9]+)-\d{2,}-00$/.exec(String(screenId));
  return m ? m[1] : null;
}

/** 범위 필터 — scope가 없으면 null(전체). */
function inScopeFn(scope) {
  if (!scope) return null;
  const set = new Set(scope);
  return (screenId) => set.has(prefixOf(screenId));
}

module.exports = { PREFIX_RE, parseScopeArg, prefixOf, inScopeFn };
