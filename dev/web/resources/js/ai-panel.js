/* 사이트 AI 창(SW-WB-02-00 ㊸~㊻, 모든 화면 공통) — 내 PC 연결 프로그램 → Claude Code(본인 계정) → 보드온 MCP로 바로 카드 등록
 * 대화는 서버에 남지 않는다(전달 즉시 삭제). 메뉴를 옮겨도 이어지도록 이 브라우저 탭의 sessionStorage에만 두고,
 * 새로 고침·닫기·로그아웃 때 지운다. 모바일에서는 열지 않는다. */
(function () {
  /* AI 답의 마크다운 기호(**, #, `)를 걷어 평문으로 보인다 */
  function plain(x) { return String(x || '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#{1,6}\s+/gm, '').replace(/`([^`]+)`/g, '$1').replace(/^\s*[-*]\s+/gm, '· '); }
  var $ = function (id) { return document.getElementById(id); };
  var me = window.BoardonMe; if (!me) return;
  var KEY = 'boardon.ai.' + me.id;
  var MOBILE = window.matchMedia('(max-width: 640px)');
  var S = null, pollT = null, statT = null;

  function load() { try { return JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch (e) { return null; } }
  function save() { if (S) sessionStorage.setItem(KEY, JSON.stringify(S)); }
  function uuid() { return (crypto.randomUUID && crypto.randomUUID()) || 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, function () { return (Math.random() * 16 | 0).toString(16); }); }
  function fresh() { return { open: false, conv: uuid(), msgs: [], waiting: null }; }

  /* 새로 고치면 대화가 사라진다 */
  var nav = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
  if (nav && nav.type === 'reload') sessionStorage.removeItem(KEY);

  document.addEventListener('DOMContentLoaded', function () {
    var p = $('aiPanel'), tg = $('aiToggle'), log = $('aiLog'), form = $('aiForm'), inp = $('aiInput'), setup = $('aiSetup');
    if (!p || !tg) return;
    var sendBtn = form.querySelector('[type="submit"]');
    S = load() || fresh();

    function setVisible(open) {
      p.hidden = !open; document.body.classList.toggle('has-aip', open); tg.setAttribute('aria-expanded', String(open));
    }
    function bubble(m) {
      if (m.kind === 'result') {
        var r = document.createElement('div'); r.className = 'aip__done';
        var c = document.createElement('span'); c.className = 'chip chip--ok'; c.textContent = m.text;
        var a = document.createElement('a'); a.href = 'board.html'; a.textContent = '보드에서 보기';
        r.appendChild(c); r.appendChild(a); log.appendChild(r); return;
      }
      var d = document.createElement('div'); d.className = 'aip__msg' + (m.who === 'me' ? ' aip__msg--me' : '') + (m.kind === 'error' ? ' aip__msg--error' : '');
      var w = document.createElement('span'); w.className = 'aip__who'; w.textContent = m.who === 'me' ? '나' : 'AI';
      var t = document.createElement('p'); t.textContent = m.who === 'me' ? m.text : plain(m.text); t.style.whiteSpace = 'pre-wrap';
      d.appendChild(w); d.appendChild(t); log.appendChild(d);
    }
    function render() {
      log.innerHTML = '';
      if (!S.msgs.length) { var h = document.createElement('p'); h.className = 'muted'; h.textContent = '한 일·계획을 자유롭게 적고 "정리해서 등록해 줘"라고 하면 바로 카드로 올려요. 내 메일·Jira를 불러와 달라고 할 수도 있어요.'; log.appendChild(h); }
      S.msgs.forEach(bubble);
      if (S.waiting) bubble({ who: 'ai', text: S.waiting.note || '내 PC로 보내는 중…' });
      sendBtn.disabled = !!S.waiting; inp.disabled = !!S.waiting;
      log.scrollTop = log.scrollHeight;
    }
    function showSetup(on) { setup.hidden = !on; log.hidden = on; form.hidden = on; }

    async function checkPc() {
      try { var st = await Boardon.rpc('chat_status'); showSetup(!st.online && !S.waiting); return st.online; }
      catch (e) { return false; }
    }
    async function summarizeUploads(since) {
      try {
        var r = await Boardon.rpc('my_mcp_status'), n = { done: 0, plan: 0, updated: 0, summary: 0 };
        (r.uploads || []).forEach(function (u) { if (new Date(u.at) >= since) Object.keys(u.counts || {}).forEach(function (k) { n[k] = (n[k] || 0) + (+u.counts[k] || 0); }); });
        var parts = [];
        if (n.done) parts.push('한 일 ' + n.done + '건'); if (n.plan) parts.push('계획 ' + n.plan + '건');
        if (n.updated) parts.push('수정 ' + n.updated + '건'); if (n.summary) parts.push('위클리 요약');
        return parts.length ? '올림 · ' + parts.join(' · ') : null;
      } catch (e) { return null; }
    }
    async function poll() {
      clearTimeout(pollT);
      if (!S.waiting) return;
      try {
        var got = await Boardon.rpc('chat_poll', { p_conv: S.conv }), fin = null;
        got.forEach(function (m) { if (m.kind === 'working') S.waiting.note = m.text; else fin = m; });
        if (fin) {
          var since = new Date(S.waiting.at - 5000); S.waiting = null;
          S.msgs.push({ who: 'ai', kind: fin.kind, text: fin.text });
          var res = await summarizeUploads(since); if (res) S.msgs.push({ kind: 'result', text: res });
          save(); render(); return;
        }
        if (Date.now() - S.waiting.at > 4 * 60e3) {
          S.waiting = null; S.msgs.push({ who: 'ai', kind: 'error', text: '답이 오지 않아요. 내 PC의 연결 프로그램이 켜져 있는지 확인하고 다시 보내 주세요.' });
          save(); render(); return;
        }
        save(); render();
      } catch (e) { /* 잠깐 끊김 — 다음에 다시 */ }
      pollT = setTimeout(poll, 1500);
    }

    function open() {
      if (MOBILE.matches) return;
      S.open = true; save(); setVisible(true); render(); checkPc(); poll();
      clearInterval(statT); statT = setInterval(checkPc, 10000);
      setTimeout(function () { if (!inp.disabled && !form.hidden) inp.focus(); }, 0);
    }
    function end() {
      clearTimeout(pollT); clearInterval(statT); setVisible(false);
      sessionStorage.removeItem(KEY); S = fresh();
    }

    tg.hidden = MOBILE.matches;
    MOBILE.addEventListener && MOBILE.addEventListener('change', function () { tg.hidden = MOBILE.matches; if (MOBILE.matches && !p.hidden) setVisible(false); });
    tg.addEventListener('click', function () { if (p.hidden) open(); else end(); });
    $('aiClose').addEventListener('click', end);
    document.querySelectorAll('.gnb__logout').forEach(function (a) { a.addEventListener('click', function () { sessionStorage.removeItem(KEY); }, true); });

    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var text = inp.value.trim(); if (!text || S.waiting) return;
      try {
        await Boardon.rpc('chat_send', { p_conv: S.conv, p_text: text });
      } catch (x) {
        if (x.code === 'PC_OFFLINE') { showSetup(true); return; }
        UI.toast(x.code === 'TEXT_TOO_LONG' ? '한 번에 8,000자까지 보낼 수 있어요' : (x.message || '보내지 못했어요')); return;
      }
      S.msgs.push({ who: 'me', text: text }); S.waiting = { at: Date.now() }; inp.value = '';
      save(); render(); poll();
    });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
    });

    if (S.open) open();
  });
})();
