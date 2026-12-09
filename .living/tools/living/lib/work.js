'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { GateError } = require('./record');
const { alive } = require('./file-lock');
const commands = require('./commands');
const testpoint = require('./testpoint');

/**
 * 작업 등록·실행 등록(계약 §3-4-4, 관문 보강 2026-10-01). 모든 함수는 **프로젝트 잠금 안에서** 불린다(호출자가 잠근다).
 *   .living/active/{공개 id}/work.json       작업 등록: 공개 id·토큰 해시·범위·소유자·시작 시각 — **PID·토큰 원문 없음**
 *   .living/active/{공개 id}/runs/{id}.json  실행 등록: PID·명령·변경 범위·변경 대상·범위 근거 해시
 *   .living/released/{공개 id}/              수동 해제된 등록(해제 = active/에서 released/로 rename)
 *   .living/work-release.log                 해제 의도·완료 기록
 *   .living/history/{공개 id}/               work end로 끝낸 작업의 기준선·선언·체크포인트 기록(토큰 원문·해시 없음)
 * 공개 id는 토큰과 무관한 무작위 값이다. 거부 문구·JSON·목록·로그는 공개 id와 소유자만 보인다 — 토큰 원문은 `work start` 출력에만.
 * 토큰은 권한 증명이 아니라 **소유 선언**이다(인증이 아니라 AI 세션의 실수로 인한 작업 탈취를 줄이는 장치).
 */
// 범위 항목(계약 §2-1, 2026-10-23): 기획 `2`(프로젝트 기획서 하나), 퍼블 `3/front`·`3/admin`, `binding`. 이전의 `2/{채널}`은 폐기 — 거부하고 안내한다.
const SCOPE_RE = /^(binding|2|3\/(front|admin))$/;
const ID_RE = /^[wa]-[0-9a-f]{8,}$/;

const activeDir = (root) => path.join(root, '.living', 'active');
const releasedDir = (root) => path.join(root, '.living', 'released');
const historyDir = (root) => path.join(root, '.living', 'history');
const releaseLog = (root) => path.join(root, '.living', 'work-release.log');
const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
const tokenHash = (token) => `sha256:${sha(String(token))}`;

function parseScope(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') throw new GateError('--scope <범위,…>가 필요하다(예: --scope 2(기획서), --scope 3/front(Front 퍼블), --scope 2,3/front).', 1);
  const items = String(raw).split(',').map((s) => s.trim());
  const old = items.filter((s) => /^2\/./.test(s));
  if (old.length) throw new GateError(`--scope 인자 오류: 기획서는 프로젝트 하나라 범위가 \`2\`다(퍼블 종류를 붙이지 않는다) — 받은 값 "${raw}". 예: --scope 2 또는 --scope 2,3/front`, 1);
  const bad = items.filter((s) => !SCOPE_RE.test(s));
  if (bad.length || new Set(items).size !== items.length) throw new GateError(`--scope 인자 오류: 항목은 \`2\`(기획서)·\`3/front\`(Front 퍼블)·\`3/admin\`(Admin 퍼블)·\`binding\`, 중복 없음 — 받은 값 "${raw}"`, 1);
  return items;
}

function writeJson(file, value) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

/** 등록 목록: [{ id, scope, owner, startedAt, auto, tokenHash, runs: [{id, pid, host, command, scope, targets, startedAt, alive}] }] */
function listWorks(root, base = activeDir(root)) {
  if (!fs.existsSync(base)) return [];
  const out = [];
  for (const id of fs.readdirSync(base).sort()) {
    const dir = path.join(base, id);
    if (!fs.statSync(dir).isDirectory()) continue;
    const work = readJson(path.join(dir, 'work.json')) || { scope: [], owner: '(읽을 수 없는 등록)', unreadable: true };
    const runsDir = path.join(dir, 'runs');
    const runs = fs.existsSync(runsDir)
      ? fs.readdirSync(runsDir).filter((n) => n.endsWith('.json')).sort().map((n) => {
        const r = readJson(path.join(runsDir, n)) || { id: n.replace(/\.json$/, ''), pid: null, command: '(읽을 수 없는 실행 등록)' };
        return { ...r, alive: r.host === os.hostname() && Number.isInteger(r.pid) ? alive(r.pid) : null };
      })
      : [];
    out.push({ ...work, id, scope: work.scope || [], runs });
  }
  return out;
}

