'use strict';

const { ancestorArticle } = require('./parse');

const SCREEN_ID_RE = /^[A-Za-z0-9]+-[A-Za-z0-9]+-\d{2,}-00$/;
const FORBIDDEN = ['ls:setMode', 'demo-root', 'spec-layer', 'data-spec-only', 'data-spec-version', 'JSZip'];
const PROSE_HINTS = ['※', 'TODO', '(참고', '정책:'];

/** 기획서 HTML 내부 규칙 검사 (§4A-2, §4A-5, §4-8). */
function check(model) {
  const failures = [];
  const warnings = [];
  const fail = (rule, message) => failures.push(`[${rule}] ${message}`);
  const warn = (rule, message) => warnings.push(`[${rule}] ${message}`);

  checkScreenIds(model, fail);
  checkSections(model, fail);
  checkOverlays(model, fail);
  checkGoto(model, fail);
  checkPanels(model, fail);
  checkMarkers(model, fail, warn);
  checkForbidden(model, fail);
  checkVersion(model, fail);
  checkMobileViewport(model, fail);
  checkProse(model, warn);

  return { ok: failures.length === 0, failures, warnings };
}

function checkScreenIds(model, fail) {
  const seen = new Set();
  model.screenIdNodes.forEach((node) => {
    const id = node.getAttribute('data-screen-id');
    if (node.tagName !== 'ARTICLE') {
      fail('screen-id', `data-screen-id는 <article> 페이지 래퍼에만 붙인다 — <${node.tagName.toLowerCase()}>에 \`${id}\`가 있다.`);
      return;
    }
    if (seen.has(id)) fail('screen-id', `화면 ID \`${id}\`가 문서에서 중복된다.`);
    seen.add(id);
    if (String(id).startsWith('temp-')) fail('screen-id', `잠정 ID \`${id}\`가 남아 있다.`);
    else if (String(id).includes(':')) fail('screen-id', `화면 ID \`${id}\`에 \`:\`를 넣어 상태를 합성하지 않는다(딥링크 표기 전용).`);
    else if (!SCREEN_ID_RE.test(id)) fail('screen-id', `화면 ID \`${id}\`가 AA-BB-11-00 형식이 아니다(마지막 자리는 항상 00).`);
  });
}

function checkSections(model, fail) {
  model.articles.forEach((a) => {
    if (a.baseSections.length !== 1) {
      fail('section', `\`${a.screenId}\`의 기본 섹션(속성 없는 <section>)이 ${a.baseSections.length}개다 — 정확히 하나여야 한다.`);
    }
    const seen = new Set();
    a.stateSections.forEach((s) => {
      if (s.state === '') fail('section', `\`${a.screenId}\`에 값이 빈 data-state 섹션이 있다.`);
      if (s.state === 'default') {
        fail('section', `\`${a.screenId}\`에 data-state="default" 섹션이 있다 — default는 디스크립션 필터 전용 예약어다(§4A-5).`);
      }
      if (seen.has(s.state)) fail('section', `\`${a.screenId}\`에 상태 \`${s.state}\` 섹션이 둘 이상이다.`);
      seen.add(s.state);
    });
  });
}

function checkOverlays(model, fail) {
  const seen = new Set();
  model.overlayNodes.forEach((node) => {
    const id = node.getAttribute('data-overlay-id');
    const owner = ancestorArticle(node);
    if (seen.has(id)) fail('overlay', `오버레이 ID \`${id}\`가 문서에서 중복된다.`);
    seen.add(id);
    if (!owner) {
      fail('overlay', `오버레이 \`${id}\`가 어떤 페이지 래퍼(<article>) 안에도 없다.`);
      return;
    }
    const ownerId = owner.getAttribute('data-screen-id');
    const parent = node.parentNode;
    if (!parent || !parent.classList || !parent.classList.contains('ls-overlays')) {
      fail('overlay', `오버레이 \`${id}\`는 페이지 래퍼의 .ls-overlays 영역 안에 두어야 한다(상태 섹션 안 금지).`);
    }
    if (!String(id).startsWith(ownerId + '--') || String(id).length <= ownerId.length + 2) {
      fail('overlay', `오버레이 ID \`${id}\`는 \`{pageId}--{feature}\` 형식이어야 한다(소속 페이지 ${ownerId}).`);
    }
  });

  model.closeOverlayNodes.forEach((node) => {
    const target = node.getAttribute('data-close-overlay');
    const owner = ancestorArticle(node);
    if (!owner) {
      fail('overlay', `data-close-overlay="${target}" 트리거가 페이지 래퍼 밖에 있다.`);
      return;
    }
    const ownerId = owner.getAttribute('data-screen-id');
    const a = model.byScreenId.get(ownerId);
    if (!a || !a.overlays.some((o) => o.overlayId === target)) {
      fail('overlay', `\`${ownerId}\`의 data-close-overlay="${target}"가 같은 페이지의 오버레이를 가리키지 않는다.`);
    }
  });

  model.inlineHandlerNodes.forEach((node) => {
    const handler = node.getAttribute('onclick') || '';
    if (/(open|close)Overlay/i.test(handler)) {
      fail('overlay', `인라인 onclick으로 오버레이를 여닫지 않는다 — data-open-overlay / data-close-overlay를 쓴다(§4A-2). 발견: onclick="${handler}"`);
    }
  });

  model.openOverlayNodes.forEach((node) => {
    const target = node.getAttribute('data-open-overlay');
    const owner = ancestorArticle(node);
    if (!owner) {
      fail('overlay', `data-open-overlay="${target}" 트리거가 페이지 래퍼 밖에 있다.`);
      return;
    }
    const ownerId = owner.getAttribute('data-screen-id');
    const a = model.byScreenId.get(ownerId);
    if (!a || !a.overlays.some((o) => o.overlayId === target)) {
      fail('overlay', `\`${ownerId}\`의 data-open-overlay="${target}"가 같은 페이지의 오버레이를 가리키지 않는다.`);
    }
  });
}

