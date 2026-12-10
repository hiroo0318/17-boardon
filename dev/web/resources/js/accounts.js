/* 계정 · 조직 관리(SW-WB-10-00) — 관리자 전용. 조직 트리·계정 목록·계정 추가·수정·비활성화·조직 추가·이름 변경·정리 시점 */
(function () {
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var ROLE = { member: '담당자', team_lead: '팀장', division_head: '본부장', ceo: '대표', admin: '관리자' };
  var NEED = { member: 'team', team_lead: 'team', division_head: 'division', ceo: 'company', admin: null };
  var S = { orgs: [], accs: [], sel: null, editing: null };

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function fail(e) { UI.toast(e.message || '처리하지 못했어요'); }
  function org(id) { return S.orgs.find(function (o) { return o.id === id; }); }
  function kids(id) { return S.orgs.filter(function (o) { return o.parent_id === id; }); }
  function company() { return S.orgs.find(function (o) { return o.level === 'company'; }); }
  function orgLabel(o) { return !o ? '소속 없음' : o.level === 'company' ? '전사' : o.level === 'division' ? o.name + '(본부장)' : o.name; }

  /* ① 조직 트리 — 전사·본부·팀 모두 고를 수 있음 */
  function nodeBtn(o, label) {
    var b = el('button', 'org__team', label || o.name); b.type = 'button'; b.dataset.org = o.id;
    b.setAttribute('aria-pressed', String(S.sel === o.id)); return b;
  }
  function renderTree() {
    var co = company(), root = $('.org__root'); root.innerHTML = '';
    if (co) { var rb = nodeBtn(co, co.name); rb.classList.add('org__team--root'); root.appendChild(rb); }
    var ul = $('#orgList'); ul.innerHTML = '';
    kids(co && co.id).forEach(function (d) {
      var li = el('li'); li.appendChild(nodeBtn(d, d.name)); li.firstChild.classList.add('org__div');
      var sub = el('ul');
      kids(d.id).forEach(function (t) { var tl = el('li'); tl.appendChild(nodeBtn(t)); sub.appendChild(tl); });
      li.appendChild(sub); ul.appendChild(li);
    });
    var noOrg = S.accs.some(function (a) { return !a.org_unit_id; });
    if (noOrg) { var li2 = el('li', 'org__none'), b = el('button', 'org__team', '소속 없음(관리자)'); b.type = 'button'; b.dataset.org = '';
      b.setAttribute('aria-pressed', String(S.sel === '')); li2.appendChild(b); ul.appendChild(li2); }
  }

  /* ② 계정 목록 */
  function renderList() {
    var o = org(S.sel), list = S.accs.filter(function (a) { return (a.org_unit_id || '') === (S.sel || ''); });
    $('#accT').textContent = o ? (o.level === 'company' ? '전사' : o.name) : '소속 없음';
    $('#accCount').textContent = '계정 ' + list.filter(function (a) { return a.is_active; }).length +
      (list.some(function (a) { return !a.is_active; }) ? ' · 비활성 ' + list.filter(function (a) { return !a.is_active; }).length : '');
    $('#orgRename').hidden = !o;
    var tb = $('#accRows'); tb.innerHTML = '';
    if (!list.length) { var tr0 = el('tr'), td0 = el('td', 'muted', '계정이 없어요.'); td0.colSpan = 5; tr0.appendChild(td0); tb.appendChild(tr0); }
    list.forEach(function (a) {
      var tr = el('tr'); if (!a.is_active) tr.className = 'acc-off-row';
      var nm = el('td', null, a.name);
      if (a.is_demo) { nm.appendChild(document.createTextNode(' ')); nm.appendChild(el('span', 'chip chip--empty', '데모')); }
      if (!a.is_active) { nm.appendChild(document.createTextNode(' ')); nm.appendChild(el('span', 'chip chip--empty', '비활성')); }
      tr.appendChild(nm); tr.appendChild(el('td', null, a.login_id)); tr.appendChild(el('td', null, orgLabel(org(a.org_unit_id))));
      var rc = el('td'); rc.appendChild(el('span', a.role === 'member' ? 'chip' : 'chip chip--kpi', ROLE[a.role]));
      tr.appendChild(rc);
      /* 비활성 계정은 목록 행에서 바로 '다시 활성화'(퍼블 1.2.0과 같음) */
      var ec = el('td'), b = a.is_active ? el('button', 'btn btn--sm btn--ghost', '수정') : el('button', 'btn btn--sm', '다시 활성화');
      b.type = 'button'; if (a.is_active) b.dataset.accEdit = a.id; else b.dataset.accRevive = a.id;
      ec.appendChild(b); tr.appendChild(ec);
      tb.appendChild(tr);
    });
  }
  function render() { renderTree(); renderList(); }

  async function load() {
    var r = await Boardon.rpc('admin_overview');
    S.orgs = r.orgs; S.accs = r.accounts;
    if (S.sel == null || (S.sel && !org(S.sel))) { var t = S.orgs.find(function (o) { return o.level === 'team'; }); S.sel = t ? t.id : (company() || {}).id; }
    $('#closeDay').value = String(r.close.weekday); $('#closeHour').value = r.close.close_time;
    render();
  }

  /* ④ 계정 추가·수정 패널 */
  function err(id, msg) { var e = $('#' + id + 'Err'); if (!e) return; e.textContent = msg || ''; e.hidden = !msg; }
  function fillOrgs(role) {
    var sel = $('#accOrg'), keep = sel.value; sel.innerHTML = '';
    var need = NEED[role], list = S.orgs.filter(function (o) { return !need || o.level === need; });
    if (!need) sel.appendChild(new Option('소속 없음', ''));
    list.sort(function (a, b) { return ['team', 'division', 'company'].indexOf(a.level) - ['team', 'division', 'company'].indexOf(b.level); })
      .forEach(function (o) { sel.appendChild(new Option(orgLabel(o), o.id)); });
    if ([].some.call(sel.options, function (op) { return op.value === keep; })) sel.value = keep;
  }
  function openPanel(a) {
    S.editing = a || null;
    $('#accPanelT').textContent = a ? '계정 수정' : '계정 추가';
    ['accName', 'accId', 'accRole'].forEach(function (i) { err(i); });
    $('#accName').value = a ? a.name : ''; $('#accId').value = a ? a.login_id : '';
    var o = org(S.sel), role = a ? a.role : (o && o.level === 'division' ? 'division_head' : o && o.level === 'company' ? 'ceo' : 'member');
    $('#accRole').value = role; fillOrgs(role);
    $('#accOrg').value = a ? (a.org_unit_id || '') : (S.sel || '');
    var off = $('#accOff'); off.hidden = !a || a.id === window.BoardonMe.id;
    off.textContent = a && !a.is_active ? '다시 활성화' : '비활성화';
    $('#accReset').hidden = !a;
    UI.open('accPanel');
  }
  async function revive(btn) {
    var a = S.accs.find(function (x) { return x.id === btn.dataset.accRevive; }); if (!a) return;
    btn.disabled = true;
    try {
      await Boardon.rpc('admin_save_account', { p_id: a.id, p_login_id: a.login_id, p_name: a.name, p_role: a.role,
        p_org: a.org_unit_id || null, p_active: true, p_replace_lead: false });
      UI.toast(a.name + ' 계정을 다시 활성화했어요'); await load();
    } catch (e) {
      btn.disabled = false;
      if (e.code === 'LEAD_EXISTS') { UI.toast('그 조직에 이미 직책자가 있어요 — 수정에서 바꿔 주세요'); openPanel(a); }
      else UI.toast('다시 활성화하지 못했어요');
    }
  }
  async function save(active, replace) {
    var a = S.editing, name = $('#accName').value.trim(), id = $('#accId').value.trim(), role = $('#accRole').value;
    ['accName', 'accId', 'accRole'].forEach(function (i) { err(i); });
    if (!name) { err('accName', '이름을 적어 주세요.'); return; }
    if (!id) { err('accId', '로그인 아이디를 적어 주세요.'); return; }
    var args = { p_id: a ? a.id : null, p_login_id: id, p_name: name, p_role: role, p_org: $('#accOrg').value || null,
                 p_active: active == null ? (a ? a.is_active : true) : active, p_replace_lead: !!replace };
    var btn = $('#accSave'); btn.disabled = true;
    try {
      var r = await Boardon.rpc('admin_save_account', args);
      UI.close('accPanel');
      if (r.initial_password) showPw(name + ' 계정을 만들었어요.', r.initial_password);
      else UI.toast(active === false ? '비활성화했어요 — 기록은 남아요' : active === true ? '다시 활성화했어요' : '저장했어요');
      S.sel = args.p_org || ''; await load();
    } catch (e) {
      if (e.code === 'LOGIN_ID_TAKEN') err('accId', '이미 있는 아이디예요.');
      else if (e.code === 'ROLE_ORG_MISMATCH') err('accRole', '담당자·팀장은 팀, 본부장은 본부, 대표는 전사에 둬요.');
      else if (e.code === 'LEAD_EXISTS') {
        if (role === 'division_head') err('accRole', '이 본부에는 본부장(' + e.hint + ')이 있어요. 먼저 그 계정을 바꾸세요.');
        else if (window.confirm('이 팀에는 팀장 ' + e.hint + '이(가) 있어요. ' + e.hint + '을(를) 담당자로 바꾸고 저장할까요?')) { btn.disabled = false; return save(active, true); }
      } else fail(e);
    }
    btn.disabled = false;
  }

  /* 초기 비밀번호 안내 — 한 번만 보이고 복사할 수 있음 */
  function showPw(msg, pw) {
    var m = $('#pwMsg'); m.textContent = msg + ' 초기 비밀번호 '; var c = document.createElement('code'); c.id = 'pwVal'; c.textContent = pw; m.appendChild(c);
    $('#pwNotice').hidden = false;
    $('#pwNotice').scrollIntoView({ block: 'nearest' });
  }
  /* 비밀번호 초기화(2026-12-10 노완순 결정) — 무작위 새 비밀번호를 만들어 관리자에게 한 번만 보임 */
  async function resetPw() {
    var a = S.editing; if (!a) return;
    if (!window.confirm(a.name + ' 계정의 비밀번호를 초기화할까요? 지금 비밀번호로는 더 이상 로그인할 수 없어요.')) return;
    try {
      var r = await Boardon.rpc('admin_reset_password', { p_id: a.id });
      UI.close('accPanel'); showPw(a.name + ' 계정의 비밀번호를 초기화했어요.', r.initial_password);
    } catch (e) { fail(e); }
  }

  /* ① 본부·팀 추가, 이름 변경 */
  async function addOrg() {
    var o = org(S.sel), isTeam = o && (o.level === 'division' || o.level === 'team');
    var parent = !isTeam ? company() : o.level === 'division' ? o : org(o.parent_id);
    var what = isTeam ? parent.name + ' 아래 새 팀' : '새 본부';
    var name = window.prompt(what + ' 이름 (본부를 만들려면 트리에서 전사를 먼저 고르세요)');
    if (!name || !name.trim()) return;
    try {
      var r = await Boardon.rpc('admin_save_org', { p_id: null, p_name: name.trim(), p_level: isTeam ? 'team' : 'division', p_parent: parent.id });
      S.sel = r.id; UI.toast((isTeam ? '팀' : '본부') + '을 만들었어요'); await load();
    } catch (e) { fail(e); }
  }
  async function renameOrg() {
    var o = org(S.sel); if (!o) return;
    var name = window.prompt('새 이름', o.name); if (!name || !name.trim() || name.trim() === o.name) return;
    try { await Boardon.rpc('admin_save_org', { p_id: o.id, p_name: name.trim(), p_level: null, p_parent: null }); UI.toast('이름을 바꿨어요'); await load(); }
    catch (e) { fail(e); }
  }

  document.addEventListener('DOMContentLoaded', async function () {
    var me = window.BoardonMe; if (!me) return;
    if (me.role !== 'admin') { location.replace(Boardon.firstPage(me.role)); return; }
    document.addEventListener('click', function (e) {
      var n = e.target.closest('[data-org]'); if (n) { S.sel = n.dataset.org; render(); return; }
      var ed = e.target.closest('[data-acc-edit]'); if (ed) { openPanel(S.accs.find(function (a) { return a.id === ed.dataset.accEdit; })); return; }
      var rv = e.target.closest('[data-acc-revive]'); if (rv) { revive(rv); return; }
      if (e.target.closest('[data-acc-add]')) openPanel(null);
    });
    $('#accRole').addEventListener('change', function () { err('accRole'); fillOrgs(this.value); });
    $('#accId').addEventListener('input', function () { err('accId'); });
    $('#accName').addEventListener('input', function () { err('accName'); });
    $('#accSave').addEventListener('click', function () { save(); });
    $('#accOff').addEventListener('click', function () {
      var a = S.editing; if (!a) return;
      if (a.is_active && !window.confirm(a.name + ' 계정을 비활성화할까요? 로그인할 수 없게 되고, 기록은 남아요.')) return;
      save(!a.is_active);
    });
    $('#accReset').addEventListener('click', resetPw);
    $('#pwCopy').addEventListener('click', async function () {
      var v = $('#pwVal').textContent;
      try { await navigator.clipboard.writeText(v); UI.toast('비밀번호를 복사했어요'); }
      catch (e) { var r = document.createRange(); r.selectNodeContents($('#pwVal')); var sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); UI.toast('선택해 뒀어요 — Ctrl/⌘+C로 복사하세요'); }
    });
    $('#pwClose').addEventListener('click', function () { $('#pwNotice').hidden = true; $('#pwMsg').textContent = ''; });
    $('#orgAdd').addEventListener('click', addOrg);
    $('#orgRename').addEventListener('click', renameOrg);
    $('#closeSave').addEventListener('click', async function () {
      var d = $('#closeDay'), t = $('#closeHour');
      if (!window.confirm(d.options[d.selectedIndex].text + ' ' + t.value + '로 바꿀까요? 이번 주부터 새 시점이 적용돼요.')) return;
      try { await Boardon.rpc('admin_set_close', { p_weekday: +d.value, p_time: t.value }); UI.toast('정리 시점을 바꿨어요 — 이번 주부터 적용돼요'); }
      catch (e) { fail(e); }
    });
    try { await load(); } catch (e) { fail(e); }
  });
})();
