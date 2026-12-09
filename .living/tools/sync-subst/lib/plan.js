'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { SubstError, readJson, sha256, isInside, realish, nowIso } = require('./util');
const { assertScope } = require('../../living/lib/guard');
const testpoint = require('./testpoint');

/** 치환 대상 kind — 화면 ID는 치환하지 않는다(계약 §4B-5 "화면 ID는 치환하지 않는다", 2026-09-29). */
const KINDS = ['marker', 'state', 'overlay'];
/** 종료 상태: 파일을 바꾸거나 판정을 기록하는 명령을 모두 거부하고 기록은 보존한다. "복원"은 권고일 뿐 종료가 아니다. */
const TERMINAL = ['완료', 'restored', 'discarded', 'released'];
const PREFIX_RE = /^[A-Za-z0-9]+-[A-Za-z0-9]+$/;

/**
 * 경로 기준: 자리의 `file`·`--input`은 **프로젝트 폴더**(`binding/`의 실제 경로의 부모) 기준 상대 경로다.
 * 백업·잠금·예약 조회 위치는 **프로젝트 고정** `{프로젝트}/.sync-backup/`(계약 §4B-5 "잠금의 위치·게시·해제") —
 * 위치를 바꾸는 옵션은 없다(위치가 둘이면 잠금·예약이 서로 보이지 않는다). 같은 binding/을 심볼릭 링크 등 다른 경로로
 * 지정해도 실제 경로로 풀어 같은 위치가 된다.
 */
function locate({ binding }) {
  if (!binding) throw new SubstError('--binding <dir>이 필요하다(프로젝트 폴더 = binding/의 실제 경로의 부모).');
  let bindingDir;
  try {
    bindingDir = fs.realpathSync(binding);
  } catch (err) {
    throw new SubstError(`binding/이 없다: ${binding} — 동기화 스킬은 binding/을 만들지 않는다.`);
  }
  if (!fs.existsSync(path.join(bindingDir, 'binding.log.jsonl'))) {
    throw new SubstError(`binding/이 아니다(binding.log.jsonl 없음): ${binding} — 동기화 스킬은 binding/을 만들지 않는다.`);
  }
  const projectRoot = path.dirname(bindingDir);
  return { bindingDir, projectRoot, backupRoot: realish(path.join(projectRoot, '.sync-backup')) };
}

function newRunId() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${crypto.randomBytes(3).toString('hex')}`;
}

function runDir(loc, runId) {
  if (!/^[0-9A-Za-z_-]+$/.test(String(runId || ''))) throw new SubstError(`runId 형식이 아니다: ${JSON.stringify(runId)}`);
  return path.join(loc.backupRoot, runId);
}

/** 최신 plan.json(임시 파일은 보지 않는다 — 저장 중 종료로 남은 임시 파일이 있어도 이전 plan.json이 유효하다). */
function loadPlan(loc, runId) {
  const dir = runDir(loc, runId);
  const file = path.join(dir, 'plan.json');
  if (!fs.existsSync(file)) throw new SubstError(`plan.json이 없다: ${file}`);
  const raw = fs.readFileSync(file);
  let plan;
  try {
    plan = JSON.parse(raw.toString('utf8'));
  } catch (err) {
    throw new SubstError(`plan.json을 읽지 못했다: ${file} — ${err.message}`, 2);
  }
  assertScope('run', plan, { id: String(runId) }); // 읽기 시점 대조(계약 §3-4-4 관문 보강) — 실행 기록을 읽을 때마다, 키 = 요청한 runId
  if (!plan || String(plan.runId) !== String(runId)) {
    throw new SubstError(`plan.json의 runId가 요청한 runId와 다르다: ${file} (내용 runId=${JSON.stringify(plan && plan.runId)}, 요청 ${runId}) — 손으로 고친 실행 기록으로 보인다.`, 2);
  }
  return { dir, file, plan, hash: sha256(raw) };
}

/** 임시 파일 + rename으로 저장, 저장마다 seq를 1 올린다. */
function savePlan(ref) {
  ref.plan.seq = (ref.plan.seq || 0) + 1;
  ref.plan.updatedAt = nowIso();
  const text = JSON.stringify(ref.plan, null, 2) + '\n';
  const tmp = `${ref.file}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, text);
  testpoint.hit('plan:before-rename');
  fs.renameSync(tmp, ref.file);
  ref.hash = sha256(Buffer.from(text));
}