/** 외부에 보이는 등록 요약 — 토큰 해시도 내보내지 않는다. */
function publicView(w) {
  return {
    id: w.id,
    scope: w.scope,
    owner: w.owner || null,
    auto: !!w.auto,
    startedAt: w.startedAt || null,
    runs: w.runs.map((r) => ({ id: r.id, pid: r.pid, alive: r.alive, command: r.command, scope: r.scope, startedAt: r.startedAt })),
    deadRuns: w.runs.filter((r) => r.alive === false).length
  };
}

const overlap = (a, b) => a.filter((x) => b.includes(x));
const label = (w) => `${w.id}(${w.owner || (w.auto ? '토큰 없는 실행' : '소유자 없음')})`;

function newId(prefix) {
  return `${prefix}-${crypto.randomBytes(5).toString('hex')}`;
}

function startWork(root, { scope, owner, auto = false }) {
  for (const w of listWorks(root)) {
    const hit = overlap(scope, w.scope);
    if (hit.length) throw new GateError(`작업 등록 거부 — 범위 ${hit.join(', ')}가 다른 등록 ${label(w)}과 겹친다. \`living work list\`로 확인한다.`, 1, { conflict: w.id });
  }
  const id = newId(auto ? 'a' : 'w');
  const token = auto ? null : crypto.randomBytes(16).toString('hex');
  const dir = path.join(activeDir(root), id);
  fs.mkdirSync(path.join(dir, 'runs'), { recursive: true });
  const work = { id, tokenHash: token ? tokenHash(token) : null, scope, owner: owner || null, startedAt: new Date().toISOString(), ...(auto ? { auto: true } : {}) };
  writeJson(path.join(dir, 'work.json'), work);
  if (!auto) {
    // 기준선(계약 §3-4-5): 범위 안 입력 전체의 스냅숏 — 토큰 없는 짧은 작업은 체크포인트를 만들지 않으므로 기록하지 않는다
    try {
      require('./checkpoint').recordBaseline(root, require('./record').readRecord(root).record, id, scope);
    } catch (err) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw err;
    }
  }
  return { ...work, token };
}

/** 토큰(원문)으로 등록을 찾는다 — 해시 대조. 실패 문구에 토큰을 다시 찍지 않는다. */
function byToken(root, token) {
  if (typeof token !== 'string' || !/^[0-9a-f]{16,}$/.test(token)) throw new GateError('작업 토큰 형식이 아니다(`living work start`가 출력한 값).', 1);
  const h = tokenHash(token);
  const w = listWorks(root).find((x) => x.tokenHash === h);
  if (!w) throw new GateError('그 작업 토큰의 등록이 없다 — `living work start`로 받은 토큰인지, 이미 `work end`했는지 확인한다(`living work list`).', 1);
  return w;
}

function byId(root, id) {
  if (!ID_RE.test(String(id || ''))) throw new GateError(`공개 식별자 형식이 아니다: ${JSON.stringify(id)} — \`living work list\`의 id를 쓴다.`, 1);
  const w = listWorks(root).find((x) => x.id === id);
  if (!w) throw new GateError(`등록 ${id}이 없다(active/) — \`living work list\`로 확인한다.`, 1);
  return w;
}

