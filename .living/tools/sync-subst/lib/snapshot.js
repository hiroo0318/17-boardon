'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { SubstError, fileHash, isInside, TMP_MARK } = require('./util');
const child = require('./child');

/**
 * 입력 스냅숏(계약 §4B-5 "치환 안전성 보강"): 검증 입력 전체의 경로 목록과 해시 + 바인딩 무결성·revision·hash.
 * - 채널(section 3): 채널 폴더 전체(페이지·spec/·resources/ — 추가·삭제 포함)
 * - 흐름 A 기획서(section 2): 그 파일
 * - 흐름 B `.desc.md`(section 2): 그 폴더 전체
 * 실제 경로로 범위를 확인한다(입력 밖을 가리키는 심볼릭 링크는 중단). `.sync-backup`·`binding/`·우리 임시 파일은 뺀다.
 * 경로 키는 프로젝트 폴더 기준.
 */
function take(loc, fixed) {
  const binding = child.bindingState(loc.bindingDir);
  const files = inputFiles(loc.projectRoot, fixed.input.path, {
    skip: (real, name) => name === '.sync-backup' || isInside(real, loc.bindingDir) || isInside(real, loc.backupRoot),
    escape: (rel, real) => new SubstError(`중단 — 검증 입력 안의 ${rel}가 입력 밖(${real})을 가리킨다.`, 2)
  });
  return { files, binding };
}

/**
 * 입력 하나(파일 또는 폴더)의 파일 목록과 해시 — 프로젝트 폴더 기준 경로 키(공용: 작업 체크포인트 스냅숏도 이 함수를 쓴다).
 * 실제 경로로 범위를 확인한다(입력 밖을 가리키는 링크는 `escape(rel, real)`이 만든 오류로 중단). 우리 임시 파일(TMP_MARK)은 언제나 뺀다.
 * options.skip(real, name)이 참이면 그 항목(폴더면 아래 전체)을 뺀다.
 */
function inputFiles(projectRoot, rel, options = {}) {
  const skip = options.skip || (() => false);
  const escape = options.escape || ((r, real) => new SubstError(`중단 — 입력 안의 ${r}가 입력 밖(${real})을 가리킨다.`, 2));
  const files = {};
  const root = path.join(projectRoot, rel);
  const realRoot = fs.realpathSync(root);
  const add = (abs) => {
    const real = fs.realpathSync(abs);
    if (!isInside(real, realRoot)) throw escape(path.relative(projectRoot, abs), real);
    files[path.relative(projectRoot, abs)] = fileHash(real);
  };
  if (fs.statSync(realRoot).isFile()) {
    add(root);
  } else {
    const walk = (dir) => {
      for (const d of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const abs = path.join(dir, d.name);
        if (d.name.includes(TMP_MARK)) continue;
        const real = fs.realpathSync(abs);
        if (skip(real, d.name)) continue;
        if (fs.statSync(real).isDirectory()) {
          if (!isInside(real, realRoot)) throw escape(path.relative(projectRoot, abs), real);
          walk(abs);
        } else add(abs);
      }
    };
    walk(root);
  }
  return files;
}

/** 두 스냅숏의 차이(문장 목록 — 비어 있으면 같다). */
function differences(a, b) {
  const out = [];
  if (a.binding.revision !== b.binding.revision || a.binding.hash !== b.binding.hash) {
    out.push(`바인딩 revision·hash(${a.binding.revision} → ${b.binding.revision})`);
  }
  for (const f of Object.keys(a.files)) {
    if (!(f in b.files)) out.push(`삭제 ${f}`);
    else if (a.files[f] !== b.files[f]) out.push(`변경 ${f}`);
  }
  for (const f of Object.keys(b.files)) if (!(f in a.files)) out.push(`추가 ${f}`);
  return out;
}

/** prepare 스냅숏에서 치환 파일만 치환본 해시로 바꾼 기대값(judge 기준). */
function expectedAfterApply(plan) {
  const files = { ...plan.baseline.snapshot.files };
  for (const [rel, rec] of Object.entries(plan.files)) if (rec.substituted) files[rel] = rec.substituted;
  return { files, binding: plan.baseline.snapshot.binding };
}

module.exports = { take, inputFiles, differences, expectedAfterApply };
