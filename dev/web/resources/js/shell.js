/* 공통 껍데기 — 로그인 확인, 왼쪽 메뉴의 사용자·역할별 노출, 로그아웃 (02 ① 메뉴 규칙) */
(function () {
  var KPI_PAGE = { member: 'kpi-personal.html', team_lead: 'kpi-team.html', division_head: 'kpi-division.html',
                   ceo: 'kpi-company.html', admin: 'kpi-company.html' };
  /* 위클리는 메뉴 하나 — 역할의 기본 범위로 들어가고, 화면 위 범위 탭으로 옮긴다(퍼블 1.3.0) */
  var WEEKLY_PAGE = { member: 'my-weekly.html', team_lead: 'team-weekly.html', division_head: 'division-weekly.html',
                      ceo: 'company.html', admin: 'my-weekly.html' };
  var WEEKLY = ['my-weekly.html', 'team-weekly.html', 'division-weekly.html', 'company.html'];

  var me = Boardon.requireLogin();
  /* 권한 없는 화면을 주소로 직접 열면 첫 화면으로(메뉴 숨김과 같은 규칙) */
  var PAGE_ROLES = { 'structure.html': ['member', 'team_lead', 'admin'], 'accounts.html': ['admin'] };
  var here = location.pathname.split('/').pop();
  if (me && PAGE_ROLES[here] && PAGE_ROLES[here].indexOf(me.role) < 0) { location.replace(Boardon.firstPage(me.role)); me = null; }
  window.BoardonMe = me;

  document.addEventListener('DOMContentLoaded', function () {
    if (!me) return;
    var who = document.querySelector('.gnb__who');
    if (who) { who.querySelector('b').textContent = me.name; who.querySelector('span').textContent = me.org_name || '관리자'; }
    var av = document.querySelector('.gnb__avatar');
    if (av) av.textContent = (me.name || '?').charAt(0);
    var out = document.querySelector('.gnb__logout');
    if (out) out.addEventListener('click', function (e) { e.preventDefault(); Boardon.logout(); });
    addPasswordChange();

    document.querySelectorAll('.gnb__link').forEach(function (a) {
      var href = a.getAttribute('href');
      if (/^kpi-/.test(href)) a.setAttribute('href', KPI_PAGE[me.role]);          // 'KPI · 과제'는 본인 KPI로
      if (href === 'structure.html' && ['member', 'team_lead', 'admin'].indexOf(me.role) < 0) a.hidden = true;
      if (href === 'accounts.html' && me.role !== 'admin') a.hidden = true;
      if (WEEKLY.indexOf(href) >= 0 && a.closest('.gnb')) {                     // 위클리 메뉴 → 역할의 기본 범위
        if (WEEKLY.indexOf(location.pathname.split('/').pop()) >= 0) a.setAttribute('aria-current', 'page');
        a.setAttribute('href', WEEKLY_PAGE[me.role]);
      }
    });
    /* 설정 묶음 — 보일 메뉴가 없으면(본부장·대표) 묶음째 숨김 */
    document.querySelectorAll('.gnb__menu--set').forEach(function (m) {
      m.hidden = !m.querySelector('.gnb__link:not([hidden])');
    });
    var logo = document.querySelector('.gnb__logo');
    if (logo) logo.setAttribute('href', Boardon.firstPage(me.role));
  });

  /* 비밀번호 변경 — 퍼블 1.2.0의 이름 영역 링크·모달(#pwModal)에 연결(2026-12-10 노완순 결정: 본인 변경만, 8자 이상, 로그인 유지) */
  function addPasswordChange() {
    var f = function (id) { return document.getElementById(id); };
    var open = f('pwChangeOpen'), save = f('pwSave');
    if (!open || !save) return;
    var ids = ['pwCur', 'pwNew', 'pwNew2'];
    function err(id, msg) {
      var i = f(id), e = f(id + 'Err');
      e.textContent = msg || ''; e.hidden = !msg;
      if (msg) i.setAttribute('aria-invalid', 'true'); else i.removeAttribute('aria-invalid');
    }
    ids.forEach(function (id) { f(id).addEventListener('input', function () { err(id); }); });
    open.addEventListener('click', function () { ids.forEach(function (id) { f(id).value = ''; err(id); }); });
    async function submit() {
      var cur = f('pwCur').value, nw = f('pwNew').value, nw2 = f('pwNew2').value, ok = true;
      ids.forEach(function (id) { err(id); });
      if (!cur) { err('pwCur', '현재 비밀번호를 적어 주세요.'); ok = false; }
      if (nw.length < 8) { err('pwNew', '8자 이상으로 적어 주세요.'); ok = false; }
      if (nw !== nw2) { err('pwNew2', '새 비밀번호와 같게 적어 주세요.'); ok = false; }
      if (!ok) return;
      save.disabled = true;
      try {
        await Boardon.rpc('change_password', { p_current: cur, p_new: nw });
        UI.close('pwModal'); UI.toast('비밀번호를 바꿨어요');
      } catch (x) {
        if (x.code === 'WRONG_PASSWORD') err('pwCur', '현재 비밀번호가 맞지 않아요.');
        else if (x.code === 'PASSWORD_TOO_SHORT') err('pwNew', '8자 이상으로 적어 주세요.');
        else UI.toast(x.message || '바꾸지 못했어요');
      }
      save.disabled = false;
    }
    save.addEventListener('click', submit);
    f('pwModal').addEventListener('keydown', function (e) { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); submit(); } });
  }
})();
