/* AI 연동 가 경로(SW-WB-11-00) — 연결 키 발급·재발급·해제, 설정 블록, 업로드 이력 */
(function () {
  var $ = function (s) { return document.querySelector(s); };
  var TOOL_KIND = { done: '한 일', plan: '계획', updated: '수정', summary: '요약' };
  var SRC = { sent_mail: '보낸 메일', recv_mail: '받은 메일', jira: 'Jira', wiki: '위키', none: '출처 없음' };
  var fresh = null;   // 발급 직후 전체 키 — 이 화면에 있는 동안만 (②·③)

  function fail(e) { UI.toast(e.message || '처리하지 못했어요'); }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function when(t) { var d = new Date(t); return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function sum(o) { return Object.keys(o || {}).reduce(function (a, k) { return a + (+o[k] || 0); }, 0); }
  function list(o, names) { return Object.keys(o || {}).map(function (k) { return (names[k] || k) + ' ' + o[k]; }).join(' · '); }

  function renderKey(key) {
    var has = !!key;
    $('#keyIssue').hidden = has; $('#keyShow').hidden = !has; $('#keyReissue').hidden = !has; $('#keyRevoke').hidden = !has;
    $('#keyVal').textContent = fresh || (has ? 'swb_••••••••••' + key.last4 : '');
    $('#keyCopy').hidden = !fresh;
    $('#keyMeta').textContent = has ? (fresh ? '지금만 전체가 보여요 — 복사해 두세요' : '발급 ' + when(key.issued_at)) : '아직 발급한 키가 없어요';
    $('#keyInCode').textContent = fresh || '(연결 키)';
    $('#keyBlockNote').textContent = fresh ? '방금 발급한 키를 채워 두었어요 — 이 화면을 떠나면 다시 비워져요.'
      : '키는 발급 직후에만 채워져요 — 지금은 키 자리를 비워 두었어요.';
  }
  function renderLog(rows) {
    var tb = $('#logRows'); tb.innerHTML = '';
    if (!rows.length) { var tr0 = document.createElement('tr'), td0 = document.createElement('td'); td0.colSpan = 4; td0.className = 'muted'; td0.textContent = '최근 30일 동안 올린 내역이 없어요.'; tr0.appendChild(td0); tb.appendChild(tr0); return; }
    rows.forEach(function (r) {
      var tr = document.createElement('tr');
      var c1 = document.createElement('td'); c1.textContent = when(r.at);
      var c2 = document.createElement('td'), code = document.createElement('code'); code.textContent = r.tool; c2.appendChild(code);
      var c3 = document.createElement('td'); c3.textContent = sum(r.counts) + '건 ';
      var m = document.createElement('span'); m.className = 'muted'; m.textContent = '(' + list(r.counts, TOOL_KIND) + ')'; c3.appendChild(m);
      var c4 = document.createElement('td'); c4.textContent = r.sources ? list(r.sources, SRC) : '—';
      [c1, c2, c3, c4].forEach(function (c) { tr.appendChild(c); }); tb.appendChild(tr);
    });
  }
  async function load() {
    var r = await Boardon.rpc('my_mcp_status');
    renderKey(r.key); renderLog(r.uploads || []);
  }
  async function issue(again) {
    if (again && !window.confirm('재발급하면 지금 키는 바로 쓸 수 없어요. AI 앱 설정의 키도 새 키로 바꿔야 해요. 재발급할까요?')) return;
    try { var r = await Boardon.rpc('issue_mcp_key'); fresh = r.key; await load(); UI.toast(again ? '새 키를 발급했어요 — 이전 키는 이제 쓸 수 없어요' : '연결 키를 발급했어요'); }
    catch (e) { fail(e); }
  }

  document.addEventListener('DOMContentLoaded', async function () {
    if (!window.BoardonMe) return;
    $('#mcpUrl').textContent = location.origin + '/mcp';
    $('#keyIssue').addEventListener('click', function () { issue(false); });
    $('#keyReissue').addEventListener('click', function () { issue(true); });
    $('#keyRevoke').addEventListener('click', async function () {
      if (!window.confirm('연결을 해제할까요? 키를 폐기해 AI 앱에서 더는 올릴 수 없어요. 이미 올라온 카드와 이력은 남아요.')) return;
      try { await Boardon.rpc('revoke_mcp_key'); fresh = null; await load(); UI.toast('연결을 해제했어요'); } catch (e) { fail(e); }
    });
    $('#keyCopy').addEventListener('click', async function () {
      try { await navigator.clipboard.writeText(fresh); UI.toast('키를 복사했어요'); }
      catch (e) { var r = document.createRange(); r.selectNodeContents($('#keyVal')); var s = getSelection(); s.removeAllRanges(); s.addRange(r); UI.toast('선택해 뒀어요 — Ctrl/⌘+C로 복사하세요'); }
    });
    try { await load(); } catch (e) { fail(e); }
  });
})();

/* 사이트 AI 창 준비 — 연결 프로그램 받기·켜기(ai-panel.js의 BoardonConnector) */
document.addEventListener('DOMContentLoaded', function () {
  var dl = document.getElementById('apsDl'), btn = document.getElementById('apsLaunch'), note = document.getElementById('apsNote');
  if (!window.BoardonConnector || !dl || !btn) return;
  dl.appendChild(window.BoardonConnector.dlLinks());
  btn.addEventListener('click', function () { window.BoardonConnector.launch(note); });
  Promise.all([Boardon.rpc('chat_status'), window.BoardonConnector.ready]).then(function (x) {   // 연결돼 있으면 버전과 업데이트 여부를 보인다
    var st = x[0]; if (!st.online) return;
    var info = window.BoardonConnector.verInfo(st.caps);
    note.hidden = false;
    var msg = window.BoardonConnector.verNote(info);
    note.textContent = msg ? msg + ' 순서: ' + window.BoardonConnector.verSteps().map(function (t, i) { return (i + 1) + ') ' + t; }).join(' ') + '. 연결 키와 설정은 그대로 남아요.'
      : ('연결돼 있어요 · ' + (st.pc_name || '내 PC') + ' · 버전 ' + info.label + ' (최신)');
  }).catch(function () {});
});