function endWork(root, token) {
  const w = byToken(root, token);
  if (w.runs.length) {
    const dead = w.runs.filter((r) => r.alive === false);
    throw new GateError(
      `work end 거부 — 등록 ${w.id}에 실행 등록이 ${w.runs.length}건 남아 있다(${w.runs.map((r) => `${r.id}: pid ${r.pid} ${r.alive === false ? '죽음' : '실행 중'} · ${r.command}`).join('; ')}). ` +
        (dead.length ? `죽은 실행은 \`living work inspect ${w.id}\`로 부분 변경 상태를 확인한 뒤 \`living work release ${w.id} --confirmed-by <이름> --seen <지문>\`으로 정리한다.` : '명령이 끝난 뒤 다시 한다.'),
      1,
      { id: w.id, runs: w.runs.map((r) => ({ id: r.id, pid: r.pid, alive: r.alive })) }
    );
  }
  // 체크포인트 기록(선언 포함)은 지우지 않고 .living/history/{공개 id}/로 옮긴다(계약 §3-4-5, 2026-10-08) — 토큰 원문·해시 없이
  const src = path.join(activeDir(root), w.id);
  const dest = path.join(historyDir(root), w.id);
  fs.mkdirSync(historyDir(root), { recursive: true });
  if (fs.existsSync(dest)) throw new GateError(`work end 중단 — 기록 보존 위치 ${dest}가 이미 있다(같은 공개 id의 이전 기록). 사람이 확인한다. 등록은 그대로다.`, 2);
  const tmp = path.join(historyDir(root), `.tmp-${w.id}-${crypto.randomBytes(3).toString('hex')}`);
  fs.mkdirSync(tmp);
  for (const name of ['baseline.json', 'plan.json', 'checkpoints']) {
    if (fs.existsSync(path.join(src, name))) fs.cpSync(path.join(src, name), path.join(tmp, name), { recursive: true });
  }
  const ended = new Date().toISOString();
  writeJson(path.join(tmp, 'work.json'), { id: w.id, scope: w.scope, owner: w.owner || null, startedAt: w.startedAt || null, endedAt: ended, note: '작업 종료 뒤 보존한 기록 — 토큰 원문·해시 없음' });
  fs.renameSync(tmp, dest);
  fs.rmSync(src, { recursive: true, force: true });
  // 열린 확인 의무는 작업과 무관하게 장부에 남는다 — 목록을 경고로 보인다(종료는 허용)
  const out = { ok: true, id: w.id, ended: true, history: require('./record').relPosix(root, dest) };
  try {
    const rec = require('./record').readRecord(root).record;
    const st = require('./obligations').status(root, rec);
    const open = st.items.filter((i) => i.state === 'open');
    const mine = open.filter((i) => i.source && i.source.work === w.id);
    if (open.length) {
      out.warnings = [`열린 확인 의무 ${open.length}건(이 작업에서 선언한 것 ${mine.length}건)이 장부에 남아 있다 — 작업을 끝내도 닫히지 않는다. 체크포인트 뒤 \`living confirm <ob-id> --confirmed-by <이름> --evidence "<메모>"\`로 확인하거나 사유와 함께 철회한다.`];
      out.openObligations = open.map((i) => ({ id: i.id, text: i.text, channel: i.channel, screens: i.screens, reopened: i.reopened, fromThisWork: !!(i.source && i.source.work === w.id) }));
    }
    if (st.problem) (out.warnings = out.warnings || []).push(st.problem);
  } catch (_) {
    /* 장부를 읽지 못해도 종료는 끝났다 — doctor·obligations가 알린다 */
  }
  return out;
}

function extendWork(root, token, scope) {
  const w = byToken(root, token);
  const add = scope.filter((s) => !w.scope.includes(s));
  for (const other of listWorks(root)) {
    if (other.id === w.id) continue;
    const hit = overlap(add, other.scope);
    if (hit.length) throw new GateError(`work extend 거부 — 범위 ${hit.join(', ')}가 다른 등록 ${label(other)}과 겹친다.`, 1, { conflict: other.id });
  }
  const { runs, ...stored } = w;
  const next = { ...stored, scope: [...w.scope, ...add], extendedAt: new Date().toISOString() };
  delete next.alive;
  if (add.length) require('./checkpoint').recordBaseline(root, require('./record').readRecord(root).record, w.id, next.scope); // 새 항목의 기준선만 더한다
  writeJson(path.join(activeDir(root), w.id, 'work.json'), next);
  return { ok: true, id: w.id, scope: next.scope, added: add };
}

