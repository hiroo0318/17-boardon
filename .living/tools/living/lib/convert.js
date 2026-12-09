'use strict';

const fs = require('node:fs');
const path = require('node:path');
const record = require('./record');
const { GateError } = record;

/**
 * 이전 구조(채널마다 기획서 — 기록 형식 1) → 새 구조(프로젝트 기획서 하나 + 퍼블 종류 Front·Admin — 형식 2) 전환(계약 §2-1 "기존 기록 전환", 2026-10-23).
 * `living upgrade <프로젝트> [--preview] [--kind <채널>=front|admin …] --confirmed-by <이름> --evidence "<메모>"`가 부른다.
 *
 *   ① 전환 전 조건 — 열린 작업 등록(선언 포함)·진행 중 바인딩 작업(manifest)·보류 치환·열린 반영 항목(대기·확인 대기·재확인 필요)·
 *      화면 없는(채널 단위) 열린 확인 의무·끊긴 장부(손상·판정 보류·유실)가 없어야 한다. 채널마다 기획서가 다르면(합칠 기획서가 둘 이상) 거부한다 —
 *      기획서를 하나로 합치는 것은 사람이 한다.
 *   ② 옛 기록 원형 보존 — `.living/legacy-channel/{시각}/`에 기록·장부·장부 쓰기 기록·발행 기록·작업 기록을 그대로 복사(장부·쓰기 기록은 옮긴다).
 *      발행 기록(`publish.journal.jsonl`)·작업 기록(`history/`)은 제자리에도 남긴다(직전 업로드본 `--prev`·`handoff verify` 연결) — 그 안의 소스 지문은
 *      이전 형식(`living-sources/1`)이라 오래된 큐 판정의 비교에 쓰지 않는다(§2-1 "비교에 쓰지 않는다").
 *   ③ 새 기준선 — 새 기록을 검사(형식·바인딩 읽기)한 뒤 장부를 새로 시작한다(`obligations start`와 같이 확인자·증거 필수).
 *      **화면 단위** 확인 의무만 새 키로 옮긴다: 확인됨은 "닫힘 유지"(지문은 지금 입력에서 새로 뜬다 — 재해석하지 않는다, "이전 구조에서 확인됨" 표시),
 *      열림·철회는 그대로. 화면 없는(채널 단위) 의무·전체 해시·닫힌 반영 항목은 옮기지 않고 보존만 한다.
 * 플랫폼 기존 데이터는 범위 밖이다.
 */
const LEGACY_DIR = 'legacy-channel';
const KINDS = ['front', 'admin'];

