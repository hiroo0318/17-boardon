/* 보드온 API — DB 함수(rpc)만 부른다. 세션 토큰은 x-boardon-session 헤더로 보낸다. */
(function () {
  var C = window.BOARDON_CONFIG;
  var KEY_TOKEN = 'boardon.session', KEY_ME = 'boardon.me';

  var FIRST_PAGE = { member: 'board.html', team_lead: 'team-weekly.html', division_head: 'division-weekly.html',
                     ceo: 'company.html', admin: 'accounts.html' };

  var ERR_TEXT = {
    AUTH_REQUIRED: '로그인이 필요합니다.', LOGIN_FAILED: '아이디 또는 비밀번호가 맞지 않습니다.',
    FORBIDDEN: '권한이 없습니다.', TITLE_REQUIRED: '제목을 입력하세요.', NAME_REQUIRED: '과제명을 입력하세요.',
    TASK_NOT_MINE: '본인 KPI 과제만 연결할 수 있습니다.', TASK_IN_USE: '연결된 카드나 하위 과제가 있어 삭제할 수 없습니다.',
    NOT_CLOSED_YET: '아직 정리 시점 전이라 확정할 수 없습니다.', ALREADY_CONFIRMED: '이미 확정된 위클리입니다.',
    DIVISION_CONFIRMED: '본부 위클리가 확정돼 있어 취소할 수 없습니다.', TEAMS_NOT_CONFIRMED: '확정하지 않은 팀이 있습니다.',
    NOTHING_SELECTED: '하나 이상 고르세요.', NOT_FOUND: '찾을 수 없습니다.'
  };

  function token() { return localStorage.getItem(KEY_TOKEN); }

  async function rpc(fn, args) {
    var headers = { apikey: C.publishableKey, 'Content-Type': 'application/json', 'Content-Profile': C.schema };
    var t = token();
    if (t) headers['x-boardon-session'] = t;
    var res = await fetch(C.supabaseUrl + '/rest/v1/rpc/' + fn, { method: 'POST', headers: headers, body: JSON.stringify(args || {}) });
    var text = await res.text();
    var data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      var code = (data && data.message) || ('HTTP_' + res.status);
      if (code === 'AUTH_REQUIRED' && !/login\.html$/.test(location.pathname)) {
        clear(); location.href = 'login.html'; /* 세션 만료 → 로그인으로(01 케이스) */
      }
      var err = new Error(ERR_TEXT[code] || code);
      err.code = code; err.hint = data && data.hint;
      throw err;
    }
    return data;
  }

  function clear() { localStorage.removeItem(KEY_TOKEN); localStorage.removeItem(KEY_ME); }

  async function login(id, pw) {
    clear();
    var r = await rpc('login', { p_login_id: id, p_password: pw });
    localStorage.setItem(KEY_TOKEN, r.token);
    localStorage.setItem(KEY_ME, JSON.stringify(r.account));
    return r.account;
  }

  async function logout() {
    try { await rpc('logout'); } catch (e) { /* 이미 만료 */ }
    clear(); location.href = 'login.html';
  }

  function me() { try { return JSON.parse(localStorage.getItem(KEY_ME)); } catch (e) { return null; } }

  /* 로그인이 필요한 화면에서 부른다 — 없으면 로그인으로 */
  function requireLogin() {
    if (!token()) { location.href = 'login.html'; return null; }
    return me();
  }

  /* 날짜 — 주는 월요일 시작, 주차는 그 주 목요일이 속한 달 기준(퍼블 예시: 11/30~12/6 = 12월 1주차) */
  var DAYS = '일월화수목금토';
  var D = {
    today: function () { var d = new Date(); d.setHours(0, 0, 0, 0); return d; },
    parse: function (s) { if (s instanceof Date) return s; var p = String(s).slice(0, 10).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); },
    iso: function (d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); },
    add: function (d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; },
    weekStart: function (d) { var x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; },
    md: function (s) { if (!s) return ''; var d = D.parse(s); return (d.getMonth() + 1) + '/' + d.getDate(); },
    mdw: function (s) { var d = D.parse(s); return D.md(d) + '(' + DAYS[d.getDay()] + ')'; },
    hm: function (ts) { var d = new Date(ts); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); },
    weekName: function (ws) { var th = D.add(ws, 3); return (th.getMonth() + 1) + '월 ' + Math.ceil(th.getDate() / 7) + '주차'; },
    weekLabel: function (ws) { return D.weekName(ws) + ' (' + D.md(ws) + '~' + D.md(D.add(ws, 6)) + ')'; },
    /* 주 이동(퍼블 1.3.0) — ‹ ›는 한 주, « »는 4주, 이번 주가 아니면 '이번 주로'. o: { get, set, max(없으면 제한 없음), reload } */
    bindWeekNav: function (o) {
      function go(step) {
        var w = step === 0 ? D.weekStart(D.today()) : D.add(o.get(), step * 7), m = o.max && o.max();
        if (m && +w > +m) w = m;
        o.set(w); o.reload();
      }
      [['weekPrev4', -4], ['weekPrev', -1], ['weekNext', 1], ['weekNext4', 4], ['weekToday', 0]].forEach(function (x) {
        var b = document.getElementById(x[0]); if (b) b.addEventListener('click', function () { go(x[1]); });
      });
    },
    syncWeekNav: function (ws, max) {
      var atMax = max != null && +ws >= +max, cur = +ws === +D.weekStart(D.today());
      ['weekNext', 'weekNext4'].forEach(function (id) { var b = document.getElementById(id); if (b) b.disabled = atMax; });
      var t = document.getElementById('weekToday'); if (t) t.hidden = cur;
      var l = document.getElementById('weekLabel'); if (l) l.textContent = D.weekLabel(ws);
    }
  };

  window.Boardon = { rpc: rpc, login: login, logout: logout, me: me, requireLogin: requireLogin, date: D,
                     firstPage: function (role) { return FIRST_PAGE[role] || 'board.html'; } };
})();
