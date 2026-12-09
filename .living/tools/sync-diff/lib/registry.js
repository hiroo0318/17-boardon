'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { SyncDiffError } = require('./child');

/** 정규 JSON(§4-7-4): 키 정렬·공백 제거. 바인딩의 정의와 같다(모듈 import 대신 정의를 복제 — 계약이 단일 원본). */
function canonicalJson(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((v) => (canonicalJson(v) === undefined ? 'null' : canonicalJson(v))).join(',') + ']';
  const parts = [];
  for (const key of Object.keys(value).sort()) {
    const encoded = canonicalJson(value[key]);
    if (encoded !== undefined) parts.push(JSON.stringify(key) + ':' + encoded);
  }
  return '{' + parts.join(',') + '}';
}

function bodyHash(registry) {
  const body = { ...registry };
  delete body.hash;
  return 'sha256:' + crypto.createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * `registry.json`을 읽어(쓰지 않는다) 형식·revision·hash·**본문 정규화 hash**를 `verify` 결과와 대조한다(§4B-5 1번).
 * 없음·손상·필드 누락은 "대조 불가", 값이 어긋나면 "읽는 사이 바뀌었다 — 재시도".
 */
function readConsistentRegistry(dir, verified) {
  const file = path.join(dir, 'registry.json');
  let registry;
  try {
    registry = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new SyncDiffError(`대조 불가 — registry.json을 읽지 못했다(${file}): ${err.message}`);
  }
  if (!isObj(registry) || !Number.isInteger(registry.revision) || typeof registry.hash !== 'string' || !isObj(registry.screens)) {
    throw new SyncDiffError('대조 불가 — registry.json의 필드(revision·hash·screens)가 없거나 형식이 틀리다.');
  }
  for (const [screenId, screen] of Object.entries(registry.screens)) {
    if (!isObj(screen)) throw new SyncDiffError(`대조 불가 — registry.json 화면 \`${screenId}\` 형식이 틀리다.`);
    for (const key of ['markers', 'states', 'overlays']) {
      if (screen[key] !== undefined && !isObj(screen[key])) throw new SyncDiffError(`대조 불가 — registry.json 화면 \`${screenId}\`의 ${key} 형식이 틀리다.`);
    }
  }
  if (registry.revision !== verified.revision || registry.hash !== verified.hash || bodyHash(registry) !== verified.hash) {
    throw new SyncDiffError(
      `읽는 사이 바인딩이 바뀌었다 — 재시도(verify revision ${verified.revision}·hash ${verified.hash} / registry.json revision ${registry.revision}·hash ${registry.hash}·본문 hash ${bodyHash(registry)})`
    );
  }
  return registry;
}

module.exports = { canonicalJson, bodyHash, readConsistentRegistry };
