'use strict';

const snap = require('./snapshot');

/**
 * 화면 소스의 부분 키와 지문(계약 §3-4-5 "항목 종류와 지문 버전"·§4-12 "확인 대상"·§4-8 "빌드별 화면 소스 지문 기록", 2026-10-12).
 *
 * 부분 키(스냅숏에서 값을 읽는다 — 값이 없으면 null):
 *   `{item}|article|{화면}` · `{item}|page|{화면}` · `{item}|map|{화면}` · `{item}|channel-assets|*`   구성물 지문(snapshot.components)
 *   `{item}|file|{프로젝트 기준 경로}`                                                              파일 해시(snapshot.files) — 페이지가 쓰는 공통 자원
 *   `{item}|desc.screen|{화면}` · `desc.policy` · `desc.cases` · `desc.history` · `desc.marker.{번호}`   디스크립션 절별 지문(snapshot.parts — 흐름 A·B 공통)
 * 구성물 `desc`(흐름 A)·`descmd`(흐름 B)는 절별 지문으로 **펼친다**(v2 — `history`는 뺀다). 절별 지문이 없는 스냅숏(이전 기록)은 구성물 키 그대로 둔다.
 */
const DESC_PARTS = ['screen', 'policy', 'cases'];

function partValue(snapshot, key) {
  const [item, kind, ...rest] = key.split('|');
  const tail = rest.join('|');
  if (kind === 'file') return snapshot.files && snapshot.files[tail] !== undefined ? snapshot.files[tail] : null;
  if (kind.startsWith('desc.')) {
    const p = snapshot.parts && snapshot.parts[item] && snapshot.parts[item][tail];
    if (!p) return null;
    const sub = kind.slice(5);
    if (sub.startsWith('marker.')) return p.markers && p.markers[sub.slice(7)] !== undefined ? p.markers[sub.slice(7)] : null;
    return p[sub] !== undefined ? p[sub] : null;
  }
  return snapshot.components && snapshot.components[key] !== undefined ? snapshot.components[key] : null;
}

/** 구성물 키 하나를 v2 부분 키로 펼친다: desc·descmd → 절별(히스토리 제외 — withHistory면 포함), 그 밖은 그대로. 반환 [{ key, origin }]. */
function expandKey(key, snapshot, { withHistory = false } = {}) {
  const [item, kind, screen] = key.split('|');
  if (kind !== 'desc' && kind !== 'descmd') return [{ key, origin: key }];
  if (!snapshot.components || snapshot.components[key] === undefined) return [{ key, origin: key }]; // 그 흐름의 구성물이 아니다(흐름 A의 descmd 등) — 펼치지 않는다
  const p = snapshot.parts && snapshot.parts[item] && snapshot.parts[item][screen];
  if (!p) return [{ key, origin: key }]; // 절별 지문이 없다 — 구성물 지문 그대로(이전 기록)
  const subs = [...DESC_PARTS, ...(withHistory ? ['history'] : []), ...Object.keys(p.markers || {}).sort((a, b) => Number(a) - Number(b)).map((n) => `marker.${n}`)];
  return subs.map((s) => ({ key: `${item}|desc.${s}|${screen}`, origin: key }));
}

/**
 * 대상 키 목록({item, key} | {item, all}) → v2 부분 지문 { values: {부분 키: 값}, origin: {부분 키: 구성물 키} }.
 * `all`(채널 단위)은 그 항목의 구성물 전부를 펼친다.
 */
function v2Values(keys, snapshot) {
  const values = {};
  const origin = {};
  const add = (key) => {
    for (const e of expandKey(key, snapshot)) {
      values[e.key] = partValue(snapshot, e.key);
      origin[e.key] = e.origin;
    }
  };
  for (const k of keys) {
    if (k.all) {
      for (const ck of Object.keys(snapshot.components || {}).sort()) if (ck.startsWith(`${k.item}|`)) add(ck);
      continue;
    }
    add(k.key);
  }
  return { values, origin };
}

/** 두 부분 지문의 차이(키 목록). */
function diff(a, b) {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  return [...keys].filter((k) => (a || {})[k] !== (b || {})[k]).sort();
}

const HISTORY_KEY = /\|desc\.history\|/;
/** 기록이 디스크립션을 절별로 분리해 담았는가(히스토리 키가 따로 있다). */
const separated = (slot) => Object.keys(slot || {}).some((k) => HISTORY_KEY.test(k));

