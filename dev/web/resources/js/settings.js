/* 업무군·프로젝트, 계정·조직, AI 연동 — 데모 동작 */
/* DEMO: 설정 저장·계정 저장·키 발급은 화면 안에서만 바뀐다 | 교체: 업무 구조·계정·연결 키 API */
(function () {
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  function esc(s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

  /* ── 업무 구조 설정 */
  /* 업무군별 기본 카드 항목 — 제목·업무 내역·목표일·완료일은 공통 */
  var GROUP_FIELDS = { // DEMO: 업무군별 예시 항목 | 교체: 업무군 기본 항목 API
    plan: [['프로젝트', '선택'], ['단계', '선택'], ['관련 링크', '링크']],
    sales: [['거래처', '텍스트'], ['진행 단계', '선택'], ['예상 금액', '숫자']],
    ops: [['대상(협력사·고객사)', '텍스트'], ['처리 건수', '숫자'], ['반복 업무', '선택']],
    staff: [['요청자', '텍스트'], ['요청 유형', '선택'], ['처리 기한', '날짜']]
  };
  function fieldItem(name, type, marker) {
    var li = document.createElement('li');
    li.className = 'fitem';   // 순서 바꾸기는 저장 기능이 붙을 때까지 준비 중(v1.8.0)
    var del = '<button type="button" class="btn btn--icon btn--sm fitem__del" aria-label="' + esc(name) + ' 항목 빼기">✕</button>';
    if (marker) del = '<span class="fitem__delwrap" id="fieldDel" data-m="12">' + del + '</span>';
    li.innerHTML = '<span class="fitem__grip" aria-hidden="true">⠿</span><b>' + esc(name) + '</b><span class="muted">' + esc(type) + '</span>' + del;
    return li;
  }

  /* 실제 팀·사람·우리 팀 카드 항목을 읽어 보여 준다(읽기만 — 저장은 업무 구조 설정 개발 뒤) */
  var WG_DB = { plan_dev: 'plan', sales: 'sales', ops: 'ops', staff: 'staff' };
  var TYPE_KO = { text: '텍스트', longtext: '긴 텍스트', number: '숫자', date: '날짜', select: '선택',
                  multiselect: '여러 선택', checkbox: '체크박스', link: '링크' };
  var REAL = null;   // { team: 내 팀 id, fields: { plan: [[이름, 방식]], ... }, wg: 'plan' }
  function showGroupFields(g) {
    var list = $('#fieldList');
    $$('.fitem', list).slice(3).forEach(function (it) { list.removeChild(it); });
    var own = REAL && $('#teamSel').value === REAL.team && REAL.fields[g];
    (own || GROUP_FIELDS[g]).forEach(function (f, i) { list.appendChild(fieldItem(f[0], f[1], i === 0)); });
    lockItems();
  }
  async function loadReal() {
    var me = window.BoardonMe; if (!me || !window.Boardon) return;
    try {
      var r = await Promise.all([Boardon.rpc('visible_orgs'), Boardon.rpc('my_structure')]);
      var teams = r[0].filter(function (o) { return o.level === 'team'; });
      if (!teams.length) return;
      var ts = $('#teamSel'); ts.innerHTML = '';
      teams.forEach(function (o) { ts.appendChild(new Option(o.name, o.id)); });
      if (me.team_id && teams.some(function (o) { return o.id === me.team_id; })) ts.value = me.team_id;
      var fields = {};
      (r[1].fields || []).forEach(function (f) {
        var g = WG_DB[f.work_group]; if (!g) return;
        (fields[g] = fields[g] || []).push([f.name, TYPE_KO[f.input_type] || f.input_type]);
      });
      REAL = { team: me.team_id, fields: fields, wg: WG_DB[r[1].default_work_group] || 'plan' };
      var people = async function () {
        var ps = $('#personSel'); ps.innerHTML = '';
        try { (await Boardon.rpc('team_members', { p_team: ts.value })).forEach(function (a) { ps.appendChild(new Option(a.name, a.id)); }); }
        catch (e) { /* 볼 수 없는 팀 */ }
      };
      var applyTeam = function () {
        var own = ts.value === REAL.team;
        var g = own ? REAL.wg : ($('input[name="wg"]:checked') || {}).value || 'plan';
        $$('input[name="wg"]').forEach(function (x) { x.checked = x.value === g; });
        showGroupFields(g); people();
      };
      ts.addEventListener('change', applyTeam);
      applyTeam();
    } catch (e) { /* 읽기 실패 시 예시 그대로 */ }
  }

  /* 저장 기능이 붙기 전까지 저장되지 않는 동작은 누를 수 없게 두고 '준비 중'으로 표시한다(기획서 v1.8.0 09 정책)
   * — 개인 설정 지우기, 항목 추가·빼기·순서 바꾸기, 반복 업무 등록·삭제 */
  function lockItems() {
    $$('#fieldList .fitem__del').forEach(function (b) { b.disabled = true; b.title = '준비 중'; });
    $$('#fieldList .fitem').forEach(function (it) { it.removeAttribute('draggable'); });
    $$('#fieldList .fitem__grip').forEach(function (g) { g.remove(); });
  }
  function lockStructure() {
    var sel = '#personDel, #fName, #fType, #fOpts, #fAddBtn, #addRecurring, #recBody .rec-del, #recSave';
    $$(sel).forEach(function (b) { b.disabled = true; b.title = '준비 중'; });
    lockItems();
    ['#fieldSet .box__head', '#recurring .box__head'].forEach(function (s) {
      var h = $(s); if (h && !$('.chip--ready', h)) { var c = document.createElement('span'); c.className = 'chip chip--ready'; c.textContent = '준비 중'; h.querySelector('.box__title').after(c); }
    });
    var pd = $('#personDel'); if (pd) pd.textContent = '개인 설정 삭제 · 준비 중';
  }
  function initStructure() {
    var scope = $('#applyTarget .seg');
    scope.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      $$('button', scope).forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      var person = b.getAttribute('data-scope') === 'person';
      $('#teamSel').hidden = person; $('#personSel').hidden = !person; $('#personDel').hidden = !person;
    });
    $('#personDel').addEventListener('click', function () {
      if (!window.confirm($('#personSel').value + '의 개인 설정을 지울까요? 이후에는 팀 기본을 써요.')) return;
      UI.toast('개인 설정을 지웠어요 — 이제 팀 기본을 써요');
    });

    var list = $('#fieldList'), drag = null;
    /* 기본 업무군을 바꾸면 카드 항목을 그 업무군의 항목으로 채운다 */
    $$('input[name="wg"]').forEach(function (r) {
      r.addEventListener('change', function () {
        showGroupFields(r.value);
      });
    });
    list.addEventListener('dragstart', function (e) { drag = e.target.closest('.fitem'); if (drag) { drag.classList.add('is-dragging'); e.dataTransfer.setData('text/plain', 'f'); } });
    list.addEventListener('dragend', function () { if (drag) drag.classList.toggle('is-dragging', false); drag = null; });
    list.addEventListener('dragover', function (e) {
      if (!drag) return; e.preventDefault();
      var t = e.target.closest('.fitem'); if (!t || t === drag) return;
      var r = t.getBoundingClientRect();
      list.insertBefore(drag, (e.clientY - r.top) > r.height / 2 ? t.nextSibling : t);
    });
    list.addEventListener('click', function (e) {
      var b = e.target.closest('.fitem__del'); if (!b) return;
      var it = b.closest('.fitem'); list.removeChild(it);
      UI.toast('항목을 뺐어요 — 기존 카드의 값은 남아요');
    });
    /* 선택 방식이면 선택지를 이어서 정한다 */
    $('#fType').addEventListener('change', function () {
      var pick = this.value === '선택' || this.value === '여러 선택';
      $('#fOpts').hidden = !pick; if (pick) $('#fOpts').focus();
    });
    $('#fAddBtn').addEventListener('click', function () {
      var n = $('#fName').value.trim(); if (!n) { $('#fName').focus(); return; }
      var type = $('#fType').value, opts = $('#fOpts').hidden ? '' : $('#fOpts').value.trim();
      list.appendChild(fieldItem(n, opts ? type + ' · ' + opts : type));
      $('#fName').value = ''; $('#fOpts').value = '';
    });

    $('#recBody').addEventListener('click', function (e) {
      var b = e.target.closest('.rec-del'); if (!b) return;
      var tr = b.closest('tr');
      if (!window.confirm('“' + tr.cells[0].textContent + '” 반복 업무를 지울까요? 이미 만들어진 카드는 남아요.')) return;
      tr.parentNode.removeChild(tr); UI.toast('반복 업무를 지웠어요 — 다음 주기부터 카드가 생기지 않아요');
    });
    lockStructure();
    $('#recSave').addEventListener('click', function () {
      var n = $('#recName').value.trim();
      if (!n) { $('#recNameErr').hidden = false; $('#recName').focus(); return; }
      var mode = $('input[name="recMode"]:checked').value;
      var tr = document.createElement('tr');
      tr.innerHTML = '<td>' + esc(n) + '</td><td>' + esc($('#recCycle').value) + '</td><td>' + esc(mode) + '</td><td><button type="button" class="btn btn--sm btn--ghost rec-del">삭제</button></td>';
      $('#recBody').appendChild(tr);
      $('#recName').value = ''; $('#recNameErr').hidden = true;
      UI.close('recPanel'); UI.toast('다음 주기부터 카드가 생겨요');
    });
  }

  /* ── 계정·조직 */
  function initAccounts() {
    var editing = null;
    $('#orgTree').addEventListener('click', function (e) {
      var b = e.target.closest('.org__team'); if (!b) return;
      $$('.org__team').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      $('#accT').textContent = b.textContent; // DEMO: 목록은 서비스기획팀 예시 그대로 | 교체: 고른 조직의 계정 조회
    });
    document.addEventListener('click', function (e) {
      var add = e.target.closest('[data-acc-add]'), ed = e.target.closest('[data-acc-edit]');
      if (!add && !ed) return;
      editing = ed;
      /* 수정이면 기존 값을 채운다 */
      $('#accName').value = ed ? ed.getAttribute('data-acc-edit') : '';
      $('#accId').value = ed ? ed.getAttribute('data-acc-id') : '';
      $('#accOrg').value = ed ? ed.getAttribute('data-acc-org') : '서비스기획팀';
      $('#accRole').value = ed ? ed.getAttribute('data-acc-role') : '담당자';
      $('#accIdErr').hidden = true;
      $('#accOff').hidden = !ed;
      $('#accPanelT').textContent = ed ? '계정 수정' : '계정 추가';
      UI.open('accPanel');
    });
    $('#accSave').addEventListener('click', function () {
      var id = $('#accId').value.trim(), own = editing && editing.getAttribute('data-acc-id');
      if (id !== own && ['doyun.park', 'haneul.kim', 'yujin.jung', 'jiho.han'].indexOf(id) > -1) { $('#accIdErr').hidden = false; $('#accId').focus(); return; }
      /* 팀장 중복 — 그 팀에 팀장이 있으면 기존 팀장을 담당자로 바꿀지 묻는다 */
      if ($('#accRole').value === '팀장' && $('#accOrg').value === '서비스기획팀' && own !== 'doyun.park') {
        if (!window.confirm('서비스기획팀에는 팀장 박도윤이 있어요. 박도윤을 담당자로 바꾸고 저장할까요?')) return;
      }
      UI.close('accPanel');
      if (editing) { UI.toast('저장했어요'); return; }
      $('#pwNotice').hidden = false; // DEMO: 고정 예시 비밀번호 | 교체: 계정 생성 API가 만든 초기 비밀번호(한 번만 표시)
      $('#pwClose').focus();
    });
    $('#pwClose').addEventListener('click', function () { $('#pwVal').textContent = '••••••••'; $('#pwNotice').hidden = true; });
    $('#accOff').addEventListener('click', function () {
      if (!window.confirm($('#accName').value + ' 계정을 비활성화할까요? 로그인할 수 없게 되고, 쓴 기록은 남아요.')) return;
      UI.close('accPanel'); UI.toast('비활성화했어요 — 기록은 남아요');
    });
    $('#closeSave').addEventListener('click', function () { UI.toast('정리 시점을 바꿨어요 — 이번 주부터 적용돼요'); });
  }

  /* ── AI 연동 */
  function initAi() {
    var keyBtns = ['#keyCopy', '#keyReissue', '#keyRevoke'];
    /* CHG v1.1.0: 설정 블록의 키는 발급 직후에만 채우고 평소에는 비워 두며, 주소는 예시 자리로 표시 */
    function hasKey(on, val) {
      $('#keyVal').textContent = on ? val : '연결 키 없음';
      $('#keyInCode').textContent = on ? val : '(연결 키)';
      $('#keyBlockNote').textContent = on ? '방금 발급한 키가 채워져 있어요 — 이 화면을 떠나면 키 자리가 다시 비워져요.' : '연결 키가 없어요 — 발급하면 키가 채워진 블록이 보여요.';
      keyBtns.forEach(function (s) { $(s).hidden = !on; });
      $('#keyIssue').hidden = on;
    }
    $('#keyCopy').addEventListener('click', function () { UI.toast('연결 키를 복사했어요'); });
    $('#keyReissue').addEventListener('click', function () {
      hasKey(true, 'swb_9c41e7a2b05d48f1a3c2'); // DEMO: 고정 예시 키 | 교체: 발급 API 응답(이 한 번만 전체 표시)
      UI.toast('새 키를 발급했어요 — 지금 한 번만 전체가 보여요. 이전 키는 바로 못 써요');
    });
    $('#keyIssue').addEventListener('click', function () {
      hasKey(true, 'swb_5d20b7c9e14f4a8b9e71'); // DEMO: 고정 예시 키 | 교체: 발급 API 응답(이 한 번만 전체 표시)
      UI.toast('연결 키를 발급했어요 — 지금 한 번만 전체가 보여요');
    });
    $('#keyRevoke').addEventListener('click', function () {
      if (!window.confirm('연결을 해제할까요? 키를 폐기해요. 이미 올라온 카드와 이력은 남아요.')) return;
      hasKey(false); UI.toast('연결을 해제했어요');
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    if ($('#st')) { initStructure(); loadReal(); }
    if ($('#ac')) initAccounts();
    if ($('#ai')) initAi();
  });
})();
