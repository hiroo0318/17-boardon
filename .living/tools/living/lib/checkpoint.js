'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { GateError, realish } = require('./record');
const commands = require('./commands');
const snap = require('./snapshot');
const testpoint = require('./testpoint');
const obligations = require('./obligations');

/**
 * 완료 선언·체크포인트·빌드/반영 연동(계약 §3-4-5).
 *   .living/active/{공개 id}/baseline.json          기준선(work start·work extend 때 범위 안 입력 전체의 스냅숏)
 *   .living/active/{공개 id}/plan.json              열린 완료 선언(work plan) — 체크포인트가 생성되면 닫힌다(체크포인트 기록으로 옮겨진다)
 *   .living/active/{공개 id}/checkpoints/{n}.json   체크포인트 — 토큰 원문·해시 없음. 생성된 체크포인트가 다음 기준선
 * 해시는 "이후 바뀌지 않았다"의 증거이지 "할 일을 다 했다"의 증거가 아니다 — 자동 검증은 구성물의 존재·형식·변경 여부까지이고
 * 기획적 완성도는 증명하지 못한다(완료 선언은 작업자 책임).
 */
const TOOLS = path.join(__dirname, '..', '..');
const BINS = {
  pub: path.join(TOOLS, 'pub-verify', 'bin', 'pub-verify.js'),
  spec: path.join(TOOLS, 'spec-verify', 'bin', 'spec-verify.js'),
  desc: path.join(TOOLS, 'desc-verify', 'bin', 'desc-verify.js')
};
const KIND_LABEL = { auto: '자동 대조', manual: '수동 확인', unverified: '미검증' };

const workDir = (root, id) => path.join(root, '.living', 'active', id);
const ckDir = (root, id) => path.join(workDir(root, id), 'checkpoints');

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

// ---------------------------------------------------------------- 기준선·참조 상태

/** 기준선 기록(작업 등록 직후, 범위 안 입력 전체). 범위를 넓히면 새 항목만 더한다(기존 항목의 기준선은 그대로). */
function recordBaseline(root, record, workId, scope) {
  const file = path.join(workDir(root, workId), 'baseline.json');
  const prev = readJson(file);
  const items = prev ? scope.filter((s) => !prev.items.includes(s)) : scope;
  const s = snap.take(root, record, items);
  const next = prev
    ? { ...prev, items: [...prev.items, ...s.items], files: { ...prev.files, ...s.files }, components: { ...prev.components, ...s.components }, parts: { ...(prev.parts || {}), ...s.parts }, extendedAt: new Date().toISOString() }
    : { at: new Date().toISOString(), items: s.items, files: s.files, components: s.components, parts: s.parts, binding: s.binding };
  writeJson(file, next);
  return next;
}

function listCheckpoints(root, workId) {
  const dir = ckDir(root, workId);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => /^\d+\.json$/.test(n)).sort().map((n) => readJson(path.join(dir, n))).filter(Boolean);
}

const lastCheckpoint = (root, workId) => listCheckpoints(root, workId).slice(-1)[0] || null;

/**
 * 기준선에 절별 지문(`parts`)이 없는가 — 이 기준 도입 전에 시작한 작업(기준선 기록에 `parts` 키 자체가 없다). 기준선이 없으면 false.
 * (새 기준선은 디스크립션이 없는 범위에서도 `parts: {}`를 둔다.)
 */
function legacyBaseline(root, workId) {
  const base = readJson(path.join(workDir(root, workId), 'baseline.json'));
  return !!base && base.parts === undefined;
}

/** 대조 기준: 직전 체크포인트(있으면) 또는 기준선. */
function reference(root, workId) {
  const last = lastCheckpoint(root, workId);
  const base = readJson(path.join(workDir(root, workId), 'baseline.json'));
  if (!last && !base) throw new GateError('기준선이 없다 — 이 작업 등록은 기준선 없이 만들어졌다(`living work start`로 다시 시작한다).', 2);
  if (!last) return { from: '기준선', components: base.components, files: base.files, parts: base.parts || null };
  // 체크포인트 뒤 work extend로 더한 항목은 그 항목의 기준선과 비교한다
  const extra = {};
  if (base) {
    for (const [k, v] of Object.entries(base.components)) if (!last.snapshot.items.includes(k.split('|')[0])) extra[k] = v;
  }
  const extraParts = {};
  if (base && base.parts) for (const [item, v] of Object.entries(base.parts)) if (!last.snapshot.items.includes(item)) extraParts[item] = v;
  return { from: `체크포인트 ${last.id}`, components: { ...extra, ...last.snapshot.components }, files: last.snapshot.files, parts: last.snapshot.parts ? { ...extraParts, ...last.snapshot.parts } : null };
}

// ---------------------------------------------------------------- work plan

const planFile = (root, workId) => path.join(workDir(root, workId), 'plan.json');
const openPlan = (root, workId) => readJson(planFile(root, workId));

function parseList(raw, label) {
  if (raw === undefined || raw === null || raw === true) return [];
  const items = String(raw).split(',').map((s) => s.trim()).filter(Boolean);
  if (new Set(items).size !== items.length) throw new GateError(`${label}에 중복이 있다: ${raw}`, 1);
  return items;
}

/** 화면의 퍼블 종류(기록의 접두어 귀속, 계약 §2-1) — 없으면 null. */
function channelOfScreen(record, screen) {
  return require('./layout').kindOfScreen(record, screen);
}

/**
 * `work plan <토큰> --screens <화면,…> --change <구성물,…> [--expect-result "<문장>"] [--add]`.
 * 구성물 → 범위 항목(계약 §2-1): page·map = 3/{종류}(그 화면 종류의 퍼블 폴더), article·desc = 2(흐름 A 기획서), descmd = 2(흐름 B 폴더),
 * channel-assets = 기획서(2)와 선언 화면 종류의 퍼블(화면이 없으면 작업 범위 전체) 중 작업 범위 안의 항목. 기준 해시는 직전 체크포인트(없으면 기준선)에서 —
 * 추가 시점의 파일을 기준으로 삼지 않는다. 기준에 없던 구성물은 "신규"(존재·형식만 확인).
 */
