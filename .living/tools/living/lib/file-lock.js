'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

/**
 * 공용 잠금 모듈(계약 §4B-5 "잠금의 위치·게시·해제", §3-4-4). `sync-subst`의 `sync.lock`과 프로젝트 잠금
 * `.living/project.lock`이 같은 구현을 쓴다(복제하지 않는다).
 * - 게시: 내용 {pid, host, nonce, at, command}를 같은 폴더의 임시 파일에 **다 쓴 뒤** `link`로 게시(대상이 있으면 실패 —
 *   배타와 완전성을 함께). 게시 뒤에는 내용을 고치지 않는다. `link`를 쓸 수 없는 폴더면 배타 생성 후 쓰기로
 *   되돌아가지 않고 중단한다.
 * - 해제: 잠금의 nonce가 자기 것일 때만 지운다.
 * - **자동 회수 없음**: 보유자가 같은 호스트에서 죽었으면 기다리지 않고 중단하고 보유자 정보와 unlock 명령을 알린다.
 *   살아 있으면 기다린다. 다른 호스트면 해제하지 않고 알린다(한 머신 한정).
 * - 읽을 수 없는 잠금·보유자가 죽은 보조 잠금({이름}.unlock)은 자동으로 지우지 않고 중단하며 수동 정리 절차를 안내한다.
 *
 * config: { dir, name, tool, unlockCommand, afterUnlock, listHint, makeError(message, code, details), hit(point),
 *           retries(), intervalMs(), linkFailEnv, holdLogEnv, holdName }
 */
const LINK_UNSUPPORTED = new Set(['EPERM', 'ENOTSUP', 'EXDEV', 'ENOSYS', 'EOPNOTSUPP', 'EMLINK', 'EACCES']);

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 잠금 내용 해석 — 필수 필드가 다 있어야 한다. 아니면 null(읽을 수 없는 잠금). */
function parse(raw) {
  try {
    const d = JSON.parse(raw);
    if (d && Number.isInteger(d.pid) && typeof d.host === 'string' && typeof d.nonce === 'string' && d.nonce && typeof d.at === 'string' && typeof d.command === 'string') return d;
  } catch (_) {
    /* 아래 null */
  }
  return null;
}

function read(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { missing: true };
    throw err;
  }
  return { raw, data: parse(raw) };
}

const describe = (d) => `pid ${d.pid} · 호스트 ${d.host} · ${d.at} · ${d.command}`;

