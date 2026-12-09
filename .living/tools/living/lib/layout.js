'use strict';

/**
 * 프로젝트 구성(계약 §2-1, 2026-10-23 "프로젝트 구성 재정의"): **기획서 하나 + 퍼블 종류 Front·Admin**(각각 있을 수도 없을 수도).
 * 섹션 키: 기획 `2`(프로젝트 하나 — 채널 없음), 퍼블 `3/front`·`3/admin`. 이전의 `2/{채널}`은 폐기(옛 기록은 `living upgrade`가 전환).
 * 화면 ID 접두어 → 종류 귀속은 프로젝트 기록에 명시한다(ID만으로 자동 판별하지 않는다). 종류에 퍼블 폴더가 없을 수도 있다(`dir: null` — 기획서만).
 * 사용자에게 보이는 말은 "퍼블 종류 / Front / Admin"이다("채널"은 사용자 용어가 아니다 — 내부 키 `3/front`·옛 기록 필드에만 남는다).
 */
const KINDS = ['front', 'admin'];
const KIND_LABEL = { front: 'Front', admin: 'Admin' };
const SPEC_ITEM = '2';
const ITEM_RE = /^(2|3\/(front|admin))$/;

const pubItem = (kind) => `3/${kind}`;

/** 기록의 퍼블 종류 목록(정해진 순서 front → admin): [{ name, dir(퍼블 폴더 — 없으면 null), prefixes }]. */
function kinds(rec) {
  const p = (rec && rec.publish) || {};
  return KINDS.filter((k) => p[k]).map((k) => ({ name: k, dir: p[k].dir || null, prefixes: p[k].prefixes || [] }));
}

/** 퍼블 폴더가 있는 종류만. */
const publishKinds = (rec) => kinds(rec).filter((k) => k.dir);

const kindOf = (rec, name) => kinds(rec).find((k) => k.name === name) || null;

/** 접두어(AA-BB)의 종류 이름 — 기록에 없으면 null. */
function kindOfPrefix(rec, prefix) {
  const k = kinds(rec).find((x) => x.prefixes.includes(prefix));
  return k ? k.name : null;
}

const prefixOf = (screenId) => {
  const m = /^([A-Za-z0-9]+-[A-Za-z0-9]+)-\d{2,}-00$/.exec(String(screenId || ''));
  return m ? m[1] : null;
};

/** 화면 ID의 종류 이름 — 접두어가 기록에 없으면 null. */
const kindOfScreen = (rec, screenId) => kindOfPrefix(rec, prefixOf(screenId));

/** 기획서의 모든 화면 접두어(설정된 종류 전부 — 퍼블 폴더 유무와 무관). */
const allPrefixes = (rec) => kinds(rec).flatMap((k) => k.prefixes);

/** 범위 항목에서 퍼블 종류 이름(`3/front` → front). 기획 `2`·바인딩은 null. */
function kindOfItem(item) {
  const m = /^3\/(front|admin)$/.exec(String(item || ''));
  return m ? m[1] : null;
}

/** 한 화면이 걸리는 두 섹션 항목: 기획 `2` + 그 화면 종류의 퍼블(퍼블 폴더가 있을 때). */
function itemsOfScreen(rec, screenId) {
  const k = kindOf(rec, kindOfScreen(rec, screenId));
  return k && k.dir ? [SPEC_ITEM, pubItem(k.name)] : [SPEC_ITEM];
}

/** 퍼블 폴더(프로젝트 기준 상대 경로)로 종류 찾기. */
function kindByDir(rec, rel) {
  const norm = (s) => String(s || '').replace(/[\\/]+$/, '');
  return kinds(rec).find((k) => k.dir && norm(k.dir) === norm(rel)) || null;
}

module.exports = { KINDS, KIND_LABEL, SPEC_ITEM, ITEM_RE, pubItem, kinds, publishKinds, kindOf, kindOfPrefix, prefixOf, kindOfScreen, allPrefixes, kindOfItem, itemsOfScreen, kindByDir };