// ---------------------------------------------------------------- 수동 해제: inspect → release --seen

function fileEntry(file) {
  const st = fs.statSync(file);
  return { size: st.size, sha256: st.isFile() ? sha(fs.readFileSync(file)) : null };
}

function walk(dir, base = '') {
  const out = [];
  for (const d of fs.readdirSync(path.join(dir, base), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = path.join(base, d.name);
    if (d.isDirectory()) out.push(...walk(dir, rel));
    else out.push(rel);
  }
  return out;
}

/**
 * 그 범위의 부분 변경 상태와 지문 재료. 지문이 확인하는 것(`COVERS`)만 담는다 — 산출물 내용의 옳고 그름은 범위 밖.
 */
const COVERS = [
  '그 범위의 pending manifest(binding/pending/*.json) 내용 해시',
  '그 범위의 끝나지 않은 치환 실행 기록(.sync-backup/{runId}/plan.json) 내용 해시',
  '실행 등록이 쥔 빌드 출력 폴더(--out과 그 안의 내보내기 폴더 두 층)의 임시 항목(.tmp-*·.bak-*) 파일 목록·크기·해시',
  '그 등록의 죽은 실행 등록 내용(pid·명령·범위·변경 대상)'
];

function partialState(root, record, work) {
  const bindingDir = path.join(root, record.binding);
  const inScope = (items) => work.scope.length === 0 || items.some((s) => work.scope.includes(s));
  const out = { substRuns: [], buildLeftovers: [], pendingManifests: [] };
  const backup = path.join(path.dirname(bindingDir), '.sync-backup');
  if (fs.existsSync(backup)) {
    for (const n of fs.readdirSync(backup).sort()) {
      const file = path.join(backup, n, 'plan.json');
      if (!fs.existsSync(file)) continue;
      const raw = fs.readFileSync(file);
      let plan = null;
      try {
        plan = JSON.parse(raw.toString('utf8'));
      } catch (_) {
        /* 읽을 수 없는 기록도 지문에 넣는다 */
      }
      if (plan && ['완료', 'restored', 'discarded', 'released'].includes(plan.state)) continue;
      const items = plan ? commands.runScopeItems(root, record, bindingDir, plan) : ['?'];
      if (!plan || inScope(items)) out.substRuns.push({ runId: n, state: plan ? plan.state : '(읽을 수 없음)', scope: items, sha256: sha(raw), files: plan ? Object.keys(plan.files || {}) : [] });
    }
  }
  const pending = path.join(bindingDir, 'pending');
  if (fs.existsSync(pending)) {
    for (const n of fs.readdirSync(pending).filter((x) => x.endsWith('.json')).sort()) {
      const raw = fs.readFileSync(path.join(pending, n));
      let m = null;
      try {
        m = JSON.parse(raw.toString('utf8'));
      } catch (_) {
        /* 위와 같다 */
      }
      const scope = m ? commands.manifestScope(record, bindingDir, m) : ['?'];
      if (!m || inScope(scope)) out.pendingManifests.push({ operationId: (m && m.operationId) || n.replace(/\.json$/, ''), phase: m ? m.phase : '(읽을 수 없음)', scope, sha256: sha(raw) });
    }
  }
  for (const run of work.runs) {
    for (const t of run.targets || []) {
      const dir = String(t).startsWith('out:') ? String(t).slice(4).split('|')[0] : null;
      if (dir && fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        // 두 층(계약 §4-8 내보내기 폴더, 2026-10-25): --out 바로 아래와 그 아래 내보내기 폴더(`{종류}_v{버전}[-draft]/`) 안
        const layers = [dir, ...fs.readdirSync(dir).filter((x) => !/^\./.test(x) && /_v[^/\\]+$/.test(x) && !/_handoff_v/.test(x)).sort().map((x) => path.join(dir, x)).filter((d) => fs.statSync(d).isDirectory())];
        for (const layer of layers) {
          for (const n of fs.readdirSync(layer).filter((x) => /^\.(tmp|bak)-/.test(x)).sort()) {
            const abs = path.join(layer, n);
            const files = fs.statSync(abs).isDirectory() ? walk(abs).map((f) => ({ file: f, ...fileEntry(path.join(abs, f)) })) : [{ file: '', ...fileEntry(abs) }];
            out.buildLeftovers.push({ out: layer, entry: n, files });
          }
        }
      }
    }
  }
  return out;
}

function deadRunsOf(work) {
  return work.runs.filter((r) => r.alive === false).map(({ alive: _a, ...r }) => r);
}

function fingerprintOf(state) {
  return `sha256:${sha(JSON.stringify(state))}`;
}

/** 해제 의도·완료 기록 읽기 → 완료 없는 의도(해제 미완). */
function incompleteReleases(root) {
  const file = releaseLog(root);
  if (!fs.existsSync(file)) return [];
  const intents = new Map();
  const done = new Set();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch (_) {
      continue;
    }
    if (e.type === 'intent') intents.set(e.attempt, e);
    else if (e.type === 'complete') {
      // 같은 등록의 완료 기록은 그 앞의 의도를 모두 닫는다(재조사 뒤 다시 해제한 경우)
      for (const [attempt, i] of intents) if (i.id === e.id) done.add(attempt);
      done.add(e.attempt);
    }
  }
  const out = [];
  for (const [attempt, e] of intents) {
    if (done.has(attempt)) continue;
    const inReleased = fs.existsSync(path.join(releasedDir(root), e.id));
    const inActive = fs.existsSync(path.join(activeDir(root), e.id));
    out.push({
      id: e.id,
      attempt,
      by: e.by,
      at: e.at,
      folder: inReleased ? 'released' : inActive ? 'active' : 'missing',
      note: inReleased
        ? `해제 미완 — 등록은 이미 released/에 있다(해제됨). \`living work release ${e.id} --confirmed-by <이름>\`으로 완료 기록을 보충한다.`
        : inActive
          ? `해제 미완 — 등록이 아직 active/에 있다(해제되지 않음). \`living work inspect ${e.id}\`부터 다시 조사한다.`
          : '해제 미완 — 등록 폴더를 찾지 못했다. 사람이 .living/를 확인한다.'
    });
  }
  return out;
}

