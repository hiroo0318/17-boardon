/* KPI · 과제(SW-WB-13·08·14·15) — 개인·팀·본부·전사 공용. 과제 조회·추가·수정·삭제, Action plan, 상위 매핑·하위 매핑 표 */
(function () {
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var D = Boardon.date;
  var TYPE = { strategy: '전략과제', finance: '재무실적', selfdev: '자기계발', support: '전사지원' };
  var CODE = { '전략과제': 'strategy', '재무실적': 'finance', '자기계발': 'selfdev', '전사지원': 'support' };
  var UP = { personal: 'team', team: 'division', division: 'company', company: null };
  var DOWN = { personal: null, team: 'personal', division: 'team', company: 'division' };
  var LNAME = { personal: '개인', team: '팀', division: '본부', company: '전사' };
  var ERR = { TASK_IN_USE: '연결 기록이나 하위 과제가 있어 삭제할 수 없어요', NAME_REQUIRED: '과제명을 적어 주세요', BAD_PARENT_LEVEL: '상위 과제 레벨이 맞지 않아요' };
  var S = { level: null, owner: null, year: null, me: null, orgs: [], names: {}, tasks: [], ups: [], downs: [], editing: null };

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function fail(e) { UI.toast(ERR[e.code] || e.message || '처리하지 못했어요'); }
  function org(id) { return S.orgs.find(function (o) { return o.id === id; }) || {}; }
  function upLabel(t) { return LNAME[UP[S.level]] + ' 과제 ' + t.seq + ' ' + t.name; }
  function ownerName(t) { return t.account_id ? (S.names[t.account_id] || '') : (org(t.org_unit_id).name || ''); }
  function canEdit() {
    var m = S.me; if (m.role === 'admin') return true;
    return { personal: S.owner === m.id, team: m.role === 'team_lead' && m.team_id === S.owner,
      division: m.role === 'division_head' && m.division_id === S.owner, company: m.role === 'ceo' }[S.level];
  }
  /* 하위 과제 매핑 변경 — 팀장은 팀원, 본부장은 팀, 대표는 본부 과제(전략과제·재무실적) */
  function canMap(t) {
    if (t.task_type !== 'strategy' && t.task_type !== 'finance') return false;
    return S.me.role === 'admin' || canEdit();
  }
  function seesDetail() { /* 팀원 과제 매핑 표는 팀장·본부장·대표·관리자만(08 ⑱) */
    return S.level !== 'team' || ['team_lead', 'division_head', 'ceo', 'admin'].indexOf(S.me.role) >= 0;
  }

  /* ───── 목록 ───── */
  function upCell(t, cls) {
    if (S.level === 'company') return null;
    var p = S.ups.find(function (u) { return u.id === t.parent_id; });
    if (p) return el('span', cls || 'task__up', '→ ' + upLabel(p));
    if (t.task_type === 'selfdev' || t.task_type === 'support') return el('span', 'muted', '상위 없음 · ' + TYPE[t.task_type]);
    return el('span', 'chip chip--warn', '상위 미연결');
  }
  function childText(t) {
    var kids = S.downs.filter(function (d) { return d.parent_id === t.id; });
    if (!kids.length) return '담당 없음';
    var shown = kids.filter(function (d) { return !d.hidden; }), hid = kids.length - shown.length;
    if (!seesDetail()) return '연결된 ' + LNAME[DOWN[S.level]] + ' 과제 ' + kids.length + '건';
    var s = shown.map(function (d) { return ownerName(d) + ' 과제 ' + d.seq; }).join(' · ');
    return s + (hid ? (s ? ' · ' : '') + '그 밖에 ' + hid + '건' : '');
  }
  function taskItem(t, n) {
    var li = el('li', 'task'), id = 'tb-' + t.id, open = false;
    li.dataset.id = t.id;
    var r = el('div', 'task__row');
    var tg = el('button', 'expander__toggle', '▸'); tg.type = 'button'; tg.dataset.expand = id; tg.setAttribute('aria-expanded', 'false'); tg.setAttribute('aria-label', '상세 펼치기');
    r.appendChild(tg); r.appendChild(el('span', 'task__no', '과제 ' + t.seq));
    var ty = el('span'); ty.appendChild(el('span', 'chip chip--kpi task__type', TYPE[t.task_type])); r.appendChild(ty);
    var nm = el('button', 'task__t', t.name); nm.type = 'button'; nm.dataset.expand = id; nm.setAttribute('aria-expanded', 'false'); r.appendChild(nm);
    var sw = t.sub_weights || {}, subs = Object.keys(sw).map(function (k) { return k + ' ' + sw[k]; }).join(' · ');
    r.appendChild(el('span', 'task__w', '가중치 ' + (t.weight == null ? '-' : t.weight + '%') + (subs ? ' (' + subs + ')' : '')));
    var up = upCell(t); if (up) r.appendChild(up);
    if (t.ai_updated_at) r.appendChild(el('span', 'chip chip--source', 'AI에서 올림 · ' + D.md(t.ai_updated_at) + ' ' + D.hm(t.ai_updated_at)));
    var cnt = el('span', 'task__cnt', '연결 기록 '); cnt.appendChild(el('b', null, String(t.linked_cards || 0))); r.appendChild(cnt);
    if (canEdit()) { var ed = el('button', 'btn btn--sm btn--ghost', '수정'); ed.type = 'button'; ed.dataset.kpiEdit = t.id; r.appendChild(ed); }
    li.appendChild(r);

    var b = el('div', 'expander__body task__body'); b.id = id; b.hidden = !open;
    var tp = el('p', 'task__target'); tp.appendChild(el('b', null, t.task_type === 'selfdev' ? '목표' : 'Target'));
    tp.appendChild(document.createTextNode(' ' + (t.target || '-') + ' '));
    if (t.basis) tp.appendChild(el('span', 'muted', '· 설정근거: ' + t.basis));
    b.appendChild(tp);
    var ap = el('div', 'ap'); ap.appendChild(el('span', 'ap__label', 'Action plan'));
    var ol = el('ol', 'ap__list'); (t.action_items || []).forEach(function (a) { ol.appendChild(el('li', null, a.text)); });
    ap.appendChild(ol);
    if (canEdit()) { var add = el('button', 'btn btn--sm btn--ghost ap__add', '+ 추가'); add.type = 'button'; add.dataset.apAdd = t.id; ap.appendChild(add); }
    else if (!(t.action_items || []).length) ol.appendChild(el('li', 'muted', '없음'));
    b.appendChild(ap);
    if (DOWN[S.level]) {
      var sub = el('p', 'task__sub'); sub.appendChild(el('span', 'muted', '연결된 하위 과제'));
      sub.appendChild(document.createTextNode(' ' + childText(t))); b.appendChild(sub);
    }
    li.appendChild(b);
    return li;
  }

  /* 하위 과제 매핑 표 — 팀: 팀원 개인 과제, 본부: 팀 과제, 전사: 본부 과제(+팀 과제 펼치기) */
  function mapTable() {
    var box = $('#mapTable'); if (!box) return;
    var tb = $('tbody', box); tb.innerHTML = '';
    var rows = S.downs.filter(function (d) { return !d.hidden && S.downOwners.indexOf(d.account_id || d.org_unit_id) >= 0; });
    box.hidden = !seesDetail() || (!rows.length && S.level !== 'team');
    if (box.hidden) return;
    var owners = S.downOwners.slice();
    owners.forEach(function (o) {
      var mine = rows.filter(function (d) { return (d.account_id || d.org_unit_id) === o; });
      if (!mine.length && S.level === 'team') {
        var tr0 = el('tr'); tr0.appendChild(el('td', null, S.names[o] || '')); tr0.appendChild(el('td', null, '개인 과제 없음'));
        tr0.appendChild(el('td')); tr0.appendChild(el('td')); tb.appendChild(tr0); return;
      }
      mine.forEach(function (d) {
        var tr = el('tr');
        tr.appendChild(el('td', null, ownerName(d)));
        tr.appendChild(el('td', null, '과제 ' + d.seq + ' ' + d.name));
        tr.appendChild(el('td', null, TYPE[d.task_type]));
        var td = el('td');
        if (d.task_type === 'selfdev' || d.task_type === 'support') td.appendChild(el('span', 'muted', '상위 없음(정상)'));
        else if (canMap(d)) {
          var cell = el('span', 'map-cell'), sel = el('select', 'select select--sm map-sel');
          sel.setAttribute('aria-label', '과제 ' + d.seq + ' ' + d.name + ' 상위 과제'); sel.dataset.task = d.id;
          S.tasks.forEach(function (t) { sel.appendChild(new Option('과제 ' + t.seq + ' ' + t.name, t.id)); });
          sel.appendChild(new Option('상위 없음', '')); sel.value = S.tasks.some(function (t) { return t.id === d.parent_id; }) ? d.parent_id : '';
          cell.appendChild(sel); td.appendChild(cell);
          if (!sel.value) { td.appendChild(document.createTextNode(' ')); td.appendChild(el('span', 'chip chip--warn', '상위 미연결')); }
        } else {
          var p = S.tasks.find(function (t) { return t.id === d.parent_id; });
          td.appendChild(p ? document.createTextNode('과제 ' + p.seq + ' ' + p.name) : el('span', 'chip chip--warn', '상위 미연결'));
        }
        tr.appendChild(td);
        if (S.level === 'company') { /* ⑤⑥ 팀 과제 열 — 본부 과제에 연결된 팀 과제 */
          var tc = el('td'), kids = S.grand.filter(function (g) { return g.parent_id === d.id; });
          var shown = kids.filter(function (g) { return !g.hidden; });
          tc.textContent = !kids.length ? '없음' : shown.map(function (g) { return (org(g.org_unit_id).name || '') + ' 과제 ' + g.seq; }).join(' · ')
            + (kids.length > shown.length ? (shown.length ? ' · ' : '') + (kids.length - shown.length) + '건' : '');
          tr.appendChild(tc);
        }
        tb.appendChild(tr);
      });
    });
  }

  function showSum() {
    var sum = S.tasks.reduce(function (s, t) { return s + (+t.weight || 0); }, 0);
    var b = $('#weightRule b'); if (b) b.textContent = sum + '%';
    var diff = $('#ruleDiff'); diff.hidden = sum === 100 || !S.tasks.length; diff.innerHTML = '';
    if (!diff.hidden) {
      diff.appendChild(document.createTextNode(' ')); diff.appendChild(el('span', 'chip chip--warn', '규칙과 다름'));
      diff.appendChild(document.createTextNode(' 합계가 100%가 아니에요(' + (sum > 100 ? '+' : '') + (sum - 100) + '%p)'));
    }
  }

  function render() {
    var list = $('#taskList'), ol = $('.tasks', list), empty = $('.box--dashed');
    ol.innerHTML = '';
    S.tasks.forEach(function (t, n) { ol.appendChild(taskItem(t, n)); });
    $('.box__sub', list).textContent = S.year + '년';
    list.hidden = !S.tasks.length; empty.hidden = !!S.tasks.length;
    $('b', empty).textContent = S.year + '년 과제가 아직 없어요';
    var cp = $('#copyYear'); if (cp) { cp.textContent = (S.year - 1) + '년 과제 복사'; cp.hidden = !canEdit(); }
    $('.muted', empty).textContent = canEdit() ? '직전 연도 과제를 복사해 시작할 수 있어요.' : '아직 등록된 과제가 없어요.';
    $('#addTask').hidden = !canEdit();
    showSum(); mapTable();
    if (S.level === 'personal' && S.me.role !== 'member' && S.owner === S.me.id)
      $('.muted', empty).textContent = '직책자는 개인 KPI가 없어요 — 맡은 조직의 KPI가 본인 KPI예요.';
  }

  /* ───── 불러오기 ───── */
  async function load() {
    var y = S.year, lv = S.level, me = S.me, calls = [Boardon.rpc('list_tasks', { p_level: lv, p_owner: S.owner, p_year: y })];
    var upOwner = lv === 'personal' ? S.ownerTeam : lv === 'team' ? org(S.owner).parent_id : null;
    calls.push(UP[lv] ? Boardon.rpc('list_tasks', { p_level: UP[lv], p_owner: upOwner, p_year: y }) : Promise.resolve([]));
    calls.push(DOWN[lv] ? Boardon.rpc('list_tasks', { p_level: DOWN[lv], p_owner: null, p_year: y }) : Promise.resolve([]));
    calls.push(lv === 'company' ? Boardon.rpc('list_tasks', { p_level: 'team', p_owner: null, p_year: y }) : Promise.resolve([]));
    var r = await Promise.all(calls);
    S.tasks = r[0].filter(function (t) { return !t.hidden; });
    S.ups = r[1].filter(function (t) { return !t.hidden; });
    var ids = S.tasks.map(function (t) { return t.id; });
    /* 하위: 이 화면 과제에 매핑된 것 + 표에 보일 하위 조직·사람의 과제 */
    S.downs = r[2].filter(function (d) { return ids.indexOf(d.parent_id) >= 0 || S.downOwners.indexOf(d.account_id || d.org_unit_id) >= 0; });
    S.grand = r[3];
    render();
  }

  /* ───── 추가·수정 패널 ───── */
  function apRow(v) {
    var li = el('li'), inp = el('input', 'input'); inp.value = v ? v.text : ''; if (v) li.dataset.id = v.id;
    inp.setAttribute('aria-label', 'Action plan'); li.appendChild(inp);
    var o = el('span', 'ap-edit__ord');
    [['ap-edit__up', '위로', '↑'], ['ap-edit__dn', '아래로', '↓']].forEach(function (x) {
      var b = el('button', 'btn btn--icon btn--sm ' + x[0], x[2]); b.type = 'button'; b.setAttribute('aria-label', x[1]); o.appendChild(b);
    });
    li.appendChild(o);
    var rm = el('button', 'btn btn--icon btn--sm ap-edit__rm', '✕'); rm.type = 'button'; rm.setAttribute('aria-label', '항목 지우기'); li.appendChild(rm);
    return li;
  }
  function setType(code, keep) {
    $$('#kType button').forEach(function (b) { b.setAttribute('aria-pressed', String(CODE[b.dataset.type] === code)); });
    $$('#kpiPanel .fin-only').forEach(function (x) { x.hidden = code !== 'finance'; });
    var self = code === 'selfdev';
    $$('#kpiPanel .k-tlabel').forEach(function (x) { x.textContent = self ? '목표' : 'Target'; });
    $('#kTarget').placeholder = code === 'finance' ? '금액 Target (예: 매출 12억 · 이익 3억)' : self ? '목표(수준)' : 'Target(수치·금액·수준)';
    if (!keep && $('#kUpper') && (self || code === 'support')) $('#kUpper').value = '';
  }
  function curType() { var b = $('#kType button[aria-pressed="true"]'); return CODE[b ? b.dataset.type : '전략과제']; }
  function fillBasis() {
    var p = S.ups.find(function (u) { return u.id === $('#kUpper').value; });
    if (p) $('#kBasis').value = "'" + String(S.year).slice(2) + '년 ' + LNAME[UP[S.level]] + ' KPI(' + LNAME[UP[S.level]] + ' 과제 ' + p.seq + ')';
  }
  function openPanel(t) {
    S.editing = t || null;
    $('#kpiPanelT').textContent = t ? '과제 수정' : '과제 추가';
    $('#kNameErr').hidden = true; $('#kName').removeAttribute('aria-invalid');
    $('#kName').value = t ? t.name : '';
    setType(t ? t.task_type : 'strategy', true);
    var sw = (t && t.sub_weights) || {};
    var fin = $$('#kpiPanel .k-fin input'); if (fin[0]) fin[0].value = sw['매출'] || ''; if (fin[1]) fin[1].value = sw['이익'] || '';
    $('#kWeight').value = t && t.weight != null ? t.weight : '';
    $('#kTarget').value = t ? (t.target || '') : ''; $('#kBasis').value = t ? (t.basis || '') : '';
    var up = $('#kUpper');
    if (up) {
      up.innerHTML = '';
      S.ups.forEach(function (u) { up.appendChild(new Option(upLabel(u), u.id)); });
      up.appendChild(new Option('상위 없음', ''));
      up.value = t && t.parent_id && S.ups.some(function (u) { return u.id === t.parent_id; }) ? t.parent_id : '';
    }
    var ol = $('#kAp'); ol.innerHTML = '';
    var items = t ? t.action_items || [] : [];
    (items.length ? items : [null, null]).forEach(function (a) { ol.appendChild(apRow(a)); });
    var used = t && ((t.own_cards || 0) > 0 || S.downs.some(function (d) { return d.parent_id === t.id; }));
    $('#kpiDel').hidden = !t || used; $('#kpiDelNote').hidden = !used;
    UI.open('kpiPanel');
  }
  function payload(t, over) {
    var p = { level: S.level, year: S.year, task_type: t.task_type, name: t.name, weight: t.weight, sub_weights: t.sub_weights,
      target: t.target, amount_target: t.amount_target, basis: t.basis, action_items: t.action_items };
    if (S.level === 'personal') p.account_id = S.owner; else if (S.owner) p.org_unit_id = S.owner;
    Object.keys(over || {}).forEach(function (k) { p[k] = over[k]; });
    return p;
  }
  async function savePanel() {
    var name = $('#kName').value.trim();
    if (!name) { $('#kNameErr').hidden = false; $('#kName').setAttribute('aria-invalid', 'true'); $('#kName').focus(); return; }
    var code = curType(), fin = $$('#kpiPanel .k-fin input'), sw = null;
    if (code === 'finance' && fin.length && (fin[0].value || fin[1].value)) sw = { '매출': +fin[0].value || 0, '이익': +fin[1].value || 0 };
    var w = $('#kWeight').value.trim(), tgt = $('#kTarget').value.trim();
    var aps = $$('#kAp li').map(function (li) { var v = $('input', li).value.trim(); return v ? (li.dataset.id ? { id: li.dataset.id, text: v } : { text: v }) : null; }).filter(Boolean);
    var parent = $('#kUpper') ? $('#kUpper').value || null : null, t = S.editing;
    var p = payload({ task_type: code, name: name, weight: w === '' ? null : +w, sub_weights: sw, target: tgt || null,
      amount_target: code === 'finance' ? tgt || null : null, basis: $('#kBasis').value.trim() || null, action_items: aps });
    var btn = $('#kpiSave'); btn.disabled = true;
    try {
      if (t) {
        /* 상위를 바꿨으면 매핑 먼저(설정근거를 자동으로 바꿈) → 화면에 적힌 설정근거로 저장 */
        if ($('#kUpper') && (t.parent_id || null) !== parent) await Boardon.rpc('set_task_mapping', { p_task: t.id, p_parent: parent });
        await Boardon.rpc('save_task', { p_id: t.id, p: p });
      } else {
        p.parent_id = parent;
        await Boardon.rpc('save_task', { p_id: null, p: p });
      }
      UI.close('kpiPanel'); await load();
      var sum = S.tasks.reduce(function (s, x) { return s + (+x.weight || 0); }, 0);
      UI.toast(sum === 100 ? '저장했어요' : '저장했어요 — 가중치 합계가 규칙과 달라요');
    } catch (e) { fail(e); }
    btn.disabled = false;
  }

  async function copyYear() {
    var prev = (await Boardon.rpc('list_tasks', { p_level: S.level, p_owner: S.owner, p_year: S.year - 1 })).filter(function (t) { return !t.hidden; });
    if (!prev.length) { UI.toast((S.year - 1) + '년 과제가 없어요'); return; }
    if (!window.confirm((S.year - 1) + '년 과제 ' + prev.length + '건을 ' + S.year + '년으로 복사할까요? 상위 매핑은 새 연도에서 다시 골라요.')) return;
    try {
      for (var i = 0; i < prev.length; i++) {
        var t = prev[i];
        await Boardon.rpc('save_task', { p_id: null, p: payload(t, { seq: t.seq, year: S.year, parent_id: null,
          action_items: (t.action_items || []).map(function (a) { return { text: a.text }; }) }) });
      }
      UI.toast(prev.length + '건을 복사했어요');
    } catch (e) { fail(e); }
    await load();
  }

  /* 펼친 과제의 Action plan 바로 추가(⑬) */
  function quickAp(btn) {
    var t = S.tasks.find(function (x) { return x.id === btn.dataset.apAdd; });
    var li = el('li'), inp = el('input', 'input'); inp.placeholder = '적고 Enter'; inp.setAttribute('aria-label', '새 Action plan');
    li.appendChild(inp); $('.ap__list', btn.parentNode).appendChild(li); inp.focus();
    inp.addEventListener('keydown', async function (e) {
      if (e.key === 'Escape') { li.remove(); return; }
      if (e.key !== 'Enter' || !inp.value.trim()) return;
      inp.disabled = true;
      try {
        await Boardon.rpc('save_task', { p_id: t.id, p: payload(t, { action_items: (t.action_items || []).concat([{ text: inp.value.trim() }]) }) });
        UI.toast('Action plan을 더했어요'); await load();
        UI.setExpanded($('[data-expand="tb-' + t.id + '"]'), true);
      } catch (err) { fail(err); inp.disabled = false; }
    });
  }

  function bind() {
    document.addEventListener('click', function (e) {
      if (e.target.closest('[data-kpi-add]')) { openPanel(null); return; }
      var ed = e.target.closest('[data-kpi-edit]');
      if (ed) { openPanel(S.tasks.find(function (t) { return t.id === ed.dataset.kpiEdit; })); return; }
      var ap = e.target.closest('[data-ap-add]'); if (ap) { quickAp(ap); return; }
      var ty = e.target.closest('#kType button'); if (ty) { setType(CODE[ty.dataset.type]); return; }
      var del = e.target.closest('.ap-edit__rm'); if (del) { del.closest('li').remove(); return; }
      var mv = e.target.closest('.ap-edit__up, .ap-edit__dn');
      if (mv) {
        var li = mv.closest('li'), ol = li.parentNode;
        if (mv.classList.contains('ap-edit__up') && li.previousElementSibling) ol.insertBefore(li, li.previousElementSibling);
        else if (mv.classList.contains('ap-edit__dn') && li.nextElementSibling) ol.insertBefore(li.nextElementSibling, li);
        mv.focus(); return;
      }
      var y = e.target.closest('#yearPick button');
      if (y) {
        $$('#yearPick button').forEach(function (b) { b.setAttribute('aria-pressed', String(b === y)); });
        S.year = +y.dataset.year; load().catch(fail);
      }
    });
    document.addEventListener('change', async function (e) {
      var s = e.target.closest('.map-sel'); if (!s) return;
      try { await Boardon.rpc('set_task_mapping', { p_task: s.dataset.task, p_parent: s.value || null }); UI.toast('상위 매핑을 바꿨어요 — 담당자에게 알리고 설정근거도 바꿨어요'); }
      catch (err) { fail(err); }
      await load();
    });
    if ($('#kUpper')) $('#kUpper').addEventListener('change', fillBasis);
    $('#kName').addEventListener('input', function () { this.removeAttribute('aria-invalid'); $('#kNameErr').hidden = true; });
    $('#kApAdd').addEventListener('click', function () { $('#kAp').appendChild(apRow(null)); $('#kAp li:last-child input').focus(); });
    $('#kpiSave').addEventListener('click', savePanel);
    $('#kpiDel').addEventListener('click', async function () {
      if (!S.editing || !window.confirm('이 과제를 삭제할까요?')) return;
      try { await Boardon.rpc('delete_task', { p_id: S.editing.id }); UI.close('kpiPanel'); UI.toast('과제를 삭제했어요'); await load(); }
      catch (err) { fail(err); }
    });
    var cp = $('#copyYear'); if (cp) cp.addEventListener('click', function () { copyYear().catch(fail); });
  }

  /* ───── 누구의 KPI를 볼지 ───── */
  function addPicker(opts, cur, onPick) {
    if (opts.length < 2) return;
    var sel = el('select', 'select select--sm'); sel.id = 'ownerSel'; sel.setAttribute('aria-label', '볼 대상');
    opts.forEach(function (o) { sel.appendChild(new Option(o[1], o[0])); }); sel.value = cur;
    sel.addEventListener('change', function () { onPick(sel.value); });
    $('#kpiTitle').after(sel);
  }
  async function resolveOwner() {
    var me = S.me, q = new URLSearchParams(location.search), lv = S.level;
    S.orgs = await Boardon.rpc('visible_orgs');
    var teams = S.orgs.filter(function (o) { return o.level === 'team'; }), divs = S.orgs.filter(function (o) { return o.level === 'division'; });
    var go = function (k, v) { location.search = '?' + k + '=' + v; };
    if (lv === 'personal') {
      /* 본인 또는 볼 수 있는 팀원(팀장·본부장·대표·관리자) */
      var people = [];
      if (me.role !== 'member') {
        var lists = await Promise.all(teams.map(function (t) { return Boardon.rpc('team_members', { p_team: t.id }).then(function (m) { return { t: t, m: m }; }); }));
        lists.forEach(function (x) { x.m.forEach(function (p) { S.names[p.id] = p.name; S.teamOf = S.teamOf || {}; S.teamOf[p.id] = x.t.id; if (p.role === 'member') people.push([p.id, p.name + ' · ' + x.t.name]); }); });
      }
      S.names[me.id] = me.name;
      var acc = q.get('acc');
      S.owner = people.some(function (p) { return p[0] === acc; }) ? acc : me.role === 'member' ? me.id : (people[0] || [me.id])[0];
      S.ownerTeam = S.owner === me.id ? me.team_id : S.teamOf[S.owner];
      $('#kpiTitle').textContent = (S.owner === me.id ? '내 KPI · ' : '개인 KPI · ') + S.names[S.owner];
      addPicker(people, S.owner, function (v) { go('acc', v); });
      S.downOwners = [];
    } else if (lv === 'team') {
      var tq = q.get('team');
      S.owner = teams.some(function (t) { return t.id === tq; }) ? tq : teams.some(function (t) { return t.id === me.team_id; }) ? me.team_id : (teams[0] || {}).id;
      $('#kpiTitle').textContent = '팀 KPI · ' + org(S.owner).name;
      addPicker(teams.map(function (t) { return [t.id, t.name]; }), S.owner, function (v) { go('team', v); });
      var mem = await Boardon.rpc('team_members', { p_team: S.owner });
      mem.forEach(function (p) { S.names[p.id] = p.name; });
      S.downOwners = mem.filter(function (p) { return p.role === 'member'; }).map(function (p) { return p.id; });
    } else if (lv === 'division') {
      var dq = q.get('div');
      S.owner = divs.some(function (d) { return d.id === dq; }) ? dq : divs.some(function (d) { return d.id === me.division_id; }) ? me.division_id : (divs[0] || {}).id;
      $('#kpiTitle').textContent = '본부 KPI · ' + org(S.owner).name;
      addPicker(divs.map(function (d) { return [d.id, d.name]; }), S.owner, function (v) { go('div', v); });
      S.downOwners = teams.filter(function (t) { return t.parent_id === S.owner; }).map(function (t) { return t.id; });
    } else {
      S.owner = null;
      S.downOwners = divs.map(function (d) { return d.id; });
    }
  }

  document.addEventListener('DOMContentLoaded', async function () {
    if (!$('#kpi') || !window.BoardonMe) return;
    S.me = window.BoardonMe;
    var cur = $('#levelTabs [aria-current="page"]').getAttribute('href');
    S.level = cur.replace('kpi-', '').replace('.html', '');
    var py = $('#yearPick button[aria-pressed="true"]'); S.year = py ? +py.dataset.year : D.today().getFullYear();
    $('#addTask').hidden = true;
    bind();
    try { await resolveOwner(); if (S.level === 'company' || S.owner) await load(); else UI.toast('볼 수 있는 대상이 없어요'); }
    catch (e) { fail(e); }
  });
})();
