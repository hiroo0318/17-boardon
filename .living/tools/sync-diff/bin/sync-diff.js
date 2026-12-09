#!/usr/bin/env node
'use strict';

const { run, parseArgs } = require('../lib/cli');
// 공통 관문(계약 §3-4-3): 이 도구는 읽기 전용이라 변경 검사는 없고 프로젝트·버전 판별만 한다(경고)
const gate = require('../../living/lib/gate');

const common = gate.extractCommon(process.argv.slice(2));
let parsed = null;
try {
  parsed = parseArgs(common.argv);
} catch (_) {
  /* 인자 오류는 run이 보고한다 */
}
if (parsed && ['status', 'diff'].includes(parsed.positional[0]) && parsed.options.binding) {
  gate.enterOrExit({
    tool: 'sync-diff',
    command: parsed.positional[0],
    paths: { binding: parsed.options.binding, room2: parsed.options.room2, room3: parsed.options.room3 },
    expect: common.expect,
    work: common.work
  });
}
const { code, stdout, stderr } = run(common.argv);
if (stdout) process.stdout.write(stdout);
if (stderr) process.stderr.write(stderr);
process.exitCode = code;
