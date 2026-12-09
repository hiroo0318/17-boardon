'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const fileLock = require('./file-lock');

/**
 * 발행 기록과 판정(계약 §4-8 "발행 안전", 2026-10-13).
 *
 * 빌드마다 **실제로 만드는 산출물 목록**이 다르다 — `--desc`/`--desc-dir` 빌드 = 인계본 폴더 + 리뷰 문서 + 옆 사본(`{인계본 이름}.desc.json`),
 * 임시 빌드 = 인계본 하나. 발행은 `intent`(이름·해시·백업 이름) → 백업(이름만 바꿈) → 이동 → 해시 확인 → `commit`(목록·해시·빌드 ID) → 백업 정리 순서이고,
 * 그 기록은 프로젝트의 `.living/publish.journal.jsonl`(JSONL, 줄마다 `seal` = 앞 줄 봉인 + 이 줄 내용의 해시 — 손 편집·중간 삭제를 탐지)에 쌓는다.
 * 장부 쓰기 기록(`obligations.journal.jsonl`)과 같은 2단계(의도 → 완료) 방식이되 내용 전체 사본은 담지 않는다 — 산출물 해시가 있으면 되기 때문이다.
 *
 * 판정(`judge`) — 인계본 폴더의 HANDOFF.md 새 방식 표시(front-matter `buildId`)와 위 기록으로:
 *   ok(정상 발행본) / incomplete(미완성 발행 — 완료 기록 없음·해시 불일치) / needs-check(확인 필요 — 기록을 읽을 수 없음·판정 근거 없음) /
 *   pre-record(기록 이전 발행본 — 새 방식 표시가 없는 이전 형식 HANDOFF로 **확인될 때만**; 기록이 없다는 이유만으로 추정하지 않는다).
 * 탐지이지 방지가 아니다 — HANDOFF에서 새 방식 표시를 손으로 지우는 경우는 탐지하지 못한다.
 */
const FILE = 'publish.journal.jsonl';
const SIDECAR_FORMAT = 'living-desc-copy/1';
const journalOf = (root) => path.join(root, '.living', FILE);
const sha = (v) => `sha256:${crypto.createHash('sha256').update(v).digest('hex')}`;

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}
const sealOf = (prev, entry) => sha(`${prev || ''}\n${canonical(entry)}`);

// ---------------------------------------------------------------- 해시

/** 파일 하나 또는 폴더 전체(파일 경로·내용 해시 목록)의 해시. 없으면 null. */
function itemHash(p) {
  let st;
  try {
    st = fs.lstatSync(p);
  } catch (_) {
    return null;
  }
  if (st.isFile()) return sha(fs.readFileSync(p));
  if (!st.isDirectory()) return null;
  const files = [];
  const walk = (dir, rel) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const abs = path.join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      const s = fs.lstatSync(abs);
      if (s.isDirectory()) walk(abs, r);
      else files.push([r, sha(fs.readFileSync(abs))]);
    }
  };
  walk(p, '');
  return sha(JSON.stringify(files));
}

function sizeOf(p) {
  let total = 0;
  const walk = (x) => {
    let st;
    try {
      st = fs.lstatSync(x);
    } catch (_) {
      return;
    }
    if (st.isDirectory()) for (const n of fs.readdirSync(x)) walk(path.join(x, n));
    else total += st.size;
  };
  walk(p);
  return total;
}

// ---------------------------------------------------------------- 기록(쓰기)

function assertLocked(root) {
  const held = fileLock.read(path.join(root, '.living', 'project.lock'));
  if (!held.data || held.data.pid !== process.pid || held.data.host !== os.hostname()) {
    throw new Error('발행 기록은 프로젝트 잠금 안에서만 쓴다.');
  }
}

