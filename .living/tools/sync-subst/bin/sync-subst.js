#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
// 공통 관문(계약 §3-4-3): 파일을 바꾸는 명령은 모두 이 함수를 거친다 — 통합 명령 `living`도 이 실행 파일을 부른다
const gate = require('../../living/lib/gate');
const { SubstError } = require('../lib/util');
const cmd = require('../lib/commands');
const child = require('../lib/child');

const USAGE = `sync-subst — 식별자 치환 보조 도구 (계약 §4B-5 "치환 — 실패 시 복구 가능한 치환" · "치환 안전성 보강")

바인딩 로그·레지스트리·pending/을 쓰지 않는다. 쓰는 것은 대상 산출물 파일과 {프로젝트}/.sync-backup/뿐이다.
경로는 프로젝트 폴더(binding/의 실제 경로의 부모) 기준 상대 경로. 모든 명령에 --binding <dir>.
백업·잠금·실행 기록 위치는 {프로젝트}/.sync-backup/으로 고정이다(바꾸는 옵션 없음).

사용법: node tools/sync-subst/bin/sync-subst.js <명령> [인자] --binding <dir>

  snapshot <file…> --diff <대조 결과>       sites.json 뼈대 {binding(대조 시점 revision·hash), diffFileHashes, sites: []}
  capture --out <file> [--timeout <ms>] -- <명령> [인자…]
                                          명령 실행 기록(보조 — 판정 입력이 아니다. 스킬 2단계 대조 결과 보관용)
  prepare <sites.json> --section 2|3 --input <기획서 파일 | .desc.md 폴더 | 퍼블 폴더> [--scope <prefix,…>]
                                          섹션·입력·범위를 고정하고, 무결성·revision·파일 해시·자리 유일성 확인,
                                          치환 전 기준선(검증기·재대조)을 직접 실행해 저장 → 잠금 안에서 예약 판정·등록
  apply <runId>                           파일마다 백업 → 의도 기록 → 임시 파일+rename 교체 → 완료 기록
  check-sites <runId>                     자리마다 확인 | 치환 누락(복원 사유) | 확인 불가(보류 사유)
  judge <runId>                           도구가 고정 입력으로 직접 검증·재대조 → 네 칸 판정(중단|복원|보류|완료)
  resolve <runId>                         보류 해소 — 현재 무결성·재대조·자리·검증기 0건을 직접 확인
  restore <runId>                         의도·치환 기록 파일을 현재 해시로 판정: 원본 그대로 / 치환본 → 원본 / 그 밖 → 충돌 세 벌
  discard <runId>                         쓰기 전 prepared 실행 취소(종료 상태 discarded)
  release <runId> --confirmed-by <이름>    conflict 실행을 사람이 결정한 뒤 해제(종료 상태 released)
  unlock --confirmed-by <이름>             보유자가 죽은 잠금을 사람이 해제(같은 호스트·pid 없음·내용 불변 확인, unlock.log 기록)
  status <runId>                          plan.json 요약(잠금 없이)
  list                                    실행 목록·상태·예약 파일(잠금 없이)

judge·resolve는 판정 입력(--diff·--verify*)을 받지 않는다 — 외부 기록으로 판정하지 않는다.
종료 상태(완료·restored·discarded·released)의 실행에는 변경 명령이 모두 거부된다.
잠금은 자동 회수하지 않는다 — 보유자가 죽은 잠금을 만나면 기다리지 않고 중단하고 unlock을 안내한다.
종료 코드: 0 성공·완료 / 1 거부·복원·보류·충돌 / 2 중단·재시도(실행 오류·무결성 실패·검증 중 입력 변경·잠금).
`;

const FLAGS = {
  '--binding': 'binding', '--diff': 'diff', '--out': 'out', '--timeout': 'timeout',
  '--section': 'section', '--input': 'input', '--scope': 'scope', '--confirmed-by': 'confirmedBy'
};
const KNOWN = ['snapshot', 'capture', 'prepare', 'apply', 'check-sites', 'judge', 'resolve', 'restore', 'discard', 'release', 'status', 'list', 'unlock'];
const JUDGE_INPUTS = ['--diff', '--verify', '--verify-before', '--verify-after'];

