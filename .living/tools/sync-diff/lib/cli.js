'use strict';

const { SyncDiffError, DEFAULT_TIMEOUT_MS } = require('./child');
const { status } = require('./status');
const { diff, CLASSES } = require('./diff');
const scopeLib = require('./scope');
const render = require('./render');

const USAGE = `sync-diff — 동기화 현황·드리프트 대조 (읽기 전용, 계약 §3-1·§4B-5)

사용법:
  sync-diff status --binding <dir> [--scope <prefix,…>] [--format md|json] [--timeout <ms>]
  sync-diff diff   --binding <dir> [--room2 <spec.html | .desc.md 폴더>] [--room3 <퍼블 폴더>]
                   [--scope <prefix,…>] [--format md|json] [--timeout <ms>]

종료 코드: status 0(막힘 여부와 무관) / diff 드리프트 없음 0·있음 1 / 오류 2(무결성 실패·판정 불가·인자 오류)
`;

const FLAGS = { '--binding': 'binding', '--scope': 'scope', '--format': 'format', '--timeout': 'timeout', '--room2': 'room2', '--room3': 'room3' };

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '-h' || token === '--help') options.help = true;
    else if (FLAGS[token]) {
      if (argv[i + 1] === undefined) throw new SyncDiffError(`인자 오류: ${token}에 값이 없다.`);
      options[FLAGS[token]] = argv[i + 1];
      i += 1;
    } else if (token.startsWith('--')) throw new SyncDiffError(`인자 오류: 알 수 없는 옵션 ${token}`);
    else positional.push(token);
  }
  return { positional, options };
}

/** 결과를 `{code, stdout, stderr}`로 돌려준다 — 예외는 종료 2 + stderr(`오류:`), stdout은 비운다. */
function run(argv, hooks = {}) {
  try {
    const { positional, options } = parseArgs(argv);
    const command = positional[0];
    if (options.help || !command) return { code: options.help ? 0 : 2, stdout: USAGE, stderr: '' };
    if (!['status', 'diff'].includes(command)) throw new SyncDiffError(`인자 오류: 알 수 없는 명령 ${command}`);
    if (positional.length > 1) throw new SyncDiffError(`인자 오류: 위치 인자 ${positional.slice(1).join(' ')}는 쓰지 않는다.`);
    if (!options.binding) throw new SyncDiffError('인자 오류: --binding <dir>이 필요하다.');
    const format = options.format || 'md';
    if (!['md', 'json'].includes(format)) throw new SyncDiffError(`인자 오류: --format ${format} (md|json)`);
    let timeout = DEFAULT_TIMEOUT_MS;
    if (options.timeout !== undefined) {
      timeout = Number(options.timeout);
      if (!Number.isInteger(timeout) || timeout < 1) throw new SyncDiffError(`인자 오류: --timeout은 1 이상의 정수(ms)다(받은 값: ${options.timeout}).`);
    }
    const context = { hooks, timeout };
    const scope = options.scope !== undefined ? scopeLib.parseScopeArg(options.scope) : null;

    if (command === 'status') {
      if (options.room2 || options.room3) throw new SyncDiffError('인자 오류: status는 --room2·--room3을 받지 않는다.');
      const result = status(context, { binding: options.binding, scope });
      return { code: 0, stdout: format === 'json' ? render.statusJson(result) : render.statusMarkdown(result), stderr: '' };
    }
    const result = diff(context, { binding: options.binding, room2: options.room2, room3: options.room3, scope });
    return { code: result.ok ? 0 : 1, stdout: format === 'json' ? render.diffJson(result) : render.diffMarkdown(result, CLASSES), stderr: '' };
  } catch (err) {
    if (err instanceof SyncDiffError) return { code: 2, stdout: '', stderr: `오류: ${err.message}\n` };
    return { code: 2, stdout: '', stderr: `오류: 예상하지 못한 실패 — ${err && err.message}\n` };
  }
}

module.exports = { run, parseArgs };
