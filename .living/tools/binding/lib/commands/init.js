'use strict';

const fs = require('node:fs');
const { BindingError } = require('../util');
const registryLib = require('../registry');

/** `binding/`이 없을 때만 초기화한다 (빈 로그, revision:0 레지스트리, 빈 pending/). */
function run(paths) {
  if (fs.existsSync(paths.dir)) {
    throw new BindingError(`이미 존재합니다: ${paths.dir}. init은 없을 때만 실행합니다.`);
  }
  fs.mkdirSync(paths.pendingDir, { recursive: true });
  fs.writeFileSync(paths.logFile, '');
  registryLib.writeRegistry(paths.registryFile, registryLib.emptyRegistry());
  return { dir: paths.dir, revision: 0 };
}

module.exports = { run };
