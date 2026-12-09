'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * 디자인 이후 표시 누락 확인(계약 §4-12 "큐 라우팅"의 "디자인 이후 표시 누락 경고", 2026-10-14).
 * 퍼블 페이지와 기획 화면의 **대응이 확인된** 화면 — 같은 화면 ID이고, 그 퍼블 종류 대응표(`spec/*.map.yml`)에 페이지 파일이 있고(실재),
 * 기획서(흐름 A 단일 HTML)에 그 화면 `article`이 있는데 `data-spec-designed`가 없는 화면 — 을 찾는다.
 * 대응을 확인할 수 없는 화면(대응표 없음·페이지 파일 없음·기획서에 article 없음·흐름 B·읽을 수 없음)은 오경보를 피하려고 세지 않는다.
 * 경고용이다 — 빌드·`doctor`를 막지 않는다.
 */

/** 기획서 HTML의 article: [{ screenId, designed }]. 주석 안의 예시는 세지 않는다. */
function articlesOf(html) {
  const text = String(html).replace(/<!--[\s\S]*?-->/g, '');
  const out = [];
  const re = /<article\b([^>]*)>/gi;
  let m;
  while ((m = re.exec(text))) {
    const id = /\bdata-screen-id\s*=\s*["']([^"']+)["']/i.exec(m[1]);
    if (id) out.push({ screenId: id[1], designed: /\bdata-spec-designed\b/i.test(m[1]) });
  }
  return out;
}

/** record의 퍼블 종류 하나(이름 또는 퍼블 폴더 절대 경로로 찾는다 — 계약 §2-1). 반환 { name, dir, prefixes } 또는 null. */
function channelOf(root, rec, ref) {
  const L = require('./layout');
  return (
    (ref.name ? L.kindOf(rec, ref.name) : null) ||
    (ref.dir ? L.publishKinds(rec).find((k) => path.resolve(root, k.dir) === path.resolve(ref.dir)) || null : null) ||
    null
  );
}

/** 퍼블 종류 하나의 누락 화면(프로젝트 기획서에서 그 종류 접두어 화면만). 반환 { channel(종류), screens: [{ screenId, page }], skipped: 사유|null }. */
function missing(root, rec, ref) {
  const c = channelOf(root, rec, ref);
  const out = { channel: c ? c.name : ref.name || null, screens: [], skipped: null };
  if (!c) return { ...out, skipped: '기록에 없는 퍼블 종류' };
  if (!rec.plan || !c.dir) return { ...out, skipped: '기획서 또는 퍼블 폴더 없음' };
  const planAbs = path.join(root, rec.plan);
  const dir = path.join(root, c.dir);
  let html;
  try {
    if (!fs.statSync(planAbs).isFile()) return { ...out, skipped: '기획 원본이 단일 HTML이 아니다(흐름 B)' };
    html = fs.readFileSync(planAbs, 'utf8');
  } catch (_) {
    return { ...out, skipped: '기획서를 읽을 수 없다' };
  }
  let maps;
  try {
    maps = require('../../pub-common/lib/channel').loadChannel(dir).maps;
  } catch (_) {
    return { ...out, skipped: '퍼블 폴더를 읽을 수 없다' };
  }
  const page = new Map();
  for (const m of maps.values()) {
    const d = m && m.data;
    if (d && typeof d.screenId === 'string' && typeof d.page === 'string' && fs.existsSync(path.join(dir, d.page))) page.set(d.screenId, d.page);
  }
  const seen = new Set();
  for (const a of articlesOf(html)) {
    if (seen.has(a.screenId)) continue;
    if (!c.prefixes.some((p) => a.screenId.startsWith(`${p}-`))) continue; // 기획서의 다른 종류 화면
    seen.add(a.screenId);
    if (page.has(a.screenId) && !a.designed) out.screens.push({ screenId: a.screenId, page: page.get(a.screenId) });
  }
  return out;
}

/** 경고 문장(빌드·doctor 공통). */
function message(res) {
  const list = res.screens.map((s) => `${s.screenId}(${s.page})`).join(', ');
  return `디자인 이후 표시 누락 — ${({ front: 'Front', admin: 'Admin' })[res.channel] || res.channel}: 퍼블 페이지와 대응이 확인된 화면 ${res.screens.length}개의 기획서 article에 data-spec-designed가 없다: ${list}. 기획 스킬이 이 화면을 디자인 이후로 알아보지 못한다(와이어프레임을 고치지 않는 근거) — lv-spec에 표시를 요청하세요(막지 않는다).`;
}

module.exports = { articlesOf, missing, message };
