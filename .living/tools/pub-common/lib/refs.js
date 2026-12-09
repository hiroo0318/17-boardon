'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseHtml, localTarget } = require('./channel');

/**
 * 로컬 참조 수집기(§4-8 "로컬 참조의 분류와 경로 봉쇄", 2026-09-27) — pub-verify와 리뷰 문서 인라인 단계가 같은 것을 쓴다.
 * 항목 { kind: 'link'|'resource'|'unsupported', tag, attr, value, target, from, line, error? }
 *  - link: `a[href]`(존재·봉쇄 검사만, 인라인하지 않는다)
 *  - unsupported: `area[href]`·`form[action]`·`iframe src`·`frame src` — 뷰어가 다루지 않는 이동 수단이라 수집하되 검증기가 거부한다(2026-09-27)
 *  - resource: 아래 RESOURCE_ATTRS의 속성, `img/source srcset`(후보마다), 인라인 `style` 속성·`<style>` 본문·CSS 파일의
 *    `url()`·`@import`(따옴표·`url()`·무따옴표 형식, CSS 파일은 재귀)
 * 외부 URL·`#`·`javascript:`·`data:`는 제외한다(localTarget이 null).
 */
const RESOURCE_ATTRS = {
  href: ['link'],
  src: ['script', 'img', 'source', 'video', 'audio', 'input', 'track', 'embed'],
  poster: ['video'],
  data: ['object']
};
const SRCSET_TAGS = ['img', 'source'];
const LINK_TAGS = ['a'];
const UNSUPPORTED_ATTRS = { href: ['area'], action: ['form'], src: ['iframe', 'frame'] };

function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

/** 참조가 로컬(채널 안을 가리킬 수 있는) 참조인가 — 외부·#·javascript:·data:·빈 값이면 false. */
function isLocalRef(value) {
  return localTarget(value, 'x.html') !== null;
}

/**
 * 수집기의 경로 해석(참조 값 + 참조한 파일 → 채널 기준 정규화 경로). 인라인 단계·검증기가 같은 해석을 쓴다.
 * 로컬이 아니면 null. `#`·`?` 뒤를 분리한 **경로 부분만 한 번** decodeURIComponent 한다(브라우저와 같은 해석, 2026-09-27) —
 * 디코딩 결과에 대해 봉쇄·존재를 판정한다(`%2e%2e/` → `..`). 잘못된 퍼센트 인코딩이면 { error }.
 * 프로젝트에서 퍼센트 디코딩은 여기 한 곳뿐이다.
 */
function targetOf(value, fromFile) {
  if (localTarget(value, fromFile) === null) return null;
  const bare = String(value).trim().split('#')[0].split('?')[0];
  let decoded;
  try {
    decoded = decodeURIComponent(bare);
  } catch (err) {
    return { error: `잘못된 퍼센트 인코딩 \`${bare}\`` };
  }
  const base = path.posix.dirname(fromFile);
  return path.posix.normalize(base === '.' ? decoded : `${base}/${decoded}`);
}

/** 참조 URL의 쿼리에서 이름 하나의 값(URLSearchParams — decodeURIComponent를 직접 쓰지 않는다). 없으면 null. */
function queryParam(ref, name) {
  const at = String(ref).indexOf('?');
  if (at === -1) return null;
  return new URLSearchParams(String(ref).slice(at + 1).split('#')[0]).get(name);
}

/**
 * srcset 후보 파싱(HTML 표준 방식): URL = 공백이 아닌 연속 문자(끝의 쉼표는 후보 구분), 서술자는 다음 쉼표까지.
 * `data:` URL 안의 쉼표를 후보 구분으로 오인하지 않는다. 반환 [{ url, start, end }](값 안 위치).
 */
function srcsetCandidates(value) {
  const text = String(value || '');
  const out = [];
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /[\s,]/.test(text[i])) i += 1;
    if (i >= text.length) break;
    const start = i;
    while (i < text.length && !/\s/.test(text[i])) i += 1;
    let end = i;
    let url = text.slice(start, end);
    if (/,+$/.test(url)) {
      url = url.replace(/,+$/, '');
      end = start + url.length;
    } else {
      // 서술자(1x, 100w …)는 괄호 밖 다음 쉼표까지
      let depth = 0;
      while (i < text.length && !(text[i] === ',' && depth === 0)) {
        if (text[i] === '(') depth += 1;
        else if (text[i] === ')') depth = Math.max(0, depth - 1);
        i += 1;
      }
    }
    if (url) out.push({ url, start, end });
  }
  return out;
}

/** srcset 값 → URL 후보 목록. */
function srcsetUrls(value) {
  return srcsetCandidates(value).map((c) => c.url);
}

/** CSS 주석을 같은 길이의 공백으로 지운다(위치·줄 번호 유지). */
function blankComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

