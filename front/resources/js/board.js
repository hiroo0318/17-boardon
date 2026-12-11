/* 내 업무 보드 — 데모 동작 */
/* DEMO: 카드는 화면 안에서만 바뀌고 저장되지 않는다 | 교체: 카드 API(목록·생성·수정·이동·이월)로 읽고 쓴다 */
/* CHG v1.3.0: 한 일 카드의 완료 표시를 눌러 계획으로 되돌리기, 주 이동 확장(한 주씩 제한 없이·한 달씩) */
/* CHG v1.3.0: 한 일 날짜 묶음 추가, 검색 줄은 항상 보이게 되돌림 */
/* CHG v1.3.0: 데일리 작성 간소화 — ① 맨 위 빠른 추가(날짜·과제 자동) ② 계획 카드 완료 체크와 되돌리기 ③ 카드 패널은 기본 항목만 먼저(과제는 제목을 보고 고름). 리스트형 줄은 카드와 같은 내용으로 맞춤 */
(function () {
  var TODAY = new Date(2026, 10, 24); // DEMO: 오늘을 11/24로 고정 | 교체: 서버 기준 오늘 날짜
  var HINT = '체크하면 팀장 등 소속 직책자가 위클리에서 이 카드의 업무 내역·관련 링크까지 봅니다.';
  var KPI = { k1: '과제 1 구독 상품 B 출시 기획', k2: '과제 2 업무관리 PoC 시연', k3: '과제 3 사내 AX 서포터즈 활동', k4: '과제 4 AI 활용 역량 강화', k5: '과제 5 구독 고객 VOC 정리' };
  var PROJ = { k1: '구독 상품 B', k2: '업무관리 PoC', k5: '구독 상품 A' }; // DEMO: 과제에 맞춘 프로젝트 | 교체: 과제에 연결된 프로젝트
  var REC = [['k2', ['poc', '업무관리', '시연']], ['k1', ['구독 상품 b', '요금제']], ['k5', ['voc']], ['k3', ['ax', '서포터즈']], ['k4', ['ai 교육', 'ai 활용', '자동화']]]; // DEMO: 제목 속 낱말로 과제를 고른다 | 교체: 요청자 계정으로 AI 추천 호출(TBD: 실행 계정·경로)
  var DAYS = '일월화수목금토';
  var CHECK = '<button type="button" class="card__check" aria-label="완료 — 한 일로 옮기기" title="완료 — 한 일로 옮기기"></button>';
  var TIP = {
    done: '제목만 적으면 날짜·과제·주간 반영은 자동이에요. 끝에 ‘어제’나 요일을 붙이면 그 날짜로 적혀요.',
    plan: '제목만 적으면 과제·주간 반영은 자동이에요. 끝에 ‘내일’이나 요일을 붙이면 그 날이 목표일이 돼요.'
  };
  var HOLD = { done: '오늘 한 일을 적고 Enter (예: 주간 회의 참석)', plan: '새 계획을 적고 Enter (예: 회의록 정리 금)' };
  var HOLD_NARROW = { done: '오늘 한 일 적기', plan: '새 계획 적기' }; // 좁은 폭에서는 안내 글이 잘리지 않게 짧게
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var weekOff = 0; // 이번 주에서 몇 주 떨어진 주를 보는지
  var board, plan, done, drag = null, editing = null, searching = false, view = 'card', origDate = '', seq = 0, moreOpen = false, kpiTouched = false;

  function md(d) { return (d.getMonth() + 1) + '/' + d.getDate(); }
  function mdw(d) { return md(d) + '(' + DAYS.charAt(d.getDay()) + ')'; }
  function hm() { var n = new Date(); return ('0' + n.getHours()).slice(-2) + ':' + ('0' + n.getMinutes()).slice(-2); }
  function iso(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function fromIso(s) { var p = String(s).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }

  function shown(col) { return $$('.card', col).filter(function (c) { return !c.hidden; }); }
  /* CHG v1.3.0: 한 일을 오늘·어제·그 전으로 묶어 보인다(검색 중에는 묶지 않음) */
  function groupDone() {
    $$('.day-head', done).forEach(function (x) { x.remove(); });
    if (searching) return;
    var today = iso(TODAY), y = new Date(TODAY); y.setDate(y.getDate() - 1);
    var yest = iso(y), names = ['오늘 ' + mdw(TODAY), '어제 ' + mdw(y), '그 전'];
    function key(c) { return c.dataset.date === today ? 0 : c.dataset.date === yest ? 1 : 2; }
    var cards = shown(done).sort(function (a, b) { return key(a) - key(b) || (key(a) === 2 ? (a.dataset.date < b.dataset.date ? 1 : a.dataset.date > b.dataset.date ? -1 : 0) : 0); });
    var last = -1;
    cards.forEach(function (c) {
      var k = key(c);
      if (k !== last) {
        var h = document.createElement('div'); h.className = 'day-head'; h.textContent = names[k] + ' ';
        var n = document.createElement('span'); n.textContent = cards.filter(function (x) { return key(x) === k; }).length + '건'; h.appendChild(n);
        done.appendChild(h); last = k;
      }
      done.appendChild(c);
    });
    $$('.card', done).forEach(function (c) { if (c.hidden) done.appendChild(c); }); // 숨긴 카드는 맨 뒤로
  }
  function count() {
    groupDone();
    var p = shown(plan).length, d = shown(done).length, today = iso(TODAY);
    $('#planCount').textContent = p; $('#doneCount').textContent = d;
    $('#qTodayN').textContent = shown(done).filter(function (c) { return c.dataset.date === today; }).length;
    if (searching) return; // 검색 중에는 위쪽 이번 주 요약 줄을 그대로 둔다
    $('#statPlan').textContent = p; $('#statDone').textContent = d;
    updateAiFind();
    var on = $$('#cardView .card:not([hidden]) .card__weekly input:checked').length;
    $('#statWeekly').textContent = on + ' / ' + (p + d);
  }

  function kpiChip(k) {
    var s = document.createElement('span');
    s.className = k ? 'chip chip--kpi card__kpi' : 'chip chip--empty card__kpi';
    s.textContent = k ? KPI[k] : '과제 미연결';
    return s;
  }
  function statusClass(t) { return 'status' + (t === '진행중' ? ' status--doing' : t === '회신대기' ? ' status--wait' : t === '이슈' ? ' status--issue' : ''); }

  function setCheck(c) {
    var b = $('.card__check', c), t = c.classList.contains('is-plan') ? '완료 — 한 일로 옮기기' : '계획으로 되돌리기';
    if (b) { b.setAttribute('aria-label', t); b.title = t; }
  }
  function makeCard(o) {
    var a = document.createElement('article'), isPlan = o.kind === 'plan';
    a.className = 'card ' + (isPlan ? 'is-plan' : 'is-done');
    if (isPlan) a.setAttribute('draggable', 'true');
    a.dataset.id = 'n' + (++seq);
    a.dataset.group = o.group || '기획·개발'; a.dataset.date = o.date; a.dataset.kpi = o.kpi || '';
    a.innerHTML = (isPlan ? '<span class="card__grip" aria-hidden="true">⋮⋮</span>' : '') +
      '<div class="card__top"><span class="card__proj"></span>' +
      '<label class="check card__weekly"><input type="checkbox">주간 반영</label>' +
      '<button type="button" class="btn--icon card__open" aria-label="카드 열기">›</button></div>' +
      '<div class="card__main">' + CHECK + '<div class="card__title" tabindex="0"></div></div><div class="card__meta"></div>';
    a.querySelector('.card__proj').textContent = o.proj || PROJ[o.kpi] || '업무관리 PoC'; // DEMO: 프로젝트를 못 정하면 업무관리 PoC | 교체: 마지막에 쓴 프로젝트
    a.querySelector('.card__weekly').title = HINT;
    a.querySelector('.card__weekly input').checked = o.weekly !== false;
    a.querySelector('.card__title').textContent = o.title;
    var meta = a.querySelector('.card__meta'), d = fromIso(o.date);
    if (isPlan) {
      meta.innerHTML = '<span class="status"></span><span class="card__date">목표 ' + md(d) + '</span>';
      meta.firstChild.textContent = o.status || '예정'; meta.firstChild.className = statusClass(o.status || '예정');
    } else {
      meta.innerHTML = '<span class="card__date">완료 ' + md(d) + '</span><span class="card__how"></span>';
      meta.lastChild.textContent = hm() + ' ' + o.how;
    }
    meta.appendChild(kpiChip(o.kpi));
    setCheck(a);
    return a;
  }

  /* CHG v1.3.0: 새 카드는 열 맨 위에 놓고 잠깐 표시한다(입력칸이 화면 맨 위로 올라갔기 때문) */
  function topOf(col) { return $('.card', col); }
  function flash(c) {
    [c, rowOf(c)].forEach(function (el) {
      if (!el) return;
      el.classList.remove('is-flash'); void el.offsetWidth; el.classList.add('is-flash');
      setTimeout(function () { el.classList.remove('is-flash'); }, 1500);
    });
  }
  function addCard(o) {
    var c = makeCard(o), col = o.kind === 'plan' ? plan : done;
    col.insertBefore(c, topOf(col));
    $('#emptyBox').hidden = true;
    syncRow(c); count(); flash(c);
    return c;
  }

  /* CHG v1.3.0: 리스트형 줄을 카드에서 다시 채운다 — 빠른 추가·완료 체크가 카드형·리스트형에 똑같이 보이게 */
  function rowOf(c) { return $('#listBody tr[data-cid="' + c.dataset.id + '"]'); }
  function cardOf(tr) { return $('#cardView .card[data-id="' + tr.getAttribute('data-cid') + '"]'); }
  function linkRows() {
    var cards = $$('#cardView .card');
    $$('#listBody tr').forEach(function (tr, i) {
      var t = $('.row-title', tr).textContent.trim();
      var c = cards.filter(function (x) { return $('.card__title', x).textContent.trim() === t; })[0] || cards[i];
      if (c) tr.setAttribute('data-cid', c.dataset.id);
    });
  }
  function syncRow(c) {
    var body = $('#listBody'), tr = rowOf(c), isPlan = c.classList.contains('is-plan'), kind = isPlan ? 'plan' : 'done', i;
    if (!tr) {
      tr = document.createElement('tr'); tr.setAttribute('data-cid', c.dataset.id);
      for (i = 0; i < 9; i++) tr.appendChild(document.createElement('td'));
      tr.cells[1].innerHTML = '<button type="button" class="row-title"></button>';
      tr.cells[5].className = 'c-done'; tr.cells[6].className = 'c-kpi'; tr.cells[8].className = 'c-move';
      tr.cells[7].innerHTML = '<input type="checkbox" aria-label="주간 반영">'; tr.cells[7].firstChild.title = HINT;
    }
    if (tr.getAttribute('data-kind') !== kind || !tr.parentNode) { // 계획 줄은 맨 위, 한 일 줄은 한 일 묶음의 맨 위
      tr.setAttribute('data-kind', '');
      body.insertBefore(tr, isPlan ? body.firstChild : $('tr[data-kind="done"]', body));
      tr.setAttribute('data-kind', kind);
    }
    tr.cells[0].innerHTML = isPlan ? '<span class="kind kind--plan">계획</span>' : '<span class="kind kind--done">한 일</span>';
    $('.row-title', tr).textContent = $('.card__title', c).textContent.trim();
    tr.cells[2].textContent = $('.card__proj', c).textContent;
    var st = $('.status', c), dt = $('.card__date', c).textContent.replace(/^\S+\s*/, ''), carry = $('.carry-chip > .chip, .card__meta > .chip--warn', c), el;
    tr.cells[3].textContent = '';
    if (isPlan && st) { el = document.createElement('span'); el.className = st.className; el.textContent = st.textContent; tr.cells[3].appendChild(el); }
    tr.cells[4].textContent = isPlan ? dt : '';
    if (isPlan && carry) { el = document.createElement('span'); el.className = 'carry-txt'; el.textContent = carry.textContent; tr.cells[4].appendChild(el); }
    tr.cells[5].textContent = isPlan ? '' : dt;
    tr.cells[6].textContent = c.dataset.kpi ? KPI[c.dataset.kpi] : '과제 미연결'; tr.cells[6].classList.toggle('muted', !c.dataset.kpi);
    $('input', tr.cells[7]).checked = $('.card__weekly input', c).checked;
    if (!isPlan) tr.cells[8].textContent = '';
    else if (!$('.row-done', tr)) tr.cells[8].innerHTML = '<button type="button" class="btn btn--sm row-done">한 일로</button>';
    tr.hidden = c.hidden;
  }

  /* 계획 → 한 일 이동(완료 체크·끌어 옮기기·리스트 버튼·카드 패널 공통). 되돌리는 함수를 돌려준다 */
  function toDone(c) {
    var meta = $('.card__meta', c), date = $('.card__date', meta), main = $('.card__main', c);
    var was = { next: c.nextElementSibling, kids: Array.prototype.slice.call(meta.childNodes), text: date.textContent, iso: c.dataset.date, grip: $('.card__grip', c), check: $('.card__check', c) };
    c.removeAttribute('draggable'); c.classList.remove('is-plan', 'is-dragging'); c.classList.add('is-done');
    if (was.grip) was.grip.remove();
    var st0 = $('.status', meta);
    c._plan = { date: was.iso, status: st0 ? st0.textContent : '예정', carry: $('.carry-chip', meta) }; // 나중에 완료 표시를 눌러 되돌릴 때 쓴다
    $$('.status, .carry-chip', meta).forEach(function (x) { x.remove(); });
    date.textContent = '완료 ' + md(TODAY); c.dataset.date = iso(TODAY);
    var how = document.createElement('span'); how.className = 'card__how'; how.textContent = hm() + ' 계획에서 이동';
    date.after(how);
    done.insertBefore(c, topOf(done));
    setCheck(c); syncRow(c); count();
    return function () {
      how.remove();
      was.kids.forEach(function (k) { meta.appendChild(k); }); // 상태·이월 표시를 원래 순서대로 다시 붙인다
      date.textContent = was.text; c.dataset.date = was.iso;
      c.classList.remove('is-done'); c.classList.add('is-plan'); c.setAttribute('draggable', 'true');
      if (was.grip) c.insertBefore(was.grip, c.firstChild);
      c._plan = null; setCheck(c);
      plan.insertBefore(c, was.next && was.next.parentNode === plan ? was.next : null);
      syncRow(c); count();
    };
  }
  /* CHG v1.3.0: 완료 체크 — 한 번 눌러 한 일로 옮기고, 알림의 '되돌리기'로 바로 되돌린다 */
  function complete(c) {
    var undo = toDone(c); flash(c);
    UI.toast('한 일로 옮겼어요', { label: '되돌리기', run: function () { undo(); flash(c); } });
  }

  /* CHG v1.3.0: 한 일 카드의 완료 표시를 다시 누르면 계획으로 — 계획에서 온 카드는 원래 목표일·상태·이월 표시로, 처음부터 한 일이던 카드는 그 날짜의 '예정' 계획으로 */
  function revert(c) {
    var was = c._plan || {}; c._plan = null;
    toPlan(c, was.date || c.dataset.date, was.status || '예정');
    if (was.carry) { var meta = $('.card__meta', c); meta.insertBefore(was.carry, $('.card__kpi', meta)); syncRow(c); }
    flash(c);
    UI.toast('계획으로 되돌렸어요', { label: '다시 한 일로', run: function () { toDone(c); flash(c); } });
  }

  /* 한 일 → 계획 되돌리기(카드 수정에서 구분을 바꿔 저장) */
  function toPlan(c, date, status) {
    c.classList.toggle('is-done', false); c.classList.add('is-plan'); c.setAttribute('draggable', 'true');
    var g = document.createElement('span'); g.className = 'card__grip'; g.setAttribute('aria-hidden', 'true'); g.textContent = '⋮⋮';
    c.insertBefore(g, c.firstChild);
    var main = $('.card__main', c); if (!$('.card__check', main)) main.insertAdjacentHTML('afterbegin', CHECK);
    var meta = $('.card__meta', c), how = $('.card__how', meta); if (how) meta.removeChild(how);
    var st = document.createElement('span'); st.textContent = status || '예정'; st.className = statusClass(st.textContent);
    meta.insertBefore(st, meta.firstChild);
    $('.card__date', meta).textContent = '목표 ' + md(fromIso(date));
    c.dataset.date = date;
    plan.insertBefore(c, topOf(plan));
    setCheck(c); syncRow(c); count();
  }

  function initDrag() {
    board.addEventListener('dragstart', function (e) {
      var c = e.target.closest && e.target.closest('#planCol .card[draggable="true"]');
      if (!c) return;
      /* CHG v1.1.0: 모바일에서는 카드 열기 버튼을 늘 보이고, 끌어 옮기기 대신 카드 패널의 구분 전환으로 한 일로 옮김 */
      /* CHG v1.3.0: 모바일에서도 완료 체크 한 번으로 옮긴다(패널의 구분 전환도 그대로 쓸 수 있음) */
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
      if (drag) complete(drag);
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
        syncRow(card);
      }
      function key(ev) { if (ev.key === 'Enter') { ev.preventDefault(); end(true); t.blur(); } else if (ev.key === 'Escape') { ev.stopPropagation(); end(false); } }
      function blur() { end(true); }
      t.addEventListener('keydown', key); t.addEventListener('blur', blur);
    });
  }

  /* 빠른 추가 — 끝 단어가 날짜 말(오늘·내일·모레, 한 일은 어제·그제)이나 요일이면 날짜로 */
  /* CHG v1.3.0: 한 일은 지난 날짜로 읽는다 — '어제', 요일은 오늘이거나 가장 가까운 지난 그 요일 */
  function parse(v, kind) {
    var w = v.trim().split(/\s+/), last = w[w.length - 1], d = new Date(TODAY), hit = false;
    var rel = kind === 'done' ? { '오늘': 0, '어제': -1, '그제': -2 } : { '오늘': 0, '내일': 1, '모레': 2 };
    if (w.length > 1 && Object.prototype.hasOwnProperty.call(rel, last)) { d.setDate(d.getDate() + rel[last]); hit = true; }
    else if (w.length > 1 && last.length === 1 && DAYS.indexOf(last) >= 0) {
      var diff = DAYS.indexOf(last) - d.getDay();
      d.setDate(d.getDate() + (kind === 'done' ? (diff > 0 ? diff - 7 : diff) : (diff + 7) % 7)); hit = true;
    }
    if (hit) w.pop();
    return { title: w.join(' '), date: iso(d) };
  }

  /* 과제 추천 — 제목에 규칙의 낱말이 있으면 그 과제. 영문 낱말은 단어 단위로 본다 */
  function recommend(title) {
    var t = ' ' + String(title).toLowerCase().replace(/[^0-9a-z가-힣]+/g, ' ') + ' ', i, j, w;
    for (i = 0; i < REC.length; i++) {
      for (j = 0; j < REC[i][1].length; j++) {
        w = REC[i][1][j];
        if (/^[a-z0-9]+$/.test(w) ? t.indexOf(' ' + w + ' ') > -1 : t.indexOf(w) > -1) return REC[i][0];
      }
    }
    return '';
  }

  /* CHG v1.3.0: 맨 위 빠른 추가 — 구분·제목·과제를 한 줄에서 정하고, 추가하기 전에 어떻게 적힐지 미리 보인다 */
  function quickKind() { return $('input[name="qKind"]:checked').value; }
  function quickKpi(title) { var sel = $('#qKpi').value; return sel === 'auto' ? recommend(title) : sel; }
  function quickHold() {
    var narrow = window.matchMedia && window.matchMedia('(max-width: 900px)').matches;
    $('#qTitle').placeholder = (narrow ? HOLD_NARROW : HOLD)[quickKind()];
  }
  function previewQuick() {
    var v = $('#qTitle').value.trim(), kind = quickKind(), hint = $('#qHint');
    quickHold();
    if (!v) { hint.textContent = TIP[kind]; return; }
    var p = parse(v, kind), k = quickKpi(p.title);
    function chip(cls, text) { var s = document.createElement('span'); s.className = cls; s.textContent = text; hint.appendChild(s); }
    hint.textContent = '';
    chip('qlog__pv', '추가하면');
    chip('chip', (kind === 'plan' ? '목표 ' : '완료 ') + mdw(fromIso(p.date)));
    chip(k ? 'chip chip--kpi' : 'chip chip--empty', k ? KPI[k] : '과제 미연결 · 기타·일상 업무');
    chip('chip', '주간 반영');
  }
  function quickAdd() {
    var inp = $('#qTitle'), v = inp.value.trim();
    if (!v) { inp.focus(); return; }
    var kind = quickKind(), p = parse(v, kind);
    addCard({ kind: kind, title: p.title, date: p.date, kpi: quickKpi(p.title), how: '빠른 추가' });
    inp.value = ''; $('#qKpi').value = 'auto'; previewQuick(); inp.focus();
    UI.toast(kind === 'plan' ? '계획에 추가했어요' : '한 일에 추가했어요');
  }
  function initQuick() {
    var inp = $('#qTitle');
    inp.addEventListener('input', previewQuick);
    inp.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault(); quickAdd();
    });
    $('#qAdd').addEventListener('click', quickAdd);
    $('#qKpi').addEventListener('change', previewQuick);
    $$('input[name="qKind"]').forEach(function (r) { r.addEventListener('change', previewQuick); });
    window.addEventListener('resize', quickHold);
    quickHold();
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
  /* CHG v1.3.0: 상세 항목(업무군·프로젝트·Action plan·관련 링크) 펼침 */
  function setMore(on) {
    moreOpen = on; // DEMO: 펼침 여부를 이 화면에서만 기억한다 | 교체: 사용자별 마지막 상태 저장·복원
    $('#fMore').hidden = !on; $('#fMoreBtn').setAttribute('aria-expanded', String(on));
    $('.more__caret', $('#fMoreBtn')).textContent = on ? '▾' : '▸';
  }
  function setProj(name) {
    var sel = $('#wgProj');
    if ($$('option', sel).some(function (o) { return o.value === name && name !== 'new'; })) sel.value = name;
  }
  function panelProj() {
    var v = $('#wgProj').value;
    return $('#fGroupSel').value === '기획·개발' && v !== 'new' ? v : '';
  }
  /* CHG v1.3.0: 과제 추천을 버튼 없이 — 새 카드는 과제를 직접 고르기 전까지 추천을 채워 두고, 이미 있는 카드는 과제 미연결일 때만 추천을 보인다 */
  function suggestKpi() {
    var k = recommend($('#fTitleIn').value), sel = $('#fKpiSel'), rec = $('#kpiRec');
    rec.hidden = true; $('#fKpiAuto').hidden = true;
    if (!editing) {
      if (kpiTouched) return;
      sel.value = k; $('#fKpiAuto').hidden = !k;
      if (PROJ[k]) setProj(PROJ[k]);
    } else if (k && !sel.value) {
      rec.textContent = '추천 · ' + KPI[k] + ' — 이 과제로'; rec.setAttribute('data-k', k); rec.hidden = false;
    }
  }
  function openPanel(card, kind) {
    editing = card || null; kpiTouched = false;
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
    setProj(card ? $('.card__proj', card).textContent : '업무관리 PoC');
    setMore(moreOpen);
    suggestKpi();
    UI.open('cardPanel');
    $('#fTitleIn').focus(); // CHG v1.3.0: 패널을 열면 바로 제목을 적을 수 있게(전에는 닫기 버튼에 초점이 갔음)
  }
  function save() {
    var title = $('#fTitleIn').value.trim();
    if (!title) { $('#fTitleIn').setAttribute('aria-invalid', 'true'); $('#fTitleIn').focus(); UI.toast('제목을 입력하세요'); return; }
    var kind = $('input[name="fKind"]:checked').value, kpi = $('#fKpiSel').value, on = $('#fWeeklyIn').checked;
    var date = $('#fDateIn').value || iso(TODAY), proj = panelProj();
    if (editing && $('#cardView').contains(editing)) {
      $('.card__title', editing).textContent = title;
      $('.card__weekly input', editing).checked = on;
      editing.dataset.kpi = kpi; editing.dataset.group = $('#fGroupSel').value;
      if (proj) $('.card__proj', editing).textContent = proj;
      var old = $('.card__kpi', editing); old.replaceWith(kpiChip(kpi));
      var wasPlan = editing.classList.contains('is-plan');
      if (!wasPlan && kind === 'plan') toPlan(editing, date, $('#fStatusSel').value);
      else if (wasPlan && kind === 'done') toDone(editing);
      else {
        if (wasPlan) { var st = $('.status', editing); st.textContent = $('#fStatusSel').value; st.className = statusClass(st.textContent); }
        editing.dataset.date = date; $('.card__date', editing).textContent = (wasPlan ? '목표 ' : '완료 ') + md(fromIso(date));
      }
      syncRow(editing);
    } else {
      addCard({ kind: kind, title: title, date: date, kpi: kpi, proj: proj, weekly: on, status: $('#fStatusSel').value, group: $('#fGroupSel').value, how: '직접 작성' });
    }
    count(); UI.close('cardPanel'); UI.toast('저장했어요');
  }
  function initPanel() {
    $('#addPlan').addEventListener('click', function () { openPanel(null, 'plan'); });
    $('#addDone').addEventListener('click', function () { openPanel(null, 'done'); });
    $$('#listAdd [data-add]').forEach(function (b) { b.addEventListener('click', function () { openPanel(null, b.getAttribute('data-add')); }); });
    board.addEventListener('click', function (e) {
      var ck = e.target.closest('.card__check');
      if (ck) { var cc = ck.closest('.card'); if (cc.classList.contains('is-plan')) complete(cc); else revert(cc); return; }
      var o = e.target.closest('.card__open');
      if (o) { openPanel(o.closest('.card')); return; }
      /* 리스트 행 제목 — 그 카드를 연다 */
      var r = e.target.closest('.row-title');
      if (r) {
        var tr = r.closest('tr'), card = cardOf(tr);
        if (card) openPanel(card); else openPanel(null, tr.getAttribute('data-kind'));
      }
    });
    /* 주간 반영을 바꾸면 요약 숫자와 다른 보기의 같은 카드도 맞춘다 */
    board.addEventListener('change', function (e) {
      if (e.target.type !== 'checkbox') return;
      var inCard = e.target.closest('#cardView .card'), inRow = e.target.closest('#listBody tr');
      if (inCard) syncRow(inCard);
      else if (inRow && cardOf(inRow)) $('.card__weekly input', cardOf(inRow)).checked = e.target.checked;
      else return;
      count();
    });
    /* 지난 목표일을 바꾸면 기존 목표일이 남고 변경 사유를 선택으로 적는다 */
    $('#fDateIn').addEventListener('change', function () {
      var past = origDate && fromIso(origDate) < TODAY && this.value !== origDate;
      $('#fDateOld').textContent = '기존 목표일(' + (origDate ? md(fromIso(origDate)) : '') + ')은 기록에 남아요.';
      $('#fDateReason').hidden = !past;
    });
    /* 카드 삭제 — 확인 후 */
    $('#cardDel').addEventListener('click', function () {
      if (!editing || !window.confirm('이 카드를 삭제할까요? 확정된 위클리에 들어간 내용은 바뀌지 않아요.')) return;
      var tr = rowOf(editing); if (tr) tr.parentNode.removeChild(tr);
      editing.parentNode.removeChild(editing); editing = null;
      count(); UI.close('cardPanel'); UI.toast('카드를 삭제했어요');
    });
    $$('input[name="fKind"]').forEach(function (r) { r.addEventListener('change', function () { setKind(r.value); }); });
    $('#fGroupSel').addEventListener('change', function () { setGroup(this.value); });
    $('#fTitleIn').addEventListener('input', function () { this.removeAttribute('aria-invalid'); suggestKpi(); });
    $('#fKpiSel').addEventListener('change', function () { kpiTouched = true; suggestKpi(); });
    $('#kpiRec').addEventListener('click', function () { $('#fKpiSel').value = this.getAttribute('data-k') || 'k2'; this.hidden = true; });
    $('#fMoreBtn').addEventListener('click', function () { setMore(!moreOpen); });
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
      var reason = $('#carryReason').value.trim(), ref = topOf(plan);
      $$('#carryList label').forEach(function (l) {
        if (!$('input', l).checked) return;
        var c = makeCard({ kind: 'plan', title: $('.carry-item__t', l).textContent, date: iso(TODAY), how: '' });
        var meta = $('.card__meta', c), chip = document.createElement('span');
        chip.className = 'chip chip--warn'; chip.textContent = '이월 1회';
        chip.title = $('.muted', l).textContent.replace('목표 ', '') + ' → ' + md(TODAY) + (reason ? ' · ' + reason : '');
        meta.insertBefore(chip, $('.card__kpi', meta));
        plan.insertBefore(c, ref); syncRow(c); flash(c);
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
    if (searching) closeAiFind(); // CHG v1.4.0: 주를 옮기거나 검색을 시작하면 과제 추천 결과를 닫는다(저장하지 않은 행은 버림)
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
  function clearSearch() { $('#searchKw').value = ''; searching = false; boardState(view === 'list' ? 'list' : 'default'); }
  /* CHG v1.3.0: 주 라벨 — 그 주 목요일이 속한 달의 몇째 주인지로 부른다(월~일) */
  function weekLabel(off) {
    var mon = new Date(TODAY); mon.setDate(mon.getDate() - (mon.getDay() + 6) % 7 + off * 7);
    var sun = new Date(mon); sun.setDate(mon.getDate() + 6);
    var thu = new Date(mon); thu.setDate(mon.getDate() + 3);
    return (thu.getMonth() + 1) + '월 ' + Math.ceil(thu.getDate() / 7) + '주차 (' + md(mon) + '~' + md(sun) + ')';
  }
  function goWeek(off) { closeAiFind(); weekOff = off; boardState(off === 0 ? 'default' : 'empty'); } // DEMO: 이번 주가 아니면 빈 주로 보인다 | 교체: 그 주의 카드 조회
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
    $('#quickLog').hidden = searching; // CHG v1.3.0: 검색 결과를 보는 동안에는 빠른 추가를 숨긴다(검색을 지우면 다시 보임)
    $('#emptyBox').hidden = !isEmpty;
    if (!isEmpty) weekOff = 0;
    $('#weekLabel').textContent = weekLabel(weekOff);
    $('#weekToday').hidden = searching || weekOff === 0;
    $('#carryNotice').hidden = isEmpty || searching;
    applySearch(kw);
    if (isEmpty) {
      $$('#cardView .card').forEach(function (c) { c.hidden = true; });
      $$('#listBody tr').forEach(function (tr) { tr.hidden = true; });
      $('#planCount').textContent = '0'; $('#doneCount').textContent = '0'; $('#statPlan').textContent = '0'; $('#statDone').textContent = '0'; $('#statWeekly').textContent = '0 / 0';
      $('#qTodayN').textContent = '0'; groupDone();
    } else count();
  }
  window.boardState = boardState;

  /* CHG v1.4.0: 보고 있는 주에 과제 미연결 카드가 있으면 'AI로 과제 찾기' 버튼과, 누르면 펼쳐지는 과제 추천 결과 목록(행마다 저장·모두 저장) */
  var aiBusy = false, aiSkip = {};
  function unlinked() {
    return $$('#cardView .card').filter(function (c) { return !c.hidden && $('.card__kpi', c).classList.contains('chip--empty') && !aiSkip[c.dataset.id]; });
  }
  function updateAiFind() {
    var box = $('#aiFind'); if (!box) return;
    var n = $$('#cardView .card').filter(function (c) { return !c.hidden && $('.card__kpi', c).classList.contains('chip--empty'); }).length;
    var off = /[?&]ai=off\b/.test(location.search); // DEMO: 주소에 ?ai=off면 연결 프로그램이 꺼진 안내 | 교체: 연결 프로그램·Claude Code·버전 상태에 따라 버튼 대신 안내
    box.hidden = searching || weekOff !== 0 || n === 0;
    $('#aiFindN').textContent = n;
    $('#aiFindBtn').hidden = off; $('#aiFindOff').hidden = !off;
  }
  function closeAiFind() { var r = $('#aiFindRes'); if (r) { r.hidden = true; $('#aiFindList').innerHTML = ''; } aiSkip = {}; }
  function kpiOptions(sel) {
    var h = '<option value="">과제 미연결</option>';
    Object.keys(KPI).forEach(function (k) { h += '<option value="' + k + '"' + (k === sel ? ' selected' : '') + '>' + KPI[k] + '</option>'; });
    return h;
  }
  var AI_PICK = { '협력사 정산 문의 회신': 'k1' }; // DEMO: 고정 추천(나머지는 확신 없음으로 비움) | 교체: 연결 프로그램 → 본인 Claude Code가 미연결 카드(최대 40건)와 내 과제 목록을 보고 고름
  function saveRow(li) {
    var c = $('#cardView .card[data-id="' + li.getAttribute('data-cid') + '"]'), k = $('select', li).value;
    if (!c || li.classList.contains('is-saved')) return;
    if (!$('.card__kpi', c).classList.contains('chip--empty')) { li.classList.add('is-saved'); $('.aifind__st', li).textContent = '이미 연결됨'; return; }
    if (k) { c.dataset.kpi = k; $('.card__kpi', c).replaceWith(kpiChip(k)); syncRow(c); } else aiSkip[c.dataset.id] = true;
    li.classList.add('is-saved'); $('select', li).disabled = true; $('.aifind__save', li).hidden = true;
    $('.aifind__st', li).textContent = k ? '저장했어요' : '미연결로 둠';
    count();
  }
  function initAiFind() {
    if (!$('#aiFind')) return;
    $('#aiFindBtn').addEventListener('click', function () {
      if (aiBusy) return;
      var b = this, cards = unlinked().slice(0, 40), label = b.innerHTML;
      aiBusy = true; b.disabled = true; b.textContent = 'AI가 과제를 찾고 있어요…';
      setTimeout(function () {
        aiBusy = false; b.disabled = false; b.innerHTML = label; updateAiFind();
        var list = $('#aiFindList'); list.innerHTML = '';
        cards.forEach(function (c) {
          var title = $('.card__title', c).textContent, pick = AI_PICK[title] || '';
          var li = document.createElement('li'); li.className = 'aifind__row'; li.setAttribute('data-cid', c.dataset.id);
          li.innerHTML = '<span class="kind kind--' + (c.classList.contains('is-plan') ? 'plan">계획' : 'done">한 일') + '</span><b class="aifind__t"></b>'
            + '<select class="select select--auto" aria-label="과제">' + kpiOptions(pick) + '</select>'
            + '<button type="button" class="btn btn--sm aifind__save">저장</button><span class="aifind__st muted"></span>';
          $('.aifind__t', li).textContent = title;
          list.appendChild(li);
        });
        var all = $$('#cardView .card').filter(function (c) { return !c.hidden && $('.card__kpi', c).classList.contains('chip--empty'); }).length;
        $('#aiFindOf').textContent = all > 40 ? '40건 중 ' + cards.length + '건' : cards.length + '건';
        $('#aiFindRes').hidden = false;
      }, 1200); // DEMO: 1.2초 뒤 고정 결과 | 교체: 요청을 만들고 연결 프로그램이 돌려준 결과를 받아 감(받아 간 요청·결과는 지움)
    });
    $('#aiFindList').addEventListener('click', function (e) { var s = e.target.closest('.aifind__save'); if (s) saveRow(s.closest('li')); });
    $('#aiFindAll').addEventListener('click', function () { $$('#aiFindList li').forEach(saveRow); UI.toast('과제 연결을 저장했어요'); });
    $('#aiFindClose').addEventListener('click', closeAiFind);
    updateAiFind();
  }

  function initView() {
    $('#toCard').addEventListener('click', function () { view = 'card'; boardState(searching ? 'search' : 'card'); });
    $('#toList').addEventListener('click', function () { boardState('list'); });
    // DEMO: 보기 선택을 기억하지 않는다 | 교체: 사용자별 마지막 보기 저장·복원
    $('#searchGo').addEventListener('click', function () { boardState('search'); });
    $('#searchKw').addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.isComposing) $('#searchGo').click(); });
    $('#searchClear').addEventListener('click', clearSearch);
    $('#weekNext').addEventListener('click', function () { goWeek(weekOff + 1); });
    $('#weekPrev').addEventListener('click', function () { goWeek(weekOff - 1); });
    $('#monthNext').addEventListener('click', function () { goWeek(weekOff + 4); });
    $('#monthPrev').addEventListener('click', function () { goWeek(weekOff - 4); });
    $('#weekToday').addEventListener('click', function () { goWeek(0); });
    /* CHG v1.3.0: 리스트의 '한 일로'도 카드의 완료 체크와 같은 동작(두 보기가 함께 바뀌고 되돌릴 수 있음) */
    $('#listBody').addEventListener('click', function (e) {
      var b = e.target.closest('.row-done'); if (!b) return;
      var c = cardOf(b.closest('tr')); if (c) complete(c);
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    initAiFind();
    board = $('#board'); plan = $('#planCol'); done = $('#doneCol');
    $('#qTodayD').textContent = mdw(TODAY);
    linkRows(); $$('#cardView .card').forEach(setCheck);
    initDrag(); initTitleEdit(); initQuick(); initPanel(); initCarry(); initView(); count();
  });
})();
