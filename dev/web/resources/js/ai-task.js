/* 과제 AI 추천(2026-12-11 기획자 결정) — 내 업무 보드의 미연결 카드를 내 PC 연결 프로그램 → 본인 계정 Claude Code로 보내
 * 과제를 고르게 한다. 요청·결과는 전달 즉시 지워지고(DB), 결과는 저장을 누른 카드만 반영한다. 모바일에서는 버튼을 두지 않는다.
 * board.js가 window.BoardonAiTask.update(카드들, 과제들, 다시 불러오기, 검색 중)를 불러 준다. */
(function () {
  var $ = function (s) { return document.querySelector(s); };
  var MOBILE = window.matchMedia('(max-width: 640px)');
  var WAIT_MS = 210000, POLL_MS = 1500;
  var A = { cards: [], tasks: [], reload: null, searching: false, online: null, caps: '', busy: false, statT: null };

  function uuid() { return (crypto.randomUUID && crypto.randomUUID()) || 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, function () { return (Math.random() * 16 | 0).toString(16); }); }
  function unlinked() { return A.cards.filter(function (c) { return !c.task_id; }); }
  function md(d) { return d ? (+d.slice(5, 7)) + '/' + (+d.slice(8, 10)) : ''; }
  function taskName(t) { return '과제 ' + t.seq + ' ' + t.name; }

  async function checkPc() {
    try { var st = await Boardon.rpc('chat_status'); A.online = !!st.online; A.caps = st.caps || ''; }
    catch (e) { A.online = false; }
    paint();
  }

  function paint() {
    var box = $('#aiTaskBox'); if (!box) return;
    var n = unlinked().length;
    box.hidden = MOBILE.matches || A.searching || n === 0 || !A.tasks.length;
    if (box.hidden) return;
    var go = $('#aiTaskGo'), off = $('#aiTaskOff');
    var ready = A.online === true;
    go.hidden = !ready; off.hidden = ready || A.online === null;
    go.disabled = A.busy;
    go.textContent = A.busy ? 'AI가 과제를 찾고 있어요…' : '미연결 ' + n + '건 · AI로 과제 찾기';
  }

  function msg(t, err) { var m = $('#aiSugMsg'); m.textContent = t || ''; m.classList.toggle('is-err', !!err); }
  function showBox(sub) { $('#aiSug').hidden = false; $('#aiSugSub').textContent = sub || ''; }

  function parse(text) {
    var t = String(text || '').replace(/```(?:json)?/g, '').trim();
    var a = t.indexOf('['), b = t.lastIndexOf(']');
    if (a < 0 || b < a) throw new Error('결과를 읽지 못했어요');
    var arr = JSON.parse(t.slice(a, b + 1));
    if (!Array.isArray(arr)) throw new Error('결과를 읽지 못했어요');
    return arr;
  }

  function renderResult(sent, arr) {
    var taskIds = {}; A.tasks.forEach(function (t) { taskIds[t.id] = t; });
    var pick = {}; arr.forEach(function (x) { if (x && x.card_id) pick[x.card_id] = x; });
    var list = $('#aiSugList'); list.innerHTML = '';
    var found = 0;
    sent.forEach(function (c) {
      var x = pick[c.id] || {}, tid = taskIds[x.task_id] ? x.task_id : '';
      if (tid) found++;
      var li = document.createElement('li'); li.className = 'ai-sug__row'; li.dataset.id = c.id;
      var t = document.createElement('div'); t.className = 'ai-sug__t';
      var b = document.createElement('b'); b.textContent = c.title; t.appendChild(b);
      var why = document.createElement('span');
      why.textContent = (c.kind === 'plan' ? '계획 · 목표 ' + md(c.target_date) : '한 일 · ' + md(c.done_date)) + (x.reason ? ' — ' + x.reason : '');
      t.appendChild(why);
      var sel = document.createElement('select'); sel.className = 'select'; sel.setAttribute('aria-label', c.title + ' 과제');
      sel.appendChild(new Option('과제 미연결', ''));
      A.tasks.forEach(function (k) { sel.appendChild(new Option(taskName(k), k.id)); });
      sel.value = tid;
      var sv = document.createElement('button'); sv.type = 'button'; sv.className = 'btn btn--sm ai-sug__save'; sv.textContent = '저장';
      li.appendChild(t); li.appendChild(sel); li.appendChild(sv); list.appendChild(li);
    });
    showBox(sent.length + '건 중 ' + found + '건에 과제를 골랐어요 · 바꾸거나 미연결로 두고 저장하세요');
    msg(found ? '' : 'AI가 분명히 맞는 과제를 찾지 못했어요. 필요하면 직접 골라 저장하세요.');
    $('#aiSugAll').hidden = false;
  }

  async function saveRow(li, quiet) {
    if (li.classList.contains('is-saved')) return true;
    var c = A.cards.find(function (x) { return x.id === li.dataset.id; });
    var sel = li.querySelector('select'), btn = li.querySelector('.ai-sug__save');
    if (!c) return false;
    btn.disabled = true;
    try {
      if (sel.value || c.task_id) await Boardon.rpc('save_card', { p_id: c.id, p: { title: c.title, task_id: sel.value || null } });   // 미연결 그대로면 바꿀 것 없음
      li.classList.add('is-saved'); sel.disabled = true; btn.textContent = '저장됨';
      if (!quiet) UI.toast('저장했어요');
      return true;
    } catch (e) { btn.disabled = false; UI.toast(e.message || '저장하지 못했어요'); return false; }
  }
  function allSaved() { return !document.querySelector('#aiSugList .ai-sug__row:not(.is-saved)'); }

  async function run() {
    var sent = unlinked().slice(0, 40); if (!sent.length || A.busy) return;
    var conv = uuid();
    A.busy = true; paint();
    $('#aiSugList').innerHTML = ''; $('#aiSugAll').hidden = true;
    showBox('미연결 ' + sent.length + '건'); msg('내 PC의 연결 프로그램에 보내는 중이에요…');
    try {
      await Boardon.rpc('suggest_tasks', { p_conv: conv, p_cards: sent.map(function (c) { return c.id; }) });
    } catch (e) {
      A.busy = false;
      if (e.code === 'PC_OFFLINE') { $('#aiSug').hidden = true; A.online = false; paint(); UI.toast('연결 프로그램이 꺼져 있어요'); return; }
      msg(e.code === 'PC_OLD' ? '연결 프로그램이 예전 버전이에요. AI 가져오기 화면에서 새 연결 프로그램을 받아 설치하세요.'
        : e.code === 'NO_TASKS' ? '연결할 과제가 아직 없어요. KPI · 과제에서 과제를 먼저 등록하세요.'
        : '보내지 못했어요: ' + (e.message || ''), true);
      paint(); return;
    }
    var start = Date.now(), done = false;
    while (!done) {
      await new Promise(function (r) { setTimeout(r, POLL_MS); });
      if (Date.now() - start > WAIT_MS) { msg('시간이 오래 걸려 멈췄어요. 카드는 그대로예요. 다시 눌러 주세요.', true); break; }
      var got;
      try { got = await Boardon.rpc('chat_poll', { p_conv: conv }); } catch (e) { continue; }
      for (var i = 0; i < got.length; i++) {
        var g = got[i];
        if (g.kind === 'working') msg(g.text || 'AI가 과제를 찾고 있어요…');
        else if (g.kind === 'error') { msg((g.text || '과제를 찾지 못했어요') + ' 카드는 그대로예요.', true); done = true; }
        else if (g.kind === 'suggest') {
          try { renderResult(sent, parse(g.text)); } catch (e) { msg('AI 결과를 읽지 못했어요. 다시 눌러 주세요. 카드는 그대로예요.', true); }
          done = true;
        }
      }
      if (!done && Date.now() - start > 20000 && !(await stillOnline())) { msg('PC 연결이 끊겼어요. 카드는 그대로예요. 연결 프로그램을 켠 뒤 다시 눌러 주세요.', true); break; }
    }
    A.busy = false; paint();
  }
  async function stillOnline() {
    try { return !!(await Boardon.rpc('chat_status')).online; } catch (e) { return true; }
  }

  document.addEventListener('DOMContentLoaded', function () {
    if (!$('#aiTaskBox')) return;
    $('#aiTaskGo').addEventListener('click', run);
    $('#aiTaskOn').addEventListener('click', function () {
      var tg = document.getElementById('aiToggle'), p = document.getElementById('aiPanel');
      if (tg && p && p.hidden) tg.click();   // AI 창을 열면 켜기 안내가 보인다
      var b = document.getElementById('aiLaunch'); if (b) b.focus();
    });
    $('#aiSugList').addEventListener('click', async function (e) {
      var b = e.target.closest('.ai-sug__save'); if (!b) return;
      await saveRow(b.closest('.ai-sug__row'));
      if (allSaved()) { $('#aiSugAll').hidden = true; if (A.reload) A.reload(); }
    });
    $('#aiSugAll').addEventListener('click', async function () {
      var rows = document.querySelectorAll('#aiSugList .ai-sug__row:not(.is-saved)'), ok = 0;
      for (var i = 0; i < rows.length; i++) if (await saveRow(rows[i], true)) ok++;
      UI.toast(ok + '건 저장했어요');
      if (allSaved()) $('#aiSugAll').hidden = true;
      if (A.reload) A.reload();
    });
    $('#aiSugClose').addEventListener('click', function () { $('#aiSug').hidden = true; });
    MOBILE.addEventListener('change', paint);
    checkPc();
    A.statT = setInterval(function () { if (!document.hidden && !A.busy) checkPc(); }, 15000);
  });

  window.BoardonAiTask = {
    update: function (cards, tasks, reload, searching) {
      A.cards = cards || []; A.tasks = tasks || []; A.reload = reload; A.searching = !!searching; paint();
    }
  };
})();