/** 끝나지 않은 줄 조각을 잘라 낸 뒤 줄을 덧붙인다(앞 줄 봉인과 이어지는 봉인 포함). */
function append(root, entry) {
  assertLocked(root);
  const file = journalOf(root);
  const read = readJournal(root);
  if (read.problem) throw new Error(`발행 기록을 쓸 수 없다 — ${read.problem}`);
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, 'utf8');
    if (text.length && !text.endsWith('\n')) fs.truncateSync(file, Buffer.byteLength(text.slice(0, text.lastIndexOf('\n') + 1)));
  }
  const last = read.entries.length ? read.entries[read.entries.length - 1].seal : null;
  const line = { ...entry, at: entry.at || new Date().toISOString() };
  line.seal = sealOf(last, line);
  fs.appendFileSync(file, `${JSON.stringify(line)}\n`);
  return line;
}

// ---------------------------------------------------------------- 기록(읽기)

/**
 * { exists, problem?, entries }. 봉인 사슬이 끊기거나 형식이 틀리면 problem(신뢰할 수 없는 기록 — 판정은 "확인 필요").
 * 덧붙이다 끊긴 마지막 줄 조각은 일어나지 않은 쓰기로 보고 버린다.
 */
function readJournal(root) {
  const file = journalOf(root);
  if (!fs.existsSync(file)) return { exists: false, entries: [] };
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { exists: true, problem: `발행 기록을 읽을 수 없다(${err.message})`, entries: [] };
  }
  const lines = text.split('\n');
  const torn = !text.endsWith('\n');
  if (torn) lines.pop();
  else lines.pop();
  const entries = [];
  let prev = null;
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].trim()) continue;
    let e;
    try {
      e = JSON.parse(lines[i]);
    } catch (_) {
      return { exists: true, problem: `발행 기록 ${i + 1}번째 줄을 읽을 수 없다`, entries: [] };
    }
    const { seal, ...body } = e;
    if (!e || typeof e !== 'object' || !['intent', 'commit', 'abort'].includes(e.type) || typeof e.buildId !== 'string' || seal !== sealOf(prev, body)) {
      return { exists: true, problem: `발행 기록 ${i + 1}번째 줄의 봉인이 맞지 않는다(손 편집·중간 삭제·형식 오류)`, entries: [] };
    }
    entries.push(e);
    prev = seal;
  }
  return { exists: true, entries };
}

/** buildId별 { intent, commit, abort }. */
function byBuild(entries) {
  const map = new Map();
  for (const e of entries) {
    const b = map.get(e.buildId) || {};
    b[e.type] = e;
    map.set(e.buildId, b);
  }
  return map;
}

// ---------------------------------------------------------------- HANDOFF 새 방식 표시

/** HANDOFF.md front-matter의 키·값(한 줄 `key: value`만 — YAML 라이브러리 없이). 읽을 수 없으면 null. */
function readHandoffMeta(dir) {
  let text;
  try {
    text = fs.readFileSync(path.join(dir, 'HANDOFF.md'), 'utf8');
  } catch (_) {
    return null;
  }
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  // front-matter가 없어도 우리 HANDOFF 형식(제목 줄 "# {채널} 인계 가이드 v…")이면 이전 형식 인계본으로 확인된다(구형) — 읽을 수 없는 것과 다르다
  if (!m) return /^# .+ 인계 가이드 v\S+/m.test(text) ? { legacy: true, draft: /임시 인계본|검토본\(-draft\)/.test(text) } : null;
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][A-Za-z0-9_]*):\s*(.*)$/.exec(line);
    if (!kv) continue;
    let v = kv[2].trim();
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    meta[kv[1]] = v === 'true' ? true : v === 'false' ? false : v === 'null' ? null : v;
  }
  return meta.version !== undefined && meta.channel !== undefined ? meta : null;
}

// ---------------------------------------------------------------- 옆 사본(디스크립션 내보내기)

const sidecarName = (handoffName) => `${handoffName}.desc.json`;
const sidecarPath = (handoffDir) => path.join(path.dirname(path.resolve(handoffDir)), sidecarName(path.basename(handoffDir)));

