/* 업무 가져오기 — 데모 동작 */
/* DEMO: 요청·진행·후보는 고정 예시로 흉내 낸다 | 교체: 가져오기 요청 API·연결 프로그램 상태·후보 조회·선택 저장 API */
(function () {
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var im, timer = null;

  var PC = {
    ok: ['내 PC: 회사 PC · 연결 프로그램 연결됨 · 공식 CLI(예: Claude Code) 로그인됨', 'chip--ok', '정상'],
    off: ['내 PC: 연결 프로그램 없음 또는 꺼짐', 'chip--danger', '연결 안 됨'],
    logout: ['내 PC: 회사 PC · 연결 프로그램 연결됨 · 공식 CLI 로그인 안 됨', 'chip--warn', '로그인 필요'],
    home: ['내 PC: 재택 PC · 연결 프로그램 연결됨 · 공식 CLI 로그인됨', 'chip--ok', '정상']
  };
  function setPc(k) {
    var v = PC[k];
    $('#pcText').textContent = v[0];
    $('#pcChip').className = 'chip ' + v[1]; $('#pcChip').textContent = v[2];
    $('#pcStatus').classList.toggle('is-off', k === 'off' || k === 'logout');
  }
  function updateSave() {
    var picked = $$('.cand tbody tr').filter(function (tr) { var c = $('.cand__pick', tr); return c && c.checked && !tr.hidden; });
    var mv = picked.filter(function (tr) { return tr.getAttribute('data-kind') === 'move'; }).length;
    var nw = picked.length - mv;
    $('#saveCand').disabled = picked.length === 0;
    $('#saveCand').textContent = im.getAttribute('data-im') === 'network-fail'
      ? '선택한 ' + picked.length + '건 카드로 저장'
      : '선택한 ' + picked.length + '건 저장' + (picked.length ? ' (새 카드 ' + nw + ' · 한 일로 이동 ' + mv + ')' : '');
  }

  function importState(name) {
    if (!im) return;
    clearTimeout(timer);
    im.setAttribute('data-im', name);
    var def = name === 'default', net = name === 'network-fail';
    ['#noProgram', '#cliLogout', '#limitReached', '#netFail', '#noCand', '#progress'].forEach(function (s) { $(s).hidden = true; });
    $$('.def-only').forEach(function (el) { el.hidden = !def; });
    $('#setup').hidden = !(def || name === 'not-installed');
    var run = $('#runImport');
    run.disabled = name === 'running' || name === 'not-installed';
    run.textContent = name === 'running' ? '가져오는 중…' : '업무 가져오기';
    setPc({ 'not-installed': 'off', 'cli-logout': 'logout', 'network-fail': 'home' }[name] || 'ok');

    if (name === 'running') $('#progress').hidden = false;
    if (name === 'not-installed') $('#noProgram').hidden = false;
    if (name === 'cli-logout') $('#cliLogout').hidden = false;
    if (name === 'limit-reached') $('#limitReached').hidden = false;
    if (name === 'no-candidates') $('#noCand').hidden = false;

    /* 사내망 조회 실패 — 메일 후보만 */
    $('#candidates').hidden = !(def || net);
    $$('.net-hide').forEach(function (tr) { tr.hidden = net; });
    if (net) {
      $('#netFail').hidden = false;
      $('#candT').textContent = '후보 1건 (메일만 조회됨)'; $('#candSub').hidden = true;
      $('#candNote').textContent = 'Jira·위키는 사내망 연결 후 다시 요청하세요.';
    } else {
      $('#candT').textContent = '후보 5건'; $('#candSub').hidden = false;
      $('#candNote').textContent = '저장하지 않은 후보는 다음 가져오기 전까지 남아요.';
    }
    updateSave();
    /* CHG v1.1.0: 모바일로 들어오면 업무 가져오기 대신 PC 전용 안내만 표시 */
    $('#pcOnly').hidden = name !== 'mobile';
  }
  window.importState = importState;

  document.addEventListener('DOMContentLoaded', function () {
    im = $('#im');
    if (!im) return;
    if (window.matchMedia && window.matchMedia('(max-width: 900px)').matches) importState('mobile'); // DEMO: 900px 이하 폭을 모바일 접속으로 본다 | 교체: 실제 모바일 판별 기준(서버·기기 정보)

    $$('#importReq .seg button').forEach(function (b) {
      b.addEventListener('click', function () { $$('#importReq .seg button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); });
    });
    $('#runImport').addEventListener('click', function () {
      importState('running');
      timer = setTimeout(function () { importState('default'); UI.toast('후보 5건을 가져왔어요'); }, 2400); // DEMO: 2.4초 뒤 고정 후보 | 교체: 연결 프로그램 결과 수신
    });
    $('#stopImport').addEventListener('click', function () { importState('default'); UI.toast('요청을 중단했어요'); });

    $('#candidates').addEventListener('change', function (e) { if (e.target.classList.contains('cand__pick')) updateSave(); });
    $('#saveCand').addEventListener('click', function () {
      UI.toast('카드로 저장했어요 — 내 업무 보드로 가요');
      setTimeout(function () { location.href = 'board.html'; }, 900);
    });

    $('#insSave').addEventListener('click', function () { UI.toast('지시문을 저장했어요 — 다음 요청부터 적용돼요'); });
    $('#insReset').addEventListener('click', function () { $('#insText').value = $('#insText').defaultValue; UI.toast('기본 지시문으로 되돌렸어요'); });
    $('#insDown').addEventListener('click', function () { UI.toast('지시문을 내려받았어요'); }); // DEMO: 파일은 만들지 않는다 | 교체: 지시문 파일 내려받기
    /* 고도화 방식이면 사이트 기본 지시문이 바뀐 것을 알려 준다 */
    $$('input[name="insMode"]').forEach(function (r) {
      r.addEventListener('change', function () { $('#baseChanged').hidden = r.value !== 'skill' || !r.checked; }); // DEMO: 늘 바뀐 것으로 보인다 | 교체: 내려받은 버전과 사이트 기본 버전 비교
    });
    /* 이력 결과 — 그 요청으로 저장한 카드 목록 */
    $$('.log-more').forEach(function (b) {
      b.addEventListener('click', function () {
        var t = document.getElementById(b.getAttribute('aria-controls')); t.hidden = !t.hidden; b.setAttribute('aria-expanded', String(!t.hidden));
      });
    });
    $('#newCode').addEventListener('click', function () { $('#pairCode').textContent = '4WX-8LD'; UI.toast('새 연결 코드를 만들었어요'); }); // DEMO: 고정 예시 코드 | 교체: 연결 코드 발급 API

    updateSave();
  });
})();