function relIn(loc, rel, label) {
  if (typeof rel !== 'string' || rel === '' || path.isAbsolute(rel)) throw new SubstError(`${label}은 프로젝트 폴더 기준 상대 경로여야 한다: ${JSON.stringify(rel)}`);
  const abs = realish(path.join(loc.projectRoot, rel));
  if (!isInside(abs, loc.projectRoot) || abs === loc.projectRoot) throw new SubstError(`${label}이 프로젝트 폴더 밖이다: ${rel}`);
  if (isInside(abs, loc.bindingDir)) throw new SubstError(`${label}이 binding/ 안이다 — 바인딩은 치환하지 않는다: ${rel}`);
  if (isInside(abs, loc.backupRoot)) throw new SubstError(`${label}이 백업 폴더 안이다: ${rel}`);
  return abs;
}

/** 대상 파일 경로 검사: 프로젝트 폴더 안(실체 경로), binding/·백업 밖, 일반 파일. */
function targetPath(loc, rel) {
  const abs = relIn(loc, rel, '대상 파일');
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new SubstError(`대상 파일이 없다: ${rel}`);
  return abs;
}

/**
 * 고정 입력(prepare 인자): section 2|3, input(흐름 A 기획서 파일 / 흐름 B `.desc.md` 폴더 / 채널 폴더), scope.
 * 채널의 범위는 `structure.yml` `screenPrefixes`(sync-diff가 읽는다) — `--scope`는 기획섹션에만.
 */
function fixedInput(loc, options) {
  const section = Number(options.section);
  if (![2, 3].includes(section)) throw new SubstError('--section 2(기획섹션) 또는 3(퍼블리싱섹션)이 필요하다.');
  if (!options.input) throw new SubstError('--input <기획서 파일 | .desc.md 폴더 | 퍼블 폴더>(프로젝트 폴더 기준)이 필요하다.');
  const rel = path.normalize(options.input).replace(/[\\/]+$/, '');
  const abs = relIn(loc, rel, '--input');
  if (!fs.existsSync(abs)) throw new SubstError(`--input이 없다: ${rel}`);
  const isDir = fs.statSync(abs).isDirectory();
  let kind;
  if (section === 3) {
    if (!isDir || !fs.existsSync(path.join(abs, 'spec', 'structure.yml'))) throw new SubstError(`--section 3의 --input은 퍼블 폴더(spec/structure.yml 있음)여야 한다: ${rel}`);
    kind = 'channel';
  } else kind = isDir ? 'desc' : 'spec';
  let scope = null;
  if (options.scope !== undefined) {
    if (section === 3) throw new SubstError('--scope는 기획섹션(--section 2)에만 — 퍼블 폴더의 범위는 structure.yml screenPrefixes다.');
    scope = String(options.scope).split(',').map((s) => s.trim());
    if (!scope.length || scope.some((s) => !PREFIX_RE.test(s)) || new Set(scope).size !== scope.length) {
      throw new SubstError(`--scope 인자 오류: 접두어 콤마 목록(${PREFIX_RE.source}, 중복 없음) — 받은 값 "${options.scope}"`);
    }
  }
  return { section, input: { kind, path: rel }, scope };
}

