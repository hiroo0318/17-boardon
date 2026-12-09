'use strict';
/*
 * 요소 응답 스크립트(계약 §4-11 "요소 연결 메시지", 2026-11-18) — 리뷰 전용(`data-spec-only`), 플랫폼 안에서 열렸을 때만 동작한다.
 * 기술 검증 `element-anchor-spike`의 lib/runtime.js(가드 + 에이전트)를 옮기고 메시지를 계약 이름으로 바꾼 것이다.
 *
 * 1) 가드(guard) — 번호를 붙인 문서(기획서 사본, 퍼블 화면 페이지)마다 머리 앞쪽에 하나.
 *    - 문서가 읽히는 동안 "번호마다 처음 문서에 들어온 요소"를 기억한다 → 같은 번호가 나중에 또 들어오면(cloneNode·outerHTML 복사) 복제본.
 *    - 댓글 쓰기 모드의 누름 막기: 창의 capture 단계 맨 앞에서 누름(pointer·mouse·click·touchend)을 막는다. 모드는 같은 창이나
 *      같은 출처 부모 창의 에이전트에게 묻는다 — 퍼블 화면 페이지를 다시 불러와도(뷰어의 상태 되돌리기) 가드가 다시 서므로 모드가 유지된다.
 * 2) 에이전트(agent) — 기획서는 본문 끝, 퍼블 리뷰 문서는 바깥 틀의 본문 끝에 하나. 주소에 ls_platform_origin·ls_nonce가 있고 부모 창이 있을 때만
 *    켜진다(뷰어의 플랫폼 연동과 같은 조건). 파일을 그냥 열면 아무 일도 하지 않는다.
 *    수신(origin = 플랫폼 출처, source = 부모 창, nonce 일치 + 모양 검사 — 하나라도 틀리면 무시):
 *      ls:comment-mode {on}        → 모드 적용 뒤 ls:comment-mode-ack {on}
 *      ls:watch {screenId, elements:[{n,fp}]} → 그 화면의 지켜볼 요소(상한 200, screenId 필수) — 곧바로, 그리고 화면이 움직일 때마다 ls:elements.
 *        그 화면이 지금 보일 때만 찾는다(아니면 모두 not-rendered — 지켜보기는 유지). 기획서는 요소가 그 화면 article 안에 있어야 찾은 것(아니면 absent).
 *      ls:goto {…, element}        → 뷰어가 화면·상태·오버레이로 들어간 뒤 그 요소가 보이게 스크롤(뷰어의 ls:goto 처리는 그대로)
 *    송신(targetOrigin = 플랫폼 출처):
 *      ls:elements {elementScheme:"ls-e1", elements:[]} — 열리자마자 한 번(지원 알림)
 *      ls:pick {point:{x,y}, element:{n,fp,label}|null, reason?} — 모드가 켜진 동안 화면 내용 안을 누를 때
 *      ls:elements {elementScheme, screenId, elements:[{n,status,rect?,visible?}]} — watch 뒤로 스크롤·크기 변화·상태 전환 때(screenId = 지켜보기의 화면)
 *    누름을 막는 곳은 화면 내용 안(기획서: 화면 article, 퍼블: 화면 페이지 iframe)뿐이다 — 화면목록·헤더·디스크립션은 평소대로 동작한다.
 *    휠·키보드 스크롤·스크롤바는 막지 않는다.
 */