function checkGoto(model, fail) {
  model.gotoNodes.forEach((node) => {
    const target = node.getAttribute('data-goto');
    const state = node.hasAttribute('data-goto-state') ? node.getAttribute('data-goto-state') : null;
    const a = model.byScreenId.get(target);
    if (!a) {
      fail('goto', `data-goto="${target}"가 존재하지 않는 페이지를 가리킨다.`);
      return;
    }
    if (state === null) return;
    if (state === 'default') {
      fail('goto', `data-goto-state="default"는 쓰지 않는다 — 기본 상태로 가는 트리거는 data-goto-state를 생략한다(§4A-5).`);
      return;
    }
    if (!a.stateSections.some((s) => s.state === state)) {
      fail('goto', `data-goto="${target}" + data-goto-state="${state}" 조합의 상태 섹션이 없다.`);
    }
  });
}

function checkPanels(model, fail) {
  const counts = new Map();
  model.panels.forEach((p) => {
    counts.set(p.screenId, (counts.get(p.screenId) || 0) + 1);
    if (!model.byScreenId.has(p.screenId)) {
      fail('desc-panel', `디스크립션 패널 data-for-screen="${p.screenId}"에 해당하는 페이지가 없다.`);
    }
  });
  model.articles.forEach((a) => {
    const n = counts.get(a.screenId) || 0;
    if (n !== 1) fail('desc-panel', `\`${a.screenId}\`의 디스크립션 패널이 ${n}개다 — 페이지당 정확히 하나여야 한다.`);
  });
}

/** 마커: 섹션 안 유일성, 페이지 합집합 ↔ 디스크립션 1:1, 상태 목록·오버레이 태그가 실제 배치와 일치. */
function checkMarkers(model, fail, warn) {
  model.articles.forEach((a) => {
    const panel = model.panels.find((p) => p.screenId === a.screenId);
    const scopes = a.sections
      .map((s) => ({ kind: 'section', state: s.state, markers: s.markers, label: s.state === null ? '기본 섹션' : `상태 ${s.state}` }))
      .concat(a.overlays.map((o) => ({ kind: 'overlay', overlayId: o.overlayId, markers: o.markers, label: `오버레이 ${o.overlayId}` })));

    const placement = new Map(); // markerId → { base, states:Set, overlays:Set }
    scopes.forEach((scope) => {
      const seen = new Set();
      scope.markers.forEach(({ id }) => {
        if (String(id).startsWith('temp-')) fail('marker', `\`${a.screenId}\` ${scope.label}에 잠정 ID \`${id}\`가 남아 있다.`);
        if (seen.has(id)) fail('marker', `\`${a.screenId}\` ${scope.label} 안에서 data-m="${id}"가 중복된다(섹션 안 유일).`);
        seen.add(id);
        if (!placement.has(id)) placement.set(id, { base: false, states: new Set(), overlays: new Set() });
        const at = placement.get(id);
        if (scope.kind === 'overlay') at.overlays.add(scope.overlayId);
        else if (scope.state === null) at.base = true;
        else at.states.add(scope.state);
      });
    });

    if (!panel) return; // 패널 없음은 checkPanels가 보고한다

    const descIds = new Set(panel.items.map((i) => i.id));
    placement.forEach((_at, id) => {
      if (!descIds.has(id)) fail('marker', `\`${a.screenId}\`의 마커 ${id}에 대응하는 디스크립션 항목이 없다.`);
    });
    panel.items.forEach((item) => {
      if (!placement.has(item.id)) {
        fail('marker', `\`${a.screenId}\` 디스크립션 항목 ${item.id}에 대응하는 data-m 요소가 목업에 없다.`);
      }
    });

    const stateNames = a.stateSections.map((s) => s.state);
    const allSections = ['default', ...stateNames];

    panel.items.forEach((item) => {
      const at = placement.get(item.id);
      if (!at) return;

      // 마커는 요소 하나다 — 섹션과 오버레이에 겹칠 수 없다
      if (at.overlays.size > 0 && (at.base || at.states.size > 0)) {
        fail('marker', `\`${a.screenId}\` 마커 ${item.id}이 섹션과 오버레이에 겹쳐 있다 — 마커는 요소 하나다(§4A-5).`);
        return;
      }

      if (at.overlays.size > 0) {
        if (at.overlays.size > 1) {
          fail('marker', `\`${a.screenId}\` 마커 ${item.id}이 오버레이 ${[...at.overlays].join(', ')}에 중복으로 있다.`);
          return;
        }
        const only = [...at.overlays][0];
        if (item.overlay !== only) {
          fail('marker', `\`${a.screenId}\` 마커 ${item.id}은 오버레이 \`${only}\` 안에만 있으므로 항목에 data-overlay="${only}"가 있어야 한다.`);
        }
        if (item.states !== null) {
          fail('marker', `\`${a.screenId}\` 항목 ${item.id}은 오버레이 항목이므로 상태 태그를 붙이지 않는다(오버레이는 페이지 단위이며 모든 상태에서 보인다).`);
        }
        return;
      }

      if (item.overlay !== null) {
        fail('marker', `\`${a.screenId}\` 마커 ${item.id}은 오버레이 안에 없는데 항목에 data-overlay="${item.overlay}"가 있다.`);
      }

      const actual = [...(at.base ? ['default'] : []), ...at.states];
      const expected = actual.join(' ');
      const isAll = sameSet(actual, allSections);

      if (item.states === null) {
        if (!isAll) {
          fail(
            'marker',
            `\`${a.screenId}\` 마커 ${item.id}은 ${actual.join(', ')}에만 있다 — 태그 없음은 모든 섹션(${allSections.join(', ')})에 있다는 뜻이므로 data-state="${expected}"가 있어야 한다.`
          );
        }
        return;
      }

      const unknown = item.states.filter((t) => t !== 'default' && !stateNames.includes(t));
      if (unknown.length) {
        fail('marker', `\`${a.screenId}\` 항목 ${item.id}의 data-state="${item.stateRaw}" 중 \`${unknown.join(', ')}\` 상태 섹션이 없다.`);
        return;
      }
      if (!sameSet(item.states, actual)) {
        fail(
          'marker',
          `\`${a.screenId}\` 마커 ${item.id}이 실제로 있는 섹션은 ${actual.join(', ')}인데 항목 태그는 ${item.states.join(', ')}이다 — data-state="${expected}"로 맞춘다.`
        );
        return;
      }
      if (isAll) {
        warn('marker', `\`${a.screenId}\` 항목 ${item.id}은 모든 섹션에 있는 공통 요소다 — data-state를 생략하는 편이 읽기 쉽다.`);
      }
    });
  });
}

