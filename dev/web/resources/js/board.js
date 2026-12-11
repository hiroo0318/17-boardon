/* 내 업무 보드(SW-WB-02-00) — 카드 API 연결 */
(function () {
  var HINT = '체크하면 팀장 등 소속 직책자가 위클리에서 이 카드의 업무 내역·관련 링크까지 봅니다.';
  var WG = { plan_dev: '기획·개발', sales: '영업·제휴', ops: '운영·정산·CS', staff: '스탭·지원' };
  var WG_CODE = { '기획·개발': 'plan_dev', '영업·제휴': 'sales', '운영·정산·CS': 'ops', '스탭·지원': 'staff' };
  var HOW = { direct: '직접 작성', quick: '빠른 추가', mcp: 'AI에서 올림', import: '업무 가져오기', recurring: '반복 업무' };
  var SRC = { sent_mail: '보낸 메일', recv_mail: '받은 메일', jira: 'Jira', wiki: '위키' };
  var STATUS_CLS = { '진행중': 'status--doing', '회신대기': 'status--wait', '이슈': 'status--issue' };
  var DAYS = '일월화수목금토';
  var TIP = {
    done: '제목만 적으면 날짜·과제·주간 반영은 자동이에요. 끝에 ‘어제’나 요일을 붙이면 그 날짜로 적혀요.',
    plan: '제목만 적으면 과제·주간 반영은 자동이에요. 끝에 ‘내일’이나 요일을 붙이면 그 날이 목표일이 돼요.'
  };
  var HOLD = { done: '오늘 한 일을 적고 Enter (예: 주간 회의 참석)', plan: '새 계획을 적고 Enter (예: 회의록 정리 금)' };
  var HOLD_NARROW = { done: '오늘 한 일 적기', plan: '새 계획 적기' };

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var board, plan, done, drag = null;
  var S = { week: null, cards: [], tasks: [], structure: null, projects: [], searching: false, view: 'card',
            editing: null, pendingLinks: [], origDate: '', kpiTouched: false, moreOpen: false, flash: null };

  /* ───── 날짜 ───── */
  function today() { var d = new Date(); d.setHours(0, 0, 0, 0); return d; }
  function iso(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function parseIso(s) { var p = s.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function md(s) { if (!s) return ''; var d = typeof s === 'string' ? parseIso(s) : s; return (d.getMonth() + 1) + '/' + d.getDate(); }
  function hm(ts) { if (!ts) return ''; var d = new Date(ts); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function weekStart(d) { var x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
  function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
  /* 주차는 그 주 목요일이 속한 달 기준(퍼블 예시: 11/30~12/6 = 12월 1주차) */
  function weekName(ws) { var th = addDays(ws, 3); return (th.getMonth() + 1) + '월 ' + Math.ceil(th.getDate() / 7) + '주차'; }
  function weekLabel(ws) { return weekName(ws) + ' (' + md(ws) + '~' + md(addDays(ws, 6)) + ')'; }
  function cardDate(c) { return c.kind === 'plan' ? c.target_date : c.done_date; }
  function mdw(d) { return md(d) + '(' + DAYS[d.getDay()] + ')'; }

  function taskLabel(id) {
    var t = S.tasks.find(function (x) { return x.id === id; });
    return t ? '과제 ' + t.seq + ' ' + t.name : '과제 미연결';
  }
  function fail(e) { UI.toast(e.message || '처리하지 못했어요'); }

  /* ───── 카드 그리기 ───── */
  function carryChip(c) {
    var log = (c.carry_log || []).filter(function (g) { return g.is_carry; });
    var w = document.createElement('span'); w.className = 'carry-chip';
    var b = document.createElement('button'); b.type = 'button'; b.className = 'chip chip--warn carry-btn';
    b.textContent = '이월 ' + c.carry_count + '회';
    var pop = document.createElement('span'); pop.className = 'carry-chip__pop'; pop.setAttribute('role', 'tooltip'); pop.hidden = true;
    pop.textContent = log.map(function (g) { return md(g.old) + ' → ' + md(g.new) + (g.reason ? ' · ' + g.reason : ''); }).join(' / ');
    w.appendChild(b); w.appendChild(pop);
    return w;
  }

  function makeCard(c) {
    var a = document.createElement('article');
    a.className = 'card ' + (c.kind === 'plan' ? 'is-plan' : 'is-done');
    a.dataset.id = c.id;
    if (c.kind === 'plan') a.setAttribute('draggable', 'true');
    a.innerHTML = (c.kind === 'plan' ? '<span class="card__grip" aria-hidden="true">⋮⋮</span>' : '') +
      '<div class="card__top"><span class="card__proj"></span><span class="card__wk" hidden></span>' +
      '<label class="check card__weekly"><input type="checkbox">주간 반영</label>' +
      '<button type="button" class="btn--icon card__open" aria-label="카드 열기">›</button></div>' +
      '<div class="card__main"><button type="button" class="card__check"></button><div class="card__title" tabindex="0"></div></div><div class="card__meta"></div>';
    var ck = $('.card__check', a), lbl = c.kind === 'plan' ? '완료 — 한 일로 옮기기' : '계획으로 되돌리기';
    ck.setAttribute('aria-label', lbl); ck.title = lbl;
    if (S.flash === c.id) a.classList.add('is-flash');
    $('.card__proj', a).textContent = c.key_value || '';
    if (S.searching) { var wk = $('.card__wk', a); wk.hidden = false; wk.textContent = '· ' + weekName(weekStart(parseIso(cardDate(c)))); }
    $('.card__weekly', a).title = HINT;
    $('.card__weekly input', a).checked = c.weekly_include;
    $('.card__title', a).textContent = c.title;
    var meta = $('.card__meta', a);
    function add(cls, text) { var s = document.createElement('span'); s.className = cls; s.textContent = text; meta.appendChild(s); return s; }
    if (c.kind === 'plan') {
      add('status ' + (STATUS_CLS[c.status] || ''), c.status);
      add('card__date', '목표 ' + md(c.target_date));
      if (c.carry_count > 0) meta.appendChild(carryChip(c));
    } else {
      add('card__date', '완료 ' + md(c.done_date));
      add('card__how', c.moved_at ? hm(c.moved_at) + ' 계획에서 이동' : hm(c.created_at) + ' ' + (HOW[c.creation_method] || ''));
    }
    if (c.source) {
      var src = add('card__src', '출처: ' + (SRC[c.source.type] || c.source.type) + ' ');
      if (c.source.url) { var l = document.createElement('a'); l.href = c.source.url; l.target = '_blank'; l.rel = 'noopener'; l.textContent = '원문'; src.appendChild(l); }
    }
    (c.links || []).forEach(function (k) { if (k.jira_key) add('chip chip--link', k.jira_key); });
    add(c.task_id ? 'chip chip--kpi card__kpi' : 'chip chip--empty card__kpi', taskLabel(c.task_id));
    return a;
  }

  function makeRow(c) {
    var tr = document.createElement('tr'); tr.dataset.kind = c.kind; tr.dataset.id = c.id;
    var carry = c.carry_count > 0 ? ' <span class="carry-txt">이월 ' + c.carry_count + '회</span>' : '';
    tr.innerHTML = '<td><span class="kind kind--' + c.kind + '">' + (c.kind === 'plan' ? '계획' : '한 일') + '</span></td>' +
      '<td><button type="button" class="row-title"></button></td><td class="c-key"></td>' +
      '<td>' + (c.kind === 'plan' ? '<span class="status ' + (STATUS_CLS[c.status] || '') + '"></span>' : '') + '</td>' +
      '<td>' + md(c.target_date) + carry + '</td><td class="c-done">' + (c.kind === 'done' ? md(c.done_date) : '') + '</td>' +
      '<td class="c-kpi' + (c.task_id ? '' : ' muted') + '"></td>' +
      '<td><input type="checkbox" class="row-weekly" aria-label="주간 반영" title="' + HINT + '"' + (c.weekly_include ? ' checked' : '') + '></td>' +
      '<td class="c-move">' + (c.kind === 'plan' ? '<button type="button" class="btn btn--sm row-done">한 일로</button>' : '<button type="button" class="btn btn--sm btn--ghost row-plan">계획으로</button>') + '</td>';
    $('.row-title', tr).textContent = c.title;
    $('.c-key', tr).textContent = c.key_value || '';
    if (c.kind === 'plan') $('.status', tr).textContent = c.status;
    $('.c-kpi', tr).textContent = taskLabel(c.task_id);
    return tr;
  }

  function render() {
    $$('.card, .day-head', board).forEach(function (x) { x.remove(); });
    var list = S.cards.slice();
    var plans = list.filter(function (c) { return c.kind === 'plan'; }).sort(function (a, b) { return a.target_date < b.target_date ? -1 : 1; });
    var dones = list.filter(function (c) { return c.kind === 'done'; }).sort(function (a, b) { return a.done_date < b.done_date ? -1 : 1; });
    plans.forEach(function (c) { plan.appendChild(makeCard(c)); });
    /* 한 일은 오늘·어제·그 전으로 묶는다(검색 중에는 묶지 않음, 02 ⑤) */
    var tIso = iso(today()), yIso = iso(addDays(today(), -1));
    function dayKey(c) { return c.done_date === tIso ? 0 : c.done_date === yIso ? 1 : 2; }
    if (!S.searching) dones.sort(function (a, b) { return dayKey(a) - dayKey(b) || (a.done_date < b.done_date ? 1 : a.done_date > b.done_date ? -1 : 0); });
    var lastKey = -1, names = ['오늘 ' + mdw(today()), '어제 ' + mdw(addDays(today(), -1)), '그 전'];
    dones.forEach(function (c) {
      var k = dayKey(c);
      if (!S.searching && k !== lastKey) {
        var h = document.createElement('div'); h.className = 'day-head'; h.textContent = names[k] + ' ';
        var n = document.createElement('span'); n.textContent = dones.filter(function (x) { return dayKey(x) === k; }).length + '건';
        h.appendChild(n); done.appendChild(h); lastKey = k;
      }
      done.appendChild(makeCard(c));
    });
    S.flash = null;
    $('#qTodayD').textContent = mdw(today());
    $('#qTodayN').textContent = dones.filter(function (c) { return c.done_date === tIso; }).length;
    var body = $('#listBody'); body.innerHTML = '';
    plans.concat(dones).forEach(function (c) { body.appendChild(makeRow(c)); });

    $('#planCount').textContent = plans.length; $('#doneCount').textContent = dones.length;
    if (!S.searching) {
      $('#statPlan').textContent = plans.length; $('#statDone').textContent = dones.length;
      $('#statWeekly').textContent = list.filter(function (c) { return c.weekly_include; }).length + ' / ' + list.length;
    }
    $('#searchCount').textContent = list.length;
    $('#noResult').hidden = !(S.searching && list.length === 0);
    $('#emptyBox').hidden = S.searching || list.length > 0;
    $('#quickLog').hidden = S.searching;
    if (window.BoardonAiTask) BoardonAiTask.update(S.cards, S.tasks, reload, S.searching, +S.week);
  }

  function applyView() {
    var isList = S.view === 'list';
    board.dataset.view = isList ? 'list' : 'card';
    $('#toCard').setAttribute('aria-pressed', String(!isList)); $('#toList').setAttribute('aria-pressed', String(isList));
    $('#cardView').hidden = isList;
    $('#listView').hidden = !isList; $('#listAdd').hidden = !isList || S.searching;
    $('#searchResult').hidden = !S.searching;
    $('#weekNav').hidden = S.searching; $('#weekStats').hidden = S.searching;
    var isNow = +S.week === +weekStart(today());
    $('#weekNow').hidden = S.searching || !isNow;
    $('#weekToday').hidden = S.searching || isNow;
    $('#weekLabel').textContent = weekLabel(S.week);
  }

  /* ───── 불러오기 ───── */
  async function loadWeek() {
    S.searching = false;
    S.cards = await Boardon.rpc('list_cards', { p_week_start: iso(S.week) });
    applyView(); render(); loadCarry();
  }
  async function reload() { if (S.searching) await runSearch(); else await loadWeek(); }
  window.addEventListener('boardon:uploaded', function () { reload().catch(function () {}); });   // AI 창에서 카드를 올리면 바로 다시 불러온다

  async function loadCarry() {
    var box = $('#carryNotice');
    if (+S.week !== +weekStart(today())) { box.hidden = true; return; }
    var list = await Boardon.rpc('carry_candidates');
    box.hidden = list.length === 0;
    $('#carryCount').textContent = list.length + '건';
    var wrap = $('#carryList'); wrap.innerHTML = '';
    list.forEach(function (c) {
      var l = document.createElement('label'); l.className = 'carry-item';
      l.innerHTML = '<input type="checkbox" checked><span class="carry-item__t"></span><span class="muted"></span>';
      $('input', l).value = c.id;
      $('.carry-item__t', l).textContent = c.title;
      $('.muted', l).textContent = '목표 ' + md(c.target_date);
      wrap.appendChild(l);
    });
  }

  async function runSearch() {
    S.searching = true;
    var kw = $('#searchKw').value.trim(), key = $('#searchProj').value;
    S.cards = await Boardon.rpc('search_cards', { p_keyword: kw || null, p_key: key || null,
      p_from: $('#searchFrom').value || null, p_to: $('#searchTo').value || null });
    var dt = $('#searchDt').value;
    if (dt === 'due') S.cards = S.cards.filter(function (c) { return c.kind === 'plan'; });
    if (dt === 'done') S.cards = S.cards.filter(function (c) { return c.kind === 'done'; });
    var range = ($('#searchFrom').value || $('#searchTo').value) ? md($('#searchFrom').value) + '~' + md($('#searchTo').value) : '전체 기간';
    $('#searchCond').textContent = (kw ? "'" + kw + "' · " : '') + (key ? key + ' · ' : '') + $('#searchDt').selectedOptions[0].textContent + ' · ' + range;
    applyView(); render();
  }

  function byId(id) { return S.cards.find(function (c) { return c.id === id; }); }

  /* 카드 한 장 고치기 — 제목은 늘 같이 보낸다(필수) */
  async function patch(c, fields) {
    var p = Object.assign({ title: c.title }, fields);
    try { await Boardon.rpc('save_card', { p_id: c.id, p: p }); await reload(); }
    catch (e) { fail(e); await reload(); }
  }

  /* ○ 한 번으로 한 일로, 알림의 '되돌리기'로 바로 되돌림. 한 일의 ✓를 다시 누르면 계획으로(02 ⑦㊳) */
  async function move(id, to, quiet) {
    try { await Boardon.rpc('move_card', { p_id: id, p_to: to, p_source: '계획에서 이동' }); }
    catch (e) { fail(e); await reload(); return false; }
    S.flash = id; await reload();
    if (quiet) return true;
    if (to === 'done') UI.toast('한 일로 옮겼어요', { label: '되돌리기', run: function () { move(id, 'plan', true); } });
    else UI.toast('계획으로 되돌렸어요', { label: '다시 한 일로', run: function () { move(id, 'done', true); } });
    return true;
  }
  function moveToDone(id) { return move(id, 'done'); }

  /* ───── 끌어 옮기기 ───── */
  function initDrag() {
    board.addEventListener('dragstart', function (e) {
      var c = e.target.closest && e.target.closest('#planCol .card[draggable="true"]');
      if (!c) return;
      /* 모바일에서는 끌어 옮기지 않고 카드 패널의 구분 전환으로 옮긴다(02 ⑦) */
      if (window.matchMedia && window.matchMedia('(max-width: 900px)').matches) { e.preventDefault(); return; }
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
      if (drag) { var id = drag.dataset.id; drag = null; moveToDone(id); }
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && drag) { drag.classList.remove('is-dragging'); drag = null; } });
  }

  /* ───── 제목 바로 고치기 ───── */
  function initTitleEdit() {
    board.addEventListener('click', function (e) {
      var t = e.target.closest('#cardView .card__title');
      if (!t || t.isContentEditable) return;
      var card = t.closest('.card'), old = t.textContent, wasDrag = card.getAttribute('draggable');
      card.removeAttribute('draggable'); t.contentEditable = 'true'; t.focus();
      function end(save) {
        t.removeEventListener('keydown', key); t.removeEventListener('blur', blur);
        t.contentEditable = 'false'; if (wasDrag) card.setAttribute('draggable', 'true');
        var v = t.textContent.trim();
        if (!save || !v || v === old) { t.textContent = old; return; }
        var c = byId(card.dataset.id); c.title = v; patch(c, {});
      }
      function key(ev) { if (ev.key === 'Enter') { ev.preventDefault(); t.blur(); } else if (ev.key === 'Escape') { ev.stopPropagation(); t.textContent = old; t.blur(); } }
      function blur() { end(true); }
      t.addEventListener('keydown', key); t.addEventListener('blur', blur);
    });
  }

  /* ───── 맨 위 빠른 추가 — 구분·제목·과제를 한 줄에서(02 ㉕). 끝 낱말이 날짜면 그 날로 ───── */
  function parse(v, kind) {
    var w = v.trim().split(/\s+/), last = w[w.length - 1], d = today(), hit = false;
    var rel = kind === 'done' ? { '오늘': 0, '어제': -1, '그제': -2 } : { '오늘': 0, '내일': 1, '모레': 2 };
    if (w.length > 1 && Object.prototype.hasOwnProperty.call(rel, last)) { d = addDays(d, rel[last]); hit = true; }
    else if (w.length > 1 && last.length === 1 && DAYS.indexOf(last) >= 0) {
      /* 한 일은 오늘이거나 가장 가까운 지난 그 요일, 계획은 오늘이거나 다가오는 그 요일 */
      var diff = DAYS.indexOf(last) - d.getDay();
      d = addDays(d, kind === 'done' ? (diff > 0 ? diff - 7 : diff) : (diff + 7) % 7); hit = true;
    }
    if (hit) w.pop();
    return { title: w.join(' '), date: iso(d) };
  }
  /* 과제 추천 — 규칙: 과제 이름의 낱말(2자 이상)이 제목에 있으면 그 과제. AI 추천의 실행 계정·경로는 미정(02 ⑯) */
  function recommend(title) {
    var t = String(title || '').toLowerCase(), best = '', score = 0;
    S.tasks.forEach(function (k) {
      var n = 0;
      String(k.name || '').toLowerCase().split(/[^0-9a-z가-힣]+/).forEach(function (w) { if (w.length >= 2 && t.indexOf(w) > -1) n += w.length; });
      if (n > score) { score = n; best = k.id; }
    });
    return best;
  }
  function quickKind() { return $('input[name="qKind"]:checked').value; }
  function quickKpi(title) { var v = $('#qKpi').value; return v === 'auto' ? recommend(title) : v; }
  function quickHold() {
    var narrow = window.matchMedia && window.matchMedia('(max-width: 900px)').matches;
    $('#qTitle').placeholder = (narrow ? HOLD_NARROW : HOLD)[quickKind()];
  }
  function previewQuick() {
    var v = $('#qTitle').value.trim(), kind = quickKind(), hint = $('#qHint');
    quickHold();
    if (!v) { hint.textContent = TIP[kind]; return; }
    var p = parse(v, kind), k = quickKpi(p.title);
    function chip(cls, text) { var x = document.createElement('span'); x.className = cls; x.textContent = text; hint.appendChild(x); }
    hint.textContent = '';
    chip('qlog__pv', '추가하면');
    chip('chip', (kind === 'plan' ? '목표 ' : '완료 ') + mdw(parseIso(p.date)));
    chip(k ? 'chip chip--kpi' : 'chip chip--empty', k ? taskLabel(k) : '과제 미연결 · 기타·일상 업무');
    chip('chip', '주간 반영');
  }
  async function quickAdd() {
    var inp = $('#qTitle'), v = inp.value.trim();
    if (!v || !S.structure) { inp.focus(); return; }
    var kind = quickKind(), p = parse(v, kind);
    if (!p.title) { inp.focus(); return; }
    var body = { kind: kind, work_group: S.structure.default_work_group, title: p.title, creation_method: 'quick',
                 task_id: quickKpi(p.title) || null };
    body[kind === 'plan' ? 'target_date' : 'done_date'] = p.date;
    inp.value = ''; $('#qKpi').value = 'auto'; previewQuick(); inp.focus();
    try {
      var nc = await Boardon.rpc('save_card', { p_id: null, p: body });
      S.flash = nc && nc.id;
      /* 다른 주의 날짜면 그 주로 옮겨 보인다 */
      var ws = weekStart(parseIso(p.date)); if (!S.searching && +ws !== +S.week) S.week = ws;
      UI.toast(kind === 'plan' ? '계획에 추가했어요' : '한 일에 추가했어요');
    } catch (err) { fail(err); }
    await reload();
  }
  function fillQuickKpi() {
    var s = $('#qKpi'); s.innerHTML = '';
    s.appendChild(new Option('과제 자동 연결', 'auto'));
    S.tasks.forEach(function (t) { s.appendChild(new Option('과제 ' + t.seq + ' · ' + t.name, t.id)); });
    s.appendChild(new Option('과제 미연결', ''));
    s.value = 'auto';
  }
  function initQuick() {
    var inp = $('#qTitle');
    inp.addEventListener('input', previewQuick);
    inp.addEventListener('keydown', function (e) { if (e.key !== 'Enter' || e.isComposing) return; e.preventDefault(); quickAdd(); });
    $('#qAdd').addEventListener('click', quickAdd);
    $('#qKpi').addEventListener('change', previewQuick);
    $$('input[name="qKind"]').forEach(function (r) { r.addEventListener('change', previewQuick); });
    window.addEventListener('resize', quickHold);
    previewQuick();
  }

  /* ───── 카드 패널 ───── */
  function fieldsOf(group) {
    return (S.structure.fields || []).filter(function (f) { return f.work_group === group; });
  }
  function renderWgFields(group, values) {
    var box = $('#fWgFields'); box.innerHTML = '';
    var fs = fieldsOf(group);
    box.hidden = fs.length === 0;
    fs.forEach(function (f) {
      var wrap = document.createElement('div'); wrap.className = 'field' + (f.input_type === 'longtext' ? ' span2' : '');
      var id = 'wg_' + f.id, v = values && values[f.id] != null ? values[f.id] : '';
      var lab = document.createElement('label'); lab.className = 'field__label'; lab.htmlFor = id; lab.textContent = f.name;
      wrap.appendChild(lab);
      var el;
      var opts = f.options || (f.is_key && group === 'plan_dev' ? S.projects.map(function (p) { return p.name; }) : null);
      if (f.input_type === 'select' || opts) {
        el = document.createElement('select'); el.className = 'select';
        el.appendChild(new Option('선택', ''));
        (opts || []).forEach(function (o) { el.appendChild(new Option(o, o)); });
        if (f.is_key && group === 'plan_dev') el.appendChild(new Option('+ 새 프로젝트', '__new'));
        el.value = v;
        el.addEventListener('change', async function () {
          if (el.value !== '__new') return;
          var name = (window.prompt('새 프로젝트 이름') || '').trim();
          if (!name) { el.value = ''; return; }
          try { await Boardon.rpc('add_project', { p_name: name }); S.projects = await Boardon.rpc('my_projects'); } catch (e) { fail(e); }
          var vals = collectWg(); vals[f.id] = name; renderWgFields(group, vals); fillSearchProj();
        });
      } else if (f.input_type === 'longtext') {
        el = document.createElement('textarea'); el.className = 'textarea'; el.rows = 2; el.value = v;
      } else {
        el = document.createElement('input'); el.className = 'input';
        el.type = { number: 'number', date: 'date', link: 'url', checkbox: 'checkbox' }[f.input_type] || 'text';
        if (el.type === 'checkbox') el.checked = !!v; else el.value = v;
        if (el.type === 'text') el.placeholder = '선택';
      }
      el.id = id; el.dataset.fid = f.id; if (f.is_key) el.dataset.key = '1';
      wrap.appendChild(el); box.appendChild(wrap);
    });
  }
  function collectWg() {
    var out = {};
    $$('#fWgFields [data-fid]').forEach(function (el) {
      var v = el.type === 'checkbox' ? el.checked : el.value;
      if (v !== '' && v !== '__new' && v !== false) out[el.dataset.fid] = v;
    });
    return out;
  }
  function keyValue() { var el = $('#fWgFields [data-key]'); return el && el.value !== '__new' ? el.value || null : null; }

  function setKind(kind) {
    $$('input[name="fKind"]').forEach(function (r) { r.checked = r.value === kind; });
    $('#fDateLabel').textContent = kind === 'plan' ? '목표일' : '완료일';
    $('#fStatus').hidden = kind !== 'plan';
  }
  function fillTaskSelect(sel) {
    var s = $('#fKpiSel'); s.innerHTML = '';
    S.tasks.forEach(function (t) { s.appendChild(new Option('과제 ' + t.seq + ' · ' + t.name, t.id)); });
    s.appendChild(new Option('과제 미연결', ''));
    s.value = sel || '';
    $('#fKpiNone').hidden = S.tasks.length > 0;
  }
  function fillActionItems(taskId, sel) {
    var s = $('#fApSel'); s.innerHTML = ''; s.appendChild(new Option('Action plan (선택)', ''));
    var t = S.tasks.find(function (x) { return x.id === taskId; });
    (t ? t.action_items : []).forEach(function (a, i) { s.appendChild(new Option((i + 1) + '. ' + a.text, a.id)); });
    s.value = sel || ''; $('#fAp').hidden = !t || !t.action_items.length;
  }
  function renderLinks(c) {
    var box = $('#fLinkList'); box.innerHTML = '';
    var links = c ? c.links : S.pendingLinks;
    links.forEach(function (l, i) {
      var s = document.createElement('span'); s.className = 'chip chip--link';
      s.textContent = l.jira_key ? l.jira_key + (l.jira_title ? ' ' + l.jira_title + ' · ' + (l.jira_status || '') : ' · 정보 대기') : l.url;
      var x = document.createElement('button'); x.type = 'button'; x.className = 'link-x'; x.setAttribute('aria-label', '링크 빼기'); x.textContent = '✕';
      x.dataset.id = l.id || ''; x.dataset.idx = i;
      s.appendChild(x); box.appendChild(s);
    });
  }

  /* 상세 항목(업무군·프로젝트·Action plan·관련 링크) 접기 — 이 화면에서 마지막 상태를 기억 */
  function setMore(on) {
    S.moreOpen = on;
    $('#fMore').hidden = !on; $('#fMoreBtn').setAttribute('aria-expanded', String(on));
    $('.more__caret', $('#fMoreBtn')).textContent = on ? '▾' : '▸';
  }
  /* 과제 추천 — 버튼 없이: 새 카드는 직접 고르기 전까지 추천을 채우고, 이미 있는 카드는 미연결일 때만 칩으로 */
  function suggestKpi() {
    var k = recommend($('#fTitleIn').value), sel = $('#fKpiSel'), rec = $('#kpiRec');
    rec.hidden = true; $('#fKpiAuto').hidden = true;
    if (!S.editing) {
      if (S.kpiTouched) return;
      if (sel.value !== k) { sel.value = k; fillActionItems(k, ''); }
      $('#fKpiAuto').hidden = !k;
    } else if (k && !sel.value) {
      rec.textContent = '추천 · ' + taskLabel(k) + ' — 이 과제로'; rec.dataset.k = k; rec.hidden = false;
    }
  }
  function openPanel(c, kind) {
    S.editing = c || null; S.pendingLinks = []; S.kpiTouched = false;
    var k = c ? c.kind : kind;
    $('#cardPanelTitle').textContent = c ? '업무 카드' : (k === 'plan' ? '새 계획' : '새 한 일');
    setKind(k);
    var group = c ? c.work_group : S.structure.default_work_group;
    $('#fGroupSel').value = WG[group];
    renderWgFields(group, c ? c.field_values : null);
    $('#fTitleIn').value = c ? c.title : ''; $('#fTitleIn').removeAttribute('aria-invalid');
    $('#fBody').value = c ? c.body || '' : '';
    $('#fDateIn').value = c ? cardDate(c) : iso(today());
    S.origDate = c && c.kind === 'plan' ? c.target_date : '';
    $('#fDateReason').hidden = true; $('#fDateReasonIn').value = '';
    $('#cardDel').hidden = !c;
    $('#fStatusSel').value = c && c.status ? c.status : '예정';
    fillTaskSelect(c ? c.task_id : '');
    fillActionItems(c ? c.task_id : '', c ? c.action_item_id : '');
    $('#fWeeklyIn').checked = c ? c.weekly_include : true;
    renderLinks(c);
    /* 상세 항목에 값이 있으면 펼쳐서 보임 */
    var filled = c && (c.action_item_id || (c.links || []).length || c.key_value);
    setMore(S.moreOpen || !!filled);
    suggestKpi();
    UI.open('cardPanel');
    $('#fTitleIn').focus();
  }

  async function save() {
    var title = $('#fTitleIn').value.trim();
    if (!title) { $('#fTitleIn').setAttribute('aria-invalid', 'true'); $('#fTitleIn').focus(); UI.toast('제목을 입력하세요'); return; }
    var kind = $('input[name="fKind"]:checked').value, date = $('#fDateIn').value;
    var p = { kind: kind, work_group: WG_CODE[$('#fGroupSel').value], title: title, body: $('#fBody').value,
      status: kind === 'plan' ? $('#fStatusSel').value : null, task_id: $('#fKpiSel').value || null,
      action_item_id: $('#fApSel').value || null, weekly_include: $('#fWeeklyIn').checked,
      field_values: collectWg(), key_value: keyValue() };
    var c = S.editing;
    try {
      if (c) {
        if (c.kind !== kind) await Boardon.rpc('move_card', { p_id: c.id, p_to: kind, p_source: '계획에서 이동' });
        if (kind === 'plan') { p.target_date = date; if (!$('#fDateReason').hidden) p.date_reason = $('#fDateReasonIn').value.trim() || null; }
        else if (c.kind === 'done') p.done_date = date;   /* 계획→한 일로 옮긴 경우 완료일은 오늘 */
        await Boardon.rpc('save_card', { p_id: c.id, p: p });
      } else {
        p[kind === 'plan' ? 'target_date' : 'done_date'] = date; p.creation_method = 'direct';
        var nc = await Boardon.rpc('save_card', { p_id: null, p: p });
        for (var i = 0; i < S.pendingLinks.length; i++) {
          await Boardon.rpc('add_card_link', { p_card: nc.id, p_url: S.pendingLinks[i].url || null, p_jira_key: S.pendingLinks[i].jira_key || null });
        }
      }
      UI.close('cardPanel'); UI.toast('저장했어요');
    } catch (e) {
      if (e.code === 'TITLE_REQUIRED') { $('#fTitleIn').setAttribute('aria-invalid', 'true'); }
      fail(e); return;
    }
    await reload();
  }

  function initPanel() {
    $('#addPlan').addEventListener('click', function () { openPanel(null, 'plan'); });
    $('#addDone').addEventListener('click', function () { openPanel(null, 'done'); });
    $$('#listAdd [data-add]').forEach(function (b) { b.addEventListener('click', function () { openPanel(null, b.getAttribute('data-add')); }); });
    board.addEventListener('click', function (e) {
      var ck = e.target.closest('.card__check');
      if (ck) { var cd = ck.closest('.card'); ck.disabled = true; move(cd.dataset.id, cd.classList.contains('is-plan') ? 'done' : 'plan'); return; }
      var o = e.target.closest('.card__open');
      if (o) { openPanel(byId(o.closest('.card').dataset.id)); return; }
      var r = e.target.closest('.row-title');
      if (r) { openPanel(byId(r.closest('tr').dataset.id)); return; }
      var cb = e.target.closest('.carry-btn');
      if (cb) { var pop = cb.nextElementSibling; pop.hidden = !pop.hidden; cb.setAttribute('aria-expanded', String(!pop.hidden)); }
    });
    board.addEventListener('change', function (e) {
      var w = e.target.closest('.card__weekly input, .row-weekly');
      if (!w) return;
      var id = (w.closest('.card') || w.closest('tr')).dataset.id;
      patch(byId(id), { weekly_include: w.checked });
    });
    /* 지난 목표일을 바꾸면 기존 목표일이 남고 변경 사유를 선택으로 적는다(02 ⑮) */
    $('#fDateIn').addEventListener('change', function () {
      var past = S.origDate && parseIso(S.origDate) < today() && this.value !== S.origDate;
      $('#fDateOld').textContent = '기존 목표일(' + md(S.origDate) + ')은 기록에 남아요.';
      $('#fDateReason').hidden = !past;
    });
    $('#cardDel').addEventListener('click', async function () {
      if (!S.editing || !window.confirm('이 카드를 삭제할까요? 확정된 위클리에 들어간 내용은 바뀌지 않아요.')) return;
      try { await Boardon.rpc('delete_card', { p_id: S.editing.id }); UI.close('cardPanel'); UI.toast('카드를 삭제했어요'); }
      catch (e) { fail(e); }
      await reload();
    });
    $$('input[name="fKind"]').forEach(function (r) { r.addEventListener('change', function () { setKind(r.value); }); });
    /* 업무군을 바꾸면 항목이 바뀌고 이전 업무군 값은 저장하지 않는다(02 ㉓) */
    $('#fGroupSel').addEventListener('change', function () { renderWgFields(WG_CODE[this.value], null); });
    $('#fKpiSel').addEventListener('change', function () { S.kpiTouched = true; $('#fKpiAuto').hidden = true; $('#kpiRec').hidden = true; fillActionItems(this.value, ''); });
    $('#fTitleIn').addEventListener('input', function () { this.removeAttribute('aria-invalid'); suggestKpi(); });
    $('#fMoreBtn').addEventListener('click', function () { setMore($('#fMore').hidden); });
    $('#kpiRec').addEventListener('click', function () {
      $('#fKpiSel').value = this.dataset.k; S.kpiTouched = true; this.hidden = true; fillActionItems(this.dataset.k, '');
    });
    $('#fLinkAdd').addEventListener('click', async function () {
      var v = $('#fLinkIn').value.trim(); if (!v) return;
      var isJira = /^[A-Z][A-Z0-9]+-\d+$/.test(v);
      var link = isJira ? { jira_key: v } : { url: v };
      $('#fLinkIn').value = '';
      if (S.editing) {
        try { await Boardon.rpc('add_card_link', { p_card: S.editing.id, p_url: link.url || null, p_jira_key: link.jira_key || null }); }
        catch (e) { fail(e); return; }
        S.editing.links = (await Boardon.rpc('list_cards', { p_week_start: iso(weekStart(parseIso(cardDate(S.editing)))) }))
          .find(function (c) { return c.id === S.editing.id; }).links;
        renderLinks(S.editing);
      } else { S.pendingLinks.push(link); renderLinks(null); }
    });
    $('#fLinkList').addEventListener('click', async function (e) {
      var x = e.target.closest('.link-x'); if (!x) return;
      if (S.editing) {
        try { await Boardon.rpc('remove_card_link', { p_link: x.dataset.id }); } catch (err) { fail(err); return; }
        S.editing.links = S.editing.links.filter(function (l) { return l.id !== x.dataset.id; });
        renderLinks(S.editing);
      } else { S.pendingLinks.splice(+x.dataset.idx, 1); renderLinks(null); }
    });
    $('#cardSave').addEventListener('click', save);
    /* 패널을 닫으면 목록 다시 읽기(링크 변경 반영) */
    $('#cardCancel').addEventListener('click', function () { reload(); });
  }

  /* ───── 이월 ───── */
  function initCarry() {
    function n() { return $$('#carryList input:checked').length; }
    function sync() { var k = n(); $('#carryDo').disabled = k === 0; $('#carryDo').textContent = '이번 주로 이월 (' + k + '건)'; }
    $('#carryList').addEventListener('change', sync);
    $('#carryOpen').addEventListener('click', function () { sync(); UI.open('carryModal'); });
    $('#carryKeep').addEventListener('click', async function () {
      try { await Boardon.rpc('dismiss_carry'); $('#carryNotice').hidden = true; UI.toast('지난 주에 두었어요'); } catch (e) { fail(e); }
    });
    $('#carryDo').addEventListener('click', async function () {
      var ids = $$('#carryList input:checked').map(function (i) { return i.value; });
      try {
        await Boardon.rpc('carry_over', { p_ids: ids, p_reason: $('#carryReason').value.trim() || null });
        UI.close('carryModal'); UI.toast('이번 주로 이월했어요'); $('#carryReason').value = '';
      } catch (e) { fail(e); }
      await reload();
    });
  }

  /* ───── 보기·검색·주 이동 ───── */
  function fillSearchProj() {
    var s = $('#searchProj'), cur = s.value; s.innerHTML = '';
    s.appendChild(new Option('프로젝트·대상 전체', ''));
    S.projects.forEach(function (p) { s.appendChild(new Option(p.name, p.name)); });
    s.value = cur;
  }
  function setView(v) {
    S.view = v; applyView();
    Boardon.rpc('set_view_mode', { p_mode: v }).catch(function () {});
    var me = Boardon.me(); if (me) { me.view_mode = v; localStorage.setItem('boardon.me', JSON.stringify(me)); }
  }
  function initView() {
    $('#toCard').addEventListener('click', function () { setView('card'); });
    $('#toList').addEventListener('click', function () { setView('list'); });
    $('#searchGo').addEventListener('click', function () { runSearch().catch(fail); });
    $('#searchKw').addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.isComposing) $('#searchGo').click(); });
    $('#searchClear').addEventListener('click', function () {
      $('#searchKw').value = ''; $('#searchProj').value = ''; $('#searchFrom').value = ''; $('#searchTo').value = '';
      loadWeek().catch(fail);
    });
    /* ‹ ›는 한 주씩, « »는 4주씩 제한 없이, 이번 주가 아니면 '이번 주로'(02 ②) */
    [['weekPrev', -7], ['weekNext', 7], ['monthPrev', -28], ['monthNext', 28]].forEach(function (x) {
      $('#' + x[0]).addEventListener('click', function () { S.week = addDays(S.week, x[1]); loadWeek().catch(fail); });
    });
    $('#weekToday').addEventListener('click', function () { S.week = weekStart(today()); loadWeek().catch(fail); });
    $('#listBody').addEventListener('click', function (e) {
      var b = e.target.closest('.row-done'); if (b) { b.disabled = true; move(b.closest('tr').dataset.id, 'done'); }
      var pb = e.target.closest('.row-plan'); if (pb) { pb.disabled = true; move(pb.closest('tr').dataset.id, 'plan'); }
    });
  }

  document.addEventListener('DOMContentLoaded', async function () {
    if (!window.BoardonMe) return;
    board = $('#board'); plan = $('#planCol'); done = $('#doneCol');
    S.week = weekStart(today());
    S.view = window.BoardonMe.view_mode || 'card';
    initDrag(); initTitleEdit(); initQuick(); initPanel(); initCarry(); initView();
    try {
      var r = await Promise.all([Boardon.rpc('my_tasks'), Boardon.rpc('my_structure'), Boardon.rpc('my_projects')]);
      S.tasks = r[0]; S.structure = r[1]; S.projects = r[2];
      fillSearchProj(); fillQuickKpi(); previewQuick();
      await loadWeek();
    } catch (e) { fail(e); }
  });
})();
