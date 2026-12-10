/* 보드온 사이트 MCP 서버(SW-WB-11-00 ④) — Streamable HTTP, 상태 없음, JSON 응답만
 * 인증: Authorization: Bearer <연결 키> → DB에 x-boardon-key로 넘기고, 권한·이력은 DB 함수가 맡는다.
 * 이 서버는 secret key를 쓰지 않는다 — 공개 키 + 사용자 연결 키로만 boardon 스키마의 함수를 부른다. */
const CFG = require('./_config');

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const SOURCE = { type: 'object', description: '출처 — 같은 url·같은 구분의 카드가 이미 있으면 새로 만들지 않고 기존 카드를 알려 준다',
  properties: { type: { type: 'string', enum: ['sent_mail', 'recv_mail', 'jira', 'wiki'], description: '보낸 메일·받은 메일·Jira·위키' },
    url: { type: 'string', description: '원문 위치' }, summary: { type: 'string', description: '한 줄 요약' } } };
const CARD_FIELDS = {
  title: { type: 'string', description: '제목' },
  body: { type: 'string', description: '업무 내역' },
  target_date: { type: 'string', format: 'date', description: '계획 카드의 목표일(YYYY-MM-DD) — 비우면 오늘' },
  done_date: { type: 'string', format: 'date', description: '한 일 카드의 완료일(YYYY-MM-DD) — 비우면 오늘' },
  status: { type: 'string', enum: ['예정', '진행중', '회신대기', '확인필요', '검토중', '보류', '이슈'], description: '계획 카드의 상태' },
  weekly_include: { type: 'boolean', description: '주간 반영 — 주지 않으면 체크' },
  task_id: { type: 'string', description: 'KPI 과제 id(list_my_tasks) — 비우면 과제 미연결' },
  action_item_id: { type: 'string', description: 'Action plan id(list_my_tasks)' },
  work_group: { type: 'string', description: '업무군 — 비우면 내 기본 업무군' },
  field_values: { type: 'object', description: '업무군 항목 값' }
};
const TOOLS = [
  { name: 'add_card', fn: 'mcp_add_card',
    description: '내 업무 보드에 계획·한 일 카드를 바로 올린다. 보낸 메일·Jira 완료·위키 작성은 한 일(done), 받은 메일(놓친 업무)은 계획(plan). 같은 출처로 같은 구분의 카드가 있으면 duplicate, 내 계획 카드에 연결된 Jira가 완료되면 그 카드를 한 일로 옮긴다(moved_plan).',
    inputSchema: { type: 'object', required: ['kind', 'title'], properties: Object.assign({
      kind: { type: 'string', enum: ['plan', 'done'], description: 'plan=계획, done=한 일' } }, CARD_FIELDS, {
      source: SOURCE, jira_key: { type: 'string', description: 'Jira 티켓 키(예: ABC-123)' },
      jira_title: { type: 'string' }, jira_status: { type: 'string' } }) },
    args: function (a) { var p = Object.assign({}, a); var today = kstToday();
      if (p.kind === 'plan' && !p.target_date) p.target_date = today;
      if (p.kind === 'done' && !p.done_date) p.done_date = today;
      return { p: p }; } },
  { name: 'update_card', fn: 'mcp_update_card',
    description: '내 카드를 고친다(내용·구분·날짜·과제 연결·주간 반영). 주지 않은 값은 그대로 둔다.',
    inputSchema: { type: 'object', required: ['id'], properties: Object.assign({
      id: { type: 'string', description: '카드 id(list_cards)' },
      kind: { type: 'string', enum: ['plan', 'done'] }, date_reason: { type: 'string', description: '목표일을 바꿀 때 사유' } }, CARD_FIELDS) },
    args: function (a) { var p = Object.assign({}, a); delete p.id; return { p_id: a.id, p: p }; } },
  { name: 'delete_card', fn: 'delete_card',
    description: '내 카드 지우기(보드에서 사라짐). 사용자가 지워 달라고 분명히 말했을 때만 쓴다. 카드 id는 list_cards로 찾는다.',
    inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string', description: '카드 id(list_cards)' } } },
    args: function (a) { return { p_id: a.id }; } },
  { name: 'list_cards', fn: 'list_cards', description: '내 카드 조회 — 한 주(월~일)의 계획·한 일.',
    inputSchema: { type: 'object', properties: { week: { type: 'string', format: 'date', description: '그 주의 아무 날짜 — 비우면 이번 주' } } },
    args: function (a) { return { p_week_start: monday(a.week) }; } },
  { name: 'list_my_tasks', fn: 'my_tasks',
    description: '내 KPI 과제 목록 — 담당자는 개인 과제, 직책자는 맡은 조직의 과제(과제 id·이름·Action plan). add_card의 task_id·action_item_id에 쓴다.',
    inputSchema: { type: 'object', properties: { year: { type: 'integer', description: '연도 — 비우면 올해' } } },
    args: function (a) { return { p_year: a.year || null }; } },
  { name: 'get_weekly', fn: 'get_my_weekly', description: '내 위클리 조회.',
    inputSchema: { type: 'object', properties: { week: { type: 'string', format: 'date', description: '그 주의 아무 날짜 — 비우면 이번 주' } } },
    args: function (a) { return { p_week: a.week || kstToday() }; } },
  { name: 'save_weekly_summary', fn: 'mcp_save_weekly_summary',
    description: '내 위클리 요약 올리기 — 같은 주에 다시 올리면 새 요약으로 바뀌고 이전 요약은 이력으로 남는다.',
    inputSchema: { type: 'object', required: ['text'], properties: { text: { type: 'string', description: '요약 본문' },
      week: { type: 'string', format: 'date', description: '그 주의 아무 날짜 — 비우면 이번 주' } } },
    args: function (a) { return { p_week: a.week || kstToday(), p_text: a.text }; } },
  { name: 'get_kpi', fn: 'list_tasks', description: 'KPI 조회 — 볼 수 있는 범위만 내용이 보이고, 나머지는 hidden.',
    inputSchema: { type: 'object', required: ['level'], properties: {
      level: { type: 'string', enum: ['personal', 'team', 'division', 'company'], description: '개인·팀·본부·전사' },
      owner: { type: 'string', description: '개인 과제면 계정 id, 조직 과제면 조직 id — 비우면 그 레벨 전체' },
      year: { type: 'integer', description: '연도 — 비우면 올해' } } },
    args: function (a) { return { p_level: a.level, p_owner: a.owner || null, p_year: a.year || +kstToday().slice(0, 4) }; } },
  { name: 'save_task', fn: 'save_task', description: 'KPI 과제 등록·수정 — 권한이 있는 레벨만(화면과 같음). id가 없으면 새로 만든다.',
    inputSchema: { type: 'object', required: ['task'], properties: {
      id: { type: 'string', description: '고칠 과제 id — 비우면 새 과제' },
      task: { type: 'object', description: '과제 값 — level, name, task_type(strategy·finance·selfdev·support), weight, target, basis, year, account_id 또는 org_unit_id, parent_id, action_items 등' } } },
    args: function (a) { return { p_id: a.id || null, p: a.task }; } },
  { name: 'set_task_mapping', fn: 'set_task_mapping', description: '과제의 상위 과제 매핑 지정·변경 — 바뀌면 그 과제 담당자에게 알림이 간다.',
    inputSchema: { type: 'object', required: ['task_id'], properties: { task_id: { type: 'string' },
      parent_id: { type: ['string', 'null'], description: '상위 과제 id — null이면 매핑 해제' } } },
    args: function (a) { return { p_task: a.task_id, p_parent: a.parent_id || null }; } }
];
const ERR_KO = { AUTH_REQUIRED: '연결 키가 없거나 폐기됐어요 — 보드온 AI 연동 화면에서 키를 확인하세요.', FORBIDDEN: '권한이 없어요(화면 권한과 같아요).' };

