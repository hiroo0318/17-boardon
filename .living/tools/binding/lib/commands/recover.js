'use strict';

const { ensureInitialized } = require('../util');
const logLib = require('../log');
const manifestLib = require('../manifest');
const commit = require('./commit');
const apply = require('./apply');

/**
 * pending/을 훑어 phase별로 처리한다.
 * 자동 복구: planned → commit, source_applied → apply(검증부터), apply_committed → manifest 삭제.
 * 안내만: registry_committed → resolvedIds와 "소스 반영 필요"를 반환하고 멈춘다.
 * 중단된 HTML·디스크립션 편집은 CLI가 손대지 않는다.
 */
function run(paths, options = {}) {
  ensureInitialized(paths);
  const results = [];

  for (const manifest of manifestLib.list(paths)) {
    const operationId = manifest.operationId;
    // 같은 회차에서 보상 manifest가 원 manifest를 이미 정리했을 수 있다 — 지워진 것을 되살리지 않는다
    if (!manifestLib.exists(paths, operationId)) {
      results.push({ operationId, phase: manifest.phase, action: 'skipped', note: '이 회차의 보상 정리로 이미 삭제됐습니다.' });
      continue;
    }
    try {
      if (manifest.phase === 'planned') {
        const result = commit.run(paths, { ...options, operationId });
        results.push({ operationId, phase: 'planned', action: 'committed', resolvedIds: result.resolvedIds, next: 'apply after source', warnings: result.warnings });
      } else if (
        (manifest.phase === 'registry_committed' || manifest.phase === 'source_applied') &&
        manifestLib.findCompensation(paths, operationId)
      ) {
        // 보상(자동 철회 포함)이 진행 중인 원 작업은 건드리지 않는다 — 정리 순서는 원 → 보상
        const comp = manifestLib.findCompensation(paths, operationId);
        results.push({
          operationId,
          phase: manifest.phase,
          action: 'none',
          blockedBy: comp.operationId,
          note: `보상 manifest \`${comp.operationId}\`(${comp.phase})가 진행 중입니다 — 보상 작업을 끝내면 이 manifest는 CLI가 정리합니다.`
        });
      } else if (manifest.phase === 'registry_committed') {
        results.push({
          operationId,
          phase: 'registry_committed',
          action: 'none',
          resolvedIds: manifest.resolvedIds || {},
          next: manifest.compensates ? 'apply after source rollback' : 'apply after source',
          note: manifest.compensates
            ? `원 작업 \`${manifest.compensates}\`의 변경을 되돌린 상태로 소스를 원복한 뒤 \`binding apply ${operationId} --check {room}=<cmd>\`를 호출하세요. CLI는 소스를 고치지 않습니다.`
            : '확정된 번호로 소스(기획서·퍼블 페이지·map.yml)를 반영한 뒤 `binding apply`를 호출하세요. CLI는 소스를 고치지 않습니다.'
        });
      } else if (manifest.phase === 'source_applied') {
        // applyStatus는 캐시다 — 로그로 다시 계산해 저장한 뒤, pending인 섹션만 재개한다
        const status = manifestLib.deriveApplyStatus(manifest, logLib.readLog(paths.logFile).events);
        manifestLib.setApplyStatus(paths, manifest, status);
        const pendingRooms = Object.keys(status).filter((room) => status[room] === 'pending');
        const checks = apply.parseChecks(options.check);
        const resumable = pendingRooms.filter((room) => checks.has(room));

        if (pendingRooms.length && !resumable.length) {
          results.push({
            operationId,
            phase: 'source_applied',
            action: 'none',
            applyStatus: status,
            pendingRooms,
            next: 'apply with --check',
            note: `대기 중인 섹션의 검증기를 넘겨 재개하세요: binding apply ${operationId} ${pendingRooms.map((r) => '--check ' + r + '=<cmd>').join(' ')}`
          });
        } else {
          const result = apply.run(paths, { ...options, operationId });
          results.push({
            operationId,
            phase: 'source_applied',
            action: 'applied',
            ok: result.ok,
            applyStatus: result.applyStatus,
            sections: result.sections,
            applied: result.applied
          });
        }
      } else if (manifest.phase === 'apply_committed') {
        // 보상 manifest면 원 manifest부터 정리한 뒤 자신을 지운다(§4-7-6 정리 순서)
        const entry = { operationId, phase: 'apply_committed', action: 'cleared' };
        if (manifest.compensates && manifestLib.exists(paths, manifest.compensates)) {
          manifestLib.remove(paths, manifest.compensates);
          entry.clearedOriginal = manifest.compensates;
        }
        manifestLib.remove(paths, operationId);
        results.push(entry);
      } else {
        results.push({ operationId, phase: manifest.phase, action: 'none', error: `알 수 없는 phase: ${manifest.phase}` });
      }
      if (manifest.compensates) results[results.length - 1].compensates = manifest.compensates;
    } catch (err) {
      results.push({ operationId, phase: manifest.phase, action: 'failed', error: err.message });
    }
  }

  return { operations: results };
}

module.exports = { run };
