/* 전사 정리(SW-WB-07-00) — 확정된 본부 위클리를 전사 과제 기준으로 자동 집계. 수정 없음, AI 요약은 선택 */
(function () {
  var D = Boardon.date;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var S = { week: null, w: null, tasks: [], latest: null, poll: null };

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function fail(e) { UI.toast(e.message || '처리하지 못했어요'); }
  function chip(t) { return el('span', t ? 'chip chip--kpi' : 'chip chip--empty', t ? '과제 ' + t.seq : '기타·일상 업무'); }
  function go(d) {
    var a = el('a', 'btn btn--sm btn--ghost', '본부 위클리 보기 ›');
    if (d.can_open) a.href = 'division-weekly.html?div=' + d.division_id;
    else { a.removeAttribute('href'); a.setAttribute('aria-disabled', 'true'); a.title = '본인 본부만 볼 수 있어요'; a.style.pointerEvents = 'none'; a.style.opacity = '.45'; }
    return a;
  }

  function render() {
    var w = S.w, confirmed = w.divisions.filter(function (d) { return d.confirmed_at; });
    $('#weekLabel').textContent = D.weekLabel(S.week);
    D.syncWeekNav(S.week, D.weekStart(D.today()));   // 기본은 최근 정리된 주, 다음 주로는 이번 주까지(07 ①)

    /* ⑥ 본부 확정 현황 */
    var dc = $('#divConfirm'); dc.innerHTML = '';
    dc.appendChild(document.createTextNode('본부 확정 '));
    dc.appendChild(el('b', null, confirmed.length + '/' + w.divisions.length));
    dc.appendChild(document.createTextNode(' '));
    if (confirmed.length === w.divisions.length) dc.appendChild(el('span', 'chip chip--ok', '모두 확정'));
    else dc.appendChild(el('span', 'chip chip--warn', '미확정 ' + w.divisions.filter(function (d) { return !d.confirmed_at; }).map(function (d) { return d.name; }).join(', ')));

    /* ② 전사 과제별 기록 건수 */
    var roll = $('#rollList'); roll.innerHTML = '';
    var counts = {}; w.tasks.forEach(function (t) { counts[t.company_task_id || ''] = t.count; });
    S.tasks.forEach(function (t) {
      var li = el('li', 'roll__i'); li.appendChild(chip(t)); li.appendChild(el('b', null, t.name));
      li.appendChild(el('span', 'roll__n', (counts[t.id] || 0) + '건')); roll.appendChild(li);
    });
    var etc = Object.keys(counts).filter(function (k) { return !S.tasks.some(function (t) { return t.id === k; }); })
      .reduce(function (n, k) { return n + counts[k]; }, 0);
    var le = el('li', 'roll__i'); le.appendChild(chip(null)); le.appendChild(el('span', 'roll__n', etc + '건')); roll.appendChild(le);

    /* ③⑤ AI 요약 — 확정된 본부만 */
    var sum = w.summary || {}, divSums = (sum.divisions || []).filter(function (s) {
      return confirmed.some(function (d) { return d.division_id === s.division_id; });
    });
    var hasSum = divSums.length > 0, st = w.summary_status;
    var box = $('#divSums'); box.innerHTML = '';
    w.divisions.forEach(function (d) {
      var s = divSums.find(function (x) { return x.division_id === d.division_id; });
      var c = el('div', 'div-card'), h = el('div', 'div-card__head');
      h.appendChild(el('b', null, d.name)); h.appendChild(go(d)); c.appendChild(h);
      c.appendChild(el('p', 'div-card__p' + (d.confirmed_at ? '' : ' muted'), d.confirmed_at ? (s ? s.text : '이 본부 요약이 아직 없어요.') : '미확정 — 본부 위클리를 확정하면 들어가요.'));
      box.appendChild(c);
    });
    var il = $('#issueList'); il.innerHTML = '';
    (sum.issues || []).forEach(function (i) {
      var li = el('li', 'item'); li.appendChild(el('span', 'item__t', i.text)); if (i.note) li.appendChild(el('span', 'item__d', i.note)); il.appendChild(li);
    });
    $('#aiSummary').hidden = !hasSum; $('#issues').hidden = !hasSum || !(sum.issues || []).length;
    $('#noSummary').hidden = hasSum;
    $('#noSumText').textContent = st === 'pending' ? '요약을 만드는 중이에요. 그동안 확정된 본부 위클리의 과제별 기록으로 보여 드려요.'
      : !confirmed.length ? '아직 확정된 본부 위클리가 없어요. 본부장이 확정하면 여기에 모여요.'
      : 'AI 요약 없음 — ' + (st === 'failed' ? '요약을 만들지 못했어요(시연 PC 연결 프로그램 확인).' : '아직 요청 전이에요.') + ' 확정된 본부 위클리의 과제별 기록으로 보여 드려요.';
    var canReq = w.can_request && confirmed.length > 0 && st !== 'pending';
    $('#retrySum').hidden = !canReq || hasSum;
    $('#retrySum').textContent = st === 'failed' ? '요약 다시 시도' : '요약 만들기';
    $('#regenBtn').hidden = !w.can_request || !hasSum; $('#regenBtn').disabled = st === 'pending';
    $('#sumMeta').textContent = st === 'pending' ? '요약을 만드는 중…' : '';

    /* ⑦ 본부별 과제별 기록 — 요약이 없을 때 */
    $('#byTask').hidden = hasSum || !confirmed.length;
    var bt = $('#byTaskDivs'); bt.innerHTML = '';
    confirmed.forEach(function (d) {
      var c = el('div', 'div-card'), h = el('div', 'div-card__head');
      h.appendChild(el('b', null, d.name)); h.appendChild(go(d)); c.appendChild(h);
      var ul = el('ul', 'roll'), mine = w.items.filter(function (i) { return i.division_id === d.division_id; });
      var groups = {}; mine.forEach(function (i) { var k = i.division_task_id || ''; (groups[k] = groups[k] || []).push(i); });
      var keys = Object.keys(groups).sort(function (a, b) {
        var ta = S.divTasks[a], tb = S.divTasks[b]; return (ta ? ta.seq : 999) - (tb ? tb.seq : 999);
      });
      keys.forEach(function (k) {
        var t = S.divTasks[k], li = el('li', 'roll__i roll__i--rec'), hd = el('div', 'roll__h');
        hd.appendChild(chip(t)); if (t) hd.appendChild(document.createTextNode(t.name));
        hd.appendChild(el('span', 'roll__n', groups[k].length + '건')); li.appendChild(hd);
        var recs = el('ul', 'recs');
        groups[k].forEach(function (i) {
          var r = el('li'); r.appendChild(el('span', 'recs__t', i.title + (i.section === 'next' ? '(다음 주 계획)' : '')));
          r.appendChild(el('span', 'recs__team', i.team_name)); recs.appendChild(r);
        });
        li.appendChild(recs); ul.appendChild(li);
      });
      if (!keys.length) ul.appendChild(el('li', 'muted', '확정본에 기록이 없어요.'));
      c.appendChild(ul); bt.appendChild(c);
    });
  }

  async function load() {
    clearTimeout(S.poll);
    var y = S.week.getFullYear();
    var r = await Promise.all([
      Boardon.rpc('get_company_weekly', { p_week: D.iso(S.week) }),
      Boardon.rpc('list_tasks', { p_level: 'company', p_owner: null, p_year: y }),
      Boardon.rpc('list_tasks', { p_level: 'division', p_owner: null, p_year: y })
    ]);
    S.w = r[0]; S.tasks = r[1].filter(function (t) { return !t.hidden; });
    S.divTasks = {}; r[2].forEach(function (t) { if (!t.hidden) S.divTasks[t.id] = t; });
    render();
    if (S.w.summary_status === 'pending') {
      Boardon.rpc('expire_stale_jobs').catch(function () {});
      S.poll = setTimeout(function () { load().catch(fail); }, 5000);
    }
  }

  async function requestSummary() {
    try { await Boardon.rpc('request_summary', { p_scope: 'company', p_org: null, p_week: D.iso(S.week) }); UI.toast('요약을 요청했어요'); }
    catch (e) { fail(e); }
    await load();
  }

  document.addEventListener('DOMContentLoaded', async function () {
    if (!window.BoardonMe) return;
    D.bindWeekNav({ get: function () { return S.week; }, set: function (w) { S.week = w; }, max: function () { return D.weekStart(D.today()); }, reload: function () { load().catch(fail); } });
    $('#retrySum').addEventListener('click', requestSummary);
    $('#regenBtn').addEventListener('click', requestSummary);
    try {
      /* ① 기본은 가장 최근에 정리된 주 — 이번 주 정리 시점 전이면 지난 주 */
      var thisWeek = D.weekStart(D.today());
      var now = await Boardon.rpc('get_company_weekly', { p_week: D.iso(thisWeek) });
      S.latest = now.closed ? thisWeek : D.add(thisWeek, -7);
      S.week = S.latest;
      await load();
    } catch (e) { fail(e); }
  });
})();
