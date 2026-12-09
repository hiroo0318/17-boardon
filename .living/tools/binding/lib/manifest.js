'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { BindingError, readJson, writeJsonAtomic } = require('./util');
// 읽기 시점 대조(계약 §3-4-4 관문 보강): manifest를 읽을 때마다 관문 세션의 범위 근거와 대조한다(세션이 없으면 아무것도 하지 않는다)
const { assertScope } = require('../../living/lib/guard');

const PHASES = ['planned', 'registry_committed', 'source_applied', 'apply_committed'];

function manifestPath(paths, operationId) {
  return path.join(paths.pendingDir, `${operationId}.json`);
}

/** exclusive create. 이미 있으면 오류. */
function create(paths, manifest) {
  const file = manifestPath(paths, manifest.operationId);
  const fd = fs.openSync(file, 'wx');
  try {
    fs.writeFileSync(fd, JSON.stringify(manifest, null, 2) + '\n');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return file;
}

function exists(paths, operationId) {
  return fs.existsSync(manifestPath(paths, operationId));
}

function read(paths, operationId) {
  const file = manifestPath(paths, operationId);
  if (!fs.existsSync(file)) {
    throw new BindingError(`작업 manifest가 없습니다: ${file}`);
  }
  const manifest = readJson(file);
  assertScope('manifest', manifest, { id: operationId }); // 대조 키 = 요청한 식별자(관문 세션이 있을 때)
  assertSameId(manifest, operationId, file);
  return manifest;
}

/** 파일 이름의 식별자와 내용의 `operationId`가 같아야 한다 — 관문 세션 유무와 무관(계약 §3-4-4, 2026-10-02). */
function assertSameId(manifest, operationId, file) {
  if (!manifest || String(manifest.operationId) !== String(operationId)) {
    throw new BindingError(`작업 manifest의 식별자가 파일 이름과 다릅니다: ${file} (내용 operationId=${JSON.stringify(manifest && manifest.operationId)}) — 손으로 고친 manifest로 보입니다.`);
  }
}

/** 임시 파일 → flush → atomic rename. */
function write(paths, manifest) {
  writeJsonAtomic(manifestPath(paths, manifest.operationId), manifest);
}

function setPhase(paths, manifest, phase) {
  if (!PHASES.includes(phase)) throw new BindingError(`알 수 없는 phase: ${phase}`);
  manifest.phase = phase;
  write(paths, manifest);
  return manifest;
}

/** manifest에 `apply`가 정의된 섹션 번호 목록(문자열, 오름차순). */
function applyRooms(manifest) {
  const rooms = new Set();
  (manifest.events || []).forEach((e) => {
    if (e.op === 'apply') rooms.add(String(e.actorRoom));
  });
  return [...rooms].sort();
}

/**
 * `applyStatus`를 **로그에서** 다시 계산한다 — manifest의 값은 캐시일 뿐이고 진실은 로그다(§4-7-6).
 * 섹션의 사전 정의된 `apply.eventId`가 전부 로그에 있으면 committed, 아니면 pending.
 */
function deriveApplyStatus(manifest, logEvents) {
  const logIds = new Set((logEvents || []).map((e) => e.eventId));
  const status = {};
  applyRooms(manifest).forEach((room) => {
    const ids = (manifest.events || [])
      .filter((e) => e.op === 'apply' && String(e.actorRoom) === room)
      .map((e) => e.eventId);
    status[room] = ids.every((id) => logIds.has(id)) ? 'committed' : 'pending';
  });
  return status;
}

function setApplyStatus(paths, manifest, status) {
  manifest.applyStatus = status;
  write(paths, manifest);
  return manifest;
}

function remove(paths, operationId) {
  fs.rmSync(manifestPath(paths, operationId), { force: true });
}

/** 이 작업을 보상하는 manifest(있으면). 자기 자신은 제외한다. */
function findCompensation(paths, operationId) {
  return list(paths).find((m) => m.compensates === operationId && m.operationId !== operationId) || null;
}

function list(paths) {
  if (!fs.existsSync(paths.pendingDir)) return [];
  return fs
    .readdirSync(paths.pendingDir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => {
      const file = path.join(paths.pendingDir, name);
      const manifest = readJson(file);
      const id = name.replace(/\.json$/, ''); // 키 = 파일 이름
      assertScope('manifest', manifest, { id });
      assertSameId(manifest, id, file);
      return manifest;
    });
}

module.exports = { PHASES, manifestPath, create, exists, read, write, setPhase, remove, list, findCompensation, applyRooms, deriveApplyStatus, setApplyStatus };
