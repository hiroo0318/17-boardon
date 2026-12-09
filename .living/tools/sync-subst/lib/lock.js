'use strict';

const { SubstError } = require('./util');
const testpoint = require('./testpoint');
// 잠금 구현은 공용 모듈 하나다(계약 §3-4-4 — 프로젝트 잠금 `.living/project.lock`과 같은 게시·해제 방식, 복제하지 않는다).
const { createLock, alive, parse } = require('../../living/lib/file-lock');

/**
 * `{프로젝트}/.sync-backup/sync.lock`(계약 §4B-5 "잠금의 위치·게시·해제", 2026-09-29 개정) — 위치는 프로젝트 고정.
 * 게시(임시 파일 + link)·nonce 해제·자동 회수 없음·`unlock`·수동 정리 안내는 `tools/living/lib/file-lock.js`가 한다.
 * 재시도·간격: SYNC_SUBST_LOCK_RETRIES·SYNC_SUBST_LOCK_INTERVAL_MS.
 */
function lockOf(backupRoot) {
  return createLock({
    dir: backupRoot,
    name: 'sync.lock',
    tool: 'sync-subst',
    unlockCommand: 'sync-subst unlock --binding <dir> --confirmed-by <이름>',
    afterUnlock: '끊긴 실행이 있으면 `restore`한다(예약은 남아 있다).',
    listHint: 'sync-subst list로 미복구 실행을 확인하고 한 번에 하나씩 처리한다.',
    makeError: (message, code, details) => new SubstError(message, code, details),
    hit: testpoint.hit,
    retries: () => Number(process.env.SYNC_SUBST_LOCK_RETRIES || 200),
    intervalMs: () => Number(process.env.SYNC_SUBST_LOCK_INTERVAL_MS || 50),
    linkFailEnv: 'SYNC_SUBST_TEST_LINK_FAIL',
    holdLogEnv: 'SYNC_SUBST_TEST_HOLD_LOG'
  });
}

const acquire = (backupRoot, command) => lockOf(backupRoot).acquire(command);
const withLock = (backupRoot, command, fn) => lockOf(backupRoot).withLock(command, fn);
const unlock = (backupRoot, confirmedBy) => lockOf(backupRoot).unlock(confirmedBy);

module.exports = { acquire, withLock, unlock, alive, parse };
