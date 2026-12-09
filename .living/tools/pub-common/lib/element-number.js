'use strict';
/*
 * 요소 번호 — 방식 이름 `ls-e1`(계약 §4-10 "요소 연결", 2026-11-18). 기획서 내보내기(`living export spec`의 사본)와
 * 퍼블 리뷰 문서의 화면 페이지가 이 한 구현을 같이 쓴다. 기술 검증 `element-anchor-spike`의 lib/number.js를 옮긴 것이다.
 *
 * 규칙(이 이름이 붙은 동안 바꾸지 않는다 — 바꾸면 방식 이름을 바꾼다):
 *  - 입력은 그 파일의 HTML 원문. 출력은 같은 원문에 시작 태그마다 ` data-ls-e="N"`을 태그 이름 바로 뒤에 끼운 것뿐이다
 *    (다른 글자는 한 글자도 바꾸지 않는다 — 다시 직렬화하지 않는다).
 *  - N은 원문에 나오는 시작 태그 순서(1부터). 같은 원문이면 언제나 같은 결과다.
 *  - 번호를 붙이지 않는 것: <body> 전의 머리 부분, html·head·body·meta·link·script·style·title·base·noscript·template,
 *    <template> 안(스크립트가 복제해 쓰는 틀이라 번호가 복제본에 따라간다).
 *  - 원문에 없는 요소(스크립트가 만든 것, 파서가 스스로 끼운 tbody 등)에는 번호가 없다 — 그래서 "스크립트가 만든 요소"를 가려낼 수 있다.
 * 토크나이저는 HTML 표준을 줄인 것이다: 주석·doctype·끝 태그·raw text(script·style·textarea·title·xmp·iframe·noembed·noframes·noscript·plaintext)·
 *  따옴표 속성값을 처리한다. 브라우저 파서와 어긋나지 않는지는 pub-build의 브라우저 시험이 원본·번호본의 DOM 모양을 비교해 확인한다.
 *
 * 응답 스크립트(element-agent.js)를 함께 넣는 함수: numberSpec(기획서 사본 — 가드 + 에이전트), numberPage(퍼블 화면 페이지 — 가드).
 * 퍼블 리뷰 문서의 바깥 틀에는 에이전트만(assemble.js가 reviewAgentScript()를 넣는다). 작업 원본·인계본에는 넣지 않는다.
 */
const agent = require('./element-agent');

const SCHEME = 'ls-e1';
const ATTR = 'data-ls-e';
const RAW = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'plaintext']);
const SKIP = new Set(['html', 'head', 'body', 'meta', 'link', 'script', 'style', 'title', 'base', 'noscript', 'template']);
const HEADISH = new Set(['html', 'head', 'meta', 'link', 'script', 'style', 'title', 'base', 'noscript', 'template']);
const WS = /[\t\n\f\r ]/;

/** 시작 태그 하나를 읽는다: { name, nameEnd, end(‘>’ 다음), selfClosing } */
function readStartTag(src, lt) {
  const L = src.length;
  let j = lt + 1;
  while (j < L && !WS.test(src[j]) && src[j] !== '/' && src[j] !== '>') j += 1;
  const name = src.slice(lt + 1, j).toLowerCase();
  let k = j;
  let selfClosing = false;
  while (k < L) {
    while (k < L && (WS.test(src[k]) || src[k] === '/')) { selfClosing = src[k] === '/'; k += 1; }
    if (k >= L || src[k] === '>') break;
    selfClosing = false;
    k += 1; // 속성 이름 — 첫 글자는 '='이어도 이름에 든다(표준)
    while (k < L && !WS.test(src[k]) && src[k] !== '/' && src[k] !== '>' && src[k] !== '=') k += 1;
    let p = k;
    while (p < L && WS.test(src[p])) p += 1;
    if (src[p] !== '=') { k = p; continue; }
    p += 1;
    while (p < L && WS.test(src[p])) p += 1;
    if (src[p] === '"' || src[p] === "'") {
      const e = src.indexOf(src[p], p + 1);
      k = e === -1 ? L : e + 1;
    } else {
      while (p < L && !WS.test(src[p]) && src[p] !== '>') p += 1;
      k = p;
    }
  }
  return { name, nameEnd: j, end: k < L ? k + 1 : L, selfClosing };
}