/**
 * 오래된 큐 ⓒ 비교(§4-12, 2026-10-14): 기준 기록과 현재 기록이 **모두 절별로 분리돼 있을 때만** 디스크립션 `history`를 빼고 비교한다.
 * 한쪽이라도 통합 지문(`…|desc|…`·`…|descmd|…`)이면 히스토리만 바뀌었다는 근거가 없으므로 그대로 비교한다(다르면 "확인 필요").
 * 빌드별 지문의 기록 형식은 그대로 — 기록은 히스토리 포함, 고르는 쪽은 여기다.
 */
function diffBase(base, now) {
  if (separated(base) && separated(now)) {
    const strip = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => !HISTORY_KEY.test(k)));
    return diff(strip(base), strip(now));
  }
  return diff(base, now);
}

/** 부분 키 → 그 구성물 키(표시용: `2|desc.marker.1|S` → `2|desc|S`). 흐름 B 기획 폴더면 `descmd`. */
function originOf(key, kindB = false) {
  const [item, kind, ...rest] = key.split('|');
  if (kind.startsWith('desc.')) return `${item}|${kindB ? 'descmd' : 'desc'}|${rest.join('|')}`;
  return key;
}

/**
 * 빌드별 화면 소스 지문(§4-8, 2026-10-12 · §2-1 2026-10-23): 체크포인트 스냅숏에서 **그 퍼블 종류 화면**의 두 섹션(기획서 `2` · 퍼블 `3/{종류}`) 부분 지문을 모은다.
 *   { format: 'living-sources/2', kind, screens: { [화면]: { '2': {부분 키: 값}, '3': {부분 키: 값} } }, assets: { '2': 값, '3': 값 }, partial?: [사유] }
 * kind가 null이면 기획서(2)의 모든 화면만(퍼블 없음). 형식 1(`living-sources/1` — 부분 키가 `2/{채널}|…`)은 이전 구조 기록이라 비교 근거로 쓰지 않는다(`comparable`).
 * 기획(2): article(흐름 A) + 디스크립션 절별(history 포함 — 기록은 전부 남기고 비교 쪽이 고른다). 퍼블(3): page·map + 그 페이지가 쓰는 공통 자원 파일.
 * resourcesOf(root, info, pageFile)는 현재 페이지에서 정적 참조를 찾는다(빌드 입력은 체크포인트와 같다 — 시작·공개 직전 대조).
 */
const SOURCES_FORMAT = 'living-sources/2';
/** 비교 근거로 쓸 수 있는 소스 지문 기록인가(새 구조 형식만 — 이전 구조 기록은 키 체계가 달라 비교하지 않는다, 계약 §2-1 전환). */
const comparable = (rec) => !!rec && rec.format === SOURCES_FORMAT;

function screenSources(root, rec, kind, snapshot, { resourcesOf, pageFileOf }) {
  const L = require('./layout');
  const out = { format: SOURCES_FORMAT, kind: kind || null, screens: {}, assets: {}, partial: [] };
  const items = kind ? [L.SPEC_ITEM, L.pubItem(kind)] : [L.SPEC_ITEM];
  for (const item of items) {
    const sec = item[0];
    if (!(snapshot.items || []).includes(item)) {
      out.partial.push(`${item}이 체크포인트 범위 밖이다 — 그 섹션 지문 없음`);
      continue;
    }
    const assets = snapshot.components && snapshot.components[`${item}|channel-assets|*`];
    if (assets !== undefined) out.assets[sec] = assets;
    const info = snap.itemInfo(root, rec, item);
    for (const ck of Object.keys(snapshot.components || {}).sort()) {
      const [it, part, screen] = ck.split('|');
      if (it !== item || screen === '*' || !snap.SCREEN_ID_RE.test(screen)) continue;
      if (kind && item === L.SPEC_ITEM && L.kindOfScreen(rec, screen) !== kind) continue; // 기획서에는 다른 종류 화면도 있다 — 그 종류 화면만
      const slot = ((out.screens[screen] = out.screens[screen] || {})[sec] = out.screens[screen][sec] || {});
      for (const e of expandKey(ck, snapshot, { withHistory: true })) slot[e.key] = partValue(snapshot, e.key);
      if (part === 'page' && info.rel) {
        let files = [];
        try {
          files = resourcesOf(root, info, pageFileOf(root, info, screen));
        } catch (_) {
          files = [];
        }
        for (const rel of files) slot[`${item}|file|${rel}`] = snapshot.files && snapshot.files[rel] !== undefined ? snapshot.files[rel] : null;
      }
    }
  }
  if (!out.partial.length) delete out.partial;
  return out;
}

module.exports = { DESC_PARTS, SOURCES_FORMAT, comparable, partValue, expandKey, v2Values, diff, diffBase, originOf, screenSources };
