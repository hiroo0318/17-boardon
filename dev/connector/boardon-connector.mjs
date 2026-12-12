#!/usr/bin/env node
/* 보드온 연결 프로그램 — 사이트 안 AI 창의 말을 내 PC의 Claude Code(본인 계정)로 실행하고 답을 돌려준다.
 *
 * - 내 PC가 사이트에 접속해 본인 요청만 가져간다. 사이트가 PC로 접속하지 않는다.
 * - 본인 연결 키(AI 연동 화면에서 발급)로 들어간다. 대화 내용은 사이트에 남지 않고(전달 즉시 삭제),
 *   CLI도 세션을 저장하지 않게(--no-session-persistence) 실행한다. 이어지는 대화는 이 프로그램이 켜져 있는 동안 메모리에만 둔다.
 * - CLI 권한: 기본 도구(파일·명령 실행 등)는 모두 끄고(--tools ""), 설정의 allowedTools에 적은 MCP 도구만 허용한다.
 *   그 밖의 도구는 묻지 않고 거절한다(--permission-mode dontAsk). '전부 허용'으로는 실행하지 않는다.
 *
 * 실행: node boardon-connector.mjs            (설정: ~/.boardon/connector.json — connector.example.json 참고)
 *       node boardon-connector.mjs --check    (설정·CLI 로그인·사이트 연결만 확인하고 끝냄)
 * Node 18 이상, 다른 패키지 없음.
 */
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, chmodSync, existsSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';

const VERSION = '0.2.3';
const CAPS = 'suggest ver=' + VERSION + ' os=node';   // 사이트가 버전을 보고 업데이트를 안내한다
const HOME = process.env.BOARDON_HOME || join(homedir(), '.boardon');
const CONFIG_FILE = process.env.BOARDON_CONFIG || join(HOME, 'connector.json');

/* 공개 값(사이트 config.js와 같음 — secret key 아님) */
const DEFAULTS = {
  supabaseUrl: 'https://hzzfjsgaajlrflnezcmk.supabase.co',
  publishableKey: 'sb_publishable_WEKt2QYNWtPWzQNkWbmypA_NR8LXWq-',
  mcpUrl: 'https://17-boardon-web.vercel.app/mcp',
  cli: 'claude',
  claudePath: 'claude',
  pcName: hostname(),
  allowedTools: ['mcp__boardon'],
  model: null,
  pollMs: 2000,        // 대화·추천이 오가는 동안(최근 1분) 묻는 간격
  idlePollMs: 10000,   // 0.2.3: 평소 묻는 간격 — 사이트 '연결됨' 기준(20초) 안
  timeoutSec: 180,
  keepTurns: 10,
  summaryToken: null   // 위클리 AI 요약을 맡는 시연 PC만 — 관리자가 발급한 연결 프로그램 토큰
};

function log(...a) { console.log(new Date().toLocaleTimeString('ko-KR', { hour12: false }), ...a); }
function die(msg) { console.error('✗ ' + msg); process.exit(1); }

function loadConfig() {
  if (!existsSync(CONFIG_FILE)) die('설정 파일이 없어요: ' + CONFIG_FILE + '\n  connector.example.json을 그 자리에 복사하고 연결 키를 넣으세요.');
  let c; try { c = JSON.parse(readFileSync(CONFIG_FILE, 'utf8')); } catch (e) { die('설정 파일을 읽지 못했어요(JSON 형식 확인): ' + e.message); }
  c = Object.assign({}, DEFAULTS, c);
  if (!c.key || !/^swb_/.test(c.key)) die('설정의 key에 보드온 연결 키(swb_로 시작)를 넣으세요 — 사이트 > AI 연동에서 발급.');
  if (c.cli !== 'claude') die('지금은 cli: "claude"(Claude Code)만 지원해요.');
  if (!Array.isArray(c.allowedTools) || !c.allowedTools.length) die('allowedTools는 비울 수 없어요(최소 "mcp__boardon").');
  if (c.allowedTools.some(t => !/^mcp__[A-Za-z0-9_-]+(__[A-Za-z0-9_*-]+)?$/.test(t))) die('allowedTools에는 MCP 도구(mcp__서버 또는 mcp__서버__도구)만 적을 수 있어요.');
  return c;
}

