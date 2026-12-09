'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/**
 * 경로 역할 표(계약 §3-4-3 ④): (도구, 하위 명령, 쓰기 옵션) 단위로 각 인자의 역할을 고정한다.
 *   target = 변경 대상·귀속 필수(바인딩·채널·기획 원본·백업) — 모두 같은 프로젝트여야 한다
 *   input  = 읽기 입력 — 프로젝트 밖도 허용(다른 하네스 프로젝트 안이면 경고)
 *   output = 출력 목적지 — 어느 프로젝트의 관리 영역 안이면 거부(그 밖은 허용)
 * `inputs`는 그 명령이 읽는 **입력 집합**(다음 브리프의 스냅숏이 쓴다 — 역할 이름으로 적는다).
 * `token`은 작업 토큰으로 통과하는 명령인지(같은 토큰의 허용 명령 표).
 * `outputTarget`: 'build' = 출력 폴더+범위+버전, 'path' = 출력 경로 자체를 변경 대상으로 등록(같은 경로 동시 쓰기 거부).
 * `content`: 범위 근거 입력의 **내용 일관성**도 대조하는 명령(동일 범위 내 내용 변경 시험 결과 — README "명령별 표").
 * **표에 없는 조합은 변경으로 간주한다**(모든 경로 인자가 target).
 *
 * 호출 정보(inv): { tool, command, write?: '쓰기 옵션 이름', paths: { 이름: 값 }, args: { … } }
 * 키: `${tool} ${command}` 또는 쓰기 옵션이 있으면 `${tool} ${command} --${write}`.
 */
const READ = (primary, inputs) => ({ mode: 'read', primary, roles: {}, inputs: inputs || [primary] });

const TABLE = {
  // ---- binding (바인딩 로그 CLI)
  'binding init': { mode: 'write', roles: { dir: 'target' }, inputs: [], scope: 'binding', token: true },
  'binding plan': { mode: 'write', roles: { dir: 'target', file: 'input' }, inputs: ['dir', 'file'], scope: 'manifest-file', token: true },
  'binding commit': { mode: 'write', roles: { dir: 'target' }, inputs: ['dir'], scope: 'manifest', token: true, content: true },
  'binding apply': { mode: 'write', roles: { dir: 'target' }, inputs: ['dir'], scope: 'manifest', token: true, content: true },
  'binding cancel': { mode: 'write', roles: { dir: 'target' }, inputs: ['dir'], scope: 'manifest', token: true },
  'binding recover': { mode: 'write', roles: { dir: 'target' }, inputs: ['dir'], scope: 'manifests-all', token: true },
  'binding verify': READ('dir', ['dir', 'ids']),
  'binding pending': READ('dir'),

  // ---- spec-verify / desc-verify (기획섹션 검증기)
  'spec-verify ids': READ('source'),
  'spec-verify check': READ('source', ['source', 'binding']),
  'spec-verify export': READ('source'),
  'spec-verify export --out': { mode: 'write', roles: { source: 'target', out: 'output' }, inputs: ['source'], scope: 'none', outputTarget: 'path', token: true },
  'desc-verify ids': READ('source'),
  'desc-verify check': READ('source', ['source', 'binding']),
  'desc-verify export': READ('source'),
  'desc-verify export --out': { mode: 'write', roles: { source: 'target', out: 'output' }, inputs: ['source'], scope: 'none', outputTarget: 'path', token: true },

  // ---- pub-verify / pub-build (퍼블리싱섹션)
  'pub-verify ids': READ('channel'),
  'pub-verify check': READ('channel', ['channel', 'binding']),
  'pub-build build': {
    mode: 'write',
    roles: { channel: 'target', binding: 'target', desc: 'input', descDir: 'input', prev: 'input', out: 'output' },
    inputs: ['channel', 'binding', 'desc', 'descDir', 'prev'],
    scope: 'channel',
    outputTarget: 'build', // 같은 출력 폴더·같은 버전의 동시 빌드 거부 — 출력 폴더를 변경 대상으로 등록
    token: true
  },

  // ---- sync-diff (읽기 전용)
  'sync-diff status': READ('binding'),
  'sync-diff diff': READ('binding', ['binding', 'room2', 'room3']),

  // ---- sync-subst (치환)
  'sync-subst snapshot': READ('binding', ['binding', 'diff']),
  'sync-subst check-sites': READ('binding'),
  'sync-subst status': READ('binding'),
  'sync-subst list': READ('binding'),
  'sync-subst capture --out': { mode: 'write', roles: { out: 'output' }, inputs: [], scope: 'none', outputTarget: 'path', projectFrom: 'out', token: true },
  'sync-subst prepare': { mode: 'write', roles: { binding: 'target', input: 'target', sites: 'input' }, inputs: ['binding', 'input', 'sites'], scope: 'subst-input', token: true },
  'sync-subst apply': { mode: 'write', roles: { binding: 'target' }, inputs: ['binding'], scope: 'subst-run', token: true, content: true },
  'sync-subst judge': { mode: 'write', roles: { binding: 'target' }, inputs: ['binding'], scope: 'subst-run', token: true },
  'sync-subst resolve': { mode: 'write', roles: { binding: 'target' }, inputs: ['binding'], scope: 'subst-run', token: true },
  'sync-subst restore': { mode: 'write', roles: { binding: 'target' }, inputs: ['binding'], scope: 'subst-run', token: true },
  'sync-subst discard': { mode: 'write', roles: { binding: 'target' }, inputs: ['binding'], scope: 'subst-run', token: true },
  'sync-subst release': { mode: 'write', roles: { binding: 'target' }, inputs: ['binding'], scope: 'subst-run', token: true },
  'sync-subst unlock': { mode: 'write', roles: { binding: 'target' }, inputs: [], scope: 'none', token: false }
};

