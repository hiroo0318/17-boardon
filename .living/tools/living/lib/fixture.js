'use strict';

const fs = require('node:fs');
const path = require('node:path');
const record = require('./record');

/**
 * 테스트 픽스처용 최소 `.living/` 기록(계약 §3-4-3 "e2e는 임시 폴더에 `.living/` 기록을 만들어 관문을 똑같이 통과한다").
 * 우회가 아니다 — 초기화 스킬이 만드는 것과 같은 형식의 기록을 임시 프로젝트에 쓴다. 제품 프로젝트의 기록은 초기화만 만든다.
 */
const EXPECT = '1.0';

function initProject(root, overrides = {}) {
  const rec = {
    schema: record.SCHEMA,
    state: 'ready',
    versions: { harness: '1.0.0', tools: {}, skills: {} },
    compat: { expect: [EXPECT] },
    flow: 'A',
    binding: 'binding',
    plan: null,
    publish: {},
    ...Object.fromEntries(Object.entries(overrides).filter(([k]) => k !== 'ledger'))
  };
  record.writeRecord(root, rec);
  // 초기화가 만드는 것과 같이 빈 확인 의무 장부("시작됨")도 만든다 — overrides.ledger: false면 만들지 않고(장부 없는 기존 프로젝트), 'unknown'이면 불명 장부
  // 기록을 새로 쓰는 것처럼 장부도 새로 시작한다(복사한 샘플에 장부가 있어도 — 샘플의 장부 상태를 테스트로 옮기지 않는다)
  const ledger = overrides.ledger;
  for (const f of ['obligations.json', 'obligations.journal.jsonl']) fs.rmSync(path.join(root, '.living', f), { force: true });
  if (ledger !== false) {
    require('./lock').withProjectLock(root, 'fixture', () => require('./obligations').ensure(root, ledger === 'unknown' ? 'unknown' : 'started', 'fixture'));
  }
  return { root, record: rec, file: path.join(root, '.living', record.RECORD_FILE) };
}

/** 테스트용 작업 등록(같은 토큰으로 여러 프로세스를 동시에 돌리는 경쟁 테스트용) — `living work start`와 같은 함수를 쓴다. */
function startWork(root, scope, owner = 'test') {
  const lock = require('./lock');
  const work = require('./work');
  return lock.withProjectLock(root, 'work start (test)', () => work.startWork(root, { scope, owner }));
}

/**
 * 테스트용: 실행 PID가 모두 죽은 등록을 `living work inspect` → `work release --confirmed-by --seen`과 같은 함수로 정리한다
 * (SIGKILL 시나리오 — 죽은 실행 등록은 자동으로 지워지지 않는다). 반환: 정리 결과 목록.
 */
function releaseDead(root, by = '테스터') {
  const lock = require('./lock');
  const work = require('./work');
  const rec = record.readRecord(root).record;
  return lock.withProjectLock(root, 'work release (test)', () =>
    work.listWorks(root).filter((w) => w.runs.length && w.runs.every((r) => r.alive === false)).map((w) => {
      const seen = work.inspectWork(root, rec, w.id).fingerprint;
      return work.releaseWork(root, rec, w.id, by, seen);
    }));
}

/**
 * 테스트용 실행 파일 래퍼의 본문: 스킬이 하듯 `--expect`를 붙여 실제 실행 파일을 부른다(관문은 그대로 거친다).
 * `TEST_LIVING_WORK`가 있으면 `--work <토큰>`도 붙인다(테스트 코드 전용 — 제품 실행 파일은 이 변수를 읽지 않는다).
 * `TEST_LIVING_NO_EXPECT=1`이면 붙이지 않는다(기대 버전 누락 시험).
 */
function runBinWithExpect(bin) {
  const extra = [];
  if (!process.env.TEST_LIVING_NO_EXPECT) extra.push('--expect', EXPECT);
  if (process.env.TEST_LIVING_WORK) extra.push('--work', process.env.TEST_LIVING_WORK);
  process.argv.splice(2, 0, ...extra); // `--` 뒤(다른 명령의 인자)가 아니라 맨 앞에 넣는다
  require('node:module')._load(bin, null, true); // 실행 파일을 주 모듈로 로드(require.main === module 검사를 그대로 통과)
}

/**
 * 도구 테스트 픽스처가 임시 프로젝트 기록에 직접 선언하는 표준 퍼블 종류(계약 §2-1 — 테스트 퍼블 폴더는 `<프로젝트>/front`·`<프로젝트>/admin`):
 * front = 퍼블 폴더 `front`(접두어 SVC-MO·HVM-MO·SVC-WB·AA-BB), admin = `admin`(HVM-BO·SVC-BO). 기록에 없는 접두어는 관문이 중단시킨다(자동 추가 없음).
 */
const TEST_PUBLISH = {
  front: { dir: 'front', prefixes: ['SVC-MO', 'HVM-MO', 'SVC-WB', 'AA-BB'] },
  admin: { dir: 'admin', prefixes: ['HVM-BO', 'SVC-BO'] }
};

module.exports = { EXPECT, record, initProject, startWork, releaseDead, runBinWithExpect, TEST_PUBLISH };
