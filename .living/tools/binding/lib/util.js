'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/** CLI가 사람에게 사유를 보여주고 비0으로 끝내는 오류. */
class BindingError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'BindingError';
    this.details = details || null;
  }
}

/** 키 정렬·공백 없는 정규 JSON (해시 계산용). undefined 값은 빠진다. */
function canonicalJson(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return '[' + value.map((v) => (canonicalJson(v) === undefined ? 'null' : canonicalJson(v))).join(',') + ']';
  }
  const parts = [];
  for (const key of Object.keys(value).sort()) {
    const encoded = canonicalJson(value[key]);
    if (encoded === undefined) continue;
    parts.push(JSON.stringify(key) + ':' + encoded);
  }
  return '{' + parts.join(',') + '}';
}

function sha256(text) {
  return 'sha256:' + crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function readJson(file) {
  const raw = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new BindingError(`JSON 파싱 실패: ${file} — ${err.message}`);
  }
}

/** 같은 디렉터리 임시 파일 → flush → atomic rename. */
function writeJsonAtomic(file, value) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const fd = fs.openSync(tmp, 'wx');
  try {
    fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 로컬 오프셋을 가진 ISO 문자열 (예: 2026-09-20T10:00:00+09:00). */
function nowIso(date = new Date()) {
  const pad = (n, w = 2) => String(Math.abs(n)).padStart(w, '0');
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(Math.abs(offsetMin) / 60))}:${pad(Math.abs(offsetMin) % 60)}`
  );
}

function newId() {
  return crypto.randomUUID();
}

function isTempId(id) {
  return typeof id === 'string' && id.startsWith('temp-');
}

/**
 * 섹션 번호 허용값(§4-7-3): 2 = 기획섹션, 3 = 퍼블리싱섹션.
 * 입력(plan)·저장(log 검증·append 관문)·CLI 인자 세 경계가 모두 이 함수들만 쓴다.
 */
const ALLOWED_ROOMS = new Set([2, 3]);
const ROOM_HINT = '허용값: 2(기획섹션) · 3(퍼블리싱섹션)';

function isAllowedRoom(value) {
  return Number.isInteger(value) && ALLOWED_ROOMS.has(value);
}

/** 이벤트 필드의 actorRoom 검사. 문제가 없으면 null, 있으면 사유 문자열(정수만 허용 — 문자열 "2"도 거부). */
function roomProblem(value, at) {
  if (value === undefined || value === null) return `${at}: actorRoom이 없습니다 — ${ROOM_HINT}`;
  if (!isAllowedRoom(value)) return `${at}: actorRoom ${JSON.stringify(value)}는 허용되지 않습니다 — ${ROOM_HINT}(정수)`;
  return null;
}

function assertRoom(value, at) {
  const problem = roomProblem(value, at);
  if (problem) throw new BindingError(problem);
  return value;
}

/**
 * versionId 필수(§4-7-3, 2026-09-22): 모든 이벤트(변경·apply)에 비어 있지 않은 문자열이 필요하다.
 * 없으면 어느 버전의 변경인지 알 수 없어 cancel --version이 섹션별 버전을 강제하는 것과 비대칭이 된다.
 */
function versionIdProblem(value, at) {
  if (typeof value !== 'string' || value.trim() === '') {
    return `${at}: versionId(비어 있지 않은 문자열)가 없습니다 — 어느 버전의 변경인지 알 수 없습니다(§4-7-3).`;
  }
  return null;
}

/** CLI 인자의 섹션 번호: 문자열 "2"/"3"(또는 정수 2/3)만 받아 정수로 바꾼다. */
function parseRoomArg(raw, flag) {
  const text = raw === undefined || raw === null ? '' : String(raw).trim();
  if (!/^[23]$/.test(text)) {
    throw new BindingError(`${flag}의 섹션 번호는 2 또는 3만 받습니다 — 받은 값: "${raw === undefined ? '' : raw}" (${ROOM_HINT})`);
  }
  return Number(text);
}

/** binding 디렉터리의 표준 경로 묶음. */
function resolvePaths(dir) {
  const base = path.resolve(dir || 'binding');
  return {
    dir: base,
    logFile: path.join(base, 'binding.log.jsonl'),
    registryFile: path.join(base, 'registry.json'),
    lockFile: path.join(base, 'registry.lock'),
    pendingDir: path.join(base, 'pending')
  };
}

function ensureInitialized(paths) {
  if (!fs.existsSync(paths.logFile) || !fs.existsSync(paths.registryFile) || !fs.existsSync(paths.pendingDir)) {
    throw new BindingError(`바인딩 디렉터리가 초기화되지 않았습니다: ${paths.dir}. 기획섹션 스킬이 사용자 확인 후 \`binding init\`을 실행합니다.`);
  }
}

module.exports = { ALLOWED_ROOMS, isAllowedRoom, roomProblem, assertRoom, versionIdProblem, parseRoomArg, resolvePaths, ensureInitialized, BindingError, canonicalJson, sha256, readJson, writeJsonAtomic, sleepSync, nowIso, newId, isTempId };
