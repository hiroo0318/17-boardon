#!/usr/bin/env node
'use strict';

// 공통 관문(계약 §3-4-3): 파일을 바꾸는 명령은 모두 이 함수를 거친다 — 통합 명령 `living`도 이 실행 파일을 부른다
const gate = require('../../living/lib/gate');
const { loadChannel } = require('../../pub-common/lib/channel');
const { extractIds } = require('../lib/check');
const { checkChannel } = require('../lib/run');

const USAGE = `pub-verify — 퍼블리싱섹션 채널 폴더 검증기 (계약 §4-4, §4-5, §4-8)

사용법: node tools/pub-verify/bin/pub-verify.js <명령> <채널 폴더> [옵션]

  ids   <channel>                         식별자 목록을 \`binding verify --ids\` 입력 형식(JSON)으로 출력
  check <channel>                         구조·map.yml·금지 흔적·경로·로드 순서 검사
  check <channel> --binding <dir> --operation <operationId>
                    [--room N] [--binding-cli <path>] [--quiet]
                                          apply용: binding verify --room 3 --ids --operation 호출(4분류).
                                          binding apply --check 3=에 넘기는 형태
  check <channel> --binding <dir> [--room N] [--binding-cli <path>] [--quiet]
                                          빌드용: binding verify --room 3 --ids 호출(pending 잔존 시 실패).
                                          결과 JSON의 mode는 "apply" | "build"

채널 범위(§4-3·§4-5): spec/structure.yml screenPrefixes가 있으면 --binding 검증에 binding verify --scope <목록>으로
넘긴다(화면 페이지 접두어는 전부 그 목록 안이어야 한다). 없으면 넘기지 않는다 — 공용 binding/에 접두어가 둘 이상이면
binding이 "--scope 필요"로 실패시킨다.

제목 대조는 없다(map.yml에 설명을 쓰지 않는다, §4-8). 결번 재사용은 binding verify의 4분류가 잡는다.
종료 코드: 통과 0, 실패 1. 경고는 종료 코드에 영향을 주지 않는다.
`;

const FLAGS = { '--binding': 'binding', '--room': 'room', '--binding-cli': 'bindingCli', '--operation': 'operation' };
const BOOL_FLAGS = { '--quiet': 'quiet' };

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (FLAGS[token]) {
      options[FLAGS[token]] = argv[i + 1];
      i += 1;
    } else if (BOOL_FLAGS[token]) {
      options[BOOL_FLAGS[token]] = true;
    } else if (token === '-h' || token === '--help') {
      options.help = true;
    } else if (token.startsWith('--')) {
      throw new Error(`알 수 없는 옵션: ${token}`);
    } else {
      positional.push(token);
    }
  }
  return { positional, options };
}

function main(rawArgv) {
  const common = gate.extractCommon(rawArgv);
  const { positional, options } = parseArgs(common.argv);
  const command = positional[0];
  const dir = positional[1];

  if (options.help || !command || !['ids', 'check'].includes(command) || !dir) {
    process.stdout.write(USAGE);
    return command && !['ids', 'check'].includes(command) ? 1 : 0;
  }
  if (command === 'check' && options.operation && !options.binding) {
    throw new Error('--operation은 --binding과 함께 쓴다.');
  }

  // 읽기 전용(프로젝트·버전 판별만)
  gate.enterOrExit({ tool: 'pub-verify', command, paths: { channel: dir, binding: options.binding }, expect: common.expect, work: common.work });

  const model = loadChannel(dir);
  if (command === 'ids') {
    process.stdout.write(JSON.stringify(extractIds(model), null, 2) + '\n');
    return 0;
  }

  const out = checkChannel(model, dir, options);
  if (!options.quiet) out.warnings.forEach((w) => process.stderr.write(`경고: ${w}\n`));
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  if (out.failures.length) {
    process.stderr.write('검증 실패:\n' + out.failures.map((f) => `- ${f}`).join('\n') + '\n');
    return 1;
  }
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`오류: ${err.message}\n`);
  process.exitCode = 1;
}
