'use strict';

const path = require('node:path');
const record = require('./record');
const commands = require('./commands');
const lock = require('./lock');
const work = require('./work');
const testpoint = require('./testpoint');
const guard = require('./guard');

const { GateError } = record;

/**
 * 공통 관문(계약 §3-4-3·§3-4-4). **파일을 바꾸는 코드 앞**에서 호출되는 함수다 — 통합 명령 `living`이 부르든
 * 개별 실행 파일(`node tools/*\/bin/*.js`)이 부르든 같은 함수를 거친다. 우회 옵션·환경변수는 없다.
 *
 * 변경 명령(`mode: write`): ① 대상 프로젝트 판별(인자 경로의 실제 경로 — 현재 작업 폴더를 쓰지 않는다)
 *   ② `.living/` 기록·`ready`·`--expect` 호환 ③ 경로 역할(변경 대상은 같은 프로젝트, 읽기 입력은 밖 허용·다른 프로젝트면 경고,
 *   출력 목적지는 어느 프로젝트의 관리 영역도 아님) ④ 관리 영역 안 심볼릭 링크 금지
 *   → 프로젝트 잠금을 짧게 잡고 ②를 다시 확인한 뒤 작업 판정·실행 등록을 남기고 놓는다 → (도구가 자기 잠금 아래에서 작업)
 *   → 끝나면 잠금 안에서 등록을 지운다(`finish`).
 * 읽기 전용 조합: 변경 검사를 생략하고 프로젝트·버전 판별만 해 경고로 알린다.
 */

/** 인자에서 공통 옵션(`--expect <버전>`·`--work <토큰>`)을 떼어 낸다. `--` 뒤(다른 명령의 인자)는 건드리지 않는다. */
function extractCommon(argv) {
  const rest = [];
  const out = { expect: undefined, work: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === '--') {
      rest.push(...argv.slice(i));
      break;
    }
    if (t === '--expect' || t === '--work') {
      out[t.slice(2)] = argv[i + 1];
      i += 1;
    } else if (t.startsWith('--expect=')) out.expect = t.slice('--expect='.length);
    else if (t.startsWith('--work=')) out.work = t.slice('--work='.length);
    else rest.push(t);
  }
  return { argv: rest, ...out };
}

function projectOf(p) {
  const root = record.findProject(p);
  return root;
}

/** 읽기 전용 조합: 프로젝트·버전 판별만, 경고로 알린다(중단하지 않는다). */
function inspect(inv, entry) {
  const warnings = [];
  const value = inv.paths && inv.paths[entry.primary];
  const root = value ? projectOf(path.resolve(String(value))) : null;
  if (!root) {
    if (inv.expect !== undefined) warnings.push(`대상이 하네스 프로젝트(.living/) 안이 아니다 — 버전을 확인하지 못했다(${entry.key}).`);
    return { mode: 'read', root: null, warnings, finish() {} };
  }
  const r = record.readRecord(root);
  if (inv.expect === undefined) warnings.push(`대상이 하네스 프로젝트(${root}) 안인데 --expect <버전>이 없다 — 스킬은 모든 명령에 기대 버전을 넘긴다(읽기 전용 명령이라 계속한다).`);
  if (r.problem) warnings.push(`${r.problem} — 읽기 전용 명령이라 계속한다.`);
  else {
    if (r.record.state !== 'ready') warnings.push(`프로젝트 상태가 ${r.record.state}이다(작업 환경 만들기가 끝나지 않음) — 읽기 전용 명령이라 계속한다.`);
    if (inv.expect !== undefined && !record.compatible(r.record, inv.expect)) {
      warnings.push(`기대 버전 ${inv.expect}이 이 프로젝트의 호환 표(${r.record.compat.expect.join(', ')})에 없다 — 읽기 전용 명령이라 계속한다.`);
    }
  }
  return { mode: 'read', root, warnings, finish() {} };
}

/** 기록·상태·버전 확인(잠금 밖에서 한 번, 잠금 안에서 다시). */
function checkRecord(root, inv) {
  const r = record.readRecord(root);
  if (r.problem) throw new GateError(`중단 — ${r.problem}. 기록은 작업 환경 만들기만 만든다 — 비하네스 프로젝트는 지원하지 않는다.`, 2);
  if (r.record.state !== 'ready') throw new GateError(`중단 — 프로젝트 상태가 ${r.record.state}이다: 작업 환경 만들기가 끝나지 않음 — 재개 또는 복구한 뒤 다시 실행한다(${root}).`, 2);
  if (inv.expect === undefined || inv.expect === null || String(inv.expect) === '') {
    throw new GateError(`중단 — --expect <버전>이 없다. 변경 명령은 호출하는 스킬의 기대 버전을 넘겨야 한다(이 프로젝트의 호환 표: ${r.record.compat.expect.join(', ')}).`, 2);
  }
  if (!record.compatible(r.record, inv.expect)) {
    throw new GateError(`중단 — 기대 버전 ${inv.expect}이 이 프로젝트의 호환 표(${r.record.compat.expect.join(', ')})에 없다. 스킬과 설치된 도구의 버전이 맞지 않는다 — 업그레이드 절차로 맞춘다.`, 2);
  }
  return r.record;
}