function kstToday() { return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); }
function monday(d) { var t = new Date((d || kstToday()) + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); }

async function rpc(key, fn, body) {
  const r = await fetch(CFG.supabaseUrl + '/rest/v1/rpc/' + fn, { method: 'POST',
    headers: { apikey: CFG.publishableKey, 'Content-Type': 'application/json', 'Content-Profile': CFG.schema, 'Accept-Profile': CFG.schema, 'x-boardon-key': key },
    body: JSON.stringify(body || {}) });
  const text = await r.text(); let data = null; try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
  if (!r.ok) { const e = new Error((data && data.message) || ('HTTP ' + r.status)); e.code = data && data.message; e.hint = data && data.hint; throw e; }
  return data;
}

const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
const bad = (id, code, message) => ({ jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } });

async function handle(msg, key) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return bad(msg && msg.id, -32600, 'Invalid Request');
  const isNote = msg.id === undefined || msg.id === null;
  const p = msg.params || {};
  switch (msg.method) {
    case 'initialize': {
      await rpc(key, 'my_mcp_status');   // 키 확인 — 잘못된 키면 AUTH_REQUIRED
      const v = VERSIONS.indexOf(p.protocolVersion) >= 0 ? p.protocolVersion : VERSIONS[0];
      return ok(msg.id, { protocolVersion: v, capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'boardon', title: '보드온', version: '1.0.0' },
        instructions: '보드온(전사 업무 관리) 사이트 MCP. 메일·Jira·위키는 이 앱에 연결된 다른 MCP로 읽고, 고른 업무를 add_card로 올린다. 과제 연결이 필요하면 list_my_tasks로 id를 먼저 찾는다. 올린 카드는 확인 단계 없이 바로 보드에 들어간다.' });
    }
    case 'ping': return isNote ? null : ok(msg.id, {});
    case 'tools/list': return ok(msg.id, { tools: TOOLS.map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
    case 'tools/call': {
      const t = TOOLS.find(x => x.name === p.name);
      if (!t) return bad(msg.id, -32602, 'Unknown tool: ' + p.name);
      try {
        const data = await rpc(key, t.fn, t.args(p.arguments || {}));
        return ok(msg.id, { content: [{ type: 'text', text: JSON.stringify(data) }] });
      } catch (e) {
        if (e.code === 'AUTH_REQUIRED') throw e;
        return ok(msg.id, { isError: true, content: [{ type: 'text', text: (ERR_KO[e.code] || e.message) + (e.hint ? ' (' + e.hint + ')' : '') }] });
      }
    }
    default:
      if (isNote) return null;   // notifications/initialized 등
      return bad(msg.id, -32601, 'Method not found: ' + msg.method);
  }
}