function appendLog(root, entry, point) {
  try {
    testpoint.fail(point);
    fs.appendFileSync(releaseLog(root), JSON.stringify(entry) + '\n');
  } catch (err) {
    throw new GateError(
      entry.type === 'intent'
        ? `work release 중단 — 해제 의도를 기록하지 못했다(${err.message}). 등록은 그대로다(active/).`
        : `해제 완료를 기록하지 못했다(${err.message}) — 등록은 released/로 옮겨졌다(해제됨). \`living work release ${entry.id} --confirmed-by <이름>\`으로 완료 기록을 보충한다.`,
      2
    );
  }
}

/** `work inspect <id>`: 부분 변경 상태 + 상태 지문. 등록은 건드리지 않는다. */
function inspectWork(root, record, id) {
  const w = byId(root, id);
  const state = { partial: partialState(root, record, w), deadRuns: deadRunsOf(w) };
  const live = w.runs.filter((r) => r.alive !== false);
  return {
    ok: true,
    id: w.id,
    owner: w.owner || null,
    scope: w.scope,
    startedAt: w.startedAt || null,
    liveRuns: live.map((r) => ({ id: r.id, pid: r.pid, command: r.command })),
    deadRuns: state.deadRuns,
    partial: state.partial,
    fingerprint: fingerprintOf(state),
    covers: COVERS,
    note: '이 지문은 위 목록의 상태가 확인 뒤 바뀌지 않았음만 보장한다. 산출물 내용의 옳고 그름은 지문의 범위가 아니다 — 부분 변경은 각 도구의 복구 명령(binding recover·sync-subst restore 등)으로 처리한다.' +
      (live.length ? ' 살아 있는 실행 등록이 있어 지금은 해제할 수 없다.' : '')
  };
}