/**
 * living 자신의 명령 역할 표(계약 §3-4-3 — 2026-10-08 확인 의무 장부 명령 추가). `write` 명령은 모두 관문(기록·ready·--expect 확인)과
 * 프로젝트 잠금 안에서 실행한다(`bin/living.js`의 `mutate`·`withInstallLock`). `writes`는 그 명령이 바꾸는 관리 영역 파일이다.
 * 확인 의무 장부(`.living/obligations.json`)를 바꾸는 명령은 이 표의 `obligations` 표시가 있는 것뿐이며, 장부 쓰기 함수는 프로젝트 잠금을 쥔 프로세스에서만
 * 쓴다(`obligations.save` → `assertLocked`) — 검사 없이 장부를 바꾸는 경로가 없음을 테스트가 고정한다(`test/obligations.test.js`).
 */
const LIVING_COMMANDS = {
  'work start': { mode: 'write', writes: ['.living/active'] },
  'work end': { mode: 'write', writes: ['.living/active', '.living/history'] },
  'work extend': { mode: 'write', writes: ['.living/active'] },
  'work plan': { mode: 'write', writes: ['.living/active', '.living/obligations.json'], obligations: true },
  'work list': { mode: 'read' },
  'work inspect': { mode: 'read' },
  'work release': { mode: 'write', writes: ['.living/active', '.living/released', '.living/work-release.log'] },
  checkpoint: { mode: 'write', writes: ['.living/active', '.living/obligations.json'], obligations: true },
  confirm: { mode: 'write', writes: ['.living/obligations.json'], obligations: true },
  obligations: { mode: 'read' },
  'obligations start': { mode: 'write', writes: ['.living/obligations.json'], obligations: true },
  'obligations restore': { mode: 'write', writes: ['.living/obligations.json', '.living/obligations-damaged'], obligations: true },
  // 판정 보류(끊긴 쓰기 의도)의 결정 — 열림 변경만 살리거나 버린다(계약 §3-4-5 "장부의 무결성과 복구")
  'obligations resolve-intent': { mode: 'write', writes: ['.living/obligations.json'], obligations: true },
  // --screen 없이 부르면 후보·단위 조회(읽기 전용), 처리(--screen …)는 관문·잠금 안에서 쓴다
  'obligations resurvey': { mode: 'write', writes: ['.living/obligations.json', '.living/obligations-lost'], obligations: true },
  unlock: { mode: 'write', writes: ['.living/project.lock'] },
  // 개발 전달 확인(계약 §4-8 "발행 안전") — 인계본 폴더의 발행 판정(읽기 전용)
  'handoff verify': { mode: 'read' },
  // 반영 큐(§4-12, 2026-10-12): 반영 항목은 확인 의무와 같은 장부 파일(reflections)에 든다
  'queue check': { mode: 'read' },
  'queue list': { mode: 'read' },
  'queue accept': { mode: 'write', writes: ['.living/obligations.json'], obligations: true },
  // 대상 정하기(§4-12 재정의, 2026-10-23): 큐 항목마다 고칠 곳(spec·front·admin) → 대상별 반영 항목
  'queue decide': { mode: 'write', writes: ['.living/obligations.json'], obligations: true },
  'queue resolve': { mode: 'write', writes: ['.living/obligations.json'], obligations: true },
  'queue withdraw': { mode: 'write', writes: ['.living/obligations.json'], obligations: true },
  'queue defer': { mode: 'write', writes: ['.living/obligations.json'], obligations: true },
  // 반영 확인 한 번(§4-12 2026-10-22)의 재료 — 확인 대기 항목과 초안 재료(읽기 전용)
  'queue pending': { mode: 'read' },
  // 기획서 내보내기 폴더(브리프 platform-review-loop-v2 C-9): out/spec_v{버전}/ = 기획서 사본 + 처리 결과 파일, 담은 항목에 기획서 포함 기록
  'export spec': { mode: 'write', writes: ['.living/obligations.json'], obligations: true },
  doctor: { mode: 'read' },
  // 도구 명령(pub-build build)은 위 TABLE을 거친다 — 빌드의 확인 의무 재계산·예외 승인 기록은 관문 세션이 프로젝트 잠금 안에서 쓴다
  'build (관문 세션)': { mode: 'write', writes: ['.living/obligations.json'], obligations: true, via: 'pub-build build' },
  // 장부를 처음 쓰는 명령은 프로젝트 기록에 장부 도입 시각(obligations.introducedAt)을 한 번 남긴다(유실·불명 판정)
  init: { mode: 'write', install: true, writes: ['.living', '.living/obligations.json'], obligations: true },
  upgrade: { mode: 'write', install: true, writes: ['.living', '.living/obligations.json'], obligations: true },
  // 퍼블 종류·접두어 추가(계약 §2-1 — 사용자 용어는 "퍼블 종류", 옛 `channel add`는 없다)
  'kind add': { mode: 'write', install: true, writes: ['.living/project.json'] }
};

