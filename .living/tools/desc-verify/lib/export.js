'use strict';

const { marked } = require('marked');
const { validListEntries } = require('./parse');
const { STATE_RE, OVERLAY_ID_RE, splitScreenInfo } = require('./checks');

/**
 * §4B-3 내보내기 `{ order, screens }`(흐름 B, §4A-6): order = 파일명 정렬, screen.name/path/group = front-matter(없으면 null; group은 화면목록 표시용이며 판정에 쓰지 않는다 — §4B-3 2026-10-07),
 * info·policy·cases·history = 각 절 Markdown → HTML(marked), screen.infoItems = `## 화면 정보`의 목록 줄 네 가지를 따로 뺀 구조화 필드
 * { features·access·stateInfo: 줄 값 인라인 HTML 또는 null, links: 화면 ID 배열, text: 네 줄을 뺀 나머지 HTML }(§4A-6 정정 2026-11-06 저녁 — 리뷰 문서 화면 정보 표;
 * info는 절 전체 그대로 — 인계본·변경 비교가 쓴다), markers[n] = { title(정규화), body(헤딩 아래 Markdown → HTML),
 * state(태그 콤마 목록을 공백 구분으로 — HTML data-state와 같은 표기, 없으면 null), overlay }.
 * 변환 결과에 script·iframe·on* 속성·javascript: URL이 있으면 실패(problems에 모은다).
 * check를 통과한 모델만 넣는다(호출자 책임).
 */
function toHtml(markdown) {
  if (!markdown) return '';
  return marked.parse(markdown, { async: false }).trim();
}

const DANGER = [
  [/<\s*script\b/i, '<script>'],
  [/<\s*iframe\b/i, '<iframe>'],
  [/<[^>]*\son[a-z]+\s*=/i, 'on* 이벤트 속성'],
  [/javascript\s*:/i, 'javascript: URL']
];

function dangerOf(html) {
  return DANGER.filter(([re]) => re.test(html)).map(([, label]) => label);
}

/** 마커 태그에서 상태·오버레이 id 집합(순서 보존, `default` 제외). */
function tagIds(markers, kind) {
  const out = [];
  const seen = new Set();
  markers.forEach((m) => {
    const values = kind === 'states' ? (m.states || []).filter((s) => s && s !== 'default') : (m.overlay ? [m.overlay] : []);
    values.forEach((id) => {
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    });
  });
  return out;
}

/** front-matter 목록 ∪ 태그 → [{id, label}](§4A-6 4번, 2026-09-27). 라벨은 목록에서, 태그 전용 항목은 null. */
function mergedList(frontList, idRe, tagIdList) {
  const map = new Map();
  validListEntries(frontList, idRe).forEach((e) => map.set(e.id, e.label));
  tagIdList.forEach((id) => { if (!map.has(id)) map.set(id, null); });
  return [...map.entries()].map(([id, label]) => ({ id, label }));
}

/** `## 화면 정보` → infoItems(줄이 두 번이면 check가 막는다 — 여기서는 마지막 값). */
function infoItems(content, convert, inline, where) {
  const { lines, rest } = splitScreenInfo(content);
  const out = { features: null, access: null, stateInfo: null, links: [], text: convert(rest, `${where} (문단)`) };
  for (const { label, key, value } of lines) {
    if (key === 'links') out.links = value.split(',').map((t) => t.trim()).filter(Boolean);
    else out[key] = value ? inline(value, `${where} - ${label}`) : null;
  }
  return out;
}

function exportDesc(model) {
  const order = [];
  const screens = {};
  const problems = [];
  const convert = (markdown, where) => {
    const html = toHtml(markdown);
    const found = dangerOf(html);
    if (found.length) problems.push(`[unsafe] ${where}: 변환 결과에 ${found.join('·')}이 있다 — 내보내지 않는다.`);
    return html;
  };
  const inline = (markdown, where) => {
    const html = marked.parseInline(markdown, { async: false }).trim();
    const found = dangerOf(html);
    if (found.length) problems.push(`[unsafe] ${where}: 변환 결과에 ${found.join('·')}이 있다 — 내보내지 않는다.`);
    return html;
  };
  for (const f of model.files) {
    const section = (title) => {
      const s = f.sections.find((x) => x.title === title);
      return s ? s.content : '';
    };
    const fm = f.frontMatter || {};
    const markers = {};
    for (const m of f.markers) {
      markers[m.id] = {
        title: m.title,
        body: convert(m.body, `${f.file} 마커 [${m.id}]`),
        state: m.states ? m.states.join(' ') : null,
        overlay: m.overlay
      };
    }
    order.push(f.screenId);
    screens[f.screenId] = {
      screen: {
        name: fm.name === undefined || fm.name === null ? null : String(fm.name),
        path: fm.path === undefined || fm.path === null ? null : String(fm.path),
        group: fm.group === undefined || fm.group === null ? null : String(fm.group),
        info: convert(section('화면 정보'), `${f.file} ## 화면 정보`),
        infoItems: infoItems(section('화면 정보'), convert, inline, `${f.file} ## 화면 정보`)
      },
      markers,
      states: mergedList(f.frontStates, STATE_RE, tagIds(f.markers, 'states')),
      overlays: mergedList(f.frontOverlays, OVERLAY_ID_RE, tagIds(f.markers, 'overlays')),
      policy: convert(section('정책'), `${f.file} ## 정책`),
      cases: convert(section('인터랙션/케이스'), `${f.file} ## 인터랙션/케이스`),
      history: convert(section('히스토리'), `${f.file} ## 히스토리`)
    };
  }
  return { data: { order, screens }, problems };
}

module.exports = { exportDesc, toHtml, dangerOf };