function planWork(root, record, work, { screens: rawScreens, change: rawChange, results = [], add = false, bothSections = false, queueItems = null }) {
  const screens = parseList(rawScreens, '--screens');
  const change = parseList(rawChange, '--change');
  const bad = change.filter((c) => !snap.ALL_COMPONENTS.includes(c));
  if (bad.length) throw new GateError(`--change 구성물은 ${snap.ALL_COMPONENTS.join('·')} 중에서 고른다 — 받은 값: ${bad.join(', ')}`, 1);
  const badScreens = screens.filter((s) => !snap.SCREEN_ID_RE.test(s));
  if (badScreens.length) throw new GateError(`--screens는 화면 ID(AA-BB-11-00) 목록이다 — 받은 값: ${badScreens.join(', ')}`, 1);
  const screenComps = change.filter((c) => c !== 'channel-assets');
  if (screenComps.length && !screens.length) throw new GateError(`--change ${screenComps.join(',')}에는 --screens가 필요하다(구성물은 화면별로 선언한다).`, 1);
  if (queueItems !== null && queueItems !== undefined && !change.length) throw new GateError('--queue-item에는 --change <구성물,…>가 필요하다 — 반영 항목은 실제로 고칠 구성물을 선언한 작업에 연결한다.', 1);
  if (!change.length && !results.length) throw new GateError('--change <구성물,…> 또는 --expect-result "<확인할 결과>"가 필요하다.', 1);
  if (bothSections && !results.length) throw new GateError('--both-sections는 --expect-result와 함께 쓴다(그 확인할 결과의 대상을 기획·퍼블 두 섹션으로 넓힌다).', 1);

  const existing = openPlan(root, work.id);
  if (existing && !add) throw new GateError('열린 완료 선언이 있다 — 더하려면 --add, 끝났으면 `living checkpoint`로 닫는다.', 1);
  const ref = reference(root, work.id);
  const plan = existing || { openedAt: new Date().toISOString(), base: ref.from, screens: [], entries: [], results: [] };

  const infoOf = (item) => snap.itemInfo(root, record, item);
  const need = (item, comp, screen) => {
    if (!work.scope.includes(item)) throw new GateError(`화면 ${screen || '(공통)'}의 ${comp}는 범위 항목 ${item}에 속하는데 작업 범위(${work.scope.join(', ')}) 밖이다 — \`living work extend\`로 넓히거나 선언을 고친다.`, 1);
    const info = infoOf(item);
    const want = comp === 'page' || comp === 'map' ? '3' : comp === 'descmd' ? 'B' : comp === 'channel-assets' ? null : 'A';
    if (!info.rel && !info.plannedKind) throw new GateError(`범위 항목 ${item}의 입력 경로가 기록에 없다(.living/project.json ${item === '2' ? 'plan' : `publish.${info.channel}.dir`}).`, 1);
    if (want && (info.kind || info.plannedKind) !== want) throw new GateError(`${comp}는 ${want === '3' ? '퍼블 종류의 퍼블 폴더' : want === 'A' ? '흐름 A 기획서 파일' : '흐름 B 기획섹션 폴더'}의 구성물이다 — ${item}(${info.rel || info.plannedRel})에는 없다.`, 1);
  };
  const added = [];
  const addEntry = (item, component, screen) => {
    const key = `${item}|${component}|${screen || '*'}`;
    if (plan.entries.some((e) => e.key === key)) return; // 이미 선언 — 기준은 처음 선언한 그대로(대체하지 않는다)
    const base = ref.components[key];
    const now = snap.take(root, record, [item]).components[key];
    const entry = { key, item, component, screen: screen || null, base: base === undefined ? null : base, isNew: base === undefined };
    plan.entries.push(entry);
    added.push({ ...entry, changedSinceBase: entry.isNew ? null : now !== base });
  };
  for (const screen of screens) {
    const ch = channelOfScreen(record, screen);
    if (!ch) throw new GateError(`화면 ${screen}의 접두어가 프로젝트 기록의 퍼블 종류(Front/Admin) 접두어에 없다.`, 1);
    if (!plan.screens.includes(screen)) plan.screens.push(screen);
    for (const comp of screenComps) {
      const item = comp === 'page' || comp === 'map' ? `3/${ch}` : '2';
      need(item, comp, screen);
      addEntry(item, comp, screen);
    }
  }
  if (change.includes('channel-assets')) {
    const chans = screens.length ? [...new Set(screens.map((s) => channelOfScreen(record, s)))] : null;
    const L = require('./layout');
    const items = work.scope.filter((s) => s !== 'binding' && (!chans || s === L.SPEC_ITEM || chans.includes(L.kindOfItem(s))));
    for (const item of items) {
      need(item, 'channel-assets', null);
      addEntry(item, 'channel-assets', null);
    }
  }
  // 반영 항목 연결(§4-12): 대상 섹션이 작업 범위 안, 앵커 화면이 이번 선언의 화면 안 — 장부·선언을 쓰기 전에 검사한다
  const reflections = require('./reflections');
  const links = queueItems !== null && queueItems !== undefined ? reflections.linkToPlan(root, record, work, queueItems, plan.screens) : [];
  const texts = results.map((text) => {
    if (!String(text).trim()) throw new GateError('--expect-result는 비어 있지 않은 문장이다.', 1);
    return String(text).trim();
  });
  // 확인할 결과는 선언하는 순간 확인 의무 장부에 "열림"으로 생긴다(계약 §3-4-5, 2026-10-08) — 선언과 함께 닫히지 않는다.
  // 대상 섹션 = 이 작업 범위 중 그 채널의 섹션(--both-sections면 두 섹션으로 명시적 확장)
  const made = texts.length ? obligations.createFromPlan(root, record, work, texts, screens, { both: bothSections }) : [];
  for (const ob of made) plan.results.push({ id: `result:${plan.results.length + 1}`, text: ob.text, screens: ob.screens, channel: ob.channel, sections: ob.sections, obligation: ob.id });
  if (links.length) {
    plan.queueItems = [...(plan.queueItems || []).filter((x) => !links.some((l) => l.id === x.id)), ...links];
    const ledger = obligations.loadForWrite(root);
    const at = new Date().toISOString();
    for (const l of links) {
      const rf = ledger.reflections.find((x) => x.id === l.id);
      rf.links = [...(rf.links || []), { work: work.id, at }];
      rf.history.push({ at, event: 'linked', work: work.id });
    }
    obligations.save(root, ledger, `queue-link:${links.map((l) => l.id).join(',')}@${work.id}`);
  }
  writeJson(planFile(root, work.id), plan);
  return {
    ok: true,
    id: work.id,
    base: plan.base,
    added: added.map((e) => ({ key: e.key, status: e.isNew ? '신규 — 존재·형식만 확인' : e.changedSinceBase ? `기준(${plan.base}) 대비 이미 바뀜` : `기준(${plan.base})과 같음` })),
    declared: plan.entries.map((e) => e.key),
    screens: plan.screens,
    results: plan.results,
    queueItems: plan.queueItems || [],
    obligations: made.map((ob) => ({ id: ob.id, text: ob.text, channel: ob.channel, screens: ob.screens, sections: ob.sections, state: '열림' })),
    note: '선언은 다음 체크포인트가 생성되면 닫힌다. 기준은 직전 체크포인트(없으면 기준선)이며 --add도 같은 기준과 비교한다.' +
      (made.length ? ` 확인할 결과는 확인 의무 장부에 열림(${made.map((o) => o.id).join(', ')})으로 남는다 — 체크포인트 뒤 기획서·리뷰 문서를 열어 보고 \`living confirm <ob-id> --confirmed-by <이름> --evidence "<메모>"\`로 닫는다(작업 종료·반영 뒤에도 남는다).` : '')
  };
}

// ---------------------------------------------------------------- 반영 이벤트의 화면·섹션

function bindingLibs() {
  return { manifestLib: require('../../binding/lib/manifest'), logLib: require('../../binding/lib/log'), util: require('../../binding/lib/util') };
}

/** manifest 반영(apply) 이벤트가 가리키는 화면(원본 이벤트의 확정 화면 ID). */
function applyScreens(bindingDir, manifest) {
  const { logLib } = bindingLibs();
  const events = (manifest && manifest.events) || [];
  const byId = new Map(events.map((e) => [e.eventId, e]));
  let log = null;
  const fromLog = (id) => {
    if (!log) log = new Map(logLib.readLog(path.join(bindingDir, 'binding.log.jsonl')).events.map((e) => [e.eventId, e]));
    return log.get(id);
  };
  const resolved = (manifest && manifest.resolvedIds) || {};
  const out = new Set();
  for (const e of events) {
    if (e.op !== 'apply') continue;
    const src = byId.get(e.payload && e.payload.sourceEventId) || fromLog(e.payload && e.payload.sourceEventId);
    if (!src) {
      out.add('?');
      continue;
    }
    const screen = src.kind === 'screen' ? src.id : src.screenId || src.screenRef;
    out.add(resolved[screen] || screen || '?');
  }
  return [...out].sort();
}