const C = loadConfig();

/* ───── 사이트(DB 함수) 호출 ───── */
async function rpc(fn, body, asConnector) {
  const auth = asConnector ? { 'x-boardon-connector': C.summaryToken } : { 'x-boardon-key': C.key };
  const r = await fetch(C.supabaseUrl + '/rest/v1/rpc/' + fn, { method: 'POST',
    headers: Object.assign({ apikey: C.publishableKey, 'Content-Type': 'application/json', 'Content-Profile': 'boardon', 'Accept-Profile': 'boardon' }, auth),
    body: JSON.stringify(body || {}) });
  const t = await r.text(); let d = null; try { d = t ? JSON.parse(t) : null; } catch (e) { d = t; }
  if (!r.ok) { const e = new Error((d && d.message) || 'HTTP ' + r.status); e.code = d && d.message; throw e; }
  return d;
}

/* ───── CLI ───── */
function run(cmd, args, opts = {}) {
  return new Promise(resolve => {
    let out = '', err = '', done = false;
    const p = spawn(cmd, args, { cwd: opts.cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = opts.timeoutSec ? setTimeout(() => { if (!done) { p.kill('SIGTERM'); err += '\n[시간 초과]'; } }, opts.timeoutSec * 1000) : null;
    p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; });
    p.on('error', e => { done = true; if (timer) clearTimeout(timer); resolve({ code: -1, out, err: e.message }); });
    p.on('close', code => { done = true; if (timer) clearTimeout(timer); resolve({ code, out, err }); });
  });
}

let cliOk = null;
async function checkCli() {
  const r = await run(C.claudePath, ['auth', 'status', '--json'], { timeoutSec: 20 });
  if (r.code === -1) { cliOk = false; log('✗ Claude Code를 찾지 못했어요(claudePath 확인):', r.err.trim()); return; }
  try { cliOk = !!JSON.parse(r.out).loggedIn; } catch (e) { cliOk = r.code === 0; }
  log(cliOk ? '✓ Claude Code 로그인됨' : '✗ Claude Code 로그인 안 됨 — 터미널에서 claude 를 실행해 본인 계정으로 로그인하세요');
}

const WORK = join(HOME, 'work');
const MCP_FILE = join(HOME, 'mcp-boardon.json');
function writeMcpConfig() {
  mkdirSync(WORK, { recursive: true });
  writeFileSync(MCP_FILE, JSON.stringify({ mcpServers: { boardon: { type: 'http', url: C.mcpUrl, headers: { Authorization: 'Bearer ' + C.key } } } }, null, 2));
  try { chmodSync(MCP_FILE, 0o600); } catch (e) { /* Windows */ }
}

function kstToday() { return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); }
const SYSTEM = () => [
  '너는 보드온(전사 업무 관리 사이트) 안의 AI 창이다. 사용자는 이 사이트에 로그인한 본인이고, 너는 그 사람 PC의 Claude Code로 실행된다.',
  '오늘은 ' + kstToday() + '(한국 시간)이다.',
  '- 사용자가 한 일·계획을 적고 등록을 부탁하면 정리해서 boardon MCP의 add_card로 바로 올린다. 확인을 따로 묻지 않는다. 한 일은 done, 계획은 plan.',
  '- 과제 연결이 필요하면 list_my_tasks로 과제 id를 찾는다. 맞는 과제가 없으면 과제 없이 올린다.',
  '- 보드온 카드 지우기(delete_card)는 사용자가 이번 말에서 지워 달라고 분명히 했을 때만 한다. 어떤 카드인지 헷갈리면 지우지 말고 묻는다.',
  '- 메일·Jira·위키는 허용된 조회 도구로만 읽는다. 원문을 바꾸거나 보내지 않는다.',
  '- 올린 뒤에는 무엇을 올렸는지(구분·제목·날짜, 중복이면 기존 카드)를 짧게 알려 준다.',
  '- 한국어로, 짧고 쉽게 답한다. 답은 평문으로 쓰고 마크다운 기호(**, #, 표)는 쓰지 않는다.'
].join('\n');