function sameSet(a, b) {
  const sa = new Set(a);
  const sb = new Set(b);
  if (sa.size !== sb.size) return false;
  for (const v of sa) if (!sb.has(v)) return false;
  return true;
}

function checkForbidden(model, fail) {
  FORBIDDEN.forEach((token) => {
    if (model.html.includes(token)) {
      fail('legacy', `옛 단일 원본 모델의 흔적 \`${token}\`이 남아 있다(모드·캡슐화·추출은 기획서에 없다).`);
    }
  });
}

function checkVersion(model, fail) {
  const meta = model.root.querySelector('meta[name="living-spec-version"]');
  const tag = model.root.querySelector('.ls-tag');
  if (!meta) {
    fail('version', '<meta name="living-spec-version">이 없다.');
    return;
  }
  if (!tag) {
    fail('version', '헤더 버전 태그(.ls-tag)가 없다.');
    return;
  }
  const metaValue = (meta.getAttribute('content') || '').trim();
  const tagValue = tag.text.trim();
  if (metaValue !== tagValue) {
    fail('version', `헤더 버전 태그(${tagValue})와 <meta name="living-spec-version">(${metaValue})가 다르다.`);
  }
}

function checkMobileViewport(model, fail) {
  const meta = model.root.querySelector('meta[name="ls-mobile-viewport"]');
  if (!meta) return; // 없으면 기본 393×852
  const raw = (meta.getAttribute('content') || '').trim();
  if (!/^\d{2,5}\s*[xX\u00d7]\s*\d{2,5}$/.test(raw)) {
    fail('mobile-viewport', `<meta name="ls-mobile-viewport">의 content는 \`360x800\` 같은 WxH 정수 형식이어야 한다 — 현재 "${raw}".`);
  }
}

function checkProse(model, warn) {
  model.articles.forEach((a) => {
    const scopes = a.sections.map((s) => ({ label: s.state === null ? '기본 섹션' : `상태 ${s.state}`, node: s.node }))
      .concat(a.overlays.map((o) => ({ label: `오버레이 ${o.overlayId}`, node: o.node })));
    scopes.forEach((scope) => {
      const text = scope.node.text.replace(/\s+/g, ' ');
      PROSE_HINTS.forEach((hint) => {
        if (text.includes(hint)) {
          warn('prose', `\`${a.screenId}\` ${scope.label}에 설명성 표현으로 보이는 \`${hint}\`가 있다 — 설명은 디스크립션으로 옮긴다.`);
        }
      });
    });
  });
}

module.exports = { check, SCREEN_ID_RE, FORBIDDEN };