/** 전환 계획(읽기 전용 — 미리보기와 적용이 같은 계산을 쓴다). 반환 { settings, newRecord, blockedBy:[], carry, notes }. */
function plan(root, legacy, { kindMap = {} } = {}) {
  const blockedBy = [];
  const notes = [];
  const chans = legacy.channels || [];
  const mapped = chans.map((c) => ({ c, kind: kindMap[c.name] || (KINDS.includes(c.name) ? c.name : null) }));
  for (const m of mapped) if (!m.kind) blockedBy.push(`채널 ${m.c.name}을 퍼블 종류 Front/Admin 중 무엇으로 볼지 정해야 한다 — \`--kind ${m.c.name}=front\` 또는 \`--kind ${m.c.name}=admin\``);
  const bad = Object.entries(kindMap).filter(([, k]) => !KINDS.includes(k));
  for (const [n, k] of bad) blockedBy.push(`--kind ${n}=${k}: 퍼블 종류는 front·admin뿐이다`);
  const unknownMap = Object.keys(kindMap).filter((n) => !chans.some((c) => c.name === n));
  for (const n of unknownMap) blockedBy.push(`--kind ${n}=…: 기록에 없는 채널이다`);
  const dup = KINDS.filter((k) => mapped.filter((m) => m.kind === k).length > 1);
  for (const k of dup) blockedBy.push(`채널 ${mapped.filter((m) => m.kind === k).map((m) => m.c.name).join('·')}이 모두 ${k}가 된다 — 퍼블 종류마다 채널 하나만 옮긴다`);
  const plans = [...new Set(chans.map((c) => c.plan).filter(Boolean))];
  if (plans.length > 1) blockedBy.push(`채널마다 기획서가 다르다(${plans.join(', ')}) — 기획서는 프로젝트 하나다. 사람이 하나로 합친 뒤(같은 경로를 쓰게) 전환한다`);
  const publish = {};
  for (const m of mapped) if (m.kind) publish[m.kind] = { dir: m.c.publish || null, prefixes: (m.c.prefixes || []).slice() };
  const settings = { flow: legacy.flow, plan: plans[0] || null, publish };
  const { channels: _c, schema: _s, ...rest } = legacy;
  const newRecord = { ...rest, schema: record.SCHEMA, plan: settings.plan, publish };
  if (!blockedBy.length) {
    const problems = record.validate({ ...newRecord, state: 'ready' });
    if (problems.length) blockedBy.push(`새 기록 형식 검사 실패: ${problems.join(', ')}`);
  }
  // 열린 작업·진행 중인 일
  const active = path.join(root, '.living', 'active');
  const works = fs.existsSync(active) ? fs.readdirSync(active).filter((n) => !n.startsWith('.')) : [];
  if (works.length) blockedBy.push(`열린 작업 등록(선언 포함)이 있다(${works.join(', ')}) — \`work end\`로 끝낸 뒤 전환한다`);
  // 장부
  const O = require('./obligations');
  const r = O.read(root);
  const carry = { obligations: [], dropped: [], reflections: 0, queueItems: 0, ledgerKind: r.kind, ledgerState: r.ledger ? r.ledger.state : null };
  if (r.kind === 'damaged' || r.kind === 'pending' || r.kind === 'lost' || (r.ledger && r.ledger.state === 'lost')) {
    blockedBy.push(`확인 의무 장부가 ${r.kind === 'damaged' ? '손상' : r.kind === 'pending' ? '판정 보류' : '유실'} 상태다(${r.problem || ''}) — 먼저 \`living obligations ${r.kind === 'damaged' ? 'restore' : r.kind === 'pending' ? 'resolve-intent' : 'resurvey'}\`로 정리한다`);
  } else if (r.ledger) {
    const openRf = (r.ledger.reflections || []).filter((x) => ['waiting', 'ready', 'recheck'].includes(x.state));
    if (openRf.length) blockedBy.push(`열린 반영 항목이 있다(${openRf.map((x) => `${x.id} ${x.state}`).join(', ')}) — 반영 확인·철회로 닫은 뒤 전환한다(옛 형식 반영 항목은 새 구조로 옮기지 않는다)`);
    carry.reflections = (r.ledger.reflections || []).length;
    for (const ob of r.ledger.items || []) {
      if ((ob.screens || []).length) carry.obligations.push(ob.id);
      else if (ob.state === 'open') blockedBy.push(`화면 없는(채널 ${ob.channel} 단위) 열린 확인 의무 ${ob.id} "${ob.text}"가 있다 — 확인·철회한 뒤 전환한다(채널 단위 의무는 새 구조로 옮기지 않는다)`);
      else carry.dropped.push(ob.id);
    }
  }
  if (r.kind === 'none' || (r.ledger && r.ledger.state === 'unknown')) notes.push('지금 장부가 "확인 상태 불명"이다 — 전환은 `obligations start`와 같은 절차로 새 장부를 시작한다(확인자·증거가 그 판단을 기록한다).');
  if (plans.length === 1 && chans.some((c) => !c.plan)) notes.push(`기획서가 없던 채널(${chans.filter((c) => !c.plan).map((c) => c.name).join(', ')})도 프로젝트 기획서 ${plans[0]}를 함께 쓴다`);
  const renames = mapped.filter((m) => m.kind && m.kind !== m.c.name);
  for (const m of renames) notes.push(`채널 ${m.c.name} → 퍼블 종류 ${m.kind}: 퍼블 폴더 ${m.c.publish}/spec/structure.yml의 \`channel:\`을 ${m.kind}로 바꾼다(빌드가 그 값을 퍼블 종류로 쓴다)`);
  return { settings, newRecord, blockedBy, carry, notes, renames: renames.map((m) => ({ from: m.c.name, to: m.kind, dir: m.c.publish })) };
}

const stampOf = () => new Date().toISOString().replace(/[:.]/g, '-');

/**
 * 적용(설치 잠금 안 — 기록 상태 installing). 반환 { record(새 기록 — 아직 ready로 확정하지 않음), report }.
 * 쓰기 순서: 보존 복사 → structure.yml 종류 이름(바꿀 때만) → 새 기록 → 장부(옛 파일은 보존 폴더로 옮기고 새로 시작).
 */
