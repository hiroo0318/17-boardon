'use strict';

/**
 * 채널 범위(계약 §4-3 "채널 범위", 2026-09-28): 화면 ID 접두어 `AA-BB`가 단위다.
 * 접두어 문법은 계약이 단일 원본이고 바인딩 CLI(`--scope`)·spec-verify·desc-verify에 같은 정규식을 복제한다.
 */
const PREFIX_RE = /^[A-Za-z0-9]+-[A-Za-z0-9]+$/;

/** 화면 ID(§4-3 문법)의 접두어. 문법 밖이면 null. */
function prefixOf(screenId) {
  const m = /^([A-Za-z0-9]+-[A-Za-z0-9]+)-\d{2,}-00$/.exec(String(screenId));
  return m ? m[1] : null;
}

/**
 * 접두어 목록 검사(`structure.yml` `screenPrefixes`): 비어 있지 않은 문자열 배열, 각 항목 문법, 중복 없음.
 * 반환: 문제 문장 목록(없으면 []).
 */
function listProblems(value) {
  if (!Array.isArray(value)) return ['접두어 문자열 목록이어야 한다(예: [HVM-MO])'];
  if (value.length === 0) return ['빈 목록이다 — 접두어를 하나 이상 적거나 키를 지운다'];
  const problems = [];
  const seen = new Set();
  value.forEach((item) => {
    if (typeof item !== 'string' || !PREFIX_RE.test(item)) problems.push(`\`${JSON.stringify(item)}\`는 접두어 문법(${PREFIX_RE.source}, 예: HVM-MO)에 맞지 않는다`);
    else if (seen.has(item)) problems.push(`\`${item}\`가 중복된다`);
    seen.add(item);
  });
  return problems;
}

/** 목록이 올바르면 복사본, 없거나 틀리면 null(틀린 경우는 구조 검사가 실패로 보고한다). */
function validList(value) {
  return value !== undefined && listProblems(value).length === 0 ? value.slice() : null;
}

function sameScope(a, b) {
  return JSON.stringify(a || null) === JSON.stringify(b || null);
}

module.exports = { PREFIX_RE, prefixOf, listProblems, validList, sameScope };
