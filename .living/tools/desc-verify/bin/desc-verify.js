#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
// 공통 관문(계약 §3-4-3): 파일을 바꾸는 명령은 모두 이 함수를 거친다 — 통합 명령 `living`도 이 실행 파일을 부른다
const gate = require('../../living/lib/gate');
const { loadSnapshot } = require('../lib/parse');
const { check } = require('../lib/checks');
const { extractIds } = require('../lib/ids');
const { exportDesc } = require('../lib/export');
const { verifyWithBinding, readBindingState } = require('../lib/binding');
const { checkTitles } = require('../lib/title');
const { readSnapshot, hashSnapshot } = require('../lib/source');
const { parseScopeArg, inScopeFn } = require('../lib/scope');

const USAGE = `desc-verify — 흐름 B 기획 원본(기획섹션/{page}.desc.md) 검증기 (계약 §4A-6, §4-8)

사용법: node tools/desc-verify/bin/desc-verify.js <명령> <기획섹션 폴더> [옵션]

  ids    <dir>                            식별자 목록을 \`binding verify --ids\` 입력 형식(JSON)으로 출력
  check  <dir>                            .desc.md 문법 검사(front-matter·다섯 절·마커 헤딩·태그)
  check  <dir> --binding <dir> --operation <operationId>
                    [--room N] [--binding-cli <path>] [--quiet]
                                          apply용: binding verify --room 2 --ids --operation 호출(4분류),
                                          마커 제목 대조(issue·relabel). binding apply --check 2=에 넘기는 형태
  check  <dir> --binding <dir> [--room N] [--binding-cli <path>] [--quiet]
                                          빌드용: binding verify --room 2 --ids 호출(pending 잔존 시 실패),
                                          apply된 마커의 제목 대조. 결과 JSON의 mode는 "apply" | "build"
  export <dir> [--out <json>]             §4B-3 내보내기 {order, screens}(Markdown → HTML). check를 먼저 돌려
                                          실패하면 내보내지 않는다. --out이면 표준 출력은 요약 {ok, out, sourceHash}.
                                          pub-build --desc-dir이 부른다

  check  … --binding <dir> [--scope <prefix,…>]
                                          퍼블 범위(§4-3·§4-7-8): 화면 ID 접두어 콤마 목록을 binding verify --scope로
                                          넘기고 제목 대조도 범위 안 화면으로 제한한다. 공용 바인딩에 접두어가 둘 이상이면
                                          필요. --binding과 함께만 쓴다(pub-build는 structure.yml screenPrefixes를 넘긴다)

check·export 결과의 sourceHash = *.desc.md를 파일명 정렬해 각 내용 SHA-256을 이어 붙인 것의 SHA-256.

종료 코드: 통과 0, 실패 1. 경고는 종료 코드에 영향을 주지 않는다.
`;

const COMMANDS = ['ids', 'check', 'export'];
const FLAGS = { '--binding': 'binding', '--room': 'room', '--binding-cli': 'bindingCli', '--operation': 'operation', '--out': 'out', '--scope': 'scope' };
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

/**
 * 바인딩 대조(§4-8): binding verify(4분류) + 마커 제목 대조 + 바인딩 상태 일관성(§4-8 ①) —
 * 제목 대조에 쓴 registry.json·로그를 binding verify 결과의 revision/hash와 대조한다(대조 불가·불일치 구분).
 */
function bindingChecks(model, options) {
  const failures = [];
  const warnings = [];
  const out = { mode: options.operation ? 'apply' : 'build' };
  const state = readBindingState(options.binding);
  if (state.failure) failures.push(state.failure);
  const result = verifyWithBinding(extractIds(model), { dir: options.binding, room: options.room || 2, cli: options.bindingCli, operation: options.operation, scope: options.scopeList });
  if (options.scopeList) out.scope = options.scopeList;
  failures.push(...result.failures);
  warnings.push(...(result.warnings || []));

  const reg = state.registry;
  const missing = [];
  if (!reg) missing.push('레지스트리를 읽지 못함');
  else {
    if (reg.revision === undefined) missing.push('레지스트리 revision 없음');
    if (reg.hash === undefined) missing.push('레지스트리 hash 없음');
  }
  if (result.revision === undefined) missing.push('binding verify 결과 revision 없음');
  if (result.hash === undefined) missing.push('binding verify 결과 hash 없음');
  if (missing.length) {
    failures.push(`[binding] 레지스트리 상태를 대조할 수 없다(${missing.join(', ')}) — 레지스트리 확인·복구 후 재시도(§4-7-4)`);
  } else if (reg.revision !== result.revision || reg.hash !== result.hash) {
    failures.push(`[binding] 검증 중 레지스트리가 바뀌었다(revision ${reg.revision} → ${result.revision}, hash ${reg.hash} → ${result.hash}) — 재시도`);
  } else if (state.events && state.events.length !== reg.revision) {
    failures.push(`[binding] 로그 길이와 revision 불일치(로그 이벤트 ${state.events.length}개 / revision ${reg.revision}) — 읽는 사이 바인딩이 바뀌었다, 재시도`);
  } else {
    out.bindingRevision = result.revision;
    out.bindingHash = result.hash;
  }
  if (result.operation) out.operation = result.operation;
  if (state.registry && state.events) {
    failures.push(...checkTitles(model, {
      events: state.events,
      registry: state.registry,
      room: options.room || 2,
      operationEvents: result.operation ? result.operation.events : [],
      inScope: inScopeFn(options.scopeList) // 범위가 있으면 범위 안 화면만(§4-8)
    }));
  }
  return { failures, warnings, out };
}

