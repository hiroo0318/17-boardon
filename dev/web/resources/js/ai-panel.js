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

  /* 연결 프로그램 받기·켜기 — AI 창 준비 안내와 AI 연동 화면이 같이 쓴다 */
  var DL = { mac: 'downloads/boardon-connector-mac.dmg', win: 'downloads/boardon-connector-windows.zip' };
  var IS_WIN = /win/i.test(navigator.platform || '') || /windows/i.test(navigator.userAgent);
  function dlLinks() {
    var w = document.createElement('span'); w.className = 'aip__dl';
    [['mac', 'Mac용 받기'], ['win', 'Windows용 받기']].sort(function (a) { return (a[0] === 'win') === IS_WIN ? -1 : 1; }).forEach(function (x) {
      var a = document.createElement('a'); a.className = 'btn btn--sm'; a.href = DL[x[0]]; a.setAttribute('download', ''); a.textContent = x[1]; w.appendChild(a);
    });
    return w;
  }
  /* boardon:// 주소로 내 PC의 연결 프로그램을 켠다(설치돼 있을 때만). 켜졌는지는 사이트 연결 상태로 확인 */
  /* 정식 서명이 없어 macOS가 처음(새 버전마다) 막는다 — 막혔을 때 할 일 */
  var MAC_BLOCKED = "Mac에서 '열지 않음' 창이 뜨면 '완료'를 누르고, 시스템 설정 › 개인정보 보호 및 보안 아래쪽의 '그래도 열기'를 누르세요(처음과 새 버전마다 한 번).";
  function launch(note, onOnline) {
    window.location.href = 'boardon://open';
    note.hidden = false; note.textContent = '켜는 중이에요… 브라우저가 열지 물으면 열기를 누르세요.' + (IS_WIN ? '' : ' ' + MAC_BLOCKED);
    var n = 0, t = setInterval(async function () {
      n++; var on = false;
      try { on = (await Boardon.rpc('chat_status')).online; } catch (e) { /* 다음에 */ }
      if (on) { clearInterval(t); note.textContent = '켜졌어요.'; if (onOnline) onOnline(); }
      else if (n >= 8) { clearInterval(t); note.textContent = '켜지지 않았어요. ' + (IS_WIN ? '' : MAC_BLOCKED + ' ') + '처음이면 연결 프로그램을 받아 설치하세요.'; }
    }, 2000);
  }
  /* 연결 프로그램 버전(caps의 ver=) — 0.2.1부터 보낸다. 없으면 과제 추천 가능(suggest) 여부로 0.2.0·그 이전을 가늠 */
  /* 최신·최소 버전은 downloads/version.json 한 곳에 — 연결 프로그램도 같은 파일을 읽는다.
     기획자 결정(12/11): 최신이 아니면 무조건 업데이트 — 새로 배포할 때 latest와 min을 같이 올린다 */
  var VC = {};
  var verReady = fetch('downloads/version.json', { cache: 'no-store' }).then(function (r) { return r.json(); })
    .then(function (o) { VC = o || {}; }).catch(function () { /* 못 읽으면 안내하지 않는다 */ });
  function cmpVer(a, b) {
    a = String(a).split('.').map(Number); b = String(b).split('.').map(Number);
    for (var i = 0; i < 3; i++) { var d = (a[i] || 0) - (b[i] || 0); if (d) return d; }
    return 0;
  }
  function verInfo(caps) {
    caps = caps || '';
    var m = /(?:^|\s)ver=([\d.]+)/.exec(caps), v = m ? m[1] : (/suggest/.test(caps) ? '0.2.0' : '0.1.0');
    return { ver: v, known: !!m, label: m ? v : '예전 버전', latest: VC.latest || '',
             update: !!VC.latest && cmpVer(v, VC.latest) < 0, block: !!VC.min && cmpVer(v, VC.min) < 0 };
  }
  function verNote(info) {
    if (info.block) return '연결 프로그램을 새 버전(' + info.latest + ')으로 바꿔야 쓸 수 있어요' + (info.known ? ' · 지금 ' + info.ver : '') + '. 지금 것을 끝내고 새로 설치해 주세요.';
    if (info.update) return '연결 프로그램 새 버전(' + info.latest + ')이 있어요' + (info.known ? ' · 지금 ' + info.ver : '') + '. 받아서 다시 설치하세요.';
    return '';
  }
  /* 업데이트 순서 — 켜져 있는 연결 프로그램을 먼저 끝내고 바꿔 설치한다. 연결 키·설정은 내 폴더(.boardon)에 남아 다시 넣지 않는다 */
  function verSteps() {
    return IS_WIN ? [
      '작업 표시줄 오른쪽의 보드온 아이콘을 오른쪽 클릭 › \'보드온 연결 끝내기\'',
      '아래 \'Windows용 받기\'로 새 파일을 받아요',
      '받은 파일 오른쪽 클릭 › 속성 › \'차단 해제\' 체크 뒤 풀고, 폴더 안 \'BoardOn Connector.vbs\'를 두 번 눌러요',
      '\'설치할까요?\'에 \'예\' — 새 버전으로 바뀌고 다시 켜져요. 받은 파일은 지워도 돼요'
    ] : [
      '메뉴 막대의 보드온 아이콘 › \'보드온 연결 끝내기\'',
      '아래 \'Mac용 받기\'로 새 파일을 받아요',
      '받은 파일(.dmg)을 열고, 창 안의 \'BoardOn Connector\'를 \'응용 프로그램\'으로 끌어 놓아요 — 물으면 \'대치\'',
      '응용 프로그램 폴더에서 \'BoardOn Connector\'를 열어요 — \'열지 않음\' 안내가 뜨면 \'완료\'를 누르고, 시스템 설정 › 개인정보 보호 및 보안 아래쪽의 \'그래도 열기\'를 눌러요(새 버전마다 한 번)'
    ];
  }
  function dlMine() {
    var a = document.createElement('a'); a.className = 'btn btn--primary btn--sm'; a.setAttribute('download', '');
    a.href = IS_WIN ? DL.win : DL.mac; a.textContent = IS_WIN ? 'Windows용 받기' : 'Mac용 받기'; return a;
  }
  window.BoardonConnector = { dlLinks: dlLinks, launch: launch, verInfo: verInfo, verNote: verNote, verSteps: verSteps, ready: verReady };

  document.addEventListener('DOMContentLoaded', function () {
    var p = $('aiPanel'), tg = $('aiToggle'), log = $('aiLog'), form = $('aiForm'), inp = $('aiInput'), setup = $('aiSetup');
    if (!p || !tg) return;
    var sendBtn = form.querySelector('[type="submit"]');
    /* 준비 안내: 켜기 · 받기 · 설치 방법 */
    setup.innerHTML = '';
    (function () {
      function el(t, c, x) { var e = document.createElement(t); if (c) e.className = c; if (x) e.textContent = x; return e; }
      setup.appendChild(el('p', null, '내 PC의 연결 프로그램이 꺼져 있어요. 켜면 AI 창을 쓸 수 있어요.'));
      var b = el('button', 'btn btn--primary btn--sm', '연결 프로그램 켜기'); b.type = 'button'; b.id = 'aiLaunch';
      var note = el('p', 'muted aip__note'); note.hidden = true;
      b.addEventListener('click', function () { launch(note, function () { checkPc(); }); });
      setup.appendChild(b); setup.appendChild(note);
      setup.appendChild(el('p', 'aip__sub', '처음이면 받아서 설치하세요.'));
      if (!IS_WIN) setup.appendChild(el('p', 'muted aip__note', MAC_BLOCKED));
      setup.appendChild(dlLinks());
      var g = el('a', 'aip__guide', '설치·설정 방법 보기'); g.href = 'ai-connect.html#aiPanelSetup'; setup.appendChild(g);
    })();
    /* 버전 안내 — 연결됐을 때만, 입력창 위에 */
    var upd = document.createElement('div'); upd.className = 'aip__upd'; upd.hidden = true;
    var updT = document.createElement('p'), updOl = document.createElement('ol');
    verSteps().forEach(function (t) { var li = document.createElement('li'); li.textContent = t; updOl.appendChild(li); });
    var updK = document.createElement('p'); updK.className = 'aip__upd-k'; updK.textContent = '연결 키와 설정은 그대로 남아 다시 넣지 않아도 돼요.';
    upd.appendChild(updT); upd.appendChild(updOl); upd.appendChild(dlMine()); upd.appendChild(updK);
    p.insertBefore(upd, form);
    var blocked = false;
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
      sendBtn.disabled = !!S.waiting || blocked; inp.disabled = !!S.waiting || blocked;
      log.scrollTop = log.scrollHeight;
    }
    function showSetup(on) { setup.hidden = !on; log.hidden = on; form.hidden = on; }

    async function checkPc() {
      try {
        var st = await Boardon.rpc('chat_status'); showSetup(!st.online && !S.waiting); await verReady;
        var info = verInfo(st.caps), note = st.online ? verNote(info) : '';
        upd.hidden = !note; updT.textContent = note; upd.classList.toggle('is-err', !!(st.online && info.block));
        if (blocked !== !!(st.online && info.block)) { blocked = !blocked; render(); }
        return st.online;
      }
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
          if (res) window.dispatchEvent(new CustomEvent('boardon:uploaded'));   // 열려 있는 보드가 새 카드를 바로 보이게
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
