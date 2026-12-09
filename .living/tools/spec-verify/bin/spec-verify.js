#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
// 공통 관문(계약 §3-4-3): 파일을 바꾸는 명령은 모두 이 함수를 거친다 — 통합 명령 `living`도 이 실행 파일을 부른다
const gate = require('../../living/lib/gate');
const { loadModel } = require('../lib/parse');
const { check } = require('../lib/checks');
const { extractIds } = require('../lib/ids');
const { verifyWithBinding, readBindingState, compareBindingState } = require('../lib/binding');
const { checkTitles } = require('../lib/title');
const { exportDesc } = require('../lib/export');
const { parseScopeArg, inScopeFn, prefixOf } = require('../lib/scope');

const USAGE = `spec-verify — 기획섹션 기획서 검증기 (계약 §4A-2, §4A-5, §4-8)

사용법: node tools/spec-verify/bin/spec-verify.js <명령> <spec.html> [옵션]

  ids   <spec.html>                       식별자 목록을 \`binding verify --ids\` 입력 형식(JSON)으로 출력
  check <spec.html>                       문서 내부 규칙 검사
  check <spec.html> --binding <dir> --operation <operationId>
                    [--room N] [--binding-cli <path>] [--quiet]
                                          apply용: binding verify --ids --operation 호출(4분류),
                                          마커 제목 대조(issue·relabel). binding apply --check에 넘기는 형태
  check <spec.html> --binding <dir> [--room N] [--binding-cli <path>] [--quiet]
                                          빌드용: binding verify --ids 호출(pending 잔존 시 실패),
                                          apply된 마커의 제목 대조. 결과 JSON의 mode는 "apply" | "build"
  export <spec.html> [--out <json>]       디스크립션 내보내기(§4B-3 {order, screens}). check를 먼저 돌려
                                          실패하면 내보내지 않는다. --out이 없으면 표준 출력.
                                          pub-build --desc 입력

  check … --binding <dir> [--scope <prefix,…>]
                                          퍼블 범위(§4-3·§4-7-8): 화면 ID 접두어 콤마 목록을 binding verify --scope로
                                          넘기고 제목 대조도 범위 안 화면으로 제한한다. 공용 바인딩에 접두어가 둘 이상이면
                                          필요(없으면 binding이 "--scope 필요"로 실패). --binding과 함께만 쓴다
  check <spec.html> [--binding …] --prefixes <prefix,…>
                                          설정된 접두어(계약 §2-1, 2026-10-23): 프로젝트 기록(.living/project.json)의 Front·Admin
                                          접두어 전부. 기획서 화면의 접두어가 이 목록에 없으면 실패(어느 퍼블 종류에도 귀속되지 않은 화면).
                                          --binding 없이도 쓴다(관문 체크포인트는 늘 넘긴다)

종료 코드: 통과 0, 실패 1. 경고는 종료 코드에 영향을 주지 않는다.
`;

