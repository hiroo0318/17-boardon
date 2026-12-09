'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/** 관문·등록이 사람에게 사유를 보이고 끝내는 오류. code 2 = 중단(변경 없음), 1 = 거부(규칙 위반·인자). */
class GateError extends Error {
  constructor(message, code = 2, details = null) {
    super(message);
    this.name = 'GateError';
    this.code = code;
    this.details = details;
  }
}

const RECORD_FILE = 'project.json';
const PREFIX_RE = /^[A-Za-z0-9]+-[A-Za-z0-9]+$/;

const SCHEMA = 2;
const badRel = (v) => typeof v !== 'string' || !v || path.isAbsolute(v) || v.split(/[\\/]/).includes('..');

/**
 * `.living/project.json` — 초기화 스킬만 만든다(형식 정의와 테스트 픽스처용 작성 함수). 형식 2(2026-10-23, 계약 §2-1 "프로젝트 구성 재정의"):
 * {
 *   schema: 2,
 *   state: "installing" | "ready",
 *   versions: { harness: "1.0.0", tools: {binding: "1.0.0", …}, skills: {"living-spec": "…", …} },
 *   compat: { expect: ["1.0"] },          // 스킬이 --expect로 넘기는 기대 버전 중 이 설치가 받아들이는 것(호환 표)
 *   flow: "A" | "B",
 *   binding: "binding",                    // 프로젝트 폴더 기준 상대 경로
 *   plan: "spec.html" | "기획섹션" | null,  // 프로젝트 기획서 하나(흐름 A 파일 / 흐름 B 디스크립션 폴더), 기획 섹션 키 `2`
 *   publish: {                             // 퍼블 종류 — Front/Admin 둘만(이름 자유 등록 없음), 각각 있을 수도 없을 수도
 *     front: { dir: "front" | null, prefixes: ["SVC-WB", "SVC-MO"] },   // dir null = 퍼블 폴더 없음(기획서만) — 접두어 귀속은 그래도 기록한다
 *     admin: { dir: "admin", prefixes: ["SVC-BO"] }
 *   }
 * }
 * 형식 1(채널마다 기획서 — `channels: [{name, prefixes, publish, plan}]`)은 **이전 구조**다: 관문은 읽지 않고 `living upgrade`(전환)만 읽는다.
 */
function validate(record) {
  const problems = [];
  if (!record || typeof record !== 'object' || Array.isArray(record)) return ['기록이 객체가 아니다'];
  if (!['installing', 'ready'].includes(record.state)) problems.push('state(installing|ready)');
  if (!record.compat || !Array.isArray(record.compat.expect) || !record.compat.expect.every((v) => typeof v === 'string' && v)) problems.push('compat.expect(기대 버전 문자열 목록)');
  if (!record.versions || typeof record.versions !== 'object') problems.push('versions');
  if (typeof record.binding !== 'string' || !record.binding) problems.push('binding(프로젝트 기준 상대 경로)');
  if (isLegacy(record)) return problems.concat(validateLegacy(record));
  if (record.schema !== SCHEMA) problems.push(`schema(${SCHEMA})`);
  if (record.plan !== undefined && record.plan !== null && badRel(record.plan)) problems.push('plan(프로젝트 기준 상대 경로 또는 null)');
  if (!record.publish || typeof record.publish !== 'object' || Array.isArray(record.publish)) problems.push('publish(퍼블 종류 — front·admin)');
  else {
    const seen = new Map();
    for (const [k, v] of Object.entries(record.publish)) {
      if (!['front', 'admin'].includes(k)) { problems.push(`publish.${k}(퍼블 종류는 front·admin뿐이다)`); continue; }
      if (!v || typeof v !== 'object') { problems.push(`publish.${k}`); continue; }
      if (v.dir !== undefined && v.dir !== null && badRel(v.dir)) problems.push(`publish.${k}.dir(프로젝트 기준 상대 경로 또는 null)`);
      if (!Array.isArray(v.prefixes) || !v.prefixes.every((p) => PREFIX_RE.test(p))) problems.push(`publish.${k}.prefixes(화면 ID 접두어 AA-BB 목록)`);
      else for (const p of v.prefixes) {
        if (seen.has(p) && seen.get(p) !== k) problems.push(`publish.${k}.prefixes(${p}가 ${seen.get(p)}에도 있다 — 접두어는 한 종류에만 귀속)`);
        seen.set(p, k);
      }
    }
  }
  return problems;
}

/** 형식 1(이전 구조 — 채널마다 기획서) 기록인가. */
function isLegacy(record) {
  return !!record && (record.schema === 1 || record.schema === undefined) && Array.isArray(record.channels) && record.publish === undefined;
}

function validateLegacy(record) {
  const problems = [];
  if (!Array.isArray(record.channels)) problems.push('channels(목록)');
  else {
    record.channels.forEach((c, i) => {
      if (!c || typeof c.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(c.name)) problems.push(`channels[${i}].name`);
      if (!c || !Array.isArray(c.prefixes) || !c.prefixes.every((p) => PREFIX_RE.test(p))) problems.push(`channels[${i}].prefixes`);
      for (const key of ['publish', 'plan']) {
        if (c && c[key] !== undefined && c[key] !== null && (typeof c[key] !== 'string' || path.isAbsolute(c[key]) || c[key].split(/[\\/]/).includes('..'))) problems.push(`channels[${i}].${key}(프로젝트 기준 상대 경로)`);
      }
    });
  }
  return problems;
}