function parseArgs(argv) {
  const positional = [];
  const options = {};
  let rest = null;
  const judgeInputs = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') {
      rest = argv.slice(i + 1);
      break;
    }
    if (JUDGE_INPUTS.includes(token.split('=')[0])) judgeInputs.push(token.split('=')[0]);
    if (JUDGE_INPUTS.includes(token) && !FLAGS[token]) {
      i += 1; // 값은 건너뛴다 — 아래에서 명령에 따라 거부
      continue;
    }
    if (FLAGS[token]) {
      options[FLAGS[token]] = argv[i + 1];
      i += 1;
    } else if (token === '--backup-root' || token.startsWith('--backup-root=')) {
      throw new SubstError('인자 오류 — --backup-root는 없어졌다: 백업·잠금·실행 기록 위치는 {프로젝트}/.sync-backup/으로 고정이다(위치가 둘이면 잠금·예약이 서로 보이지 않는다). 이전 버전에서 위치를 바꿔 썼다면 README "전환 안내"를 따른다.');
    } else if (token === '-h' || token === '--help') options.help = true;
    else if (token.startsWith('--')) throw new SubstError(`알 수 없는 옵션: ${token}`);
    else positional.push(token);
  }
  const command = positional[0];
  if (judgeInputs.length && ['judge', 'resolve'].includes(command)) {
    throw new SubstError(`인자 오류 — ${command}는 판정 입력(${judgeInputs.join(', ')})을 받지 않는다. 도구가 prepare 때 고정한 입력으로 검증기·재대조를 직접 실행한다(계약 §4B-5).`);
  }
  const unknown = judgeInputs.filter((f) => !FLAGS[f]);
  if (unknown.length) throw new SubstError(`알 수 없는 옵션: ${unknown.join(', ')}`);
  return { positional, options, rest };
}

function main(rawArgv) {
  const common = gate.extractCommon(rawArgv);
  const { positional, options, rest } = parseArgs(common.argv);
  const [command, ...args] = positional;
  if (!command || options.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (KNOWN.includes(command)) {
    // --input은 프로젝트 폴더(binding/의 실제 경로의 부모) 기준 상대 경로다 — 관문에는 절대 경로로 넘긴다
    let input;
    if (command === 'prepare' && options.input && options.binding && fs.existsSync(options.binding)) {
      input = path.join(path.dirname(fs.realpathSync(options.binding)), options.input);
    }
    gate.enterOrExit({
      tool: 'sync-subst',
      command,
      write: command === 'capture' ? 'out' : undefined,
      paths: { binding: options.binding, out: command === 'capture' ? options.out : undefined, sites: command === 'prepare' ? args[0] : undefined, input, diff: options.diff },
      args: { runId: ['apply', 'judge', 'resolve', 'restore', 'discard', 'release'].includes(command) ? args[0] : undefined, section: options.section },
      expect: common.expect,
      work: common.work
    });
  }
  const needRun = () => {
    if (!args[0]) throw new SubstError(`${command} <runId>`);
    return args[0];
  };
  let result;
  switch (command) {
    case 'snapshot':
      result = cmd.snapshot(options, args);
      break;
    case 'capture': {
      if (!options.out) throw new SubstError('capture에는 --out <file>이 필요하다.');
      if (!rest || !rest.length) throw new SubstError('capture에는 -- 뒤에 실행할 명령이 필요하다.');
      const timeout = options.timeout === undefined ? undefined : Number(options.timeout);
      if (timeout !== undefined && !(Number.isInteger(timeout) && timeout > 0)) throw new SubstError('--timeout은 양의 정수(ms)다.');
      const record = child.capture(rest[0], rest.slice(1), { timeout });
      fs.writeFileSync(options.out, JSON.stringify(record, null, 2) + '\n');
      result = { ok: true, out: options.out, status: record.status, signal: record.signal, timedOut: record.timedOut };
      break;
    }
    case 'prepare':
      if (!args[0]) throw new SubstError('prepare <sites.json> --section 2|3 --input <경로>');
      result = cmd.prepare(args[0], options);
      break;
    case 'apply':
      result = cmd.apply(needRun(), options);
      break;
    case 'check-sites':
      result = cmd.checkSites(needRun(), options);
      break;
    case 'judge':
      result = cmd.judge(needRun(), options);
      break;
    case 'resolve':
      result = cmd.resolve(needRun(), options);
      break;
    case 'restore':
      result = cmd.restore(needRun(), options);
      break;
    case 'discard':
      result = cmd.discard(needRun(), options);
      break;
    case 'release':
      result = cmd.release(needRun(), options);
      break;
    case 'status':
      result = cmd.status(needRun(), options);
      break;
    case 'list':
      result = cmd.list(options);
      break;
    case 'unlock':
      result = cmd.unlock(options);
      break;
    default:
      process.stdout.write(USAGE);
      return 1;
  }
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  // snapshot은 sites.json 뼈대 그대로를 낸다(ok 필드 없음) — 성공이면 0
  return command === 'snapshot' || result.ok ? 0 : 1;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  if (err instanceof SubstError) {
    process.stdout.write(JSON.stringify({ ok: false, error: err.message, code: err.code, ...(err.details || {}) }, null, 2) + '\n');
    process.stderr.write(`오류: ${err.message}\n`);
    process.exitCode = err.code;
  } else if (err instanceof gate.GateError) {
    // 읽기 시점 대조 실패(관문 보강): 치환 잠금은 finally로 이미 풀렸고 쓰기 전에 멈췄다
    process.stdout.write(JSON.stringify({ ok: false, gate: true, error: err.message, code: err.code }, null, 2) + '\n');
    process.stderr.write(`오류: [living 관문] ${err.message}\n`);
    process.exitCode = err.code;
  } else {
    process.stderr.write(`오류: ${err.stack || err.message}\n`);
    process.exitCode = 2;
  }
}