/**
 * 이 작업 manifest의 반영(apply) 이벤트 중 대상 섹션(rooms)의 것이 가리키는 **화면 삭제**(원본 op delete · kind screen) — 섹션 → 화면 ID 집합.
 * 원본 delete는 같은 manifest에 있든(기획섹션이 발급하고 자기 반영) 로그에 있든(다른 섹션이 발급한 삭제를 받아 반영) 같다(계약 §3-4 "화면 삭제의 인정").
 * manifest에 delete만 있고 그 섹션의 apply가 없으면 넣지 않는다.
 */
function deletedScreensByRoom(bindingDir, manifest, rooms) {
  const { logLib } = bindingLibs();
  const events = (manifest && manifest.events) || [];
  const byId = new Map(events.map((e) => [e.eventId, e]));
  let log = null;
  const fromLog = (id) => {
    if (!log) log = new Map(logLib.readLog(path.join(bindingDir, 'binding.log.jsonl')).events.map((e) => [e.eventId, e]));
    return log.get(id);
  };
  const resolved = (manifest && manifest.resolvedIds) || {};
  const out = new Map();
  for (const e of events) {
    if (e.op !== 'apply' || !rooms.includes(String(e.actorRoom))) continue;
    const id = e.payload && e.payload.sourceEventId;
    const src = byId.get(id) || fromLog(id);
    if (!src || src.op !== 'delete' || src.kind !== 'screen') continue;
    const room = String(e.actorRoom);
    if (!out.has(room)) out.set(room, new Set());
    out.get(room).add(resolved[src.id] || src.id);
  }
  return out;
}

/**
 * 그 항목에 그 화면의 화면 구성물이 아직 남아 있는가(남은 것의 이름 목록 — 비면 통째로 사라졌다).
 * 흐름 A 기획서는 원문을 직접 본다: 스냅숏은 목업(article)이 없는 화면의 디스크립션 패널을 그 화면의 `desc`로 잡지 않고 화면 밖 부분에 넣기 때문이다
 * (목업만 지운 부분 삭제가 "둘 다 사라짐"으로 보이지 않게). 흐름 B(descmd)·퍼블(page·map)은 스냅숏의 구성물로 본다.
 */
function screenLeftovers(root, record, info, screen, components) {
  if (info.kind === 'A') {
    const { buildModel } = require('../../spec-verify/lib/parse');
    const file = path.join(root, info.rel);
    const model = buildModel(fs.readFileSync(file, 'utf8'), file);
    const left = [];
    if (model.articles.some((a) => a.screenId === screen)) left.push('article');
    if (model.panels.some((p) => p.screenId === screen)) left.push('desc');
    return left;
  }
  const names = info.kind === '3' ? ['page', 'map'] : ['descmd'];
  return names.filter((c) => components[`${info.item}|${c}|${screen}`] !== undefined);
}

/** 그 작업의 pending 섹션(로그로 다시 계산). */
function pendingRooms(bindingDir, manifest) {
  const { manifestLib, logLib } = bindingLibs();
  const events = logLib.readLog(path.join(bindingDir, 'binding.log.jsonl')).events;
  const status = manifestLib.deriveApplyStatus(manifest, events);
  return Object.keys(status).filter((r) => status[r] !== 'committed').sort();
}

// ---------------------------------------------------------------- 체크포인트

function runVerifier(label, args) {
  const r = spawnSync(process.execPath, args, { encoding: 'utf8' });
  let body = null;
  try {
    body = JSON.parse(r.stdout);
  } catch (_) {
    /* 사람용 출력 */
  }
  const failures = body && Array.isArray(body.failures) ? body.failures : [];
  return { label, ok: r.status === 0, status: r.status, failures, stderr: (r.stderr || '').trim().split('\n').slice(-3).join(' / ') };
}

function verifiersFor(root, record, scope, kind, operation, targetRooms, manifestScope, expect) {
  const bindingDir = path.join(root, record.binding);
  const list = [];
  for (const item of scope) {
    const info = snap.itemInfo(root, record, item);
    if (!info.rel) continue;
    const room = String(info.section);
    if (kind === 'apply' && (!targetRooms.includes(room) || !manifestScope.includes(item))) continue;
    const abs = path.join(root, info.rel);
    const op = kind === 'apply' ? ['--operation', operation] : [];
    const scopePrefixes = item === require('./layout').SPEC_ITEM ? snap.specScopePrefixes(root, record, info) : info.prefixes; // 기획서는 화면이 있는 접두어만(시작하지 않은 종류 제외)
    const scopeArg = scopePrefixes && scopePrefixes.length ? ['--scope', scopePrefixes.join(',')] : [];
    const exp = ['--expect', String(expect)];
    if (info.kind === '3') list.push({ item, room, label: `pub-verify check ${info.rel} --binding${op.length ? ' --operation' : ''}`, args: [BINS.pub, 'check', abs, '--binding', bindingDir, ...op, '--quiet', ...exp] });
    else if (info.kind === 'A') {
      // 설정에 없는 접두어 화면은 검증기 오류(계약 §2-1) — 프로젝트 기록의 Front·Admin 접두어 전부를 넘긴다
      const all = require('./layout').allPrefixes(record);
      const prefArg = all.length ? ['--prefixes', all.join(',')] : [];
      list.push({ item, room, label: `spec-verify check ${info.rel} --binding${op.length ? ' --operation' : ''}`, args: [BINS.spec, 'check', abs, '--binding', bindingDir, ...op, ...scopeArg, ...prefArg, '--quiet', ...exp] });
    }
    else {
      // 흐름 B 기획서(계약 §2-1 — 프로젝트 하나): 기획섹션 폴더 안의 종류별 하위 폴더(`<기획섹션>/front`·`<기획섹션>/admin` — 페이지 파일 이름이 종류마다 겹칠 수 있다)를
      // 그 종류 접두어로 따로 검사한다. 폴더 바로 아래에 `.desc.md`가 있으면(종류 하위 폴더 없이 한 폴더) 그 폴더를 모든 접두어로 한 번 검사한다.
      const flat = fs.readdirSync(abs).some((n) => n.endsWith('.desc.md'));
      const subs = flat ? [] : require('./layout').kinds(record).filter((k) => fs.existsSync(path.join(abs, k.name)) && fs.statSync(path.join(abs, k.name)).isDirectory());
      if (flat || !subs.length) list.push({ item, room, label: `desc-verify check ${info.rel} --binding${op.length ? ' --operation' : ''}`, args: [BINS.desc, 'check', abs, '--binding', bindingDir, ...op, ...scopeArg, '--quiet', ...exp] });
      for (const k of subs) {
        const rel = `${info.rel}/${k.name}`;
        list.push({ item, room, label: `desc-verify check ${rel} --binding${op.length ? ' --operation' : ''}`, args: [BINS.desc, 'check', path.join(abs, k.name), '--binding', bindingDir, ...op, '--scope', k.prefixes.join(','), '--quiet', ...exp] });
      }
    }
  }
  return list;
}

/**
 * 체크포인트 생성. opts: { kind: 'build'|'apply', operation, rooms, confirms: [항목 id], confirmedBy, evidence, expect }
 * 절차: 입력 전체 스냅숏 → 확인(필수 구성물·검증기 / 선언 이행 / 선언 밖 변경) → 스냅숏 재확인 → 같을 때만 생성.
 */
