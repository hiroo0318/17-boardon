'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { SubstError, sha256, fileHash, countOf, readJson, writeFileAtomic, removeStaleTmp, nowIso } = require('./util');
const { assertScope } = require('../../living/lib/guard');
const planLib = require('./plan');
const child = require('./child');
const snapshot = require('./snapshot');
const lock = require('./lock');
const testpoint = require('./testpoint');

/**
 * 치환 — 실패 시 복구 가능한 치환(계약 §4B-5, "치환 안전성 보강" 2026-09-29).
 * 바인딩 로그·레지스트리·pending/을 쓰지 않는다 — 쓰는 것은 대상 산출물 파일과 `.sync-backup/`뿐이다.
 *
 * 상태: prepared → applying → applied → (judge) 완료 | 보류 | 복원(권고) | 중단 → (restore) restored | conflict →(release) released.
 * prepared는 discard로 discarded. 종료 상태: 완료·restored·discarded·released — 변경 명령을 모두 거부한다.
 */

const fixedOf = (plan) => ({ section: plan.section, input: plan.input, scope: plan.scope || null });

function assertNotTerminal(plan, command) {
  if (planLib.TERMINAL.includes(plan.state)) {
    throw new SubstError(`${command} 거부 — 실행 ${plan.runId}은 종료 상태(${plan.state})다. 기록은 보존된다.`);
  }
}

function hasIntent(plan) {
  return Object.values(plan.files).some((r) => r.writing || r.written);
}

/** 파일별 자리 목록(sites 순서 유지). */
function groupByFile(sites) {
  const map = new Map();
  sites.forEach((s, index) => {
    if (!map.has(s.file)) map.set(s.file, []);
    map.get(s.file).push({ ...s, index });
  });
  return map;
}

/**
 * 한 파일의 치환 시뮬레이션: 원본에서 자리마다 before 정확히 1번·after 0번(자리 유일성),
 * 앞 자리를 치환한 뒤에도 차례가 된 자리의 before가 정확히 1번, 끝나면 모든 after가 정확히 1번.
 */
function simulate(text, sites) {
  const problems = [];
  for (const s of sites) {
    const b = countOf(text, s.before);
    const a = countOf(text, s.after);
    if (b !== 1) problems.push(`sites[${s.index}] ${s.file}: before가 ${b}곳에 있다(정확히 1곳이어야 한다) — ${JSON.stringify(s.before)}`);
    if (a !== 0) problems.push(`sites[${s.index}] ${s.file}: after가 치환 전에 이미 ${a}곳에 있다(0곳이어야 한다) — ${JSON.stringify(s.after)}`);
  }
  if (problems.length) return { text, problems };
  let cur = text;
  for (const s of sites) {
    if (countOf(cur, s.before) !== 1) {
      problems.push(`sites[${s.index}] ${s.file}: 앞 자리를 치환하고 나면 before가 ${countOf(cur, s.before)}곳이다 — 자리 조각이 겹친다`);
      continue;
    }
    cur = cur.replace(s.before, () => s.after);
  }
  for (const s of sites) {
    const a = countOf(cur, s.after);
    if (a !== 1) problems.push(`sites[${s.index}] ${s.file}: 치환 뒤 after가 ${a}곳이 된다 — 자리 조각이 겹친다`);
  }
  return { text: cur, problems };
}

// ---------------------------------------------------------------- snapshot (보조 — sites.json 뼈대)

function snapshotCmd(options, files) {
  const loc = planLib.locate(options);
  if (!options.diff) throw new SubstError('--diff <sync-diff diff 결과>가 필요하다 — binding revision·hash는 대조 시점 값이어야 한다.');
  const diff = child.readDiffRecord(options.diff);
  if (!files.length) throw new SubstError('해시를 기록할 대상 파일(프로젝트 폴더 기준 상대 경로)을 하나 이상 준다.');
  const diffFileHashes = {};
  for (const rel of files) diffFileHashes[rel] = fileHash(planLib.targetPath(loc, rel));
  return { binding: { revision: diff.revision, hash: diff.hash }, diffFileHashes, sites: [] };
}

// ---------------------------------------------------------------- 직접 검증

