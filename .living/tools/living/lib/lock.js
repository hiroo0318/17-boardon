'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { GateError, readRecord, writeRecord, RECORD_FILE } = require('./record');
const { createLock } = require('./file-lock');
const testpoint = require('./testpoint');

/**
 * 프로젝트 잠금 `.living/project.lock`(계약 §3-4-4) — `sync.lock`과 같은 공용 구현(link 게시·nonce·자동 회수 없음).
 * 기존 도구 잠금(`registry.lock`·`sync.lock`)과 **중첩하지 않는다**: 짧게 잡아 확인·등록만 하고 놓은 뒤 도구 잠금을 쓴다.
 * 재시도·간격: LIVING_LOCK_RETRIES·LIVING_LOCK_INTERVAL_MS.
 */
function projectLock(root) {
  return createLock({
    dir: path.join(root, '.living'),
    name: 'project.lock',
    tool: 'living',
    unlockCommand: 'living unlock --project <프로젝트 폴더> --confirmed-by <이름> --expect <버전>',
    afterUnlock: '`living work list`로 남은 작업·실행 등록을 확인한다(등록은 남아 있다).',
    listHint: 'living work list로 남은 작업·실행 등록을 확인하고 한 번에 하나씩 처리한다.',
    makeError: (message, code, details) => new GateError(message, code, details),
    hit: testpoint.hit,
    retries: () => Number(process.env.LIVING_LOCK_RETRIES || 200),
    intervalMs: () => Number(process.env.LIVING_LOCK_INTERVAL_MS || 50),
    linkFailEnv: 'LIVING_TEST_LINK_FAIL',
    holdLogEnv: 'LIVING_TEST_HOLD_LOG',
    holdName: 'project'
  });
}

const withProjectLock = (root, command, fn) => projectLock(root).withLock(command, fn);
const unlock = (root, confirmedBy) => projectLock(root).unlock(confirmedBy);

/**
 * 초기화·업그레이드용 진입(계약 §3-4-4 "설치 진입·첫 설치·복구"). 모드 셋, 함수 하나 — 모든 모드가 같은 규칙을 쓴다:
 * 프로젝트 잠금, 살아 있는 작업·실행 등록이 있으면 거부, `installing`부터 `ready` 확정(임시 파일 + rename)까지 잠금을 쥔다.
 *   first    — `living init`: 이 프로세스가 방금 `.living/`을 만들었을 때만. 잠금 안에서 기록이 없어야 하고, 최초 기록
 *              (`installing` + 설치 의도)을 같은 폴더 임시 파일 + `link`로 게시한다(opts.initialRecord, 링크 미지원이면 중단).
 *   resume   — `living init --resume`: 기록이 `installing`일 때만. opts.accept(record)가 설치 의도와 이번 요청을 대조한다(다르면 던진다).
 *   existing — `upgrade`·`channel add`·재초기화: 기록이 `ready`일 때. `installing`으로 바꾼 뒤 진행한다.
 * fn(record)이 돌려준 기록(없으면 그대로)을 `ready`로 확정한다. fn이 던지면 상태는 `installing`으로 남는다(재개 대상).
 */
function withInstallLock(root, command, fn, opts = {}) {
  const work = require('./work'); // 순환 참조 회피
  const mode = opts.mode || 'existing';
  if (!['first', 'resume', 'existing'].includes(mode)) throw new GateError(`알 수 없는 설치 진입 모드: ${mode}`, 2);
  return withProjectLock(root, command, () => {
    const active = work.listWorks(root);
    if (active.length) {
      throw new GateError(
        `작업 환경 만들기·업데이트 거부 — 작업·실행 등록이 남아 있다: ${active.map((w) => `${w.id}(${w.owner || (w.auto ? '토큰 없는 실행' : '소유자 없음')}, ${w.scope.join(',') || '범위 없음'}, 실행 ${w.runs.length}건)`).join('; ')}. ` +
          '`living work list`로 확인하고 끝낸(`work end`) 뒤 다시 한다.',
        1,
        { active: active.map((w) => w.id) }
      );
    }
    const file = path.join(root, '.living', RECORD_FILE);
    let record;
    if (mode === 'first') {
      if (fs.existsSync(file)) throw new GateError('작업 환경 만들기 중단 — 첫 설치인데 잠금 안에서 이미 기록이 있다(다른 설치와 겹쳤다). 아무것도 쓰지 않았다.', 2);
      if (!opts.initialRecord || opts.initialRecord.state !== 'installing') throw new GateError('첫 설치에는 installing 최초 기록이 필요하다(내부 오류).', 2);
      publishRecord(root, opts.initialRecord);
      testpoint.hit('install:record-published');
      record = opts.initialRecord;
    } else {
      const current = readRecord(root, { legacy: !!opts.legacy }); // 이전 구조 기록은 전환(upgrade)만 연다
      if (current.problem) throw new GateError(`작업 환경 만들기·업데이트 중단 — ${current.problem}`, 2);
      if (mode === 'resume') {
        if (current.record.state !== 'installing') throw new GateError(`재개 거부 — 기록 상태가 ${current.record.state}이다(재개는 installing일 때만).`, 1);
        if (opts.accept) opts.accept(current.record);
        record = current.record;
      } else {
        if (current.record.state !== 'ready') throw new GateError(`중단 — 기록 상태가 ${current.record.state}이다 — 설치가 끝나지 않았다. 기록의 설치자 실행 파일로 \`init --resume\`(잠금이 남았으면 먼저 \`unlock\`)한다.`, 2);
        record = { ...current.record, state: 'installing' };
        writeRecord(root, record);
      }
    }
    testpoint.hit('install:locked');
    const next = fn(record) || record;
    writeRecord(root, { ...next, state: 'ready' });
    return { ok: true, state: 'ready', record: { ...next, state: 'ready' } };
  });
}

/** 최초 기록 게시: 같은 폴더 임시 파일에 다 쓴 뒤 `link`(대상이 있으면 실패) — 링크를 쓸 수 없으면 대체 없이 중단. */
function publishRecord(root, record) {
  const file = path.join(root, '.living', RECORD_FILE);
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n');
  try {
    testpoint.fail('install:link');
    fs.linkSync(tmp, file);
  } catch (err) {
    throw new GateError(err.code === 'EEXIST' ? '작업 환경 만들기 중단 — 기록이 이미 게시돼 있다(다른 설치와 겹쳤다).' : `작업 환경 만들기 중단 — 최초 기록을 link로 게시하지 못했다(${err.code || err.message}) — 대체 없이 멈춘다.`, 2);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

module.exports = { projectLock, withProjectLock, withInstallLock, publishRecord, unlock };