function createCheckpoint(root, record, work, opts) {
  const kind = opts.kind === 'apply' ? 'apply' : 'build';
  const bindingDir = path.join(root, record.binding);
  const plan = openPlan(root, work.id);
  const ref = reference(root, work.id);
  const operation = kind === 'apply' ? opts.operation : null;
  if (kind === 'apply' && !operation) throw new GateError('반영 전 체크포인트에는 --operation <operationId>가 필요하다.', 1);
  if (kind === 'build' && (opts.operation || opts.rooms)) throw new GateError('--operation·--room은 반영 전 체크포인트(--for apply)에만 쓴다.', 1);

  const s1 = snap.take(root, record, work.scope, { operation });
  const failures = [];

  // 반영 전: 대상 섹션·승인 화면
  let targetRooms = null;
  let approvedScreens = null;
  let inherited = null;
  let manifestScope = [];
  let deletedByRoom = new Map(); // 반영 전: 대상 섹션별로 이번에 반영하는 화면 삭제
  if (kind === 'apply') {
    const file = path.join(bindingDir, 'pending', `${operation}.json`);
    const manifest = readJson(file);
    if (!manifest || manifest.operationId !== operation) throw new GateError(`작업 manifest ${operation}이 없다(binding/pending) — commit까지 마친 작업이어야 한다.`, 1);
    const pending = pendingRooms(bindingDir, manifest);
    const asked = opts.rooms ? parseList(opts.rooms, '--room') : null;
    if (asked) {
      const notPending = asked.filter((r) => !pending.includes(r));
      if (notPending.length) throw new GateError(`--room ${notPending.join(',')}: 이미 반영(committed)됐거나 이 작업에 없는 섹션이다(남은 섹션: ${pending.join(', ') || '없음'}).`, 1);
    }
    targetRooms = asked || pending;
    if (!targetRooms.length) throw new GateError(`작업 ${operation}에 반영할 섹션이 남아 있지 않다.`, 1);
    manifestScope = commands.manifestScope(record, bindingDir, manifest);
    deletedByRoom = deletedScreensByRoom(bindingDir, manifest, targetRooms);
    const screens = applyScreens(bindingDir, manifest);
    if (plan) approvedScreens = plan.screens.slice().sort();
    else {
      const prev = listCheckpoints(root, work.id).filter((c) => c.kind === 'apply' && c.operation === operation).slice(-1)[0];
      if (!prev) failures.push(`선언 없는 반영 전 체크포인트는 같은 작업(${operation})의 직전 반영 전 체크포인트에서만 승인 화면을 승계한다 — 직전 기록이 없다(\`living work plan\`으로 선언한다).`);
      else {
        approvedScreens = prev.approvedScreens.slice();
        inherited = prev.id;
      }
    }
    if (approvedScreens) {
      const outside = screens.filter((s) => !approvedScreens.includes(s));
      if (outside.length) failures.push(`manifest 반영 이벤트의 화면 ${outside.join(', ')}이 승인 화면 집합(${approvedScreens.join(', ') || '없음'}${inherited ? ` — ${inherited}에서 승계` : ''}) 밖이다.`);
    }
  }

  // 선언 이행·선언 밖 변경(binding/은 판정에서 뺀다)
  let changed = [];
  const deletedKeys = new Set(); // "선언대로 삭제됨"으로 인정한 구성물
  {
    changed = snap.changedComponents(ref.components, s1.components);
    const screenKeys = (k) => k.split('|')[2];
    const scopeViolations = changed.filter((k) => {
      const screen = screenKeys(k);
      if (screen === '*') return false;
      const ch = channelOfScreen(record, screen);
      const item = k.split('|')[0];
      // 기획서(2)는 모든 종류의 화면을 담는다 — 접두어가 기록에 귀속되어 있으면 된다. 퍼블(3/{종류})은 그 종류의 화면만.
      return item === '2' ? !ch : ch !== require('./layout').kindOfItem(item);
    });
    if (scopeViolations.length) failures.push(`등록 범위 밖 변경(다른 퍼블 종류 화면이거나 접두어가 기록에 없는 화면의 구성물): ${scopeViolations.join(', ')}`);
    if (plan) {
      const declared = new Set(plan.entries.map((e) => e.key));
      const gone = plan.entries.filter((e) => e.component !== 'channel-assets' && s1.components[e.key] === undefined);
      // 화면 삭제의 인정(계약 §3-4, 2026-11-24): 반영 전 체크포인트에서만 — ① 기준에 있었고 ② 그 구성물 섹션(이번 대상 섹션)의 apply가 그 화면의 delete를 가리키고
      // ③ 그 항목에서 그 화면의 화면 구성물이 모두 없으면 "선언대로 삭제됨". 아니면 까닭을 나눠 거부한다
      const notDeleted = [];
      const partial = [];
      const missing = [];
      for (const e of gone) {
        if (kind !== 'apply' || e.isNew) { missing.push(e.key); continue; }
        const info = snap.itemInfo(root, record, e.item);
        const room = String(info.section);
        const del = deletedByRoom.get(room);
        if (!del || !del.has(e.screen)) { notDeleted.push(e.key); continue; }
        const left = screenLeftovers(root, record, info, e.screen, s1.components);
        if (left.length) { partial.push(`${e.item} ${e.screen}(남은 구성물: ${left.join('·')})`); continue; }
        deletedKeys.add(e.key);
      }
      // 이 작업이 삭제를 반영하는 화면인데 구성물 일부만 남은 경우(예: 설명 패널만 지우고 목업이 남음 — 남은 쪽이 있어 위 누락 목록에 안 잡힌다)도 부분 삭제
      if (kind === 'apply') {
        const seen = new Set(partial.map((x) => x.split('(')[0]));
        const items = [...new Set(plan.entries.filter((e) => e.screen).map((e) => `${e.item}\u0000${e.screen}`))];
        for (const k of items) {
          const [item, screen] = k.split('\u0000');
          const info = snap.itemInfo(root, record, item);
          const del = deletedByRoom.get(String(info.section));
          if (!del || !del.has(screen) || seen.has(`${item} ${screen}`)) continue;
          const all = info.kind === '3' ? ['page', 'map'] : info.kind === 'B' ? ['descmd'] : ['article', 'desc'];
          const left = screenLeftovers(root, record, info, screen, s1.components);
          if (left.length && left.length < all.length) partial.push(`${item} ${screen}(남은 구성물: ${left.join('·')})`);
        }
      }
      if (missing.length) failures.push(`필수 구성물 없음(선언한 화면의 구성물이 존재하지 않는다): ${missing.join(', ')}`);
      if (notDeleted.length) failures.push(`삭제로 인정하지 않음 — 이 작업의 반영 이벤트(이번 대상 섹션 ${targetRooms ? targetRooms.join(', ') : '-'}의 apply)에 그 화면의 삭제가 없다(바인딩으로 삭제하고 그 섹션이 이번에 반영해야 한다): ${notDeleted.join(', ')}`);
      if (partial.length) failures.push(`부분 삭제 — 화면을 지울 때는 그 화면의 구성물을 모두 지운다: ${partial.join(', ')}`);
      const unchanged = plan.entries.filter((e) => e.component !== 'channel-assets' && !e.isNew && s1.components[e.key] !== undefined && s1.components[e.key] === e.base);
      const assets = plan.entries.filter((e) => e.component === 'channel-assets');
      const assetsUnchanged = assets.length && assets.every((e) => s1.components[e.key] === e.base);
      const byScreen = {};
      for (const e of unchanged) (byScreen[e.screen] = byScreen[e.screen] || []).push(e.component);
      const lines = Object.entries(byScreen).map(([sc, comps]) => `${sc}: ${comps.join('·')}`);
      if (assetsUnchanged) lines.push(`공통 자원·화면 밖 부분(${assets.map((e) => e.item).join(', ')})`);
      if (lines.length) failures.push(`선언했으나 그대로인 구성물(기준 ${plan.base} 대비 바뀌지 않음) — ${lines.join(' / ')}`);
      const outsideDecl = changed.filter((k) => !declared.has(k) && !scopeViolations.includes(k));
      if (outsideDecl.length) failures.push(`선언 밖 변경(\`living work plan <토큰> --add\`로 명시적으로 추가한 뒤 다시): ${outsideDecl.join(', ')}`);
    } else if (changed.length) {
      failures.push(`선언 없는 체크포인트는 저작물 변경이 없을 때만 만든다 — ${ref.from} 이후 바뀐 구성물: ${changed.join(', ')}(\`living work plan\`으로 변경 의도를 선언한다)`);
    }
  }

  // 수동 확인 항목
  const confirms = parseList(opts.confirms, '--confirm');
  if (confirms.length && (typeof opts.confirmedBy !== 'string' || !opts.confirmedBy.trim())) throw new GateError('--confirm에는 --confirmed-by <이름>이 필요하다 — 사람이 결과를 확인했다는 선언이다(증명이 아니다).', 1);
  if (confirms.length && (typeof opts.evidence !== 'string' || !opts.evidence.trim())) throw new GateError('--confirm에는 --evidence "<메모>"가 필요하다(`living confirm`과 같다 — 무엇을 보고 확인했는가).', 1);
  const planResults = plan ? plan.results : [];
  const resultIds = planResults.flatMap((r) => [r.id, r.obligation].filter(Boolean));
  const unknownConfirm = confirms.filter((c) => !resultIds.includes(c));
  if (unknownConfirm.length) throw new GateError(`--confirm ${unknownConfirm.join(',')}: 열린 선언의 "확인할 결과" 항목이 아니다(${resultIds.join(', ') || '없음'}) — 다른 작업·이미 닫힌 선언의 의무는 \`living confirm <ob-id>\`로 확인한다.`, 1);
  const confirmedResults = planResults.filter((r) => confirms.includes(r.id) || (r.obligation && confirms.includes(r.obligation)));
  const confirmObs = confirmedResults.map((r) => r.obligation).filter(Boolean);
  if (confirmObs.length) obligations.precheckCheckpointConfirm(root, record, confirmObs, work.id); // 검증기 전에 — 실패하면 체크포인트를 만들지 않는다

  // 반영 항목(§4-12): 이 선언에 연결된 항목만 체크포인트에서 반영 확인할 수 있다(그 밖은 `living queue resolve`). 해결 내용·근거가 빈 묶음은 확인 대기로 남는다
  const reflections = require('./reflections');
  const links = plan && plan.queueItems ? plan.queueItems : [];
  const split = reflections.splitResolves(opts.resolves || []);
  if (split.ok.length || split.left.length) {
    // queueItemId로 부른 것도 rf 번호로 맞춘다
    const r0 = obligations.read(root);
    const list = r0.ledger ? r0.ledger.reflections || [] : [];
    for (const g of [...split.ok, ...split.left]) g.id = (reflections.find(list, g.id) || { id: g.id }).id;
  }
  const strangers = [...split.ok, ...split.left].filter((g) => !links.some((l) => l.id === g.id));
  if (strangers.length) throw new GateError(`--resolve ${strangers.map((g) => g.id).join(',')}: 이 선언에 연결된 반영 항목이 아니다(연결: ${links.map((l) => l.id).join(', ') || '없음'}) — 다른 항목은 \`living queue resolve\`로 확인한다.`, 1);
  if (split.ok.length && (typeof opts.confirmedBy !== 'string' || !opts.confirmedBy.trim())) throw new GateError('--resolve에는 --confirmed-by <이름>이 필요하다 — 사람의 반영 확인이다.', 1);
  if (split.ok.length) {
    const r = obligations.read(root);
    if (r.kind !== 'ok' || r.ledger.state !== 'started') throw new GateError(`--resolve 거부 — ${r.problem || `확인 의무 장부가 "${obligations.STATE_LABEL[r.ledger.state] || r.ledger.state}"이다`}`, r.kind === 'damaged' || r.kind === 'pending' ? 2 : 1);
    for (const g of split.ok) {
      const scope = g.scope;
      const rf = reflections.find(r.ledger.reflections || [], g.id);
      if (rf && scope) reflections.targetsWith(rf, record, scope); // 대상 형식·좁히기 거부는 검증기 전에
    }
  }

  if (failures.length) throw new GateError(`체크포인트 거부 — 확인을 통과하지 못했다(생성하지 않았다):\n- ${failures.join('\n- ')}`, 1, { failures });

  // 검증기(종류별: 반영 전 = 반영용 --operation / 빌드 전 = 빌드용)
  const verifications = [];
  {
    const list = verifiersFor(root, record, work.scope, kind, operation, targetRooms || [], manifestScope, opts.expect);
    if (kind === 'apply') {
      const covered = new Set(list.map((v) => v.room));
      const uncovered = targetRooms.filter((r) => !covered.has(r));
      if (uncovered.length) throw new GateError(`체크포인트 거부 — 대상 섹션 ${uncovered.join(', ')}의 검증 입력이 작업 범위에 없다(범위 ${work.scope.join(', ')}).`, 1);
    }
    const failed = [];
    for (const v of list) {
      const r = runVerifier(v.label, v.args);
      verifications.push({ item: v.item, room: v.room, label: v.label, ok: r.ok });
      if (!r.ok) failed.push(`${v.label}: 종료 ${r.status}${r.failures.length ? ` — ${r.failures.slice(0, 5).join(' / ')}` : r.stderr ? ` — ${r.stderr}` : ''}`);
    }
    if (failed.length) throw new GateError(`체크포인트 거부 — ${kind === 'apply' ? '반영용' : '빌드용'} 검증기 실패(생성하지 않았다):\n- ${failed.join('\n- ')}`, 1, { failures: failed });
  }
  testpoint.hit('checkpoint:after-verify');

  // 스냅숏 재확인
  const s2 = snap.take(root, record, work.scope, { operation });
  const moved = [...snap.fileDifferences(s1.files, s2.files), ...snap.bindingDifferences(s1.binding, s2.binding, bindingDir)];
  if (moved.length) throw new GateError(`중단 — 검증 중 입력이 바뀜 — 재시도한다(체크포인트를 만들지 않았다): ${moved.slice(0, 10).join(', ')}`, 2);

  // 확인 항목(자동 대조 / 수동 확인 / 미검증) — 형식 검증과 결과 확인은 별개 항목
  const items = [];
  if (plan) {
    for (const e of plan.entries) {
      items.push({ id: e.key, kind: 'auto', check: deletedKeys.has(e.key) ? '선언대로 삭제됨(이 작업이 반영하는 바인딩 화면 삭제)' : e.isNew ? '신규 — 존재·형식만 확인(자동 이행 확인 없음)' : '선언 이행(기준 대비 변경)', base: e.base, current: s1.components[e.key] === undefined ? null : s1.components[e.key] });
    }
  }
  for (const v of verifications) items.push({ id: `verify:${v.item}`, kind: 'auto', check: `형식 검증 — ${v.label}` });
  if (plan) {
    for (const r of plan.results) {
      if (confirmedResults.includes(r)) items.push({ id: r.id, obligation: r.obligation || null, kind: 'manual', text: r.text, by: opts.confirmedBy.trim(), at: new Date().toISOString(), evidence: opts.evidence ? String(opts.evidence) : null });
      else items.push({ id: r.id, obligation: r.obligation || null, kind: 'unverified', text: r.text });
    }
  }

  // 확인 대기(필요조건): 연결 항목의 대상 섹션·앵커 화면이 기준(직전 체크포인트 또는 기준선) 대비 실제로 바뀌었는가 — 기획은 히스토리만의 변경을 빼고 본다
  const queueReady = links.map((l) => ({ id: l.id, changed: reflections.changedSince(root, record, l, ref, s2) })).filter((x) => x.changed.length);
  const queueStill = links.filter((l) => !queueReady.some((x) => x.id === l.id)).map((l) => l.id);

  return {
    queueReady,
    queueStill,
    queueResolves: split.ok,
    queueLeft: split.left,
    queueBy: opts.confirmedBy ? String(opts.confirmedBy).trim() : null,
    kind, operation, targetRooms, approvedScreens, inherited, plan, snapshot: s2, items, verifications, changed,
    ledgerConfirm: confirmObs.length ? { ids: confirmObs, by: opts.confirmedBy.trim(), evidence: opts.evidence ? String(opts.evidence) : null, record } : null,
    record
  };
}