/** hooks(테스트 전용, CLI 인자로 노출하지 않는다): { afterSnapshot() } — 원본을 읽은 직후. */
function main(rawArgv, hooks = {}) {
  const common = gate.extractCommon(rawArgv);
  const { positional, options } = parseArgs(common.argv);
  const command = positional[0];
  const dir = positional[1];
  if (options.help || !command || !COMMANDS.includes(command) || !dir) {
    process.stdout.write(USAGE);
    return command && !COMMANDS.includes(command) ? 1 : 0;
  }
  if (options.out !== undefined && command !== 'export') throw new Error('--out은 export에서만 쓴다.');
  if (command === 'export') {
    for (const flag of ['binding', 'operation', 'room', 'bindingCli', 'scope']) {
      if (options[flag] !== undefined) throw new Error(`export는 --${flag.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}를 받지 않는다.`);
    }
  }
  if (command === 'check' && options.operation && !options.binding) throw new Error('--operation은 --binding과 함께 쓴다.');
  if (Object.prototype.hasOwnProperty.call(options, 'scope')) {
    options.scopeList = parseScopeArg(options.scope); // 문법 위반은 인자 오류
    if (command !== 'check' || !options.binding) throw new Error('--scope는 check --binding과 함께 쓴다.');
  }

  // export --out은 쓰기(관문의 변경 검사), 그 밖은 읽기 전용(프로젝트·버전 판별만)
  gate.enterOrExit({
    tool: 'desc-verify',
    command,
    write: command === 'export' && options.out !== undefined ? 'out' : undefined,
    paths: { source: dir, binding: options.binding, out: options.out },
    expect: common.expect,
    work: common.work
  });

  // 원본은 한 번만 읽는다 — 해시·모델·검증·export가 모두 이 스냅샷에서 나온다(디스크를 다시 읽지 않는다)
  const snapshot = readSnapshot(dir);
  if (hooks.afterSnapshot) hooks.afterSnapshot();
  const hash = hashSnapshot(snapshot);
  const model = loadSnapshot(snapshot, dir);
  if (command === 'ids') {
    process.stdout.write(JSON.stringify(extractIds(model), null, 2) + '\n');
    return 0;
  }

  const result = check(model);
  const failures = result.failures.slice();
  const warnings = result.warnings.slice();

  if (command === 'export') {
    if (!options.quiet) warnings.forEach((w) => process.stderr.write(`경고: ${w}\n`));
    let exported = null;
    if (!failures.length) {
      exported = exportDesc(model);
      failures.push(...exported.problems);
    }
    if (failures.length) {
      process.stdout.write(JSON.stringify({ ok: false, dir, sourceHash: hash, failures, warnings }, null, 2) + '\n');
      process.stderr.write('검증 실패 — 내보내지 않았다:\n' + failures.map((f) => `- ${f}`).join('\n') + '\n');
      return 1;
    }
    const text = JSON.stringify(exported.data, null, 2) + '\n';
    if (options.out) {
      // --out이면 내보내기 JSON은 파일로, 표준 출력에는 요약(원본 해시 포함 — pub-build가 check 결과와 대조)
      fs.writeFileSync(options.out, text);
      process.stdout.write(JSON.stringify({ ok: true, dir, out: options.out, sourceHash: hash }, null, 2) + '\n');
    } else {
      if (!options.quiet) process.stderr.write(`sourceHash: ${hash}\n`);
      process.stdout.write(text);
    }
    return 0;
  }

  let extra = {};
  if (options.binding) {
    const b = bindingChecks(model, options);
    failures.push(...b.failures);
    warnings.push(...b.warnings);
    extra = b.out;
  }
  if (!options.quiet) warnings.forEach((w) => process.stderr.write(`경고: ${w}\n`));
  process.stdout.write(JSON.stringify({ ok: failures.length === 0, dir, sourceHash: hash, ...extra, failures, warnings }, null, 2) + '\n');
  if (failures.length) {
    process.stderr.write('검증 실패:\n' + failures.map((f) => `- ${f}`).join('\n') + '\n');
    return 1;
  }
  return 0;
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`오류: ${err.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { main };