/**
 * 옆 사본의 내용: 빌드가 읽은 디스크립션 내보내기 **원문**(`desc` — 문자열, 읽은 바이트 그대로)에 빌드 ID를 함께 담는다.
 * 원문을 문자열 값으로 담아 바이트 동일성을 지키고(`descSha256` = 원문 바이트의 해시), 빌드 ID·채널·버전은 겉 JSON에 둔다 — 원문 JSON을 고치면
 * 바이트가 달라지고, 키를 더하지 않으므로 어떤 형식의 디스크립션(봉투·옛 맵)도 그대로 들어간다.
 */
function sidecarContent({ buildId, channel, version, draft, descText }) {
  return `${JSON.stringify({ format: SIDECAR_FORMAT, buildId, channel, version, draft: !!draft, descSha256: sha(Buffer.from(descText, 'utf8')), desc: descText }, null, 2)}\n`;
}

/** 옆 사본 파일 → { buildId, descText } 또는 null(형식·해시가 맞지 않음). */
function readSidecar(file) {
  try {
    const e = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!e || e.format !== SIDECAR_FORMAT || typeof e.desc !== 'string' || typeof e.buildId !== 'string') return null;
    if (sha(Buffer.from(e.desc, 'utf8')) !== e.descSha256) return null;
    return { buildId: e.buildId, descText: e.desc, channel: e.channel, version: e.version };
  } catch (_) {
    return null;
  }
}

/**
 * `--prev` 인계본의 디스크립션 사본 짝 확인: 이전 HANDOFF의 (빌드 ID, 옆 사본 해시)와 옆 사본 파일(해시·빌드 ID)이 모두 맞을 때만 `paired`.
 * 반환 { state: 'paired'|'none'|'unpaired', desc(JSON), fileSha, reason }.
 */
function readPairedDesc(prevDir) {
  const meta = readHandoffMeta(prevDir);
  if (!meta) return { state: 'none', reason: '이전 퍼블리싱 파일 HANDOFF.md를 읽을 수 없다' };
  if (!meta.buildId) return { state: 'none', reason: '이전 형식 퍼블리싱 파일(새 방식 표시 없음)이라 디스크립션 사본이 없다' };
  if (!meta.descCopySha256) return { state: 'none', reason: '이전 퍼블리싱 파일은 디스크립션 없는 빌드라 사본이 없다' };
  const file = sidecarPath(prevDir);
  if (!fs.existsSync(file)) return { state: 'unpaired', reason: `옆 사본(${path.basename(file)})이 없다` };
  const fileSha = itemHash(file);
  if (fileSha !== meta.descCopySha256) return { state: 'unpaired', reason: '옆 사본의 해시가 이전 HANDOFF의 기록과 다르다(다른 빌드의 사본이거나 바뀌었다)', fileSha };
  const sc = readSidecar(file);
  if (!sc || sc.buildId !== meta.buildId) return { state: 'unpaired', reason: '옆 사본의 빌드 ID가 이전 HANDOFF의 빌드 ID와 다르다', fileSha };
  let desc;
  try {
    desc = JSON.parse(sc.descText);
  } catch (_) {
    return { state: 'unpaired', reason: '옆 사본의 디스크립션을 읽을 수 없다', fileSha };
  }
  return { state: 'paired', desc, fileSha, buildId: meta.buildId };
}

// ---------------------------------------------------------------- 내보내기 폴더(계약 §4-8 "내보내기 폴더", 2026-10-25)

/**
 * 내보내기 한 번 = 폴더 하나: `--out` 아래 `{종류}_v{버전}[-draft]/` 안에 퍼블리싱 파일 폴더 `{종류}_handoff_v{버전}[-draft]/`·퍼블리싱 화면·옆 사본.
 * 이전 배치(`--out` 바로 아래에 나란히)도 그대로 읽는다 — 옆 사본은 두 배치 모두 퍼블리싱 파일 폴더의 형제다.
 */
