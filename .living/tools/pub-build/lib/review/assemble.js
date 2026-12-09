'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const channelLib = require('../../../pub-common/lib/channel');
const transform = require('../transform');
const refsLib = require('../../../pub-common/lib/refs');
const anchorLib = require('../../../pub-common/lib/element-number');

const ASSET_DIR = __dirname;
const MIME = {
  '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.avif': 'image/avif',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.eot': 'application/vnd.ms-fontobject',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg'
};
const DEFAULT_MOBILE = '393x852';

/** 키 정렬·공백 없는 정규 JSON(§4-7-4와 같은 정의) — descHash용. */
function canonicalJson(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((v) => (canonicalJson(v) === undefined ? 'null' : canonicalJson(v))).join(',') + ']';
  const parts = [];
  for (const key of Object.keys(value).sort()) {
    const encoded = canonicalJson(value[key]);
    if (encoded !== undefined) parts.push(JSON.stringify(key) + ':' + encoded);
  }
  return '{' + parts.join(',') + '}';
}

function descHash(raw) {
  return 'sha256:' + crypto.createHash('sha256').update(canonicalJson(raw), 'utf8').digest('hex');
}

function escAttr(text) {
  return String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

function escHtml(text) {
  return String(text === null || text === undefined ? '' : text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/** `<script type="application/json">` 안에 넣을 JSON — `</script>`·`<!--`가 생기지 않게 `<`를 이스케이프. */
function jsonScript(id, value) {
  const text = JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<script type="application/json" id="${id}" data-spec-only>${text}</script>`;
}

/** 인라인 `<script>` 본문 — `</script` 조합만 끊는다. */
function scriptText(code) {
  return code.replace(/<\/script/gi, '<\\/script');
}

function asset(name) {
  return fs.readFileSync(path.join(ASSET_DIR, name), 'utf8');
}

/** `<head>` 맨 앞에 끼워 넣는다(없으면 `<html>` 뒤, 그것도 없으면 맨 앞). */
function injectHeadStart(html, snippet) {
  const head = /<head\b[^>]*>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + snippet + html.slice(head.index + head[0].length);
  const root = /<html\b[^>]*>/i.exec(html);
  if (root) return html.slice(0, root.index + root[0].length) + '<head>' + snippet + '</head>' + html.slice(root.index + root[0].length);
  return snippet + html;
}

/** 리뷰 문서 위치 → 채널 폴더 상대 URL(끝 `/`). 경로 조각은 URL 인코딩한다(공백 등). */
function baseHref(reviewDir, channelDir) {
  const rel = path.relative(path.resolve(reviewDir), path.resolve(channelDir)).split(path.sep).join('/');
  if (rel === '') return './';
  return rel.split('/').map((s) => (s === '..' || s === '.' ? s : encodeURIComponent(s))).join('/') + '/';
}

// ---------- --inline: 로컬 자원 → data URI (§4-8 로컬 참조의 분류와 경로 봉쇄) ----------

/** 인라인 실패 — 원본 참조를 남기지 않고 멈춘다. build.js가 BuildError로 바꾼다. */
class InlineError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InlineError';
  }
}

function dataUri(buffer, file) {
  const mime = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  return `data:${mime};base64,${buffer.toString('base64')}`;
}

/**
 * 채널 기준 경로의 파일 → data URI. **읽기 직전마다** 경로 봉쇄를 다시 판정한다(두 번째 방어선):
 * `..` 이탈·외부로 향하는 심볼릭 링크·없는 파일은 InlineError. CSS면 안의 참조도 먼저 인라인하고,
 * 순환 `@import`는 경로 체인을 보여 주며 실패한다.
 */
function inlineFile(channelDir, target, chain = []) {
  const inside = refsLib.resolveInside(channelDir, target);
  if (!inside.ok) {
    throw new InlineError(
      inside.reason === 'symlink-outside'
        ? `퍼블 폴더 밖 경로 ${inside.real}(퍼블 폴더 안 심볼릭 링크 ${target}의 실체)를 인라인하지 않는다.`
        : `퍼블 폴더 밖 경로 ${target}을 인라인하지 않는다.`
    );
  }
  if (!inside.exists || !fs.statSync(inside.abs).isFile()) throw new InlineError(`인라인할 파일이 없다: ${target}`);
  if (path.extname(target).toLowerCase() === '.css') {
    if (chain.includes(target)) throw new InlineError(`순환 @import: ${[...chain, target].join(' → ')}`);
    const css = inlineCss(fs.readFileSync(inside.abs, 'utf8'), target, channelDir, [...chain, target]);
    return dataUri(Buffer.from(css, 'utf8'), target);
  }
  return dataUri(fs.readFileSync(inside.abs), target);
}

/** 참조 값 하나 → data URI(로컬이 아니면 그대로). 경로 해석은 수집기와 같은 targetOf. */
function inlineRef(value, fromFile, channelDir, chain) {
  const target = refsLib.targetOf(value, fromFile);
  if (target === null) return value;
  if (typeof target === 'object') throw new InlineError(`${fromFile}: ${target.error} — 인라인하지 않는다.`);
  return inlineFile(channelDir, target, chain);
}

/**
 * CSS 텍스트의 `url()`·`@import`(따옴표·url()·무따옴표) — 수집기의 cssRefs 위치 그대로 바꾼다.
 * `@import`는 `@import url("data:…")`로 쓴다. fromFile은 CSS 파일 또는(인라인 style이면) 페이지.
 */
function inlineCss(css, fromFile, channelDir, chain = []) {
  let out = '';
  let last = 0;
  for (const r of refsLib.cssRefs(css)) {
    const next = inlineRef(r.value, fromFile, channelDir, chain);
    if (next === r.value) continue;
    out += css.slice(last, r.index) + (r.attr === '@import' ? `@import url("${next}")` : `url("${next}")`);
    last = r.end;
  }
  return out + css.slice(last);
}

/** srcset — 수집기와 같은 후보 파서로 URL 위치만 바꾼다(서술자·구분 쉼표 보존). */
function inlineSrcset(value, fromFile, channelDir) {
  let out = '';
  let last = 0;
  for (const c of refsLib.srcsetCandidates(value)) {
    out += value.slice(last, c.start) + inlineRef(c.url, fromFile, channelDir, []);
    last = c.end;
  }
  return out + value.slice(last);
}

/**
 * 페이지 HTML의 자원 참조를 data URI로(수집기와 같은 속성 표: RESOURCE_ATTRS·srcset·style 속성·<style> 본문).
 * `a[href]`·`area[href]`(kind: link)는 인라인하지 않는다 — 뷰어가 화면 이동으로 가로챈다.
 */
function inlinePage(html, file, channelDir) {
  let out = transform.rewriteStartTags(html, (tag) => {
    const name = tag.name.toLowerCase();
    const edits = [];
    for (const a of tag.attrs) {
      if (a.value === null) continue;
      const attrName = a.name.toLowerCase();
      // 뷰어가 다루지 않는 이동 수단(두 번째 방어선 — 검증기가 먼저 막는다)
      if (refsLib.UNSUPPORTED_ATTRS[attrName] && refsLib.UNSUPPORTED_ATTRS[attrName].includes(name) && refsLib.isLocalRef(a.value)) {
        throw new InlineError(`${file}: <${name} ${attrName}="${a.value}">는 리뷰 문서가 지원하지 않는다(검증기가 먼저 막는 이동 수단).`);
      }
      let next = a.value;
      if (refsLib.RESOURCE_ATTRS[attrName] && refsLib.RESOURCE_ATTRS[attrName].includes(name)) next = inlineRef(a.value, file, channelDir, []);
      else if (attrName === 'srcset' && refsLib.SRCSET_TAGS.includes(name)) next = inlineSrcset(a.value, file, channelDir);
      else if (attrName === 'style') next = inlineCss(a.value, file, channelDir);
      if (next !== a.value) {
        const quoted = a.quote ? next.replace(new RegExp(a.quote, 'g'), a.quote === '"' ? '&quot;' : '&#39;') : `"${next.replace(/"/g, '&quot;')}"`;
        edits.push({ start: a.valueStart, end: a.valueEnd, insert: quoted });
      }
    }
    if (!edits.length) return undefined;
    let text = tag.text;
    edits.sort((x, y) => y.start - x.start).forEach((e) => { text = text.slice(0, e.start) + e.insert + text.slice(e.end); });
    return text;
  });
  out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, (whole, open, body, close) => open + inlineCss(body, file, channelDir) + close);
  return out;
}

