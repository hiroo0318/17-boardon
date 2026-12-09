'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const record = require('./record');
const snap = require('./snapshot');
const fileLock = require('./file-lock');
const testpoint = require('./testpoint');
const { outputFingerprint } = require('./fingerprint');
const publication = require('./publication');
const sources = require('./sources');

const { GateError } = record;

/**
 * 확인 의무 장부(계약 §3-4-5 "확인 의무 장부", 2026-10-08 — D-01, 후속 `living-obligations-fix`).
 *   .living/obligations.json            장부: 상태(started 시작됨 / unknown 불명 / lost 유실 — 재조사 중)와 항목(ob-nnn) — 토큰 원문·해시 없음
 *   .living/obligations.journal.jsonl   쓰기 기록(2단계): {type:'intent', id, seal, ledger(새 장부 내용 전체)} → 장부 교체 → {type:'commit', id, seal}
 *                                       (끊긴 의도를 무효로 표시하는 {type:'void', id})
 *   .living/project.json `obligations.introducedAt`   장부 도입 시각 — 장부·쓰기 기록이 모두 없을 때 "유실"(도입 뒤)과 "불명"(도입 전)을 가른다
 * 선언의 "확인할 결과"는 선언하는 순간 여기 "열림"으로 생기고, 체크포인트로 점검된 상태에서의 **확인** 또는 사유 있는 **철회**로만 닫힌다.
 * 확인된 의무는 **대상**(선언한 작업의 범위 섹션 — 기획: 화면 기획 구성물 + 기획 원본의 화면 밖 공통 부분, 퍼블: 페이지·map + 그 페이지가 쓰는 공통 자원)이
 * 확인 시점 지문과 달라지면 다시 열린다(조회·확인·체크포인트·빌드 때 다시 계산).
 *
 * 읽기 판정(계약 그대로): 장부 봉인 = 마지막 완료이고 그 뒤 끊긴 의도 없음 → 정상 / = 완료되지 않은 마지막 의도 → 교체 뒤 끊김(완료를 이어 붙인다) /
 * = 마지막 완료이고 그 뒤 완료되지 않은 의도 → **판정 보류**(2026-10-08 정정 — "교체 전 끊김"과 "교체 뒤 끊김 + 장부만 이전 사본으로 되돌림"은 두 파일로
 * 구별할 수 없으므로 자동으로 버리지 않는다. `living obligations resolve-intent`로 사람이 열림 변경만 살리거나 버린다) /
 * 그 밖(직전 사본으로 되돌림·손 편집·형식 오류·장부 없음) → **장부 손상**
 * (쓰기 기록의 마지막 완료 내용으로 `restore`). 쓰기 기록까지 신뢰할 수 없으면(없음·읽을 수 없음·마지막 완료의 봉인 ≠ 내용) → **유실**(재조사로만 해소).
 * 끊김 복구 기록(완료·무효)은 잠금 안의 다음 쓰기·복원·재조사 때 덧붙인다(조회는 쓰지 않는다).
 * 탐지이지 방지가 아니다 — 장부·쓰기 기록·프로젝트 기록을 함께 같은 과거 사본으로 되돌리면 알아낼 수 없다.
 *
 * 이전 형식 쓰기 기록(봉인만 — `living-obligations`)은 예전 규칙(마지막 또는 바로 앞 봉인)으로 읽고, 잠금 안의 첫 접근(쓰기·업그레이드)에서
 * 지금 장부 내용 전체를 의도·완료로 한 번 덧붙여 옮긴다(이전 줄은 그대로 둔다).
 *
 * 쓰기는 **프로젝트 잠금 안에서만**(이 프로세스가 `.living/project.lock`을 쥐고 있어야 `save`가 쓴다).
 */
const FILE = 'obligations.json';
const JOURNAL = 'obligations.journal.jsonl';
const LOST_DIR = 'obligations-lost';
const DAMAGED_DIR = 'obligations-damaged';
const ID_RE = /^ob-\d{3,}$/;
const STATES = ['started', 'unknown', 'lost'];
const fileOf = (root) => path.join(root, '.living', FILE);
const journalOf = (root) => path.join(root, '.living', JOURNAL);
const nowIso = () => new Date().toISOString();
const stampOf = () => nowIso().replace(/[:.]/g, '-');
const clone = (v) => JSON.parse(JSON.stringify(v));

function sealOf(ledger) {
  const { seal: _s, ...rest } = ledger;
  return snap.sha(snap.canonical(rest));
}

const validShape = (l) => !!l && typeof l === 'object' && Array.isArray(l.items) && STATES.includes(l.state);

// ---------------------------------------------------------------- 쓰기 기록

/**
 * 쓰기 기록 분석(끝에서부터 — 마지막 완료와 그 의도까지만 읽는다). 반환:
 *   { exists, problem?, legacy?, legacySeals?, lastCommit, committed(그 의도의 장부 내용), pending(마지막 완료 뒤 무효 표시 없는 의도 — 오래된 순), torn }
 * problem이 있으면 신뢰할 수 없는 기록(유실 판정).
 */
function analyzeJournal(root) {
  const file = journalOf(root);
  if (!fs.existsSync(file)) return { exists: false, problem: '쓰기 기록이 없다' };
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { exists: true, problem: `쓰기 기록을 읽을 수 없다(${err.message})` };
  }
  const torn = text.length > 0 && !text.endsWith('\n'); // 덧붙이다 끊긴 마지막 조각 — 일어나지 않은 쓰기로 본다(다음 쓰기가 잘라 낸다)
  const lines = text.split('\n');
  lines.pop();
  const voided = new Set();
  const pending = [];
  let lastCommit = null;
  let committed = null;
  const legacySeals = [];
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch (_) {
      return { exists: true, problem: `쓰기 기록 ${i + 1}번째 줄을 읽을 수 없다` };
    }
    if (!e || typeof e !== 'object') return { exists: true, problem: `쓰기 기록 ${i + 1}번째 줄 형식이 틀렸다` };
    if (!e.type) {
      // 이전 형식(봉인만) — 2단계 기록이 하나도 없을 때만 그 규칙으로 읽는다
      if (lastCommit || pending.length || voided.size) break;
      if (typeof e.seal === 'string') legacySeals.unshift(e.seal);
      if (legacySeals.length >= 2) break;
      continue;
    }
    if (legacySeals.length) return { exists: true, problem: '쓰기 기록에서 이전 형식 줄 뒤에 2단계 줄이 섞여 있다' };
    if (e.type === 'void') voided.add(e.id);
    else if (e.type === 'commit') {
      if (!lastCommit) lastCommit = e;
    } else if (e.type === 'intent') {
      if (!lastCommit) {
        if (!voided.has(e.id)) pending.unshift(e);
      } else if (e.id === lastCommit.id) {
        committed = e;
        break;
      }
    } else return { exists: true, problem: `쓰기 기록 ${i + 1}번째 줄의 종류(${e.type})를 모른다` };
  }
  if (legacySeals.length) return { exists: true, legacy: true, legacySeals, lastCommit: null, committed: null, pending: [], torn };
  if (!lastCommit && !pending.length) return { exists: true, problem: '쓰기 기록에 완료된 쓰기가 없다' };
  if (lastCommit) {
    if (!committed) return { exists: true, problem: '쓰기 기록의 마지막 완료에 맞는 의도(내용)가 없다' };
    if (!validShape(committed.ledger) || committed.seal !== lastCommit.seal || sealOf(committed.ledger) !== lastCommit.seal || committed.ledger.seal !== lastCommit.seal) {
      return { exists: true, problem: '쓰기 기록의 마지막 완료 봉인이 기록된 내용과 다르다' };
    }
  }
  return { exists: true, lastCommit, committed: lastCommit ? committed.ledger : null, pending, torn };
}

function appendJournal(root, entry) {
  const file = journalOf(root);
  if (fs.existsSync(file)) {
    const text = fs.readFileSync(file, 'utf8');
    if (text.length && !text.endsWith('\n')) fs.truncateSync(file, Buffer.byteLength(text.slice(0, text.lastIndexOf('\n') + 1))); // 끊긴 마지막 조각을 잘라 낸다
  }
  fs.appendFileSync(file, JSON.stringify(entry) + '\n');
}

// ---------------------------------------------------------------- 읽기 판정

/** 장부 도입 시각(프로젝트 기록) — 없으면 null. */
function introducedAt(root) {
  const r = record.readRecord(root);
  return r.record && r.record.obligations && r.record.obligations.introducedAt ? r.record.obligations.introducedAt : null;
}

/**
 * 읽기: { kind, ledger, problem, repair, journal }
 *   kind: 'ok'(정상 — ledger.state로 시작됨·불명·유실(재조사 중)) / 'none'(장부 도입 전 — 확인 상태 불명) /
 *         'damaged'(장부 손상 — 복원 가능) / 'lost'(유실 — 쓰기 기록까지 신뢰할 수 없다)
 *   repair: 잠금 안에서 덧붙일 끊김 복구({ commit: 의도 } / { void: [의도…] } / { migrate: true })
 * 이전 API 호환: present(장부 파일이 있다).
 */
function read(root) {
  const file = fileOf(root);
  const present = fs.existsSync(file);
  const j = analyzeJournal(root);
  const trusted = !j.problem;
  let ledger = null;
  let fileProblem = null;
  if (present) {
    try {
      ledger = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!validShape(ledger)) fileProblem = '확인 의무 장부 형식이 틀렸다';
      else if (ledger.seal !== sealOf(ledger)) fileProblem = '확인 의무 장부가 도구 밖에서 바뀌었다(봉인 불일치 — 손 편집)';
    } catch (err) {
      fileProblem = `확인 의무 장부를 읽을 수 없다(${err.message})`;
    }
    if (fileProblem) ledger = validShape(ledger) ? ledger : null;
  }
  const out = (kind, extra = {}) => ({ kind, present, ledger: null, problem: null, repair: null, journal: j, ...extra });
  const lost = (why) => out('lost', { problem: `확인 의무 장부 유실 — ${why}. 사용 중이던 의무 목록을 믿을 수 없다: \`living obligations resurvey\`로 화면마다 다시 조사한다(obligations start로 풀리지 않는다)` });
  const damaged = (why) =>
    j.committed
      ? out('damaged', { ledger: null, problem: `확인 의무 장부 손상 — ${why}. 쓰기 기록의 마지막 완료 내용으로 \`living obligations restore --confirmed-by <이름> --evidence "<메모>"\`` })
      : lost(`${why}, 복원할 완료 내용이 없다`);

  if (!present) {
    if (trusted && !j.legacy && j.lastCommit) return damaged('장부 파일이 없다');
    if (trusted && !j.legacy && !j.lastCommit) {
      // 첫 쓰기의 의도만 있고 장부가 없다. 장부 도입 시각이 있으면 이 경로가 아니라 유실(재조사)이 먼저다.
      if (introducedAt(root)) return lost('장부 파일이 없다');
      // 그 의도에 의무가 하나라도 있으면 "교체 뒤 끊김 + 장부 파일 삭제"와 "교체 전 끊김"을 구별할 수 없다 → 판정 보류(계약 §3-4-5 "첫 쓰기 경계").
      // 의무가 없는 의도(빈 장부 만들기)는 잃을 것이 없으니 일어나지 않은 쓰기로 본다(다음 쓰기가 무효로 표시한다).
      const withObligations = j.pending.filter((p) => p.ledger && Array.isArray(p.ledger.items) && p.ledger.items.length);
      if (withObligations.length) {
        const intent = intentView(missingLedger(), pickIntent(withObligations), withObligations);
        return out('pending', { ledger: null, intent, problem: pendingProblem(intent), noLedger: true });
      }
      return out('none', { repair: { void: j.pending } });
    }
    if (introducedAt(root) || j.exists) return lost(j.exists ? `장부 파일이 없고 ${j.problem || '쓰기 기록이 이전 형식이라 복원할 내용이 없다'}` : '장부와 쓰기 기록이 모두 없다(장부 도입 뒤)');
    return out('none');
  }
  if (!trusted) return lost(j.problem);
  if (j.legacy) {
    if (fileProblem) return lost(`${fileProblem} — 이전 형식 쓰기 기록이라 복원할 내용이 없다`);
    const [prev, last] = j.legacySeals.length === 1 ? [null, j.legacySeals[0]] : j.legacySeals;
    if (ledger.seal !== last && ledger.seal !== prev) return lost('장부가 이전 형식 쓰기 기록과 맞지 않는다(복원할 내용이 없다)');
    return out('ok', { ledger, repair: { migrate: true } });
  }
  if (fileProblem) return damaged(fileProblem);
  const lastPending = j.pending[j.pending.length - 1];
  if (j.lastCommit && ledger.seal === j.lastCommit.seal) {
    if (!j.pending.length) return out('ok', { ledger, repair: null });
    // 마지막 완료 뒤 끊긴 의도 — 교체 전 끊김인지 교체 뒤 끊김 + 장부 되돌림인지 구별할 수 없다: 자동으로 버리지 않고 판정을 보류한다
    const intent = intentView(ledger, pickIntent(j.pending), j.pending);
    return out('pending', { ledger, intent, problem: pendingProblem(intent) });
  }
  if (lastPending && ledger.seal === lastPending.seal) return out('ok', { ledger, repair: { commit: lastPending, void: j.pending.slice(0, -1) } });
  return damaged('장부가 쓰기 기록의 마지막 완료와 맞지 않는다(직전 사본으로 되돌림·다른 장부로 바꿔치기)');
}

