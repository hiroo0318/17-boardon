/* KPI · 과제 — 데모 동작 */
/* DEMO: 과제 추가·수정·삭제·매핑 변경은 화면 안에서만 바뀐다 | 교체: 과제 API(조회·등록·수정·삭제·매핑 변경·알림) */
(function () {
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var editing = null;

  function apRow(n, v) {
    var li = document.createElement('li');
    li.innerHTML = '<input class="input" aria-label="Action plan ' + n + '"><span class="ap-edit__ord"><button type="button" class="btn btn--icon btn--sm ap-edit__up" aria-label="위로">↑</button><button type="button" class="btn btn--icon btn--sm ap-edit__dn" aria-label="아래로">↓</button></span><button type="button" class="btn btn--icon btn--sm ap-edit__rm" aria-label="항목 지우기">✕</button>';
    $('input', li).value = v || '';
    return li;
  }
  function setAp(list) {
    var ol = $('#kAp'); ol.innerHTML = '';
    (list.length ? list : ['', '']).forEach(function (v, i) { ol.appendChild(apRow(i + 1, v)); });
  }
  /* 유형 — 재무실적이면 매출·이익 가중치와 금액 Target, 자기계발이면 'Target' 대신 '목표', 전사지원·자기계발이면 상위 없음 */
  function setType(t, keepUpper) {
    $$('#kType button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-type') === t)); });
    $$('#kpiPanel .fin-only').forEach(function (el) { el.hidden = t !== '재무실적'; });
    var self = t === '자기계발';
    $$('#kpiPanel .k-tlabel').forEach(function (el) { el.textContent = self ? '목표' : 'Target'; });
    $('#kTarget').placeholder = t === '재무실적' ? '금액 Target (예: 매출 12억 · 이익 3억)' : self ? '목표(수준)' : 'Target(수치·금액·수준)';
    $('#kTarget').setAttribute('aria-label', self ? '목표' : 'Target');
    if (!keepUpper && $('#kUpper') && (self || t === '전사지원')) { $('#kUpper').value = '상위 없음'; fillBasis(); }
  }
  /* 상위 과제를 고르면 설정근거에 들어간다(덧붙일 수 있다) */
  function fillBasis() {
    var v = $('#kUpper').value;
    if (v === '상위 없음') return;
    var lv = v.split(' ')[0]; // 팀·본부·전사
    $('#kBasis').value = "'26년 " + (lv === '전사' ? '전사' : lv) + ' KPI(' + v.split(' ').slice(0, 3).join(' ') + ')';
  }
  function openPanel(li) {
    editing = li || null;
    $('#kpiPanelT').textContent = li ? '과제 수정' : '과제 추가';
    $('#kNameErr').hidden = true; $('#kName').removeAttribute('aria-invalid');
    var d = li ? li.dataset : {};
    $('#kName').value = li ? $('.task__t', li).textContent : '';
    var first = $('#kType button').getAttribute('data-type');
    setType(d.type || first, !!li);
    var fin = li ? ($('.task__w', li).textContent.match(/\((.*)\)/) || [, ''])[1].match(/\d+/g) || [] : [];
    $$('#kpiPanel .k-fin input').forEach(function (inp, i) { inp.value = fin[i] || ''; });
    $('#kWeight').value = d.weight || ''; $('#kTarget').value = d.target || ''; $('#kBasis').value = d.basis || '';
    if ($('#kUpper')) {
      var up = d.upper || '', opt = $$('#kUpper option').filter(function (o) { return o.textContent === up; })[0];
      $('#kUpper').value = opt ? up : $('#kUpper option').textContent;
    }
    setAp(li ? d.ap.split('|') : []);
    var linked = li && d.linked === '1';
    $('#kpiDel').hidden = !li || linked; $('#kpiDelNote').hidden = !linked;
    UI.open('kpiPanel');
  }
  /* 가중치 합계 — 규칙과 다르면 안내에 차이를 보인다(저장은 된다) */
  function weights() { return $$('#taskList .task').reduce(function (s, li) { return s + (parseFloat(li.dataset.weight) || 0); }, 0); }
  function showSum(sum) {
    var b = $('#weightRule b'); if (b) b.textContent = sum + '%';
    var diff = $('#ruleDiff');
    diff.hidden = sum === 100;
    diff.innerHTML = sum === 100 ? '' : ' <span class="chip chip--warn">규칙과 다름</span> 합계가 100%가 아니에요(' + (sum > 100 ? '+' : '') + (sum - 100) + '%p)';
  }

  document.addEventListener('DOMContentLoaded', function () {
    if (!$('#kpi')) return;

    document.addEventListener('click', function (e) {
      if (e.target.closest('[data-kpi-add]')) { openPanel(null); return; }
      var ed = e.target.closest('[data-kpi-edit]');
      if (ed) { openPanel(ed.closest('.task')); return; }
      var t = e.target.closest('#kType button');
      if (t) { setType(t.getAttribute('data-type')); return; }
      var del = e.target.closest('.ap-edit__rm');
      if (del) { del.parentNode.parentNode.removeChild(del.parentNode); return; }
      var mv = e.target.closest('.ap-edit__up, .ap-edit__dn');
      if (mv) {
        var li = mv.closest('li'), ol = li.parentNode;
        if (mv.classList.contains('ap-edit__up') && li.previousElementSibling) ol.insertBefore(li, li.previousElementSibling);
        else if (mv.classList.contains('ap-edit__dn') && li.nextElementSibling) ol.insertBefore(li.nextElementSibling, li);
        mv.focus(); return;
      }
      var y = e.target.closest('#yearPick button');
      if (y) {
        var yr = y.getAttribute('data-year');
        $$('#yearPick button').forEach(function (b) { b.setAttribute('aria-pressed', String(b === y)); });
        $$('.year-2026').forEach(function (el) { el.hidden = yr !== '2026'; });
        $$('.year-2027').forEach(function (el) { el.hidden = yr !== '2027'; });
        showSum(yr === '2027' ? 0 : weights());
        if (yr === '2027') $('#ruleDiff').hidden = true; // 빈 연도는 차이 대신 0%만
      }
    });

    if ($('#kUpper')) $('#kUpper').addEventListener('change', fillBasis);
    $('#kName').addEventListener('input', function () { this.removeAttribute('aria-invalid'); $('#kNameErr').hidden = true; });

    $('#kApAdd').addEventListener('click', function () {
      $('#kAp').appendChild(apRow($$('#kAp li').length + 1));
      $('#kAp li:last-child input').focus();
    });

    /* 펼친 과제의 Action plan 바로 추가 */
    var add = $('#apAdd');
    if (add) add.addEventListener('click', function () {
      var li = document.createElement('li');
      li.innerHTML = '<input class="input" aria-label="새 Action plan" placeholder="적고 Enter">';
      add.parentNode.querySelector('.ap__list').appendChild(li);
      var inp = li.querySelector('input'); inp.focus();
      inp.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && inp.value.trim()) { li.textContent = inp.value.trim(); UI.toast('Action plan을 더했어요'); }
        if (e.key === 'Escape') li.parentNode.removeChild(li);
      });
    });

    $('#kpiSave').addEventListener('click', function () {
      if (!$('#kName').value.trim()) { $('#kNameErr').hidden = false; $('#kName').setAttribute('aria-invalid', 'true'); $('#kName').focus(); return; }
      var w = parseFloat($('#kWeight').value) || 0;
      var sum = weights() - (editing ? parseFloat(editing.dataset.weight) || 0 : 0) + w;
      if (editing) { editing.dataset.weight = String(w); $('.task__t', editing).textContent = $('#kName').value.trim(); }
      UI.close('kpiPanel');
      showSum(sum); // DEMO: 새 과제는 목록에 더하지 않고 합계만 바꾼다 | 교체: 저장 뒤 목록 다시 조회
      UI.toast(sum === 100 ? '저장했어요' : '저장했어요 — 가중치 합계가 규칙과 달라요');
    });

    /* 연결 기록·하위 과제가 없는 과제만 삭제 */
    $('#kpiDel').addEventListener('click', function () {
      if (!editing || !window.confirm('이 과제를 삭제할까요?')) return;
      editing.parentNode.removeChild(editing); editing = null;
      UI.close('kpiPanel'); showSum(weights()); UI.toast('과제를 삭제했어요');
    });

    /* 매핑 변경 — 바꾸면 그 과제 담당자에게 알림 */
    $$('.map-sel').forEach(function (s) {
      s.addEventListener('change', function () { UI.toast('상위 매핑을 바꿨어요 — 담당자에게 알리고 설정근거도 바꿔요'); });
    });

    if ($('#copyYear')) $('#copyYear').addEventListener('click', function () { UI.toast('2026년 과제를 복사했어요'); });
    showSum(weights());
  });
})();
