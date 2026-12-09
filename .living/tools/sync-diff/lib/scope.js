'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { SyncDiffError } = require('./child');
const { YAML } = require('../../pub-common/lib/channel');
const commonScope = require('../../pub-common/lib/scope');

const PREFIX_RE = commonScope.PREFIX_RE;
const KIND_ORDER = ['screen', 'marker', 'state', 'overlay'];

/** 화면 ID(§4-3 문법)의 접두어. 문법 밖이면 null. */
function prefixOf(screenId) {
  return commonScope.prefixOf(screenId);
}

function registryPrefixes(registry) {
  return [...new Set(Object.keys(registry.screens).map(prefixOf).filter(Boolean))].sort();
}

/** `--scope <prefix,…>`: 문법 위반·빈 목록·중복은 인자 오류. */
function parseScopeArg(raw) {
  const text = String(raw === undefined ? '' : raw);
  if (text.trim() === '') throw new SyncDiffError('인자 오류: --scope가 비었다 — 접두어를 하나 이상 주세요(예: --scope HVM-MO).');
  const items = text.split(',').map((s) => s.trim());
  const bad = items.filter((s) => !PREFIX_RE.test(s));
  if (bad.length) throw new SyncDiffError(`인자 오류: --scope 항목 ${bad.map((s) => `\`${s}\``).join(', ')}이 접두어 문법(${PREFIX_RE.source})에 맞지 않는다.`);
  if (new Set(items).size !== items.length) throw new SyncDiffError('인자 오류: --scope에 중복 접두어가 있다.');
  return items;
}

/** 채널 폴더 `spec/structure.yml`의 `screenPrefixes`. 키가 없으면 null, 잘못된 목록·읽기 실패는 대조 불가. */
function channelScope(channelDir) {
  const file = path.join(channelDir, 'spec', 'structure.yml');
  let structure;
  try {
    structure = YAML.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new SyncDiffError(`대조 불가 — 퍼블 폴더 구조 파일을 읽지 못했다(${file}): ${err.message}`);
  }
  if (!structure || typeof structure !== 'object' || Array.isArray(structure)) throw new SyncDiffError(`대조 불가 — ${file}가 매핑이 아니다.`);
  if (structure.screenPrefixes === undefined) return null;
  const problems = commonScope.listProblems(structure.screenPrefixes);
  if (problems.length) throw new SyncDiffError(`대조 불가 — ${file}의 screenPrefixes가 잘못됐다: ${problems.join('; ')}`);
  return structure.screenPrefixes.slice();
}

/**
 * 범위 결정(§4B-5): 반환 null = 범위 생략(레지스트리 접두어가 하나 이하), 아니면 접두어 목록.
 * 레지스트리 접두어가 둘 이상인데 정할 수 없으면 오류, 레지스트리에 없는 접두어도 오류.
 */
function resolveScope(registry, candidate, source) {
  const prefixes = registryPrefixes(registry);
  if (candidate) {
    const missing = candidate.filter((p) => !prefixes.includes(p));
    if (missing.length) {
      throw new SyncDiffError(`레지스트리에 화면이 없는 접두어: ${missing.join(', ')}(${source}) — 등록된 접두어: ${prefixes.join(', ') || '없음'}`);
    }
    return candidate;
  }
  if (prefixes.length >= 2) {
    throw new SyncDiffError(`범위 필요 — structure.yml screenPrefixes 또는 --scope(레지스트리 접두어 ${prefixes.join(', ')})`);
  }
  return null;
}

/** 범위 안인가. 범위가 없으면 전부 안. 문법 밖 화면 ID는 접두어가 없으므로 안으로 둔다(미등록으로 드러나야 한다). */
function makeInScope(scope) {
  if (!scope) return () => true;
  return (screenId) => {
    const prefix = prefixOf(screenId);
    return prefix === null || scope.includes(prefix);
  };
}

module.exports = { KIND_ORDER, prefixOf, registryPrefixes, parseScopeArg, channelScope, resolveScope, makeInScope };
