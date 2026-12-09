/* 내 업무 보드 — 데모 동작 */
/* DEMO: 카드는 화면 안에서만 바뀌고 저장되지 않는다 | 교체: 카드 API(목록·생성·수정·이동·이월)로 읽고 쓴다 */
(function () {
  var TODAY = new Date(2026, 10, 24); // DEMO: 오늘을 11/24로 고정 | 교체: 서버 기준 오늘 날짜
  var HINT = '체크하면 팀장 등 소속 직책자가 위클리에서 이 카드의 업무 내역·관련 링크까지 봅니다.';
  var KPI = { k1: '과제 1 구독 상품 B 출시 기획', k2: '과제 2 업무관리 PoC 시연', k3: '과제 3 사내 AX 서포터즈 활동', k4: '과제 4 AI 활용 역량 강화' };
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var board, plan, done, drag = null, editing = null, searching = false, view = 'card', origDate = '';

  function md(d) { return (d.getMonth() + 1) + '/' + d.getDate(); }
  function hm() { var n = new Date(); return ('0' + n.getHours()).slice(-2) + ':' + ('0' + n.getMinutes()).slice(-2); }
  function iso(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }

  function shown(col) { return $$('.card', col).filter(function (c) { return !c.hidden; }); }
  function count() {
    var p = shown(plan).length, d = shown(done).length;
    $('#planCount').textContent = p; $('#doneCount').textContent = d;
    if (searching) return; // 검색 중에는 위쪽 이번 주 요약 줄을 그대로 둔다
    $('#statPlan').textContent = p; $('#statDone').textContent = d;
    var on = $$('#cardView .card:not([hidden]) .card__weekly input:checked').length;
    $('#statWeekly').textContent = on + ' / ' + (p + d);
  }

  function kpiChip(k) {
    var s = document.createElement('span');
    s.className = k ? 'chip chip--kpi card__kpi' : 'chip chip--empty card__kpi';
    s.textContent = k ? KPI[k] : '과제 미연결';
    return s;
  }

  function makeCard(o) {
    var a = document.createElement('article');
    a.className = 'card ' + (o.kind === 'plan' ? 'is-plan' : 'is-done');
    if (o.kind === 'plan') a.setAttribute('draggable', 'true');
    a.dataset.group = o.group || '기획·개발'; a.dataset.date = o.date; a.dataset.kpi = o.kpi || '';
    a.innerHTML = (o.kind === 'plan' ? '<span class="card__grip" aria-hidden="true">⋮⋮</span>' : '') +
      '<div class="card__top"><span class="card__proj"></span>' +
      '<label class="check card__weekly"><input type="checkbox">주간 반영</label>' +
      '<button type="button" class="btn--icon card__open" aria-label="카드 열기">›</button></div>' +
      '<div class="card__title" tabindex="0"></div><div class="card__meta"></div>';
    a.querySelector('.card__proj').textContent = o.proj || '업무관리 PoC';
    a.querySelector('.card__weekly').title = HINT;
    a.querySelector('.card__weekly input').checked = o.weekly !== false;
    a.querySelector('.card__title').textContent = o.title;
    var meta = a.querySelector('.card__meta'), d = new Date(o.date);
    if (o.kind === 'plan') {
      meta.innerHTML = '<span class="status">' + (o.status || '예정') + '</span><span class="card__date">목표 ' + md(d) + '</span>';
      if (o.status === '진행중') meta.firstChild.classList.add('status--doing');
    } else {
      meta.innerHTML = '<span class="card__date">완료 ' + md(d) + '</span><span class="card__how">' + hm() + ' ' + o.how + '</span>';
    }
    meta.appendChild(kpiChip(o.kpi));
    return a;
  }

  function topOf(col) { return $('.card', col) || $('.quick', col); }

  /* 계획 → 한 일 이동(드래그·리스트 버튼 공통) */
  function toDone(c) {
    c.removeAttribute('draggable'); c.classList.remove('is-plan', 'is-dragging'); c.classList.add('is-done');
    var g = $('.card__grip', c); if (g) g.remove();
    var meta = $('.card__meta', c);
    $$('.status, .carry-chip', meta).forEach(function (x) { x.remove(); });
    var date = $('.card__date', meta); date.textContent = '완료 ' + md(TODAY);
    var how = document.createElement('span'); how.className = 'card__how'; how.textContent = hm() + ' 계획에서 이동';
    date.after(how);
    done.insertBefore(c, topOf(done));
    count();
  }

  /* 한 일 → 계획 되돌리기(카드 수정에서 구분을 바꿔 저장) */
  function toPlan(c, date, status) {
    c.classList.toggle('is-done', false); c.classList.add('is-plan'); c.setAttribute('draggable', 'true');
    var g = document.createElement('span'); g.className = 'card__grip'; g.setAttribute('aria-hidden', 'true'); g.textContent = '⋮⋮';
    c.insertBefore(g, c.firstChild);
    var meta = $('.card__meta', c), how = $('.card__how', meta); if (how) meta.removeChild(how);
    var st = document.createElement('span'); st.className = 'status'; st.textContent = status || '예정';
    meta.insertBefore(st, meta.firstChild);
    $('.card__date', meta).textContent = '목표 ' + md(new Date(date));
    c.dataset.date = date;
    plan.insertBefore(c, $('#planQuick'));
    count();
  }

  function initDrag() {
    board.addEventListener('dragstart', function (e) {
      var c = e.target.closest && e.target.closest('#planCol .card[draggable="true"]');
      if (!c) return;
      /* CHG v1.1.0: 모바일에서는 카드 열기 버튼을 늘 보이고, 끌어 옮기기 대신 카드 패널의 구분 전환으로 한 일로 옮김 */
      if (window.matchMedia && window.matchMedia('(max-width: 900px)').matches) { e.preventDefault(); return; } // DEMO: 900px 이하 폭을 모바일로 본다 | 교체: 실제 모바일 판별 기준
      drag = c; c.classList.add('is-dragging');
      e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'card');
      $('#dropHint').hidden = false;
    });
    board.addEventListener('dragend', function () {
      if (drag) drag.classList.remove('is-dragging');
      done.classList.remove('is-drop'); $('#dropHint').hidden = true; drag = null;
    });
    done.addEventListener('dragover', function (e) { if (drag) { e.preventDefault(); done.classList.add('is-drop'); } });
    done.addEventListener('dragleave', function (e) { if (!done.contains(e.relatedTarget)) done.classList.remove('is-drop'); });
    done.addEventListener('drop', function (e) {
      e.preventDefault(); done.classList.remove('is-drop'); $('#dropHint').hidden = true;
      if (drag) { toDone(drag); UI.toast('한 일로 옮겼어요'); }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && drag) { drag.classList.remove('is-dragging'); drag = null; }
    });
  }

  /* 제목 바로 고치기 */
  function initTitleEdit() {
    board.addEventListener('click', function (e) {
      var t = e.target.closest('#cardView .card__title');
      if (!t || t.isContentEditable) return;
      var card = t.closest('.card'), old = t.textContent, wasDrag = card.getAttribute('draggable');
      card.removeAttribute('draggable'); t.contentEditable = 'true'; t.focus();
      function end(save) {
        if (!save || !t.textContent.trim()) t.textContent = old;
        t.contentEditable = 'false'; if (wasDrag) card.setAttribute('draggable', 'true');
        t.removeEventListener('keydown', key); t.removeEventListener('blur', blur);
      }
      function key(ev) { if (ev.key === 'Enter') { ev.preventDefault(); end(true); t.blur(); } else if (ev.key === 'Escape') { ev.stopPropagation(); end(false); } }
      function blur() { end(true); }
      t.addEventListener('keydown', key); t.addEventListener('blur', blur);
    });
  }

  /* 빠른 추가 — 끝 단어가 오늘·내일·모레·요일이면 날짜로 */
  function parse(v) {
    var w = v.trim().split(/\s+/), last = w[w.length - 1], d = new Date(TODAY), rel = { '오늘': 0, '내일': 1, '모레': 2 }, days = '일월화수목금토';
    if (w.length > 1 && Object.prototype.hasOwnProperty.call(rel, last)) { d.setDate(d.getDate() + rel[last]); w.pop(); }
    else if (w.length > 1 && last.length === 1 && days.indexOf(last) >= 0) { d.setDate(d.getDate() + (days.indexOf(last) - d.getDay() + 7) % 7); w.pop(); }
    return { title: w.join(' '), date: iso(d) };
  }
  function initQuick() {
    $$('.quick input').forEach(function (inp) {
      inp.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter' || !inp.value.trim() || e.isComposing) return;
        e.preventDefault();
        var p = parse(inp.value), isPlan = !!inp.closest('#planCol');
        var c = makeCard({ kind: isPlan ? 'plan' : 'done', title: p.title, date: p.date, how: '빠른 추가' });
        if (isPlan) plan.insertBefore(c, $('#planQuick')); else done.insertBefore(c, topOf(done));
        inp.value = ''; count(); $('#emptyBox').hidden = true;
      });
    });
  }

  /* 카드 작성·수정 패널 */
  function setKind(kind) {
    $$('input[name="fKind"]').forEach(function (r) { r.checked = r.value === kind; });
    $('#fDateLabel').textContent = kind === 'plan' ? '목표일' : '완료일';
    $('#fStatus').hidden = kind !== 'plan';
  }
  function setGroup(g) {
    $('#fGroupSel').value = g;
    $$('#fWgFields .wg').forEach(function (w) { w.hidden = w.getAttribute('data-wg') !== g; });
  }
  function openPanel(card, kind) {
    editing = card || null;
    var k = card ? (card.classList.contains('is-plan') ? 'plan' : 'done') : kind;
    $('#cardPanelTitle').textContent = card ? '업무 카드' : (k === 'plan' ? '새 계획' : '새 한 일');
    setKind(k);
    setGroup(card ? card.dataset.group : '기획·개발'); // DEMO: 기본 업무군은 기획·개발 | 교체: 내 업무 구조의 기본 업무군(개인 우선, 없으면 팀)
    $('#fTitleIn').value = card ? $('.card__title', card).textContent : '';
    $('#fTitleIn').removeAttribute('aria-invalid');
    $('#fBody').value = card && card.dataset.id === 'p2' ? '11/24 회의 의견 반영, 화면 목록 확정' : '';
    $('#fDateIn').value = card ? card.dataset.date : iso(TODAY);
    origDate = card && card.classList.contains('is-plan') ? card.dataset.date : '';
    $('#fDateReason').hidden = true; $('#fDateReasonIn').value = '';
    $('#cardDel').hidden = !card;
    var st = card && $('.status', card); $('#fStatusSel').value = st ? st.textContent : '예정';
    $('#fKpiSel').value = card ? card.dataset.kpi : '';
    $('#fWeeklyIn').checked = card ? $('.card__weekly input', card).checked : true;
    $('#kpiRec').hidden = true;
    UI.open('cardPanel');
  }
  function save() {
    var title = $('#fTitleIn').value.trim();
    if (!title) { $('#fTitleIn').setAttribute('aria-invalid', 'true'); $('#fTitleIn').focus(); UI.toast('제목을 입력하세요'); return; }
    var kind = $('input[name="fKind"]:checked').value, kpi = $('#fKpiSel').value, on = $('#fWeeklyIn').checked;
    if (editing && $('#cardView').contains(editing)) {
      $('.card__title', editing).textContent = title;
      $('.card__weekly input', editing).checked = on;
      editing.dataset.kpi = kpi; editing.dataset.group = $('#fGroupSel').value;
      var old = $('.card__kpi', editing); old.replaceWith(kpiChip(kpi));
      var wasPlan = editing.classList.contains('is-plan');
      if (!wasPlan && kind === 'plan') toPlan(editing, $('#fDateIn').value, $('#fStatusSel').value);
      else if (wasPlan && kind === 'done') toDone(editing);
      else if (wasPlan) { var st = $('.status', editing); st.textContent = $('#fStatusSel').value; st.className = 'status' + (st.textContent === '진행중' ? ' status--doing' : st.textContent === '회신대기' ? ' status--wait' : st.textContent === '이슈' ? ' status--issue' : ''); }
    } else {
      var c = makeCard({ kind: kind, title: title, date: $('#fDateIn').value, kpi: kpi, weekly: on, status: $('#fStatusSel').value, group: $('#fGroupSel').value, how: '직접 작성' });
      if (kind === 'plan') plan.insertBefore(c, $('#planQuick')); else done.insertBefore(c, topOf(done));
      $('#emptyBox').hidden = true;
    }
    count(); UI.close('cardPanel'); UI.toast('저장했어요');
  }
  function initPanel() {
    $('#addPlan').addEventListener('click', function () { openPanel(null, 'plan'); });
    $('#addDone').addEventListener('click', function () { openPanel(null, 'done'); });
    $$('#listAdd [data-add]').forEach(function (b) { b.addEventListener('click', function () { openPanel(null, b.getAttribute('data-add')); }); });
    board.addEventListener('click', function (e) {
      var o = e.target.closest('.card__open');
      if (o) { openPanel(o.closest('.card')); return; }
      /* 리스트 행 제목 — 그 카드를 연다 */
      var r = e.target.closest('.row-title');
      if (r) {
        var t = r.textContent.trim();
        var card = $$('#cardView .card').filter(function (c) { return $('.card__title', c).textContent.trim() === t; })[0];
        if (card) openPanel(card); else openPanel(null, r.closest('tr').getAttribute('data-kind'));
      }
    });
    /* 지난 목표일을 바꾸면 기존 목표일이 남고 변경 사유를 선택으로 적는다 */
    $('#fDateIn').addEventListener('change', function () {
      var past = origDate && new Date(origDate) < TODAY && this.value !== origDate;
      $('#fDateOld').textContent = '기존 목표일(' + (origDate ? md(new Date(origDate)) : '') + ')은 기록에 남아요.';
      $('#fDateReason').hidden = !past;
    });
    /* 카드 삭제 — 확인 후 */
    $('#cardDel').addEventListener('click', function () {
      if (!editing || !window.confirm('이 카드를 삭제할까요? 확정된 위클리에 들어간 내용은 바뀌지 않아요.')) return;
      editing.parentNode.removeChild(editing); editing = null;
      count(); UI.close('cardPanel'); UI.toast('카드를 삭제했어요');
    });
    $$('input[name="fKind"]').forEach(function (r) { r.addEventListener('change', function () { setKind(r.value); }); });
    $('#fGroupSel').addEventListener('change', function () { setGroup(this.value); });
    $('#fTitleIn').addEventListener('input', function () { this.removeAttribute('aria-invalid'); });
    $('#kpiRecommend').addEventListener('click', function () { $('#kpiRec').hidden = false; });
    $('#kpiRec').addEventListener('click', function () { $('#fKpiSel').value = 'k2'; this.hidden = true; });
    $('#fLinkAdd').addEventListener('click', function () {
      var v = $('#fLinkIn').value.trim(); if (!v) return;
      var s = document.createElement('span'); s.className = 'chip chip--link';
      s.textContent = /^[A-Z]+-\d+$/.test(v) ? v + ' · 정보 대기' : v; // DEMO: 티켓 정보는 비어 있다 | 교체: AI 세션이 올린 Jira 제목·상태
      var x = document.createElement('button'); x.type = 'button'; x.className = 'link-x'; x.setAttribute('aria-label', '링크 빼기'); x.textContent = '✕';
      s.appendChild(x); $('#fLinkList').appendChild(s); $('#fLinkIn').value = '';
    });
    $('#fLinkList').addEventListener('click', function (e) { var x = e.target.closest('.link-x'); if (x) x.parentNode.remove(); });
    $('#cardSave').addEventListener('click', save);
  }

  /* 이월 */
  function initCarry() {
    function n() { return $$('#carryList input:checked').length; }
    function sync() { var k = n(); $('#carryDo').disabled = k === 0; $('#carryDo').textContent = '이번 주로 이월 (' + k + '건)'; }
    $('#carryList').addEventListener('change', sync);
    $('#carryOpen').addEventListener('click', function () { sync(); UI.open('carryModal'); });
    $('#carryKeep').addEventListener('click', function () { $('#carryNotice').hidden = true; UI.toast('지난 주에 두었어요'); });
    $('#carryDo').addEventListener('click', function () {
      var reason = $('#carryReason').value.trim();
      $$('#carryList label').forEach(function (l) {
        if (!$('input', l).checked) return;
        var c = makeCard({ kind: 'plan', title: $('.carry-item__t', l).textContent, date: iso(TODAY), how: '' });
        var meta = $('.card__meta', c), chip = document.createElement('span');
        chip.className = 'chip chip--warn'; chip.textContent = '이월 1회';
        chip.title = $('.muted', l).textContent.replace('목표 ', '') + ' → ' + md(TODAY) + (reason ? ' · ' + reason : '');
        meta.insertBefore(chip, $('.card__kpi', meta));
        plan.insertBefore(c, $('#planQuick'));
      });
      $('#carryNotice').hidden = true; count(); UI.close('carryModal'); UI.toast('이번 주로 이월했어요');
    });
    $('#carryChip').addEventListener('click', function () {
      var p = $('#carryHist'); p.hidden = !p.hidden; this.setAttribute('aria-expanded', String(!p.hidden));
    });
  }

  /* 보기·검색·주 이동 — 상태 전환 */
  /* 검색 — 별도 화면 없이 같은 보드(카드형·리스트형)에서 걸러 보이고, 결과 카드에 속한 주를 표시 */
  function hit(text, kw) { return text.toLowerCase().indexOf(kw.toLowerCase()) > -1; }
  function applySearch(kw) {
    var n = 0;
    $$('#cardView .card').forEach(function (c) {
      var only = c.classList.contains('search-only');
      if (!searching) { c.hidden = only; return; }
      var proj = $('.card__proj', c), t = $('.card__title', c).textContent + ' ' + (proj ? proj.textContent : '');
      c.hidden = !hit(t, kw);
      var wk = $('.card__wk', c);
      if (!wk && proj) { wk = document.createElement('span'); wk.className = 'card__wk'; proj.parentNode.insertBefore(wk, proj.nextSibling); }
      if (wk) { wk.textContent = '· ' + (c.getAttribute('data-wk') || '11월 4주차'); wk.hidden = c.hidden; }
      if (!c.hidden) n++;
    });
    $$('.card__wk').forEach(function (w) { if (!searching) w.hidden = true; });
    $$('#listBody tr').forEach(function (tr) {
      if (!searching) { tr.hidden = tr.classList.contains('search-only'); return; }
      tr.hidden = !hit(tr.cells[1].textContent + ' ' + tr.cells[2].textContent, kw);
    });
    $('#searchCount').textContent = n; // DEMO: 화면에 있는 예시 카드만 거른다 | 교체: 검색 API 결과
  }
  function boardState(name) {
    var isEmpty = name === 'empty';
    if (name === 'search') { searching = true; if (!$('#searchKw').value.trim()) $('#searchKw').value = '구독 상품'; }
    else if (name === 'list') view = 'list';
    else if (name === 'default' || isEmpty) searching = false; // 주 이동은 지금 보기(카드형·리스트형)를 유지한다
    var isList = view === 'list', kw = $('#searchKw').value.trim();
    board.dataset.view = isList ? 'list' : 'card';
    $('#toCard').setAttribute('aria-pressed', String(!isList)); $('#toList').setAttribute('aria-pressed', String(isList));
    $('#listView').hidden = !isList; $('#listAdd').hidden = !isList;
    $('#searchResult').hidden = !searching;
    if (searching) $('#searchCond').textContent = "'" + kw + "' · " + $('#searchDt').selectedOptions[0].textContent + ' · 전체 기간';
    $('#weekNav').hidden = searching; $('#weekNow').hidden = searching || isEmpty; $('#weekStats').hidden = searching;
    $('#emptyBox').hidden = !isEmpty;
    $('#weekLabel').textContent = isEmpty ? '12월 1주차 (11/30~12/6)' : '11월 4주차 (11/23~11/29)';
    $('#carryNotice').hidden = isEmpty || searching;
    applySearch(kw);
    if (isEmpty) {
      $$('#cardView .card').forEach(function (c) { c.hidden = true; });
      $$('#listBody tr').forEach(function (tr) { tr.hidden = true; });
      $('#planCount').textContent = '0'; $('#doneCount').textContent = '0'; $('#statPlan').textContent = '0'; $('#statDone').textContent = '0'; $('#statWeekly').textContent = '0 / 0';
    } else count();
  }
  window.boardState = boardState;

  function initView() {
    $('#toCard').addEventListener('click', function () { view = 'card'; boardState(searching ? 'search' : 'card'); });
    $('#toList').addEventListener('click', function () { boardState('list'); });
    // DEMO: 보기 선택을 기억하지 않는다 | 교체: 사용자별 마지막 보기 저장·복원
    $('#searchGo').addEventListener('click', function () { boardState('search'); });
    $('#searchKw').addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.isComposing) $('#searchGo').click(); });
    $('#searchClear').addEventListener('click', function () { $('#searchKw').value = ''; searching = false; boardState(view === 'list' ? 'list' : 'default'); });
    $('#weekNext').addEventListener('click', function () { boardState('empty'); });
    $('#weekPrev').addEventListener('click', function () { boardState('default'); });
    $('#listBody').addEventListener('click', function (e) {
      var b = e.target.closest('.row-done'); if (!b) return;
      var tr = b.closest('tr');
      tr.setAttribute('data-kind', 'done');
      tr.cells[0].innerHTML = '<span class="kind kind--done">한 일</span>';
      tr.cells[3].textContent = ''; tr.cells[5].textContent = md(TODAY); tr.cells[8].textContent = '';
      tr.parentNode.appendChild(tr); UI.toast('한 일로 옮겼어요');
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    board = $('#board'); plan = $('#planCol'); done = $('#doneCol');
    $$('#cardView .card__weekly input').forEach(function (i) { i.addEventListener('change', count); });
    initDrag(); initTitleEdit(); initQuick(); initPanel(); initCarry(); initView(); count();
  });
})();