// ---------------------------------------------------------------- 끊긴 쓰기 의도(판정 보류)

/** 장부 파일이 없을 때 끊긴 의도를 비교할 "현재 장부" — 빈 불명 장부(장부 도입 전 프로젝트와 같다). */
const missingLedger = () => ({ state: 'unknown', items: [], reflections: [], restores: [], intentDecisions: [], next: 1 });

const isResolveAction = (a) => typeof a === 'string' && a.startsWith('resolve-intent:');
const HISTORY_CLOSING = ['confirmed', 'withdrawn', 'accepted-unverified'];
const quote = (s) => `"${String(s === undefined || s === null ? '' : s)}"`;

/** 판정 보류에서 비교·결정의 대상이 되는 끊긴 의도 — 이전 결정 시도(resolve-intent)가 끊긴 흔적은 건너뛴다(그 내용은 이미 이 의도의 결정을 담고 있다). */
function pickIntent(pending) {
  for (let i = pending.length - 1; i >= 0; i -= 1) if (!isResolveAction(pending[i].action)) return pending[i];
  return pending[pending.length - 1];
}

/** 같은 의무인가(번호가 같아도 다른 때 만든 다른 의무일 수 있다 — 번호 충돌). */
const sameOrigin = (a, b) => a.text === b.text && a.channel === b.channel && JSON.stringify(a.source || null) === JSON.stringify(b.source || null);

/**
 * 끊긴 의도의 장부 내용(intent.ledger)을 **현재 장부**와 의무별로 비교한다.
 *   open     열림 변경 — 새 의무 생성(type new: 문장·화면·대상 섹션), 재개방(type reopened — 결정 뒤 재계산이 다시 판정하므로 따로 적용하지 않는다)
 *   closed   닫힘 변경 — 확인(confirmed)·철회(withdrawn)·1회 인정(start). 살릴 수 없다(현재 화면을 다시 보지 않고 확인 의무를 닫게 되므로)
 *   accepted 예외 승인 기록(빌드 이름) — 살리지 않는다(그 빌드는 발행되지 않았을 수 있다)
 *   other    그 밖(장부 상태·메타 변경) — 살리지 않는다
 */
function intentChanges(current, intentLedger) {
  const cur = new Map(current.items.map((o) => [o.id, o]));
  const out = { open: [], closed: [], accepted: [], other: [] };
  const redo = (id) => `\`living confirm ${id} --confirmed-by <이름> --evidence "<메모>"\``;
  for (const it of intentLedger.items || []) {
    const c = cur.get(it.id);
    const history = it.history || [];
    if (!c || !sameOrigin(c, it)) {
      out.open.push({
        type: 'new',
        id: it.id,
        text: it.text,
        screens: it.screens || [],
        channel: it.channel,
        sections: it.sections || null,
        collides: !!c,
        sentence: `새 의무 ${it.id} ${quote(it.text)}(${it.channel ? L().KIND_LABEL[it.channel] || it.channel : '기획서'}${(it.screens || []).length ? ` · ${it.screens.join(', ')}` : ''} · 대상 섹션 ${(it.sections || ['?']).join('·')})가 생긴다${c ? ` — 현재 장부의 ${it.id}와 번호가 겹쳐 다음 번호로 다시 매긴다` : ''}`,
        item: it
      });
      for (const h of history) {
        if (h.event === 'confirmed') out.closed.push({ type: 'confirmed', id: it.id, by: h.by, evidence: h.evidence, sentence: `${it.id} 확인(${h.by}, 증거 ${quote(h.evidence)})은 살릴 수 없다 — 필요하면 새 번호로 다시 확인` });
        else if (h.event === 'withdrawn') out.closed.push({ type: 'withdrawn', id: it.id, by: h.by, reason: h.reason, sentence: `${it.id} 철회(${h.by}, 사유 ${quote(h.reason)})는 살릴 수 없다 — 필요하면 다시 철회` });
        else if (h.event === 'accepted-unverified') out.accepted.push({ type: 'accepted', id: it.id, build: h.build && h.build.name, sentence: `${it.id} 예외 승인 기록(빌드 ${(h.build && h.build.name) || '?'})은 살리지 않는다` });
      }
      continue;
    }
    const prefix = history.length >= (c.history || []).length && (c.history || []).every((h, i) => JSON.stringify(h) === JSON.stringify(history[i]));
    if (!prefix) {
      out.other.push({ type: 'history-diverged', id: it.id, sentence: `${it.id}의 이력이 현재 장부와 이어지지 않는다 — 살리지 않는다` });
      continue;
    }
    for (const h of history.slice((c.history || []).length)) {
      if (h.event === 'reopened') {
        out.open.push({ type: 'reopened', id: it.id, changed: h.changed || [], sentence: `${it.id} 재개방(대상 변경: ${(h.changed || []).slice(0, 3).join(', ') || '?'}) — 결정 뒤 재계산이 현재 입력으로 다시 판정한다` });
      } else if (h.event === 'confirmed') {
        out.closed.push({ type: 'confirmed', id: it.id, by: h.by, evidence: h.evidence, sentence: `${it.id} 확인(${h.by}, 증거 ${quote(h.evidence)})은 살릴 수 없다 — 필요하면 다시 확인: ${redo(it.id)}` });
      } else if (h.event === 'withdrawn') {
        out.closed.push({ type: 'withdrawn', id: it.id, by: h.by, reason: h.reason, sentence: `${it.id} 철회(${h.by}, 사유 ${quote(h.reason)})는 살릴 수 없다 — 필요하면 다시: \`living confirm ${it.id} --withdraw --reason "<사유>" --confirmed-by <이름>\`` });
      } else if (h.event === 'accepted-unverified') {
        out.accepted.push({ type: 'accepted', id: it.id, build: h.build && h.build.name, sentence: `${it.id} 예외 승인 기록(빌드 ${(h.build && h.build.name) || '?'})은 살리지 않는다 — 필요하면 그 빌드를 다시 한다` });
      } else {
        out.other.push({ type: `history:${h.event}`, id: it.id, sentence: `${it.id} 이력 항목(${h.event})은 살리지 않는다` });
      }
    }
  }
  if (intentLedger.state !== current.state) {
    if (intentLedger.state === 'started' && current.state !== 'started' && intentLedger.started) {
      out.closed.push({ type: 'start', sentence: '1회 인정(`obligations start` — 과거 확인 이력이 없음을 인정)은 살릴 수 없다 — 필요하면 `living obligations start --confirmed-by <이름> --evidence "<메모>"`로 다시' });
    } else {
      out.other.push({ type: 'state', sentence: `장부 상태 변경(${current.state} → ${intentLedger.state})은 살리지 않는다` });
    }
  }
  if (JSON.stringify(intentLedger.restores || []) !== JSON.stringify(current.restores || [])) out.other.push({ type: 'restores', sentence: '장부 복원 이력 변경은 살리지 않는다' });
  if (JSON.stringify(intentLedger.intentDecisions || []) !== JSON.stringify(current.intentDecisions || [])) out.other.push({ type: 'decisions', sentence: '끊긴 쓰기 결정 이력 변경은 살리지 않는다' });
  if (JSON.stringify(intentLedger.resurvey || null) !== JSON.stringify(current.resurvey || null)) out.other.push({ type: 'resurvey', sentence: '재조사 진행 변경은 살리지 않는다' });
  // 반영 항목(§4-12 — 같은 장부의 다른 종류): 끊긴 쓰기의 반영 항목 변경은 살리지 않는다. 새 접수는 큐를 다시 접수하면 같은 내용으로 다시 등록되고(이미 등록됨 판정),
  // 반영 확인·철회·범위 제외는 정상 명령(`living queue resolve|withdraw|defer`)으로 다시 한다
  if (JSON.stringify(intentLedger.reflections || []) !== JSON.stringify(current.reflections || [])) {
    const cur = new Set((current.reflections || []).map((x) => x.id));
    const added = (intentLedger.reflections || []).filter((x) => !cur.has(x.id)).map((x) => `${x.id}(${x.queueItemId})`);
    out.other.push({ type: 'reflections', sentence: `반영 항목 변경${added.length ? `(새 접수 ${added.join(', ')})` : ''}은 살리지 않는다 — 필요하면 큐를 다시 접수하고(\`living queue accept\`) 반영 확인·철회·범위 제외는 정상 명령으로 다시 한다` });
  }
  return out;
}

/** 끊긴 의도의 표시: 의도 정보 + 현재 장부와 비교한 의무별 변경 + 한 문장 요약(살릴 수 있는 것·없는 것). */
function intentView(current, entry, all = []) {
  const changes = intentChanges(current, entry.ledger || { items: [], state: current.state });
  const adoptable = changes.open.filter((c) => c.type === 'new');
  const notApplied = [...changes.open.filter((c) => c.type === 'reopened'), ...changes.closed, ...changes.accepted, ...changes.other];
  const parts = [];
  if (adoptable.length) parts.push(`이 쓰기를 살리면 ${adoptable.map((c) => c.id).join(', ')}가 새로 생긴다`);
  else parts.push('이 쓰기를 살려도 새로 생기는 의무는 없다');
  const closing = [...changes.closed.map((c) => (c.id ? `${c.id} ${c.type === 'confirmed' ? '확인' : c.type === 'withdrawn' ? '철회' : c.type}` : '1회 인정')), ...changes.accepted.map((c) => `${c.id} 예외 승인 기록`)];
  if (closing.length) parts.push(`${closing.join(', ')}은 살릴 수 없다 — 필요하면 정상 명령으로 다시`);
  if (changes.other.length) parts.push(`그 밖의 변경 ${changes.other.length}건은 살리지 않는다`);
  return {
    id: entry.id,
    action: entry.action || null,
    at: entry.at || null,
    seal: entry.seal || null,
    count: all.length || 1,
    changes,
    adoptable: adoptable.map((c) => c.id),
    notApplied: notApplied.map((c) => c.sentence),
    summary: `${parts.join('. ')}.`
  };
}

function pendingProblem(view) {
  return (
    `확인 의무 장부 판정 보류 — 끊긴 쓰기 의도가 있다(${view.action || '?'}, ${view.at || '?'}${view.count > 1 ? ` 외 ${view.count - 1}건` : ''}). ` +
    '교체 전에 끊겼는지, 교체 뒤 끊긴 뒤 장부만 이전 사본으로 되돌려졌는지 두 파일(장부·쓰기 기록)로 구별할 수 없어 자동으로 버리지 않는다. ' +
    `${view.summary} 결정: \`living obligations resolve-intent (--adopt | --discard) --confirmed-by <이름> --evidence "<메모>"\`(열림 변경만 살리거나 전부 버린다)`
  );
}

/** 잠금 안: 끊김 복구 기록(완료 이어 붙임·의도 무효·이전 형식 옮기기). */
function applyRepair(root, r) {
  const rep = r.repair;
  if (!rep) return;
  assertLocked(root);
  const at = nowIso();
  for (const p of rep.void || []) appendJournal(root, { type: 'void', id: p.id, at, reason: '교체 전 끊김 — 이 쓰기는 일어나지 않았다(그 명령은 실패로 끝났다)' });
  if (rep.commit) appendJournal(root, { type: 'commit', id: rep.commit.id, at, seal: rep.commit.seal, note: '교체 뒤 끊김 — 완료를 이어 붙였다' });
  if (rep.migrate) {
    const id = crypto.randomBytes(6).toString('hex');
    appendJournal(root, { type: 'intent', id, at, action: 'migrate-journal', seal: r.ledger.seal, ledger: r.ledger, note: '이전 형식(봉인만) 쓰기 기록을 2단계 기록으로 옮겼다 — 지금 장부 내용 전체' });
    appendJournal(root, { type: 'commit', id, at, seal: r.ledger.seal });
  }
  r.repair = null;
}

/** 이 프로세스가 프로젝트 잠금을 쥐고 있는가 — 장부를 바꾸는 모든 경로의 공통 확인(검사 없이 장부를 바꾸는 경로가 없게). */
function assertLocked(root) {
  const held = fileLock.read(path.join(root, '.living', 'project.lock'));
  if (!held.data || held.data.pid !== process.pid || held.data.host !== os.hostname()) {
    throw new GateError('중단 — 확인 의무 장부는 프로젝트 잠금 안에서만 쓴다(관문·잠금을 거치는 living 명령으로만 바뀐다).', 2);
  }
}