const convs = new Map();   // conv → { turns: [{u, a}], at }
function promptFor(conv, text) {
  const s = convs.get(conv);
  if (!s || !s.turns.length) return text;
  const hist = s.turns.map(t => '사용자: ' + t.u + '\nAI: ' + t.a).join('\n\n');
  return '[지금까지 이 창의 대화]\n' + hist + '\n\n[이번 말]\n' + text;
}
function remember(conv, u, a) {
  const s = convs.get(conv) || { turns: [] };
  s.turns.push({ u, a }); while (s.turns.length > C.keepTurns) s.turns.shift(); s.at = Date.now(); convs.set(conv, s);
}
setInterval(() => { const cut = Date.now() - 30 * 60e3; for (const [k, s] of convs) if (s.at < cut) convs.delete(k); }, 60e3).unref();

async function ask(conv, text) {
  const args = ['-p', promptFor(conv, text), '--output-format', 'json', '--no-session-persistence',
    '--tools', '', '--permission-mode', 'dontAsk', '--allowedTools', C.allowedTools.join(','),
    '--mcp-config', MCP_FILE, '--append-system-prompt', SYSTEM(), '--setting-sources', 'project,local'];
  if (C.allowedTools.every(t => t === 'mcp__boardon' || t.startsWith('mcp__boardon__'))) args.push('--strict-mcp-config');
  if (C.model) args.push('--model', C.model);
  const r = await run(C.claudePath, args, { cwd: WORK, timeoutSec: C.timeoutSec });
  let j = null; try { j = JSON.parse(r.out); } catch (e) { /* not json */ }
  if (j && typeof j.result === 'string' && !j.is_error) return { kind: 'text', text: j.result };
  const why = (j && j.result) || r.err.trim().split('\n').slice(-3).join(' ') || ('종료 코드 ' + r.code);
  if (/log ?in|login|auth/i.test(why)) { cliOk = false; return { kind: 'error', text: 'Claude Code가 로그인돼 있지 않아요. 내 PC 터미널에서 claude를 실행해 로그인한 뒤 다시 보내 주세요.' }; }
  if (/limit|usage/i.test(why)) return { kind: 'error', text: 'Claude 사용 한도에 닿았어요. 잠시 뒤 다시 보내 주세요. (' + why.slice(0, 120) + ')' };
  return { kind: 'error', text: '답을 만들지 못했어요: ' + why.slice(0, 300) };
}

/* ───── 위클리 AI 요약(05·06·07 — 시연 PC 한 대, 설정에 summaryToken이 있을 때만) ─────
 * 사이트가 쌓은 요약 요청을 가져가 Claude Code로 요약을 만들어 돌려준다. 도구·MCP는 쓰지 않는다(입력만으로 요약). */
