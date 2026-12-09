'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// 자식 프로세스 판정은 sync-diff와 같은 규칙이어야 한다 — 모듈을 그대로 재사용한다(§4B-5 "중단").
const syncChild = require('../../sync-diff/lib/child');
const { SubstError } = require('./util');

const TOOLS = path.join(__dirname, '..', '..');
const BINS = {
  binding: path.join(TOOLS, 'binding', 'bin', 'binding.js'),
  'spec-verify': path.join(TOOLS, 'spec-verify', 'bin', 'spec-verify.js'),
  'desc-verify': path.join(TOOLS, 'desc-verify', 'bin', 'desc-verify.js'),
  'pub-verify': path.join(TOOLS, 'pub-verify', 'bin', 'pub-verify.js'),
  'sync-diff': path.join(TOOLS, 'sync-diff', 'bin', 'sync-diff.js')
};

function spawnFor(name, args, options) {
  return spawnSync(process.execPath, [BINS[name], ...args], { encoding: 'utf8', timeout: options.timeout, maxBuffer: 64 * 1024 * 1024 });
}

const context = () => ({ hooks: { spawn: spawnFor }, timeout: Number(process.env.SYNC_SUBST_TIMEOUT_MS || syncChild.DEFAULT_TIMEOUT_MS) });

/** sync-diff의 판정 오류를 이 도구의 중단(code 2)으로 바꾼다. */
function asStop(fn) {
  try {
    return fn();
  } catch (err) {
    if (err instanceof syncChild.SyncDiffError) throw new SubstError(`중단 — ${err.message}`, 2);
    throw err;
  }
}

/** 전역 `binding verify`(구조화 결과 §4-7-8). 무결성 실패는 중단. 반환 { revision, hash }. */
function bindingState(bindingDir) {
  const body = asStop(() => syncChild.callVerify(context(), bindingDir));
  if (!body.integrity.ok) {
    throw new SubstError(`중단 — 바인딩 무결성 실패(전역 binding verify integrity.ok=false): ${body.integrity.failures.join(' / ')}`, 2);
  }
  return { integrityOk: true, revision: body.revision, hash: body.hash };
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';

/** `sync-diff diff --format json` 결과 모양(종료 0 = 드리프트 없음, 1 = 있음 — 둘 다 결과 JSON). */
function diffShape(body, status) {
  if (!isObj(body)) return 'JSON 객체가 아니다';
  if (typeof body.ok !== 'boolean') return 'ok';
  if (!Number.isInteger(body.revision)) return 'revision';
  if (!isStr(body.hash)) return 'hash';
  if (!Array.isArray(body.items)) return 'items';
  for (const i of body.items) {
    if (!isObj(i) || ![2, 3].includes(i.section) || !isStr(i.screenId) || !isStr(i.kind) || !isStr(i.id) || !isStr(i.class)) return 'items 항목';
  }
  if (body.ok !== (status === 0)) return 'ok와 종료 코드 불일치';
  return null;
}

/** 섹션 검증기(`spec-verify`·`desc-verify`·`pub-verify` `check --binding`) 결과 모양. 예외도 종료 1이므로 종료 코드만 보지 않는다. */
function verifierShape(body, status) {
  if (!isObj(body)) return 'JSON 객체가 아니다';
  if (typeof body.ok !== 'boolean') return 'ok';
  if (!Array.isArray(body.failures) || !body.failures.every(isStr)) return 'failures';
  if (body.ok !== (body.failures.length === 0)) return 'ok와 failures 불일치';
  if (body.ok !== (status === 0)) return 'ok와 종료 코드 불일치';
  return null;
}

/**
 * 고정 입력(plan.json의 section·input·scope)으로 섹션 검증기(빌드용 `check --binding`)를 **직접** 실행한다.
 * 외부에서 넘긴 검증 기록은 받지 않는다(§4B-5 "판정은 도구가 직접 실행한 결과로만").
 */
function runVerifier(loc, fixed) {
  const input = path.join(loc.projectRoot, fixed.input.path);
  const tool = fixed.input.kind === 'channel' ? 'pub-verify' : fixed.input.kind === 'spec' ? 'spec-verify' : 'desc-verify';
  const args = ['check', input, '--binding', loc.bindingDir, '--quiet'];
  if (fixed.scope && tool !== 'pub-verify') args.push('--scope', fixed.scope.join(','));
  const body = asStop(() => syncChild.call(context(), tool, args, { shape: verifierShape, allowExit1: true }));
  return { tool, ok: body.ok, failures: body.failures };
}

/** 재대조 — 그 섹션 입력만 넣은 `sync-diff diff`(고정 범위). */
function runDiff(loc, fixed) {
  const input = path.join(loc.projectRoot, fixed.input.path);
  const args = ['diff', '--binding', loc.bindingDir, fixed.section === 3 ? '--room3' : '--room2', input, '--format', 'json'];
  if (fixed.scope && fixed.section === 2) args.push('--scope', fixed.scope.join(','));
  const body = asStop(() => syncChild.call(context(), 'sync-diff', args, { shape: diffShape, allowExit1: true }));
  return { ok: body.ok, revision: body.revision, hash: body.hash, items: body.items.filter((i) => i.section === fixed.section) };
}

/**
 * `capture`(보조 — **판정 입력이 아니다**): 명령 실행 기록. 스킬 2단계에서 사람이 읽을 대조 결과와 `snapshot`의
 * 대조 시점 revision·hash를 남기는 데 쓴다. `judge`·`resolve`는 이런 기록을 받지 않는다.
 */
function capture(command, args, { timeout = syncChild.DEFAULT_TIMEOUT_MS } = {}) {
  const r = spawnSync(command, args, { encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });
  return {
    capture: 1,
    command: [command, ...args],
    status: r.status,
    signal: r.signal,
    timedOut: !!(r.error && r.error.code === 'ETIMEDOUT'),
    error: r.error && r.error.code !== 'ETIMEDOUT' ? r.error.message : null,
    timeout,
    stdout: r.stdout || '',
    stderr: r.stderr || ''
  };
}

/** `snapshot --diff`용: 대조 결과(capture 기록 또는 결과 JSON)에서 revision·hash를 읽는다. 실행 오류면 중단. */
function readDiffRecord(file) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new SubstError(`중단 — 대조 결과를 읽지 못했다: ${file} — ${err.message}`, 2);
  }
  let r;
  if (isObj(parsed) && parsed.capture === 1) {
    r = {
      status: parsed.status,
      signal: parsed.signal || null,
      error: parsed.timedOut ? { code: 'ETIMEDOUT', message: 'timeout' } : parsed.error ? { message: parsed.error } : undefined,
      stdout: parsed.stdout,
      stderr: parsed.stderr
    };
  } else {
    r = { status: isObj(parsed) && parsed.ok === true ? 0 : 1, signal: null, stdout: JSON.stringify(parsed), stderr: '' };
  }
  const ctx = { hooks: { spawn: () => r } };
  return asStop(() => syncChild.call(ctx, 'sync-diff', ['diff'], { shape: diffShape, allowExit1: true }));
}

module.exports = { bindingState, runVerifier, runDiff, capture, readDiffRecord, diffShape, verifierShape };
