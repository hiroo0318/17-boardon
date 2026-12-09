'use strict';

const { elementChildren } = require('./parse');

/** 디스크립션 패널의 `<h3>` 제목 → §4B-3 필드. `요소 설명`은 항목(markers)으로 따로 뽑는다. */
const SECTION_FIELDS = { '화면 정보': 'info', '정책': 'policy', '인터랙션/케이스': 'cases', '히스토리': 'history' };

/**
 * §4B-3 디스크립션 내보내기(2026-09-27): `{ order, screens }`.
 * - `order` = article 문서 순서, `screens[screenId]` = `{ screen: {name, path, group, info}, markers, policy, cases, history }`
 *   `screen.group` = article의 `data-spec-group`(없으면 null, §4B-3 2026-10-07) — 화면목록 그룹 표시용이며 검증·교차 검증 판정에 쓰지 않는다
 * - `info`·`policy`·`cases`·`history` = 해당 `<h3>` 다음부터 다음 `<h3>`(또는 패널 끝)까지의 HTML(없으면 "")
 * - `markers[n]` = `{ title(§4-8 정규화 제목), body(<b> 제목 요소를 뺀 나머지 HTML), state(data-state 원문|null), overlay(data-overlay|null) }`
 * - `states`·`overlays` = `[{ id, label|null }]`(§4B-3, 2026-10-15 — 상태 섹션의 `data-state-label`·오버레이의 `data-overlay-label`, `default` 제외, 문서 순서)
 * 기획서 트리거 속성(`data-goto`·`data-open-overlay` 등)은 제거하지 않는다 — 리뷰 문서 뷰어가 같은 규칙으로 해석한다.
 * `check`를 통과한 모델만 넣는다(호출자 책임).
 */
function exportDesc(model) {
  const order = [];
  const screens = {};
  for (const article of model.articles) {
    const screenId = article.screenId;
    order.push(screenId);
    const panel = model.panels.find((p) => p.screenId === screenId);
    const sections = panel ? panelSections(panel.node) : {};
    const markers = {};
    for (const item of panel ? panel.items : []) {
      markers[item.id] = {
        title: item.title,
        body: itemBody(item.node),
        state: item.stateRaw,
        overlay: item.overlay
      };
    }
    screens[screenId] = {
      screen: { name: article.name, path: article.path, group: article.group, info: sections.info || '' },
      markers,
      states: namedList(article.stateSections.map((s) => ({ id: s.state, label: s.label })).filter((s) => s.id !== 'default')),
      overlays: namedList(article.overlays.map((o) => ({ id: o.overlayId, label: o.label }))),
      policy: sections.policy || '',
      cases: sections.cases || '',
      history: sections.history || ''
    };
  }
  return { order, screens };
}

/**
 * 상태·오버레이 목록(§4B-3 `states`·`overlays`, 2026-10-15): 문서 순서, 같은 id는 처음 것만, `label`이 없으면 null — 흐름 B(`desc-verify`)와 같은 모양 `[{id, label}]`.
 * 흐름 A의 표시명은 화면 `article` 지문(`data-state-label`·`data-overlay-label`)이 이미 덮으므로 **확인 근거 지문에서는 두 키를 뺀다**(`tools/living/lib/snapshot.js`) —
 * 파일 동일성 대조(체크포인트 내보내기 해시 ↔ 빌드 `--desc`)에는 포함된다.
 */
function namedList(list) {
  const seen = new Set();
  const out = [];
  for (const e of list) {
    if (!e.id || seen.has(e.id)) continue;
    seen.add(e.id);
    out.push({ id: e.id, label: e.label || null });
  }
  return out;
}

/** 패널의 직계 자식을 `<h3>` 경계로 나눠 제목별 HTML을 모은다. */
function panelSections(panelNode) {
  const out = {};
  let field = null;
  let buffer = [];
  const flush = () => {
    if (field) out[field] = buffer.join('').trim();
    buffer = [];
  };
  for (const child of panelNode.childNodes) {
    if (child.nodeType === 1 && child.tagName === 'H3') {
      flush();
      field = SECTION_FIELDS[child.text.replace(/\s+/g, ' ').trim()] || null;
      continue;
    }
    if (field) buffer.push(child.toString());
  }
  flush();
  return out;
}

/** 항목에서 첫 `<b>`(제목 요소)를 뺀 나머지 HTML. */
function itemBody(itemNode) {
  const title = elementChildren(itemNode).find((n) => n.tagName === 'B');
  return itemNode.childNodes.filter((n) => n !== title).map((n) => n.toString()).join('').trim();
}

module.exports = { exportDesc, SECTION_FIELDS };