/**
 * 고정 입력으로 섹션 검증기·재대조를 직접 실행하고, 실행 전후 입력 스냅숏이 같은지 확인한다(다르면 중단 — 재시도).
 * 외부에서 넘긴 검증·대조 기록은 받지 않는다.
 */
function verifyNow(loc, plan, command) {
  const fixed = fixedOf(plan);
  const before = snapshot.take(loc, fixed);
  const verify = child.runVerifier(loc, fixed);
  testpoint.hit(`${command}:during-verify`);
  const diff = child.runDiff(loc, fixed);
  const after = snapshot.take(loc, fixed);
  const changed = snapshot.differences(before, after);
  if (changed.length) throw new SubstError(`중단 — 검증기·재대조 실행 중 입력이 바뀌었다(${changed.join(', ')}) — 재시도한다.`, 2);
  if (diff.revision !== after.binding.revision || diff.hash !== after.binding.hash) {
    throw new SubstError(`중단 — 재대조의 바인딩(revision ${diff.revision})이 스냅숏(${after.binding.revision})과 다르다 — 재시도한다.`, 2);
  }
  return { before, after, verify, diff };
}

// ---------------------------------------------------------------- 1. prepare

function prepare(sitesFile, options) {
  const loc = planLib.locate(options);
  const fixed = planLib.fixedInput(loc, options);
  const doc = readJson(sitesFile, 'sites.json');
  assertScope('sites', doc); // 읽기 시점 대조 — 자리 목록의 섹션·파일이 등록 때와 같아야 한다
  planLib.validateSites(doc, fixed);
  const byFile = groupByFile(doc.sites);
  const files = [...byFile.keys()];
  files.forEach((rel) => planLib.targetPath(loc, rel));

  // ① 무결성·확정 시점 바인딩 ② 대조 시점 파일 해시 ③ 자리 유일성 — 잠금 밖에서 먼저(값싼 거부)
  const s0 = snapshot.take(loc, fixed);
  if (s0.binding.revision !== doc.binding.revision || s0.binding.hash !== doc.binding.hash) {
    throw new SubstError(`prepare 거부 — 대조 뒤 바인딩이 바뀌었다(revision ${doc.binding.revision} → ${s0.binding.revision}). 파일은 그대로다. sync-diff diff부터 다시 한다.`);
  }
  const changed = files.filter((f) => s0.files[f] !== doc.diffFileHashes[f]);
  if (changed.length) throw new SubstError(`prepare 거부 — 대조 뒤 대상 파일이 바뀌었다: ${changed.join(', ')}. 파일은 그대로다. sync-diff diff부터 다시 한다.`);
  const problems = [];
  for (const [rel, sites] of byFile) problems.push(...simulate(fs.readFileSync(path.join(loc.projectRoot, rel), 'utf8'), sites).problems);
  if (problems.length) {
    throw new SubstError('prepare 거부 — 자리가 정확히 한 곳에 매칭되지 않는다(임의로 고르지 않는다 — 자리 조각을 넓히거나 사용자에게 묻는다):\n- ' + problems.join('\n- '));
  }

  // 치환 전 기준선: 도구가 직접 실행(검증기 + 그 섹션만의 재대조), 전후 스냅숏 동일
  const v = verifyNow(loc, { ...fixed, section: fixed.section }, 'prepare');
  if (snapshot.differences(s0, v.before).length) throw new SubstError('중단 — 기준선 실행 직전에 입력이 바뀌었다 — 재시도한다.', 2);

  testpoint.hit('prepare:before-lock');
  return lock.withLock(loc.backupRoot, 'prepare', () => {
    // 잠금 안: 기존 실행 조회 → 겹침 판정 → 새 실행 등록을 한 번에
    for (const run of planLib.listRuns(loc)) {
      if (run.error) throw new SubstError(`prepare 거부 — 실행 ${run.runId}의 기록을 읽지 못해 예약을 판정할 수 없다: ${run.error}`);
      const overlap = planLib.reservedFiles(run.plan).filter((f) => files.includes(f));
      if (overlap.length) {
        throw new SubstError(`prepare 거부 — 실행 ${run.runId}(${run.plan.state})이 파일 ${overlap.join(', ')}을 예약하고 있다. 그 실행을 끝내거나(restore·judge·resolve), 쓰기 전이면 discard, 충돌이면 사람이 정리한 뒤 release한다.`);
      }
    }
    const now = snapshot.take(loc, fixed);
    const moved = snapshot.differences(v.after, now);
    if (moved.length) throw new SubstError(`중단 — 기준선을 만든 뒤 입력이 바뀌었다(${moved.join(', ')}) — 재시도한다.`, 2);

    const runId = planLib.newRunId();
    const dir = planLib.runDir(loc, runId);
    fs.mkdirSync(path.join(dir, 'original'), { recursive: true });
    const fileRecords = {};
    for (const rel of files) {
      const target = path.join(dir, 'original', rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(loc.projectRoot, rel), target);
      fileRecords[rel] = { original: fileHash(target), substituted: null, writing: false, written: false, confirmedOriginal: false };
    }
    const plan = {
      runId,
      seq: 0,
      createdAt: nowIso(),
      projectRoot: loc.projectRoot,
      bindingDir: loc.bindingDir,
      section: fixed.section,
      input: fixed.input,
      scope: fixed.scope,
      binding: doc.binding,
      diffFileHashes: doc.diffFileHashes,
      sites: doc.sites,
      files: fileRecords,
      baseline: { at: nowIso(), verify: { tool: v.verify.tool, ok: v.verify.ok, failures: v.verify.failures }, diff: { revision: v.diff.revision, hash: v.diff.hash, items: v.diff.items }, snapshot: v.after },
      state: 'prepared',
      history: [{ at: nowIso(), step: 'prepare', result: 'prepared' }]
    };
    planLib.savePlan({ file: path.join(dir, 'plan.json'), plan });
    return { ok: true, runId, backup: dir, section: fixed.section, input: fixed.input, scope: fixed.scope, files, sites: doc.sites.length, baselineFailures: v.verify.failures.length, state: 'prepared' };
  });
}

