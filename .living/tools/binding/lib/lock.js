'use strict';

const fs = require('node:fs');
const { BindingError, nowIso, sleepSync } = require('./util');

const DEFAULT_RETRIES = Number(process.env.BINDING_LOCK_RETRIES || 100);
const DEFAULT_INTERVAL_MS = Number(process.env.BINDING_LOCK_INTERVAL_MS || 50);

/**
 * exclusive create 잠금. 실패하면 짧게 재시도한 뒤 오류를 던지며,
 * stale 판단은 하지 않고 잠금 내용을 보여 사람이 정리하게 한다.
 */
function acquire(lockPath, operationId, options = {}) {
  const retries = options.retries !== undefined ? options.retries : DEFAULT_RETRIES;
  const intervalMs = options.intervalMs !== undefined ? options.intervalMs : DEFAULT_INTERVAL_MS;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let fd;
    try {
      fd = fs.openSync(lockPath, 'wx');
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      // 테스트 전용 신호: 잠금이 보유 중이라 기다리기 시작했음을 파일로 알린다(대기만 알릴 뿐 판정·잠금 동작은 그대로)
      if (attempt === 0 && process.env.BINDING_TEST_LOCK_WAITING) fs.writeFileSync(process.env.BINDING_TEST_LOCK_WAITING, String(process.pid));
      if (attempt < retries) sleepSync(intervalMs);
      continue;
    }
    try {
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: nowIso(), operationId }) + '\n');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      fs.rmSync(lockPath, { force: true });
    };
  }

  let held = '(읽을 수 없음)';
  try {
    held = fs.readFileSync(lockPath, 'utf8').trim();
  } catch (_) {
    /* 잠금이 막 사라졌을 수 있다 */
  }
  throw new BindingError(
    `잠금 획득 실패: ${lockPath} — 보유 중인 잠금: ${held}. 작업이 끝난 뒤에도 남아 있다면 사람이 이 파일을 지우세요.`,
    { lock: held }
  );
}

function withLock(lockPath, operationId, fn, options) {
  const release = acquire(lockPath, operationId, options);
  try {
    return fn();
  } finally {
    release();
  }
}

module.exports = { acquire, withLock };
