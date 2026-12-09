'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const testpoint = require('./testpoint');

/**
 * 사람에게 사유를 보여 주고 끝내는 오류. code: 1 = 거부(입력·상태가 조건에 맞지 않음, 파일은 그대로),
 * 2 = 중단·재시도(실행 오류·바인딩 무결성 실패·검증 중 입력 변경·잠금 — §4B-5 판정표 "중단").
 */
class SubstError extends Error {
  constructor(message, code = 1, details = null) {
    super(message);
    this.name = 'SubstError';
    this.code = code;
    this.details = details;
  }
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function fileHash(file) {
  return sha256(fs.readFileSync(file));
}

/** 겹치지 않는 출현 횟수(문자열 그대로 — 정규식 아님). */
function countOf(text, fragment) {
  if (!fragment) return 0;
  let n = 0;
  let at = text.indexOf(fragment);
  while (at !== -1) {
    n += 1;
    at = text.indexOf(fragment, at + fragment.length);
  }
  return n;
}

function readJson(file, label) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new SubstError(`${label}을 읽지 못했다: ${file} — ${err.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new SubstError(`${label}이 JSON이 아니다: ${file} — ${err.message}`);
  }
}

const TMP_MARK = '.sync-tmp-';

/** 같은 폴더의 임시 파일 이름(대상 파일 교체·plan.json 저장 공통). */
function tmpNameFor(file) {
  return path.join(path.dirname(file), `.${path.basename(file)}${TMP_MARK}${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
}

/** 이전 실행이 남긴 그 파일의 임시 파일을 지운다(프로세스 종료로 rename 전에 끝난 경우). */
function removeStaleTmp(file) {
  const dir = path.dirname(file);
  const prefix = `.${path.basename(file)}${TMP_MARK}`;
  if (!fs.existsSync(dir)) return [];
  const removed = [];
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith(prefix)) {
      fs.rmSync(path.join(dir, name), { force: true });
      removed.push(name);
    }
  }
  return removed;
}

/**
 * 같은 폴더 임시 파일에 쓰고 rename으로 교체한다 — 대상 파일은 항상 이전 내용 또는 새 내용이다(프로세스 종료 기준,
 * 전원 차단 fsync 수준은 범위 밖). `mode`가 있으면 임시 파일에 적용한다(원본 파일 모드 유지).
 * `inject`(테스트): 임시 파일에 일부만 쓰고 오류를 던진다.
 */
function writeFileAtomic(file, data, { mode, inject, point } = {}) {
  const tmp = tmpNameFor(file);
  try {
    if (inject) {
      fs.writeFileSync(tmp, Buffer.from(data).subarray(0, 25));
      throw new Error('주입된 쓰기 실패(일부만 씀)');
    }
    fs.writeFileSync(tmp, data);
    if (mode !== undefined) fs.chmodSync(tmp, mode);
    if (point) testpoint.hit(point);
    fs.renameSync(tmp, file);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** a가 b 안(또는 같은 경로)인가 — 둘 다 절대 경로. */
function isInside(a, b) {
  const rel = path.relative(b, a);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** 존재하는 가장 가까운 조상까지 realpath로 풀어 심볼릭 링크 탈출을 막는다. */
function realish(p) {
  let cur = path.resolve(p);
  const tail = [];
  while (!fs.existsSync(cur)) {
    tail.unshift(path.basename(cur));
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return path.join(fs.realpathSync(cur), ...tail);
}

function nowIso() {
  return new Date().toISOString();
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

module.exports = { SubstError, sha256, fileHash, countOf, readJson, writeFileAtomic, removeStaleTmp, TMP_MARK, isInside, realish, nowIso, sleepSync };