const IMPORT_RE = /@import\s+(?:url\(\s*(['"]?)([^'")]*?)\1\s*\)|(['"])([^'"]*)\3|([^\s;'"()]+))/g;
const URL_RE = /url\(\s*(['"]?)([^'")]*?)\1\s*\)/g;

/**
 * CSS 텍스트의 참조 — `@import`(세 형식)와 그 밖의 `url()`. 반환 [{ attr: '@import'|'url()', value, index, end }].
 * `@import url(x)`의 url()은 한 번만(@import로) 센다.
 */
function cssRefs(css) {
  const text = blankComments(css);
  const out = [];
  const taken = [];
  let m;
  IMPORT_RE.lastIndex = 0;
  while ((m = IMPORT_RE.exec(text))) {
    const value = m[2] !== undefined ? m[2] : m[4] !== undefined ? m[4] : m[5];
    out.push({ attr: '@import', value: value.trim(), index: m.index, end: m.index + m[0].length, form: m[2] !== undefined ? 'url' : m[4] !== undefined ? 'quoted' : 'bare' });
    taken.push([m.index, m.index + m[0].length]);
  }
  URL_RE.lastIndex = 0;
  while ((m = URL_RE.exec(text))) {
    const at = m.index;
    if (taken.some(([s, e]) => at >= s && at < e)) continue;
    out.push({ attr: 'url()', value: m[2].trim(), index: at, end: at + m[0].length });
  }
  return out.sort((a, b) => a.index - b.index);
}

/**
 * 한 출처(페이지 또는 CSS 파일)의 로컬 참조를 모은다.
 * source: 페이지 모델 { file, html, root? } 또는 CSS 파일 { file }(내용은 channelDir에서 읽는다).
 * options.followCss(기본 true): 참조된 CSS 파일(링크된 stylesheet·@import)을 재귀로 따라간다. 순환은 한 번만 방문.
 */
function collectLocalRefs(source, channelDir, options = {}) {
  const followCss = options.followCss !== false;
  const out = [];
  const visitedCss = new Set();

  const add = (item) => {
    const target = targetOf(item.value, item.from);
    if (target === null) return;
    if (typeof target === 'object') {
      out.push({ ...item, target: null, error: target.error });
      return;
    }
    out.push({ ...item, target });
    if (followCss && item.kind === 'resource' && /\.css$/i.test(target) && !visitedCss.has(target)) {
      visitedCss.add(target);
      const inside = resolveInside(channelDir, target);
      if (inside.ok && inside.exists) collectCss(fs.readFileSync(inside.abs, 'utf8'), target, 0);
    }
  };

  const collectCss = (css, from, baseLine, tag = 'css') => {
    for (const r of cssRefs(css)) {
      add({ kind: 'resource', tag, attr: r.attr, value: r.value, from, line: baseLine ? baseLine + lineAt(css, r.index) - 1 : lineAt(css, r.index) });
    }
  };

  if (source.css !== undefined || /\.css$/i.test(source.file)) {
    // CSS 텍스트(파일 또는 페이지의 style 조각 — 조각은 file이 페이지라 경로를 페이지 기준으로 푼다)
    if (/\.css$/i.test(source.file)) visitedCss.add(source.file);
    const css = source.css !== undefined ? source.css : fs.readFileSync(path.join(channelDir, source.file), 'utf8');
    collectCss(css, source.file, 0);
    return out;
  }

  const html = source.html;
  const root = source.root || parseHtml(html);
  const lineOf = (node) => (node.range ? lineAt(html, node.range[0]) : null);
  for (const node of root.querySelectorAll('*')) {
    const tag = node.tagName ? node.tagName.toLowerCase() : '';
    const attrs = node.attributes || {};
    for (const [rawName, value] of Object.entries(attrs)) {
      const attr = rawName.toLowerCase();
      if (UNSUPPORTED_ATTRS[attr] && UNSUPPORTED_ATTRS[attr].includes(tag)) add({ kind: 'unsupported', tag, attr, value, from: source.file, line: lineOf(node) });
      else if (attr === 'href' && LINK_TAGS.includes(tag)) add({ kind: 'link', tag, attr, value, from: source.file, line: lineOf(node) });
      else if (RESOURCE_ATTRS[attr] && RESOURCE_ATTRS[attr].includes(tag)) add({ kind: 'resource', tag, attr, value, from: source.file, line: lineOf(node) });
      else if (attr === 'srcset' && SRCSET_TAGS.includes(tag)) {
        srcsetUrls(value).forEach((u) => add({ kind: 'resource', tag, attr, value: u, from: source.file, line: lineOf(node) }));
      } else if (attr === 'style') {
        collectCss(value, source.file, lineOf(node) || 1, tag);
      }
    }
    if (tag === 'style') collectCss(node.rawText || node.text || '', source.file, lineOf(node) || 1, 'style');
  }
  return out;
}

/**
 * 경로 봉쇄(두 방어선의 판정 하나): target(채널 기준 정규화 경로)이 채널 폴더 안인가.
 * `..` 이탈·루트 절대 경로는 거부. 존재하면 realpath가 realpath(channelDir) 안이어야 한다(외부로 향하는 심볼릭 링크 거부,
 * 채널 안을 가리키는 심볼릭 링크는 허용). 반환 { ok, abs, exists, real?, reason? }.
 */
function resolveInside(channelDir, target) {
  const rel = String(target || '');
  const normalized = path.posix.normalize(rel);
  if (rel === '' || path.posix.isAbsolute(rel) || normalized === '..' || normalized.startsWith('../')) {
    return { ok: false, abs: path.resolve(channelDir, rel), exists: false, reason: 'outside' };
  }
  const root = path.resolve(channelDir);
  const abs = path.join(root, normalized);
  if (!fs.existsSync(abs)) return { ok: true, abs, exists: false };
  const realRoot = fs.realpathSync(root);
  const real = fs.realpathSync(abs);
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
    return { ok: false, abs, exists: true, real, reason: 'symlink-outside' };
  }
  return { ok: true, abs, exists: true, real };
}

module.exports = { RESOURCE_ATTRS, SRCSET_TAGS, LINK_TAGS, UNSUPPORTED_ATTRS, queryParam, collectLocalRefs, resolveInside, isLocalRef, targetOf, cssRefs, srcsetUrls, srcsetCandidates };