// ---------------------------------------------------------------- 복구 규칙 (restore·apply 실패 공통)

/**
 * 쓰기 의도(writing) 또는 쓰기 완료(written)가 기록되고 원본 복귀가 확인되지 않은 파일을 현재 해시로 판정한다:
 * 원본이면 그대로(복귀 확인), 치환본이면 원본으로 되돌림(임시 파일 + rename), 둘 다 아니면 충돌(conflict/에 세 벌).
 * 쓰기 도중 상태(prepared에 의도만 있음·applying)에서도 동작한다. 파일마다 plan.json에 기록한다.
 */
function recoverFiles(ref, loc) {
  const { plan, dir } = ref;
  const restored = [];
  const alreadyOriginal = [];
  const conflicts = [];
  for (const [rel, rec] of Object.entries(plan.files)) {
    if (!(rec.writing || rec.written) || rec.confirmedOriginal) continue;
    const abs = path.join(loc.projectRoot, rel);
    removeStaleTmp(abs);
    const originalCopy = path.join(dir, 'original', rel);
    if (fileHash(originalCopy) !== rec.original) throw new SubstError(`중단 — 백업 원본의 해시가 plan.json과 다르다: ${originalCopy}`, 2);
    const current = fs.existsSync(abs) ? fileHash(abs) : null;
    if (current === rec.original) {
      alreadyOriginal.push(rel);
    } else if (rec.substituted && current === rec.substituted) {
      const mode = fs.statSync(abs).mode & 0o7777;
      writeFileAtomic(abs, fs.readFileSync(originalCopy), { mode });
      restored.push(rel);
    } else {
      const base = path.join(dir, 'conflict', rel);
      fs.mkdirSync(path.dirname(base), { recursive: true });
      fs.copyFileSync(originalCopy, `${base}.original`);
      const substitutedCopy = path.join(dir, 'substituted', rel);
      if (fs.existsSync(substitutedCopy)) fs.copyFileSync(substitutedCopy, `${base}.substituted`);
      if (current !== null) fs.copyFileSync(abs, `${base}.current`);
      conflicts.push({ file: rel, current, substituted: rec.substituted, original: rec.original, kept: `${base}.{original,substituted,current}` });
      continue;
    }
    rec.writing = false;
    rec.written = false;
    rec.confirmedOriginal = true;
    planLib.savePlan(ref);
  }
  return { restored, alreadyOriginal, conflicts };
}