/** 경로 p가 어느 하네스 프로젝트의 관리 영역 안인가 — { root, area } 또는 null. */
function managedAreaOf(p) {
  const real = record.realish(p);
  const root = record.findProject(real);
  if (!root) return null;
  const r = record.readRecord(root);
  const areas = r.record ? record.managedAreas(root, r.record) : [{ kind: 'living', path: path.join(root, '.living') }, { kind: 'backup', path: path.join(root, '.sync-backup') }];
  const area = areas.find((a) => record.isInside(real, record.realish(a.path)));
  return area ? { root, area } : null;
}

/**
 * 변경 명령의 검사(잠금 전) — 프로젝트·기록·버전·경로 역할·링크. 반환 { root, record, targets, warnings, scope, extraTargets }.
 */
function check(inv, entry) {
  const roles = commands.rolePaths(inv, entry);
  const warnings = [];
  if (!entry.known) warnings.push(`경로 역할 표에 없는 조합(${entry.key}) — 변경으로 간주한다.`);

  // ① 대상 프로젝트: 변경 대상(없으면 표가 정한 기준 인자)의 실제 경로에서
  const anchors = roles.target.length ? roles.target : roles[entry.projectFrom ? 'output' : 'input'].filter((x) => !entry.projectFrom || x.name === entry.projectFrom);
  if (!anchors.length) throw new GateError(`중단 — 대상 프로젝트를 판별할 경로 인자가 없다(${entry.key}).`, 2);
  const roots = anchors.map((a) => ({ ...a, root: projectOf(a.path) }));
  const missing = roots.filter((a) => !a.root);
  if (missing.length) {
    throw new GateError(`중단 — 하네스 프로젝트를 찾지 못했다: ${missing.map((a) => `${a.name}=${a.path}`).join(', ')}의 상위에 .living/이 없다. 비하네스 프로젝트는 지원하지 않는다(우회 옵션 없음).`, 2);
  }
  const distinct = [...new Set(roots.map((a) => a.root))];
  if (distinct.length > 1) {
    throw new GateError(`중단 — 변경 대상이 서로 다른 프로젝트에 속한다: ${roots.map((a) => `${a.name} → ${a.root}`).join(', ')}. 한 명령의 변경 대상은 모두 같은 프로젝트여야 한다.`, 2);
  }
  const root = distinct[0];

  // ② 기록·상태·버전
  const rec = checkRecord(root, inv);

  // ③ 경로 역할
  for (const input of roles.input) {
    const other = projectOf(input.path);
    if (other && other !== root) warnings.push(`읽기 입력 ${input.name}=${input.path}이 다른 하네스 프로젝트(${other}) 안에 있다.`);
  }
  for (const output of roles.output) {
    const hit = managedAreaOf(output.path);
    if (hit) {
      throw new GateError(
        `중단 — 출력 목적지 ${output.name}=${output.path}(실제 경로 ${record.realish(output.path)})이 ${hit.root === root ? '이 프로젝트' : `다른 프로젝트(${hit.root})`}의 관리 영역(${hit.area.kind}) 안이다. 출력은 관리 영역 밖에 둔다.`,
        2
      );
    }
  }

  // ④ 관리 영역 안 심볼릭 링크 금지
  const links = record.symlinksIn(root, rec);
  if (links.length) throw new GateError(`중단 — 관리 영역 안에 심볼릭 링크가 있다: ${links.slice(0, 10).join(', ')}${links.length > 10 ? ` 외 ${links.length - 10}개` : ''}. 링크를 없앤 뒤 다시 실행한다.`, 2);

  const targets = {};
  for (const t of roles.target) targets[t.name] = record.realish(t.path);
  const ctx = { root, record: rec, targets };
  const scope = commands.scopeOf(inv, entry, ctx);
  const unknown = commands.unknownChannels(scope);
  if (unknown.length) {
    throw new GateError(
      `중단 — 프로젝트 기록에 없는 퍼블 종류·접두어·경로다: ${unknown.join(', ')}. 기획서 경로(plan)·퍼블 폴더·화면 접두어의 Front/Admin 귀속은 .living/project.json에 있어야 한다 — 퍼블 종류·접두어 추가는 \`living kind add <front|admin> --prefixes …\`로 한다.`,
      2
    );
  }
  const unspecified = commands.unspecifiedChannels(scope);
  if (unspecified.length) {
    throw new GateError(
      `중단 — 변경 범위의 퍼블 종류를 특정하지 못했다: ${unspecified.join(', ')}. 잠정 화면 발급에는 \`payload.channel\`·\`--channel\`·manifest의 \`channel\` 중 하나가 필요하다(대상 불명이면 중단한다).`,
      2
    );
  }
  const extraTargets = [];
  if (entry.outputTarget && roles.output.length) {
    const args = inv.args || {};
    const out = record.realish(roles.output[0].path);
    extraTargets.push(entry.outputTarget === 'path' ? `out:${out}` : `out:${out}|${scope.join('+')}|v${args.version || ''}`);
  }
  const basis = commands.basisOf(inv, entry, ctx);
  return { root, record: rec, targets, warnings, scope, extraTargets, basis, bindingDir: targets.dir || targets.binding || path.join(root, rec.binding) };
}

