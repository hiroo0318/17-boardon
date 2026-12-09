/* 본부 위클리(SW-WB-06-00) — 확정된 팀 내용 + 본부장 본인 기록을 본부 과제별로. 본부장 수정·요약 요청·확정·확정 취소 */
(function () {
  var D = Boardon.date;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var S = { div: null, week: null, w: null, tasks: [], poll: null };

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function fail(e) { UI.toast(e.message || '처리하지 못했어요'); }
  function task(id) { return S.tasks.find(function (t) { return t.id === id; }); }
  function taskLabel(id) { var t = task(id); return t ? '과제 ' + t.seq + ' ' + t.name : '기타·일상 업무'; }
  function who(i) {
    if (!i.team_id) return '본부장';   /* 본부장 본인 기록은 본부 과제에 바로(본부 직속 없음) */
    var t = S.w.teams.find(function (x) { return x.team_id === i.team_id; });
    return i.team_name || (t ? t.name : '');
  }
  function shown() { return S.w.items.filter(function (i) { return !i.excluded; }); }

  function flatItem(i) {
    var li = el('li', 'xi xi--flat'), r = el('div', 'xi__row');
    r.appendChild(el('span', 'xi__t', i.title + (i.section === 'next' ? '(다음 주 계획)' : '')));
    r.appendChild(el('span', 'xi__who', who(i)));
    if (i.original_title && S.w.can_edit) {
      var ed = el('span', 'edited'); ed.appendChild(el('span', 'chip chip--source', '직책자 수정'));
      ed.appendChild(document.createTextNode(' '));
      var b = el('button', 'link-btn orig-btn', '원래 내용'); b.type = 'button'; b.setAttribute('aria-expanded', 'false');
      var o = el('span', 'orig', i.original_title); o.hidden = true;
      ed.appendChild(b); ed.appendChild(o); r.appendChild(ed);
    }
    li.appendChild(r); return li;
  }

  function render() {
    var w = S.w, isPast = +S.week < +D.weekStart(D.today());
    document.body.classList.toggle('is-past-week', isPast);
    $('#weekLabel').textContent = D.weekLabel(S.week);
    $('#weekNext').disabled = !isPast;
    var note = $('#weekPast');
    if (!note) { note = el('span', 'chip chip--empty week__past', '지난 주 · 읽기만'); note.id = 'weekPast'; $('#weekNav').appendChild(note); }
    note.hidden = !isPast;

    /* 확정·확정 취소(본부장만). 미확정 팀이 있으면 확정 불가(2026-12-09) */
    var confirmed = w.state === 'confirmed', pending = w.teams.filter(function (t) { return !t.confirmed_at; });
    $('#confirmBtn').hidden = !w.can_edit || confirmed;
    $('#confirmBtn').disabled = pending.length > 0;
    $('#editBtn').hidden = !w.can_edit || confirmed;
    $('#confirmInfo').hidden = !confirmed;
    if (confirmed) $('#confirmWho').textContent = D.md(w.confirmed_at) + ' ' + D.hm(w.confirmed_at) + ' ' + (w.confirmed_by || '');
    $('#unconfirmBtn').hidden = !w.can_edit;
    var nr = $('#notReady'); nr.hidden = confirmed || !pending.length; nr.innerHTML = '';
    if (pending.length) {
      nr.appendChild(document.createTextNode('미확정 ' + pending.length + '팀: '));
      nr.appendChild(el('b', null, pending.map(function (t) { return t.name; }).join(', ')));
      nr.appendChild(document.createTextNode(' — 모든 팀이 확정하면 본부 위클리를 확정할 수 있어요. 지금 보이는 내용은 확정된 팀 내용만으로 만들었어요.'));
    }

    /* 팀별 확정 현황 */
    var st = $('#teamStatList'); st.innerHTML = '';
    var go = $('#teamGoSel'); go.innerHTML = '';
    w.teams.forEach(function (t) {
      var s = el('span', 'member'); s.appendChild(el('b', null, t.name));
      s.appendChild(el('span', t.confirmed_at ? 'chip chip--ok' : 'chip chip--warn', t.confirmed_at ? '확정' : '미확정'));
      if (t.confirmed_at) s.appendChild(el('span', 'muted', D.md(t.confirmed_at) + ' ' + D.hm(t.confirmed_at)));
      st.appendChild(s);
      go.appendChild(new Option(t.name, 'team-weekly.html?team=' + t.team_id));
    });
    $('#teamGoBtn').href = go.value || 'team-weekly.html';

    /* 요약 — 없으면 과제별 기록으로 */
    var sum = Array.isArray(w.summary) ? w.summary : [], body = $('#sumBody'), meta = $('#sumMeta');
    body.innerHTML = ''; meta.innerHTML = '';
    sum.forEach(function (s) {
      var p = el('p', 'sum__p'), t = task(s.task_id);
      p.appendChild(el('span', t ? 'chip chip--kpi' : 'chip chip--empty', t ? '과제 ' + t.seq : '기타·일상 업무'));
      if (t) p.appendChild(el('b', null, t.name));
      p.appendChild(document.createTextNode(' ')); p.appendChild(el('span', 'sum__txt', s.text));
      body.appendChild(p);
    });
    if (sum.length && w.summary_original && JSON.stringify(w.summary) !== JSON.stringify(w.summary_original))
      meta.appendChild(el('span', 'chip chip--source', '직책자 수정'));
    var status = w.summary_status, noSum = !sum.length;
    if (status === 'pending') meta.textContent = '요약을 만드는 중…';
    $('#aiSummary').hidden = noSum && status !== 'pending';
    $('#noSummary').hidden = !noSum || status === 'pending';
    $('#noSumWhy').textContent = status === 'failed' ? '요약을 만들지 못했어요(시연 PC 연결 프로그램 확인).' : '아직 요청 전입니다.';
    $('#retrySum').hidden = !w.can_edit || confirmed || isPast;
    $('#retrySum').textContent = status === 'failed' ? '요약 다시 시도' : '요약 만들기';
    $('#regenBtn').hidden = !w.can_edit || confirmed || noSum;
    $('#regenBtn').disabled = status === 'pending';

    /* 근거 목록·과제별 기록 */
    var items = shown(), fromTeams = items.filter(function (i) { return i.team_id; }).length;
    $('#basisN').textContent = '팀 확정본 ' + fromTeams + '건 · 본부장 ' + (items.length - fromTeams) + '건';
    var bl = $('#basisList'); bl.innerHTML = ''; items.forEach(function (i) { bl.appendChild(flatItem(i)); });
    var bt = $('#byTaskGroups'); bt.innerHTML = '';
    $('#byTask').hidden = !noSum;
    var add = function (chipCls, chip, name, cls, list) {
      if (!list.length) return;
      var g = el('div', 'grp' + (cls ? ' ' + cls : '')), h = el('h3', 'grp__t');
      h.appendChild(el('span', 'chip ' + chipCls, chip));
      h.appendChild(document.createTextNode((name || '') + ' · ' + list.length + '건'));
      g.appendChild(h); var ul = el('ul', 'xlist'); list.forEach(function (i) { ul.appendChild(flatItem(i)); }); g.appendChild(ul);
      bt.appendChild(g);
    };
    S.tasks.forEach(function (t) { add('chip--kpi', '과제 ' + t.seq, t.name, '', items.filter(function (i) { return i.division_task_id === t.id; })); });
    add('chip--empty', '기타·일상 업무', '', 'grp--etc', items.filter(function (i) { return !task(i.division_task_id); }));
    if (!bt.children.length) bt.appendChild(el('p', 'muted', '확정된 팀 내용과 본부장 기록이 아직 없습니다.'));
  }

  async function load() {
    clearTimeout(S.poll);
    var r = await Promise.all([
      Boardon.rpc('get_division_weekly', { p_div: S.div, p_week: D.iso(S.week) }),
      Boardon.rpc('list_tasks', { p_level: 'division', p_owner: S.div, p_year: S.week.getFullYear() })
    ]);
    S.w = r[0]; S.tasks = r[1].filter(function (t) { return !t.hidden; });
    setMode(false); render();
    if (S.w.summary_status === 'pending') {
      Boardon.rpc('expire_stale_jobs').catch(function () {});
      S.poll = setTimeout(function () { load().catch(fail); }, 5000);
    }
  }

  /* ───── 본부장 수정 ───── */
  function setMode(editing) {
    $('#wk').setAttribute('data-wk', editing ? 'editing' : 'default');
    $$('.view-only').forEach(function (x) { x.hidden = editing; });
    $$('.edit-only').forEach(function (x) { x.hidden = !editing; });
  }
  function editRow(i) {
    var li = el('li', 'er'); li.dataset.key = i.item_ref;
    var r = el('div', 'er__row');
    var inp = el('input', 'input er__in'); inp.value = i.title; inp.setAttribute('aria-label', '내용'); r.appendChild(inp);
    r.appendChild(el('span', 'xi__who', who(i)));
    var s = el('select', 'select er__task'); s.setAttribute('aria-label', '과제');
    S.tasks.forEach(function (t) { s.appendChild(new Option('과제 ' + t.seq + ' ' + t.name, t.id)); });
    s.appendChild(new Option('기타·일상 업무', 'etc')); s.value = task(i.division_task_id) ? i.division_task_id : 'etc';
    r.appendChild(s);
    var rm = el('button', 'btn btn--sm er__rm', '빼기'); rm.type = 'button'; rm.hidden = i.excluded;
    var back = el('button', 'btn btn--sm er__back', '되돌리기'); back.type = 'button'; back.hidden = !i.excluded;
    r.appendChild(rm); r.appendChild(back); li.appendChild(r);
    return li;
  }
  function openEdit() {
    if (!S.w) return;
    var w = S.w, f = $('#sumFields'); f.innerHTML = '';
    var list = Array.isArray(w.summary) && w.summary.length ? w.summary : (function () {
      var ids = []; shown().forEach(function (i) { var k = task(i.division_task_id) ? i.division_task_id : null; if (ids.indexOf(k) < 0) ids.push(k); });
      return ids.map(function (k) { return { task_id: k, text: '' }; });
    })();
    list.forEach(function (s, n) {
      var fd = el('div', 'field'), lab = el('label', 'field__label', taskLabel(s.task_id)); lab.htmlFor = 'se' + n;
      var ta = el('textarea', 'textarea'); ta.id = 'se' + n; ta.rows = 2; ta.value = s.text; ta.dataset.task = s.task_id || '';
      fd.appendChild(lab); fd.appendChild(ta); f.appendChild(fd);
    });
    var ed = $('#editList'), rmv = $('#removedList'); ed.innerHTML = ''; rmv.innerHTML = '';
    w.items.forEach(function (i) { (i.excluded ? rmv : ed).appendChild(editRow(i)); });
    countRemoved(); setMode(true);
  }
  function countRemoved() { $('#removedN').textContent = $$('#removedList > li').length + '건'; }

  async function saveEdit() {
    var w = S.w, ws = D.iso(S.week), calls = [];
    $$('#editList > .er, #removedList > .er').forEach(function (li) {
      var i = w.items.find(function (x) { return x.item_ref === li.dataset.key; });
      var text = $('.er__in', li).value.trim(), moved = $('.er__task', li).value, excluded = !!li.closest('#removedList');
      var before = task(i.division_task_id) ? i.division_task_id : 'etc';
      if (text === i.title && moved === before && excluded === i.excluded) return;
      var base = i.original_title || i.title;
      calls.push(function () { return Boardon.rpc('edit_division_item', { p_div: S.div, p_week: ws, p_ref: i.item_ref,
        p_text: text && text !== base ? text : null, p_moved_task: moved, p_excluded: excluded }); });
    });
    var sum = $$('#sumFields textarea').map(function (t) { return { task_id: t.dataset.task || null, text: t.value.trim() }; })
      .filter(function (s) { return s.text; });
    if (JSON.stringify(sum) !== JSON.stringify(Array.isArray(w.summary) ? w.summary : []))
      calls.push(function () { return Boardon.rpc('edit_division_summary', { p_div: S.div, p_week: ws, p_summary: sum }); });
    try { for (var k = 0; k < calls.length; k++) await calls[k](); UI.toast('수정한 내용을 저장했어요 — 확정은 따로 해요'); }
    catch (e) { fail(e); }
    await load();
  }

  async function requestSummary() {
    if (Array.isArray(S.w.summary) && S.w.summary.length && !window.confirm('요약을 다시 만들면 고친 요약은 새 요약으로 바뀌어요. 다시 만들까요?')) return;
    try { await Boardon.rpc('request_summary', { p_scope: 'division', p_org: S.div, p_week: D.iso(S.week) }); UI.toast('요약을 요청했어요'); }
    catch (e) { fail(e); }
    await load();
  }

  function init() {
    $('#divSel').addEventListener('change', function () { S.div = this.value; load().catch(fail); });
    $('#weekPrev').addEventListener('click', function () { S.week = D.add(S.week, -7); load().catch(fail); });
    $('#weekNext').addEventListener('click', function () { S.week = D.add(S.week, 7); load().catch(fail); });
    $('#teamGoSel').addEventListener('change', function () { $('#teamGoBtn').href = this.value; });
    $('#basisToggle').addEventListener('click', function () {
      var l = $('#basisList'); l.hidden = !l.hidden; this.setAttribute('aria-expanded', String(!l.hidden));
    });
    document.addEventListener('click', function (e) {
      var o = e.target.closest('.orig-btn'); if (!o) return;
      var t = o.parentNode.querySelector('.orig'); t.hidden = !t.hidden; o.setAttribute('aria-expanded', String(!t.hidden));
    });
    $('#editBtn').addEventListener('click', openEdit);
    $('#editCancel').addEventListener('click', function () { setMode(false); });
    $('#editSave').addEventListener('click', saveEdit);
    $('#wk').addEventListener('click', function (e) {
      var rm = e.target.closest('.er__rm'), back = e.target.closest('.er__back');
      if (!rm && !back) return;
      var li = (rm || back).closest('.er');
      $('.er__rm', li).hidden = !!rm; $('.er__back', li).hidden = !rm;
      (rm ? $('#removedList') : $('#editList')).appendChild(li); countRemoved();
    });
    $('#regenBtn').addEventListener('click', requestSummary);
    $('#retrySum').addEventListener('click', requestSummary);
    $('#confirmBtn').addEventListener('click', async function () {
      try { await Boardon.rpc('confirm_division_weekly', { p_div: S.div, p_week: D.iso(S.week) }); UI.toast('확정했어요 — 전사 정리에 반영됐어요'); }
      catch (e) { fail(e); }
      await load();
    });
    $('#unconfirmBtn').addEventListener('click', async function () {
      if (!window.confirm('본부 위클리 확정을 취소할까요? 전사 정리에서 이 본부가 바로 빠집니다.')) return;
      try { await Boardon.rpc('unconfirm_division_weekly', { p_div: S.div, p_week: D.iso(S.week) }); UI.toast('본부 확정을 취소했어요 — 전사 정리에서 빠졌어요'); }
      catch (e) { fail(e); }
      await load();
    });
  }

  document.addEventListener('DOMContentLoaded', async function () {
    var me = window.BoardonMe; if (!me) return;
    S.week = D.weekStart(D.today());
    init();
    try {
      var divs = (await Boardon.rpc('visible_orgs')).filter(function (o) { return o.level === 'division'; });
      var sel = $('#divSel');
      divs.forEach(function (d) { sel.appendChild(new Option(d.name, d.id)); });
      var q = new URLSearchParams(location.search).get('div');
      S.div = divs.some(function (d) { return d.id === q; }) ? q : divs.some(function (d) { return d.id === me.division_id; }) ? me.division_id : (divs[0] || {}).id;
      if (!S.div) { $('#byTask').hidden = false; $('#byTaskGroups').textContent = '볼 수 있는 본부가 없습니다.'; return; }
      sel.value = S.div; sel.disabled = divs.length < 2;
      await load();
    } catch (e) { fail(e); }
  });
})();