const exportNameOf = (handoffName) => String(handoffName).replace(/_handoff_v/, '_v');
const HANDOFF_DIR_RE = /_handoff_v[^/\\]+$/;

/** 이 퍼블리싱 파일 폴더가 내보내기 폴더 안에 있으면 그 내보내기 폴더(절대 경로), 이전 배치면 null. */
function exportDirOf(handoffDir) {
  const abs = path.resolve(handoffDir);
  const parent = path.dirname(abs);
  return path.basename(parent) === exportNameOf(path.basename(abs)) ? parent : null;
}

/**
 * `--prev`·`handoff verify`·판정에 받은 폴더 → 퍼블리싱 파일 폴더. 내보내기 폴더를 주면 그 안의 퍼블리싱 파일 폴더(HANDOFF.md가 있는 하위 폴더) 하나,
 * 퍼블리싱 파일 폴더를 직접 주면 그대로. 반환 { ok: true, handoffDir, exportDir|null, given } | { ok: false, reason }.
 */
function resolveHandoffDir(dir) {
  const abs = path.resolve(String(dir || ''));
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) return { ok: false, reason: `폴더가 없다: ${dir}` };
  if (fs.existsSync(path.join(abs, 'HANDOFF.md'))) return { ok: true, handoffDir: abs, exportDir: exportDirOf(abs), given: abs };
  const inner = fs.readdirSync(abs).filter((n) => !n.startsWith('.') && fs.statSync(path.join(abs, n)).isDirectory() && fs.existsSync(path.join(abs, n, 'HANDOFF.md'))).sort();
  if (inner.length === 1) return { ok: true, handoffDir: path.join(abs, inner[0]), exportDir: abs, given: abs };
  if (!inner.length) return { ok: false, reason: `${path.basename(abs)} 안에 퍼블리싱 파일 폴더(HANDOFF.md가 있는 \`{종류}_handoff_v{버전}/\`)가 없다 — 내보내기 폴더 또는 그 안의 퍼블리싱 파일 폴더를 준다` };
  return { ok: false, reason: `${path.basename(abs)} 안에 퍼블리싱 파일 폴더가 둘 이상이다(${inner.join(', ')}) — 내보내기 폴더 하나(\`{종류}_v{버전}/\`) 또는 그 안의 퍼블리싱 파일 폴더를 준다` };
}

// ---------------------------------------------------------------- 남은 산출물

const LEFTOVER_RE = /^\.(tmp|bak)-/;

/** 출력 위치의 남은 백업·임시 파일(`.bak-*`·`.tmp-*`) — 크기와 정리 대상. */
function leftoversIn(out) {
  if (!fs.existsSync(out)) return [];
  return fs
    .readdirSync(out)
    .filter((n) => LEFTOVER_RE.test(n))
    .map((n) => ({ path: path.join(out, n), name: n, kind: n.startsWith('.bak-') ? 'backup' : 'tmp', size: sizeOf(path.join(out, n)) }));
}

/** 두 층의 잔여물: 발행 위치(내보내기 폴더 또는 이전 배치의 `--out`)와, 그것이 내보내기 폴더이면 그 위 `--out`. */
function leftoversAround(dir) {
  const abs = path.resolve(dir);
  const looksExport = /_v[^/\\]+$/.test(path.basename(abs)) && !HANDOFF_DIR_RE.test(path.basename(abs));
  return looksExport ? [...leftoversIn(abs), ...leftoversIn(path.dirname(abs))] : leftoversIn(abs);
}