const SUM_RULE = {
  team: { field: 'team_task_id', shape: '[{"task_id": "<items의 team_task_id 값, 과제가 없으면 null>", "text": "그 과제의 이번 주 요약 1~3문장"}]' },
  division: { field: 'division_task_id', shape: '[{"task_id": "<items의 division_task_id 값, 과제가 없으면 null>", "text": "그 과제의 이번 주 요약 1~3문장"}]' },
  company: { field: null, shape: '{"divisions": [{"division_id": "<divisions의 division_id>", "text": "그 본부의 이번 주 요약 2~4문장"}], "issues": [{"text": "전사가 알아야 할 이슈 한 줄", "note": "어느 본부·과제인지"}]}' }
};
function summaryPrompt(job) {
  const r = SUM_RULE[job.scope];
  return [
    '아래 JSON은 보드온 ' + ({ team: '팀', division: '본부', company: '전사' })[job.scope] + ' 위클리(' + job.week_start + ' 주)의 기록이다.',
    r.field ? '- items를 ' + r.field + '별로 묶어, 과제마다 한 줄 요약을 만든다. excluded가 true인 항목은 뺀다. 과제가 없는 항목은 task_id null(기타·일상 업무)로 묶는다.'
            : '- 확정된 본부(confirmed_at이 있는 divisions)만 본부별로 요약하고, 전사가 알아야 할 이슈를 고른다.',
    '- 기록에 없는 내용은 지어내지 않는다. 진척률(%) 표현은 쓰지 않는다. 한국어, 짧고 쉬운 문장.',
    '- 답은 다른 말 없이 JSON 하나만: ' + r.shape,
    '', JSON.stringify(job.input)
  ].join('\n');
}
function parseJson(t) {
  const m = String(t || '').replace(/```(?:json)?/g, '').trim();
  const a = m.search(/[\[{]/); if (a < 0) throw new Error('JSON이 없음');
  return JSON.parse(m.slice(a, Math.max(m.lastIndexOf(']'), m.lastIndexOf('}')) + 1));
}
function checkShape(scope, v) {
  if (scope === 'company') { if (!v || !Array.isArray(v.divisions)) throw new Error('형식이 다름'); v.issues = Array.isArray(v.issues) ? v.issues : []; return v; }
  if (!Array.isArray(v) || v.some(x => typeof x.text !== 'string')) throw new Error('형식이 다름');
  return v.map(x => ({ task_id: x.task_id || null, text: x.text }));
}
async function summarize(job) {
  log('← 요약 요청 (' + job.scope + ', ' + job.week_start + ')');
  const args = ['-p', summaryPrompt(job), '--output-format', 'json', '--no-session-persistence', '--tools', '',
    '--strict-mcp-config', '--permission-mode', 'dontAsk', '--setting-sources', 'project,local'];
  if (C.model) args.push('--model', C.model);
  const r = await run(C.claudePath, args, { cwd: WORK, timeoutSec: C.timeoutSec });
  let out = null, error = null;
  try {
    const j = JSON.parse(r.out);
    if (j.is_error) throw new Error(String(j.result).slice(0, 200));
    out = checkShape(job.scope, parseJson(j.result));
  } catch (e) { error = 'summary_failed: ' + (e.message || (r.err || '').slice(-200)); }
  await rpc('connector_finish_job', { p_job: job.id, p_output: out, p_error: error }, true).catch(e => log('✗ 요약 돌려주기 실패:', e.message));
  log('→ 요약 ' + (error ? '실패 (' + error + ')' : '보냄'));
}

/* ───── 과제 AI 추천 — 사이트(DB)가 만든 요청 글을 도구·MCP 없이 Claude Code로 돌려 결과 글을 그대로 돌려준다 ───── */
async function suggest(text) {
  const args = ['-p', text, '--output-format', 'json', '--no-session-persistence', '--tools', '',
    '--strict-mcp-config', '--permission-mode', 'dontAsk', '--setting-sources', 'project,local'];
  if (C.model) args.push('--model', C.model);
  const r = await run(C.claudePath, args, { cwd: WORK, timeoutSec: C.timeoutSec });
  let j = null; try { j = JSON.parse(r.out); } catch (e) { /* not json */ }
  if (j && typeof j.result === 'string' && !j.is_error) return { kind: 'suggest', text: j.result };
  const why = (j && j.result) || r.err.trim().split('\n').slice(-3).join(' ') || ('종료 코드 ' + r.code);
  if (/log ?in|login|auth/i.test(why)) { cliOk = false; return { kind: 'error', text: 'Claude Code가 로그인돼 있지 않아요. 로그인한 뒤 다시 눌러 주세요.' }; }
  if (/limit|usage/i.test(why)) return { kind: 'error', text: 'Claude 사용 한도에 닿았어요. 잠시 뒤 다시 눌러 주세요.' };
  return { kind: 'error', text: '과제를 찾지 못했어요: ' + String(why).slice(0, 200) };
}

/* ───── 돌기 ───── */
const queue = []; let busy = false;
async function work() {
  if (busy) return; busy = true;
  try {
    while (queue.length) {
      const m = queue.shift();
      if (m.kind === 'suggest') {
        log('← 과제 추천 요청');
        await rpc('pc_reply', { p_conv: m.conv, p_kind: 'working', p_text: '내 PC의 Claude Code가 과제를 찾고 있어요…' }).catch(() => {});
        const a = await suggest(m.text);
        await rpc('pc_reply', { p_conv: m.conv, p_kind: a.kind, p_text: a.text }).catch(e => log('✗ 결과 보내기 실패:', e.message));
        log('→ 과제 추천 보냄 (' + a.kind + ')');
        continue;
      }
      log('← 받은 말 (' + m.text.length + '자)');
      await rpc('pc_reply', { p_conv: m.conv, p_kind: 'working', p_text: '내 PC의 Claude Code가 처리하고 있어요…' }).catch(() => {});
      const a = await ask(m.conv, m.text);
      if (a.kind === 'text') remember(m.conv, m.text, a.text);
      await rpc('pc_reply', { p_conv: m.conv, p_kind: a.kind, p_text: a.text }).catch(e => log('✗ 답 보내기 실패:', e.message));
      log('→ 답 보냄 (' + a.kind + ')');
    }
  } finally { busy = false; activeUntil = Date.now() + 60e3; }
}

function idleMs() { return Math.max(C.pollMs, C.idlePollMs || 10000); }
let lastErr = '', sumBusy = false, activeUntil = 0, lastSum = 0;
async function tick() {
  try {
    const got = await rpc('pc_pull', { p_pc_name: C.pcName, p_cli: C.cli, p_cli_ok: cliOk, p_caps: CAPS });
    if (lastErr) { log('✓ 사이트에 다시 연결됐어요'); lastErr = ''; }
    if (got && got.length) { activeUntil = Date.now() + 60e3; queue.push(...got); work(); }
    if (C.summaryToken && !sumBusy && Date.now() - lastSum >= idleMs() - 500) {
      sumBusy = true; lastSum = Date.now();
      try { const job = await rpc('connector_claim_job', {}, true); if (job) await summarize(job); }
      catch (e) { if (e.code === 'CONNECTOR_AUTH') log('✗ summaryToken이 맞지 않아요 — 위클리 요약은 건너뛰어요'); }
      finally { sumBusy = false; }
    }
  } catch (e) {
    const msg = e.code === 'AUTH_REQUIRED' ? '연결 키가 맞지 않거나 폐기됐어요 — 사이트 > AI 연동에서 키를 확인하고 설정을 고치세요.' : e.message;
    if (msg !== lastErr) { log('✗ ' + msg); lastErr = msg; }
  }
}

/* 새 버전 확인 — 사이트 downloads/version.json(30분마다). 최신이 아니면 기록에 알린다 */
const SITE_URL = 'https://17-boardon-web.vercel.app';
let toldVer = null;
function cmpVer(a, b) { a = String(a).split('.').map(Number); b = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d; } return 0; }
async function checkVersion() {
  try {
    const o = await (await fetch(SITE_URL + '/downloads/version.json', { cache: 'no-store', signal: AbortSignal.timeout(10000) })).json();
    if (o.latest && cmpVer(VERSION, o.latest) < 0 && toldVer !== o.latest) {
      toldVer = o.latest;
      log('새 버전 ' + o.latest + '이 있어요 (지금 ' + VERSION + ') — 새 boardon-connector.mjs로 바꿔 다시 켜세요' + (o.min && cmpVer(VERSION, o.min) < 0 ? ' · 업데이트해야 AI 창을 쓸 수 있어요' : ''));
    }
  } catch { /* 다음에 다시 */ }
}

async function main() {
  log('보드온 연결 프로그램 ' + VERSION + ' — PC: ' + C.pcName + ', 허용 도구: ' + C.allowedTools.join(', ') + (C.summaryToken ? ', 위클리 요약 처리: 켬' : ''));
  writeMcpConfig();
  await checkCli();
  if (process.argv.includes('--check')) {
    try { await rpc('pc_pull', { p_pc_name: C.pcName, p_cli: C.cli, p_cli_ok: cliOk, p_caps: CAPS }); await rpc('pc_bye'); log('✓ 사이트 연결·연결 키 확인됨'); }
    catch (e) { log('✗ 사이트 연결 실패: ' + (e.code === 'AUTH_REQUIRED' ? '연결 키 확인' : e.message)); process.exitCode = 1; }
    return;
  }
  setInterval(checkCli, 5 * 60e3).unref();
  checkVersion(); setInterval(checkVersion, 30 * 60e3).unref();
  const loop = async () => { await tick(); setTimeout(loop, (busy || queue.length || Date.now() < activeUntil) ? C.pollMs : idleMs()); };
  loop();
  log('실행 중 — 사이트의 AI 창에서 말을 보내 보세요. 끄려면 Ctrl+C');
  const bye = async () => { log('끄는 중…'); await rpc('pc_bye').catch(() => {}); process.exit(0); };
  process.on('SIGINT', bye); process.on('SIGTERM', bye);
}
main();