/**
 * 인라인 완전성: 변환 뒤 같은 수집기로 다시 모아 자원 참조가 하나라도 남으면 명시적 실패(원본 참조 잔존 금지).
 * rewrite는 테스트가 바꿔 끼울 수 있다(지원하지 않는 형식 주입).
 */
function inlineCompletely(html, file, channelDir, rewrite = inlinePage) {
  const out = rewrite(html, file, channelDir);
  const left = refsLib.collectLocalRefs({ file, html: out }, channelDir, { followCss: false }).filter((r) => r.kind === 'resource' || r.kind === 'unsupported');
  if (left.length) {
    throw new InlineError(
      `${file}: 인라인하지 못한 자원 참조가 남았다(지원하지 않는 형식) — ` +
        left.map((r) => `<${r.tag} ${r.attr}> ${r.value}${r.line ? ` (${r.line}행)` : ''}`).join(', ')
    );
  }
  return out;
}

/**
 * 단일 파일 검사(§4-8 리뷰 문서 세부): 로컬 자원 참조(link href·script src·img src·srcset·CSS url()) 중
 * data:·절대 URL·#·javascript:가 아닌 것. 절대 http(s) 자원은 따로 모은다(오프라인 단일 파일 아님).
 */
function resourceRefs(html) {
  const local = [];
  const external = [];
  const note = (ref, where) => {
    const value = String(ref || '').trim();
    if (!value || value.startsWith('#') || /^(data|javascript|about|blob):/i.test(value)) return;
    if (/^(https?:)?\/\//i.test(value)) external.push(`${where} ${value}`);
    else if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) local.push(`${where} ${value}`);
  };
  const root = channelLib.parseHtml(html);
  // 연결 힌트(preconnect·dns-prefetch·prefetch)는 자원을 불러오지 않는다 — 외부 가변 참조로 세지 않는다
  root.querySelectorAll('link[href]').filter((n) => !/\b(preconnect|dns-prefetch|prefetch)\b/i.test(n.getAttribute('rel') || '')).forEach((n) => note(n.getAttribute('href'), '<link href>'));
  // 버전 고정(§4-8 "빌드 보강")이 보는 정적 자원 참조: 위 + script·img·source·video·audio·input·track·embed의 src, video poster, object data, iframe·frame의 src
  root.querySelectorAll('script[src]').forEach((n) => note(n.getAttribute('src'), '<script src>'));
  for (const [attr, tags] of Object.entries(refsLib.RESOURCE_ATTRS)) {
    if (attr === 'href') continue;
    for (const tag of tags) {
      if (tag === 'script') continue;
      root.querySelectorAll(`${tag}[${attr}]`).forEach((n) => note(n.getAttribute(attr), `<${tag} ${attr}>`));
    }
  }
  ['iframe', 'frame'].forEach((tag) => root.querySelectorAll(`${tag}[src]`).forEach((n) => note(n.getAttribute('src'), `<${tag} src>`)));
  root.querySelectorAll('[srcset]').forEach((n) =>
    refsLib.srcsetUrls(n.getAttribute('srcset')).forEach((u) => note(u, `<${n.tagName.toLowerCase()} srcset>`)));
  const cssTexts = [
    ...root.querySelectorAll('style').map((n) => n.rawText || n.text),
    ...root.querySelectorAll('[style]').map((n) => n.getAttribute('style'))
  ];
  cssTexts.forEach((css) => {
    const re = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g;
    let m;
    while ((m = re.exec(css))) note(m[2], 'CSS url()');
    const imp = /@import\s+(['"])([^'"]+)\1/g; // url() 없이 문자열만 쓰는 @import
    while ((m = imp.exec(css))) note(m[2], 'CSS @import');
  });
  return { local, external };
}

// ---------- 불일치(§4-8: 화면별 경고, 빌드는 중단하지 않는다) ----------

function mismatches(pages, desc) {
  const list = [];
  const inChannel = new Set(pages.map((p) => p.screenId));
  for (const page of pages) {
    const pageIds = new Set(page.markers);
    const mapIds = new Set(page.mapMarkers);
    const entry = desc.screens[page.screenId];
    const descIds = new Set(entry ? Object.keys(entry.markers || {}) : []);
    const items = [];
    if (!entry) items.push('디스크립션 내보내기에 이 화면이 없다');
    [...pageIds].filter((n) => !mapIds.has(n)).forEach((n) => items.push(`페이지 data-m ${n}이 map.yml에 없다`));
    if (entry) [...mapIds].filter((n) => !descIds.has(n)).forEach((n) => items.push(`map.yml 마커 ${n}이 디스크립션에 없다(퍼블리싱섹션에만 있는 번호)`));
    [...descIds].filter((n) => !pageIds.has(n)).forEach((n) => items.push(`디스크립션 마커 ${n}이 페이지에 없다(기획섹션에만 있는 번호)`));
    if (items.length) list.push({ screenId: page.screenId, file: page.file, items });
  }
  desc.order.filter((id) => !inChannel.has(id)).forEach((id) => list.push({ screenId: id, file: null, items: ['디스크립션에만 있는 화면 — 퍼블 폴더에 화면 페이지가 없다'] }));
  return list;
}

/** 창 틀의 뒤로가기 버튼(§4A-5 ③ — 기획서 모드에만 보인다, 동작은 viewer.js). */
const BACK_BUTTON = '<button type="button" class="lsr-back" title="뒤로" aria-label="뒤로" disabled><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><polyline points="12.5 4 6.5 10 12.5 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>';

/**
 * 리뷰 문서(§4-8 출력 1) 조립.
 * input: { model, desc: {order, screens}, descRaw, version, room2Version, descMode?('publishing-first' — 흐름 B: 머리에 기획서 버전 대신 "디스크립션: 퍼블과 함께 작성"), builtAt, reviewDir, inline, mobileViewport, buildId }
 * 반환: { html, warnings, mismatches, inline: {local, external} | null, pages }
 */
function assembleReview(input) {
  const { model, desc, descRaw, version, builtAt, reviewDir } = input;
  const room2 = input.room2Version || 'unknown';
  const mobile = input.mobileViewport || DEFAULT_MOBILE;
  const channel = model.structure.channel;
  const warnings = [];

  const screenPages = model.pages.filter((p) => !p.preview && p.screenId);
  const byId = new Map(screenPages.map((p) => [p.screenId, p]));
  const ordered = [...desc.order.filter((id) => byId.has(id)), ...screenPages.map((p) => p.screenId).filter((id) => !desc.order.includes(id))];

  const pages = ordered.map((screenId) => {
    const page = byId.get(screenId);
    const map = model.maps.get(page.file);
    const data = (map && map.data) || {};
    const overlays = {};
    for (const [id, value] of Object.entries(data.overlays && typeof data.overlays === 'object' ? data.overlays : {})) {
      const entry = channelLib.overlayEntry(value);
      overlays[id] = entry.error ? { selector: String(value), open: [], close: [] } : entry;
    }
    const states = {};
    for (const [name, def] of Object.entries(data.states && typeof data.states === 'object' ? data.states : {})) {
      states[name] = def && Array.isArray(def.apply) ? def.apply : [];
    }
    return {
      screenId,
      file: page.file,
      markers: [...new Set(page.markers.map((m) => m.id))],
      mapMarkers: Object.keys(data.markers && typeof data.markers === 'object' ? data.markers : {}).map(String),
      states,
      overlays,
      html: page.html
    };
  });

  const found = mismatches(pages, desc);
  found.forEach((m) => m.items.forEach((item) => warnings.push(`리뷰 문서 불일치 ${m.screenId}${m.file ? `(${m.file})` : ''}: ${item}`)));

  // 페이지 srcdoc — 요소 번호(ls-e1, 계약 §4-10 "요소 연결")는 화면 페이지마다 1부터, 페이지 원문(이스케이프·인라인·base 전)에 붙이고
  // 가드 스크립트를 머리 앞쪽에 넣는다. 인계본 페이지 파일에는 넣지 않는다(인계본은 원본 페이지 파일을 따로 쓴다).
  const base = baseHref(reviewDir, model.dir);
  const inline = { local: [], external: [] };
  const elementCounts = {};
  const frames = pages.map((page) => {
    const numbered = anchorLib.numberPage(page.html);
    elementCounts[page.screenId] = numbered.count;
    let html = input.inline
      ? inlineCompletely(numbered.html, page.file, model.dir, input.rewriteInline)
      : injectHeadStart(numbered.html, `<base href="${escAttr(base)}">`);
    if (input.inline) {
      const refs = resourceRefs(html);
      refs.local.forEach((r) => inline.local.push(`${page.file}: ${r}`));
      refs.external.forEach((r) => inline.external.push(`${page.file}: ${r}`));
    }
    return `<iframe class="lsr-frame" data-screen="${escAttr(page.screenId)}" title="${escAttr(page.screenId)}" srcdoc="${escAttr(html)}"></iframe>`;
  });
  if (input.inline && inline.external.length) {
    warnings.push(`오프라인 단일 파일 아님 — 절대 URL 자원 ${inline.external.length}건: ${inline.external.join(', ')} — 버전 고정 불완전(이 자원이 바뀌면 이 버전 리뷰 문서의 화면도 바뀌어 보인다)`);
  }

  const spec = {
    channel,
    version,
    order: ordered,
    mobileViewport: mobile,
    // 뷰어가 실행 시 이 상대경로를 절대 URL로 바꿔 srcdoc을 설정한다 — Chrome 프리로드 스캐너가 srcdoc 안의
    // 상대 <base>를 무시하고 리뷰 문서 기준으로 한 번 더 요청(404)하는 것을 막기 위함. --inline이면 base가 없다.
    baseHref: input.inline ? null : base,
    pageFiles: Object.fromEntries(model.pages.filter((p) => !p.preview && p.screenId).map((p) => [p.file, p.screenId])),
    screens: Object.fromEntries(pages.map((p) => [p.screenId, { file: p.file, markers: p.markers, states: p.states, overlays: p.overlays }]))
  };

  const mismatchHtml = found.length
    ? found.map((m) => `<h2>${escHtml(m.screenId)}${m.file ? ` <small>${escHtml(m.file)}</small>` : ''}</h2><ul>${m.items.map((i) => `<li>${escHtml(i)}</li>`).join('')}</ul>`).join('')
    : '<p>불일치 없음.</p>';
  const offline = input.inline && inline.external.length
    ? `<p class="lsr-note"><b>오프라인 단일 파일 아님</b> — 절대 URL 자원: ${inline.external.map(escHtml).join(', ')} — <b>버전 고정 불완전</b>(이 자원이 바뀌면 이 버전 퍼블리싱 화면도 바뀌어 보인다)</p>`
    : '';
  const warnCount = found.reduce((n, m) => n + m.items.length, 0) + (offline ? 1 : 0);
  const hash = descHash(descRaw);

  const html = `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(channel)} 퍼블리싱 화면 v${escHtml(version)}</title>
<meta name="ls-binding" content="room2=${escAttr(room2)};room3=${escAttr(version)};descHash=${escAttr(hash)}">${input.descMode ? `\n<meta name="ls-desc-mode" content="${escAttr(input.descMode)}">` : ''}
<meta name="living-review-version" content="${escAttr(version)}">${input.buildId ? `\n<meta name="living-build-id" content="${escAttr(input.buildId)}">` : ''}${input.draftNotice ? `\n<meta name="ls-review-draft" content="${escAttr(input.draftNotice)}">` : ''}
<meta name="ls-review-channel" content="${escAttr(channel)}">
<meta name="ls-review-built" content="${escAttr(builtAt)}">
<meta name="ls-mobile-viewport" content="${escAttr(mobile)}">
<style data-spec-only>
${asset('viewer.css')}
</style>
</head>
<body class="lsr-mode-spec" data-spec-only>
<header class="lsr-header" data-spec-only>
  <button type="button" class="lsr-icon-btn lsr-nav-btn lsr-spec-only-ctl" aria-expanded="true" aria-controls="lsr-nav" title="화면목록 펼치기/접기" aria-label="화면목록 펼치기/접기"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><rect x="2.5" y="3" width="15" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><line x1="7.5" y1="3" x2="7.5" y2="17" stroke="currentColor" stroke-width="1.4"/></svg></button>
  <h1 class="lsr-title">${escHtml(channel)} 퍼블리싱 화면<small>빌드 ${escHtml(builtAt)}</small></h1>
  <div class="lsr-meta">
    <span class="lsr-tag">v${escHtml(version)}</span>
    ${input.descMode === 'publishing-first' ? `<span class="lsr-tag" title="흐름 B — 디스크립션은 이 퍼블리싱 화면과 같은 버전으로 함께 작성했다(별도 기획서 버전 없음)">디스크립션: 퍼블과 함께 작성(흐름 B)</span>` : `<span class="lsr-tag" title="기준 기획서 버전(이 퍼블리싱 화면이 담은 디스크립션의 기획서 버전)">기획 ${escHtml(room2)}</span>`}${input.draftNotice ? `\n  <span class="lsr-tag lsr-draft" title="최종 퍼블리싱 파일이 아닌 미리보기용" style="background:#b45309;color:#fff">${escHtml(input.draftNotice)}</span>` : ''}
    ${warnCount ? `<button type="button" class="lsr-warn-btn" title="불일치 목록">불일치 ${warnCount}</button>` : ''}
    <span class="lsr-srch lsr-spec-only-ctl">
      <input class="lsr-search" type="search" placeholder="문서 검색" aria-label="문서 검색">
      <button type="button" class="lsr-srch-btn" title="검색(Enter)">검색</button>
      <span class="lsr-srch-info" aria-live="polite" hidden></span>
      <button type="button" class="lsr-srch-nav lsr-srch-prev" title="이전 결과" aria-label="이전 결과" hidden>▲</button>
      <button type="button" class="lsr-srch-nav lsr-srch-next" title="다음 결과" aria-label="다음 결과" hidden>▼</button>
      <button type="button" class="lsr-srch-nav lsr-srch-clear" title="검색 지우기" aria-label="검색 지우기" hidden>✕</button>
    </span>
    <label class="lsr-mk-toggle lsr-spec-only-ctl"><input type="checkbox" class="lsr-mk-input" checked> 마커 표시</label>
    <div class="lsr-switch" role="group" aria-label="모드">
      <button type="button" data-mode="basic">기본</button><button type="button" data-mode="spec" class="on">기획서</button>
    </div>
    <div class="lsr-switch" role="group" aria-label="미리보기 폭">
      <button type="button" data-device="pc" class="on">PC</button><button type="button" data-device="mobile">모바일</button>
    </div>
    <button type="button" class="lsr-icon-btn lsr-desc-btn lsr-spec-only-ctl" aria-expanded="true" aria-controls="lsr-desc" title="디스크립션 펼치기/접기" aria-label="디스크립션 펼치기/접기"><svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><rect x="2.5" y="3" width="15" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><line x1="12.5" y1="3" x2="12.5" y2="17" stroke="currentColor" stroke-width="1.4"/></svg></button>
  </div>
</header>
<section class="lsr-mismatch" data-spec-only hidden aria-label="불일치 목록">
${mismatchHtml}
${offline}
<p class="lsr-note">페이지 data-m ∉ map.yml / map.yml 마커 ∉ 디스크립션 / 디스크립션 마커 ∉ 페이지를 화면별로 보여 준다(§4-8). 빌드는 중단하지 않았다.</p>
</section>
<div class="lsr-body" data-spec-only>
  <nav class="lsr-nav" id="lsr-nav" aria-label="화면목록"></nav>
  <main class="lsr-stage">
    <div class="lsr-screen-head"><span class="lsr-sh-id"></span><h2 class="lsr-sh-name"></h2><span class="lsr-sh-path"></span><span class="lsr-sh-where"></span></div>
    <div class="lsr-window">
      <div class="lsr-chrome-top"><span class="lsr-dots" aria-hidden="true"><i></i><i></i><i></i></span>${BACK_BUTTON}<span class="lsr-addr"></span></div>
      <div class="lsr-frame-wrap">
        <template id="lsr-frames" data-spec-only>
${frames.map((f) => '          ' + f).join('\n')}
        </template>
        <div class="lsr-badges" aria-hidden="true"></div>
      </div>
      <div class="lsr-chrome-bottom">${BACK_BUTTON}<span class="lsr-addr"></span></div>
    </div>
  </main>
  <aside class="lsr-desc" id="lsr-desc" aria-label="디스크립션"></aside>
</div>
<div class="lsr-toast" role="status" hidden data-spec-only></div>
<div class="lsr-dialog" role="alertdialog" aria-modal="true" aria-labelledby="lsr-dialog-msg" hidden data-spec-only><div class="lsr-dialog-box"><p class="lsr-dialog-msg" id="lsr-dialog-msg"></p><div class="lsr-dialog-btns"><button type="button" data-act="reload">다시 불러오기</button><button type="button" data-act="cancel">취소 — 팝업 유지</button></div></div></div>
${jsonScript('ls-desc', desc)}
${jsonScript('ls-map', spec)}
<script data-spec-only>
${scriptText(asset('logic.js'))}
</script>
<script data-spec-only>
${scriptText(asset('adapter.js'))}
</script>
<script data-spec-only>
${scriptText(asset('viewer.js'))}
</script>
${anchorLib.reviewAgentScript()}
</body>
</html>
`;

  // 버전 고정(F-20): --inline이고 외부 가변 참조가 0건일 때만 "고정"이다. 인라인이 아니면 채널 폴더를 그대로 읽는다(이후 수정이 보인다).
  const freeze = { frozen: !!input.inline && inline.external.length === 0, inline: !!input.inline, external: input.inline ? inline.external : [] };
  return { html, warnings, mismatches: found, inline: input.inline ? inline : null, freeze, pages, descHash: hash, elements: { scheme: anchorLib.SCHEME, pages: elementCounts } };
}

module.exports = { assembleReview, InlineError, inlineFile, inlinePage, inlineCompletely, inlineCss, canonicalJson, descHash, baseHref, injectHeadStart, resourceRefs, mismatches, jsonScript, DEFAULT_MOBILE };
