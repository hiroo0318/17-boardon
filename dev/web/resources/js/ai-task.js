/* 과제 AI 추천(2026-12-11 기획자 결정) — 내 업무 보드의 미연결 카드를 내 PC 연결 프로그램 → 본인 계정 Claude Code로 보내
 * 과제를 고르게 한다. 요청·결과는 전달 즉시 지워지고(DB), 결과는 저장을 누른 카드만 반영한다. 모바일에서는 버튼을 두지 않는다.
 * board.js가 window.BoardonAiTask.update(카드들, 과제들, 다시 불러오기, 검색 중)를 불러 준다. */
(function () {
  var $ = function (s) { return document.querySelector(s); };
  var MOBILE = window.matchMedia('(max-width: 640px)');
  var WAIT_MS = 210000, POLL_MS = 1500, CALL_MS = 20000;
  var A = { cards: [], tasks: [], reload: null, searching: false, online: null, caps: '', cliOk: null, old: false, busy: false, statT: null,
    week: null, runWeek: null, skip: {} };   // skip: 이번 화면에서 '과제 미연결'로 저장한 카드 — 다음 요청에서 뺀다(v1.8.0)

  // RPC 하나가 응답 없이 멈춰도 버튼이 묶이지 않게 — 기본 20초(ms를 주면 그 시간) 넘으면 실패로 본다
  function call(fn, args, ms) {
    return new Promise(function (ok, no) {
      var t = setTimeout(function () { var e = new Error('응답이 없어요'); e.code = 'TIMEOUT'; no(e); }, ms || CALL_MS);
      Boardon.rpc(fn, args).then(function (v) { clearTimeout(t); ok(v); }, function (e) { clearTimeout(t); no(e); });
    });
  }

  function uuid() { return (crypto.randomUUID && crypto.randomUUID()) || 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, function () { return (Math.random() * 16 | 0).toString(16); }); }
  function unlinked() { return A.cards.filter(function (c) { return !c.task_id; }); }
  function toSend() { return unlinked().filter(function (c) { return !A.skip[c.id]; }); }
  /* 주를 옮기거나 검색을 시작하면 결과 목록을 닫는다 — 저장하지 않은 행은 버림(v1.8.0) */
  function closeResult() { $('#aiSug').hidden = true; $('#aiSugList').innerHTML = ''; $('#aiSugAll').hidden = true; msg(''); }
  function md(d) { return d ? (+d.slice(5, 7)) + '/' + (+d.slice(8, 10)) : ''; }
  function taskName(t) { return '과제 ' + t.seq + ' ' + t.name; }

  async function checkPc() {
    try {
      var st = await call('chat_status'); A.online = !!st.online; A.caps = st.caps || ''; A.cliOk = st.cli_ok;
      if (window.BoardonConnector) await BoardonConnector.ready;
      A.old = !!(window.BoardonConnector && BoardonConnector.verInfo(A.caps).block);   // 최소 버전보다 낮음
    }
    catch (e) { A.online = false; }
    paint();
  }

  function paint() {
    var box = $('#aiTaskBox'); if (!box) return;
    var n = unlinked().length;
    box.hidden = MOBILE.matches || A.searching || n === 0 || !A.tasks.length;
    if (box.hidden) return;
    var go = $('#aiTaskGo'), off = $('#aiTaskOff'), noCli = $('#aiTaskNoCli'), old = $('#aiTaskOld');
    var noClaude = A.online === true && A.cliOk === false && !A.busy;   // 연결은 됐지만 Claude Code 설치·로그인 안 됨
    var isOld = A.online === true && A.old && !A.busy;                    // 연결 프로그램이 최소 버전보다 낮음
    var ready = A.online === true && !noClaude && !isOld;
    go.hidden = !ready; off.hidden = A.online !== false; noCli.hidden = !noClaude || isOld;
    if (old) old.hidden = !isOld;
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
  // 형식 검사 — 행마다 보낸 카드의 card_id, task_id는 문자열 또는 null, reason은 문자열. 중복·모르는 카드는 형식 오류
  function check(arr, sent) {
    var ids = {}, seen = {};
    sent.forEach(function (c) { ids[c.id] = true; });
    if (!arr.length) throw new Error('bad');
    arr.forEach(function (x) {
      if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error('bad');
      if (typeof x.card_id !== 'string' || !ids[x.card_id] || seen[x.card_id]) throw new Error('bad');
      if (x.task_id != null && typeof x.task_id !== 'string') throw new Error('bad');
      if (x.reason != null && typeof x.reason !== 'string') throw new Error('bad');
      seen[x.card_id] = true;
      if (x.reason) x.reason = x.reason.slice(0, 200);
    });
    return arr;
  }

  function renderResult(sent, arr) {
    if (A.searching || A.runWeek !== A.week) return;   // 그사이 주를 옮기거나 검색함 — 결과를 버림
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
    showBox(sent.length + '건 중 ' + found + '건에 과제를 골랐어요 · 바꾸거나 미연결로 두고 저장하세요'
      + (A.more > 0 ? ' · 저장한 뒤 다시 누르면 남은 ' + A.more + '건으로 이어 가요' : ''));
    msg(found ? '' : 'AI가 분명히 맞는 과제를 찾지 못했어요. 필요하면 직접 골라 저장하세요.');
    $('#aiSugAll').hidden = false;
  }

  async function saveRow(li, quiet) {
    if (li.classList.contains('is-saved')) return true;
    var c = A.cards.find(function (x) { return x.id === li.dataset.id; });
    var sel = li.querySelector('select'), btn = li.querySelector('.ai-sug__save');
    if (!c) return false;
    btn.disabled = true;
    function done(label) { li.classList.add('is-saved'); sel.disabled = true; btn.textContent = label; }
    try {
      // 과제 연결만 바꾼다(제목·내용은 그대로). 미연결로 두면 바꿀 것 없음
      if (sel.value) await call('set_card_task', { p_id: c.id, p_task: sel.value });
      else A.skip[c.id] = true;   // 미연결로 둠 — 다음 요청에서 뺀다
      done('저장됨');
      if (!quiet) UI.toast('저장했어요');
      return 'saved';
    } catch (e) {
      if (e.code === 'CARD_LINKED' || /CARD_LINKED/.test(e.message || '')) {   // 그사이 다른 화면에서 과제를 붙임 — 덮지 않음
        done('이미 연결됨');
        if (!quiet) UI.toast('그사이 다른 과제가 연결돼 있어 바꾸지 않았어요');
        return 'linked';
      }
      btn.disabled = false; UI.toast(e.code === 'TIMEOUT' ? '응답이 없어 저장하지 못했어요' : (e.message || '저장하지 못했어요')); return false;
    }
  }
  function allSaved() { return !document.querySelector('#aiSugList .ai-sug__row:not(.is-saved)'); }

  async function run() {
    if (A.busy) return;
    var rest = toSend(), sent = rest.slice(0, 40);
    if (!sent.length) { UI.toast("남은 미연결 카드는 이번에 '과제 미연결'로 저장한 카드예요"); return; }
    A.runWeek = A.week; A.more = rest.length - sent.length;
    var conv = uuid();
    A.busy = true; paint();
    $('#aiSugList').innerHTML = ''; $('#aiSugAll').hidden = true;
    showBox('미연결 ' + sent.length + '건'); msg('내 PC의 연결 프로그램에 보내는 중이에요…');
    try { await relay(conv, sent); }
    catch (e) { msg('문제가 생겨 멈췄어요. 카드는 그대로예요. 다시 눌러 주세요.', true); }
    finally { A.busy = false; paint(); }   // 어떤 경우에도 버튼을 되돌린다
  }
  async function relay(conv, sent) {
    try {
      await call('suggest_tasks', { p_conv: conv, p_cards: sent.map(function (c) { return c.id; }) });
    } catch (e) {
      if (e.code === 'PC_OFFLINE') { $('#aiSug').hidden = true; A.online = false; UI.toast('연결 프로그램이 꺼져 있어요'); return; }
      if (e.code === 'PC_NO_CLI') { $('#aiSug').hidden = true; A.cliOk = false; UI.toast('내 PC에서 Claude Code를 쓸 수 없어요'); return; }
      msg(e.code === 'PC_OLD' ? '연결 프로그램이 예전 버전이에요. AI 가져오기 화면에서 새 연결 프로그램을 받아 설치하세요.'
        : e.code === 'NO_TASKS' ? '연결할 과제가 아직 없어요. KPI · 과제에서 과제를 먼저 등록하세요.'
        : e.code === 'TIMEOUT' ? '사이트 응답이 없어 보내지 못했어요. 잠시 뒤 다시 눌러 주세요.'
        : '보내지 못했어요: ' + (e.message || ''), true);
      return;
    }
    var start = Date.now();
    var late = function () { return Date.now() - start > WAIT_MS; };
    var stop = function () { msg('시간이 오래 걸려 멈췄어요. 카드는 그대로예요. 다시 눌러 주세요.', true); };
    while (true) {
      if (late()) return stop();
      await new Promise(function (r) { setTimeout(r, POLL_MS); });
      if (late()) return stop();
      var got;
      // 결과를 받아 오는 요청은 20초로 끊지 않는다 — 서버는 돌려준 결과를 바로 지우므로 늦게 와도 버리면 안 된다(남은 대기 시간까지만 기다림)
      try { got = await call('chat_poll', { p_conv: conv }, Math.max(1000, WAIT_MS - (Date.now() - start))); } catch (e) { continue; }
      if (late()) return stop();   // 전체 대기(210초)를 넘겨 도착한 결과는 보이지 않는다
      for (var i = 0; i < got.length; i++) {
        var g = got[i];
        if (g.kind === 'working') msg(g.text || 'AI가 과제를 찾고 있어요…');
        else if (g.kind === 'error') { msg((g.text || '과제를 찾지 못했어요') + ' 카드는 그대로예요.', true); return; }
        else if (g.kind === 'suggest') {
          var arr = null;
          try { arr = check(parse(g.text), sent); } catch (e) { msg('AI 결과를 읽지 못했어요. 다시 눌러 주세요. 카드는 그대로예요.', true); }
          if (arr) renderResult(sent, arr);
          return;
        }
      }
      if (Date.now() - start > 20000 && !(await stillOnline())) { msg('PC 연결이 끊겼어요. 카드는 그대로예요. 연결 프로그램을 켠 뒤 다시 눌러 주세요.', true); return; }
    }
  }
  async function stillOnline() {
    try { return !!(await call('chat_status')).online; } catch (e) { return true; }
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
      var r = await saveRow(b.closest('.ai-sug__row'));
      if (allSaved()) $('#aiSugAll').hidden = true;
      if (r && A.reload) A.reload();   // 한 건 저장해도 보드 카드에 바로 보이게
    });
    $('#aiSugAll').addEventListener('click', async function () {
      var rows = document.querySelectorAll('#aiSugList .ai-sug__row:not(.is-saved)'), ok = 0, skip = 0;
      for (var i = 0; i < rows.length; i++) { var r = await saveRow(rows[i], true); if (r === 'saved') ok++; else if (r === 'linked') skip++; }
      UI.toast(ok + '건 저장했어요' + (skip ? ' · ' + skip + '건은 이미 연결돼 건너뛰었어요' : ''));
      if (allSaved()) $('#aiSugAll').hidden = true;
      if (A.reload) A.reload();
    });
    $('#aiSugClose').addEventListener('click', function () { $('#aiSug').hidden = true; });
    MOBILE.addEventListener('change', paint);
    checkPc();
    A.statT = setInterval(function () { if (!document.hidden && !A.busy) checkPc(); }, 15000);
  });

  window.BoardonAiTask = {
    update: function (cards, tasks, reload, searching, week) {
      var moved = (A.week != null && week !== A.week) || (!!searching && !A.searching);
      A.cards = cards || []; A.tasks = tasks || []; A.reload = reload; A.searching = !!searching; A.week = week;
      if (moved) closeResult();
      paint();
    }
  };
})();