/** 체크포인트 기록을 쓴다(호출자가 프로젝트 잠금을 쥔다). 열린 선언은 닫힌다. */
function saveCheckpoint(root, workId, made) {
  const existing = listCheckpoints(root, workId);
  const n = existing.length ? Math.max(...existing.map((c) => c.n)) + 1 : 1;
  // 확인 의무 장부(계약 §3-4-5): 재개방을 다시 계산해 기록하고, 같은 작업의 열린 선언의 --confirm을 장부 확인으로 남긴다(체크포인트 스냅숏 = 확인 대상)
  if (made.record) refreshLedger(root, made.record);
  const ledgerConfirmed = made.ledgerConfirm
    ? obligations.confirm(root, made.ledgerConfirm.record, made.ledgerConfirm.ids.join(','), { by: made.ledgerConfirm.by, evidence: made.ledgerConfirm.evidence, via: 'checkpoint', checkpoint: `${workId}#${n}`, snapshot: made.snapshot, exceptWork: workId })
    : [];
  const record = {
    id: `${workId}#${n}`,
    n,
    kind: made.kind,
    at: new Date().toISOString(),
    operation: made.operation,
    targetRooms: made.targetRooms,
    approvedScreens: made.approvedScreens,
    inheritedFrom: made.inherited,
    declaration: made.plan ? { ...made.plan, closedAt: new Date().toISOString() } : null,
    items: made.items,
    counts: countKinds(made.items),
    snapshot: made.snapshot
  };
  // 반영 항목(§4-12): 확인 대기·반영 확인을 한 번의 장부 쓰기로(체크포인트 스냅숏 = 확인 대상의 점검 상태)
  const queue = made.queueReady && (made.queueReady.length || made.queueResolves.length)
    ? require('./reflections').applyCheckpoint(root, made.record, { workId, ckId: `${workId}#${n}`, ready: made.queueReady, resolves: made.queueResolves, by: made.queueBy, snapshot: made.snapshot })
    : { ready: [], resolved: [], failed: [] };
  if (made.queueReady) {
    record.queue = { ready: queue.ready, resolved: queue.resolved, failed: queue.failed, unchanged: made.queueStill, left: made.queueLeft };
  }
  writeJson(path.join(ckDir(root, workId), `${String(n).padStart(4, '0')}.json`), record);
  if (made.plan) fs.rmSync(planFile(root, workId), { force: true });
  record.ledgerConfirmed = ledgerConfirmed.map((o) => o.id);
  return record;
}