/**
 * `work release <id> --confirmed-by <이름> --seen <지문>`(잠금 안):
 * ① 살아 있는 실행 → 거부 ② 상태 재계산·지문 대조 → 다르면 거부 ③ 해제 의도 기록 ④ active/ → released/ rename(이것이 해제) ⑤ 완료 기록.
 * 등록이 이미 released/에 있고 완료 기록이 없으면(해제 미완) 완료 기록만 보충한다.
 */
function releaseWork(root, record, id, confirmedBy, seen) {
  if (typeof confirmedBy !== 'string' || confirmedBy.trim() === '') throw new GateError('work release에는 --confirmed-by <이름>이 필요하다 — `work inspect`로 부분 변경 상태를 사람이 확인한 뒤 정리한다.', 1);
  const by = confirmedBy.trim();
  if (!ID_RE.test(String(id || ''))) throw new GateError(`공개 식별자 형식이 아니다: ${JSON.stringify(id)} — \`living work list\`의 id를 쓴다.`, 1);
  if (!fs.existsSync(path.join(activeDir(root), id))) {
    const dangling = incompleteReleases(root).filter((x) => x.id === id && x.folder === 'released');
    if (dangling.length) {
      for (const d of dangling) appendLog(root, { type: 'complete', attempt: d.attempt, id, by, at: new Date().toISOString(), supplemented: true }, 'release:complete-log');
      return { ok: true, id, released: true, supplemented: true, by, note: '등록은 이미 released/에 있었다 — 완료 기록을 보충했다.' };
    }
    throw new GateError(`등록 ${id}이 없다(active/) — \`living work list\`로 확인한다.`, 1);
  }
  const w = byId(root, id);
  const live = w.runs.filter((r) => r.alive !== false);
  if (live.length) throw new GateError(`work release 거부 — 등록 ${w.id}의 실행 등록이 살아 있다(${live.map((r) => `pid ${r.pid} · ${r.command}`).join('; ')}). 끝나기를 기다린다.`, 1);
  if (typeof seen !== 'string' || seen.trim() === '') {
    throw new GateError(`work release에는 --seen <지문>이 필요하다 — 먼저 \`living work inspect ${w.id}\`로 부분 변경 상태와 지문을 보고 사람이 확인한다.`, 1);
  }
  const state = { partial: partialState(root, record, w), deadRuns: deadRunsOf(w) };
  const fingerprint = fingerprintOf(state);
  if (fingerprint !== seen.trim()) {
    throw new GateError(`work release 거부 — 확인한 뒤 상태가 바뀌었다(지문 불일치). \`living work inspect ${w.id}\`로 다시 확인한다. 등록은 그대로다.`, 1, { id: w.id });
  }
  const attempt = crypto.randomBytes(6).toString('hex');
  const common = { attempt, id: w.id, by, scope: w.scope, owner: w.owner || null };
  appendLog(root, { type: 'intent', ...common, at: new Date().toISOString(), fingerprint, deadRuns: state.deadRuns, partial: state.partial }, 'release:intent-log');
  testpoint.hit('release:after-intent');
  fs.mkdirSync(releasedDir(root), { recursive: true });
  fs.renameSync(path.join(activeDir(root), w.id), path.join(releasedDir(root), w.id));
  testpoint.hit('release:after-rename');
  appendLog(root, { type: 'complete', ...common, at: new Date().toISOString() }, 'release:complete-log');
  return { ok: true, id: w.id, released: true, by, fingerprint, deadRuns: state.deadRuns, partial: state.partial };
}

// ---------------------------------------------------------------- 판정과 실행 등록

/**
 * 판정과 실행 등록(계약 §3-4-4): 토큰 일치(해시) + 명령의 실제 변경 범위 ⊆ 토큰 범위 + 다른 등록과 충돌 없음 + 실행 등록.
 * 토큰이 없고 겹치는 등록이 없으면 명령을 짧은 작업으로 스스로 등록한다(`a-…`).
 * 반환: { workId, runId, auto }
 */
