'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const DEFAULT_CLI = path.join(__dirname, '..', '..', 'binding', 'bin', 'binding.js');

/**
 * 추출한 식별자 목록을 임시 파일로 써서 `binding verify --room N --ids <file>`을 호출한다(§4-7-8 세 형태 중 둘).
 * `--operation`이 있으면 apply용(`… --operation <id>`), 없으면 빌드용(pending 잔존 시 실패, apply된 이벤트만 대상).
 */
function verifyWithBinding(ids, options = {}) {
  const cli = options.cli || DEFAULT_CLI;
  if (!fs.existsSync(cli)) {
    return { ok: false, failures: [`[binding] 바인딩 CLI를 찾을 수 없다: ${cli}`] };
  }
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'spec-verify-')), 'ids.json');
  fs.writeFileSync(tmp, JSON.stringify(ids, null, 2));

  const args = ['verify', '--room', String(options.room || 2), '--ids', tmp];
  if (options.operation) args.push('--operation', options.operation);
  if (options.scope) args.push('--scope', options.scope.join(',')); // 채널 범위(§4-7-8, 2026-09-28)
  if (options.dir) args.push('--dir', options.dir);
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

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
    failures: (parsed.failures || []).map((f) => `[binding] ${f}`)
  };
}

/**
 * 바인딩 상태 일관성(§4-8 ①)용: registry.json과 로그를 한 번 읽는다. 읽지 못하면 { failure }(대조 불가로 이어진다).
 */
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

/**
 * 대조(pub-verify와 같은 규칙): 읽지 못함·값 없음 → 대조 불가, 다르면 "검증 중 레지스트리가 바뀌었다 — 재시도",
 * 로그 길이 ≠ revision도 재시도. 반환 { failure } | { revision, hash }(통과한 값만 결과에 싣는다).
 */
function compareBindingState(state, result) {
  const reg = state.registry;
  const missing = [];
  if (!reg) missing.push('레지스트리를 읽지 못함');
  else {
    if (reg.revision === undefined) missing.push('레지스트리 revision 없음');
    if (reg.hash === undefined) missing.push('레지스트리 hash 없음');
  }
  if (result.revision === undefined) missing.push('binding verify 결과 revision 없음');
  if (result.hash === undefined) missing.push('binding verify 결과 hash 없음');
  if (missing.length) return { failure: `[binding] 레지스트리 상태를 대조할 수 없다(${missing.join(', ')}) — 레지스트리 확인·복구 후 재시도(§4-7-4)` };
  if (reg.revision !== result.revision || reg.hash !== result.hash) {
    return { failure: `[binding] 검증 중 레지스트리가 바뀌었다(revision ${reg.revision} → ${result.revision}, hash ${reg.hash} → ${result.hash}) — 재시도` };
  }
  if (state.events && state.events.length !== reg.revision) {
    return { failure: `[binding] 로그 길이와 revision 불일치(로그 이벤트 ${state.events.length}개 / revision ${reg.revision}) — 읽는 사이 바인딩이 바뀌었다, 재시도` };
  }
  return { revision: result.revision, hash: result.hash };
}

module.exports = { verifyWithBinding, readBindingState, compareBindingState, DEFAULT_CLI };
