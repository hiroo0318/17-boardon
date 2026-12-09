/* 공통 껍데기 — 로그인 확인, 왼쪽 메뉴의 사용자·역할별 노출, 로그아웃 (02 ① 메뉴 규칙) */
(function () {
  var KPI_PAGE = { member: 'kpi-personal.html', team_lead: 'kpi-team.html', division_head: 'kpi-division.html',
                   ceo: 'kpi-company.html', admin: 'kpi-company.html' };

  var me = Boardon.requireLogin();
  window.BoardonMe = me;

  document.addEventListener('DOMContentLoaded', function () {
    if (!me) return;
    var who = document.querySelector('.gnb__who');
    if (who) { who.querySelector('b').textContent = me.name; who.querySelector('span').textContent = me.org_name || '관리자'; }
    var av = document.querySelector('.gnb__avatar');
    if (av) av.textContent = (me.name || '?').charAt(0);
    var out = document.querySelector('.gnb__logout');
    if (out) out.addEventListener('click', function (e) { e.preventDefault(); Boardon.logout(); });

    document.querySelectorAll('.gnb__link').forEach(function (a) {
      var href = a.getAttribute('href');
      if (/^kpi-/.test(href)) a.setAttribute('href', KPI_PAGE[me.role]);          // 'KPI · 과제'는 본인 KPI로
      if (href === 'structure.html' && ['member', 'team_lead', 'admin'].indexOf(me.role) < 0) a.hidden = true;
      if (href === 'accounts.html' && me.role !== 'admin') a.hidden = true;
    });
    var logo = document.querySelector('.gnb__logo');
    if (logo) logo.setAttribute('href', Boardon.firstPage(me.role));
  });
})();
