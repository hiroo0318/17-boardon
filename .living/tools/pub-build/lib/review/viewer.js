/*
 * 리뷰 문서 뷰어(§4-9·§4A-5·§4-11). 리뷰 문서 안에서만 실행된다 — 인계본에는 없다.
 * 판정 로직은 LSReviewLogic(logic.js), 플랫폼 연동은 LSReviewAdapter(adapter.js)가 맡고
 * 이 파일은 DOM 연결만 한다. 인라인 이벤트 속성은 쓰지 않는다.
 */
(function () {
  'use strict';

  var L = window.LSReviewLogic;
  var A = window.LSReviewAdapter;

  function readJson(id) {
    var el = document.getElementById(id);
    return el ? JSON.parse(el.textContent) : null;
  }

  var desc = readJson('ls-desc') || { order: [], screens: {} };
  var spec = readJson('ls-map');
  var screens = spec.screens;
  var order = spec.order;
  var gotoData = { screens: {} };
  order.forEach(function (id) {
    gotoData.screens[id] = { states: Object.keys(screens[id].states), overlays: Object.keys(screens[id].overlays) };
  });

  // 페이지 iframe은 <template> 안에 있어 문서를 읽는 동안에는 불러오지 않는다. 여기서 꺼내며
  // srcdoc의 상대 <base href>를 이 문서 기준 절대 URL로 바꾼다(프리로드 스캐너가 상대 base를 무시하는 문제).
  // 실제 불러오기는 그 화면에 처음 진입할 때 한 번 한다.
  var frames = {};
  var frameTemplate = document.getElementById('lsr-frames');
  var absoluteBase = spec.baseHref ? new URL(spec.baseHref, document.baseURI).href : null;
  Array.prototype.forEach.call(frameTemplate.content.querySelectorAll('iframe.lsr-frame'), function (source) {
    var frame = document.importNode(source, false);
    var html = source.getAttribute('srcdoc');
    if (absoluteBase) html = html.replace('<base href="' + spec.baseHref + '">', '<base href="' + absoluteBase + '">');
    frame.removeAttribute('srcdoc');
    frame.lsrSource = html;
    frameTemplate.parentNode.insertBefore(frame, frameTemplate);
    frames[frame.getAttribute('data-screen')] = frame;
  });

  var el = {
    wrap: document.querySelector('.lsr-frame-wrap'),
    badges: document.querySelector('.lsr-badges'),
    nav: document.querySelector('.lsr-nav'),
    desc: document.querySelector('.lsr-desc'),
    toast: document.querySelector('.lsr-toast'),
    search: document.querySelector('.lsr-search'),
    mismatch: document.querySelector('.lsr-mismatch'),
    headId: document.querySelector('.lsr-sh-id'),
    headName: document.querySelector('.lsr-sh-name'),
    headPath: document.querySelector('.lsr-sh-path'),
    headWhere: document.querySelector('.lsr-sh-where'),
    backs: Array.prototype.slice.call(document.querySelectorAll('.lsr-back')),
    addrs: Array.prototype.slice.call(document.querySelectorAll('.lsr-addr'))
  };

  var current = null; // { screenId, state, overlayId }
  var mode = 'spec';
  var queue = Promise.resolve();
  var errors = [];
  var lastMarkers = [];
  var highlight = null;
  // 열린 오버레이를 페이지에서 실제로 본 적이 있는가(진입 뒤 한 번이라도) — 페이지 자체 스크립트가 오버레이를 닫으면
  // (예: 목업 안 '취소') 뷰어가 알 수 있게, 본 적이 있는데 지금 안 보이면 닫힌 것으로 맞춘다(syncOverlays)
  var overlaySeenOpen = false;
  // 여러 팝업이 동시에 보여 상태를 정할 수 없을 때(§4A-5 "페이지가 연 오버레이") — overlayState "ambiguous", overlayId null
  var overlayAmbiguous = false;
  var warnings = [];
  // 오버레이를 닫는 동안(close 실행·닫힘 확인·사용자에게 묻는 중)과 진입 중에는 열림·닫힘 감지가 상태를 바꾸지 않는다
  var busy = 0;
  var holdCount = 0;
  var holdTimer = null;
  // 뒤로가기 기록(§4A-5 ③): 뷰어 내부 목록 — 브라우저 기록에 쌓지 않는다(해시는 교체만)
  var backStack = [];
  // 문서 검색(결과 사이 이동) 상태 — hits: [{ screenId, part, m, k, tokens }], cur: 현재 결과 번호(-1 = 없음)
  var search = { query: '', hits: [], cur: -1 };

  var mkInput = document.querySelector('.lsr-mk-input');
  if (mkInput) mkInput.addEventListener('change', function () { document.body.classList.toggle('lsr-mk-off', !mkInput.checked); });

  var adapter = A.createAdapter(window, {
    goto: function (target) {
      var p = goTo(target);
      if (target.markerId) p.then(function (r) { if (r && r.ok) revealMarker(target.markerId); });
    },
    setMode: function (m) { setMode(m); }
  });

  // ---------- 알림 ----------
  var toastTimer = null;
  function toast(message) {
    el.toast.textContent = message;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.toast.hidden = true; }, 3200);
  }

  function report(message) {
    errors.push(message);
    if (window.console) console.error('[리뷰 문서] ' + message);
    toast(message);
  }

  var REASON_TEXT = {
    'screen-not-found': '없는 화면',
    'state-not-found': '없는 상태',
    'overlay-not-found': '없는 오버레이'
  };

  function refuse(reason, target) {
    toast(REASON_TEXT[reason] + '입니다: ' + [target.screenId, target.state, target.overlayId].filter(Boolean).join(' / '));
    adapter.sendError(reason, target);
  }

  // ---------- 진입(§4A-5 순서) ----------
  function normalize(target) {
    return { screenId: target.screenId, state: target.state || null, overlayId: target.overlayId || null };
  }

  /**
   * ls:goto·딥링크·화면목록·항목 클릭 공통. 순서대로 처리한다(동시에 두 진입이 섞이지 않게).
   * opts.record === false면 뒤로가기 기록에 쌓지 않는다(최초 로드·뒤로가기로 생긴 이동).
   */
  function goTo(target, opts) {
    var t = normalize(target);
    var record = !(opts && opts.record === false);
    var run = function () {
      var check = L.resolveGoto(gotoData, t);
      if (!check.ok) {
        refuse(check.reason, t);
        syncHash();
        return { ok: false, reason: check.reason };
      }
      var prev = current;
      return enter(t).then(function (res) {
        // 열린 오버레이를 닫지 못했거나(close가 안 먹음) 사용자가 취소했으면 이동하지 않는다(§4A-5 ②)
        if (res && res.ok === false) return { ok: false, reason: res.reason };
        // 화면·상태가 바뀐 이동만 기록한다(같은 자리에서 오버레이만 여닫는 것은 뒤로가기가 먼저 닫는다)
        if (record && prev && (prev.screenId !== t.screenId || prev.state !== t.state)) backStack.push({ screenId: prev.screenId, state: prev.state });
        updateChrome();
        return { ok: true };
      });
    };
    queue = queue.then(run, run);
    return queue;
  }

  /** 뒤로가기(§4A-5 ③): 열린 오버레이 닫기 → 직전 화면·상태 → 기록이 없으면 비활성. */
  function goBack() {
    var run = function () {
      if (!current) return null;
      if (current.overlayId) {
        // 열린 오버레이를 먼저 닫는다 — close가 있으면 실행·확인, 없으면 다시 불러오기를 묻는다. 닫지 못하면 이동하지 않는다.
        return enter({ screenId: current.screenId, state: current.state, overlayId: null }).then(function (res) { updateChrome(); return res && res.ok === false ? null : 'overlay'; });
      }
      var step = function () {
        if (!backStack.length) { updateChrome(); return null; }
        var prev = backStack.pop();
        if (!L.resolveGoto(gotoData, prev).ok) return step();
        return enter({ screenId: prev.screenId, state: prev.state, overlayId: null }).then(function () { updateChrome(); return 'screen'; });
      };
      return step();
    };
    queue = queue.then(run, run);
    return queue;
  }

  /** 화면 머리(ID·이름·경로·지금 상태)와 창 틀(경로·뒤로가기 활성) 갱신. */
  function updateChrome() {
    if (!current) return;
    var id = current.screenId;
    var entry = desc.screens[id];
    var path = (entry && entry.screen && entry.screen.path) || '';
    el.headId.textContent = id;
    el.headName.textContent = screenName(id);
    el.headPath.textContent = path;
    el.headWhere.textContent = current.overlayId
      ? '오버레이: ' + (descLabel(id, 'overlays', current.overlayId) || current.overlayId)
      : current.state ? '상태: ' + (descLabel(id, 'states', current.state) || current.state) : '';
    el.addrs.forEach(function (a) { a.textContent = path || screens[id].file; });
    var can = !!current.overlayId || backStack.length > 0;
    el.backs.forEach(function (b) { b.disabled = !can; });
  }
  el.backs.forEach(function (b) { b.addEventListener('click', function () { goBack(); }); });

  /**
   * 진입. 같은 화면·상태 안에서 열린 오버레이를 닫거나 바꿔야 하면 먼저 닫는다(closeOverlay) —
   * 닫지 못했거나 사용자가 취소하면 { ok: false, reason }로 끝내고 상태를 그대로 둔다.
   */
  function enter(target) {
    if (L.needsClose(current, target)) {
      busy += 1;
      return closeOverlay(target.overlayId ? 'switch' : 'close').then(function (res) {
        busy -= 1;
        if (!res.closed) return { ok: false, reason: res.reason };
        return finishEnter(target, res.reload === true);
      }, function (err) {
        busy -= 1;
        throw err;
      });
    }
    return finishEnter(target, L.needsReload(current, target));
  }

  function finishEnter(target, reload) {
    var frame = frames[target.screenId];
    busy += 1;
    showFrame(target.screenId);
    var ready = reload ? reloadFrame(frame) : Promise.resolve();
    return ready.then(function () {
      var win = frame.contentWindow;
      if (reload && target.state) runScenario(win, screens[target.screenId].states[target.state], 'states.' + target.state + '.apply');
      if (target.overlayId && (reload || !current || current.overlayId !== target.overlayId)) {
        openOverlay(win, screens[target.screenId].overlays[target.overlayId], target.overlayId);
      }
      current = target;
      overlaySeenOpen = false;
      overlayAmbiguous = false;
      holdCount = 0;
      busy -= 1;
      syncHash();
      renderNav();
      renderDesc();
      updateChrome();
      draw();
      return { ok: true };
    }, function (err) {
      busy -= 1;
      throw err;
    });
  }

  function showFrame(screenId) {
    Object.keys(frames).forEach(function (id) {
      frames[id].classList.toggle('on', id === screenId);
    });
  }

  /** iframe을 기본 상태로 다시 불러온다(srcdoc 재설정). */
  function reloadFrame(frame) {
    return new Promise(function (resolve) {
      var done = function () {
        frame.removeEventListener('load', done);
        attachFrame(frame);
        resolve();
      };
      frame.addEventListener('load', done);
      frame.setAttribute('srcdoc', frame.lsrSource);
    });
  }

  function attachFrame(frame) {
    var win = frame.contentWindow;
    var doc = frame.contentDocument;
    if (!doc) return;
    win.addEventListener('error', function (e) { report('페이지 스크립트 오류(' + frame.getAttribute('data-screen') + '): ' + (e.message || e)); });
    doc.addEventListener('scroll', scheduleDraw, true);
    win.addEventListener('resize', scheduleDraw);
    doc.addEventListener('click', onFrameClick, true);
    ['transitionend', 'transitioncancel', 'animationend', 'animationcancel'].forEach(function (name) { doc.addEventListener(name, scheduleDraw, true); });
    if (win.ResizeObserver) new win.ResizeObserver(scheduleDraw).observe(doc.documentElement);
    if (win.MutationObserver) new win.MutationObserver(scheduleDraw).observe(doc.documentElement, { attributes: true, childList: true, subtree: true });
  }

  /** 페이지 안 링크: 다른 화면 페이지면 리뷰 문서 안에서 이동, 그 외 로컬 페이지는 막고 알린다. */
  function onFrameClick(event) {
    var target = event.target;
    var anchor = target && target.closest ? target.closest('a[href]') : null;
    if (!anchor) return;
    // fromFile = 클릭이 일어난 iframe의 화면 파일 — 전역 current는 전환 중 이전 화면일 수 있어 쓰지 않는다
    var frameEl = anchor.ownerDocument && anchor.ownerDocument.defaultView ? anchor.ownerDocument.defaultView.frameElement : null;
    var fromScreen = frameEl ? frameEl.getAttribute('data-screen') : null;
    var fromFile = fromScreen && screens[fromScreen] ? screens[fromScreen].file : '';
    var href = anchor.getAttribute('href');
    var file = L.pageFileOf(href, fromFile);
    if (file === null) return;
    event.preventDefault();
    if (file.error) toast('잘못된 링크입니다: ' + href);
    else if (Object.prototype.hasOwnProperty.call(spec.pageFiles, file)) goTo({ screenId: spec.pageFiles[file] });
    else toast('퍼블리싱 화면에 없는 페이지입니다: ' + file);
  }

  // ---------- 시나리오(§4-5 어휘) ----------
  function runScenario(win, lines, label) {
    (lines || []).forEach(function (line, i) {
      var where = label + '[' + i + '] `' + line + '`';
      var parsed = L.parseScenarioLine(line);
      if (parsed.error) return report(where + ': ' + parsed.error);
      try {
        if (parsed.verb === 'call') {
          // 직접 호출(§4-5): 문자열을 실행하지 않는다 — 경로를 따라가 함수를 찾고 소유 객체를 this로 부른다(플랫폼 미리보기 출처는 unsafe-eval이 없다)
          var owner = win;
          var fn = win;
          for (var k = 0; k < parsed.call.path.length; k += 1) {
            owner = fn;
            fn = fn === null || fn === undefined ? undefined : fn[parsed.call.path[k]];
          }
          if (typeof fn !== 'function') return report(where + ': 페이지에 함수 `' + parsed.call.path.join('.') + '`가 없습니다.');
          fn.apply(owner, parsed.call.params);
          return;
        }
        var nodes = win.document.querySelectorAll(parsed.args[0]);
        if (!nodes.length) return report(where + ': 셀렉터가 페이지에 없습니다.');
        Array.prototype.forEach.call(nodes, function (node) { applyVerb(win, node, parsed); });
      } catch (err) {
        report(where + ': ' + (err && err.message ? err.message : err));
      }
    });
  }

  function applyVerb(win, node, parsed) {
    switch (parsed.verb) {
      case 'show':
        node.removeAttribute('hidden');
        if (node.style.display === 'none') node.style.display = '';
        break;
      case 'hide':
        node.setAttribute('hidden', '');
        break;
      case 'addClass':
        node.classList.add(parsed.args[1]);
        break;
      case 'removeClass':
        node.classList.remove(parsed.args[1]);
        break;
      case 'setValue':
        node.value = parsed.args[1];
        node.dispatchEvent(new win.Event('input', { bubbles: true }));
        node.dispatchEvent(new win.Event('change', { bubbles: true }));
        break;
      case 'click':
        node.click();
        break;
    }
  }

  /** 오버레이 열기: 확장 형태면 open 시나리오, 아니면 셀렉터 요소의 hidden 제거·aria-hidden=false. */
  function openOverlay(win, entry, overlayId) {
    if (entry.open && entry.open.length) {
      runScenario(win, entry.open, 'overlays.' + overlayId + '.open');
      return;
    }
    var nodes = win.document.querySelectorAll(entry.selector);
    if (!nodes.length) return report('overlays.' + overlayId + ': 셀렉터 `' + entry.selector + '`가 페이지에 없습니다.');
    Array.prototype.forEach.call(nodes, function (node) {
      node.removeAttribute('hidden');
      node.setAttribute('aria-hidden', 'false');
      if (node.style.display === 'none') node.style.display = '';
    });
  }

  // ---------- 해시 ----------
  function syncHash() {
    if (!current) return;
    var hash = L.formatHash(current.screenId, current.state);
    if (window.location.hash !== hash) {
      try {
        history.replaceState(null, '', hash);
      } catch (e) {
        window.location.hash = hash;
      }
    }
  }

  window.addEventListener('hashchange', function () {
    var parsed = L.parseHash(window.location.hash);
    if (!parsed) {
      refuse('screen-not-found', { screenId: window.location.hash.replace(/^#/, '') });
      syncHash();
      return;
    }
    goTo({ screenId: parsed.screenId, state: parsed.state });
  });

  // ---------- 화면목록 ----------
  function screenName(id) {
    var entry = desc.screens[id];
    return (entry && entry.screen && entry.screen.name) || screens[id].file;
  }

  /** 기획 원본 front-matter states/overlays 목록의 라벨(§4A-6, 2026-09-27). 없으면 null(호출자가 id로 대체). */
  function descLabel(id, kind, key) {
    var entry = desc.screens[id];
    var list = entry && entry[kind];
    if (!list) return null;
    for (var i = 0; i < list.length; i += 1) if (list[i].id === key) return list[i].label;
    return null;
  }

  /** 화면목록 그룹 이름(§4B-3 `screen.group`). 내보내기에 키가 없거나 비었으면 null. */
  function groupOf(id) {
    var entry = desc.screens[id];
    var g = entry && entry.screen && entry.screen.group;
    return typeof g === 'string' && g.trim() ? g.trim() : null;
  }

  /**
   * 화면목록 묶음: 이어지는 같은 그룹 화면을 한 묶음으로(화면 순서는 order 그대로 — 기획서 템플릿과 같다).
   * 어느 화면에도 그룹이 없으면(이전 형식 내보내기) 묶음 머리를 만들지 않는다. 일부만 있으면 그룹 없는 화면은 '기타'.
   */
  function navRuns() {
    var any = order.some(function (id) { return groupOf(id) !== null; });
    var runs = [];
    order.forEach(function (id) {
      var name = any ? groupOf(id) || '기타' : null;
      var last = runs[runs.length - 1];
      if (last && last.name === name) last.ids.push(id);
      else runs.push({ name: name, ids: [id] });
    });
    return runs;
  }

  function renderNav() {
    // 화면목록은 검색으로 거르지 않는다 — 검색은 결과 사이 이동이고(기획서 템플릿과 같다), 거르면 정책·케이스처럼
    // 목록에 없는 글자를 찾을 때 화면이 모두 사라진다.
    var html = ['<div class="lsr-nav-total">전체 화면 <b>' + order.length + '</b></div>'];
    var curHit = search.cur >= 0 ? search.hits[search.cur] : null;
    var runStart = {};
    var runs = navRuns();
    runs.forEach(function (run) { runStart[run.ids[0]] = run; });
    order.forEach(function (id) {
      var no = 0;
      if (runStart[id] && runStart[id].name !== null) {
        var run = runStart[id];
        html.push('<div class="lsr-nav-grp" data-group="' + attr(run.name) + '"><span class="lsr-nav-grp-name">' + esc(run.name) + '</span><span class="lsr-nav-grp-n">' + run.ids.length + '</span></div>');
      }
      var nameHit = curHit && curHit.part === 'name' && curHit.screenId === id;
      var onCls = (current && current.screenId === id && !current.state && !current.overlayId ? 'on' : '') + (nameHit ? ' srch-cur' : '');
      var on = onCls.trim() ? ' class="' + onCls.trim() + '"' : '';
      html.push('<div class="lsr-nav-group" data-screen="' + attr(id) + '">');
      html.push('<a' + on + ' data-screen="' + attr(id) + '">' + esc(screenName(id)) + '<span class="sid">' + esc(id) + '</span></a>');
      Object.keys(screens[id].states).forEach(function (state) {
        var sOn = current && current.screenId === id && current.state === state && !current.overlayId ? ' on' : '';
        var sNamed = descLabel(id, 'states', state);
        html.push('<a class="sub' + sOn + '" data-kind="state" data-screen="' + attr(id) + '" data-state="' + attr(state) + '"><span class="no">' + (++no) + '</span><span class="kind">상태</span><span class="lbl">' + esc(sNamed || state) + '</span>' + (sNamed ? '<span class="sid">' + esc(state) + '</span>' : '') + '</a>');
      });
      Object.keys(screens[id].overlays).forEach(function (ov) {
        var oOn = current && current.screenId === id && current.overlayId === ov ? ' on' : '';
        var oNamed = descLabel(id, 'overlays', ov);
        html.push('<a class="sub' + oOn + '" data-kind="overlay" data-screen="' + attr(id) + '" data-overlay="' + attr(ov) + '"><span class="no">' + (++no) + '</span><span class="kind">오버레이</span><span class="lbl">' + esc(oNamed || ov) + '</span>' + (oNamed ? '<span class="sid">' + esc(ov) + '</span>' : '') + '</a>');
      });
      html.push('</div>');
    });
    el.nav.innerHTML = html.join('');
  }

  el.nav.addEventListener('click', function (event) {
    var a = event.target.closest('a[data-screen]');
    if (!a) return;
    event.preventDefault();
    goTo({ screenId: a.getAttribute('data-screen'), state: a.getAttribute('data-state'), overlayId: a.getAttribute('data-overlay') });
  });

  /** 요소 설명 번호 표기: 기획서 뷰어 디스크립션처럼 원문자(①~⑳), 21 이상은 숫자 그대로 */
  function circled(n) {
    var v = Number(n);
    return v >= 1 && v <= 20 && String(v) === String(n) ? String.fromCharCode(0x2460 + v - 1) : String(n);
  }

  /**
   * 화면 정보 HTML. 흐름 A(기획서 내보내기)는 screen.info(기획서의 ls-info-table) 그대로.
   * 흐름 B(.desc.md 내보내기 — screen.infoItems가 있음)는 흐름 A와 같은 표(§4A-6 정정 2026-11-06 저녁):
   * 화면 ID·경로(항상) · 그룹 · 핵심 기능 · 접근 권한 · 연결 화면 · 상태(값 없는 행은 생략), 표 아래에 자유 문단과 "상태 정보" 문단.
   * 연결 화면은 이 리뷰 문서 안 화면이면 링크(§4A-5 이동), 아니면 ID 글자. 렌더·검색이 같은 HTML을 쓴다(검색 결과 위치가 맞도록).
   */
  function infoHtml(id, entry) {
    var s = entry.screen || {};
    var items = s.infoItems;
    if (!items) return s.info || '';
    var rows = [];
    var row = function (th, td) { rows.push('<tr><th>' + esc(th) + '</th><td>' + td + '</td></tr>'); };
    row('화면 ID', esc(id));
    row('경로', s.path ? esc(s.path) : '—');
    if (s.group) row('그룹', esc(s.group));
    if (items.features) row('핵심 기능', items.features);
    if (items.access) row('접근 권한', items.access);
    if (items.links && items.links.length) {
      row('연결 화면', items.links.map(function (lid) {
        if (!screens[lid]) return esc(lid);
        return '<span class="ls-goto-link" data-goto="' + attr(lid) + '">' + esc(lid + ' ' + screenName(lid)) + '</span>';
      }).join(', '));
    }
    var states = entry.states || [];
    if (states.length) {
      row('상태', states.map(function (st) {
        var label = esc(st.label || st.id);
        var known = screens[id] && screens[id].states && Object.prototype.hasOwnProperty.call(screens[id].states, st.id);
        return known ? '<span class="ls-goto-link" data-goto="' + attr(id) + '" data-goto-state="' + attr(st.id) + '">' + label + '</span>' : label;
      }).join(' · '));
    }
    var out = '<table class="ls-info-table lsr-info-b"><tbody>' + rows.join('') + '</tbody></table>';
    if (items.text) out += items.text;
    if (items.stateInfo) out += '<p><strong>상태 정보</strong> ' + items.stateInfo + '</p>';
    return out;
  }

  // ---------- 디스크립션 ----------
  function renderDesc() {
    var id = current.screenId;
    var entry = desc.screens[id];
    // 화면 이름·현재 상태 칩은 화면 머리(.lsr-screen-head)가 보여준다. 화면 정보 표(ID·경로·그룹…)는 흐름 A 기획서 표 그대로, 흐름 B는 infoHtml이 같은 표를 만든다
    var html = [];
    if (!entry) {
      html.push('<p>디스크립션 내보내기에 이 화면이 없습니다.</p>');
      el.desc.innerHTML = html.join('');
      return;
    }
    var info = infoHtml(id, entry);
    if (info) html.push('<h3>화면 정보</h3><div class="lsr-part" data-part="info">' + safeHtml(info) + '</div>');
    html.push('<h3>요소 설명</h3>');
    var onPage = {};
    screens[id].markers.forEach(function (m) { onPage[m] = true; });
    Object.keys(entry.markers).sort(byNumber).forEach(function (n) {
      var item = entry.markers[n];
      var visible = L.itemVisible(item, current);
      // 머리줄은 번호 + 제목만(2026-11-06 spec-badge-scroll — 상태·오버레이 칩은 필터가 이미 걸러 보이는 것의 되풀이이고, 길면 제목을 한 글자 폭으로 누른다)
      html.push(
        '<div class="lsr-item' + (onPage[n] ? '' : ' miss') + '" data-m="' + attr(n) + '"' + (visible ? '' : ' hidden') +
          (onPage[n] ? '' : ' title="이 페이지에 없는 번호입니다(불일치 목록 참고)"') + '>' +
          '<b><span class="no">' + esc(circled(n)) + '</span>' + esc(item.title || '') + '</b>' +
          '<div class="body">' + safeHtml(item.body || '') + '</div></div>'
      );
    });
    if (entry.policy) html.push('<h3>정책</h3><div class="lsr-part" data-part="policy">' + safeHtml(entry.policy) + '</div>');
    if (entry.cases) html.push('<h3>인터랙션/케이스</h3><div class="lsr-part" data-part="cases">' + safeHtml(entry.cases) + '</div>');
    if (entry.history) html.push('<h3>히스토리</h3><div class="lsr-part" data-part="history">' + safeHtml(entry.history) + '</div>');
    el.desc.innerHTML = html.join('');
    sortHistoryTables(el.desc);
    applySelection();
    // 화면 정보의 상태 정보(기준 화면·발생/해제 조건, §4A-3)는 그 상태를 고르면 보인다 — 항목 필터와 같은 규칙
    Array.prototype.forEach.call(el.desc.querySelectorAll('[data-for-state]'), function (node) {
      node.hidden = !L.itemVisible({ state: node.getAttribute('data-for-state'), overlay: null }, current);
    });
    applySearchMarks();
  }

  /**
   * 히스토리 표 최신순(§4A-5 H-01): 보일 때만 행을 정렬한다 — 디스크립션 내보내기(`entry.history`)·지문·CHANGELOG의 행 순서는 그대로,
   * 매번 다시 그리는 패널의 DOM에서만 바뀐다. 원래 번호는 행의 `data-orig-index`에 둔다.
   */
  function sortHistoryTables(root) {
    Array.prototype.forEach.call(root.querySelectorAll('.lsr-part[data-part="history"] table'), function (table) {
      var body = table.tBodies[0];
      if (!body || body.rows.length < 2) return;
      var heads = table.tHead && table.tHead.rows[0] ? Array.prototype.map.call(table.tHead.rows[0].cells, function (c) { return c.textContent.replace(/\s+/g, ''); }) : [];
      var dateAt = heads.indexOf('일자');
      var versionAt = heads.indexOf('버전');
      if (dateAt < 0) dateAt = 0;
      if (versionAt < 0) versionAt = 1;
      var rows = Array.prototype.slice.call(body.rows);
      var cell = function (row, i) { return row.cells[i] ? row.cells[i].textContent : ''; };
      var order = L.historyOrder(rows.map(function (r) { return { version: cell(r, versionAt), date: cell(r, dateAt) }; }));
      rows.forEach(function (r, i) { r.setAttribute('data-orig-index', String(i)); });
      order.forEach(function (i) { body.appendChild(rows[i]); });
    });
  }

  // ---------- 선택 표시(§4A-5 F-22) ----------
  // 디스크립션 항목을 누르면 그 항목과 대응 배지를 함께 강조하고(선택 상태), 다른 항목을 고르거나 화면·상태·오버레이가 바뀌면 옮겨 가거나 풀린다.
  // 배지가 없는 항목(공통·대응 요소 없음)은 항목만 강조한다.
  var selected = null; // { m, key }
  function selectionKey() {
    return current ? [current.screenId, current.state || '', current.overlayId || ''].join('|') : '';
  }
  function selectMarker(n) {
    selected = n === null ? null : { m: String(n), key: selectionKey() };
    applySelection();
  }
  function applySelection() {
    if (selected && selected.key !== selectionKey()) selected = null;
    Array.prototype.forEach.call(el.desc.querySelectorAll('.lsr-item.sel'), function (i) { i.classList.remove('sel'); });
    Array.prototype.forEach.call(el.badges.querySelectorAll('.lsr-badge.sel'), function (b) { b.classList.remove('sel'); });
    if (!selected) return;
    var item = el.desc.querySelector('.lsr-item[data-m="' + cssEscape(selected.m) + '"]');
    if (item) item.classList.add('sel');
    var badge = el.badges.querySelector('.lsr-badge[data-m="' + cssEscape(selected.m) + '"]');
    if (badge) badge.classList.add('sel');
  }

  el.desc.addEventListener('click', function (event) {
    var link = event.target.closest('[data-goto],[data-open-overlay]');
    if (link) {
      event.preventDefault();
      if (link.hasAttribute('data-goto')) goTo({ screenId: link.getAttribute('data-goto'), state: link.getAttribute('data-goto-state') });
      else goTo({ screenId: current.screenId, state: current.state, overlayId: link.getAttribute('data-open-overlay') });
      return;
    }
    var item = event.target.closest('.lsr-item');
    if (!item) return;
    var n = item.getAttribute('data-m');
    // 이미 선택된 항목을 다시 누르면 선택을 푼다(F-22)
    if (selected && selected.m === String(n) && selected.key === selectionKey()) {
      selectMarker(null);
      return;
    }
    var entry = desc.screens[current.screenId].markers[n];
    if (entry.overlay && current.overlayId !== entry.overlay) {
      goTo({ screenId: current.screenId, state: current.state, overlayId: entry.overlay }).then(function (res) { if (res && res.ok) focusMarker(n, true); });
    } else if (!entry.overlay && current.overlayId) {
      // 열린 오버레이 밖 요소(화면 쪽 요소)를 고르면 오버레이를 닫고 그 요소를 짚는다(§4A-5 ②) — 닫지 못하면 짚지 않는다
      goTo({ screenId: current.screenId, state: current.state, overlayId: null }).then(function (res) {
        if (res && res.ok) focusMarker(n, true);
        else if (res && res.reason === 'overlay-close-cancelled') toast('팝업 뒤 요소입니다 — 팝업이 열려 있어 이 요소를 짚을 수 없습니다.');
      });
    } else {
      focusMarker(n, true);
    }
  });

  el.desc.addEventListener('mouseover', function (event) {
    var item = event.target.closest('.lsr-item');
    setHighlight(item ? item.getAttribute('data-m') : null);
  });
  el.desc.addEventListener('mouseleave', function () { setHighlight(null); });

  function focusMarker(n, scroll) {
    selectMarker(n);
    var frame = frames[current.screenId];
    var node = frame.contentDocument && frame.contentDocument.querySelector('[data-m="' + cssEscape(n) + '"]');
    if (node && scroll) node.scrollIntoView({ block: 'center', inline: 'nearest' });
    var item = el.desc.querySelector('.lsr-item[data-m="' + cssEscape(n) + '"]');
    if (item) item.scrollIntoView({ block: 'nearest' });
    setHighlight(n);
    setTimeout(function () { if (highlight === n) setHighlight(null); }, 1800);
  }

  // 배지 양방향(§4A-5 F-22 확장): 배지에 마우스를 올리면 대응 항목을 강조하고, 배지를 누르면 항목과 함께 선택된다(다시 누르면 해제, 다른 것을 고르면 옮겨 감).
  function toggleSelection(n) {
    if (selected && selected.m === String(n) && selected.key === selectionKey()) {
      selectMarker(null);
      return true;
    }
    return false;
  }
  el.badges.addEventListener('mouseover', function (event) {
    var badge = event.target.closest('.lsr-badge');
    if (badge) setHighlight(badge.getAttribute('data-m'));
  });
  el.badges.addEventListener('mouseout', function (event) {
    if (event.target.closest('.lsr-badge')) setHighlight(null);
  });
  el.badges.addEventListener('click', function (event) {
    var badge = event.target.closest('.lsr-badge');
    if (!badge) return;
    var n = badge.getAttribute('data-m');
    if (!toggleSelection(n)) {
      if (document.body.classList.contains('lsr-desc-collapsed')) setDescCollapsed(false); // 접힌 동안 배지로 항목을 고르면 펼친다 — 선택 결과가 보여야 하므로(자동 펼침은 이 경우뿐)
      focusMarker(n, false);
    }
  });

  function setHighlight(n) {
    if (highlight === n) return; // 배지 위에서 다시 그려도(innerHTML 교체) 같은 값이면 더 그리지 않는다
    highlight = n;
    Array.prototype.forEach.call(el.desc.querySelectorAll('.lsr-item.hl'), function (i) { i.classList.remove('hl'); });
    if (n) {
      var item = el.desc.querySelector('.lsr-item[data-m="' + cssEscape(n) + '"]');
      if (item) item.classList.add('hl');
    }
    draw();
  }

  // ---------- 배지·rect(§4A-5 클리핑, §4-11 ls:location) ----------
  var drawPending = false;
  function scheduleDraw() {
    if (drawPending) return;
    drawPending = true;
    requestAnimationFrame(function () {
      drawPending = false;
      draw();
    });
  }

  /**
   * 플랫폼 [이동]용(§4-11 ls:goto markerId, 2026-10-22): 지금 진입한 자리에서 그 마커 요소(그려지는 것 — 닫힌 오버레이 안·숨은 요소 제외)가
   * 보이게, 페이지 안쪽 스크롤 영역 → 페이지 창 → 뷰어의 화면 영역 순서로 이 문서 안에서만 스크롤한다. 이미 보이면 움직이지 않는다.
   */
  function revealMarker(n) {
    if (!current) return false;
    var frame = frames[current.screenId];
    var doc = frame && frame.contentDocument;
    if (!doc || !doc.documentElement) return false;
    var entry = desc.screens[current.screenId];
    var closed = [];
    Object.keys(screens[current.screenId].overlays).forEach(function (ov) {
      if (ov !== current.overlayId) Array.prototype.push.apply(closed, overlayNodes(current.screenId, ov));
    });
    if (!L.badgeVisible(entry && entry.markers[n], current)) return false;
    var node = Array.prototype.filter.call(doc.querySelectorAll('[data-m="' + cssEscape(n) + '"]'), function (x) {
      for (var i = 0; i < closed.length; i += 1) if (closed[i].contains(x)) return false;
      return x.getClientRects().length > 0;
    })[0];
    if (!node) return false;
    var need = function (a, b, lo, hi) { return a >= lo && b <= hi ? 0 : Math.round((a + b) / 2 - (lo + hi) / 2); };
    var r = node.getBoundingClientRect();
    var box = { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    var cur = node;
    for (;;) {
      var d = cur.ownerDocument, w = d.defaultView;
      for (var p = cur.parentElement; p && p !== d.body && p !== d.documentElement; p = p.parentElement) {
        var cs = w.getComputedStyle(p);
        if (!/(auto|scroll)/.test(cs.overflowY + ' ' + cs.overflowX)) continue;
        var pr = p.getBoundingClientRect(), y0 = p.scrollTop, x0 = p.scrollLeft;
        if (p.scrollHeight > p.clientHeight) p.scrollTop += need(box.top, box.bottom, pr.top, pr.bottom);
        if (p.scrollWidth > p.clientWidth) p.scrollLeft += need(box.left, box.right, pr.left, pr.right);
        var dy = p.scrollTop - y0, dx = p.scrollLeft - x0;
        box.top -= dy; box.bottom -= dy; box.left -= dx; box.right -= dx;
      }
      var se = d.scrollingElement || d.documentElement, wy0 = se.scrollTop;
      var wy = need(box.top, box.bottom, 0, w.innerHeight);
      if (wy) { w.scrollBy(0, wy); var dw = se.scrollTop - wy0; box.top -= dw; box.bottom -= dw; }
      var fe = null;
      try { fe = w.frameElement; } catch (e) { fe = null; }
      if (!fe || w === window) break; // 뷰어 문서까지 — 그 바깥(플랫폼)은 건드리지 않는다
      var fr = fe.getBoundingClientRect();
      box = { top: fr.top + box.top, bottom: fr.top + box.bottom, left: fr.left + box.left, right: fr.left + box.right };
      cur = fe;
    }
    scheduleDraw();
    return true;
  }

  function collectMarkers() {
    if (!current) return [];
    var frame = frames[current.screenId];
    var doc = frame.contentDocument;
    var win = frame.contentWindow;
    if (!doc || !doc.documentElement) return [];
    var frameRect = frame.getBoundingClientRect();
    var wrapRect = el.wrap.getBoundingClientRect();
    var entry = desc.screens[current.screenId];
    var closed = [];
    var open = [];
    Object.keys(screens[current.screenId].overlays).forEach(function (ov) {
      var nodes = Array.prototype.slice.call(doc.querySelectorAll(screens[current.screenId].overlays[ov].selector));
      if (ov === current.overlayId) open = nodes;
      else nodes.forEach(function (n) { closed.push(n); });
    });
    // 오버레이가 열려 있는 동안 그 오버레이의 마커만 그린다(§4A-5 ③) — 뒤쪽 마커는 목록에 남기되 visible: false, covered-by-overlay.
    // 여러 팝업이 동시에 보여 상태를 정할 수 없을 때(ambiguous)는 어느 것이 위인지 모르므로 모든 마커를 가린 것으로 둔다.
    var overlayActive = !!current.overlayId || overlayAmbiguous;
    var out = [];
    Array.prototype.forEach.call(doc.querySelectorAll('[data-m]'), function (node) {
      var n = node.getAttribute('data-m');
      var item = entry && entry.markers[n];
      if (!L.badgeVisible(item, current)) return; // 오버레이 항목의 배지는 그 오버레이가 열려 있을 때만
      for (var i = 0; i < closed.length; i += 1) if (closed[i].contains(node)) return;
      if (!node.getClientRects().length) return; // 숨은 요소(hidden·display:none)
      var covered = false;
      if (overlayActive) {
        covered = true;
        for (var k = 0; k < open.length; k += 1) if (open[k].contains(node)) covered = false;
      }
      var r = node.getBoundingClientRect();
      var clips = [{ left: 0, top: 0, right: win.innerWidth, bottom: win.innerHeight }];
      for (var p = node.parentElement; p && p !== doc.body && p !== doc.documentElement; p = p.parentElement) {
        var cs = win.getComputedStyle(p);
        if (/(auto|scroll|hidden|clip)/.test(cs.overflowX + ' ' + cs.overflowY)) {
          var pr = p.getBoundingClientRect();
          clips.push({ left: pr.left, top: pr.top, right: pr.right, bottom: pr.bottom });
        }
      }
      var visible = L.isVisible({ left: r.left, top: r.top, right: r.right, bottom: r.bottom }, clips);
      var rect = L.toParentRect(r, { left: frameRect.left, top: frameRect.top }, 1);
      out.push({
        markerId: n,
        rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
        visible: visible && !covered,
        hiddenReason: L.hiddenReason(visible, covered),
        local: { left: r.left + frameRect.left - wrapRect.left, top: r.top + frameRect.top - wrapRect.top, width: r.width, height: r.height }
      });
    });
    return out;
  }

  /** 오버레이(map.yml 셀렉터) 요소들 — 문법 오류·없음이면 빈 목록. */
  function overlayNodes(screenId, overlayId) {
    var frame = frames[screenId];
    var doc = frame && frame.contentDocument;
    var entry = screens[screenId] && screens[screenId].overlays[overlayId];
    if (!doc || !doc.documentElement || !entry || !entry.selector) return [];
    try {
      return Array.prototype.slice.call(doc.querySelectorAll(entry.selector));
    } catch (e) {
      return [];
    }
  }

  /**
   * 요소 하나의 표시 판정(§4A-5): 'open' | 'closed' | 'transitioning'.
   * closed = display:none·hidden 속성(렌더 박스 없음) / visibility:hidden·collapse / 실효 투명도(조상 곱) 0.
   * transitioning = 그 요소나 조상·후손에 진행 중인 전환·애니메이션(무한 반복 제외)이 있다 — 끝난 뒤 다시 판정한다.
   * 전환 진행은 문서의 Web Animations(getAnimations — CSS 전환·애니메이션 포함)로 보고, 없으면 두 표본의 위치·투명도가 다르면 전환 중으로 본다.
   */
  var lastSample = new WeakMap();
  function nodeVisual(node, win) {
    if (!node.getClientRects().length) return 'closed';
    var cs = win.getComputedStyle(node);
    if (cs.visibility === 'hidden' || cs.visibility === 'collapse') return 'closed';
    var opacity = 1;
    for (var p = node; p && p.nodeType === 1; p = p.parentElement) opacity *= parseFloat(win.getComputedStyle(p).opacity);
    var moving = false;
    var doc = node.ownerDocument;
    if (typeof doc.getAnimations === 'function') {
      moving = doc.getAnimations().some(function (a) {
        if (a.playState !== 'running' && a.playState !== 'pending') return false;
        var timing = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null;
        if (timing && timing.iterations === Infinity) return false;
        var target = a.effect && a.effect.target;
        return !!target && (target.contains(node) || node.contains(target));
      });
    } else {
      var r = node.getBoundingClientRect();
      var key = [r.left, r.top, r.width, r.height, opacity].join(',');
      var prev = lastSample.get(node);
      lastSample.set(node, key);
      moving = prev !== undefined && prev !== key;
    }
    if (moving) return 'transitioning';
    return opacity <= 0.01 ? 'closed' : 'open';
  }

  /** 그 오버레이의 지금 표시 상태: 요소 중 하나라도 전환 중이면 'transitioning', 하나라도 열려 있으면 'open', 아니면 'closed'. */
  function overlayVisual(screenId, overlayId) {
    var nodes = overlayNodes(screenId, overlayId);
    var win = frames[screenId].contentWindow;
    var seen = 'closed';
    for (var i = 0; i < nodes.length; i += 1) {
      var v = nodeVisual(nodes[i], win);
      if (v === 'transitioning') return v;
      if (v === 'open') seen = 'open';
    }
    return seen;
  }

  function currentOverlayList() {
    return Object.keys(screens[current.screenId].overlays).map(function (id) { return { id: id, visual: overlayVisual(current.screenId, id) }; });
  }

  function refreshOverlayViews() {
    syncHash();
    renderNav();
    renderDesc();
    updateChrome();
  }

  /**
   * 페이지가 연·닫은 오버레이를 뷰어 상태에 반영한다(§4A-5 ①, F-21). 대응표 선택자로 열림·닫힘을 읽어
   * current.overlayId와 화면목록·디스크립션 필터·창 틀·ls:location을 맞춘다. 뒤로가기 기록에는 쌓지 않는다(오버레이 여닫기는 기록하지 않는다).
   * - 열린 것이 정확히 하나: 그 오버레이로. 둘 이상: 상태를 정하지 않고 경고 + ambiguous(overlayId null).
   * - 전환 중인 오버레이가 있으면 판정을 보류하고 끝난 뒤 다시 판정한다(최대 TRANSITION_HOLD_MAX번, 그 뒤에는 닫힘으로 보지 않는다).
   * - 진입 직후 아직 안 보이는 경우(비동기로 여는 페이지)는 닫힘으로 보지 않는다(overlaySeenOpen).
   */
  function syncOverlays() {
    if (!current || busy > 0) return;
    var verdict = L.overlayStates(currentOverlayList());
    if (verdict.state === 'hold') {
      holdCount += 1;
      if (holdCount <= L.TRANSITION_HOLD_MAX && !holdTimer) {
        holdTimer = setTimeout(function () { holdTimer = null; scheduleDraw(); }, 60);
      }
      return;
    }
    holdCount = 0;
    if (verdict.state === 'ambiguous') {
      if (!overlayAmbiguous || current.overlayId) {
        overlayAmbiguous = true;
        current = { screenId: current.screenId, state: current.state, overlayId: null };
        overlaySeenOpen = false;
        var message = '여러 팝업이 동시에 보여 상태를 정할 수 없습니다 — 팝업을 닫거나 화면을 다시 불러오세요.';
        warnings.push(message);
        if (window.console) console.warn('[리뷰 문서] ' + message);
        toast(message);
        refreshOverlayViews();
      }
      return;
    }
    var changed = false;
    if (overlayAmbiguous) {
      overlayAmbiguous = false;
      changed = true;
    }
    if (verdict.state === 'open') {
      var id = verdict.open[0];
      overlaySeenOpen = true;
      if (current.overlayId !== id) {
        current = { screenId: current.screenId, state: current.state, overlayId: id };
        changed = true;
      }
    } else if (current.overlayId && overlaySeenOpen) {
      overlaySeenOpen = false;
      current = { screenId: current.screenId, state: current.state, overlayId: null };
      changed = true;
    }
    if (changed) refreshOverlayViews();
  }

  /** 열린 오버레이 `close` 시나리오 실행 뒤 시간 안에 실제로 닫혔는가(전환이 끝나 닫힘으로 판정될 때까지). */
  function waitClosed(screenId, overlayId) {
    return new Promise(function (resolve) {
      var started = Date.now();
      (function poll() {
        if (overlayVisual(screenId, overlayId) === 'closed') return resolve(true);
        if (Date.now() - started >= L.CLOSE_TIMEOUT_MS) return resolve(false);
        setTimeout(poll, L.CLOSE_POLL_MS);
      })();
    });
  }

  // "이 팝업을 닫으려면 …" 선택 창 — 문서 안에서 직접 그린다(미리보기 iframe은 window.confirm을 막는다)
  var dialog = {
    box: document.querySelector('.lsr-dialog'),
    msg: document.querySelector('.lsr-dialog-msg'),
    resolve: null
  };
  function askReload() {
    return new Promise(function (resolve) {
      dialog.msg.textContent = '이 팝업을 닫으려면 화면을 다시 불러와야 하며 입력값이 초기화된다.';
      dialog.box.hidden = false;
      dialog.resolve = function (answer) {
        dialog.box.hidden = true;
        dialog.resolve = null;
        resolve(answer);
      };
      var first = dialog.box.querySelector('button[data-act="cancel"]');
      if (first) first.focus();
    });
  }
  if (dialog.box) {
    dialog.box.addEventListener('click', function (event) {
      var button = event.target.closest('button[data-act]');
      if (button && dialog.resolve) dialog.resolve(button.getAttribute('data-act'));
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && dialog.resolve) dialog.resolve('cancel');
    });
  }

  /**
   * 열린 오버레이 닫기(§4A-5 ②). `close`가 있으면 실행하고 시간 안에 실제로 닫혔는지 확인한다 — 안 닫히면 오버레이 상태를 유지하고
   * 오류를 보인다. 없으면 자동으로 다시 불러오지 않고 사람에게 묻는다("다시 불러오기" → reload, "취소" → 유지).
   * 반환 { closed: true, reload? } | { closed: false, reason }.
   */
  function closeOverlay() {
    var screenId = current.screenId;
    var id = current.overlayId;
    var entry = screens[screenId].overlays[id];
    if (entry.close && entry.close.length) {
      var before = errors.length;
      runScenario(frames[screenId].contentWindow, entry.close, 'overlays.' + id + '.close');
      return waitClosed(screenId, id).then(function (closed) {
        if (closed && errors.length === before) {
          overlaySeenOpen = false;
          current = { screenId: screenId, state: current.state, overlayId: null };
          refreshOverlayViews();
          return { closed: true };
        }
        report('팝업을 닫지 못했습니다(' + id + ') — 대응표 close를 실행했지만 ' + (L.CLOSE_TIMEOUT_MS / 1000) + '초 안에 닫히지 않았습니다. 팝업 상태를 유지하고 이동을 중단합니다.');
        return { closed: false, reason: 'overlay-not-closed' };
      });
    }
    return askReload().then(function (answer) {
      if (answer === 'reload') return { closed: true, reload: true };
      toast('팝업을 유지합니다 — 이동을 취소했습니다.');
      return { closed: false, reason: 'overlay-close-cancelled' };
    });
  }

  function draw() {
    syncOverlays();
    lastMarkers = collectMarkers();
    var html = [];
    if (mode === 'spec') {
      lastMarkers.forEach(function (m) {
        if (!m.visible) return;
        if (highlight === m.markerId) {
          html.push('<div class="lsr-hl-box" style="left:' + m.local.left + 'px;top:' + m.local.top + 'px;width:' + m.local.width + 'px;height:' + m.local.height + 'px"></div>');
        }
        // 배지는 요소 왼쪽 위에 걸치되 프레임 가장자리에서 잘리지 않게 안쪽으로 붙인다
        var bx = Math.max(12, m.local.left);
        var by = Math.max(12, m.local.top);
        html.push('<div class="lsr-badge' + (highlight === m.markerId ? ' hl' : '') + '" data-m="' + attr(m.markerId) + '" style="left:' + bx + 'px;top:' + by + 'px">' + esc(m.markerId) + '</div>');
      });
    }
    el.badges.innerHTML = html.join('');
    applySelection();
    if (current) adapter.sendLocation(location());
  }

  function location() {
    return {
      screenId: current ? current.screenId : null,
      state: current ? current.state : null,
      overlayId: current ? current.overlayId : null,
      overlayState: overlayAmbiguous ? 'ambiguous' : current && current.overlayId ? 'open' : 'none',
      mode: mode,
      markers: lastMarkers.map(function (m) { return { markerId: m.markerId, rect: m.rect, visible: m.visible, hiddenReason: m.hiddenReason }; })
    };
  }

  // ---------- 헤더 컨트롤 ----------
  function setMode(m) {
    if (m !== 'basic' && m !== 'spec') return false;
    mode = m;
    document.body.classList.toggle('lsr-mode-basic', m === 'basic');
    Array.prototype.forEach.call(document.querySelectorAll('[data-mode]'), function (b) { b.classList.toggle('on', b.getAttribute('data-mode') === m); });
    scheduleDraw();
    return true;
  }

  function setDevice(device) {
    document.body.classList.toggle('lsr-mobile', device === 'mobile');
    Array.prototype.forEach.call(document.querySelectorAll('[data-device]'), function (b) { b.classList.toggle('on', b.getAttribute('data-device') === device); });
    scheduleDraw();
  }

  // 배지 추적(§4A-5 F-19): 화면목록·디스크립션 접기처럼 폭이 전환되는 도중에는 프레임마다 다시 그린다 — 크기 관찰은 한 프레임 늦어
  // 페이지가 폭에 따라 움직이는 PC 폭에서 배지가 뒤처진다. 전환 시간(.15s)보다 조금 긴 상한이 지나면 멈춘다(상시 루프 아님).
  var trackUntil = 0;
  var trackRaf = 0;
  function trackLayout(ms) {
    trackUntil = Math.max(trackUntil, performance.now() + (ms || 450));
    if (trackRaf) return;
    (function frame() {
      draw();
      if (performance.now() < trackUntil) trackRaf = requestAnimationFrame(frame);
      else { trackRaf = 0; trackUntil = 0; draw(); }
    })();
  }

  // 디스크립션 접기(2026-10-29): 화면목록 접기와 같은 틀 — 기억하지 않고 열림으로 시작한다.
  function setDescCollapsed(collapsed) {
    document.body.classList.toggle('lsr-desc-collapsed', collapsed);
    Array.prototype.forEach.call(document.querySelectorAll('.lsr-desc-btn'), function (b) { b.setAttribute('aria-expanded', collapsed ? 'false' : 'true'); });
    trackLayout(450);
  }

  document.querySelector('.lsr-header').addEventListener('click', function (event) {
    var button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-mode')) setMode(button.getAttribute('data-mode'));
    else if (button.hasAttribute('data-device')) setDevice(button.getAttribute('data-device'));
    else if (button.classList.contains('lsr-desc-btn')) setDescCollapsed(!document.body.classList.contains('lsr-desc-collapsed'));
    else if (button.classList.contains('lsr-nav-btn')) {
      var collapsed = document.body.classList.toggle('lsr-nav-collapsed');
      button.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      trackLayout(450);
    } else if (button.classList.contains('lsr-warn-btn') && el.mismatch) el.mismatch.hidden = !el.mismatch.hidden;
  });

  // ---------- 문서 검색: 결과 사이 이동(기획서 템플릿과 같은 동작 — §4A-5 뷰어 표현 기능) ----------
  // 찾는 곳: 화면 이름·ID, 디스크립션(화면 정보·요소 설명 제목과 본문·정책·인터랙션/케이스·히스토리) —
  // 지금 보이지 않는 화면·상태의 항목도 포함한다(overlay 항목은 상태와 무관하게 항상 보이므로 오버레이를 열지 않는다 — 템플릿과 같다).
  // 결과를 고르면 그 화면·상태로 들어가 디스크립션의 해당 위치를 강조한다. 이동은 화면·상태가 바뀌면 뒤로가기 기록에 남는다(§4A-5 ③).
  var srchEl = {
    btn: document.querySelector('.lsr-srch-btn'),
    info: document.querySelector('.lsr-srch-info'),
    prev: document.querySelector('.lsr-srch-prev'),
    next: document.querySelector('.lsr-srch-next'),
    clear: document.querySelector('.lsr-srch-clear')
  };

  function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  /** 한 덩어리의 텍스트 노드(실행 요소를 걷어낸 HTML 기준) — 결과 번호 k는 이 순서의 매치 순번이다. */
  function textNodesIn(root, skipSelector) {
    var out = [];
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var n;
    while ((n = walker.nextNode())) {
      if (!n.nodeValue) continue;
      if (skipSelector && n.parentNode && n.parentNode.closest && n.parentNode.closest(skipSelector)) continue;
      out.push(n);
    }
    return out;
  }

  function countIn(text, re) {
    var c = 0;
    re.lastIndex = 0;
    while (re.exec(text)) c += 1; // 검색어가 비어 있지 않으므로 빈 매치는 없다
    return c;
  }

  function forStateOf(node, root) {
    for (var p = node.parentNode; p && p !== root; p = p.parentNode) {
      if (p.getAttribute && p.hasAttribute('data-for-state')) return p.getAttribute('data-for-state');
    }
    return null;
  }

  function collectHits(query) {
    var q = query.trim();
    if (!q) return [];
    var re = new RegExp(escRe(q), 'gi');
    var hits = [];
    var lower = q.toLowerCase();
    order.forEach(function (id) {
      if ((id + ' ' + screenName(id)).toLowerCase().indexOf(lower) !== -1) hits.push({ screenId: id, part: 'name' });
      var entry = desc.screens[id];
      if (!entry) return;
      // 렌더 순서와 같다: 화면 정보 → 요소 설명(번호 순: 제목 → 본문) → 정책 → 인터랙션/케이스 → 히스토리
      var parts = [];
      var info = infoHtml(id, entry);
      if (info) parts.push({ part: 'info', html: info });
      Object.keys(entry.markers).sort(byNumber).forEach(function (n) {
        var item = entry.markers[n];
        parts.push({ part: 'item', m: n, title: item.title || '', html: item.body || '', item: item });
      });
      if (entry.policy) parts.push({ part: 'policy', html: entry.policy });
      if (entry.cases) parts.push({ part: 'cases', html: entry.cases });
      if (entry.history) parts.push({ part: 'history', html: entry.history });
      parts.forEach(function (p) {
        var k = 0;
        var add = function (count, extra) {
          for (var i = 0; i < count; i += 1) {
            var h = { screenId: id, part: p.part, m: p.m, k: k };
            k += 1;
            if (p.item) h.tokens = p.item.overlay ? null : L.stateTokens(p.item.state); // overlay 항목은 상태 태그가 없고 항상 보인다(§4A-5)
            if (extra && extra.tokens !== undefined) h.tokens = extra.tokens;
            hits.push(h);
          }
        };
        if (p.part === 'item') add(countIn(p.title, re));
        var tpl = document.createElement('template');
        tpl.innerHTML = safeHtml(p.html);
        textNodesIn(tpl.content, null).forEach(function (node) {
          var extra = p.part === 'info' ? { tokens: L.stateTokens(forStateOf(node, tpl.content)) } : null;
          add(countIn(node.nodeValue, re), extra);
        });
      });
    });
    return hits;
  }

  /** 결과가 놓인 화면·상태(·오버레이). 상태 태그가 목록이면 현재 상태 유지 → default → 목록의 첫 유효 상태(템플릿과 같은 규칙). */
  function targetOf(hit) {
    var sid = hit.screenId;
    var same = !!current && current.screenId === sid;
    if (hit.part === 'name') return same ? { screenId: sid, state: current.state, overlayId: current.overlayId } : { screenId: sid, state: null, overlayId: null };
    var tokens = hit.tokens;
    if (!tokens || !tokens.length) return same ? { screenId: sid, state: current.state, overlayId: current.overlayId } : { screenId: sid, state: null, overlayId: null };
    var active = same ? current.state || 'default' : null;
    var states = screens[sid].states;
    var wanted;
    if (active !== null && tokens.indexOf(active) !== -1) wanted = current.state;
    else if (tokens.indexOf('default') !== -1) wanted = null;
    else {
      wanted = null;
      for (var i = 0; i < tokens.length; i += 1) if (Object.prototype.hasOwnProperty.call(states, tokens[i])) { wanted = tokens[i]; break; }
    }
    return { screenId: sid, state: wanted, overlayId: same && wanted === current.state ? current.overlayId : null };
  }

  /** 지금 디스크립션에 그려진 결과 표시(mark)를 지운다. */
  function unmark() {
    Array.prototype.forEach.call(el.desc.querySelectorAll('mark.lsr-sr-hit'), function (m) {
      var p = m.parentNode;
      if (!p) return;
      p.replaceChild(document.createTextNode(m.textContent), m);
      p.normalize();
    });
  }

  /** 지금 화면의 디스크립션에 결과 표시를 그리고 현재 결과를 강조한다(그릴 때마다 호출 — renderDesc 끝). */
  function applySearchMarks() {
    searchCurMark = null;
    if (!search.query || !current) return;
    var q = search.query.trim();
    if (!q) return;
    var re = new RegExp(escRe(q), 'gi');
    var curHit = search.cur >= 0 && search.hits[search.cur].screenId === current.screenId ? search.hits[search.cur] : null;
    /** specs = [{ node, skip }] — 매치 순번 k는 specs 전체에 걸쳐 이어 센다(데이터 쪽 순번과 같다). */
    var markIn = function (specs, part, m) {
      var k = 0;
      specs.forEach(function (spec) {
        textNodesIn(spec.node, spec.skip).forEach(function (node) {
          var text = node.nodeValue;
          var frag = document.createDocumentFragment();
          var last = 0;
          var match;
          var any = false;
          re.lastIndex = 0;
          while ((match = re.exec(text))) {
            any = true;
            frag.appendChild(document.createTextNode(text.slice(last, match.index)));
            var mk = document.createElement('mark');
            mk.className = 'lsr-sr-hit';
            mk.textContent = match[0];
            frag.appendChild(mk);
            if (curHit && curHit.part === part && curHit.m === m && curHit.k === k) searchCurMark = mk;
            k += 1;
            last = match.index + match[0].length;
          }
          if (!any) return;
          frag.appendChild(document.createTextNode(text.slice(last)));
          node.parentNode.replaceChild(frag, node);
        });
      });
    };
    Array.prototype.forEach.call(el.desc.querySelectorAll('.lsr-part'), function (node) {
      markIn([{ node: node, skip: null }], node.getAttribute('data-part'), undefined);
    });
    // 요소 설명 항목: 제목(`<b>` 안, 번호·태그 제외) → 본문 순으로 이어 센다
    Array.prototype.forEach.call(el.desc.querySelectorAll('.lsr-item'), function (item) {
      var specs = [];
      var title = item.querySelector('b');
      var body = item.querySelector('.body');
      if (title) specs.push({ node: title, skip: '.no,.tag' });
      if (body) specs.push({ node: body, skip: null });
      markIn(specs, 'item', item.getAttribute('data-m'));
    });
    Array.prototype.forEach.call(el.desc.querySelectorAll('mark.lsr-sr-hit'), function (mk) { mk.classList.toggle('cur', mk === searchCurMark); });
  }
  var searchCurMark = null;

  function showSearchInfo() {
    var any = search.hits.length > 0;
    srchEl.info.hidden = !search.query;
    srchEl.clear.hidden = !search.query;
    srchEl.prev.hidden = !any;
    srchEl.next.hidden = !any;
    srchEl.info.textContent = any ? (search.cur + 1) + '/' + search.hits.length : '0건';
  }

  function clearSearch() {
    search = { query: '', hits: [], cur: -1 };
    searchCurMark = null;
    unmark();
    showSearchInfo();
    renderNav();
  }

  function runSearch() {
    var q = el.search.value.trim();
    unmark();
    search = { query: q, hits: collectHits(q), cur: -1 };
    if (!q) { showSearchInfo(); renderNav(); return; }
    showSearchInfo();
    if (search.hits.length) goToHit(0);
    else renderNav();
  }

  function goToHit(i) {
    if (!search.hits.length) return;
    search.cur = (i + search.hits.length) % search.hits.length;
    var hit = search.hits[search.cur];
    showSearchInfo();
    return goTo(targetOf(hit)).then(function () {
      // 디스크립션은 이동 안에서 이미 새로 그려지며 표시·강조가 들어갔다 — 화면목록 강조와 위치만 맞춘다
      renderNav();
      if (hit.part === 'item') focusMarker(hit.m, true);
      if (searchCurMark && searchCurMark.scrollIntoView) searchCurMark.scrollIntoView({ block: 'center' });
    });
  }

  el.search.addEventListener('input', function () {
    // 입력이 바뀌면 이전 검색 결과(표시·번호)는 낡은 것 — 지운다(새 검색은 Enter·검색 버튼)
    if (search.query) { search = { query: '', hits: [], cur: -1 }; searchCurMark = null; unmark(); showSearchInfo(); renderNav(); }
  });
  el.search.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') { el.search.value = ''; clearSearch(); return; }
    if (event.key !== 'Enter') return;
    if (search.query && search.query === el.search.value.trim() && search.hits.length) goToHit(search.cur + 1);
    else runSearch();
  });
  srchEl.btn.addEventListener('click', runSearch);
  srchEl.prev.addEventListener('click', function () { goToHit(search.cur - 1); });
  srchEl.next.addEventListener('click', function () { goToHit(search.cur + 1); });
  srchEl.clear.addEventListener('click', function () { el.search.value = ''; clearSearch(); });

  window.addEventListener('resize', scheduleDraw);
  if (window.ResizeObserver) new ResizeObserver(scheduleDraw).observe(el.wrap);

  // 인쇄: 지금 화면의 페이지 iframe을 내용 높이로 늘렸다가 인쇄 뒤 되돌린다(크롬·목록은 인쇄 스타일이 뺀다)
  var printing = false;
  function beforePrint() {
    if (printing || !current) return;
    printing = true;
    var frame = frames[current.screenId];
    var doc = frame.contentDocument;
    var h = doc && doc.documentElement ? Math.max(doc.documentElement.scrollHeight, doc.body ? doc.body.scrollHeight : 0) : 0;
    if (h) frame.style.height = h + 'px';
  }
  function afterPrint() {
    if (!printing) return;
    printing = false;
    Object.keys(frames).forEach(function (id) { frames[id].style.height = ''; });
    scheduleDraw();
  }
  window.addEventListener('beforeprint', beforePrint);
  window.addEventListener('afterprint', afterPrint);
  try {
    var mq = window.matchMedia('print');
    var onMq = function (e) { if (e.matches) beforePrint(); else afterPrint(); };
    if (mq.addEventListener) mq.addEventListener('change', onMq);
    else if (mq.addListener) mq.addListener(onMq);
  } catch (e) { /* matchMedia 없음 */ }

  var viewport = L.parseViewport(spec.mobileViewport);
  if (viewport) {
    document.documentElement.style.setProperty('--lsr-mobile-w', viewport.width + 'px');
    document.documentElement.style.setProperty('--lsr-mobile-h', viewport.height + 'px');
  }

  // ---------- 도우미 ----------
  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function attr(s) { return esc(s); }
  function byNumber(a, b) {
    var na = Number(a);
    var nb = Number(b);
    return isNaN(na) || isNaN(nb) ? String(a).localeCompare(String(b)) : na - nb;
  }
  function cssEscape(s) { return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/"/g, '\\"'); }
  /** 디스크립션 HTML(기획서에서 온 것)을 넣기 전에 실행 요소·이벤트 속성·javascript: URL을 걷어낸다. */
  function safeHtml(html) {
    var t = document.createElement('template');
    t.innerHTML = html || '';
    Array.prototype.forEach.call(t.content.querySelectorAll('script,iframe,object,embed,style,link,meta,base,form'), function (n) { n.remove(); });
    Array.prototype.forEach.call(t.content.querySelectorAll('*'), function (n) {
      Array.prototype.slice.call(n.attributes).forEach(function (a) {
        if (/^on/i.test(a.name) || (/^(href|src|xlink:href|action)$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) n.removeAttribute(a.name);
      });
    });
    return t.innerHTML;
  }

  // ---------- 시작(최초 로드 예외, §4A-5) ----------
  var requested = window.location.hash ? L.parseHash(window.location.hash) : null;
  var start = L.initialTarget(gotoData, order, requested ? { screenId: requested.screenId, state: requested.state, overlayId: null } : null);
  if (window.location.hash && !requested) start = { target: { screenId: order[0], state: null, overlayId: null }, reason: 'screen-not-found' };
  if (start.reason) refuse(start.reason, requested || { screenId: window.location.hash.replace(/^#/, '') });
  renderNav();
  var ready = order.length ? (queue = queue.then(function () { return enter(start.target).then(updateChrome); })) : Promise.resolve();

  window.__lsReview = {
    ready: ready,
    // 진행 중인 진입이 모두 끝나면 풀리는 약속 — 요소 응답 스크립트가 ls:goto의 element를 진입 뒤에 처리하려고 기다린다(§4-11 2026-11-18)
    idle: function () { return queue.then(function () {}, function () {}); },
    goTo: goTo,
    back: goBack,
    backDepth: function () { return backStack.length; },
    setMode: setMode,
    location: location,
    errors: errors,
    warnings: warnings,
    selection: function () { return selected ? { m: selected.m } : null; },
    adapterActive: adapter.active
  };
})();