/** 2단계 쓰기: 의도(내용 전체·봉인) → 장부 교체 → 완료. 처음 쓰면 프로젝트 기록에 장부 도입 시각을 남긴다. */
function save(root, ledger, action, extra = {}) {
  assertLocked(root);
  ledger.updatedAt = nowIso();
  ledger.seal = sealOf(ledger);
  const id = crypto.randomBytes(6).toString('hex');
  appendJournal(root, { type: 'intent', id, at: ledger.updatedAt, action, seal: ledger.seal, ledger, ...extra });
  testpoint.hit('obligations:after-intent');
  const file = fileOf(root);
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2) + '\n');
  fs.renameSync(tmp, file);
  testpoint.hit('obligations:after-replace');
  appendJournal(root, { type: 'commit', id, at: nowIso(), seal: ledger.seal });
  stampIntroduced(root, ledger.createdAt || ledger.updatedAt);
  return ledger;
}

/** 프로젝트 기록에 장부 도입 시각(처음 한 번). 설치 명령은 자기가 쓰는 기록에 `withIntroduced`로 넣는다. */
function stampIntroduced(root, at) {
  const r = record.readRecord(root);
  if (!r.record || (r.record.obligations && r.record.obligations.introducedAt)) return;
  record.writeRecord(root, { ...r.record, obligations: { ...(r.record.obligations || {}), introducedAt: at } });
}

/** 설치 명령용: 돌려줄 기록에 지금 프로젝트 기록의 장부 도입 시각을 싣는다(설치 잠금이 마지막에 기록을 다시 쓰므로). */
function withIntroduced(root, rec) {
  const at = introducedAt(root);
  return at && !(rec.obligations && rec.obligations.introducedAt) ? { ...rec, obligations: { ...(rec.obligations || {}), introducedAt: at } } : rec;
}

function emptyLedger(state, createdBy) {
  return { schema: 2, state, createdAt: nowIso(), createdBy, started: null, next: 1, items: [], reflections: [], nextRf: 1 };
}

/**
 * 장부가 없으면 만든다(잠금 안). state = 장부 도입 전 프로젝트에 줄 상태(초기화 started, 업그레이드·재초기화 unknown).
 * 장부 도입 뒤인데 장부·쓰기 기록을 믿을 수 없으면 "유실" 장부(재조사 시작)를 만든다. 쓰기 기록으로 복원할 수 있으면(장부 손상) 만들지 않는다.
 * 반환: 'created' | 'created(lost)' | 'kept' | 'damaged'.
 */
function ensure(root, state, createdBy) {
  assertLocked(root);
  if (fs.existsSync(fileOf(root))) {
    const r = read(root);
    if (r.kind === 'ok') applyRepair(root, r); // 끊김 복구·이전 형식 기록 옮기기
    stampIntroduced(root, (r.ledger && r.ledger.createdAt) || nowIso()); // 장부가 있으면 이미 도입됐다(앞 브리프 장부에는 도입 시각이 없다)
    return 'kept';
  }
  const r = read(root);
  if (r.kind === 'damaged') return 'damaged';
  if (r.kind === 'pending') return 'pending'; // 장부는 없고 의무가 든 끊긴 첫 쓰기 의도 — 빈 장부를 만들어 그 의도를 가리지 않는다(resolve-intent로 결정)
  if (r.kind === 'lost') {
    beginLost(root, r, createdBy);
    return 'created(lost)';
  }
  applyRepair(root, r);
  save(root, emptyLedger(state, createdBy), `create:${state}`);
  return 'created';
}

/** 구조 전환(계약 §2-1, `lib/convert.js`)만: 옛 장부·쓰기 기록을 제자리에서 치운다(호출자가 보존 폴더에 먼저 복사했다 — 잠금 안). 새 장부는 `save`로 시작한다. */
function clearForConversion(root) {
  assertLocked(root);
  for (const f of [fileOf(root), journalOf(root)]) fs.rmSync(f, { force: true });
}

/** 유실 → 재조사용 새 장부(state lost). 남은 장부·쓰기 기록은 지우지 않고 `.living/obligations-lost/{시각}/`로 옮긴다. */
function beginLost(root, r, by) {
  assertLocked(root);
  const moved = [];
  const dest = path.join(root, '.living', LOST_DIR, stampOf());
  for (const f of [fileOf(root), journalOf(root)]) {
    if (!fs.existsSync(f)) continue;
    fs.mkdirSync(dest, { recursive: true });
    fs.renameSync(f, path.join(dest, path.basename(f)));
    moved.push(record.relPosix(root, path.join(dest, path.basename(f))));
  }
  const ledger = emptyLedger('lost', by);
  ledger.lost = { at: nowIso(), problem: r.problem, movedTo: moved };
  ledger.resurvey = { startedAt: ledger.lost.at, units: {}, completedAt: null };
  ledger.next = Math.max(1, maxPastId(root) + 1); // 과거 번호와 겹치지 않게
  save(root, ledger, 'create:lost');
  return ledger;
}

/**
 * 쓰기용 장부 읽기(잠금 안): 장부 손상이면 중단(복원 안내), 유실(재조사 전)이면 거부, 장부 도입 전이면 "불명" 장부를 새로 시작한다.
 * 끊김 복구 기록을 덧붙이고, 대상 섹션 기록이 없는 이전 항목에 섹션을 정해 둔다.
 */
function loadForWrite(root) {
  const r = read(root);
  if (r.kind === 'damaged') throw new GateError(`중단 — ${r.problem}. 복원 전에는 장부를 바꾸는 명령·확인·최종 빌드를 막는다.`, 2);
  if (r.kind === 'pending') throw new GateError(`중단 — ${r.problem}. 결정 전에는 장부를 바꾸는 명령·확인·최종 빌드를 막는다.`, 2);
  if (r.kind === 'lost') throw new GateError(`거부 — ${r.problem}.`, 1);
  applyRepair(root, r);
  const ledger = r.ledger || emptyLedger('unknown', 'missing');
  for (const ob of ledger.items) {
    if (Array.isArray(ob.sections) && ob.sections.length) continue;
    const s = sectionsFromWork(root, ob);
    ob.sections = s.sections;
    ob.sectionsFrom = s.from;
  }
  return ledger;
}

// ---------------------------------------------------------------- 대상·지문

// 의무의 `channel` 필드(옛 이름 그대로)는 계약 §2-1 뒤 **퍼블 종류**(front|admin)다 — 화면 접두어의 귀속 종류. 기획서만 걸리는 공통 의무는 null.
const L = () => require('./layout');
const channelOf = (rec, name) => (name ? L().kindOf(rec, name) : null);

/** 작업 공개 id의 범위(active·history·released의 work.json) — 없으면 null. */
function workScope(root, id) {
  if (!id) return null;
  for (const area of ['active', 'history', 'released']) {
    try {
      const w = JSON.parse(fs.readFileSync(path.join(root, '.living', area, id, 'work.json'), 'utf8'));
      if (Array.isArray(w.scope)) return w.scope;
    } catch (_) {
      /* 다음 영역 */
    }
  }
  return null;
}

/** 범위 목록에서 그 종류의 섹션 번호(2 = 기획서 `2`, 3 = 그 종류의 퍼블 `3/{종류}`). */
const sectionsInScope = (scope, kind) => {
  const sc = scope || [];
  const out = [];
  if (sc.includes('2')) out.push(2);
  if (kind ? sc.includes(`3/${kind}`) : sc.some((x) => /^3\//.test(x))) out.push(3);
  return out;
};

/** 대상 섹션 기록이 없는 이전 항목: 출처 작업의 범위로 정하고, 알 수 없으면 두 섹션. */
function sectionsFromWork(root, ob) {
  const s = sectionsInScope(workScope(root, ob.source && ob.source.work), ob.channel);
  return s.length ? { sections: s, from: 'source-work' } : { sections: [2, 3], from: 'unknown(두 섹션)' };
}

/** 의무의 대상 섹션(기록이 없으면 출처 작업 범위 — 계산만, 쓰지 않는다). */
function sectionsOf(root, ob) {
  return Array.isArray(ob.sections) && ob.sections.length ? ob.sections : sectionsFromWork(root, ob).sections;
}

/** 퍼블 채널의 화면 페이지 파일(채널 기준 경로) — `<body data-screen-id>`. 없으면 null. */
function pageFileOf(root, info, screen) {
  const dir = path.join(root, info.rel);
  for (const n of fs.readdirSync(dir).filter((x) => /\.html?$/i.test(x)).sort()) {
    const html = fs.readFileSync(path.join(dir, n), 'utf8');
    const m = /<body\b[^>]*\bdata-screen-id\s*=\s*["']([^"']+)["']/i.exec(html);
    if (m && m[1] === screen) return n;
  }
  return null;
}

/**
 * 화면이 쓰는 공통 자원(프로젝트 기준 경로 목록) — 채널 폴더 안에서 **정적으로 찾은 파일**만: `spec/structure.yml`(로드 목록 자체),
 * 그 공통 css·js와 그 페이지 전용 pageCss·pageJs, 페이지가 직접 참조하는 로컬 자원(`link`·`script`·`img`·`source` 등 `href`/`src`/`srcset`/`poster` —
 * 다른 페이지로 가는 링크 제외), 그 CSS가 `url()`·`@import`로 부르는 파일. 외부 URL과 스크립트가 실행 중에 조립·로드하는 경로는 추적하지 않는다(알려진 한계).
 */
function resourcesOf(root, info, pageFile) {
  const dir = path.join(root, info.rel);
  const out = new Set();
  const add = (inner) => {
    const norm = path.posix.normalize(inner);
    if (norm.startsWith('..') || norm.startsWith('/')) return;
    if (fs.existsSync(path.join(dir, norm)) && fs.statSync(path.join(dir, norm)).isFile()) out.add(norm);
  };
  add('spec/structure.yml');
  let structure = null;
  try {
    structure = require('../../pub-common/lib/channel').YAML.parse(fs.readFileSync(path.join(dir, 'spec', 'structure.yml'), 'utf8'));
  } catch (_) {
    structure = null;
  }
  const list = (v) => (Array.isArray(v) ? v.map(String) : []);
  if (structure && typeof structure === 'object') {
    for (const f of list(structure.css)) add(`resources/css/${f}`);
    for (const f of list(structure.js)) add(`resources/js/${f}`);
    if (pageFile && structure.pageCss && typeof structure.pageCss === 'object') for (const f of list(structure.pageCss[pageFile])) add(`resources/css/${f}`);
    if (pageFile && structure.pageJs && typeof structure.pageJs === 'object') for (const f of list(structure.pageJs[pageFile])) add(`resources/js/${f}`);
  }
  const refsIn = (text, from) => {
    const found = [];
    const attr = /<(\w+)\b[^>]*?\b(href|src|srcset|poster)\s*=\s*["']([^"']*)["']/gi;
    let m;
    while ((m = attr.exec(text))) {
      const tag = m[1].toLowerCase();
      if (tag === 'a' || tag === 'area' || tag === 'form') continue; // 이동 링크는 "쓰는 자원"이 아니다
      const values = m[2].toLowerCase() === 'srcset' ? m[3].split(',').map((s) => s.trim().split(/\s+/)[0]) : [m[3]];
      for (const v of values) found.push(v);
    }
    return found.map((v) => localRef(v, from)).filter(Boolean);
  };
  if (pageFile) {
    const html = fs.readFileSync(path.join(dir, pageFile), 'utf8');
    for (const t of refsIn(html, pageFile)) if (!/\.html?$/i.test(t)) add(t);
  }
  // CSS가 부르는 자원(한 단계 + @import 연쇄)
  const seen = new Set();
  const queue = [...out].filter((f) => /\.css$/i.test(f));
  while (queue.length) {
    const css = queue.shift();
    if (seen.has(css)) continue;
    seen.add(css);
    const text = fs.readFileSync(path.join(dir, css), 'utf8');
    const re = /url\(\s*["']?([^"')]+)["']?\s*\)|@import\s+["']([^"']+)["']/gi;
    let m;
    while ((m = re.exec(text))) {
      const t = localRef(m[1] || m[2], css);
      if (!t) continue;
      add(t);
      if (/\.css$/i.test(t) && out.has(t)) queue.push(t);
    }
  }
  return [...out].sort().map((inner) => path.posix.join(info.rel.split(path.sep).join('/'), inner));
}

function localRef(value, fromFile) {
  const v = String(value || '').trim();
  if (!v || v.startsWith('#') || /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(v)) return null;
  const bare = v.split('#')[0].split('?')[0];
  if (!bare) return null;
  let decoded = bare;
  try {
    decoded = decodeURIComponent(bare);
  } catch (_) {
    /* 그대로 */
  }
  const base = path.posix.dirname(fromFile);
  return path.posix.normalize(base === '.' ? decoded : `${base}/${decoded}`);
}

/**
 * 의무의 대상 목록(현재 입력 기준으로 정한다): [{ item, key }] — key는 구성물 키(`{item}|{구성물}|{화면}`) 또는 파일 키(`{item}|file|{경로}`).
 * 대상 섹션(선언한 작업의 범위 섹션 — 명시적으로 넓혔으면 두 섹션)만:
 *   기획 섹션(`2` — 프로젝트 기획서) — 그 화면의 기획 구성물(흐름 A `article`·`desc`, 흐름 B `descmd`) + 기획서의 화면 밖 공통 부분(`2|channel-assets|*`)
 *   퍼블 섹션(`3/{종류}` — 그 화면 종류의 퍼블 폴더) — 그 화면의 `page`·`map` + 그 페이지가 쓰는 공통 자원(파일별)
 * 화면이 없으면(종류·기획서 공통 의무): 그 섹션 항목의 구성물 전체(퍼블은 의무의 종류 `channel`).
 */
function targetKeys(root, rec, ob) {
  const keys = [];
  for (const sec of sectionsOf(root, ob)) {
    if (sec === 2) {
      const item = '2';
      const info = snap.itemInfo(root, rec, item);
      if (!info.rel) continue;
      if (!ob.screens.length) { keys.push({ item, all: true }); continue; }
      for (const s of ob.screens) for (const comp of ['article', 'desc', 'descmd']) keys.push({ item, key: `${item}|${comp}|${s}` });
      keys.push({ item, key: `${item}|channel-assets|*` });
      continue;
    }
    if (!ob.screens.length) {
      if (!ob.channel) continue;
      const item = `3/${ob.channel}`;
      if (snap.itemInfo(root, rec, item).rel) keys.push({ item, all: true });
      continue;
    }
    for (const s of ob.screens) {
      const kind = L().kindOfScreen(rec, s) || ob.channel;
      if (!kind) continue;
      const item = `3/${kind}`;
      const info = snap.itemInfo(root, rec, item);
      if (!info.rel) continue;
      for (const comp of ['page', 'map']) keys.push({ item, key: `${item}|${comp}|${s}` });
      const page = pageFileOf(root, info, s);
      for (const rel of resourcesOf(root, info, page)) keys.push({ item, key: `${item}|file|${rel}` });
    }
  }
  return keys;
}

/** 대상 지문의 부분 값: { 키: 해시|null } — snapshot = { components, files }(현재 스냅숏 또는 체크포인트 스냅숏). */
function partsFrom(keys, snapshot, onlyItem = null) {
  const parts = {};
  for (const k of keys) {
    if (onlyItem && k.item !== onlyItem) continue;
    if (k.all) {
      for (const [ck, v] of Object.entries(snapshot.components || {})) if (ck.startsWith(`${k.item}|`)) parts[ck] = v;
      continue;
    }
    const segs = k.key.split('|'); // `{item}|{종류}|{화면 또는 경로}` — 범위 항목에는 `|`가 없다
    const kind = segs[1];
    const rest = segs.slice(2).join('|');
    if (kind === 'file') parts[k.key] = snapshot.files && snapshot.files[rest] !== undefined ? snapshot.files[rest] : null;
    else parts[k.key] = snapshot.components && snapshot.components[k.key] !== undefined ? snapshot.components[k.key] : null;
  }
  return parts;
}

function diffParts(a, b) {
  const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  return [...keys].filter((k) => (a || {})[k] !== (b || {})[k]).sort();
}

/** 지문에서 대상 섹션 항목의 키만(대상 섹션 기록이 없던 이전 확인은 두 섹션 지문을 가졌다 — 대상 밖 섹션의 키로 재개방하지 않는다). */
const onlyItems = (fp, items) => Object.fromEntries(Object.entries(fp || {}).filter(([k]) => items.includes(k.split('|')[0])));

/** 현재 입력의 대상 지문. */
function currentTarget(root, rec, ob, cache) {
  const keys = targetKeys(root, rec, ob);
  const items = [...new Set(keys.map((k) => k.item))];
  const cacheKey = items.join(',');
  let s = cache && cache[cacheKey];
  if (!s) {
    s = items.length ? snap.take(root, rec, items) : { components: {}, files: {} };
    if (cache) cache[cacheKey] = s;
  }
  return { keys, items, parts: partsFrom(keys, s), snapshot: s };
}

// ---------------------------------------------------------------- 체크포인트 기록(작업 종료 뒤에도 — active·history·released)

function workDirs(root) {
  const out = [];
  for (const area of ['active', 'history', 'released']) {
    const base = path.join(root, '.living', area);
    if (!fs.existsSync(base)) continue;
    for (const id of fs.readdirSync(base)) {
      if (id.startsWith('.')) continue;
      const dir = path.join(base, id);
      if (fs.statSync(dir).isDirectory()) out.push({ area, id, dir });
    }
  }
  return out;
}

function checkpointsIn(dir) {
  const d = path.join(dir, 'checkpoints');
  if (!fs.existsSync(d)) return [];
  const out = [];
  for (const n of fs.readdirSync(d).filter((x) => /^\d+\.json$/.test(x)).sort()) {
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(d, n), 'utf8')));
    } catch (_) {
      /* 읽을 수 없는 기록은 건너뛴다 */
    }
  }
  return out;
}

