'use strict';

const { verifyWithBinding, readRegistry } = require('../../pub-common/lib/binding');
const { check, extractIds } = require('./check');
const { screenPrefixesOf } = require('../../pub-common/lib/channel');

/**
 * `check` 명령의 본체(CLI와 테스트가 함께 쓴다). 결과 객체를 돌려주며 출력·종료 코드는 호출자가 정한다.
 * options: { binding?, room?, operation?, bindingCli? }
 * hooks(테스트 전용, CLI 인자로 노출하지 않는다): { beforeBindingVerify() } — 소유자 검사 직후·binding verify 호출 직전.
 *
 * 바인딩 상태 일관성(§4-8 ①): 소유자 검사에 쓴 registry revision/hash와 binding verify 결과의 revision/hash를 대조한다.
 * pending 등으로 binding verify가 실패해도 대조는 하고 두 실패를 함께 보고한다.
 */
function checkChannel(model, dir, options = {}, hooks = {}) {
  const loaded = options.binding ? readRegistry(options.binding) : {};
  const result = check(model, { binding: !!options.binding, registry: loaded.registry });
  const failures = result.failures.slice();
  if (loaded.failure) failures.push(loaded.failure);
  const warnings = result.warnings.slice();
  const out = { ok: false, channel: dir };
  if (options.binding) {
    if (hooks.beforeBindingVerify) hooks.beforeBindingVerify();
    // 채널 범위(§4-5 screenPrefixes → §4-7-8 --scope): 목록이 있으면 그대로 넘기고, 없으면 넘기지 않는다
    // (다접두어 레지스트리면 바인딩이 "--scope 필요"로 실패시킨다 — 조용히 통과하지 않는다)
    const scope = screenPrefixesOf(model.structure);
    const bindingResult = verifyWithBinding(extractIds(model), {
      dir: options.binding,
      room: options.room || 3,
      cli: options.bindingCli,
      operation: options.operation,
      scope
    });
    if (scope) out.scope = scope;
    failures.push(...bindingResult.failures);
    warnings.push(...(bindingResult.warnings || []));
    out.mode = options.operation ? 'apply' : 'build';

    // 대조 불가(§4-8 ①, 2026-09-27)와 불일치를 구분한다. 대조에 필요한 네 값 중 하나라도 없으면 "일치"로 단락시키지 않는다.
    const reg = loaded.registry;
    const missing = [];
    if (!reg) missing.push('레지스트리를 읽지 못함');
    else {
      if (reg.revision === undefined) missing.push('레지스트리 revision 없음');
      if (reg.hash === undefined) missing.push('레지스트리 hash 없음');
    }
    if (bindingResult.revision === undefined) missing.push('binding verify 결과 revision 없음');
    if (bindingResult.hash === undefined) missing.push('binding verify 결과 hash 없음');
    if (missing.length) {
      failures.push(`[binding] 레지스트리 상태를 대조할 수 없다(${missing.join(', ')}) — 레지스트리 확인·복구 후 재시도(§4-7-4)`);
    } else if (reg.revision !== bindingResult.revision || reg.hash !== bindingResult.hash) {
      failures.push(
        `[binding] 검증 중 레지스트리가 바뀌었다(revision ${reg.revision} → ${bindingResult.revision}, hash ${reg.hash} → ${bindingResult.hash}) — 재시도`
      );
    } else {
      out.bindingRevision = bindingResult.revision;
      out.bindingHash = bindingResult.hash;
    }
    if (bindingResult.operation) out.operation = bindingResult.operation;
  }
  const passed = result.passed.slice();
  if (options.binding && !failures.some((f) => f.startsWith('[binding]'))) {
    passed.push({ rule: 'binding', label: `식별자 ↔ 레지스트리 4분류(\`binding verify --room ${options.room || 3}${out.scope ? ` --scope ${out.scope.join(',')}` : ''}\`, ${out.mode})` });
  }
  out.ok = failures.length === 0;
  Object.assign(out, { failures, warnings, passed });
  return out;
}

module.exports = { checkChannel };