// ---------------------------------------------------------------- 2. apply

function apply(runId, options) {
  const loc = planLib.locate(options);
  return lock.withLock(loc.backupRoot, 'apply', () => {
    const ref = planLib.loadPlan(loc, runId);
    const { plan } = ref;
    assertNotTerminal(plan, 'apply');
    testpoint.hit('apply:locked');
    if (plan.state !== 'prepared' || hasIntent(plan)) throw new SubstError(`apply 거부 — 상태가 ${plan.state}이다(쓰기 전 prepared에서만).`);
    // 치환 직전 재확인: 바인딩 revision·hash와 대상 파일 해시가 확정 시점과 같아야 한다
    const binding = child.bindingState(loc.bindingDir);
    if (binding.revision !== plan.binding.revision || binding.hash !== plan.binding.hash) {
      throw new SubstError(`apply 거부 — 대조 뒤 바인딩이 바뀌었다(revision ${plan.binding.revision} → ${binding.revision}). 파일은 그대로다. sync-diff diff부터 다시 한다.`);
    }
    const byFile = groupByFile(plan.sites);
    const changed = [...byFile.keys()].filter((f) => fileHash(path.join(loc.projectRoot, f)) !== plan.files[f].original);
    if (changed.length) throw new SubstError(`apply 거부 — 대조 뒤 대상 파일이 바뀌었다: ${changed.join(', ')}. 파일은 그대로다. sync-diff diff부터 다시 한다.`);
    const texts = new Map();
    for (const [rel, sites] of byFile) {
      const sim = simulate(fs.readFileSync(path.join(loc.projectRoot, rel), 'utf8'), sites);
      if (sim.problems.length) throw new SubstError('apply 거부 — 자리 유일성:\n- ' + sim.problems.join('\n- '));
      texts.set(rel, sim.text);
    }

    plan.state = 'applying';
    plan.history.push({ at: nowIso(), step: 'apply', result: 'applying' });
    planLib.savePlan(ref);
    const written = [];
    try {
      for (const [rel, text] of texts) {
        const abs = path.join(loc.projectRoot, rel);
        const rec = plan.files[rel];
        // ① 원본(prepare 때)·치환본 백업 ② 해시와 쓰기 의도 기록 ③ 같은 폴더 임시 파일 → rename ④ 쓰기 완료 기록
        const substitutedCopy = path.join(ref.dir, 'substituted', rel);
        fs.mkdirSync(path.dirname(substitutedCopy), { recursive: true });
        fs.writeFileSync(substitutedCopy, text);
        rec.substituted = sha256(Buffer.from(text));
        rec.writing = true;
        planLib.savePlan(ref);
        testpoint.hit('apply:after-intent');
        writeFileAtomic(abs, text, { mode: fs.statSync(abs).mode & 0o7777, inject: testpoint.failWrite(rel) });
        testpoint.hit('apply:after-rename');
        rec.written = true;
        rec.writing = false;
        planLib.savePlan(ref);
        written.push(rel);
        testpoint.hit('apply:after-file');
      }
    } catch (err) {
      if (!hasIntent(plan)) {
        // 쓰기 의도를 하나도 기록하지 못했다 — 파일은 손대지 않았으므로 쓰기 전 상태로 되돌린다(종료 상태로 만들지 않는다)
        plan.state = 'prepared';
        plan.history.push({ at: nowIso(), step: 'apply', result: 'prepared', error: err.message });
        planLib.savePlan(ref);
        throw new SubstError(`apply 실패 — ${err.message}. 쓴 파일이 없다 — 상태 prepared.`, 1, { state: 'prepared' });
      }
      const r = recoverFiles(ref, loc);
      plan.state = r.conflicts.length ? 'conflict' : 'restored';
      plan.conflicts = r.conflicts;
      plan.history.push({ at: nowIso(), step: 'apply', result: plan.state, error: err.message, restored: r.restored, alreadyOriginal: r.alreadyOriginal });
      planLib.savePlan(ref);
      throw new SubstError(
        `apply 실패 — ${err.message}. 쓰기 의도가 기록된 파일을 판정했다: 되돌림 ${r.restored.join(', ') || '없음'} · 원본 확인 ${r.alreadyOriginal.join(', ') || '없음'}` +
          (r.conflicts.length ? ` · 충돌 ${r.conflicts.map((c) => c.file).join(', ')}(${ref.dir}/conflict/에 세 벌)` : '') + `. 상태 ${plan.state}.`,
        1,
        { state: plan.state, restored: r.restored, alreadyOriginal: r.alreadyOriginal, conflicts: r.conflicts }
      );
    }
    plan.state = 'applied';
    plan.history.push({ at: nowIso(), step: 'apply', result: 'applied', files: written });
    planLib.savePlan(ref);
    return { ok: true, runId, state: 'applied', files: Object.fromEntries(written.map((f) => [f, plan.files[f]])) };
  });
}

