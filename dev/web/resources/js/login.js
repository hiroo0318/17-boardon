/* 로그인(SW-WB-01-00) — 사이트 계정 인증, 역할별 첫 화면으로 이동 */
(function () {
  var ROLE_LABEL = { member: '담당자', team_lead: '팀장', division_head: '본부장', ceo: '대표이사', admin: '관리자' };
  var ROLE_ORDER = ['member', 'team_lead', 'division_head', 'ceo', 'admin'];

  function $(id) { return document.getElementById(id); }
  function showError(on) { $('loginError').hidden = !on; }
  function sync() { $('loginSubmit').disabled = !($('loginId').value.trim() && $('loginPw').value); }

  async function go(id, pw) {
    $('loginSubmit').disabled = true;
    try {
      var acc = await Boardon.login(id, pw);
      location.href = Boardon.firstPage(acc.role);
    } catch (e) {
      showError(true);   /* 로그인 실패 — 입력값 유지 */
      sync();
    }
  }

  /* 데모 계정(01 ④): 역할별로 한 명씩 버튼 — 누르면 바로 로그인 */
  async function renderDemo() {
    var list = document.querySelector('#demoAccounts .login__demo-list');
    try {
      var accounts = (await Boardon.rpc('demo_accounts')).sort(function (x, y) { return x.login_id < y.login_id ? -1 : 1; });
      var picked = ROLE_ORDER.map(function (r) { return accounts.find(function (a) { return a.role === r; }); }).filter(Boolean);
      list.innerHTML = '';
      picked.forEach(function (a) {
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'btn';
        b.textContent = ROLE_LABEL[a.role] + (a.role === 'admin' ? '' : ' · ' + a.name);
        b.addEventListener('click', function () { go(a.login_id, window.BOARDON_CONFIG.demoPassword); });
        list.appendChild(b);
      });
    } catch (e) {
      $('demoAccounts').hidden = true;
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    var form = $('loginForm');
    form.addEventListener('input', function () { showError(false); sync(); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if ($('loginSubmit').disabled) return;
      go($('loginId').value.trim(), $('loginPw').value);
    });
    renderDemo();
  });
})();