module.exports = async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); res.statusCode = 405; return res.end(); }   // SSE 스트림은 제공하지 않음
  const auth = req.headers.authorization || '';
  const key = auth.replace(/^Bearer\s+/i, '').trim();
  if (!key) { res.statusCode = 401; res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify(bad(null, -32001, ERR_KO.AUTH_REQUIRED))); }

  let body = req.body;
  if (body === undefined || typeof body === 'string' || Buffer.isBuffer(body)) {
    let raw = typeof body === 'string' || Buffer.isBuffer(body) ? String(body) : '';
    if (!raw) { for await (const ch of req) raw += ch; }
    try { body = JSON.parse(raw); } catch (e) { res.statusCode = 400; res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify(bad(null, -32700, 'Parse error'))); }
  }
  const batch = Array.isArray(body), msgs = batch ? body : [body];
  try {
    const out = (await Promise.all(msgs.map(m => handle(m, key)))).filter(Boolean);
    if (!out.length) { res.statusCode = 202; return res.end(); }
    res.statusCode = 200; res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(batch ? out : out[0]));
  } catch (e) {
    res.statusCode = e.code === 'AUTH_REQUIRED' ? 401 : 500; res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(bad(batch ? null : body.id, -32001, ERR_KO[e.code] || e.message)));
  }
};