// ---------------------------------------------------------------- 5. restore · discard · release

function restore(runId, options) {
  const loc = planLib.locate(options);
  return lock.withLock(loc.backupRoot, 'restore', () => {
    const ref = planLib.loadPlan(loc, runId);
    const { plan } = ref;
    assertNotTerminal(plan, 'restore');
    testpoint.hit('restore:locked');
    if (!planLib.hasUnrecovered(plan)) {
      throw new SubstError(`restore 거부 — 실행 ${runId}(${plan.state})에는 복구할 쓰기 기록이 없다${plan.state === 'prepared' ? ' — 쓰기 전이면 discard를 쓴다' : ''}.`);
    }
    const r = recoverFiles(ref, loc);
    plan.state = r.conflicts.length ? 'conflict' : 'restored';
    plan.conflicts = r.conflicts;
    plan.history.push({ at: nowIso(), step: 'restore', result: plan.state, restored: r.restored, alreadyOriginal: r.alreadyOriginal, conflicts: r.conflicts.map((c) => c.file) });
    planLib.savePlan(ref);
    return { ok: !r.conflicts.length, runId, state: plan.state, restored: r.restored, alreadyOriginal: r.alreadyOriginal, conflicts: r.conflicts };
  });
}

function discard(runId, options) {
  const loc = planLib.locate(options);
  return lock.withLock(loc.backupRoot, 'discard', () => {
    const ref = planLib.loadPlan(loc, runId);
    const { plan } = ref;
    assertNotTerminal(plan, 'discard');
    testpoint.hit('discard:locked');
    if (plan.state !== 'prepared' || hasIntent(plan)) throw new SubstError(`discard 거부 — 상태가 ${plan.state}이다(쓰기 전 prepared에서만).`);
    plan.state = 'discarded';
    plan.history.push({ at: nowIso(), step: 'discard', result: 'discarded' });
    planLib.savePlan(ref);
    return { ok: true, runId, state: 'discarded' };
  });
}

function release(runId, options) {
  const loc = planLib.locate(options);
  const by = options.confirmedBy;
  if (typeof by !== 'string' || by.trim() === '') throw new SubstError('release에는 --confirmed-by <이름>이 필요하다 — 충돌을 사람이 결정한 뒤 해제한다.');
  return lock.withLock(loc.backupRoot, 'release', () => {
    const ref = planLib.loadPlan(loc, runId);
    const { plan } = ref;
    assertNotTerminal(plan, 'release');
    testpoint.hit('release:locked');
    if (plan.state !== 'conflict') throw new SubstError(`release 거부 — 상태가 ${plan.state}이다(conflict에서만).`);
    plan.state = 'released';
    plan.release = { by: by.trim(), at: nowIso() };
    plan.history.push({ at: nowIso(), step: 'release', result: 'released', by: by.trim() });
    planLib.savePlan(ref);
    return { ok: true, runId, state: 'released', release: plan.release, kept: path.join(ref.dir, 'conflict') };
  });
}

// ---------------------------------------------------------------- 3. check-sites

