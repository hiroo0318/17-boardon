'use strict';

const fs = require('node:fs');
const { parse } = require('node-html-parser');

/** 기획서 HTML을 읽어 검사·추출에 쓰는 모델을 만든다. */
function loadModel(file) {
  const html = fs.readFileSync(file, 'utf8');
  return buildModel(html, file);
}

function buildModel(html, file) {
  const root = parse(html, { comment: true, blockTextElements: { script: true, style: true } });

  const screenIdNodes = root.querySelectorAll('[data-screen-id]');
  const articles = screenIdNodes
    .filter((node) => node.tagName === 'ARTICLE')
    .map((node) => article(node));

  return {
    file: file || null,
    html,
    root,
    screenIdNodes,
    articles,
    byScreenId: new Map(articles.map((a) => [a.screenId, a])),
    panels: root.querySelectorAll('.ls-desc-panel[data-for-screen]').map((node) => panel(node)),
    overlayNodes: root.querySelectorAll('[data-overlay-id]'),
    openOverlayNodes: root.querySelectorAll('[data-open-overlay]'),
    closeOverlayNodes: root.querySelectorAll('[data-close-overlay]'),
    inlineHandlerNodes: root.querySelectorAll('[onclick]'),
    gotoNodes: root.querySelectorAll('[data-goto]')
  };
}

function elementChildren(node) {
  return node.childNodes.filter((n) => n.nodeType === 1);
}

function markersIn(node) {
  const found = [];
  if (node.getAttribute && node.getAttribute('data-m') !== undefined && node.getAttribute('data-m') !== null) {
    found.push({ id: String(node.getAttribute('data-m')), node });
  }
  node.querySelectorAll('[data-m]').forEach((el) => found.push({ id: String(el.getAttribute('data-m')), node: el }));
  return found;
}

function article(node) {
  const screenId = node.getAttribute('data-screen-id');
  const sections = elementChildren(node)
    .filter((n) => n.tagName === 'SECTION')
    .map((n) => ({
      state: n.hasAttribute('data-state') ? n.getAttribute('data-state') : null,
      label: n.getAttribute('data-state-label') || null,
      node: n,
      markers: markersIn(n)
    }));
  const overlays = node.querySelectorAll('[data-overlay-id]').map((n) => ({
    overlayId: n.getAttribute('data-overlay-id'),
    label: n.getAttribute('data-overlay-label') || null,
    node: n,
    inOverlayArea: isDirectChildOfOverlayArea(n, node),
    markers: markersIn(n)
  }));
  return {
    screenId,
    name: node.getAttribute('data-spec-name') || null,
    group: node.getAttribute('data-spec-group') || null,
    path: node.getAttribute('data-spec-path') || null,
    node,
    sections,
    overlays,
    baseSections: sections.filter((s) => s.state === null),
    stateSections: sections.filter((s) => s.state !== null)
  };
}

function isDirectChildOfOverlayArea(overlayNode, articleNode) {
  const parent = overlayNode.parentNode;
  if (!parent || !parent.classList || !parent.classList.contains('ls-overlays')) return false;
  return ancestorArticle(parent) === articleNode;
}

function ancestorArticle(node) {
  let cur = node && node.parentNode;
  while (cur) {
    if (cur.tagName === 'ARTICLE' && cur.getAttribute && cur.getAttribute('data-screen-id')) return cur;
    cur = cur.parentNode;
  }
  return null;
}

/** data-state는 공백 구분 목록을 허용한다(§4A-5). 태그 없음이면 null. */
function stateTokens(node) {
  if (!node.hasAttribute('data-state')) return null;
  return (node.getAttribute('data-state') || '').split(/\s+/).filter((t) => t !== '');
}

function panel(node) {
  return {
    screenId: node.getAttribute('data-for-screen'),
    node,
    items: node.querySelectorAll('.ls-desc-item[data-m]').map((n) => ({
      id: String(n.getAttribute('data-m')),
      stateRaw: n.hasAttribute('data-state') ? n.getAttribute('data-state') : null,
      states: stateTokens(n),
      overlay: n.hasAttribute('data-overlay') ? n.getAttribute('data-overlay') : null,
      title: itemTitle(n),
      node: n
    }))
  };
}

/**
 * 디스크립션 항목 제목(§4-8 relabel 대조 규칙): 항목 `<b>`의 텍스트 중 `.no`·`.ls-tagline` 자손을 제외하고
 * 앞뒤 공백 제거·연속 공백 한 칸으로 정규화한다. `<b>`가 없으면 null.
 */
function itemTitle(item) {
  const b = elementChildren(item).find((n) => n.tagName === 'B');
  if (!b) return null;
  const parts = [];
  const walk = (node) => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === 3) parts.push(child.text);
      else if (child.nodeType === 1) {
        if (child.classList && (child.classList.contains('no') || child.classList.contains('ls-tagline'))) return;
        walk(child);
      }
    });
  };
  walk(b);
  return normalizeTitle(parts.join(''));
}

function normalizeTitle(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

module.exports = { loadModel, itemTitle, normalizeTitle, buildModel, ancestorArticle, elementChildren, stateTokens };
