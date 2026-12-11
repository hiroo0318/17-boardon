/* 공통 동작 — 메뉴 영역 탭, 패널·모달 열고 닫기, 펼치기, 알림 */
(function () {
  var scrim = null;
  var lastFocus = null;

  function ensureScrim() {
    if (scrim) return scrim;
    scrim = document.createElement('div');
    scrim.className = 'scrim';
    scrim.hidden = true;
    scrim.addEventListener('click', function () {
      var open = document.querySelector('.panel:not([hidden]), .modal:not([hidden])');
      if (open) close(open.id);
    });
    document.body.appendChild(scrim);
    return scrim;
  }

  function open(id) {
    var el = document.getElementById(id);
    if (!el) return;
    lastFocus = document.activeElement;
    ensureScrim().hidden = false;
    el.hidden = false;
    var shown = document.getElementById('uiToast'); if (shown) shown.hidden = true; // CHG v1.3.0: 떠 있던 알림이 패널 아래쪽 버튼을 가리지 않게
    /* CHG v1.3.0: [autofocus] 칸이 있으면 그 칸부터 — 전에는 문서 순서상 앞에 있는 닫기 버튼에 초점이 갔음 */
    var first = el.querySelector('[autofocus]') || el.querySelector('input:not([type="checkbox"]), select, textarea, button');
    if (first) first.focus();
  }

  function close(id) {
    var el = document.getElementById(id);
    if (!el) return;
    el.hidden = true;
    if (!document.querySelector('.panel:not([hidden]), .modal:not([hidden])') && scrim) scrim.hidden = true;
    if (lastFocus && lastFocus.focus && document.contains(lastFocus)) lastFocus.focus();
  }

  var toastTimer = null;
  /* CHG v1.3.0: action({ label, run })을 주면 알림 안에 실행 버튼을 두고 6초 동안 보인다(예: 되돌리기) */
  function toast(msg, action) {
    var t = document.getElementById('uiToast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'uiToast'; t.className = 'toast'; t.setAttribute('role', 'status');
      document.body.appendChild(t);
    }
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    if (action && action.label && typeof action.run === 'function') {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'toast__act'; b.textContent = action.label;
      b.addEventListener('click', function () { clearTimeout(toastTimer); t.hidden = true; action.run(); });
      t.appendChild(b);
    }
    toastTimer = setTimeout(function () { t.hidden = true; }, action ? 6000 : 2200);
  }

  /* 펼치기: [data-expand="대상 id"] 버튼이 대상의 hidden을 바꾼다 */
  function setExpanded(btn, on) {
    var id = btn.getAttribute('data-expand');
    var body = document.getElementById(id);
    if (!body) return;
    body.hidden = !on;
    document.querySelectorAll('[data-expand="' + id + '"]').forEach(function (b) {
      b.setAttribute('aria-expanded', String(on));
      if (b.classList.contains('expander__toggle')) b.textContent = on ? '▾' : '▸';
    });
  }
  function expandAll(scope, on) {
    var root = scope || document;
    root.querySelectorAll('.expander__toggle[data-expand]').forEach(function (b) {
      if (b.closest('[hidden]')) return; // 필터로 숨긴 항목은 건드리지 않는다
      setExpanded(b, on);
    });
  }

  /* 메뉴 영역 탭 — 지금 화면의 영역을 기억하고, 다른 영역을 보는 중이면 '돌아가기'를 보인다 */
  function initGnb() {
    var gnb = document.querySelector('.gnb');
    if (!gnb) return;
    var home = gnb.getAttribute('data-area');
    var back = gnb.querySelector('.gnb__back');
    function pick(area) {
      gnb.querySelectorAll('.gnb__area').forEach(function (t) { t.setAttribute('aria-selected', String(t.getAttribute('data-area') === area)); });
      gnb.querySelectorAll('.gnb__menu').forEach(function (m) { m.hidden = m.getAttribute('data-area') !== area; });
      if (back) back.hidden = area === home;
    }
    gnb.addEventListener('click', function (e) {
      /* CHG v1.1.0: 좁은 폭에서 왼쪽 메뉴를 상단 바와 접는 메뉴로 바꿈 */
      var tg = e.target.closest('.gnb__toggle');
      if (tg) {
        var open = !gnb.classList.contains('is-open');
        gnb.classList.toggle('is-open', open);
        tg.setAttribute('aria-expanded', String(open));
        tg.textContent = open ? '닫기' : '메뉴';
        return;
      }
      var t = e.target.closest('.gnb__area');
      if (t) { pick(t.getAttribute('data-area')); return; }
      if (e.target.closest('.gnb__back')) pick(home);
    });
    /* CHG v1.3.0: 영역 탭이 없어져 메뉴 묶음(설정 포함)을 모두 보인다 — 영역 탭이 있을 때만 다른 영역 메뉴를 숨김 */
    if (gnb.querySelector('.gnb__area')) pick(home);
  }

  document.addEventListener('click', function (e) {
    var o = e.target.closest('[data-ui-open]');
    if (o) { e.preventDefault(); open(o.getAttribute('data-ui-open')); return; }
    var c = e.target.closest('[data-ui-close]');
    if (c) { e.preventDefault(); close(c.getAttribute('data-ui-close')); return; }
    var x = e.target.closest('[data-expand]');
    if (x) { setExpanded(x, x.getAttribute('aria-expanded') !== 'true'); return; }
    var all = e.target.closest('[data-expand-all]');
    if (all) {
      var scope = all.getAttribute('data-expand-scope') ? document.querySelector(all.getAttribute('data-expand-scope')) : document;
      expandAll(scope, all.getAttribute('data-expand-all') === 'open');
    }
    /* DEMO: 화면 안 '#' 링크는 이동하지 않는다 | 교체: 실제 링크 주소로 바꾼다 */
    var a = e.target.closest('a[href="#"]');
    if (a) e.preventDefault();
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    var openEl = document.querySelector('.panel:not([hidden]), .modal:not([hidden])');
    if (openEl && !e.target.isContentEditable) close(openEl.id);
  });

  document.addEventListener('DOMContentLoaded', initGnb);

  /* CHG v1.3.0: 위클리 주 이동을 내 업무와 같게 — ‹ ›는 한 주씩, « »는 4주씩, 이번 주가 아니면 이번 주로 버튼(다음 주로는 이번 주까지) */
  /* 지난 주는 정리된 그대로 읽기만(확정·수정 버튼 숨김). 주 이름은 그 주 목요일이 속한 달의 몇째 주 */
  function initWeekNav() {
    var TODAY = new Date(2026, 10, 24); // DEMO: 오늘을 11/24로 고정 | 교체: 서버 기준 오늘 날짜
    function md(d) { return (d.getMonth() + 1) + '/' + d.getDate(); }
    function weekLabel(off) {
      var mon = new Date(TODAY); mon.setDate(mon.getDate() - (mon.getDay() + 6) % 7 + off * 7);
      var sun = new Date(mon); sun.setDate(mon.getDate() + 6);
      var thu = new Date(mon); thu.setDate(mon.getDate() + 3);
      return (thu.getMonth() + 1) + '월 ' + Math.ceil(thu.getDate() / 7) + '주차 (' + md(mon) + '~' + md(sun) + ')';
    }
    Array.prototype.slice.call(document.querySelectorAll('.week')).forEach(function (w) {
      if (w.closest('#board')) return; // 보드는 board.js가 맡는다
      var label = w.querySelector('.week__label'), btn = {};
      if (!label || !w.querySelector('[data-wk]')) return;
      Array.prototype.slice.call(w.querySelectorAll('[data-wk]')).forEach(function (b) { btn[b.getAttribute('data-wk')] = b; });
      var off = 0;
      var note = document.createElement('span');
      note.className = 'chip chip--empty week__past'; note.textContent = '지난 주 · 읽기만'; note.hidden = true;
      w.appendChild(note);
      function go(to, quiet) {
        off = Math.min(0, to);
        var past = off < 0;
        label.textContent = weekLabel(off);
        document.body.classList.toggle('is-past-week', past);
        note.hidden = !past;
        btn['1'].disabled = !past; btn['4'].disabled = !past;
        btn['0'].hidden = !past;
        if (past && !quiet) toast('지난 주 위클리예요 — 정리된 그대로 읽기만 해요'); // DEMO: 내용은 이번 주 예시 그대로 | 교체: 그 주 확정본 조회
      }
      Object.keys(btn).forEach(function (k) {
        btn[k].addEventListener('click', function () { go(k === '0' ? 0 : off + Number(k)); });
      });
      go(0, true);
    });
  }
  document.addEventListener('DOMContentLoaded', initWeekNav);

  /* CHG v1.2.0: 이름 영역의 로그아웃 위에 비밀번호 변경 링크와 변경 모달 추가 */
  function initPw() {
    var save = document.getElementById('pwSave');
    if (!save) return;
    var f = function (id) { return document.getElementById(id); };
    function err(id, msg) { var e = f(id); if (msg) e.textContent = msg; e.hidden = !msg; }
    f('pwChangeOpen').addEventListener('click', function () {
      ['pwCur', 'pwNew', 'pwNew2'].forEach(function (id) { f(id).value = ''; });
      ['pwCurErr', 'pwNewErr', 'pwNew2Err'].forEach(function (id) { f(id).hidden = true; });
    });
    save.addEventListener('click', function () {
      var cur = f('pwCur').value, nw = f('pwNew').value, nw2 = f('pwNew2').value;
      err('pwCurErr', !cur ? '현재 비밀번호를 적어 주세요.' : (cur.length < 4 ? '현재 비밀번호가 맞지 않아요.' : '')); // DEMO: 4자 미만이면 맞지 않는 것으로 본다 | 교체: 서버에서 현재 비밀번호 확인
      err('pwNewErr', nw.length < 8 ? '8자 이상으로 적어 주세요.' : '');
      err('pwNew2Err', nw2 !== nw ? '새 비밀번호와 같게 적어 주세요.' : '');
      if (!f('pwCurErr').hidden || !f('pwNewErr').hidden || !f('pwNew2Err').hidden) return;
      close('pwModal'); toast('비밀번호를 바꿨어요'); // DEMO: 저장하지 않는다 | 교체: 비밀번호 변경 API(로그인 상태·다른 기기 로그인은 그대로)
    });
  }
  document.addEventListener('DOMContentLoaded', initPw);

  /* CHG v1.2.0: 모든 화면 왼쪽 메뉴 아래에 AI 창 열기 버튼 추가(오른쪽에 붙는 채팅 창, PC만) */
  function initAiPanel() {
    var p = document.getElementById('aiPanel'), tg = document.getElementById('aiToggle');
    if (!p || !tg) return;
    var KEY = 'boardon.aiPanel', log = document.getElementById('aiLog'), first = log.innerHTML;
    var navEntry = window.performance && performance.getEntriesByType ? performance.getEntriesByType('navigation')[0] : null;
    if (navEntry && navEntry.type === 'reload') sessionStorage.removeItem(KEY); // 새로 고치면 대화가 사라진다
    function store() { sessionStorage.setItem(KEY, JSON.stringify({ open: !p.hidden, log: log.innerHTML })); } // DEMO: 브라우저 세션에만 둔다 | 교체: 화면 이동에도 유지되는 창(SPA 셸 등) — 대화는 저장하지 않음
    function set(open) {
      p.hidden = !open;
      document.body.classList.toggle('has-aip', open);
      tg.setAttribute('aria-expanded', String(open));
    }
    function end() { set(false); log.innerHTML = first; sessionStorage.removeItem(KEY); }
    var saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch (e) { saved = null; }
    if (saved && saved.open) { log.innerHTML = saved.log || first; set(true); log.scrollTop = log.scrollHeight; }
    tg.addEventListener('click', function () { if (p.hidden) { set(true); store(); log.scrollTop = log.scrollHeight; } else end(); });
    document.getElementById('aiClose').addEventListener('click', end);
    document.querySelectorAll('.gnb__logout').forEach(function (a) { a.addEventListener('click', function () { sessionStorage.removeItem(KEY); }); });
    document.getElementById('aiForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var inp = document.getElementById('aiInput'), text = inp.value.trim();
      if (!text) return;
      function bubble(who, msg, me) {
        var d = document.createElement('div'); d.className = 'aip__msg' + (me ? ' aip__msg--me' : '');
        var w = document.createElement('span'); w.className = 'aip__who'; w.textContent = who;
        var t = document.createElement('p'); t.textContent = msg;
        d.appendChild(w); d.appendChild(t); log.appendChild(d);
      }
      bubble('나', text, true); inp.value = ''; log.scrollTop = log.scrollHeight; store();
      setTimeout(function () {
        bubble('AI', '한 일 1건으로 정리해 올렸어요.');
        var r = document.createElement('div'); r.className = 'aip__done';
        r.innerHTML = '<span class="chip chip--ok">올림 · 한 일 1건</span><a href="board.html">보드에서 보기</a>';
        log.appendChild(r); log.scrollTop = log.scrollHeight; store();
      }, 800); // DEMO: 0.8초 뒤 고정 답변 | 교체: 내 PC 연결 프로그램 → CLI(본인 계정) 응답, 보드온 MCP로 카드 등록
    });
    /* CHG v1.3.0: 연결 프로그램이 없거나 꺼져 있으면 AI 창 안에 켜기·Mac/Windows 받기 버튼과 설치·설정 방법 링크를 보임 */
    function setup(on) {
      var which = on === true ? 'off' : on; // 'off' 꺼짐 · 'old' 낮은 버전 · false 대화
      document.getElementById('aiSetup').hidden = which !== 'off';
      /* CHG v1.4.0: 연결 프로그램이 최신 버전이 아니면 AI 창 입력을 막고 업데이트 순서와 Mac '열지 않음' 안내를 보임 */
      document.getElementById('aiUpdate').hidden = which !== 'old';
      log.hidden = !!which; document.getElementById('aiForm').hidden = !!which;
    }
    if (/[?&]ai=old\b/.test(location.search)) { set(true); setup('old'); } // DEMO: 주소에 ?ai=old를 붙이면 연결 프로그램 버전이 낮은 모습 | 교체: 연결 프로그램 버전을 최소 버전과 비교
    if (/[?&]ai=off\b/.test(location.search)) { set(true); setup(true); } // DEMO: 주소에 ?ai=off를 붙이면 연결 프로그램이 꺼진 모습, 평소에는 연결된 것으로 연다 | 교체: 연결 프로그램 상태를 확인해 대화 또는 켜기·받기 안내
    window.aiPanel = function (name) { set(true); setup(name === 'setup' ? 'off' : name === 'update' ? 'old' : false); };
  }
  document.addEventListener('DOMContentLoaded', initAiPanel);

  /* CHG v1.3.0: 연결 프로그램 켜기·Mac/Windows 받기 — AI 창 안내와 AI 가져오기 화면에서 같은 버튼 */
  document.addEventListener('click', function (e) {
    var on = e.target.closest('[data-ai-on]'), get = e.target.closest('[data-ai-get]');
    if (!on && !get) return;
    var box = (on || get).closest('.ai-conn'), msg = box && box.querySelector('[data-ai-msg]');
    if (get) { toast(get.getAttribute('data-ai-get') + '용 연결 프로그램을 받아요'); return; } // DEMO: 받지 않고 알림만 | 교체: 운영체제별 설치 파일 내려받기
    on.disabled = true;
    if (msg) msg.textContent = '연결 프로그램을 켜는 중이에요…';
    setTimeout(function () {
      on.disabled = false;
      if (msg) msg.textContent = '16초 안에 연결되지 않았어요. 연결 프로그램이 설치돼 있지 않다면 Mac용 또는 Windows용을 받아 설치해 주세요.';
    }, 16000); // DEMO: 늘 연결되지 않은 것으로 본다 | 교체: 설치된 연결 프로그램을 켜고 16초 안에 연결되면 대화로, 아니면 받기 안내
  });

  window.UI ={ open: open, close: close, toast: toast, expandAll: expandAll, setExpanded: setExpanded };
})();