/** 자리마다 확인 / 치환 누락(before가 남음 — 복원 사유) / 확인 불가(after 0곳·여러 곳·파일 없음 — 보류 사유). */
function siteReport(loc, plan) {
  const sites = plan.sites.map((s, index) => {
    const abs = path.join(loc.projectRoot, s.file);
    if (!fs.existsSync(abs)) return { index, file: s.file, from: s.from, to: s.to, status: '확인 불가', reason: '파일이 없다' };
    const text = fs.readFileSync(abs, 'utf8');
    const afterCount = countOf(text, s.after);
    const beforeCount = countOf(text, s.before);
    let status = '확인';
    let reason = null;
    if (beforeCount > 0) {
      status = '치환 누락';
      reason = `이전 값 조각이 ${beforeCount}곳 남음`;
    } else if (afterCount !== 1) {
      status = '확인 불가';
      reason = `기대값 조각이 ${afterCount}곳(정확히 1곳이어야 한다)`;
    }
    return { index, file: s.file, screenId: s.screenId, kind: s.kind, from: s.from, to: s.to, status, reason, afterCount, beforeCount };
  });
  const count = (st) => sites.filter((x) => x.status === st).length;
  return { sites, confirmed: count('확인'), missing: count('치환 누락'), unverifiable: count('확인 불가') };
}

function checkSites(runId, options) {
  const loc = planLib.locate(options);
  const { plan } = planLib.loadPlan(loc, runId);
  const report = siteReport(loc, plan);
  return { ok: report.missing === 0 && report.unverifiable === 0, runId, ...report };
}

// ---------------------------------------------------------------- 4. judge · 7. resolve

function diffReasons(diff, plan) {
  const reasons = [];
  const PRESENT = ['일치', '대기(삭제)', '결번 잔존', '미등록'];
  for (const p of planLib.pairsOf(plan.sites)) {
    const match = (id) => diff.items.filter((i) => i.kind === p.kind && i.id === id && i.screenId === p.screenId);
    const xs = match(p.from).filter((i) => PRESENT.includes(i.class));
    if (xs.length) reasons.push(`재대조: ${p.screenId} ${p.kind} ${p.from}(X)이 섹션 ${p.section} 산출물에 남아 있다(${xs.map((i) => i.class).join(', ')})`);
    const ys = match(p.to);
    if (!ys.length) reasons.push(`재대조: ${p.screenId} ${p.kind} ${p.to}(Y)이 대조 결과에 없다(일치/대기여야 한다)`);
    else if (!ys.every((i) => i.class === '일치' || i.class === '대기')) reasons.push(`재대조: ${p.screenId} ${p.kind} ${p.to}(Y)이 ${ys.map((i) => i.class).join(', ')}이다(일치/대기여야 한다)`);
  }
  return reasons;
}

/** 검증기 실패 줄 다중집합 비교 — 줄 문자열 그대로, 개수 포함. 늘어난 줄 목록. */
function increasedLines(before, after) {
  const count = (list) => list.reduce((m, l) => m.set(l, (m.get(l) || 0) + 1), new Map());
  const b = count(before);
  const out = [];
  for (const [line, n] of count(after)) if (n > (b.get(line) || 0)) out.push(`${line}${n - (b.get(line) || 0) > 1 ? ` (×${n - (b.get(line) || 0)})` : ''}`);
  return out;
}

/**
 * 잠금 밖 검증 → 잠금 안 재확인 → 기록. 시작 시 실행 기록의 seq·해시, 입력 스냅숏(바인딩 포함)을 잡고,
 * 잠금 안에서 셋을 다시 비교해 하나라도 다르면 기록하지 않고 종료 2 "재시도".
 */
function recordUnderLock(loc, runId, start, snapRef, command, write) {
  return lock.withLock(loc.backupRoot, command, () => {
    const ref = planLib.loadPlan(loc, runId);
    if (ref.plan.seq !== start.plan.seq || ref.hash !== start.hash) {
      throw new SubstError(`재시도 — 검증하는 사이 실행 기록이 바뀌었다(seq ${start.plan.seq} → ${ref.plan.seq}, 상태 ${ref.plan.state}). 이전 검증으로 판정하지 않았다(기록 없음).`, 2);
    }
    if (snapRef) {
      const now = snapshot.take(loc, fixedOf(ref.plan));
      const moved = snapshot.differences(snapRef, now);
      if (moved.length) throw new SubstError(`재시도 — 검증한 뒤 입력이 바뀌었다(${moved.join(', ')}). 판정을 기록하지 않았다.`, 2);
    }
    return write(ref);
  });
}