/** 잠금 안: 장부의 재개방을 다시 계산해 기록한다(장부가 없거나 손상·유실이면 건드리지 않는다 — 조회·doctor·빌드가 알린다). 끊김 복구 기록도 덧붙인다. */
function refreshLedger(root, record) {
  const r = obligations.read(root);
  if (r.kind !== 'ok') return [];
  obligations.applyRepair(root, r);
  const reopened = obligations.persistReopen(root, record, r.ledger);
  const recheck = require('./reflections').persistRecheck(root, record, r.ledger); // 반영 항목 재확인 필요(§4-12)
  if (reopened.length || recheck.length) obligations.save(root, r.ledger, `reopen:${[...reopened, ...recheck].join(',')}`);
  return reopened;
}

function countKinds(items) {
  const counts = { auto: 0, manual: 0, unverified: 0 };
  for (const i of items) counts[i.kind] += 1;
  return counts;
}

function summary(ck) {
  return {
    id: ck.id,
    kind: ck.kind === 'apply' ? '반영 전' : '빌드 전',
    operation: ck.operation || undefined,
    targetRooms: ck.targetRooms || undefined,
    approvedScreens: ck.approvedScreens || undefined,
    inheritedFrom: ck.inheritedFrom || undefined,
    declared: !!ck.declaration,
    counts: ck.counts,
    countsLabel: Object.entries(ck.counts).map(([k, v]) => `${KIND_LABEL[k]} ${v}`).join(' · '),
    unverified: ck.items.filter((i) => i.kind === 'unverified').map((i) => ({ id: i.id, text: i.text })),
    manual: ck.items.filter((i) => i.kind === 'manual').map((i) => ({ id: i.id, text: i.text, by: i.by, at: i.at, evidence: i.evidence }))
  };
}

// ---------------------------------------------------------------- 빌드·반영 연동(관문 세션이 부른다)

const RESUME = (op) => `선언 없는 반영 전 재체크포인트(\`living checkpoint <토큰> --for apply --operation ${op}\`)로 재개한다`;


/**
 * 빌드의 기획 입력 대조(계약 §3-4-5, 2026-10-03 · §2-1 2026-10-23): `--desc`·`--desc-dir`가 있으면 마지막 빌드 전 체크포인트가 프로젝트 기획서 `2`를 덮어야 한다.
 * 흐름 A: `--desc` JSON(프로젝트 기획서 전체의 export — 종류별로 거르는 것은 빌드가 한다)의 정규화 해시 = 체크포인트의 `spec-verify export` 전체 해시.
 * 흐름 B: `--desc-dir`의 실제 경로 = 체크포인트가 덮는 기획 폴더(`2`). 기획 입력이 없는 임시 내보내기(`--desc` 없음)는 `3/{종류}`만 덮어도 된다. data: { desc, descDir, channelDir }.
 */
