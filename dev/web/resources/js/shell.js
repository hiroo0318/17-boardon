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
    if (out) addPasswordChange(out);

    document.querySelectorAll('.gnb__link').forEach(function (a) {
      var href = a.getAttribute('href');
      if (/^kpi-/.test(href)) a.setAttribute('href', KPI_PAGE[me.role]);          // 'KPI · 과제'는 본인 KPI로
      if (href === 'structure.html' && ['member', 'team_lead', 'admin'].indexOf(me.role) < 0) a.hidden = true;
      if (href === 'accounts.html' && me.role !== 'admin') a.hidden = true;
    });
    var logo = document.querySelector('.gnb__logo');
    if (logo) logo.setAttribute('href', Boardon.firstPage(me.role));
  });

  /* 비밀번호 변경 — 이름 영역에서 오버레이로(2026-12-10 노완순 결정: 본인 변경만, 8자 이상, 로그인 유지) */
  function addPasswordChange(out) {
    var acts = document.createElement('span'); acts.className = 'gnb__acts';
    out.parentNode.insertBefore(acts, out);
    var btn = document.createElement('button'); btn.type = 'button'; btn.className = 'gnb__pw'; btn.textContent = '비밀번호 변경';
    acts.appendChild(btn); acts.appendChild(out);

    var m = document.createElement('div');
    m.className = 'modal'; m.id = 'pwModal'; m.hidden = true;
    m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-labelledby', 'pwTitle');
    m.innerHTML =
      '<div class="modal__head"><b class="modal__title" id="pwTitle">비밀번호 변경</b>' +
      '<button type="button" class="btn btn--icon" data-ui-close="pwModal" aria-label="닫기">✕</button></div>' +
      '<form class="modal__body" id="pwForm" novalidate>' +
      field('pwCur', '현재 비밀번호', 'current-password') +
      field('pwNew', '새 비밀번호', 'new-password', '8자 이상') +
      field('pwNew2', '새 비밀번호 확인', 'new-password') +
      '</form>' +
      '<div class="modal__foot"><button type="button" class="btn" data-ui-close="pwModal">취소</button>' +
      '<button type="submit" form="pwForm" class="btn btn--primary" id="pwSave">저장</button></div>';
    document.body.appendChild(m);

    function field(id, label, ac, ph) {
      return '<div class="field"><label class="field__label" for="' + id + '">' + label + '</label>' +
        '<input class="input" type="password" id="' + id + '" autocomplete="' + ac + '"' + (ph ? ' placeholder="' + ph + '"' : '') + '>' +
        '<span class="field__error" id="' + id + 'Err" hidden></span></div>';
    }
    function err(id, msg) {
      var i = document.getElementById(id), e = document.getElementById(id + 'Err');
      e.textContent = msg || ''; e.hidden = !msg;
      if (msg) i.setAttribute('aria-invalid', 'true'); else i.removeAttribute('aria-invalid');
    }
    var ids = ['pwCur', 'pwNew', 'pwNew2'];
    ids.forEach(function (id) { document.getElementById(id).addEventListener('input', function () { err(id); }); });

    btn.addEventListener('click', function () {
      ids.forEach(function (id) { document.getElementById(id).value = ''; err(id); });
      UI.open('pwModal');
    });
    document.getElementById('pwForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      var cur = document.getElementById('pwCur').value, nw = document.getElementById('pwNew').value,
          nw2 = document.getElementById('pwNew2').value, ok = true;
      ids.forEach(function (id) { err(id); });
      if (!cur) { err('pwCur', '현재 비밀번호를 적어 주세요.'); ok = false; }
      if (nw.length < 8) { err('pwNew', '8자 이상으로 적어 주세요.'); ok = false; }
      if (nw !== nw2) { err('pwNew2', '새 비밀번호와 같게 적어 주세요.'); ok = false; }
      if (!ok) return;
      var save = document.getElementById('pwSave'); save.disabled = true;
      try {
        await Boardon.rpc('change_password', { p_current: cur, p_new: nw });
        UI.close('pwModal'); UI.toast('비밀번호를 바꿨어요');
      } catch (x) {
        if (x.code === 'WRONG_PASSWORD') err('pwCur', '현재 비밀번호가 맞지 않아요.');
        else if (x.code === 'PASSWORD_TOO_SHORT') err('pwNew', '8자 이상으로 적어 주세요.');
        else UI.toast(x.message || '바꾸지 못했어요');
      }
      save.disabled = false;
    });
  }
})();