function judge(runId, options) {
  const loc = planLib.locate(options);
  const start = planLib.loadPlan(loc, runId);
  assertNotTerminal(start.plan, 'judge');
  if (!['applied', '중단'].includes(start.plan.state)) throw new SubstError(`judge 거부 — 상태가 ${start.plan.state}이다(applied에서만, 중단 뒤 재판정 가능).`);
  const plan = start.plan;

  let outcome;
  let snapRef = null;
  try {
    // judge는 prepare 스냅숏과 같아야 한다(치환 파일만 치환본 해시) — 다르면 치환 전 기준선과 비교할 수 없다
    const now = snapshot.take(loc, fixedOf(plan));
    const drift = snapshot.differences(snapshot.expectedAfterApply(plan), now);
    if (drift.length) throw new SubstError(`중단 — prepare 뒤 검증 입력이 바뀌었다(${drift.join(', ')}) — 치환 전 기준선과 비교할 수 없다. sync-diff diff(대조)부터 다시 한다.`, 2);
    const v = verifyNow(loc, plan, 'judge');
    if (snapshot.differences(now, v.before).length) throw new SubstError('중단 — 검증 시작 전에 입력이 바뀌었다 — 재시도한다.', 2);
    snapRef = v.after;
    const sites = siteReport(loc, plan);
    const restoreReasons = [
      ...sites.sites.filter((s) => s.status === '치환 누락').map((s) => `자리 sites[${s.index}] ${s.file} ${s.from}→${s.to}: 치환 누락(${s.reason})`),
      ...diffReasons(v.diff, plan),
      ...increasedLines(plan.baseline.verify.failures, v.verify.failures).map((l) => `검증기 실패 줄이 치환 전보다 늘었다: ${l}`)
    ];
    const hold = sites.sites.filter((s) => s.status === '확인 불가').map((s) => `자리 sites[${s.index}] ${s.file}: 확인 불가(${s.reason})`);
    if (restoreReasons.length) outcome = { result: '복원', reasons: restoreReasons, next: `sync-subst restore ${runId}` };
    else if (v.verify.failures.length || hold.length) {
      // 남은 실패는 판정 기준이 아니라 설명이다 — 가림(앞 단계 오류로 뒤 검사 생략)을 추정하지 않는다
      outcome = { result: '보류', reasons: hold.length ? hold : ['치환 후 섹션 검증기 실패가 남았다'], remainingFailures: v.verify.failures, next: `남은 실패를 해소한 뒤 sync-subst resolve ${runId}, 또는 되돌리려면 sync-subst restore ${runId}` };
    } else outcome = { result: '완료', reasons: [], bindingRevision: v.after.binding.revision };
    outcome.verified = { tool: v.verify.tool, failures: v.verify.failures.length, revision: v.after.binding.revision };
  } catch (err) {
    if (!(err instanceof SubstError && err.code === 2)) throw err;
    outcome = { result: '중단', reasons: [err.message] };
  }

  recordUnderLock(loc, runId, start, snapRef, 'judge', (ref) => {
    ref.plan.state = outcome.result;
    ref.plan.judgement = { at: nowIso(), ...outcome };
    ref.plan.history.push({ at: nowIso(), step: 'judge', result: outcome.result, reasons: outcome.reasons });
    planLib.savePlan(ref);
  });
  if (outcome.result === '중단') throw new SubstError(outcome.reasons[0], 2, { result: '중단', state: '중단' });
  return { ok: outcome.result === '완료', runId, ...outcome };
}

/**
 * 보류 해소: ① 현재 바인딩 무결성 ② 새 재대조 ③ 자리(정확히 한 곳) ④ 검증기 실패 0건 — 모두 도구가 직접 확인.
 * prepare 스냅숏과의 동일성은 보지 않는다(넘김 처리로 입력이 바뀐 것이 정상). revision 변경은 실패 사유가 아니다.
 */
