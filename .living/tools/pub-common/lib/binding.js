'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// 바인딩 CLI는 **CLI로만** 호출한다(모듈 import 금지 — 브리프 완료 기준).
const DEFAULT_CLI = path.join(__dirname, '..', '..', 'binding', 'bin', 'binding.js');

/**
 * 식별자 목록을 임시 파일로 써서 `binding verify --room N --ids <file> [--operation <id>]`을 호출한다(§4-7-8).
 * `--operation`이 있으면 apply용, 없으면 빌드용(pending 잔존 시 실패, apply된 이벤트만 대상).
 * spec-verify `lib/binding.js`와 같은 방식이다.
 */
function verifyWithBinding(ids, options = {}) {
  const cli = options.cli || DEFAULT_CLI;
  if (!fs.existsSync(cli)) {
    return { ok: false, failures: [`[binding] 바인딩 CLI를 찾을 수 없다: ${cli}`] };
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pub-verify-'));
  const tmp = path.join(tmpDir, 'ids.json');
  fs.writeFileSync(tmp, JSON.stringify(ids, null, 2));

  const args = ['verify', '--room', String(options.room || 3), '--ids', tmp];
  if (options.operation) args.push('--operation', options.operation);
  // 채널 범위(§4-7-8 `--scope`, 2026-09-28): 목록이 있을 때만 넘긴다 — 없으면 단일 접두어 레지스트리에서만 통과
  if (options.scope && options.scope.length) args.push('--scope', options.scope.join(','));
  if (options.dir) args.push('--dir', options.dir);
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  fs.rmSync(tmpDir, { recursive: true, force: true });

  if (result.error) return { ok: false, failures: [`[binding] 실행 실패: ${result.error.message}`] };
  let parsed = null;
  try {
    parsed = JSON.parse(result.stdout);
  } catch (_) {
    /* 출력이 JSON이 아니면 아래에서 원문을 그대로 보고한다 */
  }
  if (!parsed) {
    const detail = (result.stderr || result.stdout || '').trim();
    return { ok: false, failures: [`[binding] verify 출력을 읽지 못했다 (종료 코드 ${result.status}): ${detail}`] };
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

/**
 * `registry.json` 읽기 전용 헬퍼(§4-3 overlay-id-owner ⓑ). 로그·레지스트리를 고치지 않는다.
 * 실패하면 { failure } — 호출자가 `[binding]` 실패로 보고한다.
 */
function readRegistry(dir) {
  const file = path.join(dir, 'registry.json');
  try {
    return { registry: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (err) {
    return { failure: `[binding] registry.json을 읽지 못했다(${file}): ${err.message}` };
  }
}

module.exports = { verifyWithBinding, readRegistry, DEFAULT_CLI };