const LEGACY_HINT = '이전 구조(채널마다 기획서 — 형식 1) 기록이다. 기획서를 프로젝트 하나로, 채널을 퍼블 종류(Front/Admin)로 바꾸는 전환이 필요하다 — `living upgrade <프로젝트> --preview`로 확인한 뒤 `living upgrade <프로젝트> --confirmed-by <이름>`(옛 기록은 원형 그대로 보존된다)';

/** 존재하는 가장 가까운 상위 폴더까지 실제 경로로 푼다(아직 없는 출력 파일 — 링크를 거친 경로도 실체로). */
function realish(p) {
  let cur = path.resolve(p);
  const tail = [];
  while (!fs.existsSync(cur)) {
    tail.unshift(path.basename(cur));
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.join(fs.realpathSync(cur), ...tail);
}

/**
 * 기록·manifest·스냅숏·인계 문서에 쓰는 상대 경로는 `/` 구분자로 쓴다(브리프 windows-install 2026-11-04 — Windows의 `\\`를 그대로 남기면 다른 PC의 기록·Git 경로와 어긋난다).
 * sep은 시험용(기본 이 OS의 구분자).
 */
const toPosix = (p, sep = path.sep) => String(p).split(sep).join('/');
const relPosix = (from, to) => toPosix(path.relative(from, to));

function isInside(a, b) {
  const rel = path.relative(b, a);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * 대상 프로젝트 판별: 인자 경로의 실제 경로에서 `.living/`을 가진 가장 가까운 상위 폴더. 현재 작업 폴더는 쓰지 않는다.
 * 반환: 프로젝트 폴더(실제 경로) 또는 null.
 */
function findProject(p) {
  let cur = realish(p);
  if (fs.existsSync(cur) && !fs.statSync(cur).isDirectory()) cur = path.dirname(cur);
  while (!fs.existsSync(cur)) cur = path.dirname(cur);
  for (;;) {
    const living = path.join(cur, '.living');
    if (fs.existsSync(living) && fs.lstatSync(living).isDirectory()) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

/**
 * 기록 읽기: { record } 또는 { problem }(없음·읽을 수 없음·형식).
 * 이전 구조(형식 1) 기록은 `{ legacy: true }`를 줄 때만 읽는다({ record, legacy: true }) — 전환(`living upgrade`)만 쓴다. 그 밖에는 전환 안내로 멈춘다.
 */
function readRecord(root, opts = {}) {
  const file = path.join(root, '.living', RECORD_FILE);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { problem: err.code === 'ENOENT' ? `.living/ 기록이 없다(${file}) — 작업 환경 만들기가 끝나지 않았거나 재개가 필요하다` : `.living/ 기록을 읽지 못했다(${file}): ${err.message}` };
  }
  let record;
  try {
    record = JSON.parse(raw);
  } catch (err) {
    return { problem: `.living/ 기록이 JSON이 아니다(${file}): ${err.message}` };
  }
  const problems = validate(record);
  if (problems.length) return { problem: `.living/ 기록을 읽을 수 없다(${file}) — 형식 오류: ${problems.join(', ')}` };
  if (isLegacy(record)) return opts.legacy ? { record, legacy: true } : { problem: `.living/ 기록(${file}): ${LEGACY_HINT}`, legacy: true };
  return { record };
}

/** 임시 파일 + rename으로 기록 저장(초기화·테스트 픽스처). */
function writeRecord(root, record) {
  const dir = path.join(root, '.living');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, RECORD_FILE);
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return file;
}

function compatible(record, expect) {
  return record.compat.expect.includes(String(expect));
}

/**
 * 관리 영역(계약 §3-4-3): 바인딩·채널·기획 원본·백업(`.sync-backup/`)·`.living/`. 절대 경로 목록(존재 여부 무관).
 */
function managedAreas(root, record) {
  const areas = [{ kind: 'living', path: path.join(root, '.living') }, { kind: 'backup', path: path.join(root, '.sync-backup') }];
  areas.push({ kind: 'binding', path: path.join(root, record.binding) });
  if (isLegacy(record)) {
    for (const c of record.channels) {
      if (c.publish) areas.push({ kind: 'channel', name: c.name, path: path.join(root, c.publish) });
      if (c.plan) areas.push({ kind: 'plan', name: c.name, path: path.join(root, c.plan) });
    }
    return areas;
  }
  for (const k of require('./layout').publishKinds(record)) areas.push({ kind: 'channel', name: k.name, path: path.join(root, k.dir) });
  if (record.plan) areas.push({ kind: 'plan', name: 'spec', path: path.join(root, record.plan) });
  return areas;
}

/** 관리 영역 안의 심볼릭 링크(금지) — 영역 자체가 링크인 경우 포함. 상대 경로 목록. */
function symlinksIn(root, record) {
  const found = [];
  const walk = (p) => {
    let st;
    try {
      st = fs.lstatSync(p);
    } catch (_) {
      return;
    }
    if (st.isSymbolicLink()) {
      found.push(relPosix(root, p));
      return;
    }
    if (st.isDirectory()) for (const n of fs.readdirSync(p)) walk(path.join(p, n));
  };
  for (const area of managedAreas(root, record)) walk(area.path);
  return found;
}

module.exports = { toPosix, relPosix, GateError, RECORD_FILE, PREFIX_RE, SCHEMA, LEGACY_HINT, isLegacy, validate, realish, isInside, findProject, readRecord, writeRecord, compatible, managedAreas, symlinksIn };