function registerRun(root, { token, scope, targets, command, tokenAllowed, basis }) {
  const works = listWorks(root);
  // 같은 변경 대상(같은 출력 폴더·같은 버전의 빌드, 같은 --out 경로)을 쥔 실행이 있으면 거부 — 죽은 실행이어도 정리 전에는 거부
  for (const w of works) {
    for (const r of w.runs) {
      const same = (targets || []).filter((t) => (r.targets || []).includes(t));
      if (same.length) {
        throw new GateError(`실행 거부 — 같은 변경 대상 ${same.join(', ')}을 다른 실행(${w.id}/${r.id}, pid ${r.pid} ${r.alive === false ? '죽음 — work inspect·release로 정리' : '실행 중'})이 쥐고 있다. 같은 출력 경로(빌드는 같은 출력 폴더·같은 버전)의 동시 쓰기는 할 수 없다.`, 1, { conflict: w.id });
      }
    }
  }
  let work;
  let auto = false;
  if (token !== undefined && token !== null && token !== '') {
    work = byToken(root, token);
    if (!tokenAllowed) throw new GateError(`이 명령(${command})은 작업 토큰으로 실행하는 명령이 아니다 — 토큰 없이 실행한다.`, 1);
    const outside = scope.filter((s) => !work.scope.includes(s));
    if (outside.length) {
      throw new GateError(`실행 거부 — 명령의 변경 범위 ${outside.join(', ')}가 등록 ${work.id}의 범위(${work.scope.join(', ') || '없음'}) 밖이다. ${outside.some((x) => x.includes('?')) ? '퍼블 종류를 특정하지 못한 범위는 `work extend`로 넓힐 수 없다 — 명령의 입력(퍼블 폴더·화면 접두어)을 고친다.' : `범위를 넓히려면 \`living work extend <토큰> --scope ${outside.join(',')}\`.`}`, 1, { id: work.id, outside });
    }
    for (const other of works) {
      if (other.id === work.id) continue;
      const hit = overlap(scope, other.scope);
      if (hit.length) throw new GateError(`실행 거부 — 변경 범위 ${hit.join(', ')}가 다른 등록 ${label(other)}과 겹친다.`, 1, { conflict: other.id });
    }
  } else {
    for (const other of works) {
      const hit = overlap(scope, other.scope);
      if (hit.length) {
        throw new GateError(`실행 거부 — 변경 범위 ${hit.join(', ')}에 다른 등록 ${label(other)}이 있다. 그 작업의 세션이 자기 토큰(--work)으로 실행하거나 끝나기를 기다린다.`, 1, { conflict: other.id });
      }
    }
    work = startWork(root, { scope, owner: null, auto: true });
    auto = true;
  }
  const runId = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const runsDir = path.join(activeDir(root), work.id, 'runs');
  fs.mkdirSync(runsDir, { recursive: true });
  writeJson(path.join(runsDir, `${runId}.json`), { id: runId, work: work.id, pid: process.pid, host: os.hostname(), command, scope, targets: targets || [], basis: basis || null, startedAt: new Date().toISOString() });
  return { workId: work.id, runId, auto };
}

function removeRun(root, { workId, runId, auto }) {
  const base = path.join(activeDir(root), workId);
  fs.rmSync(path.join(base, 'runs', `${runId}.json`), { force: true });
  if (auto) {
    const left = fs.existsSync(path.join(base, 'runs')) ? fs.readdirSync(path.join(base, 'runs')) : [];
    if (!left.length) fs.rmSync(base, { recursive: true, force: true });
  }
}

module.exports = {
  activeDir, releasedDir, historyDir, releaseLog, tokenHash, parseScope, listWorks, publicView, startWork, byToken, byId, endWork, extendWork,
  partialState, inspectWork, releaseWork, incompleteReleases, registerRun, removeRun, overlap, COVERS
};