/** living 명령 → 역할 표 항목. 표에 없으면 실행하지 않는다(종료 1). */
function livingCommand(head, positional = []) {
  const sub = positional[0];
  const key = head === 'work' || head === 'kind' ? `${head} ${sub || ''}`.trim() : head === 'obligations' && ['start', 'restore', 'resolve-intent', 'resurvey'].includes(sub) ? `obligations ${sub}` : head === 'handoff' || head === 'queue' || head === 'export' ? `${head} ${sub || ''}`.trim() : head;
  const entry = LIVING_COMMANDS[key];
  if (!entry) {
    const { GateError } = require('./record');
    throw new GateError(head === 'work' ? `알 수 없는 work 하위 명령: ${sub || '(없음)'} — start·end·extend·plan·list·inspect·release` : `알 수 없는 명령: ${key} — living --help`, 1);
  }
  return { key, ...entry };
}

function keyOf(inv) {
  return `${inv.tool} ${inv.command}${inv.write ? ` --${inv.write}` : ''}`;
}

/** 표 조회. 없으면 변경으로 간주(모든 경로 인자가 target, 범위 계산 없음). */
function lookup(inv) {
  const key = keyOf(inv);
  const entry = TABLE[key];
  if (entry) return { key, known: true, ...entry };
  const roles = {};
  for (const name of Object.keys(inv.paths || {})) roles[name] = 'target';
  return { key, known: false, mode: 'write', roles, inputs: Object.keys(roles), scope: 'none', token: false };
}

/** 역할별 절대 경로 목록(값이 없는 인자는 뺀다). 상대 경로는 호출 프로세스의 작업 폴더 기준으로 푼다(인자 해석일 뿐, 판별은 실제 경로로). */
function rolePaths(inv, entry) {
  const out = { target: [], input: [], output: [] };
  for (const [name, role] of Object.entries(entry.roles)) {
    const value = inv.paths && inv.paths[name];
    if (value === undefined || value === null || value === '') continue;
    out[role].push({ name, path: path.resolve(String(value)) });
  }
  return out;
}

