#!/usr/bin/env node
'use strict';

// build()가 동기라 headless 검사는 자식 프로세스로 돌린다: node headless-run.js <review.html> <pages.json>
const fs = require('node:fs');
const { runHeadless } = require('./headless');

// 결과 JSON(미실행·fatal·검사 결과 포함)을 냈으면 종료 코드 0, 실행 자체가 무너지면 1(build가 ⓓ로 분류한다).
runHeadless(process.argv[2], JSON.parse(fs.readFileSync(process.argv[3], 'utf8')))
  .then((result) => process.stdout.write(JSON.stringify(result) + '\n'))
  .catch((err) => {
    process.stderr.write(`headless 실행 오류: ${err && err.stack ? err.stack : err}\n`);
    process.exitCode = 1;
  });