function guard() {
  var A = 'data-ls-e';
  var first = new Map();
  var clones = new WeakSet();
  function visit(root) {
    if (!root || root.nodeType !== 1) return;
    var stack = [root];
    while (stack.length) {
      var e = stack.pop();
      var v = e.getAttribute(A);
      if (v) {
        var f = first.get(v);
        if (!f) first.set(v, e);
        else if (f !== e) clones.add(e);
      }
      for (var c = e.lastElementChild; c; c = c.previousElementSibling) stack.push(c);
    }
  }
  function take(recs) {
    for (var i = 0; i < recs.length; i += 1) for (var j = 0; j < recs[i].addedNodes.length; j += 1) visit(recs[i].addedNodes[j]);
  }
  var mo = new MutationObserver(take);
  visit(document.documentElement);
  mo.observe(document, { childList: true, subtree: true });
  try {
    Object.defineProperty(window, '__lsAnchorGuard', {
      value: Object.freeze({
        scheme: 'ls-e1',
        isOriginal: function (e) {
          take(mo.takeRecords());
          var v = e && e.getAttribute && e.getAttribute(A);
          return !!v && first.get(v) === e && !clones.has(e);
        }
      })
    });
  } catch (e) { /* 이미 있음 */ }
  function agentOf() {
    var w = window;
    for (var i = 0; i < 4; i += 1) {
      var a = null;
      try { a = w.__lsAnchorAgent; } catch (e) { return null; }
      if (a) return a;
      if (w.parent === w) return null;
      w = w.parent;
    }
    return null;
  }
  function onPress(e) {
    if (!e.isTrusted) return; // 사람의 누름만 — 뷰어의 시나리오(click "#…")·페이지 스크립트가 만든 클릭은 그대로
    var a = agentOf();
    if (!a || !a.on() || !a.claims(e, window)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === 'pointerdown' && e.isPrimary !== false && (e.button === 0 || e.button === -1 || e.pointerType === 'touch')) a.press(e, window);
  }
  ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'touchend'].forEach(function (t) {
    window.addEventListener(t, onPress, { capture: true, passive: false });
  });
}