function apply(root, legacy, p, { by, evidence }) {
  const O = require('./obligations');
  const at = new Date().toISOString();
  const stamp = stampOf();
  const rel = path.join('.living', LEGACY_DIR, stamp);
  const dest = path.join(root, rel);
  fs.mkdirSync(dest, { recursive: true });
  const preserved = [];
  const copy = (name) => {
    const from = path.join(root, '.living', name);
    if (!fs.existsSync(from)) return;
    fs.cpSync(from, path.join(dest, name), { recursive: true });
    preserved.push(name);
  };
  fs.writeFileSync(path.join(dest, 'project.json'), JSON.stringify({ ...legacy, state: 'ready' }, null, 2) + '\n');
  preserved.push('project.json');
  for (const n of ['obligations.json', 'obligations.journal.jsonl', 'publish.journal.jsonl', 'history', 'released', 'work-release.log']) copy(n);
  const old = O.read(root);
  fs.writeFileSync(path.join(dest, 'CONVERSION.json'), JSON.stringify({ format: 'living-legacy-channel/1', at, by, evidence, from: { schema: legacy.schema || 1, channels: legacy.channels }, to: { schema: record.SCHEMA, plan: p.settings.plan, publish: p.settings.publish }, preserved, note: '이전 구조(채널마다 기획서) 기록의 원형 보존본이다. 새 구조의 비교에 쓰지 않는다.' }, null, 2) + '\n');
  for (const m of p.renames) {
    const f = path.join(root, m.dir, 'spec', 'structure.yml');
    if (!fs.existsSync(f)) continue;
    const text = fs.readFileSync(f, 'utf8');
    fs.writeFileSync(f, text.replace(/^channel:\s*\S+/m, `channel: ${m.to}`));
  }
  const conversion = { at, by, evidence, from: 'channels(형식 1)', legacy: rel.split(path.sep).join('/') };
  const next = { ...p.newRecord, state: 'installing', install: { ...(legacy.install || {}), settings: { flow: p.settings.flow, plan: p.settings.plan, publish: p.settings.publish }, conversion } };
  record.writeRecord(root, next);
  // 장부: 옛 장부·쓰기 기록은 보존 폴더에 복사했다 — 제자리에서 치우고 새로 시작한다(같은 번호를 다시 쓰지 않게 다음 번호는 잇는다)
  O.clearForConversion(root);
  const ledger = O.emptyLedger('started', 'upgrade(convert)');
  ledger.started = { by, at, evidence, note: `구조 전환(채널 → 프로젝트 기획서·퍼블 종류) — 이전 구조 기록은 ${conversion.legacy}/에 원형 보존` };
  ledger.conversion = { at, by, legacy: conversion.legacy };
  const moved = [];
  if (old.ledger) {
    ledger.next = old.ledger.next || 1;
    ledger.nextRf = old.ledger.nextRf || 1;
    const L = require('./layout');
    for (const ob of old.ledger.items || []) {
      if (!(ob.screens || []).length) continue;
      const kinds = [...new Set(ob.screens.map((s) => L.kindOfScreen(next, s)))];
      const kind = kinds.length === 1 ? kinds[0] : null;
      const sections = (ob.sections && ob.sections.length ? ob.sections : [2, 3]).filter((n) => n === 2 || kind);
      const n = { ...ob, channel: kind, sections, history: [...(ob.history || []), { at, event: 'migrated', by, note: `이전 구조(채널 ${ob.channel})에서 옮김 — 새 키(기획서 2·퍼블 3/${kind || '?'})` }] };
      if (ob.state === 'confirmed' && ob.confirmed) {
        const fp = O.targetFingerprint(root, next, n);
        const { fingerprint: _f, ...prev } = ob.confirmed;
        n.confirmed = { ...ob.confirmed, sections, fpVersion: O.FP_VERSION, fingerprint: fp, legacy: { note: '이전 구조에서 확인됨 — 지문은 전환 시점 입력에서 새로 떴다(재해석하지 않았다)', previous: prev } };
      }
      ledger.items.push(n);
      moved.push(n.id);
    }
  }
  O.save(root, ledger, 'convert:channel-to-kinds');
  return {
    record: next,
    report: { legacy: conversion.legacy, preserved, obligationsMoved: moved, obligationsKeptOnly: p.carry.dropped, reflectionsKeptOnly: p.carry.reflections, renames: p.renames, ledger: 'started(새 기준선)' }
  };
}

module.exports = { LEGACY_DIR, plan, apply };