const RECOVERY_STEPS = (out) => {
  const abs = path.resolve(out);
  const outer = /_v[^/\\]+$/.test(path.basename(abs)) ? path.dirname(abs) : null;
  return [
    '미완성 발행은 지우지 않고 사람이 정상본을 정한다(백업 폴더로 옮긴다):',
    outer
      ? `0) 잔여물(\`.bak-…\`·\`.tmp-…\`)은 두 층을 본다 — 내보내기 폴더 "${out}" 안과 그 위 --out 폴더 "${outer}". 각 층에서 아래 순서를 따른다`
      : `0) 잔여물(\`.bak-…\`·\`.tmp-…\`)은 출력 위치 "${out}"에 있다(이전 배치 — 내보내기 폴더가 없다)`,
    `1) 백업 폴더를 만든다: mkdir "${out}/.recovered-$(date +%Y%m%d-%H%M%S)"  (이름이 \`.recovered-\`로 시작하면 빌드의 잔여물 검사에 걸리지 않는다)`,
    '2) 정상본이 **백업(`.bak-…`)**이면 — 미완성 새 파일(위 목록의 `미완성 새 파일`)을 그 백업 폴더로 옮기고, `.bak-…`를 원래 이름으로 되돌린다(mv).',
    '3) 정상본이 **새 파일**이면(전부 옮겨졌고 내용이 맞다고 사람이 확인) — `.bak-…`와 `.tmp-…`를 그 백업 폴더로 옮기고, 이어서 같은 입력으로 다시 빌드한다(완료 기록이 없는 발행은 정상 발행본이 아니다).',
    '4) 어느 쪽이든 남은 `.bak-…`·`.tmp-…`를 백업 폴더로 옮긴 뒤 `living handoff verify <내보내기 폴더 또는 퍼블리싱 파일 폴더>`로 다시 확인한다.'
  ];
};

// ---------------------------------------------------------------- 판정

const LABEL = { ok: '정상 발행본', incomplete: '미완성 발행', 'needs-check': '확인 필요', 'pre-record': '기록 이전 발행본' };

/**
 * 인계본 폴더 하나의 발행 판정. opts.root = 프로젝트 폴더(없으면 폴더에서 위로 `.living/`을 찾는다 — 없으면 새 방식 표시가 있어도 "확인 필요").
 * 반환 { verdict, label, kind('final'|'review-draft'|'temp'|'draft'), usable, deliverable, buildId, reasons[], items[], leftovers[], recovery? }.
 */
