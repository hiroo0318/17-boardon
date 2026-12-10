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
      if (w.closest('#board') || w.hasAttribute('data-live')) return; // 보드·실데이터 연결 화면은 각 화면 JS가 맡는다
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

  /* 비밀번호 변경은 shell.js, AI 창은 ai-panel.js(실데이터) */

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
