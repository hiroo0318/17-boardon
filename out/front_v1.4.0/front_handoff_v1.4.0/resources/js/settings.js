/* 업무군·프로젝트, 계정·조직, AI 가져오기 — 데모 동작 */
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
    li.className = 'fitem'; li.setAttribute('draggable', 'true');
    var del = '<button type="button" class="btn btn--icon btn--sm fitem__del" aria-label="' + esc(name) + ' 항목 빼기">✕</button>';
    if (marker) del = '<span class="fitem__delwrap" id="fieldDel" data-m="12">' + del + '</span>';
    li.innerHTML = '<span class="fitem__grip" aria-hidden="true">⠿</span><b>' + esc(name) + '</b><span class="muted">' + esc(type) + '</span>' + del;
    return li;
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
        $$('.fitem', list).slice(3).forEach(function (it) { list.removeChild(it); });
        GROUP_FIELDS[r.value].forEach(function (f, i) { list.appendChild(fieldItem(f[0], f[1], i === 0)); });
      });
    });
    list.addEventListener('dragstart', function (e) { drag = e.target.closest('.fitem'); if (drag) { drag.classList.add('is-dragging'); e.dataTransfer.setData('text/plain', 'f'); } });
    list.addEventListener('dragend', function () { if (drag) drag.classList.toggle('is-dragging', false); drag = null; });
    list.addEventListener('dragover', function (e) {
      if (!drag) return; e.preventDefault();
      var t = e.target.closest('.fitem'); if (!t || t === drag) return;
      /* CHG v1.4.0: 기본 항목(맨 위 고정) 사이로는 옮기지 않는다 */
      if (t.classList.contains('fitem--base')) t = $$('.fitem--base', list).pop().nextElementSibling;
      if (!t || t === drag || t.classList.contains('fitem--base')) return;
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
    /* CHG v1.2.0: 조직 트리에서 전사·본부·팀을 모두 고를 수 있고 맨 아래 '소속 없음(관리자)' 추가 */
    $('#orgTree').addEventListener('click', function (e) {
      var b = e.target.closest('.org__team'); if (!b) return;
      $$('.org__team').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      $('#accT').textContent = b.textContent; // DEMO: 목록은 서비스기획팀 예시 그대로 | 교체: 고른 조직의 계정 조회
      $('#orgRename').hidden = !/div|team/.test(b.getAttribute('data-org-kind'));
    });
    /* CHG v1.2.0: 계정 목록에 비활성 표시와 '다시 활성화', 머리에 비활성 건수와 조직 이름 변경 추가 */
    $('#orgAdd').addEventListener('click', function () {
      var cur = $('.org__team[aria-pressed="true"]'), kind = cur && cur.getAttribute('data-org-kind');
      var what = kind === 'co' || kind === 'none' || !cur ? '본부' : '팀';
      var name = window.prompt('새 ' + what + ' 이름을 적어 주세요.'); // DEMO: 브라우저 입력 창 | 교체: 이름 입력 방식(미정) — 전사를 고르면 본부, 본부·팀을 고르면 그 본부 아래 팀
      if (name && name.trim()) UI.toast(what + ' \'' + name.trim() + '\'을(를) 만들었어요');
    });
    $('#orgRename').addEventListener('click', function () {
      var name = window.prompt('새 이름을 적어 주세요.', $('#accT').textContent); // DEMO: 브라우저 입력 창 | 교체: 이름 입력 방식(미정), 조직 삭제는 없음
      if (name && name.trim()) { $('#accT').textContent = name.trim(); UI.toast('이름을 바꿨어요'); }
    });
    document.addEventListener('click', function (e) {
      var r = e.target.closest('[data-acc-revive]'); if (!r) return;
      var row = r.closest('tr'), mark = row.querySelector('.chip--empty');
      row.classList.remove('acc-off-row');
      if (mark) mark.hidden = true;
      r.hidden = true;
      $('#accCount').textContent = '계정 5';
      UI.toast(r.getAttribute('data-acc-revive') + ' 계정을 다시 활성화했어요');
    });
    /* CHG v1.2.0: 역할을 바꾸면 소속 선택지가 맞는 조직만으로 좁혀짐(관리자는 소속 없음 포함) */
    function orgFit() {
      var role = $('#accRole').value, sel = $('#accOrg'), first = null;
      Array.prototype.forEach.call(sel.options, function (o) {
        var t = o.textContent, ok =
          role === '본부장' ? /본부장/.test(t) :
          role === '대표' ? t === '전사' :
          role === '관리자' ? true :
          /팀$/.test(t);
        o.hidden = !ok; o.disabled = !ok;
        if (ok && !first) first = o;
      });
      if (sel.selectedOptions[0] && sel.selectedOptions[0].disabled) sel.value = first.value;
    }
    $('#accRole').addEventListener('change', orgFit);
    document.addEventListener('click', function (e) {
      var add = e.target.closest('[data-acc-add]'), ed = e.target.closest('[data-acc-edit]');
      if (!add && !ed) return;
      editing = ed;
      /* 수정이면 기존 값을 채운다 */
      $('#accName').value = ed ? ed.getAttribute('data-acc-edit') : '';
      $('#accId').value = ed ? ed.getAttribute('data-acc-id') : '';
      $('#accRole').value = ed ? ed.getAttribute('data-acc-role') : '담당자';
      orgFit();
      $('#accOrg').value = ed ? ed.getAttribute('data-acc-org') : '서비스기획팀';
      $('#accIdErr').hidden = true;
      /* CHG v1.2.0: 계정 수정 패널 아래 왼쪽에 비활성화·비밀번호 초기화(새 계정은 없음), 오른쪽에 취소·저장 */
      $('#accOff').hidden = !ed; $('#accReset').hidden = !ed;
      $('#accPanelT').textContent = ed ? '계정 수정' : '계정 추가';
      UI.open('accPanel');
    });
    /* CHG v1.2.0: 계정 추가·비밀번호 초기화 직후 화면 위에 초기 비밀번호를 한 번만 보이고 복사 버튼을 둠(첫 로그인 강제 변경 없음) */
    var DEMO_PW = 'k7Rm2xQp9w'; // DEMO: 고정 예시 비밀번호 | 교체: 서버가 만든 무작위 10자리(한 번만 표시, 화면을 떠나면 다시 볼 수 없음)
    function showPw(lead, tail) {
      var m = $('#pwMsg'), c = document.createElement('code');
      c.id = 'pwVal'; c.textContent = DEMO_PW;
      m.textContent = lead + ' 초기 비밀번호 ';
      m.appendChild(c);
      if (tail) m.appendChild(document.createTextNode(' — ' + tail));
      $('#pwNotice').hidden = false; $('#pwCopy').focus();
    }
    $('#accSave').addEventListener('click', function () {
      var id = $('#accId').value.trim(), own = editing && editing.getAttribute('data-acc-id');
      if (id !== own && ['doyun.park', 'haneul.kim', 'yujin.jung', 'jiho.han', 'seoa.choi'].indexOf(id) > -1) { $('#accIdErr').hidden = false; $('#accId').focus(); return; }
      /* 팀장 중복 — 그 팀에 팀장이 있으면 기존 팀장을 담당자로 바꿀지 묻는다 */
      if ($('#accRole').value === '팀장' && $('#accOrg').value === '서비스기획팀' && own !== 'doyun.park') {
        if (!window.confirm('서비스기획팀에는 팀장 박도윤이 있어요. 기존 팀장을 담당자로 바꾸고 저장할까요?')) return;
      }
      /* 본부장 중복 — 막고 안내한다 */
      if ($('#accRole').value === '본부장' && $('#accOrg').value === '플랫폼사업본부(본부장)') {
        window.alert('플랫폼사업본부에는 본부장 이서준이 있어요. 먼저 그 계정을 바꾸세요.'); // DEMO: 브라우저 확인 창 | 교체: 확인 창 모양(퍼블 판단)
        return;
      }
      UI.close('accPanel');
      if (editing) { UI.toast('저장했어요'); return; }
      var name = $('#accName').value.trim() || '새';
      showPw(name + ' 계정을 만들었어요.', '로그인한 뒤 왼쪽 아래 \'비밀번호 변경\'에서 바꿀 수 있어요');
    });
    $('#accReset').addEventListener('click', function () {
      var name = $('#accName').value;
      if (!window.confirm(name + ' 계정의 비밀번호를 초기화할까요? 지금 비밀번호로는 더 이상 로그인할 수 없어요.')) return;
      UI.close('accPanel');
      showPw(name + ' 계정의 비밀번호를 초기화했어요.');
    });
    $('#pwCopy').addEventListener('click', function () {
      if (navigator.clipboard) navigator.clipboard.writeText($('#pwVal').textContent).catch(function () {});
      UI.toast('비밀번호를 복사했어요');
    });
    $('#pwClose').addEventListener('click', function () { $('#pwNotice').hidden = true; });
    $('#accOff').addEventListener('click', function () {
      if (!window.confirm($('#accName').value + ' 계정을 비활성화할까요? 바로 로그아웃되고, 쓴 기록은 남아요.')) return; // DEMO: 본인 계정은 목록에 없어 막는 경우를 보이지 않음 | 교체: 로그인한 본인 계정이면 비활성화를 막음
      UI.close('accPanel'); UI.toast('비활성화했어요 — 다시 활성화할 수 있어요');
    });
    /* CHG v1.2.0: 위클리 정리 시점을 월~일, 07:00~21:00 정시에서 고르고 저장 전에 확인 */
    $('#closeSave').addEventListener('click', function () {
      if (!window.confirm('이번 주부터 새 시점이 적용돼요. 저장할까요?')) return;
      UI.toast('정리 시점을 바꿨어요 — 이번 주부터 적용돼요');
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    if ($('#st')) initStructure();
    if ($('#ac')) initAccounts();
    /* CHG v1.3.0: AI 가져오기 화면에서 나던 스크립트 오류(없는 함수 호출)를 없앰 */
  });
})();
