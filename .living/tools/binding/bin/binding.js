#!/usr/bin/env node
'use strict';

const { BindingError, resolvePaths } = require('../lib/util');
// 공통 관문(계약 §3-4-3): 파일을 바꾸는 명령은 모두 이 함수를 거친다 — 통합 명령 `living`도 이 실행 파일을 부른다
const gate = require('../../living/lib/gate');

const COMMANDS = {
  init: require('../lib/commands/init'),
  plan: require('../lib/commands/plan'),
  commit: require('../lib/commands/commit'),
  apply: require('../lib/commands/apply'),
  cancel: require('../lib/commands/cancel'),
  verify: require('../lib/commands/verify'),
  pending: require('../lib/commands/pending'),
  recover: require('../lib/commands/recover')
};

const FLAGS = {
  '--dir': 'dir',
  '--room': 'room',
  '--format': 'format',
  '--ids': 'ids',
  '--check': 'check',
  '--queue-item': 'queueItem',
  '--channel': 'channel',
  '--compensates': 'compensates',
  '--version': 'version',
  '--operation': 'operation',
  '--confirm': 'confirm',
  '--confirmed-by': 'confirmedBy',
  '--confirm-note': 'confirmNote',
  '--scope': 'scope'
};

const USAGE = `binding — 바인딩 로그 CLI (계약 §4-7)

사용법: node tools/binding/bin/binding.js <명령> [인자] [--dir binding]

  init                                   binding/ 초기화 (빈 로그, revision:0 레지스트리, 빈 pending/)
  plan <events.json> [--queue-item ID] [--channel AA-BB] [--compensates <operationId>]
                                         작업 manifest를 planned로 생성하고 operationId 출력.
                                         모든 작업은 최소 한 섹션의 apply를 사전 정의해야 한다.
                                         --compensates는 부분 성공한 작업을 되돌리는 보상 manifest
  commit <operationId>                   번호 확정·변경 이벤트 append·레지스트리 재생성, resolvedIds 출력
  apply <operationId> --check {room}=<cmd> [--check {room}=<cmd>]
        [--confirm {room}=<eventId,…> … --confirmed-by <이름> [--confirm-note <문장>]]
                                         섹션별로 검증기를 돌려 통과한 섹션의 apply만 기록.
                                         모든 섹션이 통과하면 manifest 삭제, 아니면 비0 종료.
                                         수동 확인 유형(relabel screen/state/overlay, change 전부)의 원본은
                                         --confirm에 전부 나열해야 그 섹션을 진행한다(없으면 pending).
                                         --confirm은 사용자 확인을 받았다는 선언이지 증명이 아니다
  cancel <operationId> [--version {room}=<versionId> …]
                                         planned면 manifest 삭제. 변경이 로그에 있고 아직 어느 섹션에도
                                         반영되지 않았으면 철회 보상 manifest를 자동 생성(로그에 쓰지 않음,
                                         이후 commit → 소스 원복 → apply --check). 섹션별 새 버전 필수.
                                         어느 섹션이든 반영된 뒤에는 거부. 보상 manifest는 planned일 때만 취소
  verify                                 빌드·버전 확정용: 로그·레지스트리 검증, pending 잔존 시 실패
  verify --room 2|3 --ids ids.json       빌드용 산출물 검증: 위 검증 + 식별자 4분류(apply된 이벤트만 대상)
  verify --room 2|3 --ids ids.json --operation <operationId>
                                         apply용(섹션별 검증기가 호출): 그 작업 manifest 확인 +
                                         식별자 4분류(현재 작업의 issue는 존재·delete는 부재). pending은 경고
         … [--scope <prefix,…>]          두 산출물 검증 형태에 채널 범위(아래). 다채널 레지스트리면 필수
  pending --room 2|3 [--format md|json]  동기화 대기 목록
         … [--scope <prefix,…>]          그 접두어 화면의 항목만(revision 동일, 결과에 scope)
  recover                                pending/을 훑어 phase별로 처리

채널 범위 --scope <prefix,…> (계약 §4-3·§4-7-8): 화면 ID 접두어(예: HVM-MO) 콤마 목록.
  - 전역 verify(인자 없음)는 범위와 무관. --scope는 --ids(산출물 검증)와 pending에서만 쓴다.
  - 레지스트리 접두어가 둘 이상이면 산출물 검증에 --scope 필수(하나면 생략 가능).
  - 범위가 있으면 ① 산출물 식별자는 범위 안이어야 하고 ②~④는 범위 안 화면의 이벤트만 본다.
    apply용에서 현재 작업 이벤트가 범위 밖이면 실패. 레지스트리에 화면이 없는 접두어는 실패.
  - 정책: 다른 채널의 반영 대기는 허용, 진행 중 작업(pending manifest)은 전역으로 빌드 차단.
`;