function checkBuildInput(root, ck, data) {
  if (!data || (!data.desc && !data.descDir)) return;
  const inputs = (ck.snapshot && ck.snapshot.inputs) || [];
  const channelReal = data.channelDir ? realish(path.resolve(String(data.channelDir))) : null;
  const pub = inputs.find((i) => i.item.startsWith('3/') && i.rel && channelReal && realish(path.join(root, i.rel)) === channelReal);
  if (!pub) throw new GateError(`중단 — 기획 입력 대조: 빌드 퍼블 폴더(${data.channelDir})가 체크포인트(${ck.id})의 3/{종류} 범위 항목에 없다.`, 2);
  const item = '2';
  const plan = inputs.find((i) => i.item === item);
  if (!plan || !plan.rel) {
    throw new GateError(`중단 — 기획 입력의 원본이 체크포인트 범위에 없다(체크포인트 ${ck.id}의 범위: ${(ck.snapshot.items || []).join(', ') || '없음'}) — ${item}을 포함한 작업으로 체크포인트를 만든다(리뷰 문서도 같은 디스크립션을 보여 주므로 --draft여도 예외 없음).`, 2);
  }
  if (data.desc) {
    if (plan.kind !== 'A') throw new GateError(`중단 — --desc는 흐름 A(기획서 파일)의 export JSON인데 체크포인트의 ${item}(${plan.rel})은 ${plan.kind === 'B' ? '흐름 B 기획섹션 폴더' : '기획 입력이 아니다'} — 흐름 B는 --desc-dir을 쓴다.`, 2);
    const expected = ck.snapshot.exports && ck.snapshot.exports[item];
    if (!expected) throw new GateError(`중단 — 체크포인트(${ck.id})에 ${item}의 export 해시가 없다 — 다시 \`living checkpoint\`를 만든다.`, 2);
    let value;
    try {
      value = JSON.parse(fs.readFileSync(path.resolve(String(data.desc)), 'utf8'));
    } catch (err) {
      throw new GateError(`중단 — --desc를 읽지 못했다(${data.desc}): ${err.message}`, 2);
    }
    const got = snap.exportHashOf(value);
    if (got !== expected) {
      throw new GateError(`중단 — --desc(${data.desc})의 내용이 체크포인트(${ck.id})가 기록한 기획 원본(${plan.rel})의 export와 다르다(정규화 해시 ${got} / 체크포인트 ${expected}) — 기획 원본에서 다시 \`spec-verify export --out\`한 JSON을 쓰거나, 원본을 고쳤다면 \`living checkpoint\`를 다시 만든다. 도구 갱신(\`living upgrade\`)으로 내보내기 형식이 바뀌었을 수 있다 — 갱신 전에 만든 체크포인트라면 \`work end\`로 작업을 끝내고 새 작업(\`work start\`)에서 체크포인트를 다시 만든다(\`upgrade\`는 열린 작업 등록이 있으면 거부하므로 갱신은 작업을 끝낸 뒤에 한다).`, 2);
    }
    return;
  }
  if (plan.kind !== 'B') throw new GateError(`중단 — --desc-dir은 흐름 B 기획섹션 폴더인데 체크포인트의 ${item}(${plan.rel})은 흐름 A 기획서 파일이다 — 흐름 A는 --desc를 쓴다.`, 2);
  const want = realish(path.join(root, plan.rel));
  const got = realish(path.resolve(String(data.descDir)));
  // 흐름 B(계약 §2-1): 기획섹션 폴더 자체(한 폴더) 또는 그 안의 빌드 종류 하위 폴더(`<기획섹션>/<종류>`)
  const kind = require('./layout').kindOfItem(pub.item);
  if (want !== got && got !== path.join(want, kind || '')) throw new GateError(`중단 — --desc-dir(${got})이 체크포인트(${ck.id})가 덮는 기획서(${item}) 기획섹션 폴더(${want}) 또는 그 안의 ${kind} 폴더가 아니다.`, 2);
}

/**
 * 관문 세션의 확인 함수. point:
 *   'build:start' / 'build:publish' — 마지막 체크포인트가 빌드 전이고 현재 입력(저작·바인딩)이 그 스냅숏과 같아야 한다
 *   'apply:①' — 마지막 체크포인트가 같은 작업의 반영 전, 요청 섹션 ⊆ 대상 섹션, 반영 이벤트 화면 ⊆ 승인 화면, 입력 = 체크포인트
 *   'apply:②' / 'apply:③' — 저작 입력 = 체크포인트, 바인딩 = 체크포인트 + 이 호출이 추가한 텍스트
 */