/**
 * 관문 진입. 읽기 전용이면 경고만 담은 세션, 변경이면 검사 → 잠금 안 재확인·판정·실행 등록 → 세션.
 * 세션: { mode, root, warnings, scope, workId, runId, basis, assertScope(), finish() } — finish는 작업이 끝난 뒤(하위 프로세스까지 끝난 뒤) 부른다.
 */
function enter(inv) {
  const entry = commands.lookup(inv);
  if (entry.mode === 'read') return inspect(inv, entry);

  const checked = check(inv, entry);
  testpoint.hit('gate:after-precheck');
  const command = `${entry.key}${inv.args && (inv.args.operationId || inv.args.runId) ? ` ${inv.args.operationId || inv.args.runId}` : ''}`;
  const reg = lock.withProjectLock(checked.root, command, () => {
    // 잠금 안에서 ready·버전·경로·링크·범위·변경 대상·범위 근거를 **다시 계산**한다 — 잠금 밖 값과 같을 때만 등록
    const again = check(inv, entry);
    const before = JSON.stringify([checked.root, checked.scope, checked.extraTargets, checked.basis]);
    const now = JSON.stringify([again.root, again.scope, again.extraTargets, again.basis]);
    if (before !== now) {
      throw new GateError(`중단 — 대기 중 대상이 바뀌었다(범위·변경 대상·범위 근거 입력: ${checked.scope.join(', ') || '없음'} → ${again.scope.join(', ') || '없음'}) — 다시 실행한다. 등록하지 않았다.`, 2);
    }
    return work.registerRun(checked.root, { token: inv.work, scope: checked.scope, targets: checked.extraTargets, command, tokenAllowed: !!entry.token, basis: checked.basis });
  });
  testpoint.hit('gate:registered');

  const basis = checked.basis;
  const cliChannel = commands.cliChannelOf(inv, entry); // 등록 때의 CLI 인자 — 읽기 시점 대조에도 같은 인자를 쓴다
  const fail = (what) => {
    throw new GateError(`중단 — ${what} — 등록 뒤 범위 근거 입력이 바뀌었다. 쓰기 전에 멈췄다 — 다시 실행한다.`, 2);
  };
  let finished = false;
  // 체크포인트 연동(계약 §3-4-5): 빌드·반영이 도구 안의 정해진 지점에서 부른다(도구는 저작 입력을 모르므로 관문 세션이 대조한다)
  const checker = require('./checkpoint').makeChecker({ root: checked.root, record: checked.record, workId: reg.workId, auto: reg.auto });
  return {
    mode: 'write',
    assertCheckpoint: (point, data) => checker.check(point, data),
    checkpointInfo: () => checker.info(),
    recordBuild: (info) => checker.recordBuild(info),
    verifyBuild: (info) => checker.verifyBuild(info),
    recordPublish: (entry) => checker.recordPublish(entry),
    sources: (info) => checker.sources(info),
    recordIncluded: (info) => checker.recordIncluded(info),
    root: checked.root,
    warnings: checked.warnings,
    scope: checked.scope,
    workId: reg.workId,
    runId: reg.runId,
    basis,
    /**
     * 읽기 시점 대조: 도구가 범위 근거 입력을 읽을 때마다 부른다. 등록 때의 범위 결정 부분 해시(내용 일관성 명령은 내용 해시도)와 같아야 하고,
     * 등록 때 없던 manifest가 새로 보이면 그 범위가 등록 범위 안이어야 한다. 다르면 GateError(종료 2) — 도구의 잠금은 finally로 풀린다.
     */
    assertScope(name, content, opts = {}) {
      if (!basis || !basis.kind || !content || typeof content !== 'object') return;
      const requested = opts.id === undefined || opts.id === null ? null : String(opts.id);
      let key;
      let idField = null;
      if (name === 'manifest' && basis.kind === 'manifest') {
        if (requested !== basis.target) return; // 보상 manifest 찾기 등 범위 근거가 아닌 읽기(식별자 불일치는 도구 읽기 함수가 거부한다)
        key = basis.target;
        idField = 'operationId';
      } else if (name === 'manifest' && basis.kind === 'manifests') {
        if (requested === null) fail('manifest를 요청한 식별자 없이 읽었다(대조 키 없음)');
        key = requested; // 키 = 요청한 식별자(파일 이름) — 내용 안의 식별자로 대조 대상을 고르지 않는다
        idField = 'operationId';
      } else if (name === 'manifest-file' && basis.kind === 'manifest-file') key = 'file';
      else if (name === 'sites' && basis.kind === 'sites') key = 'sites';
      else if (name === 'run' && basis.kind === 'run') {
        if (requested !== basis.target) return;
        key = basis.target;
        idField = 'runId';
      } else return;
      if (idField && String(content[idField]) !== key) {
        throw new GateError(`중단 — ${name} ${key}: 읽은 내용의 식별자(${idField}=${JSON.stringify(content[idField])})가 요청한 식별자와 다르다 — 쓰기 전에 멈췄다 — 다시 실행한다.`, 2);
      }
      const recorded = basis.entries[key];
      const kindOf = basis.kind === 'manifest-file' ? 'manifest-file' : basis.kind;
      if (!recorded) {
        const scope = commands.scopeOfContent(kindOf, content, { root: checked.root, record: checked.record, bindingDir: checked.bindingDir, cliChannel });
        const outside = scope.filter((s) => !checked.scope.includes(s));
        if (commands.unspecifiedChannels(scope).length) fail(`${name} ${key || ''}의 변경 범위 퍼블 종류를 특정하지 못했다(${scope.join(', ')})`);
        if (outside.length || commands.unknownChannels(scope).length) fail(`${name} ${key || ''}의 범위 ${scope.join(', ')}가 등록 범위(${checked.scope.join(', ') || '없음'}) 밖이다`);
        return;
      }
      const now = commands.contentEntry(kindOf, content, !!recorded.content, cliChannel);
      if (now.scope !== recorded.scope) fail(`${name} ${key}의 범위 결정 부분(섹션·화면·자리 파일)이 등록 때와 다르다`);
      if (recorded.content && now.content !== recorded.content) fail(`${name} ${key}의 내용이 등록 때와 다르다(동일 범위 내 내용 변경 — 이 명령은 내용 일관성도 대조한다)`);
    },
    finish() {
      if (finished) return;
      finished = true;
      testpoint.hit('gate:before-finish');
      try {
        lock.withProjectLock(checked.root, `${command} (끝)`, () => work.removeRun(checked.root, reg));
      } catch (err) {
        process.stderr.write(`경고: [living] 실행 등록을 지우지 못했다(${reg.workId}/${reg.runId}): ${err.message} — \`living work list\`로 확인한다.\n`);
      }
    }
  };
}

/**
 * 실행 파일용: 관문을 거치고, 중단이면 사유를 내고 프로세스를 끝낸다(종료 코드 2·거부 1). 통과하면 경고를 stderr에 내고
 * 프로세스가 끝날 때(도구 작업과 하위 프로세스가 모두 끝난 뒤) 실행 등록을 지운다.
 */
function enterOrExit(inv) {
  let session;
  try {
    session = enter(inv);
  } catch (err) {
    if (!(err instanceof GateError)) throw err;
    process.stdout.write(JSON.stringify({ ok: false, gate: true, error: err.message, code: err.code, ...(err.details || {}) }, null, 2) + '\n');
    process.stderr.write(`오류: [living 관문] ${err.message}\n`);
    process.exit(err.code);
  }
  for (const w of session.warnings) process.stderr.write(`경고: [living] ${w}\n`);
  if (session.mode === 'write') {
    guard.set(session);
    process.on('exit', () => session.finish());
  }
  return session;
}

module.exports = { extractCommon, enter, enterOrExit, check, inspect, checkRecord, managedAreaOf, GateError };