// ---------------------------------------------------------------- 변경 범위 계산

const prefixOf = (screenId) => {
  const m = /^([A-Za-z0-9]+-[A-Za-z0-9]+)-\d{2,}-00$/.exec(String(screenId));
  return m ? m[1] : null;
};

/** 접두어의 퍼블 종류 이름(계약 §2-1 — 접두어 귀속은 프로젝트 기록). 기록에 없으면 null(관문이 중단한다). */
function channelByPrefix(record, prefix) {
  return require('./layout').kindOfPrefix(record, prefix);
}

/** 경로가 속한 항목의 종류: 섹션 3 = 그 퍼블 폴더의 종류 이름, 섹션 2 = 프로젝트 기획서 안이면 'spec'. 없으면 null(관문이 중단한다). */
function channelByPath(root, record, section, abs) {
  const inside = (a, b) => {
    const r = path.relative(b, a);
    return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
  };
  if (section === 2) return record.plan && inside(abs, path.join(root, record.plan)) ? 'spec' : null;
  const k = require('./layout').publishKinds(record).find((x) => inside(abs, path.join(root, x.dir)));
  return k ? k.name : null;
}

/**
 * 범위 항목(계약 §2-1): 기획 = `2`, 퍼블 = `3/{front|admin}`. 특정하지 못하면 `{섹션}/?종류:<근거>` — 관문이 `unknownChannels`로 잡아 중단한다.
 * 기획 섹션은 접두어가 기록의 어느 종류에든 귀속되어 있어야 하고, 퍼블 섹션은 그 종류에 퍼블 폴더가 있어야 한다.
 */
const itemByPath = (root, record, section, abs) => {
  const k = channelByPath(root, record, section, abs);
  if (k) return section === 2 ? '2' : `3/${k}`;
  return `${section}/?종류:path:${require('./record').relPosix(root, abs) || '.'}`;
};
const itemByPrefix = (record, section, prefix) => {
  if (!prefix) return `${section}/?`;
  const k = channelByPrefix(record, prefix);
  if (!k) return `${section}/?종류:prefix:${prefix}`;
  if (section === 2) return '2';
  return require('./layout').kindOf(record, k).dir ? `3/${k}` : `3/?종류:prefix:${prefix}(${k}에 퍼블 폴더 없음)`;
};

/** 범위 항목 중 종류를 특정하지 못한 것(`{섹션}/?`) — 변경 명령은 중단한다(계약 §3-4-4, 2026-10-02). */
function unspecifiedChannels(scope) {
  return scope.filter((s) => /^[23]\/\?$/.test(s));
}

