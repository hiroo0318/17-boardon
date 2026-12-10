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
    var first = el.querySelector('[autofocus], input:not([type="checkbox"]), select, textarea, button');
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
  function toast(msg) {
    var t = document.getElementById('uiToast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'uiToast'; t.className = 'toast'; t.setAttribute('role', 'status');
      document.body.appendChild(t);
    }
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2200);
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
    pick(home);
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

  /* 위클리 화면 주 이동 — 지난 주는 정리된 그대로 읽기만(확정·수정 버튼 숨김), 다음 주는 이번 주까지 */
  function initWeekNav() {
    Array.prototype.slice.call(document.querySelectorAll('.week')).forEach(function (w) {
      if (w.closest('#board') || w.hasAttribute('data-live')) return; // 보드·실데이터 연결 화면은 각 화면 JS가 맡는다
      var btns = w.querySelectorAll('button'), label = w.querySelector('.week__label');
      if (btns.length < 2 || !label) return;
      var cur = label.textContent, past = '11월 3주차 (11/16~11/22)';
      var note = document.createElement('span');
      note.className = 'chip chip--empty week__past'; note.textContent = '지난 주 · 읽기만'; note.hidden = true;
      w.appendChild(note);
      function go(isPast) {
        label.textContent = isPast ? past : cur;
        document.body.classList.toggle('is-past-week', isPast);
        note.hidden = !isPast;
        btns[0].disabled = isPast; btns[1].disabled = !isPast;
      }
      btns[0].addEventListener('click', function () { go(true); toast('지난 주 위클리예요 — 정리된 그대로 읽기만 해요'); }); // DEMO: 내용은 이번 주 예시 그대로 | 교체: 지난 주 확정본 조회
      btns[1].addEventListener('click', function () { go(false); });
      go(false);
    });
  }
  document.addEventListener('DOMContentLoaded', initWeekNav);

  /* 비밀번호 변경은 shell.js, AI 창은 ai-panel.js(실데이터) */

  window.UI ={ open: open, close: close, toast: toast, expandAll: expandAll, setExpanded: setExpanded };
})();
