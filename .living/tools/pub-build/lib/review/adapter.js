/*
 * preview 어댑터(§4-11). `window` 유사 객체를 주입받는 팩토리라 브라우저 없이 테스트한다.
 *   createAdapter({ location, addEventListener, parent: { postMessage } }, { goto, setMode })
 * - 쿼리 `ls_platform_origin`·`ls_nonce`가 둘 다 있고 origin이 올바를 때만 활성. 없으면 리스너도 송신도 없다(파일로 열어도 동작).
 * - 수신 메시지는 origin·source(= parent)·nonce를 모두 검증한다.
 * - ls:goto의 선택 필드 markerId(2026-10-22, §4-11): 양의 정수(숫자 또는 숫자 문자열)만 받는다 — 형식이 틀리면 메시지 전체를 무시한다.
 * - 송신 targetOrigin은 항상 플랫폼 origin이다(와일드카드 금지).
 * 같은 파일이 리뷰 문서 안에 들어가 `window.LSReviewAdapter`가 된다.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LSReviewAdapter = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ERROR_REASONS = ['screen-not-found', 'state-not-found', 'overlay-not-found'];
  var OVERLAY_STATES = ['none', 'open', 'ambiguous'];
  var HIDDEN_REASONS = ['clipped', 'covered-by-overlay'];

  /** ls:location의 overlayState: loc.overlayState가 올바르면 그 값, 없으면 overlayId 유무로(하위 호환). */
  function overlayStateOf(loc) {
    if (OVERLAY_STATES.indexOf(loc.overlayState) !== -1) return loc.overlayState;
    return loc.overlayId ? 'open' : 'none';
  }

  /** ls:goto markerId: 없으면 null, 올바르면 문자열 번호, 형식이 틀리면 false. */
  function markerIdOf(value) {
    if (value === undefined || value === null) return null;
    if (typeof value === 'number') return Number.isInteger(value) && value > 0 ? String(value) : false;
    if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value)) return value;
    return false;
  }

  function queryParam(search, name) {
    var text = String(search || '').replace(/^\?/, '');
    var parts = text ? text.split('&') : [];
    for (var i = 0; i < parts.length; i += 1) {
      var eq = parts[i].indexOf('=');
      var key = eq === -1 ? parts[i] : parts[i].slice(0, eq);
      var value = eq === -1 ? '' : parts[i].slice(eq + 1);
      try {
        if (decodeURIComponent(key) === name) return decodeURIComponent(value.replace(/\+/g, ' '));
      } catch (e) {
        return null;
      }
    }
    return null;
  }

  /** `scheme://host[:port]` 형태의 구체적인 origin만 받는다(`*`·`null`·경로 포함 거부). */
  function validOrigin(value) {
    return typeof value === 'string' && /^https?:\/\/[^\/\s?#*]+$/.test(value);
  }

  function finite(v) {
    return typeof v === 'number' && isFinite(v);
  }

  /**
   * 내용 영역 정보(§4-11 `ls:location` 추가 필드, 2026-10-05): { rect:{x,y,width,height}(리뷰 문서 창 안 좌표 — 마커 rect와 같은 기준),
   * scroll:{x,y}(페이지 스크롤 위치), size:{width,height}(내용 크기 — scroll 너비·높이, 보이는 크기보다 작지 않다) }. 모양이 틀리면 null.
   */
  function normalizeContent(c) {
    if (!c || typeof c !== 'object' || !c.rect || !c.scroll || !c.size) return null;
    var r = c.rect;
    if (!finite(r.x) || !finite(r.y) || !finite(r.width) || !finite(r.height) || r.width <= 0 || r.height <= 0) return null;
    if (!finite(c.scroll.x) || !finite(c.scroll.y) || !finite(c.size.width) || !finite(c.size.height) || c.size.width <= 0 || c.size.height <= 0) return null;
    return {
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
      scroll: { x: c.scroll.x, y: c.scroll.y },
      size: { width: c.size.width, height: c.size.height }
    };
  }

  /** 브라우저 안에서 활성 화면 페이지 iframe(`iframe[data-screen]`)의 내용 영역을 읽는다. DOM이 없으면(테스트의 유사 window) null. */
  function readContent(win, screenId) {
    try {
      var doc = win && win.document;
      if (!doc || !doc.querySelectorAll || typeof screenId !== 'string') return null;
      var frames = doc.querySelectorAll('iframe[data-screen]');
      var frame = null;
      for (var i = 0; i < frames.length; i += 1) if (frames[i].getAttribute('data-screen') === screenId) frame = frames[i];
      if (!frame) return null;
      var cdoc = frame.contentDocument;
      var el = cdoc && cdoc.documentElement;
      if (!el) return null;
      var box = frame.getBoundingClientRect();
      var cw = frame.contentWindow || {};
      return normalizeContent({
        rect: { x: Math.round(box.left), y: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) },
        scroll: { x: Math.round(cw.pageXOffset || el.scrollLeft || 0), y: Math.round(cw.pageYOffset || el.scrollTop || 0) },
        size: { width: Math.max(el.scrollWidth || 0, el.clientWidth || 0), height: Math.max(el.scrollHeight || 0, el.clientHeight || 0) }
      });
    } catch (e) {
      return null;
    }
  }

  function createAdapter(win, handlers) {
    var h = handlers || {};
    var location = (win && win.location) || {};
    var platformOrigin = queryParam(location.search, 'ls_platform_origin');
    var nonce = queryParam(location.search, 'ls_nonce');
    var active = validOrigin(platformOrigin) && typeof nonce === 'string' && nonce.length > 0;

    function post(message) {
      if (!active) return false;
      message.nonce = nonce;
      win.parent.postMessage(message, platformOrigin);
      return true;
    }

    function onMessage(event) {
      if (!event || event.origin !== platformOrigin) return;
      if (event.source !== win.parent) return;
      var data = event.data;
      if (!data || typeof data !== 'object' || data.nonce !== nonce) return;
      if (data.type === 'ls:goto') {
        if (typeof data.screenId !== 'string') return;
        var markerId = markerIdOf(data.markerId);
        if (markerId === false) return;
        var target = { screenId: data.screenId, state: data.state || null, overlayId: data.overlayId || null };
        if (markerId) target.markerId = markerId;
        if (h.goto) h.goto(target);
      } else if (data.type === 'ls:setMode') {
        if (typeof data.mode !== 'string') return;
        if (h.setMode) h.setMode(data.mode);
      }
    }

    if (active) win.addEventListener('message', onMessage);

    return {
      active: active,
      platformOrigin: active ? platformOrigin : null,
      /**
       * ls:location {nonce, screenId, state|null, overlayId|null, overlayState, markers:[{markerId, rect, visible, hiddenReason?}], content?}
       * content = 활성 화면 페이지의 내용 영역(rect·scroll·size) — `loc.content`가 있으면 그것을, 없으면 DOM에서 읽는다(읽지 못하면 필드 없음).
       */
      sendLocation: function (loc) {
        var message = {
          type: 'ls:location',
          screenId: loc.screenId,
          state: loc.state || null,
          overlayId: loc.overlayId || null,
          // 팝업 상태(§4-11, 2026-10-13): none | open | ambiguous — 여러 팝업이 동시에 보여 정할 수 없으면 ambiguous(overlayId는 null)
          overlayState: overlayStateOf(loc),
          markers: (loc.markers || []).map(function (m) {
            var out = { markerId: m.markerId, rect: m.rect, visible: !!m.visible };
            // 보이지 않는 마커는 목록에서 빼지 않고 이유를 싣는다(삭제로 해석되지 않게)
            if (!out.visible) out.hiddenReason = HIDDEN_REASONS.indexOf(m.hiddenReason) !== -1 ? m.hiddenReason : 'clipped';
            return out;
          })
        };
        var content = loc.content !== undefined ? normalizeContent(loc.content) : readContent(win, loc.screenId);
        if (content) message.content = content;
        return post(message);
      },
      /** ls:error {nonce, reason, screenId, state?, overlayId?} */
      sendError: function (reason, target) {
        if (ERROR_REASONS.indexOf(reason) === -1) return false;
        var message = { type: 'ls:error', reason: reason, screenId: (target && target.screenId) || null };
        if (target && target.state) message.state = target.state;
        if (target && target.overlayId) message.overlayId = target.overlayId;
        return post(message);
      }
    };
  }

  return { createAdapter: createAdapter, markerIdOf: markerIdOf, normalizeContent: normalizeContent, queryParam: queryParam, validOrigin: validOrigin, ERROR_REASONS: ERROR_REASONS, OVERLAY_STATES: OVERLAY_STATES, HIDDEN_REASONS: HIDDEN_REASONS };
});