function agent(kind) {
  'use strict';
  var qs;
  try { qs = new URL(location.href).searchParams; } catch (e) { return; }
  var APP = qs.get('ls_platform_origin');
  var NONCE = qs.get('ls_nonce');
  if (!APP || !NONCE || window.parent === window || !/^https?:\/\/[^\/\s?#*]+$/.test(APP)) return;
  var REVIEW = kind === 'review';
  var SCHEME = 'ls-e1';
  var A = 'data-ls-e';
  var MAX = 200;
  // 의미 있는 단위 — 누른 자리에서 위로 올라가며 처음 만나는 것 하나(계약 §4-10 "의미 있는 요소")
  var UNIT = 'a,button,input,select,textarea,label,summary,td,th,li,dt,dd,h1,h2,h3,h4,h5,h6,img,' +
    '[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[role=option],[role=cell],[role=gridcell]';
  var KIND = { a: '링크', button: '버튼', select: '선택 칸', textarea: '입력 칸', label: '레이블', summary: '요약', td: '표의 칸', th: '표의 머리 칸', li: '목록 항목', dt: '용어', dd: '설명', img: '그림' };
  var ROLE = { button: '버튼', link: '링크', tab: '탭', menuitem: '메뉴 항목', checkbox: '체크박스', radio: '라디오 버튼', switch: '스위치', option: '선택 항목', cell: '표의 칸', gridcell: '표의 칸' };
  var INPUT = { checkbox: '체크박스', radio: '라디오 버튼', button: '버튼', submit: '버튼', reset: '버튼' };
  var commentOn = false;
  var watched = [];
  var watchedScreen = null; // 지켜보기의 화면(ls:watch의 screenId, 계약 §4-11 2026-11-18 정정) — 퍼블은 번호가 화면 페이지마다 1부터라 화면이 있어야 뜻이 정해진다
  var SCREEN_ID = /^[A-Za-z0-9]+-[A-Za-z0-9]+-\d{2,}-00$/;

  function send(msg) {
    msg.nonce = NONCE;
    try { window.parent.postMessage(msg, APP); } catch (e) { /* 부모가 사라짐 */ }
  }
  function norm(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
  function fpOf(e) {
    var t = e.tagName.toLowerCase();
    var s = /^(input|select|textarea)$/.test(t) ? [e.getAttribute('type'), e.getAttribute('name'), e.getAttribute('placeholder'), e.getAttribute('aria-label')].join('|')
      : t === 'img' ? (e.getAttribute('alt') || '') + '|' + (e.getAttribute('src') || '').length : norm(e.textContent).slice(0, 200);
    var h = 5381;
    s = t + '|' + s;
    for (var i = 0; i < s.length; i += 1) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return ('0000000' + h.toString(16)).slice(-8);
  }
  function labelOf(e) {
    var t = e.tagName.toLowerCase();
    var role = (e.getAttribute('role') || '').toLowerCase();
    var kind = ROLE[role] || (t === 'input' ? INPUT[(e.getAttribute('type') || '').toLowerCase()] || '입력 칸' : /^h[1-6]$/.test(t) ? '제목' : KIND[t]) || t;
    var text = t === 'input' || t === 'select' || t === 'textarea'
      ? e.getAttribute('aria-label') || e.getAttribute('placeholder') || (/^(button|submit|reset)$/i.test(e.getAttribute('type') || '') ? e.getAttribute('value') : '') || e.getAttribute('name') || ''
      : t === 'img' ? e.getAttribute('alt') || '' : e.textContent;
    var chars = Array.from(kind + (norm(text) ? ' · ' + norm(text) : ''));
    return chars.length > 40 ? chars.slice(0, 39).join('') + '…' : chars.join('');
  }

  // ---------- 좌표: 어떤 창의 화면 좌표 → 이 문서 창 좌표 ----------
  function offsetOf(win) {
    var x = 0, y = 0, w = win;
    for (var i = 0; w !== window && i < 4; i += 1) {
      var fe = null;
      try { fe = w.frameElement; } catch (e) { fe = null; }
      if (!fe) return null;
      var r = fe.getBoundingClientRect();
      x += r.left + fe.clientLeft; y += r.top + fe.clientTop;
      w = fe.ownerDocument.defaultView;
    }
    return w === window ? { x: x, y: y } : null;
  }
  function frameDoc(f) { try { return f && f.contentDocument; } catch (e) { return null; } }
  function activeFrame() { return REVIEW ? document.querySelector('iframe.lsr-frame.on') : null; }
  /** 지금 보이는 화면 — 퍼블: 켜진 화면 페이지, 기획서: 그려지고 있는 화면 article(하나일 때만). */
  function activeScreen() {
    if (REVIEW) { var f = activeFrame(); return f ? f.getAttribute('data-screen') : null; }
    var shown = [].filter.call(document.querySelectorAll('article[data-screen-id]'), function (a) { return a.getClientRects().length > 0; });
    return shown.length === 1 ? shown[0].getAttribute('data-screen-id') : null;
  }
  /** 지금 화면의 문서(기획서는 이 문서, 퍼블은 보이는 화면 페이지). */
  function scope() {
    if (!REVIEW) return { doc: document, win: window };
    var d = frameDoc(activeFrame());
    return d && d.documentElement ? { doc: d, win: d.defaultView } : null;
  }

  // ---------- 고르기(ls:pick) ----------
  // 마커 배지는 화면 내용 위에 떠 있는 뷰어 요소다 — 지금 플랫폼의 클릭판처럼 그 누름도 막고 자리를 알린다(요소 없음, 마커 판정은 플랫폼)
  var BADGE = REVIEW ? '.lsr-badge' : '.ls-mk-badge';
  function claims(e, win) {
    var t = e.target;
    if (REVIEW) return win === window ? !!(t && t.closest && t.closest(BADGE)) : !!offsetOf(win);
    return !!(t && t.closest && t.closest('article[data-screen-id], ' + BADGE));
  }
  function pick(t, win) {
    if (t.closest(BADGE)) return { reason: 'no-unit' };
    var doc = win.document;
    var root = REVIEW ? doc.body : t.closest('article[data-screen-id]');
    var g = win.__lsAnchorGuard;
    var unit = null, crossed = false;
    for (var n = t; n && n !== root && n !== doc.documentElement; n = n.parentElement) {
      if (n.matches(UNIT)) { unit = n; break; }
      if (!(g && g.isOriginal(n))) crossed = true; // 원문에 없는(스크립트가 만든·복제한) 상자를 지나 올라간다
    }
    if (!unit) return { reason: 'no-unit' };
    if (!(g && g.isOriginal(unit))) return { reason: unit.hasAttribute(A) ? 'cloned' : 'script-made' };
    if (crossed) return { reason: 'script-made-inside' };
    var id = unit.getAttribute(A);
    if (doc.querySelectorAll('[' + A + '="' + id + '"]').length > 1) return { reason: 'duplicate' };
    return { element: { n: Number(id), fp: fpOf(unit), label: labelOf(unit) } };
  }
  function press(e, win) {
    var off = offsetOf(win);
    if (!off) return;
    var t = e.target && e.target.nodeType === 1 ? e.target : e.target && e.target.parentElement;
    var r = t ? pick(t, win) : { reason: 'no-unit' };
    var msg = { type: 'ls:pick', point: { x: Math.round(e.clientX + off.x), y: Math.round(e.clientY + off.y) }, element: r.element || null };
    if (r.reason) msg.reason = r.reason;
    send(msg);
  }

  // ---------- 요소 자리(ls:watch → ls:elements) ----------
  function rendered(e) {
    if (!e.getClientRects().length) return false;
    var cs = e.ownerDocument.defaultView.getComputedStyle(e);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }
  /** 이 문서 창 좌표의 자리와, 스크롤 상자·창에 잘리지 않고 보이는 부분이 있는가. */
  function place(e) {
    var r = e.getBoundingClientRect();
    var box = { l: r.left, t: r.top, r: r.right, b: r.bottom };
    var cut = { l: box.l, t: box.t, r: box.r, b: box.b };
    var cur = e;
    for (var i = 0; i < 4; i += 1) {
      var d = cur.ownerDocument, w = d.defaultView;
      for (var p = cur.parentElement; p && p !== d.documentElement; p = p.parentElement) {
        var cs = w.getComputedStyle(p);
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
        var pr = p.getBoundingClientRect();
        cut = { l: Math.max(cut.l, pr.left), t: Math.max(cut.t, pr.top), r: Math.min(cut.r, pr.right), b: Math.min(cut.b, pr.bottom) };
      }
      cut = { l: Math.max(cut.l, 0), t: Math.max(cut.t, 0), r: Math.min(cut.r, w.innerWidth), b: Math.min(cut.b, w.innerHeight) };
      if (w === window) break;
      var fe = null;
      try { fe = w.frameElement; } catch (x) { fe = null; }
      if (!fe) break;
      var fr = fe.getBoundingClientRect();
      var dx = fr.left + fe.clientLeft, dy = fr.top + fe.clientTop;
      box = { l: box.l + dx, t: box.t + dy, r: box.r + dx, b: box.b + dy };
      cut = { l: cut.l + dx, t: cut.t + dy, r: cut.r + dx, b: cut.b + dy };
      cur = fe;
    }
    return {
      rect: { x: Math.round(box.l), y: Math.round(box.t), width: Math.round(box.r - box.l), height: Math.round(box.b - box.t) },
      visible: cut.r - cut.l > 0.5 && cut.b - cut.t > 0.5
    };
  }
  /** 번호 n의 요소: { e } | { status }. here = 지금 화면에서 찾는다(이동) — 아니면 지켜보기의 화면이 지금 보일 때만. */
  function find(n, here) {
    if (!here && watchedScreen !== activeScreen()) return { status: 'not-rendered' }; // 다른 화면(퍼블은 같은 번호가 다른 요소)을 잡지 않는다
    var sc = scope();
    if (!sc) return { status: 'not-rendered' };
    var list = sc.doc.querySelectorAll('[' + A + '="' + n + '"]');
    if (!list.length) return { status: 'absent' };
    if (list.length > 1) return { status: 'duplicate' };
    var e = list[0];
    var g = sc.win.__lsAnchorGuard;
    if (!(g && g.isOriginal(e))) return { status: 'absent' }; // 원본이 지워지고 복제본만 남음
    if (!REVIEW && !here) { var art = e.closest('article[data-screen-id]'); if (!art || art.getAttribute('data-screen-id') !== watchedScreen) return { status: 'absent' }; } // 기획서: 그 화면 안의 요소만
    if (!rendered(e)) return { status: 'not-rendered' };
    return { e: e };
  }
  function statusOf(w) {
    var f = find(w.n);
    if (!f.e) return { n: w.n, status: f.status };
    var p = place(f.e);
    return { n: w.n, status: w.fp && fpOf(f.e) !== w.fp ? 'changed' : 'shown', rect: p.rect, visible: p.visible };
  }
  function sendElements() {
    send({ type: 'ls:elements', elementScheme: SCHEME, screenId: watchedScreen, elements: watched.map(statusOf) });
  }
  var pending = false;
  function schedule() {
    if (!watched.length || pending) return;
    pending = true;
    requestAnimationFrame(function () { pending = false; if (watched.length) sendElements(); });
  }

  // ---------- 요소로 이동(ls:goto의 element) ----------
  function reveal(n) {
    var f = find(n, true);
    if (!f.e) return false;
    var need = function (a, b, lo, hi) { return a >= lo && b <= hi ? 0 : Math.round((a + b) / 2 - (lo + hi) / 2); };
    var r = f.e.getBoundingClientRect();
    var box = { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    var cur = f.e;
    for (var i = 0; i < 4; i += 1) {
      var d = cur.ownerDocument, w = d.defaultView;
      for (var p = cur.parentElement; p && p !== d.body && p !== d.documentElement; p = p.parentElement) {
        var cs = w.getComputedStyle(p);
        if (!/(auto|scroll|overlay)/.test(cs.overflowY + ' ' + cs.overflowX)) continue;
        var pr = p.getBoundingClientRect(), y0 = p.scrollTop, x0 = p.scrollLeft;
        if (p.scrollHeight > p.clientHeight) p.scrollTop += need(box.top, box.bottom, pr.top, pr.bottom);
        if (p.scrollWidth > p.clientWidth) p.scrollLeft += need(box.left, box.right, pr.left, pr.right);
        var dy = p.scrollTop - y0, dx = p.scrollLeft - x0;
        box.top -= dy; box.bottom -= dy; box.left -= dx; box.right -= dx;
      }
      var se = d.scrollingElement || d.documentElement, wy0 = se.scrollTop;
      var wy = need(box.top, box.bottom, 0, w.innerHeight);
      if (wy) { w.scrollBy(0, wy); var dw = se.scrollTop - wy0; box.top -= dw; box.bottom -= dw; }
      if (w === window) break; // 이 문서까지 — 그 바깥(플랫폼)은 건드리지 않는다
      var fe = null;
      try { fe = w.frameElement; } catch (x) { fe = null; }
      if (!fe) break;
      var fr = fe.getBoundingClientRect();
      box = { top: fr.top + box.top, bottom: fr.top + box.bottom, left: fr.left + box.left, right: fr.left + box.right };
      cur = fe;
    }
    schedule();
    return true;
  }
  function afterViewer(fn) {
    // 뷰어의 ls:goto 처리가 먼저 돈다(같은 메시지를 뷰어가 먼저 듣는다). 퍼블 뷰어는 진입이 비동기라 끝나기를 기다린다.
    var v = REVIEW && window.__lsReview;
    var idle = v && typeof v.idle === 'function' ? v.idle() : null;
    Promise.resolve(idle).then(fn, fn);
  }
  function twoFrames(fn) { requestAnimationFrame(function () { requestAnimationFrame(fn); }); }

  // ---------- 수신 ----------
  function posInt(v) {
    if (typeof v === 'number') return Number.isInteger(v) && v > 0 && v < 1e7 ? v : null;
    if (typeof v === 'string' && /^[1-9][0-9]{0,6}$/.test(v)) return Number(v);
    return null;
  }
  window.addEventListener('message', function (e) {
    if (e.origin !== APP || e.source !== window.parent) return;
    var d = e.data;
    if (!d || typeof d !== 'object' || d.nonce !== NONCE || typeof d.type !== 'string') return;
    if (d.type === 'ls:comment-mode') {
      if (typeof d.on !== 'boolean') return;
      commentOn = d.on; // 가드들이 누를 때마다 이 값을 본다 — 바꾼 순간 적용된다
      send({ type: 'ls:comment-mode-ack', on: commentOn });
    } else if (d.type === 'ls:watch') {
      var list = d.elements;
      if (typeof d.screenId !== 'string' || d.screenId.length > 200 || !SCREEN_ID.test(d.screenId) || !Array.isArray(list) || list.length > MAX) return;
      var next = [];
      for (var i = 0; i < list.length; i += 1) {
        var w = list[i];
        var n = w && typeof w === 'object' ? posInt(w.n) : null;
        if (!n || !(w.fp === undefined || w.fp === null || (typeof w.fp === 'string' && /^[0-9a-f]{8}$/.test(w.fp)))) return;
        next.push({ n: n, fp: w.fp || null });
      }
      watched = next;
      watchedScreen = d.screenId;
      sendElements();
    } else if (d.type === 'ls:goto') {
      if (d.element === undefined || d.element === null || typeof d.screenId !== 'string') return;
      var target = posInt(d.element);
      if (!target) return;
      afterViewer(function () { twoFrames(function () { reveal(target); }); });
    }
  });

  try {
    Object.defineProperty(window, '__lsAnchorAgent', {
      value: Object.freeze({
        on: function () { return commentOn; },
        claims: claims,
        press: press
      })
    });
  } catch (e) { return; }
  if (REVIEW) {
    // 바깥 틀에는 가드가 없다 — 배지 누름만 여기서 막는다(화면 페이지 안은 각 페이지의 가드가 막는다)
    ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu', 'touchend'].forEach(function (t) {
      window.addEventListener(t, function (e) {
        if (!e.isTrusted || !commentOn || !claims(e, window)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.type === 'pointerdown' && e.isPrimary !== false && (e.button === 0 || e.button === -1 || e.pointerType === 'touch')) press(e, window);
      }, { capture: true, passive: false });
    });
  }

  // ---------- ls:elements를 다시 보낼 때: 스크롤·크기 변화·상태 전환(문서 변화) ----------
  window.addEventListener('scroll', schedule, true);
  window.addEventListener('resize', schedule);
  var watchDoc = function (doc) {
    if (!doc || !doc.documentElement || doc.__lsAnchorWatched) return;
    try { Object.defineProperty(doc, '__lsAnchorWatched', { value: true }); } catch (e) { return; }
    var w = doc.defaultView;
    doc.addEventListener('scroll', schedule, true);
    if (w && w !== window) w.addEventListener('resize', schedule);
    try { new w.MutationObserver(schedule).observe(doc.documentElement, { attributes: true, childList: true, subtree: true }); } catch (e) { /* 없음 */ }
    try { new w.ResizeObserver(schedule).observe(doc.documentElement); } catch (e) { /* 없음 */ }
  };
  watchDoc(document);
  if (REVIEW) {
    [].forEach.call(document.querySelectorAll('iframe.lsr-frame'), function (f) {
      f.addEventListener('load', function () { watchDoc(frameDoc(f)); schedule(); });
      watchDoc(frameDoc(f));
    });
  }

  // 지원 알림(ls:location과 따로 — 기존 뷰어의 메시지는 바꾸지 않는다)
  send({ type: 'ls:elements', elementScheme: SCHEME, elements: [] });
}

const GUARD_OPEN = '<script data-spec-only data-ls-anchor="guard">';
const AGENT_OPEN = '<script data-spec-only data-ls-anchor="agent">';

function guardScript() {
  return `${GUARD_OPEN}(${guard.toString()})();</script>`;
}
/** kind: 'spec'(기획서 — 이 문서 안의 화면 article) | 'review'(퍼블 리뷰 문서 — 화면 페이지 iframe). */
function agentScript(kind) {
  if (kind !== 'spec' && kind !== 'review') throw new Error(`agentScript: kind는 spec 또는 review — ${kind}`);
  return `${AGENT_OPEN}(${agent.toString()})(${JSON.stringify(kind)});</script>`;
}
/** 위 두 스크립트를 걷어낸다(정확히 이 모양만). */
function stripScripts(html) {
  return html.split(guardScript()).join('').split(agentScript('spec')).join('').split(agentScript('review')).join('');
}

module.exports = { guard, agent, guardScript, agentScript, stripScripts };
