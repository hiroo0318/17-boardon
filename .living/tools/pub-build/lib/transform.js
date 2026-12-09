'use strict';

const { isLocalRef } = require('../../pub-common/lib/refs');

/**
 * HTML 원문의 시작 태그만 골라 고친다 — 요소·공백·주석·들여쓰기·script/style 본문은 한 글자도 바꾸지 않는다.
 * `edit(tag)`는 { name, text, attrs:[{name, value, quote, start, end, valueStart, valueEnd}] }를 받아
 * 새 태그 문자열(또는 그대로 둘 때 undefined)을 돌려준다. 위치는 태그 문자열 기준이다.
 */
function rewriteStartTags(html, edit) {
  let out = '';
  let i = 0;
  while (i < html.length) {
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      const stop = end === -1 ? html.length : end + 3;
      out += html.slice(i, stop);
      i = stop;
      continue;
    }
    const m = /^<([A-Za-z][A-Za-z0-9-]*)/.exec(html.slice(i, i + 64));
    if (!m) {
      out += html[i];
      i += 1;
      continue;
    }
    const tag = readTag(html, i, m[1]);
    const replaced = edit(tag);
    out += replaced === undefined ? tag.text : replaced;
    i = tag.end;
    const lower = tag.name.toLowerCase();
    if ((lower === 'script' || lower === 'style') && !/\/>$/.test(tag.text)) {
      const close = html.toLowerCase().indexOf(`</${lower}`, i);
      const stop = close === -1 ? html.length : close;
      out += html.slice(i, stop);
      i = stop;
    }
  }
  return out;
}

function readTag(html, start, name) {
  const attrs = [];
  let i = start + 1 + name.length;
  while (i < html.length && html[i] !== '>') {
    const wsStart = i;
    while (i < html.length && /\s/.test(html[i])) i += 1;
    if (html[i] === '>' || i >= html.length) break;
    if (html[i] === '/') {
      i += 1;
      continue;
    }
    const nameStart = i;
    while (i < html.length && !/[\s=>]/.test(html[i]) && !(html[i] === '/' && html[i + 1] === '>')) i += 1;
    const attrName = html.slice(nameStart, i);
    let j = i;
    while (j < html.length && /\s/.test(html[j])) j += 1;
    let value = null;
    let quote = '';
    let valueStart = -1;
    let valueEnd = -1;
    if (html[j] === '=') {
      j += 1;
      while (j < html.length && /\s/.test(html[j])) j += 1;
      if (html[j] === '"' || html[j] === "'") {
        quote = html[j];
        const close = html.indexOf(quote, j + 1);
        valueStart = j + 1;
        valueEnd = close === -1 ? html.length : close;
        value = html.slice(valueStart, valueEnd);
        i = valueEnd + 1;
      } else {
        valueStart = j;
        while (j < html.length && !/[\s>]/.test(html[j])) j += 1;
        valueEnd = j;
        value = html.slice(valueStart, valueEnd);
        i = j;
      }
    }
    attrs.push({ name: attrName, value, quote, start: wsStart - start, end: i - start, valueStart: valueStart - start, valueEnd: valueEnd - start });
    if (attrName === '') i += 1; // 방어: 진행 보장
  }
  const end = Math.min(i + 1, html.length);
  return { name, text: html.slice(start, end), attrs, end };
}

/** 시작 태그 문자열에서 조각을 바꾼다(뒤에서부터 적용해 위치가 어긋나지 않게). */
function splice(text, edits) {
  let result = text;
  edits.sort((a, b) => b.start - a.start).forEach((e) => {
    result = result.slice(0, e.start) + e.insert + result.slice(e.end);
  });
  return result;
}

const SPEC_ATTRS = new Set(['data-m', 'data-screen-id']);

/** 인계본 변환 ①: 모든 요소에서 `data-m`·`data-screen-id` 속성만 제거한다(앞 공백 하나 포함). */
function stripSpecAttributes(html) {
  return rewriteStartTags(html, (tag) => {
    const edits = tag.attrs.filter((a) => SPEC_ATTRS.has(a.name.toLowerCase())).map((a) => ({ start: a.start, end: a.end, insert: '' }));
    return edits.length ? splice(tag.text, edits) : undefined;
  });
}

/**
 * 인계본 변환 ②(`cacheBusting: query`): 로컬 `<link rel=stylesheet href>`·`<script src>`의 `?v=`를
 * `?v={version}`으로 통일하고, 없으면 붙인다. 다른 쿼리 인자와 `#…`는 그대로 둔다.
 */
function cacheBust(html, version, file) {
  return rewriteStartTags(html, (tag) => {
    const lower = tag.name.toLowerCase();
    let attrName = null;
    if (lower === 'script') attrName = 'src';
    else if (lower === 'link') {
      const rel = tag.attrs.find((a) => a.name.toLowerCase() === 'rel');
      if (rel && /(^|\s)stylesheet(\s|$)/i.test(rel.value || '')) attrName = 'href';
    }
    if (!attrName) return undefined;
    const attr = tag.attrs.find((a) => a.name.toLowerCase() === attrName);
    if (!attr || attr.value === null || !isLocalRef(attr.value)) return undefined;
    const next = withVersion(attr.value, version);
    if (next === attr.value) return undefined;
    return splice(tag.text, [{ start: attr.valueStart, end: attr.valueEnd, insert: next }]);
  });
}

function withVersion(ref, version) {
  const hashAt = ref.indexOf('#');
  const hash = hashAt === -1 ? '' : ref.slice(hashAt);
  const noHash = hashAt === -1 ? ref : ref.slice(0, hashAt);
  const qAt = noHash.indexOf('?');
  const base = qAt === -1 ? noHash : noHash.slice(0, qAt);
  const params = qAt === -1 ? [] : noHash.slice(qAt + 1).split('&').filter((p) => p !== '');
  const encoded = encodeURIComponent(version);
  let found = false;
  const next = params.map((p) => {
    if (p === 'v' || p.startsWith('v=')) {
      found = true;
      return `v=${encoded}`;
    }
    return p;
  });
  if (!found) next.push(`v=${encoded}`);
  return `${base}?${next.join('&')}${hash}`;
}

/** 비교용: HTML의 `?v=…`/`&v=…` 값을 지운다(버전만 바뀐 파일을 "수정"으로 세지 않기 위함). */
function normalizeVersionQuery(text) {
  return text.replace(/([?&])v=[^"'&#\s>]*/g, '$1v=');
}

module.exports = { rewriteStartTags, stripSpecAttributes, cacheBust, withVersion, normalizeVersionQuery };