function allCheckpoints(root) {
  const out = [];
  for (const w of workDirs(root)) for (const ck of checkpointsIn(w.dir)) if (ck && ck.snapshot && Array.isArray(ck.snapshot.items)) out.push(ck);
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/** 그 범위 항목을 덮은 마지막 체크포인트. */
function lastCheckpointFor(cks, item) {
  for (let i = cks.length - 1; i >= 0; i -= 1) if (cks[i].snapshot.items.includes(item)) return cks[i];
  return null;
}

/** 열린 선언(다른 작업의 plan.json)이 그 의무의 화면(채널 의무면 그 채널)을 다루는가. */
function openDeclarationsOn(root, rec, ob, exceptWork) {
  const base = path.join(root, '.living', 'active');
  if (!fs.existsSync(base)) return [];
  const hits = [];
  for (const id of fs.readdirSync(base)) {
    if (id === exceptWork) continue;
    let plan = null;
    try {
      plan = JSON.parse(fs.readFileSync(path.join(base, id, 'plan.json'), 'utf8'));
    } catch (_) {
      continue;
    }
    const screens = plan.screens || [];
    const chans = new Set([
      ...screens.map((s) => require('./checkpoint').channelOfScreen(rec, s)),
      ...(plan.entries || []).map((e) => L().kindOfItem(e.item)),
      ...(plan.results || []).map((r) => r.channel)
    ].filter(Boolean));
    const specTouched = (plan.entries || []).some((e) => e.item === '2');
    // 화면 의무는 같은 화면을, 화면 없는 의무는 같은 종류(기획서 공통 의무 — 종류 없음 — 는 기획서 선언)를 다루는 열린 선언
    const touches = ob.screens.length ? screens.some((s) => ob.screens.includes(s)) || (plan.results || []).some((r) => (r.screens || []).some((s) => ob.screens.includes(s))) : ob.channel ? chans.has(ob.channel) : specTouched;
    if (touches) hits.push(id);
  }
  return hits;
}

// ---------------------------------------------------------------- 평가(재개방)

/**
 * 지문 방식 버전(계약 §3-4-5 "항목 종류와 지문 버전", 2026-10-12): v1 = 구성물 지문(디스크립션 전체 — 히스토리 포함), v2 = 디스크립션을 절별로 펼치고
 * `history` 하나만 뺀 지문(`lib/sources.js`). 버전이 없는 기존 기록은 v1로 비교한다(과거 확인 근거를 재해석하지 않는다). 이 변경 뒤의 새 확인은 v2.
 * 알 수 없는 버전은 추정하지 않는다 — 판정 불가(최종 빌드 거부, 예외 승인으로도 넘기지 못한다).
 */
const FP_VERSION = 2;
const KNOWN_FP = [1, 2];
const fpVersionOf = (rec) => (rec && rec.fpVersion !== undefined ? rec.fpVersion : 1);

/** 확인 시점·재확인 비교용 대상 지문(버전별). 반환 { values, origin }. */
function fingerprintOf(now, version) {
  if (version === 1) return { values: now.parts, origin: {} };
  const v = sources.v2Values(now.keys, now.snapshot);
  return { values: v.values, origin: v.origin };
}

/** 의무의 현재 대상 지문(시험·조회용 — 버전 지정). */
function targetFingerprint(root, rec, ob, version = FP_VERSION) {
  return fingerprintOf(currentTarget(root, rec, ob, {}), version).values;
}

/**
 * 장부를 현재 입력으로 평가한다: 확인된 의무의 대상 지문이 기록과 다르면 "재개방". 반환 항목에 effective 상태·재개방 사유를 붙인다.
 * 바뀐 대상(changed)은 구성물 키로 보이고(v2는 절별 차이를 detail에), 알 수 없는 지문 버전은 undeterminable(판정 불가 — 열림으로 본다, 장부에는 쓰지 않는다).
 */
function evaluate(root, rec, ledger, { channel = null } = {}) {
  const cache = {};
  const items = [];
  for (const ob of ledger.items) {
    // 그 종류 빌드의 의무: 그 종류 의무 + 기획서만 대상인 여러 종류 화면 의무 중 그 종류 화면이 든 것(기획서 공통 — 화면 없음 — 은 퍼블을 막지 않는다)
    if (channel && ob.channel !== channel && !(ob.channel === null && (ob.screens || []).some((x) => L().kindOfScreen(rec, x) === channel))) continue;
    const view = { ...ob, effective: ob.state, reopened: false, changed: [] };
    if (ob.state === 'confirmed' && ob.confirmed) {
      const version = fpVersionOf(ob.confirmed);
      if (!KNOWN_FP.includes(version)) {
        view.effective = 'open';
        view.undeterminable = `확인 기록의 지문 방식 버전(${JSON.stringify(version)})을 모른다 — 판정 불가(추정하지 않는다)`;
      } else {
        const now = currentTarget(root, rec, ob, cache);
        const fp = fingerprintOf(now, version);
        const raw = diffParts(onlyItems(ob.confirmed.fingerprint, now.items), fp.values);
        if (raw.length) {
          view.effective = 'open';
          view.reopened = true;
          view.changed = [...new Set(raw.map((k) => fp.origin[k] || sources.originOf(k, snap.itemInfo(root, rec, k.split('|')[0]).kind === 'B')))].sort();
          if (version === 2 && raw.some((k) => !view.changed.includes(k))) view.detail = raw;
        }
      }
    }
    items.push(view);
  }
  return items;
}

/** 잠금 안: 재개방을 장부에 반영(이력 + 상태). 반환: 바뀐 항목 id 목록. */
function persistReopen(root, rec, ledger) {
  const views = evaluate(root, rec, ledger);
  const reopened = [];
  for (const v of views) {
    if (!v.reopened) continue;
    const ob = ledger.items.find((x) => x.id === v.id);
    ob.state = 'open';
    ob.history.push({ at: nowIso(), event: 'reopened', changed: v.changed, previous: { by: ob.confirmed.by, at: ob.confirmed.at } });
    ob.confirmed = null;
    reopened.push(ob.id);
  }
  return reopened;
}

// ---------------------------------------------------------------- 생성(work plan --expect-result)

/**
 * 선언하는 순간 "열림"으로 만든다(잠금 안). 종류(`channel` — 계약 §2-1 뒤 퍼블 종류) = 지정 화면들의 종류.
 * 기획서는 모든 종류의 화면을 담으므로, 대상이 기획서(2)뿐이면 여러 종류에 걸쳐도 된다(종류 null). 퍼블 섹션이 대상이면 한 종류여야 한다.
 * 화면이 없으면: 작업 범위의 퍼블 종류가 하나면 그 종류, 퍼블 없이 기획서(2)뿐이면 기획서 공통 의무(종류 null).
 * 대상 섹션 = 작업 범위 중 그 종류의 섹션(범위에 없으면 두 섹션). both면 두 섹션으로 넓힌다(명시적 확장). 반환: 만든 항목 목록.
 */
function createFromPlan(root, rec, work, results, screens, { both = false } = {}) {
  const { channelOfScreen } = require('./checkpoint');
  // 의무를 만드는 쓰기는 장부가 이미 있을 때만(계약 §3-4-5 "첫 쓰기 경계"): 장부가 없으면 빈 장부를 만들어 같은 쓰기에 의무를 더하지 않는다 —
  // 그 첫 쓰기가 끊기고 장부 파일이 사라지면 의무가 조용히 사라질 수 있다. 장부는 업그레이드·`obligations start`가 먼저 만든다.
  if (read(root).kind === 'none') {
    throw new GateError(`--expect-result 거부 — 확인 의무 장부가 없다(장부 도입 전 프로젝트 — 확인 상태 불명). 의무는 장부가 있을 때만 만든다: 업그레이드(\`living upgrade\`)나 \`living obligations start --confirmed-by <이름> --evidence "<메모>"\`로 장부를 먼저 만든 뒤 다시 선언한다. 선언·장부는 바꾸지 않았다.`, 1);
  }
  let channel;
  const pubKinds = [...new Set(work.scope.map((s) => L().kindOfItem(s)).filter(Boolean))];
  if (screens.length) {
    const chans = [...new Set(screens.map((s) => channelOfScreen(rec, s)))];
    const specOnly = !both && work.scope.includes('2') && !chans.some((k) => work.scope.includes(`3/${k}`));
    if (chans.length !== 1 && !specOnly) throw new GateError(`--expect-result의 화면 ${screens.join(', ')}이 여러 퍼블 종류(${chans.join(', ')})에 걸치고 퍼블 섹션도 대상이다 — 퍼블 쪽 확인 의무는 한 종류에 속한다. 종류별로 나눠 선언한다(기획서만 대상이면 여러 종류에 걸쳐도 된다).`, 1);
    channel = chans.length === 1 ? chans[0] : null;
  } else if (pubKinds.length === 1) {
    channel = pubKinds[0];
  } else if (!pubKinds.length && work.scope.includes('2')) {
    channel = null; // 기획서 공통 의무
  } else {
    throw new GateError(`--expect-result에 화면이 없는데 작업 범위가 여러 퍼블 종류(${pubKinds.join(', ') || '없음'})다 — 어느 종류의 확인 의무인지 모호하다. --screens로 화면을 지정하거나 한 종류 범위의 작업에서 선언한다.`, 1);
  }
  const inScope = sectionsInScope(work.scope, channel);
  const sections = channel === null && !screens.length ? [2] : both || !inScope.length ? [2, 3] : inScope;
  const ledger = loadForWrite(root);
  persistReopen(root, rec, ledger);
  const at = nowIso();
  const made = results.map((text) => {
    const id = `ob-${String(ledger.next).padStart(3, '0')}`;
    ledger.next += 1;
    const ob = {
      id,
      text,
      screens: screens.slice(),
      channel,
      sections,
      sectionsFrom: both && inScope.length < 2 ? 'widened' : inScope.length ? 'work-scope' : 'unknown(두 섹션)',
      source: { work: work.id, declaredAt: at },
      state: 'open',
      confirmed: null,
      withdrawn: null,
      history: [{ at, event: 'created', work: work.id, sections }]
    };
    ledger.items.push(ob);
    return ob;
  });
  save(root, ledger, `create:${made.map((o) => o.id).join(',')}`);
  return made;
}

// ---------------------------------------------------------------- 확인·철회

function parseIds(raw) {
  const ids = String(raw === undefined || raw === null || raw === true ? '' : raw).split(',').map((s) => s.trim()).filter(Boolean);
  if (!ids.length) throw new GateError('확인할 의무 번호(ob-nnn,…)가 필요하다.', 1);
  if (ids.some((id) => ['all', '*'].includes(id))) throw new GateError('확인·철회는 항목별로만 한다 — 일괄 처리(all·*)는 없다.', 1);
  const bad = ids.filter((id) => !ID_RE.test(id));
  if (bad.length) throw new GateError(`의무 번호 형식이 아니다: ${bad.join(', ')} — \`living obligations\`의 ob-nnn을 쓴다.`, 1);
  if (new Set(ids).size !== ids.length) throw new GateError('의무 번호에 중복이 있다.', 1);
  return ids;
}

function needName(by, what) {
  if (typeof by !== 'string' || !by.trim()) throw new GateError(`${what}에는 --confirmed-by <이름>이 필요하다 — 사람이 확인했다는 선언이다(증명이 아니다).`, 1);
  return by.trim();
}

function needEvidence(evidence, what) {
  if (typeof evidence !== 'string' || !evidence.trim()) throw new GateError(`${what}에는 --evidence "<메모>"가 필요하다(무엇을 보고 확인했는가 — 기획서·리뷰 문서를 열어 본 내용).`, 1);
  return evidence.trim();
}

const notStarted = (state, what) =>
  state === 'lost'
    ? new GateError(`${what} 거부 — 확인 의무 장부가 "유실"(재조사 중)이다. \`living obligations resurvey\`로 모든 화면을 처리해 장부가 시작된 뒤 확인한다.`, 1)
    : new GateError(`${what} 거부 — 확인 의무 장부가 "확인 상태 불명"이다(과거 확인 이력을 알 수 없다). 먼저 \`living obligations start --confirmed-by <이름> --evidence "<메모>"\`로 사람이 인정한다.`, 1);

/**
 * `living confirm <ob-id,…> --confirmed-by <이름> --evidence "<메모>"`(잠금 안). 의무마다:
 *   장부가 시작되지 않았으면(불명·유실) 거부 / 대상 섹션 항목마다 그 항목을 덮은 마지막 체크포인트와 다르면 거부(체크포인트 뒤 손댄 흔적) /
 *   같은 화면을 다루는 열린 선언이 있으면 거부. 통과하면 확인 시점 대상 지문을 기록한다(하나라도 거부면 아무것도 기록하지 않는다).
 */
function confirm(root, rec, rawIds, { by, evidence, via = 'confirm', checkpoint = null, snapshot = null, exceptWork = null }) {
  const ids = parseIds(rawIds);
  const name = needName(by, '확인');
  const note = needEvidence(evidence, via === 'checkpoint' ? '체크포인트 --confirm' : '확인');
  const ledger = loadForWrite(root);
  if (ledger.state !== 'started') throw notStarted(ledger.state, '확인');
  persistReopen(root, rec, ledger);
  let cks = snapshot ? null : allCheckpoints(root);
  const failures = [];
  const done = [];
  for (const id of ids) {
    const ob = ledger.items.find((x) => x.id === id);
    if (!ob) {
      failures.push(`${id}: 장부에 없다`);
      continue;
    }
    if (ob.state === 'withdrawn') {
      failures.push(`${id}: 철회된 의무다`);
      continue;
    }
    if (ob.state === 'confirmed') {
      failures.push(`${id}: 이미 확인됐다(${ob.confirmed.by}, ${ob.confirmed.at}) — 대상이 바뀌면 자동으로 다시 열린다`);
      continue;
    }
    const decl = openDeclarationsOn(root, rec, ob, exceptWork);
    if (decl.length) {
      failures.push(`${id}: 같은 화면(${ob.screens.join(', ') || (ob.channel ? `${L().KIND_LABEL[ob.channel]} 공통` : '기획서 공통')})을 다루는 열린 선언이 있다(작업 ${decl.join(', ')}) — 그 작업의 체크포인트 뒤에 확인한다`);
      continue;
    }
    const now = currentTarget(root, rec, ob, {});
    if (!now.items.length) {
      failures.push(`${id}: ${ob.channel ? L().KIND_LABEL[ob.channel] : '기획서'}의 대상 섹션(${sectionsOf(root, ob).join('·')}) 입력이 없다(확인할 대상이 없다)`);
      continue;
    }
    {
      // 대상 섹션 항목마다 기준 스냅숏: 체크포인트 --confirm이면 지금 만드는 체크포인트가 덮는 항목은 그 스냅숏,
      // 나머지(그 작업 범위 밖 — 넓힌 의무의 다른 섹션)는 그 항목을 덮은 마지막 체크포인트
      let bad = null;
      for (const item of now.items) {
        if (snapshot && (snapshot.items || []).includes(item)) {
          const changed = diffParts(partsFrom(now.keys, snapshot, item), partsFrom(now.keys, now.snapshot, item));
          if (changed.length) {
            bad = `${item}: 체크포인트 스냅숏과 현재 입력이 다르다(${changed.slice(0, 5).join(', ')})`;
            break;
          }
          continue;
        }
        const ck = lastCheckpointFor(cks || (cks = allCheckpoints(root)), item);
        if (!ck) {
          bad = `${item}을 덮은 체크포인트가 없다 — 체크포인트로 점검된 상태에서만 확인한다(\`living checkpoint\`)${ob.sections && ob.sections.length > 1 && ob.sectionsFrom === 'widened' ? ' — 두 섹션으로 넓힌 의무는 두 섹션이 모두 체크포인트로 덮인 뒤에만 확인한다' : ''}`;
          break;
        }
        const changed = diffParts(partsFrom(now.keys, ck.snapshot, item), partsFrom(now.keys, now.snapshot, item));
        if (changed.length) {
          bad = `${item}의 대상이 마지막 체크포인트(${ck.id})와 다르다 — 체크포인트 뒤에 손댄 흔적: ${changed.slice(0, 6).join(', ')}${changed.length > 6 ? ` 외 ${changed.length - 6}건` : ''}. 편집을 마쳤으면 체크포인트를 다시 만든 뒤 확인한다`;
          break;
        }
      }
      if (bad) {
        failures.push(`${id}: ${bad}`);
        continue;
      }
    }
    done.push({ ob, parts: fingerprintOf(now, FP_VERSION).values });
  }
  if (failures.length) throw new GateError(`확인 거부(아무것도 기록하지 않았다):\n- ${failures.join('\n- ')}`, 1, { failures });
  const at = nowIso();
  for (const { ob, parts } of done) {
    ob.state = 'confirmed';
    ob.confirmed = { by: name, at, evidence: note, via, checkpoint, sections: sectionsOf(root, ob), fpVersion: FP_VERSION, fingerprint: parts };
    ob.history.push({ at, event: 'confirmed', by: name, evidence: note, via, checkpoint });
  }
  save(root, ledger, `confirm:${ids.join(',')}`);
  return done.map(({ ob }) => publicItem(ob));
}

/** 체크포인트 `--confirm` 사전 확인(검증기를 돌리기 전에 — 실패하면 체크포인트를 만들지 않는다). */
function precheckCheckpointConfirm(root, rec, ids, exceptWork) {
  const r = read(root);
  if (r.kind === 'damaged' || r.kind === 'pending') throw new GateError(`중단 — ${r.problem}`, 2);
  if (r.kind === 'lost') throw new GateError(`체크포인트 --confirm 거부 — ${r.problem}`, 1);
  if (!r.ledger || r.ledger.state !== 'started') throw notStarted(r.ledger ? r.ledger.state : 'unknown', '체크포인트 --confirm');
  for (const id of ids) {
    const ob = r.ledger.items.find((x) => x.id === id);
    if (!ob) throw new GateError(`체크포인트 --confirm: ${id}가 장부에 없다.`, 1);
    const decl = openDeclarationsOn(root, rec, ob, exceptWork);
    if (decl.length) throw new GateError(`체크포인트 --confirm 거부 — ${id}의 화면을 다루는 다른 작업의 열린 선언이 있다(${decl.join(', ')}).`, 1);
  }
}

/** `living confirm <ob-id> --withdraw --reason "<사유>" --confirmed-by <이름>`(잠금 안). */
function withdraw(root, rec, rawIds, { by, reason }) {
  const ids = parseIds(rawIds);
  const name = needName(by, '철회');
  if (typeof reason !== 'string' || !reason.trim()) throw new GateError('철회에는 --reason "<사유>"가 필요하다(화면 삭제, 선언 오류 등).', 1);
  const ledger = loadForWrite(root);
  persistReopen(root, rec, ledger);
  const failures = [];
  for (const id of ids) {
    const ob = ledger.items.find((x) => x.id === id);
    if (!ob) failures.push(`${id}: 장부에 없다`);
    else if (ob.state === 'withdrawn') failures.push(`${id}: 이미 철회됐다`);
  }
  if (failures.length) throw new GateError(`철회 거부(아무것도 기록하지 않았다):\n- ${failures.join('\n- ')}`, 1, { failures });
  const at = nowIso();
  for (const id of ids) {
    const ob = ledger.items.find((x) => x.id === id);
    ob.history.push({ at, event: 'withdrawn', by: name, reason: reason.trim(), previous: ob.state });
    ob.state = 'withdrawn';
    ob.withdrawn = { by: name, at, reason: reason.trim() };
    ob.confirmed = null;
  }
  save(root, ledger, `withdraw:${ids.join(',')}`);
  return ids.map((id) => publicItem(ledger.items.find((x) => x.id === id)));
}

/** `living obligations start --confirmed-by <이름> --evidence "<메모>"`: 불명(또는 장부 도입 전) → 시작됨. 1회 기록. 유실은 풀지 않는다. */
function start(root, { by, evidence }) {
  const name = needName(by, 'obligations start');
  if (typeof evidence !== 'string' || !evidence.trim()) throw new GateError('obligations start에는 --evidence "<메모>"가 필요하다(과거 확인 이력이 없음을 인정하는 근거).', 1);
  const r = read(root);
  if (r.kind === 'lost' || (r.ledger && r.ledger.state === 'lost')) {
    throw new GateError('obligations start 거부 — 확인 의무 장부가 "유실"이다(장부 도입 뒤 사용 중이던 의무 목록이 사라졌다). 1회 인정으로 풀지 않는다 — `living obligations resurvey`로 화면마다 다시 조사한다.', 1);
  }
  const ledger = loadForWrite(root);
  if (ledger.state === 'started') throw new GateError('확인 의무 장부는 이미 시작됐다(started) — obligations start는 1회 기록이다.', 1);
  const at = nowIso();
  ledger.state = 'started';
  ledger.started = { by: name, at, evidence: evidence.trim(), note: '과거 확인 이력이 없음을 사람이 인정했다 — 장부 시작 전 결과는 복구하지 않는다' };
  save(root, ledger, 'start');
  return { state: 'started', started: ledger.started, items: ledger.items.length };
}

/**
 * 빌드 예외 승인 기록(잠금 안) — 의무를 닫지 않는다. 그 빌드 한 번(버전 이름 + 빌드 입력 지문 + 산출물 지문 + 빌드 id)의 기록일 뿐.
 * 계약 §3-4-5 "빌드"(2026-10-08 정정): **발행 전에** 승인 대상 전부를 장부에 완료까지 기록한다 — 대상 번호가 장부에 없거나 열린 의무가 아니면
 * 아무것도 기록하지 않고 거부한다(건너뛰지 않는다. 빌드는 이 거부로 중단된다). 손상·유실·판정 보류·불명이면 `loadForWrite`·상태 확인이 거부한다.
 */
function recordAccepted(root, rec, accepted, build) {
  if (!accepted.length) return [];
  const ledger = loadForWrite(root);
  if (ledger.state !== 'started') throw new GateError(`예외 승인 기록 거부 — 확인 의무 장부가 "${STATE_LABEL[ledger.state] || ledger.state}"이다. 빌드를 중단한다 — 산출물을 발행하지 않았다.`, 2);
  persistReopen(root, rec, ledger);
  const bad = accepted.filter((a) => {
    const ob = ledger.items.find((x) => x.id === a.id);
    return !ob || ob.state !== 'open';
  });
  if (bad.length) {
    throw new GateError(
      `예외 승인 기록 거부(아무것도 기록하지 않았다) — 승인 대상이 장부의 열린 의무가 아니다: ${bad.map((a) => `${a.id}(${ledger.items.find((x) => x.id === a.id) ? `상태 ${ledger.items.find((x) => x.id === a.id).state}` : '장부에 없다'})`).join(', ')}. 빌드를 중단한다 — 산출물을 발행하지 않았다.`,
      2
    );
  }
  const at = nowIso();
  for (const a of accepted) ledger.items.find((x) => x.id === a.id).history.push({ at, event: 'accepted-unverified', by: a.by, build });
  save(root, ledger, `accept:${build.name}`);
  return accepted.map((a) => a.id);
}

/** 이 빌드의 승인 기록과 장부 항목의 기록이 같은가(버전 이름·빌드 id·입력·산출물 지문). */
const sameBuild = (a, b) => !!a && !!b && ['id', 'name', 'version', 'input', 'output'].every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

/**
 * 발행 직전 재검사(잠금 안, 계약 §3-4-5 "빌드"): 현재 장부를 **다시 읽어** ① 장부 상태가 정상(손상·유실·불명·판정 보류 아님)인지
 * ② 승인 대상 전부가 이 빌드의 승인 기록과 함께 있는지 ③ 최종본이면 이 채널의 열린 의무가 승인 대상뿐인지 ④ 최종본이면 판정 불가(알 수 없는 지문 버전) 의무가 없는지
 * ⑤ 최종본이면 이 채널의 반영 항목이 모두 닫혔는지(그 버전 범위 제외 포함)·짝 항목이 닫혔는지(§4-12 — 예외 승인으로 넘기지 못한다) 확인한다.
 * 하나라도 어긋나면 던진다 — 발행하지 않는다. 시작 때 읽어 둔 값으로 판정하지 않는다.
 */
function verifyBuild(root, rec, { accepted = [], build = null, final = false, channel = null, version = null }) {
  const r = read(root);
  if (r.kind !== 'ok' || r.ledger.state !== 'started') {
    throw new GateError(`발행 거부 — 발행 직전 확인 의무 장부가 정상이 아니다: ${r.problem || (r.ledger ? `상태 ${STATE_LABEL[r.ledger.state] || r.ledger.state}` : r.kind)}. 산출물을 발행하지 않았다.`, 2);
  }
  const missing = [];
  for (const a of accepted) {
    const ob = r.ledger.items.find((x) => x.id === a.id);
    const has = !!ob && ob.history.some((h) => h.event === 'accepted-unverified' && sameBuild(h.build, build));
    if (!has) missing.push(`${a.id}${ob ? '' : '(장부에 없다)'}`);
  }
  if (missing.length) throw new GateError(`발행 거부 — 승인 대상 ${missing.join(', ')}의 승인 기록이 이 빌드(${build && build.name}, 빌드 id ${build && build.id})와 함께 장부에 없다(발행 직전 장부를 다시 읽었다). 산출물을 발행하지 않았다.`, 2);
  if (final) {
    const views = evaluate(root, rec, r.ledger, { channel });
    const undet = views.filter((v) => v.undeterminable);
    if (undet.length) throw new GateError(`발행 거부 — 발행 직전 장부에 판정 불가 의무가 있다(알 수 없는 지문 방식 버전): ${undet.map((v) => v.id).join(', ')}. 예외 승인으로 넘기지 못한다. 산출물을 발행하지 않았다.`, 2);
    const open = views.filter((v) => v.effective === 'open' && !accepted.some((a) => a.id === v.id));
    if (open.length) throw new GateError(`발행 거부 — 발행 직전 장부에 승인되지 않은 열린 의무가 있다: ${open.map((v) => v.id).join(', ')}. 산출물을 발행하지 않았다.`, 2);
    const rv = require('./reflections').buildView(root, rec, r.ledger, { channel, version });
    if (rv.blocking.length || rv.pairBlocking.length) {
      throw new GateError(`발행 거부 — 발행 직전 장부에 닫히지 않은 반영 항목이 있다: ${[...rv.blocking.map((b) => `${b.id}(${b.label})`), ...rv.pairBlocking.map((p) => `짝 ${p.commentId}`)].join(', ')}. 예외 승인으로 넘기지 못한다. 산출물을 발행하지 않았다.`, 2);
    }
  }
  return { ok: true, recorded: accepted.map((a) => a.id) };
}

// ---------------------------------------------------------------- 끊긴 의도 결정(판정 보류)

/**
 * `living obligations resolve-intent (--adopt | --discard) --confirmed-by <이름> --evidence "<메모>"`(잠금 안): 판정 보류일 때만.
 *   --adopt   끊긴 의도의 **열림 변경만**(새 의무 생성) 현재 장부에 더한다 — 장부 전체 사본을 되돌리지 않는다(같은 쓰기에 섞인 확인·철회가 되살아나지 않는다).
 *             새 의무 번호가 현재 장부와 겹치면 다음 번호로 다시 매기고 보고한다. 닫힘 변경(확인·철회·1회 인정)·예외 승인 기록·그 밖의 변경은 적용하지 않고
 *             "적용하지 않은 변경"과 다시 할 명령을 보인다. 재개방은 결정 뒤 재계산이 현재 입력으로 다시 판정한다.
 *   --discard 의도를 무효로 표시한다(장부는 그대로).
 * 결정(누가·언제·증거·선택·적용/제외 변경 목록)은 장부 `intentDecisions`와 쓰기 기록(결정 쓰기의 의도 항목)에 남는다. 쓰기는 2단계 기록을 그대로 거치므로
 * 결정 중에 끊겨도 다시 결정할 수 있다(끊긴 결정 흔적은 건너뛴다).
 */
function resolveIntent(root, rec, { choice, by, evidence }) {
  if (choice !== 'adopt' && choice !== 'discard') throw new GateError('obligations resolve-intent에는 --adopt(열림 변경만 살린다) 또는 --discard(전부 버린다) 중 하나가 필요하다.', 1);
  const name = needName(by, 'obligations resolve-intent');
  const note = needEvidence(evidence, 'obligations resolve-intent');
  const r = read(root);
  if (r.kind !== 'pending') {
    throw new GateError(`결정 거부 — 확인 의무 장부가 판정 보류 상태가 아니다(${r.kind === 'ok' ? '정상' : r.kind === 'none' ? '장부 도입 전' : r.kind}). 끊긴 의도가 없으면 결정할 것이 없다.`, 1);
  }
  assertLocked(root);
  const view = r.intent;
  // 장부 파일이 없는 첫 쓰기 의도(`noLedger`)면 빈 "불명" 장부를 먼저 만든 뒤 그 위에 결정을 적용한다 — 살린 장부의 상태는 "불명"(장부 도입 전 프로젝트와 같다:
  // 의도의 1회 인정은 닫힘 변경이라 살리지 않는다, 최종 빌드는 `obligations start` 전까지 거부). 버릴 때도 결정 기록을 둘 곳이 필요해 같은 빈 장부를 만든다.
  const ledger = r.ledger ? clone(r.ledger) : emptyLedger('unknown', name);
  const at = nowIso();
  const applied = [];
  const renumbered = [];
  if (choice === 'adopt') {
    const maxNum = () => ledger.items.reduce((m, o) => Math.max(m, Number(/^ob-(\d+)$/.exec(o.id) ? /^ob-(\d+)$/.exec(o.id)[1] : 0)), 0);
    for (const c of view.changes.open.filter((x) => x.type === 'new')) {
      const item = clone(c.item);
      const from = item.id;
      if (ledger.items.some((o) => o.id === item.id)) {
        item.id = `ob-${String(Math.max(ledger.next, maxNum() + 1)).padStart(3, '0')}`;
        renumbered.push({ from, to: item.id });
      }
      item.state = 'open';
      item.confirmed = null;
      item.withdrawn = null;
      item.history = (item.history || []).filter((h) => !HISTORY_CLOSING.includes(h.event) && h.event !== 'reopened');
      item.history.push({ at, event: 'adopted', by: name, evidence: note, intent: view.id, ...(from !== item.id ? { renumberedFrom: from } : {}) });
      ledger.items.push(item);
      ledger.next = Math.max(ledger.next, Number(/^ob-(\d+)$/.exec(item.id)[1]) + 1);
      applied.push({ id: item.id, text: item.text, screens: item.screens, channel: item.channel, sections: item.sections, ...(from !== item.id ? { renumberedFrom: from } : {}) });
    }
  }
  const notApplied = choice === 'adopt' ? view.notApplied : [...view.changes.open.map((c) => c.sentence), ...view.notApplied];
  const decision = {
    at,
    by: name,
    evidence: note,
    choice,
    intent: { id: view.id, action: view.action, at: view.at, seal: view.seal },
    applied: applied.map((a) => a.id),
    renumbered,
    notApplied: choice === 'adopt' ? notApplied : [...new Set(notApplied)]
  };
  ledger.intentDecisions = [...(ledger.intentDecisions || []), decision];
  const reopened = persistReopen(root, rec, ledger);
  save(root, ledger, `resolve-intent:${choice}`, { resolves: r.journal.pending.map((p) => p.id), decision: { by: name, evidence: note, choice, intent: decision.intent, applied: decision.applied, renumbered, notApplied: decision.notApplied } });
  return {
    state: ledger.state,
    decision,
    applied,
    renumbered,
    notApplied: decision.notApplied,
    redo: [...view.changes.closed, ...view.changes.accepted].map((c) => c.sentence),
    reopened,
    items: ledger.items.length
  };
}

// ---------------------------------------------------------------- 복원(장부 손상)

/**
 * `living obligations restore --confirmed-by <이름> --evidence "<메모>"`(잠금 안): 장부 손상일 때만. 쓰기 기록의 마지막 완료 내용으로 장부를 되돌리고
 * (복원으로 되살아난 의무는 그대로), 복원 사실(누가·언제·왜·되돌린 장부의 봉인)을 장부 `restores`와 쓰기 기록에 남긴 뒤 재개방을 다시 계산한다.
 * 손상된 장부 파일은 지우지 않고 `.living/obligations-damaged/{시각}.json`으로 옮긴다.
 */
function restore(root, rec, { by, evidence }) {
  const name = needName(by, 'obligations restore');
  if (typeof evidence !== 'string' || !evidence.trim()) throw new GateError('obligations restore에는 --evidence "<메모>"가 필요하다(왜 복원하는가 — 장부가 바뀐 경위를 확인한 내용).', 1);
  const r = read(root);
  if (r.kind !== 'damaged') {
    if (r.kind === 'lost') throw new GateError(`복원 거부 — ${r.problem}`, 1);
    if (r.kind === 'pending') throw new GateError(`복원 거부 — 장부 손상이 아니라 판정 보류다: ${r.problem}`, 1);
    throw new GateError(`복원 거부 — 확인 의무 장부가 손상 상태가 아니다(${r.kind === 'none' ? '장부 도입 전 — 확인 상태 불명' : '정상'}). 복원은 쓰기 기록과 맞지 않는 장부에만 쓴다.`, 1);
  }
  assertLocked(root);
  const file = fileOf(root);
  let damaged = null;
  if (fs.existsSync(file)) {
    const bytes = fs.readFileSync(file);
    let sealField = null;
    try {
      sealField = JSON.parse(bytes.toString('utf8')).seal || null;
    } catch (_) {
      sealField = null;
    }
    const dest = path.join(root, '.living', DAMAGED_DIR, `${stampOf()}.json`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.renameSync(file, dest);
    damaged = { seal: sealField, fileSha256: snap.sha(bytes), movedTo: record.relPosix(root, dest) };
  }
  for (const p of r.journal.pending || []) appendJournal(root, { type: 'void', id: p.id, at: nowIso(), reason: '복원 — 마지막 완료 뒤의 끝나지 않은 의도' });
  const ledger = clone(r.journal.committed);
  const at = nowIso();
  const entry = { at, by: name, evidence: evidence.trim(), problem: r.problem.replace(/\. 쓰기 기록의 마지막 완료 내용으로.*$/, ''), damaged, restoredSeal: r.journal.lastCommit.seal };
  ledger.restores = [...(ledger.restores || []), entry];
  const reopened = persistReopen(root, rec, ledger);
  save(root, ledger, 'restore', { restore: { by: name, evidence: evidence.trim(), damagedSeal: damaged ? damaged.seal : null, restoredSeal: entry.restoredSeal } });
  return { state: ledger.state, restored: entry, items: ledger.items.length, reopened };
}

// ---------------------------------------------------------------- 유실 → 재조사

/** 과거 기록에 나온 가장 큰 의무 번호(재조사 장부가 번호를 겹치지 않게). */
function maxPastId(root) {
  let max = 0;
  const see = (id) => {
    const m = /^ob-(\d+)$/.exec(String(id || ''));
    if (m) max = Math.max(max, Number(m[1]));
  };
  for (const c of collectCandidates(root, null)) see(c.obligation);
  const lostBase = path.join(root, '.living', LOST_DIR);
  if (fs.existsSync(lostBase)) {
    for (const d of fs.readdirSync(lostBase)) {
      try {
        const l = JSON.parse(fs.readFileSync(path.join(lostBase, d, FILE), 'utf8'));
        if (l && typeof l.next === 'number') max = Math.max(max, l.next - 1);
      } catch (_) {
        /* 없음 */
      }
    }
  }
  return max;
}

/**
 * 재조사 후보: 남은 기록(`.living/active|history|released/{id}/` — 선언 plan.json, 체크포인트 기록의 선언)에서 과거 "확인할 결과"를 모은다.
 * [{ id(c-…), text, screens, channel, sections, obligation(그때 번호), work, at, from }] — 같은 결과(번호·문장·화면·채널)는 하나로.
 */
function collectCandidates(root, rec) {
  const { channelOfScreen } = require('./checkpoint');
  const seen = new Map();
  for (const w of workDirs(root)) {
    let scope = null;
    try {
      scope = JSON.parse(fs.readFileSync(path.join(w.dir, 'work.json'), 'utf8')).scope || null;
    } catch (_) {
      scope = null;
    }
    const decls = [];
    try {
      const plan = JSON.parse(fs.readFileSync(path.join(w.dir, 'plan.json'), 'utf8'));
      decls.push({ results: plan.results || [], at: plan.openedAt || null, from: `${w.area}/${w.id}/plan.json` });
    } catch (_) {
      /* 열린 선언 없음 */
    }
    for (const ck of checkpointsIn(w.dir)) if (ck && ck.declaration) decls.push({ results: ck.declaration.results || [], at: ck.declaration.openedAt || ck.at || null, from: `${w.area}/${w.id}/checkpoints#${ck.n || '?'}` });
    for (const d of decls) {
      for (const r of d.results) {
        if (!r || typeof r.text !== 'string' || !r.text.trim()) continue;
        const screens = Array.isArray(r.screens) ? r.screens.slice() : [];
        let channel = r.channel || null;
        let known = !!channel;
        if (!channel && rec && screens.length) { channel = channelOfScreen(rec, screens[0]); known = !!channel; }
        if (!known && scope) {
          const chans = [...new Set(scope.map((x) => L().kindOfItem(x)).filter(Boolean))];
          if (chans.length === 1) { channel = chans[0]; known = true; }
          else if (!chans.length && scope.includes('2') && !screens.length) { channel = null; known = true; } // 기획서 공통 결과
        }
        if (!known) continue;
        const key = JSON.stringify([r.obligation || null, r.text.trim(), screens, channel]);
        if (seen.has(key)) {
          seen.get(key).seenIn.push(d.from);
          continue;
        }
        const s = sectionsInScope(scope, channel);
        seen.set(key, {
          id: `c-${snap.sha(key).replace(/^sha256:/, '').slice(0, 8)}`,
          text: r.text.trim(),
          screens,
          channel,
          sections: s.length ? s : [2, 3],
          obligation: r.obligation || null,
          work: w.id,
          at: d.at,
          seenIn: [d.from]
        });
      }
    }
  }
  return [...seen.values()].sort((a, b) => String(a.at).localeCompare(String(b.at)) || a.id.localeCompare(b.id));
}

/** 퍼블 종류의 현재 화면 목록(기획서 2에서는 그 종류 접두어 화면, 그 종류 퍼블에서는 전부 — 구성물 키에서). */
function screensOfChannel(root, rec, kind) {
  const items = ['2', `3/${kind}`].filter((i) => snap.itemInfo(root, rec, i).rel);
  if (!items.length) return [];
  const s = snap.take(root, rec, items);
  const out = new Set();
  for (const k of Object.keys(s.components || {})) {
    const seg = k.split('|')[2];
    if (seg && seg !== '*' && snap.SCREEN_ID_RE.test(seg) && L().kindOfScreen(rec, seg) === kind) out.add(seg);
  }
  return [...out].sort();
}

// 재조사 단위 키: `{종류}|{화면|*}` — 기획서 공통(종류 없음)은 `spec|*`
const unitKey = (channel, screen) => `${channel || 'spec'}|${screen || '*'}`;

/** 재조사 단위: 종류마다 현재 화면 전부 + (화면 없는 후보가 있으면) "그 종류 공통", 기획서 공통 후보가 있으면 "기획서 공통". */
function resurveyUnits(root, rec, candidates) {
  const units = [];
  for (const k of L().kinds(rec)) {
    for (const s of screensOfChannel(root, rec, k.name)) units.push({ channel: k.name, screen: s });
    if (candidates.some((x) => x.channel === k.name && !x.screens.length)) units.push({ channel: k.name, screen: null });
  }
  if (candidates.some((x) => !x.channel && !x.screens.length)) units.push({ channel: null, screen: null });
  return units;
}

/** 재조사 조회(읽기 전용): 단위별 처리 상태와 후보. */
function resurveyView(root, rec) {
  const r = read(root);
  const ledger = r.kind === 'ok' || r.kind === 'pending' ? r.ledger : null;
  const lost = r.kind === 'lost' || (ledger && ledger.state === 'lost');
  const candidates = collectCandidates(root, rec);
  const units = resurveyUnits(root, rec, candidates);
  const done = (ledger && ledger.resurvey && ledger.resurvey.units) || {};
  const keys = new Set(units.map((u) => unitKey(u.channel, u.screen)));
  const view = units.map((u) => {
    const k = unitKey(u.channel, u.screen);
    return {
      channel: u.channel,
      screen: u.screen || '*',
      label: u.screen || (u.channel ? `(${L().KIND_LABEL[u.channel]} 공통 — 화면 없이 선언된 결과)` : '(기획서 공통 — 화면 없이 선언된 결과)'),
      done: done[k] || null,
      candidates: candidates.filter((c) => c.channel === u.channel && (u.screen ? c.screens.includes(u.screen) : !c.screens.length))
    };
  });
  const orphans = candidates.filter((c) => (c.screens.length ? c.screens.every((s) => !keys.has(unitKey(c.channel, s))) : !keys.has(unitKey(c.channel, null))));
  return {
    state: lost ? 'lost' : r.kind === 'ok' || r.kind === 'pending' ? ledger.state : r.kind,
    problem: r.problem || null,
    remaining: view.filter((u) => !u.done).length,
    units: view,
    orphans,
    note: '유실 장부는 화면마다 처리해야 풀린다(일괄 처리 없음): `living obligations resurvey --screen <화면|*> [--kind front|admin|spec] (--candidate <c-…,…> | --register "<문장>" … | --none) --confirmed-by <이름> --evidence "<메모>"`. 재등록한 의무는 열림으로 시작한다(과거 확인을 되살리지 않는다).'
  };
}

/**
 * 재조사 한 단위 처리(잠금 안): 의무 재등록(후보 선택 또는 새 문장) 또는 "다시 확인할 결과 없음" — 확인자·증거 필수.
 * 장부 도입 뒤 장부·쓰기 기록을 믿을 수 없는 상태(유실, 재조사 전)면 남은 파일을 옮기고 재조사용 장부(state lost)를 먼저 만든다.
 * 모든 단위가 처리되면 장부 started.
 */
function resurveyStep(root, rec, { screen, channel, candidates: rawCands, register = [], none = false, by, evidence }) {
  const name = needName(by, 'obligations resurvey');
  if (typeof evidence !== 'string' || !evidence.trim()) throw new GateError('obligations resurvey에는 --evidence "<메모>"가 필요하다(무엇을 근거로 다시 등록하거나 "없음"으로 판단했는가).', 1);
  if (typeof screen !== 'string' || !screen.trim()) throw new GateError('obligations resurvey 처리에는 --screen <화면 ID|*>가 필요하다(화면마다 처리 — 일괄 처리 없음).', 1);
  const cands = String(rawCands || '').split(',').map((s) => s.trim()).filter(Boolean);
  const texts = register.map((t) => String(t).trim()).filter(Boolean);
  if (register.length !== texts.length) throw new GateError('--register는 비어 있지 않은 문장이다.', 1);
  if (none && (cands.length || texts.length)) throw new GateError('--none은 --candidate·--register와 함께 쓰지 않는다.', 1);
  if (!none && !cands.length && !texts.length) throw new GateError('--candidate <c-…>·--register "<문장>"(의무 재등록) 또는 --none(다시 확인할 결과 없음) 중 하나가 필요하다.', 1);
  if (cands.some((c) => ['all', '*'].includes(c))) throw new GateError('후보는 항목별로 고른다 — 일괄 처리(all·*)는 없다.', 1);
  const sc = screen.trim() === '*' ? null : screen.trim();
  let ch = channel || null;
  if (sc) {
    const found = require('./checkpoint').channelOfScreen(rec, sc);
    if (!found) throw new GateError(`화면 ${sc}의 접두어가 프로젝트 기록의 퍼블 종류 접두어에 없다.`, 1);
    if (ch && ch !== found) throw new GateError(`화면 ${sc}는 ${L().KIND_LABEL[found]} 화면이다(--kind ${ch}).`, 1);
    ch = found;
  } else if (!ch) {
    throw new GateError('--screen *(공통)에는 --kind front|admin|spec이 필요하다(어느 종류 공통인지 — spec = 기획서 공통).', 1);
  } else if (ch === 'spec') {
    ch = null;
  }

  assertLocked(root);
  let r = read(root);
  if (r.kind === 'damaged') throw new GateError(`재조사 거부 — ${r.problem}. 손상은 재조사가 아니라 복원으로 푼다.`, 1);
  if (r.kind === 'pending') throw new GateError(`중단 — ${r.problem}. 결정 전에는 장부를 바꾸는 명령을 막는다.`, 2);
  if (r.kind === 'none' || (r.kind === 'ok' && r.ledger.state !== 'lost')) {
    throw new GateError(`재조사 거부 — 확인 의무 장부가 유실 상태가 아니다(${r.kind === 'none' ? '장부 도입 전 — 확인 상태 불명: `living obligations start`' : r.ledger.state === 'started' ? '시작됨' : '확인 상태 불명: `living obligations start`'}).`, 1);
  }
  let ledger;
  if (r.kind === 'lost') ledger = beginLost(root, r, name);
  else {
    applyRepair(root, r);
    ledger = r.ledger;
  }
  const all = collectCandidates(root, rec);
  const units = resurveyUnits(root, rec, all);
  const key = unitKey(ch, sc);
  if (!units.some((u) => unitKey(u.channel, u.screen) === key)) throw new GateError(`재조사 단위가 아니다: ${sc || `${ch ? L().KIND_LABEL[ch] : '기획서'} 공통`} — \`living obligations resurvey\`로 처리할 단위를 본다.`, 1);
  if (ledger.resurvey.units[key]) throw new GateError(`${sc || `${ch ? L().KIND_LABEL[ch] : '기획서'} 공통`}은 이미 처리했다(${ledger.resurvey.units[key].by}, ${ledger.resurvey.units[key].at}).`, 1);
  const pool = all.filter((c) => c.channel === ch && (sc ? c.screens.includes(sc) : !c.screens.length));
  const unknownC = cands.filter((c) => !pool.some((p) => p.id === c));
  if (unknownC.length) throw new GateError(`후보 ${unknownC.join(', ')}는 이 단위(${sc || `${ch ? L().KIND_LABEL[ch] : '기획서'} 공통`})의 후보가 아니다(${pool.map((p) => p.id).join(', ') || '후보 없음'}).`, 1);
  const at = nowIso();
  const made = [];
  const add = (text, from) => {
    const id = `ob-${String(ledger.next).padStart(3, '0')}`;
    ledger.next += 1;
    const sections = from ? from.sections : [2, 3];
    const ob = {
      id,
      text,
      screens: sc ? [sc] : [],
      channel: ch,
      sections,
      sectionsFrom: from ? 'resurvey-candidate' : 'unknown(두 섹션)',
      source: { resurvey: true, candidate: from ? from.id : null, previous: from ? from.obligation : null, work: from ? from.work : null, declaredAt: at },
      state: 'open',
      confirmed: null,
      withdrawn: null,
      history: [{ at, event: 'created', resurvey: true, by: name, evidence: evidence.trim(), candidate: from ? from.id : null, previous: from ? from.obligation : null }]
    };
    ledger.items.push(ob);
    made.push(ob.id);
  };
  for (const c of cands) {
    const from = pool.find((p) => p.id === c);
    add(from.text, from);
  }
  for (const t of texts) add(t, null);
  ledger.resurvey.units[key] = { channel: ch, screen: sc || '*', action: none ? 'none' : 'registered', obligations: made, candidates: cands, by: name, at, evidence: evidence.trim() };
  const remaining = units.filter((u) => !ledger.resurvey.units[unitKey(u.channel, u.screen)]);
  if (!remaining.length) {
    ledger.state = 'started';
    ledger.resurvey.completedAt = at;
    ledger.started = { by: name, at, evidence: evidence.trim(), note: `유실 뒤 재조사로 시작 — 단위 ${units.length}개 처리(재등록한 의무는 열림)` };
  }
  save(root, ledger, `resurvey:${key}`);
  return { state: ledger.state, unit: ledger.resurvey.units[key], registered: made, remaining: remaining.map((u) => u.screen || `${u.channel} 공통`) };
}

// ---------------------------------------------------------------- 조회·빌드 요약

function publicItem(ob, view) {
  const v = view || ob;
  return {
    id: ob.id,
    text: ob.text,
    screens: ob.screens,
    channel: ob.channel,
    sections: ob.sections || null,
    sectionsFrom: ob.sectionsFrom || null,
    source: ob.source,
    state: v.effective || ob.state,
    reopened: !!(view && view.reopened),
    changed: view && view.reopened ? view.changed : undefined,
    detail: view && view.detail ? view.detail : undefined,
    undeterminable: view && view.undeterminable ? view.undeterminable : undefined,
    fpVersion: ob.confirmed ? fpVersionOf(ob.confirmed) : undefined,
    confirmed: ob.confirmed ? { by: ob.confirmed.by, at: ob.confirmed.at, evidence: ob.confirmed.evidence, via: ob.confirmed.via, checkpoint: ob.confirmed.checkpoint, ...(ob.confirmed.legacy ? { legacy: ob.confirmed.legacy.note } : {}) } : null, // 구조 전환으로 옮긴 확인(계약 §2-1) — "이전 구조에서 확인됨" 표시
    withdrawn: ob.withdrawn || null,
    history: ob.history.map(({ fingerprint: _f, ...h }) => h)
  };
}

const LABEL = { open: '열림', confirmed: '확인됨', withdrawn: '철회' };
const STATE_LABEL = { started: '시작됨', unknown: '확인 상태 불명', missing: '없음(확인 상태 불명)', lost: '유실', damaged: '장부 손상', pending: '판정 보류(끊긴 쓰기)' };
const ZERO = () => ({ open: 0, reopened: 0, confirmed: 0, withdrawn: 0 });

/**
 * 조회·빌드용 장부 상태: { state: 'started'|'unknown'|'missing'|'lost'|'damaged', problem, items, counts, restores, resurvey, journal }.
 * missing = 장부 도입 전(확인 상태 불명), lost = 유실(재조사 전·중), damaged = 장부 손상(복원 필요).
 */
function status(root, rec, { channel = null, publication = false } = {}) {
  const r = read(root);
  const journal = r.journal && r.journal.legacy ? 'legacy(다음 잠금 안 접근에서 2단계 기록으로 옮긴다)' : undefined;
  if (r.kind === 'none') return { state: 'missing', problem: '확인 의무 장부가 없다 — 확인 상태 불명(장부 도입 전 프로젝트 — 업그레이드하면 불명 장부가 생기고, `living obligations start`로 해소한다)', items: [], counts: ZERO(), restores: [] };
  if (r.kind === 'damaged') return { state: 'damaged', problem: r.problem, items: [], counts: ZERO(), restores: [] };
  if (r.kind === 'lost') return { state: 'lost', problem: r.problem, items: [], counts: ZERO(), restores: [], resurvey: { started: false } };
  const l = r.ledger || missingLedger(); // 판정 보류(장부 파일 없음 — 첫 쓰기 의도)면 빈 불명 장부로 보인다
  const views = evaluate(root, rec, l, { channel });
  const items = views.map((v) => publicItem(l.items.find((x) => x.id === v.id), v));
  // 발행 여부 표시(계약 §3-4-5 "빌드", 표시만 — 막지 않는다): 예외 승인 기록마다 그 빌드의 인계본이 기록된 출력 위치에 있는지 대조한다(조회·doctor)
  const acceptances = [];
  if (publication) {
    const cache = new Map();
    for (const it of items) {
      for (const h of it.history) {
        if (h.event !== 'accepted-unverified' || !h.build) continue;
        h.publication = publicationOf(root, h.build, cache);
        acceptances.push({ id: it.id, at: h.at, by: h.by, build: { name: h.build.name, version: h.build.version, id: h.build.id || null, review: h.build.review || null, outDir: h.build.outDir || null }, publication: h.publication });
      }
    }
  }
  const decisions = (l.intentDecisions || []).map(publicDecision);
  const counts = { open: items.filter((i) => i.state === 'open').length, reopened: items.filter((i) => i.reopened).length, confirmed: items.filter((i) => i.state === 'confirmed').length, withdrawn: items.filter((i) => i.state === 'withdrawn').length };
  let problem = null;
  let resurvey;
  if (l.resurvey) {
    const doneN = Object.keys(l.resurvey.units || {}).length;
    resurvey = { started: true, startedAt: l.resurvey.startedAt, completedAt: l.resurvey.completedAt || null, done: doneN, lost: l.lost || null };
  }
  if (r.kind === 'pending') {
    // 판정 보류: 현재 장부의 항목은 보이되(참고) 상태는 'pending' — 최종 빌드·장부 쓰기를 막는다
    return { state: 'pending', ledgerState: r.ledger ? l.state : 'missing', problem: r.problem, started: l.started, items, counts, restores: l.restores || [], decisions, intent: publicIntent(r.intent), ...(publication ? { acceptances } : {}), resurvey, journal };
  }
  if (l.state === 'unknown') problem = '확인 상태 불명 — 장부 시작 전의 확인 이력을 알 수 없다(`living obligations start --confirmed-by <이름> --evidence "<메모>"`로 사람이 인정한다)';
  if (l.state === 'lost') {
    const v = resurveyView(root, rec);
    resurvey.remaining = v.remaining;
    problem = `확인 의무 장부 유실 — 재조사 중(남은 단위 ${v.remaining}개). \`living obligations resurvey\`로 화면마다 처리한다 — 모두 처리되기 전에는 최종 빌드·확인을 거부한다`;
  }
  return { state: l.state, problem, started: l.started, items, counts, restores: l.restores || [], decisions, ...(publication ? { acceptances } : {}), resurvey, journal };
}

/**
 * 예외 승인 기록의 발행 여부(계약 §3-4-5 "빌드"): 그 빌드의 인계본이 **기록된 출력 위치**에 같은 이름 + 같은 산출물 지문 + 같은 빌드 ID(인계본 HANDOFF.md)로 있으면
 * "발행됨", 없거나 다르면 "발행 확인 안 됨", 이름·지문은 같은데 인계본에서 빌드 ID를 확인할 수 없으면(이전 형식) "일치하는 산출물 있음 — 이 승인으로 발행됐는지 미확정".
 * 출력 위치가 기록에 없으면(이전 기록) "위치 기록 없음". 표시만 한다 — 아무것도 막지 않는다.
 */
function publicationOf(root, build, cache = new Map()) {
  const res = (state, label, reason) => ({ state, label, reason });
  if (!build.outDir) return res('no-location', '위치 기록 없음', '이 승인 기록에는 출력 위치가 없다(이전 형식 기록)');
  const dir = path.isAbsolute(build.outDir) ? build.outDir : path.join(root, build.outDir);
  const final = path.join(dir, build.name);
  const reviewFile = build.review ? path.join(dir, build.review) : null;
  const key = `${final}|${reviewFile || ''}`;
  let found = cache.get(key);
  if (!found) {
    if (!fs.existsSync(final)) found = { missing: true };
    else {
      try {
        // 발행 판정(§4-8 "발행 안전")과 통합: 완료 기록·산출물 해시·짝을 확인한다 — 승인 기록의 지문·빌드 ID 대조는 그 위에 더한다
        found = { judgement: publication.judge(final, { root }), fingerprint: outputFingerprint(final, reviewFile) };
      } catch (err) {
        found = { error: err.message };
      }
    }
    cache.set(key, found);
  }
  const unconfirmed = (why) => res('unconfirmed', '발행 확인 안 됨', why);
  if (found.missing) return unconfirmed(`출력 위치(${build.outDir})에 ${build.name}이 없다`);
  if (found.error) return unconfirmed(`산출물을 읽지 못했다(${found.error})`);
  const j = found.judgement;
  if (j.verdict === 'incomplete') return res('incomplete', '미완성 발행', `${j.reasons.join('; ')} — 사용 차단, 사람이 복구한다(\`living handoff verify\`)`);
  if (j.verdict === 'needs-check') return res('needs-check', '확인 필요', `${j.reasons.join('; ')} — 사용 보류`);
  if (found.fingerprint !== build.output) return unconfirmed('산출물 지문이 다르다 — 발행 뒤 퍼블리싱 파일이 바뀌었거나 다른 빌드의 산출물이다');
  if (j.verdict === 'pre-record' || !j.buildId) return res('ambiguous', '일치하는 산출물 있음 — 이 승인으로 발행됐는지 미확정', '퍼블리싱 파일 HANDOFF에서 빌드 ID를 확인할 수 없다(이전 형식 퍼블리싱 파일)');
  if (build.id && j.buildId === build.id) return res('published', '발행됨', '같은 이름·같은 산출물 지문·같은 빌드 ID, 완료 기록·해시 확인');
  return unconfirmed(`퍼블리싱 파일의 빌드 ID(${j.buildId})가 이 승인 기록(${build.id || '없음'})과 다르다`);
}

/** 조회·HANDOFF용: 끊긴 의도의 의무별 변경(복사본 내용 전체는 싣지 않는다). */
function publicIntent(view) {
  const strip = ({ item: _i, ...rest }) => rest;
  return {
    id: view.id,
    action: view.action,
    at: view.at,
    count: view.count,
    summary: view.summary,
    changes: { open: view.changes.open.map(strip), closed: view.changes.closed.map(strip), accepted: view.changes.accepted.map(strip), other: view.changes.other.map(strip) },
    adoptable: view.adoptable,
    notApplied: view.notApplied
  };
}

const publicDecision = (d) => ({ at: d.at, by: d.by, evidence: d.evidence, choice: d.choice, intent: d.intent, applied: d.applied, renumbered: d.renumbered, notApplied: d.notApplied });

module.exports = {
  FILE, JOURNAL, ID_RE, LABEL, STATE_LABEL, read, save, ensure, assertLocked, sealOf, loadForWrite, createFromPlan, confirm, precheckCheckpointConfirm, withdraw, start,
  FP_VERSION, targetFingerprint, needName, openDeclarationsOn, lastCheckpointFor, pageFileOf,
  recordAccepted, verifyBuild, publicationOf, resolveIntent, intentChanges, restore, resurveyView, resurveyStep, collectCandidates, status, evaluate, persistReopen, targetKeys, sectionsOf, resourcesOf, allCheckpoints, publicItem,
  parseIds, applyRepair, analyzeJournal, introducedAt, withIntroduced, channelOf, emptyLedger, clearForConversion
};
