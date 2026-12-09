'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { loadSnapshot } = require('./parse');

/**
 * 원본 읽기의 유일한 지점(§4-8 "`--desc-dir` 사전 검증", 2026-09-28). 폴더의 `*.desc.md`를 파일명 정렬해 **한 번** 읽은
 * 스냅샷 `{ files: [{ name, content(Buffer) }] }` — 해시·파싱·검증·export가 전부 이 스냅샷에서 나오므로
 * 읽는 사이 파일이 바뀌어도 해시와 내용이 어긋나지 않는다.
 */
function readSnapshot(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`기획섹션 폴더가 없다: ${dir}`);
  const names = fs.readdirSync(dir).filter((n) => n.endsWith('.desc.md') && fs.statSync(path.join(dir, n)).isFile()).sort();
  return { files: names.map((name) => ({ name, content: fs.readFileSync(path.join(dir, name)) })) };
}

/** 원본 해시: 각 파일 내용(바이트)의 SHA-256(hex)을 이어 붙인 문자열의 SHA-256. `check`와 `export`가 결과에 싣고 빌드가 대조한다. */
function hashSnapshot(snapshot) {
  const joined = snapshot.files.map((f) => crypto.createHash('sha256').update(f.content).digest('hex')).join('');
  return 'sha256:' + crypto.createHash('sha256').update(joined).digest('hex');
}

/** 편의: 폴더를 한 번 읽어 모델로(테스트·단순 호출용). 해시가 필요하면 readSnapshot을 직접 쓴다. */
function loadDir(dir) {
  return loadSnapshot(readSnapshot(dir), dir);
}

module.exports = { readSnapshot, hashSnapshot, loadDir };