/** `--check`·`--version`·`--confirm`은 섹션마다 반복해 줄 수 있다(§4-7-8). 나머지 옵션은 마지막 값이 이긴다. */
const REPEATABLE = new Set(['check', 'version', 'confirm']);
function setOption(options, key, value) {
  if (!REPEATABLE.has(key)) {
    options[key] = value;
    return;
  }
  if (options[key] === undefined) options[key] = [];
  options[key].push(value);
}

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (FLAGS[token]) {
      setOption(options, FLAGS[token], argv[i + 1]);
      i += 1;
    } else if (token.startsWith('--') && token.includes('=') && !FLAGS[token.slice(0, token.indexOf('='))]) {
      throw new BindingError(`알 수 없는 옵션: ${token.slice(0, token.indexOf('='))}`);
    } else if (token.startsWith('--') && token.includes('=')) {
      const flag = token.slice(0, token.indexOf('='));
      setOption(options, FLAGS[flag], token.slice(token.indexOf('=') + 1));
    } else if (token === '-h' || token === '--help') {
      options.help = true;
    } else if (token.startsWith('--')) {
      throw new BindingError(`알 수 없는 옵션: ${token}`);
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
  if (!command || options.help || !COMMANDS[command]) {
    process.stdout.write(USAGE);
    return command && !COMMANDS[command] ? 1 : 0;
  }

  const paths = resolvePaths(options.dir);
  gate.enterOrExit({
    tool: 'binding',
    command,
    paths: { dir: paths.dir, file: command === 'plan' ? positional[1] : undefined, ids: options.ids },
    args: { operationId: ['commit', 'apply', 'cancel'].includes(command) ? positional[1] : undefined, channel: command === 'plan' ? options.channel : undefined },
    expect: common.expect,
    work: common.work
  });
  if (command === 'plan') options.file = positional[1];
  if (['commit', 'apply', 'cancel'].includes(command)) options.operationId = positional[1];

  const result = COMMANDS[command].run(paths, options);

  if (result && Array.isArray(result.warnings)) {
    for (const warning of result.warnings) process.stderr.write(`경고: ${warning}\n`);
  }
  if (result && result.__text !== undefined) {
    process.stdout.write(result.__text);
  } else {
    const body = { ...result };
    delete body.warnings;
    process.stdout.write(JSON.stringify(body, null, 2) + '\n');
  }

  if (command === 'verify' && result.ok === false) {
    process.stderr.write('검증 실패:\n' + result.failures.map((f) => `- ${f}`).join('\n') + '\n');
    return 1;
  }
  if (command === 'apply' && result.ok === false && result.reason === 'compensation_race') {
    process.stderr.write(
      `보상 경합 패배: 보상 \`${result.refusedBy}\`가 먼저 확정됨 — 검증 실패가 아닙니다.\n` +
        `이 작업은 그대로 두고 보상 작업을 \`binding commit ${result.refusedBy}\` → 소스 원복 → \`binding apply ${result.refusedBy} --check …\`로 끝내세요.\n`
    );
    return 1;
  }
  if (command === 'apply' && result.ok === false) {
    const lines = Object.keys(result.sections)
      .filter((room) => result.sections[room].status !== 'committed')
      .map((room) => {
        const section = result.sections[room];
        const detail = (section.needsConfirm || []).map((e) => {
          const target = e.screenId ? `${e.screenId}/${e.id}` : e.id;
          const change = e.op === 'change' ? ` [${e.changeType}] ${e.description || ''}` : '';
          return `\n    · ${e.eventId}: ${e.op} ${e.kind} ${target}${change} — ${JSON.stringify(e.before)} → ${JSON.stringify(e.after)}`;
        });
        return `- ${room}번 섹션: ${section.reason}${detail.join('')}`;
      });
    process.stderr.write(`apply 미완료 (phase ${result.phase} 유지):\n${lines.join('\n')}\n`);
    return 1;
  }
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  if (err instanceof BindingError) {
    process.stderr.write(`오류: ${err.message}\n`);
    process.exitCode = 1;
  } else if (err instanceof gate.GateError) {
    // 읽기 시점 대조 실패(관문 보강): 도구 잠금은 finally로 이미 풀렸고 쓰기 전에 멈췄다
    process.stdout.write(JSON.stringify({ ok: false, gate: true, error: err.message, code: err.code }, null, 2) + '\n');
    process.stderr.write(`오류: [living 관문] ${err.message}\n`);
    process.exitCode = err.code;
  } else {
    throw err;
  }
}