function judge(dir, opts = {}) {
  // 내보내기 폴더를 주면 안의 퍼블리싱 파일 폴더로(계약 §4-8 — 둘 다 받는다). 안에 없거나 둘 이상이면 판정 근거 없음
  const given = path.resolve(dir);
  const rs = fs.existsSync(given) && fs.statSync(given).isDirectory() && !fs.existsSync(path.join(given, 'HANDOFF.md')) ? resolveHandoffDir(given) : null;
  if (rs && !rs.ok) {
    return { dir: given, name: path.basename(given), verdict: 'needs-check', label: LABEL['needs-check'], kind: null, usable: false, deliverable: false, buildId: null, reasons: [rs.reason], items: [], leftovers: leftoversAround(given), recovery: RECOVERY_STEPS(given) };
  }
  const abs = rs ? rs.handoffDir : given;
  const out = path.dirname(abs);
  const name = path.basename(abs);
  const exportDir = exportDirOf(abs);
  const res = { dir: abs, name, exportDir, verdict: null, label: null, kind: null, usable: false, deliverable: false, buildId: null, reasons: [], items: [], leftovers: exportDir ? [...leftoversIn(exportDir), ...leftoversIn(path.dirname(exportDir))] : leftoversIn(out) };
  const done = (verdict) => {
    res.verdict = verdict;
    res.label = LABEL[verdict];
    res.usable = verdict === 'ok' || verdict === 'pre-record';
    res.deliverable = verdict === 'ok' && res.kind === 'final';
    if (verdict === 'incomplete' || verdict === 'needs-check' || res.leftovers.length) res.recovery = RECOVERY_STEPS(out);
    return res;
  };
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    res.reasons.push('퍼블리싱 파일 폴더가 없다');
    return done('needs-check');
  }
  const meta = readHandoffMeta(abs);
  if (!meta) {
    res.reasons.push('판정 근거 없음 — HANDOFF.md를 읽을 수 없다(없거나 front-matter가 없다)');
    return done('needs-check');
  }
  res.kind = meta.draft === true ? (meta.descCopySha256 ? 'review-draft' : 'temp') : 'final';
  if (!meta.buildId) {
    res.reasons.push('새 방식 표시(빌드 ID)가 없는 이전 형식 HANDOFF — 발행 기록·짝을 확인할 수 없다(사용 가능)');
    if (meta.draft === true) res.kind = 'draft';
    return done('pre-record');
  }
  res.buildId = String(meta.buildId);
  const root = opts.root || findProject(abs);
  if (!root) {
    res.reasons.push('발행 기록을 확인할 프로젝트(.living/)를 찾지 못했다 — 새 방식 표시는 있으나 기록을 볼 수 없다');
    return done('needs-check');
  }
  const jr = opts.journal || readJournal(root);
  if (jr.problem) {
    res.reasons.push(`발행 기록을 확인할 수 없다 — ${jr.problem}`);
    return done('needs-check');
  }
  const rec = byBuild(jr.entries).get(res.buildId) || {};
  if (!rec.commit) {
    res.reasons.push(rec.abort ? `발행이 중단·되돌려졌다(${rec.abort.reason || '오류'}) — 완료 기록이 없다` : rec.intent ? '발행 의도는 기록됐으나 완료 기록이 없다(발행 도중 끊김)' : '완료 기록이 없다(이 빌드 ID의 발행 기록이 없다)');
    return done('incomplete');
  }
  let bad = 0;
  const committed = (rec.commit.items || []).find((i) => i.kind === 'handoff');
  if (committed && committed.name !== name) {
    // 이름이 다른 폴더 = 복사본(전달받은 폴더 등) — 완료 기록의 인계본 해시와 폴더 내용이 같을 때만 정상으로 본다(옆 사본·리뷰 문서는 곁에 없다)
    const same = itemHash(abs) === committed.sha256;
    res.items.push({ kind: 'handoff', name, expected: committed.sha256, actual: itemHash(abs), state: same ? 'ok' : 'mismatch' });
    res.reasons.push(same ? `이름이 다른 복사본 — 완료 기록(${committed.name})의 퍼블리싱 파일과 내용이 같다` : `이름이 다른 복사본 — 내용이 완료 기록(${committed.name})의 퍼블리싱 파일과 달라 정상본인지 확인할 수 없다(복사 뒤 고쳤을 수 있다)`);
    res.kind = meta.draft === true ? ((rec.commit.items || []).some((i) => i.kind === 'desc') ? 'review-draft' : 'temp') : 'final';
    res.copy = true;
    return done(same ? 'ok' : 'needs-check');
  }
  for (const it of rec.commit.items || []) {
    const p = path.join(out, it.name);
    const actual = itemHash(p);
    const state = actual === null ? 'missing' : actual === it.sha256 ? 'ok' : 'mismatch';
    if (state !== 'ok') {
      bad += 1;
      res.reasons.push(`${it.kind} ${it.name}: ${state === 'missing' ? '없다' : '해시가 완료 기록과 다르다'}`);
    }
    res.items.push({ kind: it.kind, name: it.name, expected: it.sha256, actual, state });
  }
  if (meta.descCopySha256) {
    const sc = (rec.commit.items || []).find((i) => i.kind === 'desc');
    if (!sc || sc.sha256 !== meta.descCopySha256) {
      bad += 1;
      res.reasons.push('HANDOFF가 가리키는 옆 사본 해시가 완료 기록과 다르다');
    }
  }
  if (!(rec.commit.items || []).some((i) => i.kind === 'handoff' && i.name === name)) {
    bad += 1;
    res.reasons.push('완료 기록의 산출물 목록에 이 퍼블리싱 파일이 없다');
  }
  const hasDesc = (rec.commit.items || []).some((i) => i.kind === 'desc');
  res.kind = meta.draft === true ? (hasDesc ? 'review-draft' : 'temp') : 'final';
  return done(bad ? 'incomplete' : 'ok');
}