/** sites.json 모양 검사. 한 실행 = 한 섹션, kind는 marker·state·overlay만. */
function validateSites(doc, fixed) {
  const problems = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new SubstError('sites.json 최상위는 객체여야 한다.');
  const b = doc.binding;
  if (!b || !Number.isInteger(b.revision) || typeof b.hash !== 'string') problems.push('binding: {revision(정수), hash(문자열)} — 대조(sync-diff diff) 시점 값');
  if (!doc.diffFileHashes || typeof doc.diffFileHashes !== 'object' || Array.isArray(doc.diffFileHashes)) problems.push('diffFileHashes: {파일: sha256} — 대조 시점 값');
  if (!Array.isArray(doc.sites) || doc.sites.length === 0) problems.push('sites: 비어 있지 않은 배열');
  const screens = [];
  (doc.sites || []).forEach((s, i) => {
    const at = `sites[${i}]`;
    if (!s || typeof s !== 'object') return problems.push(`${at}: 객체가 아니다`);
    for (const key of ['file', 'screenId', 'from', 'to', 'before', 'after']) {
      if (typeof s[key] !== 'string' || s[key] === '') problems.push(`${at}.${key}: 비어 있지 않은 문자열`);
    }
    if (s.kind === 'screen') screens.push(at);
    else if (!KINDS.includes(s.kind)) problems.push(`${at}.kind: ${KINDS.join('|')}`);
    if (s.section !== fixed.section) problems.push(`${at}.section ${JSON.stringify(s.section)} ≠ --section ${fixed.section} — 한 실행은 한 섹션의 자리만 담는다(섹션별로 나눠 실행한다)`);
    if (s.from === s.to) problems.push(`${at}: from과 to가 같다`);
    if (s.before === s.after) problems.push(`${at}: before와 after가 같다`);
    if (typeof s.file === 'string' && doc.diffFileHashes && !(s.file in doc.diffFileHashes)) problems.push(`${at}: diffFileHashes에 ${s.file}이 없다`);
    if (typeof s.file === 'string') {
      const inInput = fixed.input.kind === 'spec' ? path.normalize(s.file) === fixed.input.path : isInside(path.resolve('/', s.file), path.resolve('/', fixed.input.path));
      if (!inInput) problems.push(`${at}: ${s.file}이 --input ${fixed.input.path} 밖이다`);
    }
  });
  if (screens.length) {
    throw new SubstError(`prepare 거부 — 화면 ID 치환은 범위 밖이다(${screens.join(', ')}): 화면 ID를 바꾸면 그 ID를 접두어로 쓰는 오버레이 ID·파일·IA가 함께 바뀌는 구조 변경이므로 섹션 스킬로 넘긴다(계약 §4B-5).`);
  }
  const froms = new Map();
  for (const s of doc.sites || []) {
    if (!s) continue;
    const k = `${s.screenId}|${s.kind}|${s.from}`;
    if (froms.has(k) && froms.get(k) !== s.to) problems.push(`같은 ${s.screenId} ${s.kind} ${s.from}을 서로 다른 값(${froms.get(k)}, ${s.to})으로 치환한다`);
    froms.set(k, s.to);
  }
  if (problems.length) throw new SubstError('sites.json 형식 오류:\n- ' + problems.join('\n- '));
}

/** 자리의 짝 목록(섹션·화면·종류·X→Y). */
function pairsOf(sites) {
  const seen = new Map();
  for (const s of sites) {
    const key = `${s.section}|${s.screenId}|${s.kind}|${s.from}|${s.to}`;
    if (!seen.has(key)) seen.set(key, { section: s.section, screenId: s.screenId, kind: s.kind, from: s.from, to: s.to });
  }
  return [...seen.values()];
}

/** 원본 복귀가 확인되지 않은 쓰기 의도·치환 기록이 있는가. */
function hasUnrecovered(plan) {
  return Object.values(plan.files || {}).some((r) => (r.writing || r.written) && !r.confirmedOriginal);
}

/**
 * 예약(계약 §4B-5): 실행 기록 자체다. 종료 상태가 아니면서 ① 원본 복귀가 확인되지 않은 쓰기 의도·치환 기록,
 * ② 아직 쓰지 않은 prepared, ③ 보류 — 중 하나면 그 대상 파일을 예약한다. 상태 이름 목록이 아니라 미복구 변경으로 판단한다.
 */
function reservedFiles(plan) {
  if (TERMINAL.includes(plan.state)) return [];
  if (plan.state === 'prepared' || plan.state === '보류' || hasUnrecovered(plan)) return Object.keys(plan.files || {});
  return [];
}

/** 백업 폴더의 실행 목록(잠금 없이 읽는다). */
function listRuns(loc) {
  if (!fs.existsSync(loc.backupRoot)) return [];
  const runs = [];
  for (const name of fs.readdirSync(loc.backupRoot).sort()) {
    const file = path.join(loc.backupRoot, name, 'plan.json');
    if (!fs.existsSync(file)) continue;
    try {
      runs.push({ runId: name, plan: readJson(file, 'plan.json') });
    } catch (err) {
      runs.push({ runId: name, error: err.message });
    }
  }
  return runs;
}

module.exports = { KINDS, TERMINAL, locate, newRunId, runDir, loadPlan, savePlan, targetPath, fixedInput, validateSites, pairsOf, hasUnrecovered, reservedFiles, listRuns };
