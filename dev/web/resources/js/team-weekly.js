/* 팀 위클리(SW-WB-05-00) — 조회·팀장 수정·AI 요약 요청·확정·확정 취소 */
(function () {
  var D = Boardon.date;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var HOW = { direct: '직접 작성', quick: '빠른 추가', mcp: 'AI에서 올림', import: '업무 가져오기', recurring: '반복 업무' };
  var SRC = { sent_mail: '메일', recv_mail: '메일', jira: 'Jira', wiki: '위키' };
  var S = { team: null, week: null, w: null, tasks: [], members: [], poll: null };

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function fail(e) { UI.toast(e.message || '처리하지 못했어요'); }
  function keyOf(i) { return i.card_id + ':' + i.section; }
  function editSection(i) { return i.section === 'late' ? 'done' : i.section; }
  function task(id) { return S.tasks.find(function (t) { return t.id === id; }); }
  function taskLabel(id) { var t = task(id); return t ? '과제 ' + t.seq + ' ' + t.name : '기타·일상 업무'; }

  /* ───── 항목 상세(펼치기) ───── */
  function row(k, v) {
    var r = el('div', 'expander__row'); r.appendChild(el('span', 'expander__key', k));
    var val = el('span', 'expander__val'); if (typeof v === 'string') val.textContent = v; else val.appendChild(v);
    r.appendChild(val); return r;
  }
  function muted(t) { return el('span', 'muted', t); }
  function detailBody(i, id) {
    var d = i.detail, body = el('div', 'expander__body'); body.id = id; body.hidden = true;
    var a = el('div', 'xd');
    a.appendChild(row('업무 내역', d.body ? d.body : muted('적은 내용 없음')));
    a.appendChild(row('프로젝트·대상', d.key_value ? d.key_value : muted('없음')));
    var dates = [d.target_date ? '목표 ' + D.md(d.target_date) : '', d.done_date ? '완료 ' + D.md(d.done_date) : ''].filter(Boolean).join(' · ');
    a.appendChild(row('날짜', dates));
    if (i.section === 'next') a.appendChild(row('상태', d.status || '예정'));
    a.appendChild(row('이월 이력', d.carry_log && d.carry_log.length
      ? d.carry_log.map(function (g) { return D.md(g.old) + ' → ' + D.md(g.new) + (g.reason ? ' · ' + g.reason : ''); }).join(' / ') : '없음'));
    if (i.original_title) {
      var v = el('span'); v.appendChild(document.createTextNode('직책자가 고침 · '));
      var b = el('button', 'link-btn orig-btn', '원래 내용'); b.type = 'button'; b.setAttribute('aria-expanded', 'false');
      var o = el('span', 'orig', i.original_title); o.hidden = true;
      v.appendChild(b); v.appendChild(o);
      a.appendChild(row('직책자 수정', v));
    }
    var t = el('div', 'xd xd--trail');
    t.appendChild(row('기록 경위', (HOW[d.creation_method] || '') + (d.source_type ? ' · 출처 ' + (SRC[d.source_type] || d.source_type) : '')));
    var links = el('span');
    (d.links || []).forEach(function (l) {
      var c = el('a', 'chip chip--link', l.jira_key ? l.jira_key + (l.jira_title ? ' ' + l.jira_title : '') : l.url);
      c.href = l.url || '#'; c.target = '_blank'; c.rel = 'noopener'; links.appendChild(c);
    });
    t.appendChild(row('관련 링크', (d.links || []).length ? links : '없음'));
    body.appendChild(a); body.appendChild(t);
    return body;
  }
  function toggle(id) {
    var b = el('button', 'expander__toggle', '▸'); b.type = 'button';
    b.setAttribute('data-expand', id); b.setAttribute('aria-expanded', 'false'); b.setAttribute('aria-label', '상세 펼치기');
    return b;
  }

  /* ───── 보기 ───── */
  function viewItem(i, n) {
    var li = el('li', 'xi' + (i.excluded ? ' is-cut' : '')); li.dataset.who = i.author; li.dataset.key = keyOf(i);
    var r = el('div', 'xi__row'), id = 'tv-' + n;
    if (S.w.show_detail) {
      r.appendChild(toggle(id));
      var t = el('button', 'xi__t', i.title); t.type = 'button'; t.setAttribute('data-expand', id); t.setAttribute('aria-expanded', 'false');
      r.appendChild(t);
    } else r.appendChild(el('span', 'xi__t', i.title));
    r.appendChild(el('span', 'xi__who', i.author));
    if (i.section === 'next' && i.detail) r.appendChild(el('span', 'xi__d', '목표 ' + D.md(i.detail.target_date)));
    if (i.original_title && S.w.show_detail) { var ed = el('span', 'edited'); ed.appendChild(el('span', 'chip chip--source', '직책자 수정')); r.appendChild(ed); }
    if (i.post_close_changed && S.w.show_detail) r.appendChild(el('span', 'chip chip--warn', '정리 후 변경'));
    li.appendChild(r);
    if (S.w.show_detail) li.appendChild(detailBody(i, id));
    return li;
  }
  function groups(list, box, withLate) {
    box.innerHTML = '';
    var n = 0, add = function (chipCls, chip, name, cls, items) {
      if (!items.length) return;
      var g = el('div', 'grp' + (cls ? ' ' + cls : '')), h = el('h3', 'grp__t');
      h.appendChild(el('span', 'chip ' + chipCls, chip)); if (name) h.appendChild(document.createTextNode(name));
      g.appendChild(h);
      var ul = el('ul', 'xlist'); items.forEach(function (i) { ul.appendChild(viewItem(i, box.id + n++)); }); g.appendChild(ul);
      box.appendChild(g);
    };
    var main = list.filter(function (i) { return i.section !== 'late'; });
    S.tasks.forEach(function (t) { add('chip--kpi', '과제 ' + t.seq, t.name, '', main.filter(function (i) { return i.team_task_id === t.id; })); });
    add('chip--empty', '기타·일상 업무', '', 'grp--etc', main.filter(function (i) { return !task(i.team_task_id); }));
    if (withLate) add('chip--warn', '지난 주 추가분', '', 'grp--late', list.filter(function (i) { return i.section === 'late'; }));
    if (!box.children.length) box.appendChild(el('p', 'muted', '주간 반영한 기록이 없습니다.'));
  }

  function renderSummary() {
    var w = S.w, body = $('#sumBody'), meta = $('#sumMeta');
    body.innerHTML = ''; meta.innerHTML = '';
    var list = Array.isArray(w.summary) ? w.summary : [];
    list.forEach(function (s) {
      var p = el('p', 'sum__p'), t = task(s.task_id);
      p.appendChild(el('span', t ? 'chip chip--kpi' : 'chip chip--empty', t ? '과제 ' + t.seq : '기타·일상 업무'));
      if (t) p.appendChild(el('b', null, t.name));
      p.appendChild(document.createTextNode(' ')); p.appendChild(el('span', 'sum__txt', s.text));
      body.appendChild(p);
    });
    var st = w.summary_status;
    if (st === 'pending') meta.textContent = '요약을 만드는 중…';
    else if (st === 'failed') meta.appendChild(el('span', 'chip chip--warn', '요약을 만들지 못했어요 — 시연 PC 연결 프로그램을 확인하세요'));
    else if (list.length && w.summary_original && JSON.stringify(w.summary) !== JSON.stringify(w.summary_original))
      meta.appendChild(el('span', 'chip chip--source', '직책자 수정'));
    if (!list.length && st !== 'pending') body.appendChild(el('p', 'muted', '아직 요약이 없습니다.' + (w.can_edit ? " '요약 만들기'를 누르거나 '위클리 수정'에서 직접 쓸 수 있어요." : '')));
    var changed = w.items.filter(function (i) { return i.post_close_changed; }).length;
    if (w.state !== 'open' && changed && w.show_detail) {
      meta.appendChild(document.createTextNode(' 정리 후 변경 '));
      meta.appendChild(el('span', 'chip chip--warn', changed + '건'));
    }
    $('#regenBtn').textContent = st === 'pending' ? '만드는 중…' : list.length ? '다시 만들기' : '요약 만들기';
    $('#regenBtn').disabled = st === 'pending';
  }

  function renderMembers() {
    var box = $('#memberStat'), mf = $('#mfList');
    box.innerHTML = ''; mf.innerHTML = '';
    box.hidden = !S.w.show_detail;   /* 담당자는 동료 건수를 보지 않는다(05 ⑯) */
    S.members.forEach(function (m) {
      var mine = S.w.items.filter(function (i) { return i.author === m.name && !i.excluded; });
      var d = mine.filter(function (i) { return i.section !== 'next'; }).length, p = mine.length - d;
      var txt = mine.length ? '한 일 ' + d + ' · 계획 ' + p : '기록 없음';
      var s = el('span', 'member'), av = el('span', 'gnb__avatar', m.name.charAt(0)); av.setAttribute('aria-hidden', 'true');
      s.appendChild(av); s.appendChild(el('b', null, m.name)); s.appendChild(el('span', 'muted', txt)); box.appendChild(s);
      var o = el('label', 'mf__opt'), cb = el('input'); cb.type = 'checkbox'; cb.value = m.name;
      o.appendChild(cb); o.appendChild(el('span', null, m.name)); if (S.w.show_detail) o.appendChild(el('span', 'muted', txt));
      mf.appendChild(o);
    });
    $('#mfAll').checked = true; $('#mfVal').textContent = '전체'; $('#memberFilter').classList.remove('is-on');
  }

  function render() {
    var w = S.w, isPast = +S.week < +D.weekStart(D.today());
    document.body.classList.toggle('is-past-week', isPast);
    $('#weekLabel').textContent = D.weekLabel(S.week);
    $('#weekNext').disabled = !isPast;
    var note = $('#weekPast');
    if (!note) { note = el('span', 'chip chip--empty week__past', '지난 주 · 읽기만'); note.id = 'weekPast'; $('#weekNav').appendChild(note); }
    note.hidden = !isPast;

    var confirmed = w.state === 'confirmed';
    $('#confirmBtn').hidden = !w.can_edit || confirmed;
    $('#confirmBtn').disabled = w.state === 'open';
    $('#confirmBtn').title = w.state === 'open' ? '정리 시점(' + D.mdw(w.close_at) + ' ' + D.hm(w.close_at) + ') 뒤에 확정할 수 있어요' : '';
    $('#confirmInfo').hidden = !confirmed;
    if (confirmed) $('#confirmWho').textContent = D.md(w.confirmed_at) + ' ' + D.hm(w.confirmed_at) + ' ' + (w.confirmed_by || '');
    $('#unconfirmBtn').hidden = !w.can_edit;
    $('#unconfirmBtn').disabled = w.division_confirmed;
    $('#unconfirmBlocked').hidden = !(confirmed && w.can_edit && w.division_confirmed);
    $('#regenBtn').hidden = $('#editBtn').hidden = !w.can_edit || confirmed;

    renderSummary(); renderMembers();
    groups(w.items.filter(function (i) { return i.section !== 'next'; }), $('#doneGroups'), true);
    groups(w.items.filter(function (i) { return i.section === 'next'; }), $('#planGroups'), false);
  }

  /* ───── 불러오기 ───── */
  async function load() {
    clearTimeout(S.poll);
    var r = await Promise.all([
      Boardon.rpc('get_team_weekly', { p_team: S.team, p_week: D.iso(S.week) }),
      Boardon.rpc('list_tasks', { p_level: 'team', p_owner: S.team, p_year: S.week.getFullYear() }),
      Boardon.rpc('team_members', { p_team: S.team })
    ]);
    S.w = r[0]; S.tasks = r[1].filter(function (t) { return !t.hidden; }); S.members = r[2];
    setMode(false); render();
    /* 요약을 만드는 중이면 5초마다 다시 읽는다 */
    if (S.w.summary_status === 'pending') {
      /* 시연 PC가 2분 넘게 안 가져가면 실패로 바꾼다 */
      Boardon.rpc('expire_stale_jobs').catch(function () {});
    }
    if (S.w.summary_status === 'pending') S.poll = setTimeout(function () { load().catch(fail); }, 5000);
  }

  /* ───── 수정 ───── */
  function setMode(editing) {
    $('#wk').setAttribute('data-wk', editing ? 'editing' : 'default');
    $$('.view-only').forEach(function (x) { x.hidden = editing; });
    $$('.edit-only').forEach(function (x) { x.hidden = !editing; });
  }
  function taskSelect(cur) {
    var s = el('select', 'select er__task'); s.setAttribute('aria-label', '과제');
    S.tasks.forEach(function (t) { s.appendChild(new Option('과제 ' + t.seq + ' ' + t.name, t.id)); });
    s.appendChild(new Option('기타·일상 업무', 'etc'));
    s.value = task(cur) ? cur : 'etc';
    return s;
  }
  function editRow(i, n) {
    var li = el('li', 'er'); li.dataset.key = keyOf(i);
    var r = el('div', 'er__row'), id = 'te-' + n;
    r.appendChild(toggle(id));
    var inp = el('input', 'input er__in'); inp.value = i.title; inp.setAttribute('aria-label', '내용'); r.appendChild(inp);
    r.appendChild(el('span', 'xi__who', i.author));
    r.appendChild(taskSelect(i.team_task_id));
    var rm = el('button', 'btn btn--sm er__rm', '빼기'); rm.type = 'button'; rm.hidden = i.excluded;
    var back = el('button', 'btn btn--sm er__back', '되돌리기'); back.type = 'button'; back.hidden = !i.excluded;
    r.appendChild(rm); r.appendChild(back);
    li.appendChild(r); li.appendChild(detailBody(i, id));
    return li;
  }
  function openEdit() {
    if (!S.w) return;
    var w = S.w, f = $('#sumFields'); f.innerHTML = '';
    /* 요약 칸: 있는 요약 그대로, 없으면 기록이 있는 과제마다 빈 칸 */
    var list = Array.isArray(w.summary) && w.summary.length ? w.summary : (function () {
      var ids = []; w.items.forEach(function (i) { var k = task(i.team_task_id) ? i.team_task_id : null; if (ids.indexOf(k) < 0) ids.push(k); });
      return ids.map(function (k) { return { task_id: k, text: '' }; });
    })();
    list.forEach(function (s, n) {
      var fd = el('div', 'field'), lab = el('label', 'field__label', taskLabel(s.task_id)); lab.htmlFor = 'se' + n;
      var ta = el('textarea', 'textarea'); ta.id = 'se' + n; ta.rows = 2; ta.value = s.text; ta.dataset.task = s.task_id || '';
      fd.appendChild(lab); fd.appendChild(ta); f.appendChild(fd);
    });
    var ed = $('#editList'), rmv = $('#removedList'); ed.innerHTML = ''; rmv.innerHTML = '';
    w.items.forEach(function (i, n) { (i.excluded ? rmv : ed).appendChild(editRow(i, n)); });
    countRemoved(); setMode(true);
  }
  function countRemoved() { $('#removedN').textContent = $$('#removedList > li').length + '건'; }

  async function saveEdit() {
    var w = S.w, ws = D.iso(S.week), calls = [];
    $$('#editList > .er, #removedList > .er').forEach(function (li) {
      var i = w.items.find(function (x) { return keyOf(x) === li.dataset.key; });
      var text = $('.er__in', li).value.trim(), moved = $('.er__task', li).value;
      var excluded = !!li.closest('#removedList');
      var before = task(i.team_task_id) ? i.team_task_id : 'etc';
      if (text === i.title && moved === before && excluded === i.excluded) return;
      var base = i.original_title || i.title;   /* 카드 원래 문장 */
      calls.push(function () { return Boardon.rpc('edit_team_item', { p_team: S.team, p_week: ws, p_card: i.card_id, p_section: editSection(i),
        p_text: text && text !== base ? text : null, p_moved_task: moved, p_excluded: excluded }); });
    });
    var sum = $$('#sumFields textarea').map(function (t) { return { task_id: t.dataset.task || null, text: t.value.trim() }; })
      .filter(function (s) { return s.text; });
    if (JSON.stringify(sum) !== JSON.stringify(Array.isArray(w.summary) ? w.summary : []))
      calls.push(function () { return Boardon.rpc('edit_team_summary', { p_team: S.team, p_week: ws, p_summary: sum }); });
    /* 한 번에 하나씩 — 같은 주 위클리 행을 동시에 만들지 않도록 */
    try { for (var k = 0; k < calls.length; k++) await calls[k](); UI.toast('수정한 내용을 저장했어요 — 확정은 따로 해요'); }
    catch (e) { fail(e); }
    await load();
  }

  function initFilter() {
    var mf = $('#memberFilter'), pop = $('#mfPop'), btn = $('#mfBtn');
    var setOpen = function (on) { pop.hidden = !on; btn.setAttribute('aria-expanded', String(on)); if (on) $('#mfSearch').focus(); };
    var apply = function () {
      var picked = $$('#mfList input:checked').map(function (c) { return c.value; });
      $('#mfAll').checked = picked.length === 0;
      $('#mfVal').textContent = picked.length === 0 ? '전체' : picked.length === 1 ? picked[0] : picked[0] + ' 외 ' + (picked.length - 1) + '명';
      mf.classList.toggle('is-on', picked.length > 0);
      $$('#viewArea .xi').forEach(function (li) { li.hidden = picked.length > 0 && picked.indexOf(li.dataset.who) < 0; });
      $$('#viewArea .grp').forEach(function (g) { g.hidden = !$$('.xi', g).some(function (li) { return !li.hidden && !li.classList.contains('is-cut'); }); });
    };
    btn.addEventListener('click', function () { setOpen(pop.hidden); });
    $('#mfDone').addEventListener('click', function () { setOpen(false); btn.focus(); });
    $('#mfClear').addEventListener('click', function () { $$('#mfList input').forEach(function (c) { c.checked = false; }); apply(); });
    $('#mfAll').addEventListener('change', function () { if (this.checked) $$('#mfList input').forEach(function (c) { c.checked = false; }); apply(); });
    $('#mfList').addEventListener('change', apply);
    $('#mfSearch').addEventListener('input', function () {
      var q = this.value.trim(); $$('#mfList .mf__opt').forEach(function (o) { o.hidden = !!q && o.textContent.indexOf(q) < 0; });
    });
    document.addEventListener('click', function (e) { if (!pop.hidden && !mf.contains(e.target)) setOpen(false); });
  }

  function init() {
    initFilter();
    $('#teamSel').addEventListener('change', function () { S.team = this.value; load().catch(fail); });
    $('#weekPrev').addEventListener('click', function () { S.week = D.add(S.week, -7); load().catch(fail); });
    $('#weekNext').addEventListener('click', function () { S.week = D.add(S.week, 7); load().catch(fail); });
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
    $('#regenBtn').addEventListener('click', async function () {
      /* 다시 만들기는 팀장이 고친 요약을 덮어쓴다(2026-12-09) */
      if (Array.isArray(S.w.summary) && S.w.summary.length && !window.confirm('요약을 다시 만들면 고친 요약은 새 요약으로 바뀌어요. 다시 만들까요?')) return;
      try { await Boardon.rpc('request_summary', { p_scope: 'team', p_org: S.team, p_week: D.iso(S.week) }); UI.toast('요약을 요청했어요'); }
      catch (e) { fail(e); }
      await load();
    });
    $('#confirmBtn').addEventListener('click', async function () {
      try { await Boardon.rpc('confirm_team_weekly', { p_team: S.team, p_week: D.iso(S.week) }); UI.toast('확정했어요 — 본부 위클리로 올라갔어요'); }
      catch (e) { fail(e); }
      await load();
    });
    $('#unconfirmBtn').addEventListener('click', async function () {
      if (!window.confirm('팀 위클리 확정을 취소할까요? 본부 위클리에서 이 팀 내용이 빠집니다.')) return;
      try { await Boardon.rpc('unconfirm_team_weekly', { p_team: S.team, p_week: D.iso(S.week) }); UI.toast('확정을 취소했어요'); }
      catch (e) { fail(e); }
      await load();
    });
  }

  document.addEventListener('DOMContentLoaded', async function () {
    var me = window.BoardonMe; if (!me) return;
    S.week = D.weekStart(D.today());
    init();
    try {
      var teams = (await Boardon.rpc('visible_orgs')).filter(function (o) { return o.level === 'team'; });
      var sel = $('#teamSel');
      teams.forEach(function (t) { sel.appendChild(new Option(t.name, t.id)); });
      var q = new URLSearchParams(location.search).get('team');
      S.team = teams.some(function (t) { return t.id === q; }) ? q : teams.some(function (t) { return t.id === me.team_id; }) ? me.team_id : (teams[0] || {}).id;
      if (!S.team) { $('#doneGroups').textContent = '볼 수 있는 팀이 없습니다.'; return; }
      sel.value = S.team; sel.disabled = teams.length < 2;
      await load();
    } catch (e) { fail(e); }
  });
})();
