'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

/** 실행 오류·판정 불가는 전부 이 오류다 — CLI는 종료 2로 끝내고 분류 결과를 내지 않는다(§4B-5 판정표 "중단"). */
class SyncDiffError extends Error {}

const DEFAULT_TIMEOUT_MS = 60000;
const TOOLS = path.join(__dirname, '..', '..');
const BIN = {
  binding: path.join(TOOLS, 'binding', 'bin', 'binding.js'),
  'spec-verify': path.join(TOOLS, 'spec-verify', 'bin', 'spec-verify.js'),
  'desc-verify': path.join(TOOLS, 'desc-verify', 'bin', 'desc-verify.js'),
  'pub-verify': path.join(TOOLS, 'pub-verify', 'bin', 'pub-verify.js')
};

/** 기본 실행기: 다른 도구는 CLI로만 부른다. 테스트는 `hooks.spawn(name, args, {timeout})`으로 바꿔 끼운다. */
function defaultSpawn(name, args, options) {
  return spawnSync(process.execPath, [BIN[name], ...args], { encoding: 'utf8', timeout: options.timeout, maxBuffer: 64 * 1024 * 1024 });
}

function brief(text) {
  const line = String(text || '').trim().split('\n').filter(Boolean).slice(-2).join(' / ');
  return line.length > 240 ? `${line.slice(0, 240)}…` : line;
}

/**
 * 자식 프로세스 판정(§4B-5): 종료 코드만으로 판정하지 않는다 — 검증기·바인딩 모두 예외도 종료 1이다.
 * 중단: 신호 종료·시간 초과(JSON이 있어도), stdout 비었음·JSON 파싱 실패, 필수 필드·자료형 불일치.
 * 허용: 종료 0 + 정상 JSON. 종료 1은 `allowExit1`(계약상 결과 JSON을 내는 전역 `verify`)이고 shape이 맞을 때만.
 */
function call(context, name, args, { shape, allowExit1 = false }) {
  const spawn = (context.hooks && context.hooks.spawn) || defaultSpawn;
  const timeout = context.timeout || DEFAULT_TIMEOUT_MS;
  const label = `${name} ${args[0]}`;
  let r;
  try {
    r = spawn(name, args, { timeout });
  } catch (err) {
    throw new SyncDiffError(`${label} 실행 실패: ${err.message}`);
  }
  if (!r) throw new SyncDiffError(`${label} 실행 결과가 없다.`);
  if (r.error) {
    const timedOut = r.error.code === 'ETIMEDOUT';
    throw new SyncDiffError(`${label} ${timedOut ? `시간 초과(${timeout}ms)` : `실행 실패: ${r.error.message}`}`);
  }
  if (r.signal) throw new SyncDiffError(`${label} 신호 종료(${r.signal})${r.stderr ? ` — ${brief(r.stderr)}` : ''}`);
  const stdout = typeof r.stdout === 'string' ? r.stdout : String(r.stdout || '');
  if (stdout.trim() === '') {
    throw new SyncDiffError(`${label} 출력이 비었다(종료 코드 ${r.status})${r.stderr ? ` — ${brief(r.stderr)}` : ''}`);
  }
  let body;
  try {
    body = JSON.parse(stdout);
  } catch (err) {
    throw new SyncDiffError(`${label} 출력이 JSON이 아니다(종료 코드 ${r.status}) — ${brief(r.stderr || stdout)}`);
  }
  if (r.status !== 0 && !(allowExit1 && r.status === 1)) {
    throw new SyncDiffError(`${label} 종료 코드 ${r.status}${r.stderr ? ` — ${brief(r.stderr)}` : ''}`);
  }
  const problem = shape(body, r.status);
  if (problem) throw new SyncDiffError(`${label} 결과 형식 불일치(${problem}) — 종료 코드 ${r.status}`);
  return body;
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';
const strArray = (v) => Array.isArray(v) && v.every(isStr);

function verifyShape(body, status) {
  if (!isObj(body)) return 'JSON 객체가 아니다';
  if (typeof body.ok !== 'boolean') return 'ok';
  if (!strArray(body.failures)) return 'failures';
  if (!isObj(body.integrity) || typeof body.integrity.ok !== 'boolean' || !strArray(body.integrity.failures)) return 'integrity';
  if (!Array.isArray(body.pendingManifests)) return 'pendingManifests';
  for (const m of body.pendingManifests) {
    if (!isObj(m) || !isStr(m.operationId) || !isStr(m.phase) || !Array.isArray(m.rooms) || !strArray(m.screenIds)) return 'pendingManifests 항목';
  }
  if (!(body.revision === null || Number.isInteger(body.revision))) return 'revision';
  if (!(body.hash === null || isStr(body.hash))) return 'hash';
  if (body.integrity.ok && (body.revision === null || body.hash === null)) return '무결성 ok인데 revision·hash가 없다';
  if (body.ok !== (body.integrity.ok && body.pendingManifests.length === 0)) return '불변식 ok === (integrity.ok && pendingManifests 비어 있음)';
  if (body.ok !== (status === 0)) return 'ok와 종료 코드 불일치';
  return null;
}

function pendingShape(body) {
  if (!isObj(body)) return 'JSON 객체가 아니다';
  if (!Number.isInteger(body.room)) return 'room';
  if (!Number.isInteger(body.revision)) return 'revision';
  if (!Array.isArray(body.items)) return 'items';
  for (const i of body.items) {
    if (!isObj(i) || !isStr(i.eventId) || !isStr(i.op) || !isStr(i.kind) || !isStr(i.id) || !isStr(i.screenId) || !Number.isInteger(i.actorRoom)) return 'items 항목';
  }
  return null;
}

function idsShape(body) {
  if (!isObj(body)) return 'JSON 객체가 아니다';
  if (!strArray(body.screens)) return 'screens';
  for (const key of ['markers', 'states', 'overlays']) {
    if (!isObj(body[key])) return key;
    for (const list of Object.values(body[key])) if (!strArray(list)) return `${key} 목록`;
  }
  return null;
}

function callVerify(context, dir) {
  return call(context, 'binding', ['verify', '--dir', dir], { shape: verifyShape, allowExit1: true });
}

function callPending(context, dir, room, scope) {
  const args = ['pending', '--room', String(room), '--format', 'json', '--dir', dir];
  if (scope) args.push('--scope', scope.join(','));
  return call(context, 'binding', args, { shape: pendingShape });
}

function callIds(context, tool, target) {
  return call(context, tool, ['ids', target], { shape: idsShape });
}

module.exports = { SyncDiffError, DEFAULT_TIMEOUT_MS, defaultSpawn, call, callVerify, callPending, callIds, verifyShape, pendingShape, idsShape };
