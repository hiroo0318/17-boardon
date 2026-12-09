'use strict';

const { BindingError } = require('./util');
const registryLib = require('./registry');

/**
 * 채널 범위(§4-3, 2026-09-28): 화면 ID 접두어 `AA-BB`가 단위다.
 * "채널에 속해야 하는 전체 화면" = 레지스트리에서 그 접두어를 가진 모든 화면 — 산출물에서 유도하지 않는다.
 */
const PREFIX_RE = /^[A-Za-z0-9]+-[A-Za-z0-9]+$/;

/** CLI 인자 `--scope <prefix,…>`: 문법 위반·빈 목록·빈 항목·중복은 인자 오류. 정렬하지 않고 받은 순서를 유지한다. */
function parseScopeArg(raw) {
  if (raw === undefined || raw === null) throw new BindingError('--scope에 접두어 목록이 없습니다 (예: --scope HVM-MO 또는 --scope HVM-MO,HVM-AP).');
  const text = String(raw);
  if (text.trim() === '') throw new BindingError('--scope가 빈 목록입니다 — 접두어를 하나 이상 주세요 (예: --scope HVM-MO).');
  const items = text.split(',').map((item) => item.trim());
  const problems = [];
  const seen = new Set();
  items.forEach((item, index) => {
    if (item === '') {
      problems.push(`${index + 1}번째 항목이 비어 있습니다`);
      return;
    }
    if (!PREFIX_RE.test(item)) {
      problems.push(`\`${item}\`는 접두어 문법(^[A-Za-z0-9]+-[A-Za-z0-9]+$, 예: HVM-MO)에 맞지 않습니다`);
      return;
    }
    if (seen.has(item)) problems.push(`\`${item}\`가 중복됩니다`);
    seen.add(item);
  });
  if (problems.length) throw new BindingError(`--scope 인자 오류: ${problems.join('; ')} (받은 값: "${text}")`);
  return items;
}

/** 이벤트가 속한 화면 ID(`kind: screen`이면 id, 그 외 screenId). */
function screenOfEvent(event) {
  return event.kind === 'screen' ? String(event.id) : event.screenId;
}

/** 화면 ID의 접두어. 문법 밖이면 null(어느 범위에도 들지 않는다). */
function prefixOf(screenId) {
  const parsed = registryLib.parseScreenId(screenId);
  return parsed ? parsed.prefix : null;
}

/** 레지스트리에 등록된 모든 화면(삭제 여부 무관)의 접두어 — 정렬된 배열. */
function registryPrefixes(registry) {
  const prefixes = new Set();
  for (const screenId of Object.keys(registry.screens || {})) {
    const prefix = prefixOf(screenId);
    if (prefix) prefixes.add(prefix);
  }
  return [...prefixes].sort();
}

/** 레지스트리에 화면이 하나도 없는 접두어 목록(일부만 없어도 실패 근거). */
function unregisteredPrefixes(scope, registry) {
  const known = new Set(registryPrefixes(registry));
  return scope.filter((prefix) => !known.has(prefix));
}

function unregisteredMessage(missing, registry) {
  const known = registryPrefixes(registry);
  return (
    `--scope: 등록되지 않은 접두어 ${missing.map((p) => `\`${p}\``).join(', ')} — 레지스트리에 그 접두어의 화면이 없습니다` +
    ` (등록된 접두어: ${known.length ? known.join(', ') : '없음'}). "검사 대상 없음"으로 통과시키지 않습니다(§4-7-8).`
  );
}

function makeInScope(scope) {
  const set = new Set(scope);
  return (screenId) => set.has(prefixOf(screenId));
}

module.exports = { PREFIX_RE, parseScopeArg, screenOfEvent, prefixOf, registryPrefixes, unregisteredPrefixes, unregisteredMessage, makeInScope };
