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

const VERSION = '0.1.0';
const HOME = process.env.BOARDON_HOME || join(homedir(), '.boardon');
const CONFIG_FILE = process.env.BOARDON_CONFIG || join(HOME, 'connector.json');

/* 공개 값(사이트 config.js와 같음 — secret key 아님) */
const DEFAULTS = {
  supabaseUrl: 'https://ultrjuxpudxlfllovcqq.supabase.co',
  publishableKey: 'sb_publishable_972WNRyatAa2xYoRhKlc_A_uKxewYnB',
  mcpUrl: 'https://17-boardon-web.vercel.app/mcp',
  cli: 'claude',
  claudePath: 'claude',
  pcName: hostname(),
  allowedTools: ['mcp__boardon'],
  model: null,
  pollMs: 2000,
  timeoutSec: 180,
  keepTurns: 10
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
async function rpc(fn, body) {
  const r = await fetch(C.supabaseUrl + '/rest/v1/rpc/' + fn, { method: 'POST',
    headers: { apikey: C.publishableKey, 'Content-Type': 'application/json', 'Content-Profile': 'boardon', 'Accept-Profile': 'boardon', 'x-boardon-key': C.key },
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
  '- 메일·Jira·위키는 허용된 조회 도구로만 읽는다. 원문을 바꾸거나 보내지 않는다.',
  '- 올린 뒤에는 무엇을 올렸는지(구분·제목·날짜, 중복이면 기존 카드)를 짧게 알려 준다.',
  '- 한국어로, 짧고 쉽게 답한다.'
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
    '--mcp-config', MCP_FILE, '--append-system-prompt', SYSTEM()];
  if (C.model) args.push('--model', C.model);
  const r = await run(C.claudePath, args, { cwd: WORK, timeoutSec: C.timeoutSec });
  let j = null; try { j = JSON.parse(r.out); } catch (e) { /* not json */ }
  if (j && typeof j.result === 'string' && !j.is_error) return { kind: 'text', text: j.result };
  const why = (j && j.result) || r.err.trim().split('\n').slice(-3).join(' ') || ('종료 코드 ' + r.code);
  if (/log ?in|login|auth/i.test(why)) { cliOk = false; return { kind: 'error', text: 'Claude Code가 로그인돼 있지 않아요. 내 PC 터미널에서 claude를 실행해 로그인한 뒤 다시 보내 주세요.' }; }
  if (/limit|usage/i.test(why)) return { kind: 'error', text: 'Claude 사용 한도에 닿았어요. 잠시 뒤 다시 보내 주세요. (' + why.slice(0, 120) + ')' };
  return { kind: 'error', text: '답을 만들지 못했어요: ' + why.slice(0, 300) };
}

/* ───── 돌기 ───── */
const queue = []; let busy = false;
async function work() {
  if (busy) return; busy = true;
  try {
    while (queue.length) {
      const m = queue.shift();
      log('← 받은 말 (' + m.text.length + '자)');
      await rpc('pc_reply', { p_conv: m.conv, p_kind: 'working', p_text: '내 PC의 Claude Code가 처리하고 있어요…' }).catch(() => {});
      const a = await ask(m.conv, m.text);
      if (a.kind === 'text') remember(m.conv, m.text, a.text);
      await rpc('pc_reply', { p_conv: m.conv, p_kind: a.kind, p_text: a.text }).catch(e => log('✗ 답 보내기 실패:', e.message));
      log('→ 답 보냄 (' + a.kind + ')');
    }
  } finally { busy = false; }
}

let lastErr = '';
async function tick() {
  try {
    const got = await rpc('pc_pull', { p_pc_name: C.pcName, p_cli: C.cli, p_cli_ok: cliOk });
    if (lastErr) { log('✓ 사이트에 다시 연결됐어요'); lastErr = ''; }
    if (got && got.length) { queue.push(...got); work(); }
  } catch (e) {
    const msg = e.code === 'AUTH_REQUIRED' ? '연결 키가 맞지 않거나 폐기됐어요 — 사이트 > AI 연동에서 키를 확인하고 설정을 고치세요.' : e.message;
    if (msg !== lastErr) { log('✗ ' + msg); lastErr = msg; }
  }
}

async function main() {
  log('보드온 연결 프로그램 ' + VERSION + ' — PC: ' + C.pcName + ', 허용 도구: ' + C.allowedTools.join(', '));
  writeMcpConfig();
  await checkCli();
  if (process.argv.includes('--check')) {
    try { await rpc('pc_pull', { p_pc_name: C.pcName, p_cli: C.cli, p_cli_ok: cliOk }); await rpc('pc_bye'); log('✓ 사이트 연결·연결 키 확인됨'); }
    catch (e) { log('✗ 사이트 연결 실패: ' + (e.code === 'AUTH_REQUIRED' ? '연결 키 확인' : e.message)); process.exitCode = 1; }
    return;
  }
  setInterval(checkCli, 5 * 60e3).unref();
  const loop = async () => { await tick(); setTimeout(loop, C.pollMs); };
  loop();
  log('실행 중 — 사이트의 AI 창에서 말을 보내 보세요. 끄려면 Ctrl+C');
  const bye = async () => { log('끄는 중…'); await rpc('pc_bye').catch(() => {}); process.exit(0); };
  process.on('SIGINT', bye); process.on('SIGTERM', bye);
}
main();
