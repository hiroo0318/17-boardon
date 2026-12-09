'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * 테스트 전용 주입 지점(환경변수 — CLI 인자로 노출하지 않는다, 관문 우회와 무관: 검사를 건너뛰게 하는 지점은 없다).
 * - `LIVING_TEST_KILL=<지점>`: 그 지점에서 자기 SIGKILL.
 * - `LIVING_TEST_BARRIER=<지점>@<폴더>`: 그 지점에서 `<폴더>/ready-<지점>-<pid>`를 만들고 `<폴더>/go`가 생길 때까지 대기.
 * 지점: gate:after-precheck(잠금 전 ready·버전 확인 직후) · gate:registered(실행 등록 뒤·잠금 해제 뒤, 실제 작업 전) ·
 * gate:before-finish(작업 끝·등록 삭제 전) · install:locked(초기화 잠금 안) · work:locked · lock:before-link · lock:after-link ·
 * lock:acquired · lock:waiting · unlock:after-read · release:after-intent · release:after-rename.
 * - `LIVING_TEST_TRACE=<파일>`: 지점을 지날 때마다 `<pid> <지점>`을 덧붙인다(어느 프로세스가 어디까지 갔는지 — 쓰기 시도 없음 확인).
 * 설치 지점: init:before-mkdir · init:after-mkdir · install:record-published · install:locked · install:before-write · install:before-bin ·
 *   install:after-bin · install:after-binding(fail도) · upgrade:after-item(fail) · install:link(fail).
 * 확인 의무 장부 지점: obligations:after-intent(의도 기록 뒤·장부 교체 전) · obligations:after-replace(교체 뒤·완료 전) ·
 *   build:before-accept-record(예외 승인 기록 직전) · build:after-accept-record(승인 기록 완료 직후·발행 직전 재검사 전).
 * - `LIVING_TEST_FAIL=<지점>`: 그 지점의 쓰기를 실패시킨다(`fail(name)`이 오류를 던진다). 지점: release:intent-log · release:complete-log.
 */
function hit(name) {
  if (process.env.LIVING_TEST_TRACE) fs.appendFileSync(process.env.LIVING_TEST_TRACE, `${process.pid} ${name}\n`); // 테스트 전용: 지점 통과 기록
  if (process.env.LIVING_TEST_KILL === name) {
    process.kill(process.pid, 'SIGKILL');
    const wait = new Int32Array(new SharedArrayBuffer(4));
    for (;;) Atomics.wait(wait, 0, 0, 1000);
  }
  const barrier = process.env.LIVING_TEST_BARRIER;
  if (barrier) {
    const at = barrier.indexOf('@');
    if (barrier.slice(0, at) === name) {
      const dir = barrier.slice(at + 1);
      fs.writeFileSync(path.join(dir, `ready-${name}-${process.pid}`), String(process.pid));
      const wait = new Int32Array(new SharedArrayBuffer(4));
      while (!fs.existsSync(path.join(dir, 'go'))) Atomics.wait(wait, 0, 0, 5);
    }
  }
}

/** 쓰기 실패 주입(테스트 전용): `LIVING_TEST_FAIL=<지점>`이면 그 지점에서 오류를 던진다. */
function fail(name) {
  if (process.env.LIVING_TEST_FAIL === name) throw new Error(`테스트 주입 쓰기 실패(${name})`);
}

module.exports = { hit, fail };
