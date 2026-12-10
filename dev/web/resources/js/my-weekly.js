/* 내 위클리(SW-WB-04-00) — 주간 반영을 체크한 카드에서 바로 계산해 보여 준다. 쓰기는 없다(고치기는 보드에서). */
(function () {
  var D = Boardon.date;
  var $ = function (s) { return document.querySelector(s); };
  var S = { week: null, tasks: [] };

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  function group(title, chip, cls, items) {
    var g = el('div', 'grp' + (cls ? ' ' + cls : ''));
    var h = el('h3', 'grp__t');
    h.appendChild(el('span', 'chip ' + chip, title.chip));
    if (title.name) h.appendChild(document.createTextNode(title.name));
    g.appendChild(h);
    var ul = el('ul', 'items');
    items.forEach(function (i) {
      var li = el('li', 'item');
      li.appendChild(el('span', 'item__t', i.title));
      li.appendChild(el('span', 'item__d', i.date));
      if (i.carry) li.appendChild(el('span', 'chip chip--warn', '이월 ' + i.carry + '회'));
      ul.appendChild(li);
    });
    g.appendChild(ul);
    return g;
  }

  /* 과제별로 묶고, 미연결은 '기타·일상 업무'로 맨 아래 */
  function byTask(list, box, dateOf) {
    S.tasks.forEach(function (t) {
      var mine = list.filter(function (i) { return i.task_id === t.id; });
      if (mine.length) box.appendChild(group({ chip: '과제 ' + t.seq, name: t.name }, 'chip--kpi', '', mine.map(dateOf)));
    });
    var known = S.tasks.map(function (t) { return t.id; });
    var etc = list.filter(function (i) { return !i.task_id || known.indexOf(i.task_id) < 0; });
    if (etc.length) box.appendChild(group({ chip: '기타·일상 업무' }, 'chip--empty', 'grp--etc', etc.map(dateOf)));
  }

  function empty(box, text) { box.appendChild(el('p', 'muted', text)); }

  async function load() {
    var ws = S.week, wsIso = D.iso(ws);
    $('#weekLabel').textContent = D.weekLabel(ws);
    /* 다음 주는 아직 정리할 것이 없어 이번 주까지만 */
    var isPast = +ws < +D.weekStart(D.today());
    D.syncWeekNav(ws, D.weekStart(D.today()));
    /* 지난 주는 정리된 그대로 읽기만(04 ①) */
    var note = $('#weekPast');
    if (!note) { note = el('span', 'chip chip--empty week__past', '지난 주 · 읽기만'); note.id = 'weekPast'; $('#weekNav').appendChild(note); }
    note.hidden = !isPast;
    $('#fixOnBoard').hidden = isPast;
    var r = await Promise.all([
      Boardon.rpc('get_my_weekly', { p_week: wsIso }),
      Boardon.rpc('list_cards', { p_week_start: wsIso }),
      Boardon.rpc('list_cards', { p_week_start: D.iso(D.add(ws, -7)) })
    ]);
    var w = r[0], cards = {};
    r[1].concat(r[2]).forEach(function (c) { cards[c.id] = c; });
    var doneDate = function (i) { var c = cards[i.card_id]; return c && c.done_date; };

    /* 정리 시점·팀 반영 상태(04 ⑦) */
    var close = $('#closeAt'); close.innerHTML = '';
    var closeAt = D.mdw(w.close_at) + ' ' + D.hm(w.close_at);
    if (w.state === 'open') { close.appendChild(el('span', 'chip', '정리 전')); close.appendChild(document.createTextNode(' ' + closeAt + ' 정리')); }
    else { close.appendChild(el('span', 'chip chip--ok', '정리됨')); close.appendChild(document.createTextNode(' ' + closeAt)); }
    var hasTeam = ['member', 'team_lead'].indexOf(window.BoardonMe.role) >= 0;
    $('#teamPhase').hidden = !hasTeam;
    var chip = $('#teamChip');
    chip.className = 'chip ' + (w.state === 'confirmed' ? 'chip--ok' : w.state === 'closed' ? 'chip--warn' : '');
    chip.textContent = w.state === 'confirmed' ? '팀장 확정' : w.state === 'closed' ? '팀장 확인 중' : '정리 전';

    var done = $('#doneList'), plan = $('#planList');
    done.innerHTML = ''; plan.innerHTML = '';
    var dones = w.items.filter(function (i) { return i.section === 'done'; });
    var lates = w.items.filter(function (i) { return i.section === 'late'; });
    var nexts = w.items.filter(function (i) { return i.section === 'next'; });

    byTask(dones, done, function (i) { return { title: i.title, date: D.md(doneDate(i)) }; });
    if (lates.length) done.appendChild(group({ chip: '지난 주 추가분' }, 'chip--warn', 'grp--late',
      lates.map(function (i) { return { title: i.title, date: D.mdw(doneDate(i)) }; })));
    if (!dones.length && !lates.length) empty(done, '주간 반영을 체크한 한 일이 없습니다.');

    nexts.sort(function (a, b) { return a.target_date < b.target_date ? -1 : 1; });
    byTask(nexts, plan, function (i) { return { title: i.title, date: '목표 ' + D.md(i.target_date), carry: +i.carry_count || 0 }; });
    if (!nexts.length) empty(plan, '주간 반영을 체크한 계획이 없습니다.');
  }

  function go(n) { S.week = D.add(S.week, n); load().catch(function (e) { UI.toast(e.message); }); }

  document.addEventListener('DOMContentLoaded', async function () {
    if (!window.BoardonMe) return;
    S.week = D.weekStart(D.today());
    D.bindWeekNav({ get: function () { return S.week; }, set: function (w) { S.week = w; }, max: function () { return D.weekStart(D.today()); }, reload: function () { load().catch(function (e) { UI.toast(e.message); }); } });
    try { S.tasks = await Boardon.rpc('my_tasks'); await load(); }
    catch (e) { UI.toast(e.message); }
  });
})();
