/*
 * 리뷰 문서 뷰어의 순수 함수(브라우저 없이 node:test로 검증한다).
 * 같은 파일이 리뷰 문서 안에 그대로 들어가 `window.LSReviewLogic`이 된다 — DOM·전역에 의존하지 않는다.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LSReviewLogic = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SCREEN_ID_RE = /^[A-Za-z0-9]+-[A-Za-z0-9]+-\d{2,}-00$/;
  var VERBS = {
    show: ['selector'],
    hide: ['selector'],
    addClass: ['selector', 'class'],
    removeClass: ['selector', 'class'],
    setValue: ['selector', 'value'],
    click: ['selector'],
    call: ['expr']
  };

  /** 딥링크(§4-3): `#pageId` 또는 `#pageId:state`. 형식이 아니면 null. */
  function parseHash(hash) {
    var text = String(hash || '').replace(/^#/, '');
    try {
      text = decodeURIComponent(text);
    } catch (e) {
      return null;
    }
    if (!text) return null;
    var at = text.indexOf(':');
    var screenId = at === -1 ? text : text.slice(0, at);
    var state = at === -1 ? null : text.slice(at + 1);
    if (!SCREEN_ID_RE.test(screenId)) return null;
    if (state === '') state = null;
    return { screenId: screenId, state: state };
  }

  /**
   * 페이지 안 링크(`a[href]`) → **채널 기준 정규화 전체 경로**(§4-8 퍼센트 인코딩, 검증기 refs.targetOf와 같은 규칙).
   * fromFile = 링크가 있는 페이지 파일(채널 기준). 외부·`#`·`javascript:`·`//`·빈 값 → null(기본 동작).
   * `#`·`?` 뒤를 뗀 경로 부분만 한 번 디코딩하고 fromFile의 디렉터리 기준으로 풀어 `.`/`..`을 정규화한다.
   * 잘못된 퍼센트 인코딩·채널 밖 이탈(`..`이 루트를 넘음)·절대 경로 → { error: true }.
   * pub-build 테스트가 refs.targetOf와의 일치를 교차 확인한다.
   */
  function pageFileOf(href, fromFile) {
    var value = String(href == null ? '' : href).trim();
    if (value === '' || /^(#|javascript:|[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) return null;
    var bare = value.split('#')[0].split('?')[0];
    if (bare === '') return null;
    var decoded;
    try {
      decoded = decodeURIComponent(bare);
    } catch (e) {
      return { error: true };
    }
    if (decoded.charAt(0) === '/') return { error: true };
    var from = String(fromFile || '');
    var parts = from.indexOf('/') === -1 ? [] : from.slice(0, from.lastIndexOf('/')).split('/');
    var segments = decoded.split('/');
    for (var i = 0; i < segments.length; i += 1) {
      var seg = segments[i];
      if (seg === '..') {
        if (!parts.length) return { error: true };
        parts.pop();
      } else if (seg !== '.' && !(seg === '' && i < segments.length - 1)) {
        parts.push(seg);
      }
    }
    return parts.join('/');
  }

  function formatHash(screenId, state) {
    return '#' + screenId + (state ? ':' + state : '');
  }

  var CALL_FORM_ERROR = 'call은 `함수경로(단순 값 인자, …)` 형태만 받는다(문자열·숫자·true·false·null) — 플랫폼은 문자열을 실행하지 않는다';

  /** `call` 한 줄의 나머지(§4-5 "직접 호출 형태만") → { path, params } | null(형태 위반). pub-common parseCall과 같은 규칙(ES5 사본). */
  function parseCall(rest) {
    var m = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/.exec(rest);
    if (!m) return null;
    var path = m[0].split('.');
    var i = m[0].length;
    function ws() { while (i < rest.length && /\s/.test(rest.charAt(i))) i += 1; }
    ws();
    if (rest.charAt(i) !== '(') return null;
    i += 1;
    var params = [];
    ws();
    if (rest.charAt(i) === ')') i += 1;
    else {
      for (;;) {
        ws();
        var c = rest.charAt(i);
        var value;
        if (c === '"' || c === "'") {
          var j = i + 1;
          var str = '';
          for (;;) {
            if (j >= rest.length) return null;
            var ch = rest.charAt(j);
            if (ch === '\\') {
              var nx = rest.charAt(j + 1);
              if (nx === '"' || nx === "'" || nx === '\\') { str += nx; j += 2; continue; }
              return null;
            }
            if (ch === c) break;
            str += ch;
            j += 1;
          }
          value = str;
          i = j + 1;
        } else {
          var nm = /^-?\d+(?:\.\d+)?|^(?:true|false|null)(?![\w$])/.exec(rest.slice(i));
          if (!nm) return null;
          var t = nm[0];
          value = t === 'true' ? true : t === 'false' ? false : t === 'null' ? null : Number(t);
          i += t.length;
        }
        params.push(value);
        ws();
        if (rest.charAt(i) === ',') { i += 1; continue; }
        if (rest.charAt(i) === ')') { i += 1; break; }
        return null;
      }
    }
    if (rest.slice(i).trim() !== '') return null;
    return { path: path, params: params };
  }

  /** `map.yml` 시나리오 한 줄(§4-5 어휘) → { verb, args[, call] } | { error }. pub-common parseScenarioLine과 같은 규칙. */
  function parseScenarioLine(line) {
    if (typeof line !== 'string' || line.trim() === '') return { error: '빈 줄' };
    var text = line.trim();
    var verb = text.split(/\s+/)[0];
    if (!Object.prototype.hasOwnProperty.call(VERBS, verb)) return { error: '어휘 밖의 동작 `' + verb + '`' };
    var rest = text.slice(verb.length).trim();
    if (verb === 'call') {
      var call = rest === '' ? null : parseCall(rest);
      return call ? { verb: verb, args: [rest], call: call } : { error: CALL_FORM_ERROR };
    }
    var args = [];
    var re = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(\S+)/g;
    var m;
    while ((m = re.exec(rest))) args.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
    if (args.length !== VERBS[verb].length) return { error: verb + '는 인자 ' + VERBS[verb].length + '개를 받는다' };
    return { verb: verb, args: args };
  }

  function stateTokens(raw) {
    if (raw === null || raw === undefined) return null;
    return String(raw).split(/\s+/).filter(function (t) { return t !== ''; });
  }

  /**
   * 디스크립션 필터(§4A-5). item = { state: "a b" | null, overlay: id | null }, current = { state|null, overlayId|null }.
   * 태그 없음 = 공통, state 목록에 현재 상태(기본이면 `default`)가 있으면 표시.
   * overlay 항목은 상태 태그가 없으므로(§4A-5 — 오버레이는 페이지 단위라 모든 상태에서 보인다) 항상 표시하고,
   * 그 오버레이가 열려 있을 때만 배지를 그린다(badgeVisible). 항목 클릭이 오버레이를 연다 — template.html과 같다.
   */
  function itemVisible(item, current) {
    if (item.overlay) return true;
    var tokens = stateTokens(item.state);
    if (!tokens || tokens.length === 0) return true;
    return tokens.indexOf(current.state || 'default') !== -1;
  }

  /** 오버레이 항목의 배지는 그 오버레이가 열려 있을 때만(§4A-5). 그 외 항목은 배지 판정에 관여하지 않는다. */
  function badgeVisible(item, current) {
    return !item || !item.overlay || current.overlayId === item.overlay;
  }

  /**
   * `ls:goto`·딥링크·화면목록 공통 판정. data = { screens: { id: { states: [..], overlays: [..] } } }.
   * 반환 { ok: true } | { ok: false, reason: 'screen-not-found'|'state-not-found'|'overlay-not-found' }.
   * state 생략 = 기본 상태, 전달됐는데 없으면 오류(기본으로 떨어뜨리지 않는다).
   */
  function resolveGoto(data, target) {
    var screen = target && data.screens[target.screenId];
    if (!screen) return { ok: false, reason: 'screen-not-found' };
    if (target.state !== null && target.state !== undefined && screen.states.indexOf(target.state) === -1) {
      return { ok: false, reason: 'state-not-found' };
    }
    if (target.overlayId !== null && target.overlayId !== undefined && screen.overlays.indexOf(target.overlayId) === -1) {
      return { ok: false, reason: 'overlay-not-found' };
    }
    return { ok: true };
  }

  /**
   * 최초 로드 예외(§4A-5): 없는 화면이면 첫 화면, 없는 상태·오버레이면 그 화면 기본 상태로.
   * 반환 { target, reason|null } — reason이 있으면 토스트·ls:error를 낸 뒤 target으로 연다.
   */
  function initialTarget(data, order, requested) {
    if (!requested) return { target: { screenId: order[0], state: null, overlayId: null }, reason: null };
    var check = resolveGoto(data, requested);
    if (check.ok) return { target: requested, reason: null };
    if (check.reason === 'screen-not-found') return { target: { screenId: order[0], state: null, overlayId: null }, reason: check.reason };
    return { target: { screenId: requested.screenId, state: null, overlayId: null }, reason: check.reason };
  }

  /**
   * 다시 불러와야 하는가: 화면·상태가 바뀔 때만. 같은 자리에서 오버레이를 닫거나 바꾸는 것은 다시 불러오지 않는다 —
   * 대응표 `close`로 닫고 닫혔는지 확인하거나(needsClose), `close`가 없으면 사람에게 묻는다(§4A-5 "페이지가 연 오버레이·닫기·배지").
   */
  function needsReload(current, target) {
    if (!current) return true;
    if (current.screenId !== target.screenId) return true;
    if ((current.state || null) !== (target.state || null)) return true;
    return false;
  }

  /** 이동 전에 열린 오버레이를 닫아야 하는가: 같은 화면·상태 안에서 열린 오버레이가 있고 목표가 다른 오버레이(또는 없음)일 때. */
  function needsClose(current, target) {
    if (!current || !current.overlayId) return false;
    if (needsReload(current, target)) return false; // 화면·상태가 바뀌면 어차피 다시 불러온다
    return current.overlayId !== (target.overlayId || null);
  }

  /** 오버레이 닫힘 확인 제한 시간(ms)과 확인 주기(ms) — `close` 실행 뒤 이 안에 실제로 닫히지 않으면 오버레이 상태를 유지하고 이동을 중단한다. */
  var CLOSE_TIMEOUT_MS = 1500;
  var CLOSE_POLL_MS = 40;
  /** 열림/닫힘 전환 중 판정 보류의 최대 연속 재확인 횟수(× 60ms) — 끝나지 않는 전환·애니메이션이 판정을 영원히 막지 않게 한다. */
  var TRANSITION_HOLD_MAX = 25;

  /**
   * 오버레이 표시 판정(§4A-5). list = [{ id, visual }], visual ∈ 'open' | 'closed' | 'transitioning'
   * (페이지 DOM에서 display·visibility·투명도·hidden 속성과 전환 진행 여부로 정한다 — 뷰어가 계산해 넘긴다).
   * 반환 { state: 'none' | 'open' | 'ambiguous' | 'hold', open: [id…] } —
   * 전환 중인 것이 하나라도 있으면 'hold'(판정 보류, 전환이 끝난 뒤 다시 판정), 열린 것이 둘 이상이면 'ambiguous'.
   */
  function overlayStates(list) {
    var open = [];
    var holding = false;
    (list || []).forEach(function (o) {
      if (o.visual === 'transitioning') holding = true;
      else if (o.visual === 'open') open.push(o.id);
    });
    if (holding) return { state: 'hold', open: open };
    if (open.length === 0) return { state: 'none', open: [] };
    if (open.length === 1) return { state: 'open', open: open };
    return { state: 'ambiguous', open: open };
  }

  /** `ls:location` 마커의 hiddenReason(§4-11): 보이면 null, 열린 오버레이에 가려졌으면 'covered-by-overlay', 스크롤 영역 밖이면 'clipped'. */
  function hiddenReason(visible, covered) {
    if (covered) return 'covered-by-overlay';
    return visible ? null : 'clipped';
  }

  /**
   * 히스토리 표 최신순(§4A-5 H-01, 2026-10-14) — 표시 정렬만 한다(원본 행 순서·내보내기·지문·CHANGELOG는 그대로).
   * rows = [{ version, date }](원래 순서, 셀 텍스트). 반환 = 보여 줄 순서의 원래 행 번호 목록.
   * 버전 내림차순 → 같은 버전은 일자 내림차순 → (둘 다 같으면 원래 순서의 뒤쪽 행 먼저). 버전을 읽을 수 없는 행(`{{VERSION}}`·빈 칸 등)은
   * 원래 순서를 뒤집어 맨 아래에 둔다. 읽을 수 있는 버전 = 숫자 마디(`1.2.0`, `v1.1`, `0.7`) — 마디 수가 다르면 빈 마디는 0.
   * 일자 = `YYYY-MM-DD`류(구분 문자 자유). 일자를 읽을 수 없는 행은 같은 버전 안에서 가장 아래.
   */
  function parseVersion(text) {
    var m = /(\d+(?:\.\d+)*)/.exec(String(text === null || text === undefined ? '' : text));
    return m ? m[1].split('.').map(Number) : null;
  }
  function parseDate(text) {
    var m = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/.exec(String(text === null || text === undefined ? '' : text));
    return m ? Number(m[1]) * 10000 + Number(m[2]) * 100 + Number(m[3]) : null;
  }
  function compareVersions(a, b) {
    var n = Math.max(a.length, b.length);
    for (var i = 0; i < n; i += 1) {
      var d = (a[i] || 0) - (b[i] || 0);
      if (d) return d;
    }
    return 0;
  }
  function historyOrder(rows) {
    var readable = [];
    var unreadable = [];
    (rows || []).forEach(function (r, i) {
      var v = parseVersion(r && r.version);
      if (v) readable.push({ i: i, v: v, d: parseDate(r.date) });
      else unreadable.push(i);
    });
    readable.sort(function (x, y) {
      var c = compareVersions(y.v, x.v);
      if (c) return c;
      if (x.d !== y.d) return (y.d === null ? -1 : y.d) - (x.d === null ? -1 : x.d);
      return y.i - x.i;
    });
    return readable.map(function (r) { return r.i; }).concat(unreadable.reverse());
  }

  /** iframe 뷰포트 좌표 rect → 부모(리뷰 문서) 좌표. frame = iframe 콘텐츠 영역의 부모 좌표 left/top, scale(기본 1). */
  function toParentRect(rect, frame, scale) {
    var s = scale || 1;
    return {
      x: frame.left + rect.left * s,
      y: frame.top + rect.top * s,
      width: rect.width * s,
      height: rect.height * s
    };
  }

  /**
   * 배지 클리핑(§4A-5): rect가 모든 클립 영역(스크롤 컨테이너·iframe 뷰포트)과 넓이 있게 겹치면 보인다.
   * rect·clips는 같은 좌표계의 { left, top, right, bottom }.
   */
  function isVisible(rect, clips) {
    if (rect.right - rect.left <= 0 || rect.bottom - rect.top <= 0) return false;
    for (var i = 0; i < clips.length; i += 1) {
      var c = clips[i];
      var w = Math.min(rect.right, c.right) - Math.max(rect.left, c.left);
      var h = Math.min(rect.bottom, c.bottom) - Math.max(rect.top, c.top);
      if (w <= 0 || h <= 0) return false;
    }
    return true;
  }

  /** 검색: 질의를 공백으로 나눠 모두 포함하면 일치(대소문자 무시). */
  function matchesQuery(text, query) {
    var q = String(query || '').toLowerCase().trim();
    if (!q) return true;
    var hay = String(text || '').toLowerCase();
    return q.split(/\s+/).every(function (part) { return hay.indexOf(part) !== -1; });
  }

  /** `WxH` → { width, height } | null. */
  function parseViewport(text) {
    var m = /^(\d{2,4})x(\d{2,4})$/.exec(String(text || '').trim());
    return m ? { width: Number(m[1]), height: Number(m[2]) } : null;
  }

  return {
    SCREEN_ID_RE: SCREEN_ID_RE,
    parseHash: parseHash,
    formatHash: formatHash,
    pageFileOf: pageFileOf,
    parseScenarioLine: parseScenarioLine,
    parseCall: parseCall,
    stateTokens: stateTokens,
    itemVisible: itemVisible,
    badgeVisible: badgeVisible,
    resolveGoto: resolveGoto,
    initialTarget: initialTarget,
    needsReload: needsReload,
    needsClose: needsClose,
    overlayStates: overlayStates,
    hiddenReason: hiddenReason,
    historyOrder: historyOrder,
    parseVersion: parseVersion,
    parseDate: parseDate,
    CLOSE_TIMEOUT_MS: CLOSE_TIMEOUT_MS,
    CLOSE_POLL_MS: CLOSE_POLL_MS,
    TRANSITION_HOLD_MAX: TRANSITION_HOLD_MAX,
    toParentRect: toParentRect,
    isVisible: isVisible,
    matchesQuery: matchesQuery,
    parseViewport: parseViewport
  };
});
