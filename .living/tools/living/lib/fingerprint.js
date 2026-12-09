'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { inputFiles } = require('../../sync-subst/lib/snapshot');

/**
 * 산출물 지문(계약 §3-4-5 "빌드"): 인계본 폴더의 파일 목록·해시 + 리뷰 문서 해시.
 * 빌드(발행 전 임시 위치에서 — 폴더 이름을 최종 이름 `asName`으로 맞춰 계산)와 조회(발행된 위치에서)가 같은 함수를 쓴다 —
 * 예외 승인 기록의 산출물 지문과 발행된 인계본을 대조해 "발행됨"을 가린다.
 * HANDOFF.md(빌드 ID 줄 포함)가 지문에 들어간다: 빌드 ID는 지문보다 먼저 정해지므로(HANDOFF를 쓰기 전에 만든다) 순환이 없다.
 */
function outputFingerprint(dir, reviewFile, asName = path.basename(dir)) {
  const files = inputFiles(path.dirname(dir), path.basename(dir));
  const named = {};
  for (const f of Object.keys(files)) named[`${asName}${f.slice(path.basename(dir).length)}`] = files[f];
  const review = reviewFile && fs.existsSync(reviewFile) ? crypto.createHash('sha256').update(fs.readFileSync(reviewFile)).digest('hex') : null;
  return `sha256:${crypto.createHash('sha256').update(JSON.stringify({ files: Object.keys(named).sort().map((f) => [f, named[f]]), review })).digest('hex')}`;
}

module.exports = { outputFingerprint };