function makeChecker(ctx) {
  const { root, record, workId, auto } = ctx;
  const bindingDir = path.join(root, record.binding);
  let ck = null;
  let ledger = null;
  let recordedBuild = null; // 이 빌드의 예외 승인 기록(발행 직전 재검사가 같은 값으로 장부를 확인한다)
  /**
   * 빌드 채널의 확인 의무(계약 §3-4-5, 2026-10-08): 미검증 = 그 채널 장부의 열린 의무(재개방 포함). 장부가 없거나 "불명"·손 편집이면
   * 최종본은 거부(빌드가 판정), 검토본은 경고. 시작할 때 재개방을 잠금 안에서 기록한 뒤 상태를 읽는다.
   */
  const buildLedger = (data) => {
    const inputs = (ck.snapshot && ck.snapshot.inputs) || [];
    const channelReal = data && data.channelDir ? realish(path.resolve(String(data.channelDir))) : null;
    const pub = inputs.find((i) => i.item.startsWith('3/') && i.rel && channelReal && realish(path.join(root, i.rel)) === channelReal);
    const channel = pub ? require('./layout').kindOfItem(pub.item) : null; // 빌드하는 퍼블 종류(front|admin)
    require('./lock').withProjectLock(root, 'build (확인 의무 재계산)', () => refreshLedger(root, record));
    const st = obligations.status(root, record, { channel });
    // 반영 항목(§4-12): 빌드 채널의 대기·확인 대기·재확인 필요(그 버전 범위 제외는 통과)와 짝 항목 — 예외 승인과 별개의 차단
    const r = obligations.read(root);
    const rv = r.ledger ? require('./reflections').buildView(root, record, r.ledger, { channel, version: data ? data.version || null : null }) : { items: [], blocking: [], pairs: [], pairBlocking: [], undeterminable: [] };
    return { channel, ...st, reflections: rv };
  };
  const withLedger = (sum) => {
    if (!ledger) return sum;
    const open = ledger.items.filter((i) => i.state === 'open');
    return {
      ...sum,
      obligations: ledger,
      reflections: ledger.reflections,
      undeterminable: ledger.items.filter((i) => i.undeterminable).map((i) => ({ id: i.id, text: i.text, reason: i.undeterminable })),
      unverified: open.map((i) => ({ id: i.id, text: i.text, screens: i.screens, reopened: i.reopened, changed: i.changed, undeterminable: i.undeterminable })),
      manual: ledger.items.filter((i) => i.state === 'confirmed').map((i) => ({ id: i.id, text: i.text, by: i.confirmed.by, at: i.confirmed.at, evidence: i.confirmed.evidence }))
    };
  };
  const need = (what) => {
    if (auto || !workId) throw new GateError(`중단 — ${what}에는 작업 토큰(--work)과 그 작업의 체크포인트가 필요하다(\`living work start\` → \`living work plan\` → \`living checkpoint\`).`, 2);
    const last = lastCheckpoint(root, workId);
    if (!last) throw new GateError(`중단 — ${what}: 이 작업에 체크포인트가 없다 — 편집을 마치고 \`living checkpoint\`를 만든다.`, 2);
    return last;
  };
  const compare = (point, appended = '') => {
    const now = snap.take(root, record, ck.snapshot.items, { operation: ck.operation });
    const diffs = [...snap.fileDifferences(ck.snapshot.files, now.files), ...snap.bindingDifferences(ck.snapshot.binding, now.binding, bindingDir, appended)];
    return diffs;
  };
  return {
    check(point, data = {}) {
      if (point === 'build:start' || point === 'build:publish') {
        if (!ck) {
          const last = need('빌드');
          if (last.kind !== 'build') throw new GateError(`중단 — 빌드: 마지막 체크포인트(${last.id})가 반영 전 체크포인트다 — 빌드에는 빌드 전 체크포인트(\`living checkpoint <토큰>\`)가 필요하다.`, 2);
          ck = last;
        }
        const diffs = compare(point);
        if (!diffs.length) checkBuildInput(root, ck, data); // 기획 입력 대조 — 시작과 공개 직전 둘 다
        if (!diffs.length && point === 'build:start') {
          testpoint.hit('checkpoint:build-started');
          ledger = buildLedger(data);
        }
        if (diffs.length) {
          throw new GateError(
            point === 'build:start'
              ? `중단 — 체크포인트(${ck.id}) 이후 변경됨 — 편집을 마치고 \`living checkpoint\`를 다시 만든다: ${diffs.slice(0, 10).join(', ')}`
              : `중단 — 공개 직전 입력 재확인 실패 — 빌드 중 입력이 바뀌었다(체크포인트 ${ck.id}). 산출물을 만들지 않았다: ${diffs.slice(0, 10).join(', ')}`,
            2
          );
        }
        return withLedger(summary(ck));
      }
      if (point === 'apply:①') {
        const last = need('반영(binding apply)');
        if (last.kind !== 'apply') throw new GateError(`중단 — 반영: 마지막 체크포인트(${last.id})가 빌드 전 체크포인트다 — 반영 전 체크포인트(\`living checkpoint <토큰> --for apply --operation ${data.operation}\`)가 필요하다.`, 2);
        if (last.operation !== data.operation) throw new GateError(`중단 — 반영: 마지막 반영 전 체크포인트(${last.id})는 다른 작업(${last.operation})의 것이다 — 작업 ${data.operation}의 반영 전 체크포인트가 필요하다(승계 없음).`, 2);
        const outsideRooms = (data.rooms || []).filter((r) => !last.targetRooms.includes(String(r)));
        if (outsideRooms.length) throw new GateError(`중단 — 반영: --check로 요청한 섹션 ${outsideRooms.join(', ')}이 체크포인트(${last.id})의 대상 섹션(${last.targetRooms.join(', ')}) 밖이다.`, 2);
        ck = last;
        const diffs = compare(point);
        if (diffs.length) throw new GateError(`중단 — 반영 중 대조 ①(첫 내부 쓰기 전) 실패 — 체크포인트(${ck.id}) 이후 입력이 바뀌었다. 아무것도 기록하지 않았다: ${diffs.slice(0, 10).join(', ')}. ${RESUME(data.operation)}.`, 2);
        const screens = applyScreens(bindingDir, data.manifest);
        const outsideScreens = screens.filter((s) => !last.approvedScreens.includes(s));
        if (outsideScreens.length) throw new GateError(`중단 — 반영: manifest 반영 이벤트의 화면 ${outsideScreens.join(', ')}이 승인 화면 집합(${last.approvedScreens.join(', ')}) 밖이다.`, 2);
        return summary(ck);
      }
      if (point === 'apply:②' || point === 'apply:③') {
        if (!ck) throw new GateError(`중단 — 반영 중 대조 ${point}: ①을 거치지 않았다.`, 2);
        if (point === 'apply:②' && data.room !== undefined) testpoint.hit(`checkpoint:②:${data.room}`);
        const diffs = compare(point, data.appended || '');
        if (diffs.length) {
          throw new GateError(
            `중단 — 반영 중 대조 ${point === 'apply:②' ? '②(검증기 실행 직전)' : '③(로그 기록 직전)'} 실패 — 체크포인트(${ck.id}) 이후 입력이 바뀌었다: ${diffs.slice(0, 10).join(', ')}. ` +
              `이 섹션은 기록하지 않았다 — 앞 섹션까지만 기록된 부분 성공일 수 있다. ${RESUME(ck.operation)}.`,
            2
          );
        }
        return null;
      }
      throw new GateError(`알 수 없는 체크포인트 대조 지점: ${point}`, 2);
    },
    /**
     * 빌드 예외 승인 기록(**발행 전** — 계약 §3-4-5 "빌드" 순서) — 장부를 닫지 않는다. 그 빌드 한 번(버전 이름·입력·산출물 지문·빌드 id)의 기록.
     * 승인 대상이 장부에 없거나 열린 의무가 아니면 아무것도 기록하지 않고 던진다(빌드 중단 — 건너뛰지 않는다).
     */
    recordBuild(info) {
      if (!info || !info.accepted || !info.accepted.length) return [];
      // 빌드 입력 지문 = 이 빌드가 대조한 체크포인트 스냅숏(입력 파일·바인딩·기획 입력 export)의 해시
      const input = ck ? snap.hashJson({ checkpoint: ck.id, files: ck.snapshot.files, binding: ck.snapshot.binding, exports: ck.snapshot.exports || {} }) : null;
      // 출력 위치(발행 여부 표시용) — 프로젝트 안이면 프로젝트 기준 상대 경로, 밖이면 절대 경로(프로젝트 폴더를 옮겨도 읽히게)
      const outAbs = info.build && info.build.outDir ? realish(path.resolve(String(info.build.outDir))) : null;
      const outDir = outAbs ? (outAbs === realish(root) || outAbs.startsWith(`${realish(root)}${path.sep}`) ? require('./record').relPosix(realish(root), outAbs) || '.' : outAbs) : undefined;
      recordedBuild = { ...info.build, ...(outDir !== undefined ? { outDir } : {}), checkpoint: ck ? ck.id : null, input };
      testpoint.hit('build:before-accept-record');
      const ids = require('./lock').withProjectLock(root, 'build (예외 승인 기록)', () => obligations.recordAccepted(root, record, info.accepted, recordedBuild));
      testpoint.hit('build:after-accept-record');
      return ids;
    },
    /** 발행 기록(계약 §4-8 "발행 안전"): 프로젝트 잠금 안에서 `.living/publish.journal.jsonl`에 덧붙인다. */
    recordPublish(entry) {
      return require('./lock').withProjectLock(root, `build (발행 기록 ${entry.type})`, () => require('./publication').append(root, entry));
    },
    /** 발행 직전 재검사: 현재 장부를 다시 읽어 상태·승인 기록·(최종본) 열린 의무를 확인한다. 어긋나면 던진다(발행하지 않는다). 시작 때 읽어 둔 값을 쓰지 않는다. */
    verifyBuild(info) {
      return require('./lock').withProjectLock(root, 'build (발행 직전 장부 재확인)', () =>
        obligations.verifyBuild(root, record, { accepted: (info && info.accepted) || [], build: recordedBuild, final: !!(info && info.final), channel: ledger ? ledger.channel : null, version: info && info.version ? info.version : null })
      );
    },
    /**
     * 빌드별 화면 소스 지문(§4-8 "빌드 보강", 2026-10-12): 이 빌드가 대조한 체크포인트 스냅숏에서 그 종류 화면들의 두 섹션(기획서 2 · 그 종류 퍼블) 화면별 지문 — 발행 의도 기록(`publish.journal.jsonl`)에 싣는다.
     * 오래된 큐 판정(§4-12 ⓒ)이 기준 버전의 지문으로 쓴다. 체크포인트 범위 밖 섹션은 partial로 적는다.
     */
    sources(info) {
      if (!ck) return null;
      const channel = (ledger && ledger.channel) || (info && info.channel) || null;
      if (!channel || !require('./layout').kindOf(record, channel)) return null;
      return require('./sources').screenSources(root, record, channel, ck.snapshot, { resourcesOf: obligations.resourcesOf, pageFileOf: obligations.pageFileOf });
    },
    /** 최종 발행 뒤: 반영됨 항목에 처음 들어간 최종 빌드 버전을 기록한다(§4-12). 실패해도 발행은 끝났다 — 호출자가 경고로 알린다. */
    recordIncluded(info) {
      const channel = (ledger && ledger.channel) || (info && info.channel) || null;
      return require('./lock').withProjectLock(root, 'build (반영 항목 포함 버전 기록)', () => require('./reflections').recordIncluded(root, record, { channel, version: info.version, buildId: info.buildId }));
    },
    info() {
      if (ck) return withLedger(summary(ck));
      if (auto || !workId) return null;
      const last = lastCheckpoint(root, workId);
      return last ? summary(last) : null;
    }
  };
}

module.exports = {
  legacyBaseline, KIND_LABEL, recordBaseline, listCheckpoints, lastCheckpoint, reference, openPlan, planWork, applyScreens, pendingRooms,
  createCheckpoint, saveCheckpoint, summary, makeChecker, channelOfScreen, refreshLedger
};
