/* 로그인 — 데모 동작 */
(function () {
  /* DEMO: 아이디 hanul(담당자)·doyun(팀장)·seojun(본부장)·minjun(대표)·admin(관리자), 비밀번호 demo면 들어간다(화면 아래 데모 계정 버튼으로도 바로 이동) | 교체: 사이트 계정 인증 API(역할별 첫 화면으로 이동) */
  var ACCOUNTS = { hanul: 'board.html', doyun: 'team-weekly.html', seojun: 'division-weekly.html', minjun: 'company.html', admin: 'accounts.html' };
  function showError(on) {
    document.getElementById('loginError').hidden = !on;
  }
  /* 리뷰 문서용 상태 재현 — 틀린 값을 넣고 실패를 보인다 */
  function loginState(name) {
    if (name === 'error') { document.getElementById('loginId').value = 'hanul'; document.getElementById('loginPw').value = '0000'; sync(); }
    showError(name === 'error');
  }
  function sync() {
    var ok = document.getElementById('loginId').value.trim() && document.getElementById('loginPw').value;
    document.getElementById('loginSubmit').disabled = !ok;
  }
  window.loginState = loginState;
  document.addEventListener('DOMContentLoaded', function () {
    var form = document.getElementById('loginForm');
    form.addEventListener('input', function () { showError(false); sync(); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var id = document.getElementById('loginId').value.trim(), pw = document.getElementById('loginPw').value;
      if (ACCOUNTS[id] && pw === 'demo') location.href = ACCOUNTS[id]; else showError(true);
    });
  });
})();