function resolve(runId, options) {
  const loc = planLib.locate(options);
  const start = planLib.loadPlan(loc, runId);
  assertNotTerminal(start.plan, 'resolve');
  if (start.plan.state !== '보류') throw new SubstError(`resolve 거부 — 상태가 ${start.plan.state}이다(보류에서만).`);
  const plan = start.plan;

  let outcome;
  let snapRef = null;
  try {
    const v = verifyNow(loc, plan, 'resolve');
    snapRef = v.after;
    const sites = siteReport(loc, plan);
    const restoreReasons = [
      ...sites.sites.filter((s) => s.status === '치환 누락').map((s) => `자리 sites[${s.index}] ${s.file}: 치환 누락(${s.reason})`),
      ...diffReasons(v.diff, plan)
    ];
    const hold = [
      ...sites.sites.filter((s) => s.status === '확인 불가').map((s) => `자리 sites[${s.index}] ${s.file}: 확인 불가(${s.reason})`),
      ...(v.verify.failures.length ? [`섹션 검증기 실패 ${v.verify.failures.length}건이 남았다`] : [])
    ];
    if (restoreReasons.length) outcome = { result: '복원', reasons: restoreReasons, next: `sync-subst restore ${runId}` };
    else if (hold.length) outcome = { result: '보류 유지', reasons: hold, remainingFailures: v.verify.failures };
    else outcome = { result: '완료', reasons: [], bindingRevision: v.after.binding.revision, planRevision: plan.binding.revision };
  } catch (err) {
    if (!(err instanceof SubstError && err.code === 2)) throw err;
    outcome = { result: '중단', reasons: [err.message] };
  }

  const record = recordUnderLock(loc, runId, start, snapRef, 'resolve', (ref) => {
    ref.plan.lastResolve = { at: nowIso(), ...outcome };
    ref.plan.history.push({ at: nowIso(), step: 'resolve', result: outcome.result, reasons: outcome.reasons });
    if (outcome.result === '완료' || outcome.result === '복원') {
      ref.plan.state = outcome.result;
      if (outcome.result === '완료') ref.plan.judgement = { at: nowIso(), result: '완료', via: 'resolve', reasons: [] };
    }
    planLib.savePlan(ref); // 보류 유지·중단이면 상태는 보류 그대로
    return ref.plan.state;
  });
  if (outcome.result === '중단') throw new SubstError(outcome.reasons[0], 2, { result: '중단', state: record });
  return { ok: outcome.result === '완료', runId, state: record, ...outcome };
}

// ---------------------------------------------------------------- 6. status · list

function status(runId, options) {
  const loc = planLib.locate(options);
  const { plan, dir } = planLib.loadPlan(loc, runId);
  return {
    ok: true,
    runId,
    backup: dir,
    seq: plan.seq,
    state: plan.state,
    terminal: planLib.TERMINAL.includes(plan.state),
    section: plan.section,
    input: plan.input,
    scope: plan.scope,
    binding: plan.binding,
    pairs: planLib.pairsOf(plan.sites),
    reserved: planLib.reservedFiles(plan),
    files: plan.files,
    baseline: { failures: plan.baseline.verify.failures, revision: plan.baseline.snapshot.binding.revision },
    judgement: plan.judgement || null,
    lastResolve: plan.lastResolve || null,
    release: plan.release || null,
    conflicts: plan.conflicts || [],
    history: plan.history
  };
}

/** 보유자가 죽은 잠금을 사람이 해제한다(예약은 그대로 — 끊긴 실행은 이어서 restore). */
function unlockCmd(options) {
  const loc = planLib.locate(options);
  return lock.unlock(loc.backupRoot, options.confirmedBy);
}

function list(options) {
  const loc = planLib.locate(options);
  const runs = planLib.listRuns(loc).map((r) => (r.error
    ? { runId: r.runId, state: '읽기 실패', error: r.error }
    : { runId: r.runId, state: r.plan.state, seq: r.plan.seq, section: r.plan.section, pairs: planLib.pairsOf(r.plan.sites), reserved: planLib.reservedFiles(r.plan), updatedAt: r.plan.updatedAt }));
  return { ok: true, backupRoot: loc.backupRoot, runs };
}

module.exports = { snapshot: snapshotCmd, unlock: unlockCmd, prepare, apply, checkSites, judge, restore, discard, release, status, resolve, list, simulate, increasedLines };