const FLAGS = { '--binding': 'binding', '--room': 'room', '--binding-cli': 'bindingCli', '--operation': 'operation', '--out': 'out', '--scope': 'scope', '--prefixes': 'prefixes' };
const COMMANDS = ['ids', 'check', 'export'];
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
  const file = positional[1];

  if (options.help || !command || !COMMANDS.includes(command) || !file) {
    process.stdout.write(USAGE);
    return command && !COMMANDS.includes(command) ? 1 : 0;
  }
  if (options.out !== undefined && command !== 'export') throw new Error('--out은 export에서만 쓴다.');
  // export --out은 쓰기(관문의 변경 검사), 그 밖은 읽기 전용(프로젝트·버전 판별만)
  gate.enterOrExit({
    tool: 'spec-verify',
    command,
    write: command === 'export' && options.out !== undefined ? 'out' : undefined,
    paths: { source: file, binding: options.binding, out: options.out },
    expect: common.expect,
    work: common.work
  });
  if (command === 'export') return runExport(file, options);

  if (command === 'check' && options.operation && !options.binding) {
    throw new Error('--operation은 --binding과 함께 쓴다.');
  }
  const scopeGiven = Object.prototype.hasOwnProperty.call(options, 'scope');
  const scope = scopeGiven ? parseScopeArg(options.scope) : null; // 문법 위반은 인자 오류
  if (scopeGiven && (command !== 'check' || !options.binding)) throw new Error('--scope는 check --binding과 함께 쓴다.');
  const prefixesGiven = Object.prototype.hasOwnProperty.call(options, 'prefixes');
  if (prefixesGiven && command !== 'check') throw new Error('--prefixes는 check에서만 쓴다.');
  let configured = null; // 같은 접두어 문법(오류 문구의 옵션 이름만 바꾼다)
  if (prefixesGiven) {
    try {
      configured = parseScopeArg(options.prefixes);
    } catch (err) {
      throw new Error(err.message.replace(/--scope/g, '--prefixes'));
    }
  }

  const model = loadModel(file);

  if (command === 'ids') {
    process.stdout.write(JSON.stringify(extractIds(model), null, 2) + '\n');
    return 0;
  }

  const result = check(model);
  const failures = result.failures.slice();
  if (configured) {
    // 설정에 없는 접두어(계약 §2-1): 기획서는 프로젝트 하나 — 모든 화면이 Front·Admin 중 하나의 접두어에 귀속돼야 한다
    const set = new Set(configured);
    for (const id of extractIds(model).screens) {
      const p = prefixOf(id);
      if (p && !set.has(p)) failures.push(`화면 ${id}: 접두어 ${p}가 프로젝트 기록의 퍼블 종류(Front/Admin) 접두어 [${configured.join(', ')}]에 없다 — 접두어를 고치거나 \`living kind add <front|admin> --prefixes ${p}\`로 귀속을 정한다.`);
    }
  }

  let bindingState = {};
  if (options.binding) {
    // 바인딩 상태 일관성(§4-8 ①, pub-verify와 같은 규칙): 제목 대조에 쓸 레지스트리·로그를 한 번 읽고
    // binding verify 결과의 revision/hash와 대조한다. 통과한 값만 결과에 싣는다.
    const state = readBindingState(options.binding);
    if (state.failure) failures.push(state.failure);
    const bindingResult = verifyWithBinding(extractIds(model), {
      dir: options.binding,
      room: options.room || 2,
      cli: options.bindingCli,
      operation: options.operation,
      scope
    });
    failures.push(...bindingResult.failures);
    const compared = compareBindingState(state, bindingResult);
    if (compared.failure) failures.push(compared.failure);
    else bindingState = { bindingRevision: compared.revision, bindingHash: compared.hash };
    if (scope) bindingState.scope = scope;
    if ((bindingResult.operation || bindingResult.revision !== undefined) && state.registry && state.events) {
      // 빌드용은 현재 작업 집합이 비어 있어 apply된 마커만 대조한다. 범위가 있으면 범위 안 화면만(§4-8)
      const operationEvents = bindingResult.operation ? bindingResult.operation.events : [];
      failures.push(...checkTitles(model, { dir: options.binding, room: options.room || 2, operationEvents, events: state.events, registry: state.registry, inScope: inScopeFn(scope) }));
    }
  }

  if (!options.quiet) {
    result.warnings.forEach((w) => process.stderr.write(`경고: ${w}\n`));
  }
  process.stdout.write(
    JSON.stringify({ ok: failures.length === 0, file, ...(options.binding ? { mode: options.operation ? 'apply' : 'build' } : {}), ...bindingState, failures, warnings: result.warnings }, null, 2) + '\n'
  );
  if (failures.length) {
    process.stderr.write('검증 실패:\n' + failures.map((f) => `- ${f}`).join('\n') + '\n');
    return 1;
  }
  return 0;
}

/** `export`: 문서 내부 규칙(check)을 먼저 통과해야 내보낸다(§4B-3). 바인딩 옵션은 받지 않는다. */
function runExport(file, options) {
  for (const flag of ['binding', 'operation', 'room', 'bindingCli', 'scope', 'prefixes']) {
    if (options[flag] !== undefined) throw new Error(`export는 --${flag.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}를 받지 않는다.`);
  }
  const model = loadModel(file);
  const result = check(model);
  if (!options.quiet) result.warnings.forEach((w) => process.stderr.write(`경고: ${w}\n`));
  if (result.failures.length) {
    process.stdout.write(JSON.stringify({ ok: false, file, failures: result.failures, warnings: result.warnings }, null, 2) + '\n');
    process.stderr.write('검증 실패 — 내보내지 않았다:\n' + result.failures.map((f) => `- ${f}`).join('\n') + '\n');
    return 1;
  }
  const text = JSON.stringify(exportDesc(model), null, 2) + '\n';
  if (options.out) fs.writeFileSync(options.out, text);
  else process.stdout.write(text);
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`오류: ${err.message}\n`);
  process.exitCode = 1;
}
