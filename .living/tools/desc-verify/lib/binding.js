'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// 바인딩 CLI는 CLI로만 호출한다(모듈 import 금지). spec-verify lib/binding.js와 같은 방식.
const DEFAULT_CLI = path.join(__dirname, '..', '..', 'binding', 'bin', 'binding.js');

/**
 * 식별자 목록을 임시 파일로 써서 `binding verify --room N --ids <file> [--operation <id>]`을 호출한다(§4-7-8).
 * `--operation`이 있으면 apply용, 없으면 빌드용(pending 잔존 시 실패, apply된 이벤트만 대상).
 */
function verifyWithBinding(ids, options = {}) {
  const cli = options.cli || DEFAULT_CLI;
  if (!fs.existsSync(cli)) return { ok: false, failures: [`[binding] 바인딩 CLI를 찾을 수 없다: ${cli}`] };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'desc-verify-'));
  const tmp = path.join(tmpDir, 'ids.json');
  fs.writeFileSync(tmp, JSON.stringify(ids, null, 2));
  const args = ['verify', '--room', String(options.room || 2), '--ids', tmp];
  if (options.operation) args.push('--operation', options.operation);
  if (options.scope) args.push('--scope', options.scope.join(',')); // 채널 범위(§4-7-8, 2026-09-28)
  if (options.dir) args.push('--dir', options.dir);
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (result.error) return { ok: false, failures: [`[binding] 실행 실패: ${result.error.message}`] };
  let parsed = null;
  try {
    parsed = JSON.parse(result.stdout);
  } catch (_) {
    /* 아래에서 원문 보고 */
  }
  if (!parsed) {
    return { ok: false, failures: [`[binding] verify 출력을 읽지 못했다 (종료 코드 ${result.status}): ${(result.stderr || result.stdout || '').trim()}`] };
  }
  return {
    ok: parsed.ok === true && result.status === 0,
    revision: parsed.revision,
    hash: parsed.hash,
    scope: parsed.scope || null,
    operation: parsed.operation || null,
    failures: (parsed.failures || []).map((f) => `[binding] ${f}`),
    warnings: (parsed.warnings || []).map((w) => `[binding] ${w}`)
  };
}

/** registry.json과 로그를 읽는다. 읽지 못하면 { failure }. */
function readBindingState(dir) {
  const out = {};
  try {
    out.registry = JSON.parse(fs.readFileSync(path.join(dir, 'registry.json'), 'utf8'));
  } catch (err) {
    out.failure = `[binding] 레지스트리를 읽지 못했다 — 레지스트리 확인·복구 후 재시도(§4-7-4): ${err.message}`;
    return out;
  }
  try {
    out.events = fs.readFileSync(path.join(dir, 'binding.log.jsonl'), 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
  } catch (err) {
    out.failure = `[binding] 바인딩 로그를 읽지 못했다 — 확인·복구 후 재시도(§4-7-4): ${err.message}`;
  }
  return out;
}

module.exports = { verifyWithBinding, readBindingState, DEFAULT_CLI };