function createLock(config) {
  const { dir, name, tool } = config;
  const file = path.join(dir, name);
  const auxFile = path.join(dir, `${name}.unlock`);
  const hit = config.hit || (() => {});
  const fail = config.makeError;
  const retries = config.retries || (() => 200);
  const intervalMs = config.intervalMs || (() => 50);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tmpRe = new RegExp(`^${escaped}(\\.unlock)?\\.tmp-`);

  const holdLog = (event, command) => {
    const log = config.holdLogEnv && process.env[config.holdLogEnv];
    if (log) fs.appendFileSync(log, `${process.hrtime.bigint()} ${event} ${process.pid} ${config.holdName ? `${config.holdName}:` : ''}${command}\n`);
  };

  const manualCleanup = (what, target, raw) =>
    fail(
      `중단 — ${what}: ${target}${raw !== undefined ? ` (내용: ${JSON.stringify(String(raw).slice(0, 300))})` : ''}. 자동으로 지우지 않는다. 수동 정리 절차: ` +
        `① ${tool} 관련 프로세스가 모두 끝났는지 확인한다(예: pgrep -fl ${tool}) ② 정리하는 동안 새 ${tool} 명령을 시작하지 않는다 ` +
        `③ 잠금 파일 내용을 확인하고 손으로 지운다 ④ ${config.listHint}`,
      2
    );

  /** 자기 pid의 남은 임시 잠금 파일만 정리한다(다른 pid의 임시 파일은 건드리지 않는다). */
  const cleanOwnTmp = () => {
    if (!fs.existsSync(dir)) return;
    for (const n of fs.readdirSync(dir)) {
      if (tmpRe.test(n) && n.includes(`.tmp-${process.pid}-`)) fs.rmSync(path.join(dir, n), { force: true });
    }
  };

  /** 임시 파일에 다 쓴 뒤 link로 게시. 게시되면 true, 대상이 이미 있으면 false. link를 쓸 수 없으면 중단. */
  const publish = (target, content) => {
    const tmp = `${target}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmp, JSON.stringify(content) + '\n');
    hit('lock:before-link');
    try {
      const injected = config.linkFailEnv && process.env[config.linkFailEnv];
      if (injected) {
        const err = new Error(`주입된 link 실패(${injected})`);
        err.code = injected;
        throw err;
      }
      fs.linkSync(tmp, target);
    } catch (err) {
      fs.rmSync(tmp, { force: true });
      if (err.code === 'EEXIST') return false;
      if (LINK_UNSUPPORTED.has(err.code)) {
        throw fail(`중단 — 이 폴더에서는 안전한 잠금을 만들 수 없다(link 실패: ${err.code}) — 로컬 디스크에서 실행한다. 배타 생성 후 쓰기 방식으로 되돌아가지 않는다: ${path.dirname(target)}`, 2);
      }
      throw err;
    }
    hit('lock:after-link');
    fs.rmSync(tmp, { force: true });
    return true;
  };

  /** 진행 중이거나 고아인 보조 잠금 확인 — 고아·읽을 수 없음이면 중단(수동 정리). */
  const checkAux = () => {
    const aux = read(auxFile);
    if (aux.missing) return;
    if (!aux.data) throw manualCleanup(`읽을 수 없는 보조 잠금(${name}.unlock)이 있다`, auxFile, aux.raw);
    if (aux.data.host !== os.hostname()) throw manualCleanup(`다른 호스트(${aux.data.host})의 보조 잠금이 있다`, auxFile, aux.raw);
    if (!alive(aux.data.pid)) throw manualCleanup(`보유자가 죽은 보조 잠금(unlock 도중 종료 — ${describe(aux.data)})이 있다`, auxFile, aux.raw);
  };

  function acquire(command) {
    fs.mkdirSync(dir, { recursive: true });
    cleanOwnTmp();
    checkAux();
    const host = os.hostname();
    let waited = false;
    let last = null;
    for (let attempt = 0; attempt <= retries(); attempt += 1) {
      const content = { pid: process.pid, host, nonce: crypto.randomBytes(16).toString('hex'), at: new Date().toISOString(), command };
      if (publish(file, content)) {
        holdLog('in', command);
        hit('lock:acquired');
        let released = false;
        return () => {
          if (released) return;
          released = true;
          holdLog('out', command);
          const now = read(file);
          if (!now.missing && now.data && now.data.nonce === content.nonce) fs.rmSync(file, { force: true });
          else process.stderr.write(`경고: 잠금 ${file}의 nonce가 이 프로세스의 것이 아니다 — 지우지 않았다(${now.missing ? '없음' : now.raw.trim()}).\n`);
        };
      }
      const held = read(file);
      if (held.missing) continue; // 방금 해제됐다 — 곧바로 다시
      if (!held.data) throw manualCleanup('읽을 수 없는 잠금(이전 버전·손상·사람이 만든 파일)이 있다', file, held.raw);
      last = held.data;
      if (held.data.host === host && !alive(held.data.pid)) {
        throw fail(
          `중단 — 보유자가 죽은 잠금이 있다(${describe(held.data)}): ${file}. 자동으로 회수하지 않는다. 그 프로세스가 끝난 것을 확인한 뒤 ` +
            `\`${config.unlockCommand}\`으로 해제하고, ${config.afterUnlock}`,
          2,
          { holder: held.data }
        );
      }
      if (!waited) {
        waited = true;
        hit('lock:waiting'); // 테스트: 보유 중인 잠금을 보고 처음 기다리기 시작한 지점
      }
      if (attempt < retries()) sleepSync(intervalMs());
    }
    const other = last && last.host !== host;
    throw fail(
      `잠금 획득 실패(시간 초과): ${file} — 보유: ${last ? describe(last) : '(알 수 없음)'}. ` +
        (other ? `다른 호스트(${last.host})의 잠금이라 해제하지 않는다 — 그 머신에서 끝났는지 확인한다(한 머신 한정).` : '보유 명령이 끝난 뒤 다시 실행한다.'),
      2
    );
  }

  function withLock(command, fn) {
    const release = acquire(command);
    try {
      return fn();
    } finally {
      release();
    }
  }

  /**
   * 보유자가 죽은 잠금을 사람이 해제한다. 보조 잠금을 link로 잡고 → 같은 호스트·pid 없음 확인 →
   * 처음 읽은 내용과 지금 내용이 같을 때만 지우고 → unlock.log에 남긴다.
   */
  function unlock(confirmedBy) {
    if (typeof confirmedBy !== 'string' || confirmedBy.trim() === '') throw fail('unlock에는 --confirmed-by <이름>이 필요하다 — 보유 프로세스가 끝난 것을 사람이 확인한 뒤 해제한다.', 1);
    fs.mkdirSync(dir, { recursive: true });
    cleanOwnTmp();
    const host = os.hostname();
    const aux = { pid: process.pid, host, nonce: crypto.randomBytes(16).toString('hex'), at: new Date().toISOString(), command: `unlock by ${confirmedBy.trim()}` };
    if (!publish(auxFile, aux)) {
      checkAux(); // 고아·읽을 수 없음이면 수동 정리 안내
      throw fail('unlock 거부 — 다른 unlock이 진행 중이다. 끝난 뒤 다시 확인한다.', 1);
    }
    try {
      const first = read(file);
      if (first.missing) throw fail(`unlock 거부 — 해제할 잠금이 없다: ${file}`, 1);
      if (!first.data) throw manualCleanup('읽을 수 없는 잠금(이전 버전·손상·사람이 만든 파일)이 있다', file, first.raw);
      if (first.data.host !== host) throw fail(`unlock 거부 — 다른 호스트(${first.data.host})의 잠금은 해제하지 않는다(한 머신 한정).`, 1);
      if (alive(first.data.pid)) throw fail(`unlock 거부 — 보유 프로세스가 살아 있다(${describe(first.data)}). 끝나기를 기다린다.`, 1);
      hit('unlock:after-read');
      const now = read(file);
      if (now.missing || now.raw !== first.raw) throw fail('unlock 거부 — 처음 읽은 뒤 잠금 내용이 바뀌었다. 지우지 않았다 — 다시 확인한다.', 1);
      fs.rmSync(file);
      const entry = { at: new Date().toISOString(), by: confirmedBy.trim(), pid: process.pid, host, removed: first.data };
      const log = path.join(dir, 'unlock.log');
      fs.appendFileSync(log, JSON.stringify(entry) + '\n');
      return { ok: true, removed: first.data, by: entry.by, log };
    } finally {
      const now = read(auxFile);
      if (!now.missing && now.data && now.data.nonce === aux.nonce) fs.rmSync(auxFile, { force: true });
    }
  }

  return { file, auxFile, acquire, withLock, unlock };
}

module.exports = { createLock, alive, parse, read, sleepSync };
