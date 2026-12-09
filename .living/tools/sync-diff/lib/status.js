'use strict';

const { SyncDiffError, callVerify, callPending } = require('./child');
const { readConsistentRegistry } = require('./registry');
const scopeLib = require('./scope');

/** 전역 verify로 무결성을 먼저 확인한다 — integrity.ok가 아니면 대조 불가. 정상 진행 중 manifest는 오류가 아니다. */
function verifyIntegrity(context, binding) {
  const verified = callVerify(context, binding);
  if (!verified.integrity.ok) {
    throw new SyncDiffError(`바인딩 무결성 실패 — 대조 불가: ${verified.integrity.failures.join(' / ')}`);
  }
  if (context.hooks && context.hooks.afterVerify) context.hooks.afterVerify(verified);
  return verified;
}

function checkRevisions(verified, lists) {
  const bad = lists.filter((l) => l.revision !== verified.revision);
  if (bad.length) {
    throw new SyncDiffError(
      `읽는 사이 바인딩이 바뀌었다 — 재시도(verify revision ${verified.revision} / ${bad.map((l) => `pending --room ${l.room} revision ${l.revision}`).join(', ')})`
    );
  }
}

/** 채널(접두어)별 ⑤·⑥·진행 중 작업 현황(§3-1 ①). 산출물 검사(①~④)는 포함하지 않는다. */
function status(context, { binding, scope: scopeArg }) {
  const verified = verifyIntegrity(context, binding);
  const registry = readConsistentRegistry(binding, verified);
  if (context.hooks && context.hooks.afterRegistryRead) context.hooks.afterRegistryRead(registry);
  const scope = scopeArg ? scopeLib.resolveScope(registry, scopeArg, '--scope') : null;

  const room2 = callPending(context, binding, 2, scope);
  const room3 = callPending(context, binding, 3, scope);
  checkRevisions(verified, [room2, room3]);

  const prefixes = scope || scopeLib.registryPrefixes(registry);
  const manifests = verified.pendingManifests;
  const channels = prefixes.map((prefix) => {
    const own = (items) => items.filter((i) => scopeLib.prefixOf(i.screenId) === prefix);
    const r2 = own(room2.items);
    const r3 = own(room3.items);
    const reverse = r2.filter((i) => i.actorRoom === 3);
    const forward = r3.filter((i) => i.actorRoom === 2);
    const counts = {
      reverse: reverse.length,
      forward: forward.length,
      room2Incomplete: r2.length - reverse.length,
      room3Incomplete: r3.length - forward.length,
      manifests: manifests.length
    };
    return {
      prefix,
      blocked: counts.reverse + counts.forward + counts.manifests > 0,
      counts,
      reverse,
      forward,
      room2Incomplete: r2.filter((i) => i.actorRoom === 2),
      room3Incomplete: r3.filter((i) => i.actorRoom === 3)
    };
  });
  return { ok: true, revision: verified.revision, hash: verified.hash, scope, pendingManifests: manifests, channels, registry };
}

module.exports = { status, verifyIntegrity, checkRevisions };