/** 폴더에서 위로 `.living/project.json`이 있는 프로젝트 루트를 찾는다. */
function findProject(from) {
  let dir = path.resolve(from);
  for (let i = 0; i < 40; i += 1) {
    if (fs.existsSync(path.join(dir, '.living', 'project.json'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

/**
 * 끝나지 않은 발행(의도는 있는데 완료·중단 기록이 없는 것) 중 **흔적이 남은 것** — 새 파일(계획한 해시와 같은 산출물)·백업·임시 폴더.
 * 흔적이 모두 정리됐으면(사람이 옮겼으면) 더는 나오지 않는다. 같은 이름의 이전 정상본은 흔적이 아니다(해시로 가른다).
 */
function openPublishes(root) {
  const jr = readJournal(root);
  if (jr.problem) return { problem: jr.problem, open: [] };
  const open = [];
  for (const [buildId, rec] of byBuild(jr.entries)) {
    if (!rec.intent || rec.commit || rec.abort) continue;
    const i = rec.intent;
    const out = path.isAbsolute(i.outDir) ? i.outDir : path.join(root, i.outDir);
    const evidence = [];
    for (const it of i.items || []) {
      const p = path.join(out, it.name);
      if (fs.existsSync(p) && itemHash(p) === it.sha256 && it.sha256 !== it.prevSha256) evidence.push({ role: 'new', kind: it.kind, path: p, size: sizeOf(p) });
      if (it.backup && fs.existsSync(path.join(out, it.backup))) evidence.push({ role: 'backup', kind: it.kind, path: path.join(out, it.backup), size: sizeOf(path.join(out, it.backup)), restoreTo: p });
    }
    if (i.tmp && fs.existsSync(path.join(out, i.tmp))) evidence.push({ role: 'tmp', kind: 'tmp', path: path.join(out, i.tmp), size: sizeOf(path.join(out, i.tmp)) });
    if (evidence.length) open.push({ buildId, name: i.name, outDir: out, at: i.at, evidence, steps: RECOVERY_STEPS(out) });
  }
  return { open };
}

/**
 * 완료 기록이 있는 발행인데 백업(`.bak-{빌드 ID}-n`)이 지워지지 않고 남은 것 — "정리 필요"(새 발행본은 유지됐다). 크기·정리 대상을 보인다.
 */
function cleanupNeeded(root) {
  const jr = readJournal(root);
  if (jr.problem) return [];
  const out = [];
  for (const [buildId, rec] of byBuild(jr.entries)) {
    if (!rec.intent || !rec.commit) continue;
    const dir = path.isAbsolute(rec.intent.outDir) ? rec.intent.outDir : path.join(root, rec.intent.outDir);
    for (const it of rec.intent.items || []) {
      if (!it.backup) continue;
      const p = path.join(dir, it.backup);
      if (fs.existsSync(p)) out.push({ buildId, name: rec.intent.name, path: p, size: sizeOf(p), note: '완료 기록 뒤 지우지 못한 이전 백업 — 새 발행본은 유지됐다. 사람이 확인한 뒤 백업 폴더로 옮기거나 지운다' });
    }
  }
  return out;
}

module.exports = {
  FILE, LABEL, SIDECAR_FORMAT, journalOf, append, readJournal, byBuild, readHandoffMeta, sidecarName, sidecarPath, sidecarContent, readSidecar, readPairedDesc,
  itemHash, sizeOf, leftoversIn, leftoversAround, judge, openPublishes, cleanupNeeded, findProject, RECOVERY_STEPS, sha, exportNameOf, exportDirOf, resolveHandoffDir
};