/** HTML 원문 → { html, count } (번호만 — 스크립트는 넣지 않는다). */
function numberHtml(src) {
  const L = src.length;
  const out = [];
  let last = 0;
  let i = 0;
  let n = 0;
  let inBody = false;
  let tmpl = 0;
  while (i < L) {
    const lt = src.indexOf('<', i);
    if (lt === -1) break;
    const c = src[lt + 1];
    if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt + 4); i = e === -1 ? L : e + 3; continue; }
    if (c === '!' || c === '?') { const e = src.indexOf('>', lt + 2); i = e === -1 ? L : e + 1; continue; }
    if (c === '/') {
      const m = /^<\/([a-zA-Z][^\t\n\f\r />]*)/.exec(src.slice(lt, lt + 40));
      if (m && m[1].toLowerCase() === 'template' && tmpl > 0) tmpl -= 1;
      const e = src.indexOf('>', lt + 2);
      i = e === -1 ? L : e + 1;
      continue;
    }
    if (!c || !/[a-zA-Z]/.test(c)) { i = lt + 1; continue; }
    const t = readStartTag(src, lt);
    if (t.name === 'body' || (!inBody && !HEADISH.has(t.name))) inBody = true;
    if (inBody && tmpl === 0 && !SKIP.has(t.name)) {
      n += 1;
      out.push(src.slice(last, t.nameEnd), ` ${ATTR}="${n}"`);
      last = t.nameEnd;
    }
    if (t.name === 'template' && !t.selfClosing) tmpl += 1;
    i = t.end;
    if (RAW.has(t.name) && !t.selfClosing) {
      if (t.name === 'plaintext') break;
      const re = new RegExp(`</${t.name}[\\t\\n\\f\\r />]`, 'ig');
      re.lastIndex = i;
      const m = re.exec(src);
      i = m ? m.index : L;
    }
  }
  out.push(src.slice(last));
  return { html: out.join(''), count: n };
}

/**
 * 머리 앞쪽 자리에 끼운다 — `<meta charset>`이 있으면 그 바로 뒤(인코딩 선언이 파일 앞 1024바이트 밖으로 밀리지 않게),
 * 없으면 `<head>` 시작 태그 뒤, `<head>`가 없으면 `<html>` 시작 태그 뒤, 그것도 없으면 doctype 뒤, 다 없으면 맨 앞.
 * 감싸는 태그를 새로 만들지 않는다(걷어내면 원문 그대로가 되게).
 */
function insertHeadStart(html, snippet) {
  const head = /<head(?:[\t\n\f\r ][^>]*)?>/i.exec(html);
  if (head) {
    const at = head.index + head[0].length;
    const close = html.search(/<\/head[\t\n\f\r >]|<body[\t\n\f\r >]/i);
    const charset = /<meta[\t\n\f\r ][^>]*charset[^>]*>/i.exec(html.slice(at, close === -1 ? undefined : close));
    const where = charset ? at + charset.index + charset[0].length : at;
    return html.slice(0, where) + snippet + html.slice(where);
  }
  const root = /<html(?:[\t\n\f\r ][^>]*)?>/i.exec(html);
  if (root) return html.slice(0, root.index + root[0].length) + snippet + html.slice(root.index + root[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) return html.slice(0, doctype[0].length) + snippet + html.slice(doctype[0].length);
  return snippet + html;
}

/** 마지막 `</body>` 바로 앞(없으면 끝). */
function insertBodyEnd(html, snippet) {
  const at = html.toLowerCase().lastIndexOf('</body>');
  return at === -1 ? html + snippet : html.slice(0, at) + snippet + html.slice(at);
}

/** 기획서 사본: 번호 + 가드(머리 앞쪽) + 에이전트(본문 끝, 기획서용). */
function numberSpec(src) {
  const r = numberHtml(src);
  return { html: insertBodyEnd(insertHeadStart(r.html, agent.guardScript()), agent.agentScript('spec')), count: r.count };
}

/** 퍼블 화면 페이지(리뷰 문서의 srcdoc): 번호 + 가드. 에이전트는 바깥 틀에 하나(reviewAgentScript). */
function numberPage(src) {
  const r = numberHtml(src);
  return { html: insertHeadStart(r.html, agent.guardScript()), count: r.count };
}

/** 퍼블 리뷰 문서 바깥 틀의 에이전트 스크립트(본문 끝에 넣는다). */
function reviewAgentScript() {
  return agent.agentScript('review');
}

/**
 * 번호 속성과 응답 스크립트를 걷어낸다(시험·확인용) — numberSpec·numberPage의 결과에 쓰면 원문이 그대로 돌아온다.
 * 원문에 같은 모양(` data-ls-e="N"`이 태그 이름 바로 뒤)이 있었다면 그것도 걷힌다 — 그런 원문은 isNumbered로 미리 알 수 있다.
 */
function stripAnchors(html) {
  return agent.stripScripts(html).replace(/(<[a-zA-Z][^\t\n\f\r />]*) data-ls-e="[0-9]+"/g, '$1');
}

/** 이미 번호 모양이 들어 있는 원문인가(태그 이름 바로 뒤의 ` data-ls-e="N"`). */
function isNumbered(html) {
  return /<[a-zA-Z][^\t\n\f\r />]* data-ls-e="[0-9]+"/.test(html);
}

module.exports = { SCHEME, ATTR, numberHtml, numberSpec, numberPage, reviewAgentScript, stripAnchors, isNumbered, insertHeadStart, insertBodyEnd };
