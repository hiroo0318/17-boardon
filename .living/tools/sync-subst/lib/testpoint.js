'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * 테스트 전용 주입 지점(환경변수 — CLI 인자로 노출하지 않는다). 실제 별도 프로세스의 종료·경합을 만들기 위한 것.
 * - `SYNC_SUBST_TEST_KILL=<지점>`: 그 지점에서 자기 자신을 SIGKILL.
 * - `SYNC_SUBST_TEST_BARRIER=<지점>@<폴더>`: 그 지점에서 `<폴더>/ready-<지점>-<pid>`를 만들고 `<폴더>/go`가 생길 때까지 기다린다
 *   (고정 지연 없는 장벽 — 바인딩 경쟁 테스트와 같은 방식).
 * - `SYNC_SUBST_TEST_FAIL_WRITE=<상대 경로>`: 그 대상 파일을 쓸 때 일부만 쓰고 오류(부분 저장 주입).
 * 지점 이름: prepare:during-verify · prepare:before-lock · apply:locked · apply:after-intent · apply:after-rename ·
 * apply:after-file · restore:locked · discard:locked · release:locked · judge:during-verify · resolve:during-verify ·
 * plan:before-rename(plan.json 임시 파일을 쓴 뒤·rename 전) · lock:waiting(잠금이 보유 중인 것을 보고 처음 기다리기 시작).
 */
function hit(name) {
  if (process.env.SYNC_SUBST_TEST_KILL === name) {
    process.kill(process.pid, 'SIGKILL');
    const wait = new Int32Array(new SharedArrayBuffer(4));
    for (;;) Atomics.wait(wait, 0, 0, 1000); // 신호 도착까지 멈춘다
  }
  const barrier = process.env.SYNC_SUBST_TEST_BARRIER;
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

function failWrite(rel) {
  return process.env.SYNC_SUBST_TEST_FAIL_WRITE === rel;
}

module.exports = { hit, failWrite };