/** 범위 항목 중 기록에 없는 종류·접두어·경로(근거 문장). */
function unknownChannels(scope) {
  return scope.filter((s) => s.includes('/?종류:')).map((s) => s.slice(s.indexOf('?종류:') + 4));
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

/**
 * 유효 채널 산정 — **함수 하나**(계약 §3-4-4, 2026-10-02). 바인딩이 잠정 화면의 채널을 정하는 순서와 같다:
 * 화면 이벤트의 `payload.channel` → `plan --channel`(CLI) → manifest 파일의 `channel`(`binding/lib/commands/plan.js`·`commit.js`).
 * 범위 계산·등록 근거·읽기 시점 대조·등록 때 없던 입력의 범위 판정·잠금 안 재계산이 모두 이 함수를 같은 호출 인자로 쓴다.
 */
function effectiveChannel(payloadChannel, cliChannel, fileChannel) {
  return payloadChannel || cliChannel || fileChannel || null;
}

/** `--channel` CLI 값을 범위 결정에 쓰는 명령은 `plan`(scope: manifest-file)뿐이다 — 이미 만든 manifest는 합쳐진 channel을 갖는다. */
function cliChannelOf(inv, entry) {
  return entry.scope === 'manifest-file' && inv.args && inv.args.channel ? String(inv.args.channel) : null;
}

// ---- 범위 결정 부분(basis): 범위 계산 함수는 **이 부분만** 읽는다 — 해시에 넣는 필드 = 범위 계산이 읽는 필드

/**
 * manifest의 범위 결정 부분: 이벤트의 eventId(apply 원본 찾기)·op·actorRoom(섹션)·kind·화면(`screenId`/`screenRef`, 화면 이벤트의 `id`)·
 * apply의 `payload.sourceEventId`·화면 이벤트의 `payload.channel`, manifest의 `channel`. phase·applyStatus·resolvedIds 등은 제외.
 */
function manifestBasis(manifest, cliChannel = null) {
  const events = Array.isArray(manifest) ? manifest : (manifest && manifest.events) || [];
  return {
    channel: effectiveChannel(null, cliChannel, manifest && !Array.isArray(manifest) ? manifest.channel : null),
    events: events.map((e) => ({
      eventId: e.eventId === undefined ? null : e.eventId,
      op: e.op === undefined ? null : e.op,
      actorRoom: e.actorRoom === undefined ? null : e.actorRoom,
      kind: e.kind === undefined ? null : e.kind,
      screen: e.kind === 'screen' ? (e.id === undefined ? null : e.id) : null,
      screenId: e.screenId === undefined ? null : e.screenId,
      screenRef: e.screenRef === undefined ? null : e.screenRef,
      sourceEventId: e.op === 'apply' && e.payload ? (e.payload.sourceEventId === undefined ? null : e.payload.sourceEventId) : null,
      payloadChannel: e.kind === 'screen' && e.payload ? (e.payload.channel === undefined ? null : e.payload.channel) : null
    }))
  };
}

/**
 * manifest 이벤트의 섹션·화면 접두어로 범위를 계산한다(계약 §3-4-4 — `binding apply`의 범위). **basis만 읽는다.**
 * 변경 이벤트: 기획 `2` 또는 `3/{화면 종류}`(actorRoom·접두어). apply 이벤트: 반영하는 섹션의 항목(원본 이벤트 화면 접두어 — 원본이 manifest에 없으면 로그에서 찾는다).
 */
function scopeFromManifestBasis(record, bindingDir, basis) {
  const byId = new Map(basis.events.map((e) => [e.eventId, e]));
  let log = null;
  const fromLog = (id) => {
    if (log === null) {
      log = new Map();
      try {
        for (const line of fs.readFileSync(path.join(bindingDir, 'binding.log.jsonl'), 'utf8').split('\n')) {
          if (line.trim()) {
            const e = JSON.parse(line);
            log.set(e.eventId, manifestBasis([e]).events[0]);
          }
        }
      } catch (_) {
        /* 로그를 읽지 못하면 범위를 알 수 없는 이벤트로 남는다 */
      }
    }
    return log.get(id);
  };
  const tempScreens = new Map(); // 잠정 화면 ID → 접두어
  for (const e of basis.events) {
    if (e.kind === 'screen' && typeof e.screen === 'string' && e.screen.startsWith('temp-')) tempScreens.set(e.screen, effectiveChannel(e.payloadChannel, null, basis.channel));
  }
  const prefixOfEvent = (e) => {
    if (!e) return null;
    const screen = e.kind === 'screen' ? e.screen : e.screenId || e.screenRef;
    if (typeof screen === 'string' && tempScreens.has(screen)) return tempScreens.get(screen);
    return prefixOf(screen);
  };
  const scope = new Set();
  for (const e of basis.events) {
    const source = e.op === 'apply' ? byId.get(e.sourceEventId) || fromLog(e.sourceEventId) : e;
    scope.add(itemByPrefix(record, e.actorRoom, prefixOfEvent(source)));
  }
  return [...scope].sort();
}

const manifestScope = (record, bindingDir, manifest, cliChannel = null) => scopeFromManifestBasis(record, bindingDir, manifestBasis(manifest, cliChannel));

/** 치환 실행 기록(plan.json)·자리 목록(sites.json)의 범위 결정 부분: 섹션·입력 경로·자리의 파일·섹션. */
function runBasis(plan) {
  const sites = (plan && Array.isArray(plan.sites) ? plan.sites : []).map((x) => ({ file: x && x.file !== undefined ? x.file : null, section: x && x.section !== undefined ? x.section : null }));
  return {
    section: plan && plan.section !== undefined ? plan.section : null,
    input: plan && plan.input && plan.input.path !== undefined ? plan.input.path : null,
    sites
  };
}

/** 범위 = 입력 경로의 항목(기획 `2`·퍼블 `3/{종류}`) ∪ 자리 파일마다의 항목. **basis만 읽는다.** projectRoot = 바인딩의 부모. */
function scopeFromRunBasis(root, record, projectRoot, basis) {
  const items = new Set();
  const section = Number(basis.section);
  if ([2, 3].includes(section) && typeof basis.input === 'string') items.add(itemByPath(root, record, section, path.join(projectRoot, basis.input)));
  for (const s of basis.sites) {
    const sec = Number(s.section);
    if ([2, 3].includes(sec) && typeof s.file === 'string') items.add(itemByPath(root, record, sec, path.join(projectRoot, s.file)));
  }
  return [...items].sort();
}

function runScopeItems(root, record, bindingDir, plan) {
  return scopeFromRunBasis(root, record, path.dirname(bindingDir), runBasis(plan));
}

// ---- 내용 일관성 부분(content: true 명령): 명령이 정상적으로 갱신하는 값은 제외

const MANIFEST_VOLATILE = ['phase', 'applyStatus', 'resolvedIds', 'updatedAt'];
function manifestContent(manifest) {
  const out = {};
  for (const [k, v] of Object.entries(manifest || {})) if (!MANIFEST_VOLATILE.includes(k)) out[k] = v;
  return out;
}

/** 치환 실행 기록의 내용 부분: 섹션·입력·범위·바인딩 시점·대조 해시·자리 전체·파일별 원본 해시(state·history·seq·쓰기 기록 등 제외). */
function runContent(plan) {
  const p = plan || {};
  return {
    runId: p.runId === undefined ? null : p.runId,
    section: p.section === undefined ? null : p.section,
    input: p.input === undefined ? null : p.input,
    scope: p.scope === undefined ? null : p.scope,
    binding: p.binding === undefined ? null : p.binding,
    diffFileHashes: p.diffFileHashes === undefined ? null : p.diffFileHashes,
    sites: p.sites === undefined ? null : p.sites,
    originals: Object.fromEntries(Object.entries(p.files || {}).map(([f, r]) => [f, r && r.original !== undefined ? r.original : null]))
  };
}

const hash = (v) => `sha256:${crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex')}`;

/**
 * 범위 근거 입력과 그 해시(실행 등록에 기록, 도구가 읽을 때마다 대조).
 * 반환 { kind: 'manifest'|'manifests'|'manifest-file'|'sites'|'run'|null, target, entries: {키: {scope, content?}} }
 */
function basisOf(inv, entry, ctx) {
  const { root, record } = ctx;
  const args = inv.args || {};
  const cli = cliChannelOf(inv, entry);
  const ent = (scopePart, contentPart) => ({ scope: hash(scopePart), ...(entry.content ? { content: hash(contentPart) } : {}) });
  switch (entry.scope) {
    case 'manifest-file': {
      const m = readJsonSafe(path.resolve(String(inv.paths.file)));
      return { kind: 'manifest-file', target: null, entries: m ? { file: ent(manifestBasis(m, cli), manifestContent(m)) } : {} };
    }
    case 'manifest': {
      const m = args.operationId ? readJsonSafe(path.join(ctx.targets.dir, 'pending', `${args.operationId}.json`)) : null;
      return { kind: 'manifest', target: args.operationId || null, entries: m ? { [args.operationId]: ent(manifestBasis(m), manifestContent(m)) } : {} };
    }
    case 'manifests-all': {
      const dir = path.join(ctx.targets.dir, 'pending');
      const entries = {};
      if (fs.existsSync(dir)) {
        for (const n of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
          const m = readJsonSafe(path.join(dir, n));
          // 키 = 파일 이름(도구가 요청하는 식별자) — 내용 안의 operationId로 키를 고르지 않는다(계약 §3-4-4, 2026-10-02)
          if (m) entries[n.replace(/\.json$/, '')] = ent(manifestBasis(m), manifestContent(m));
        }
      }
      return { kind: 'manifests', target: null, entries };
    }
    case 'subst-input': {
      const doc = inv.paths.sites ? readJsonSafe(path.resolve(String(inv.paths.sites))) : null;
      return { kind: 'sites', target: null, entries: doc ? { sites: ent(runBasis(doc), doc.sites) } : {} };
    }
    case 'subst-run': {
      const plan = args.runId ? readJsonSafe(path.join(path.dirname(ctx.targets.binding), '.sync-backup', String(args.runId), 'plan.json')) : null;
      return { kind: 'run', target: args.runId ? String(args.runId) : null, entries: plan ? { [String(args.runId)]: ent(runBasis(plan), runContent(plan)) } : {} };
    }
    default:
      return { kind: null, target: null, entries: {} };
  }
}

/** 명령의 실제 변경 범위(`2`·`3/{종류}` 목록, 또는 `binding`). ctx: { root, record, targets: {이름: 실제 경로} } */
function scopeOf(inv, entry, ctx) {
  const { root, record } = ctx;
  const args = inv.args || {};
  const cli = cliChannelOf(inv, entry);
  switch (entry.scope) {
    case 'binding':
      return ['binding'];
    case 'manifest-file': {
      const m = readJsonSafe(path.resolve(String(inv.paths.file)));
      return m ? manifestScope(record, ctx.targets.dir, m, cli) : [];
    }
    case 'manifest': {
      const m = args.operationId ? readJsonSafe(path.join(ctx.targets.dir, 'pending', `${args.operationId}.json`)) : null;
      return m ? manifestScope(record, ctx.targets.dir, m) : [];
    }
    case 'manifests-all': {
      const dir = path.join(ctx.targets.dir, 'pending');
      const scope = new Set();
      if (fs.existsSync(dir)) {
        for (const n of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
          const m = readJsonSafe(path.join(dir, n));
          if (m) manifestScope(record, ctx.targets.dir, m).forEach((s) => scope.add(s));
        }
      }
      return [...scope].sort();
    }
    case 'channel':
      return [itemByPath(root, record, 3, ctx.targets.channel)];
    case 'subst-input': {
      const section = Number(args.section);
      if (![2, 3].includes(section)) return [];
      const doc = inv.paths.sites ? readJsonSafe(path.resolve(String(inv.paths.sites))) : null;
      const projectRoot = path.dirname(ctx.targets.binding);
      const items = new Set([itemByPath(root, record, section, ctx.targets.input)]);
      if (doc) scopeFromRunBasis(root, record, projectRoot, { ...runBasis(doc), section: null, input: null }).forEach((s) => items.add(s));
      return [...items].sort();
    }
    case 'subst-run': {
      const plan = args.runId ? readJsonSafe(path.join(path.dirname(ctx.targets.binding), '.sync-backup', String(args.runId), 'plan.json')) : null;
      if (!plan || !plan.input) return [];
      return runScopeItems(root, record, ctx.targets.binding, plan);
    }
    default:
      return [];
  }
}

/** 도구가 읽은 내용의 범위(기록되지 않은 manifest가 새로 나타났을 때 등록 범위 ⊆ 판정용). */
function scopeOfContent(kind, content, ctx) {
  if (kind === 'manifest' || kind === 'manifests' || kind === 'manifest-file') return manifestScope(ctx.record, ctx.bindingDir, content, ctx.cliChannel || null);
  if (kind === 'run' || kind === 'sites') return scopeFromRunBasis(ctx.root, ctx.record, path.dirname(ctx.bindingDir), runBasis(content));
  return [];
}

function contentEntry(kind, content, withContent, cliChannel = null) {
  const isManifest = kind === 'manifest' || kind === 'manifests' || kind === 'manifest-file';
  const scopePart = isManifest ? manifestBasis(content, cliChannel) : runBasis(content);
  const contentPart = isManifest ? manifestContent(content) : kind === 'sites' ? content.sites : runContent(content);
  return { scope: hash(scopePart), ...(withContent ? { content: hash(contentPart) } : {}) };
}

module.exports = {
  LIVING_COMMANDS, livingCommand,
  TABLE, keyOf, lookup, rolePaths, scopeOf, basisOf, scopeOfContent, contentEntry, unknownChannels, unspecifiedChannels, effectiveChannel, cliChannelOf,
  manifestBasis, manifestScope, scopeFromManifestBasis, manifestContent, runBasis, runContent, scopeFromRunBasis, runScopeItems,
  channelByPath, channelByPrefix, prefixOf, hash
};
