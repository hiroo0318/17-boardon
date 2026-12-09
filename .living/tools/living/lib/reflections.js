'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { GateError } = require('./record');
const snap = require('./snapshot');
const sources = require('./sources');
const publication = require('./publication');

/**
 * 반영 큐와 반영 항목(계약 §4-12 "큐 형식 재정의(2026-10-23)·고칠 곳은 로컬 접수 때·오래된 큐 판정·반영 항목의 상태와 완료·확인 대상·닫힘과 범위 제외",
 * §2-1 "프로젝트 구성 재정의", §3-4-5 "항목 종류와 지문 버전").
 *
 * 큐 = **프로젝트 단위 파일 하나**(머리: 형식·프로젝트·내려받은 시각·사람). **출처는 항목마다**(`source.document: spec|front|admin`, 버전 id, 빌드 ID,
 * 퍼블 출처면 바인딩 기준). 큐에는 `targetRoom`·`targetBaseVersionId`·`needs…`가 **없다** — 고칠 곳(대상)은 접수 뒤 `living queue decide`로 항목마다 정한다.
 *   접수(`queue accept`): 큐 항목을 장부의 `queueItems`에 **대상 미결정**으로 등록(한 번의 장부 쓰기). 미결정 항목이 있으면 선언(`--queue-item`)·퍼블 최종 내보내기를 막는다.
 *   대상 정하기(`queue decide <큐 항목>=spec|front|admin[,…] --reason`): 대상마다 반영 항목(`rf-…`)을 만든다(같은 `commentId` 묶음 — 대상별 처리 결과·대상 버전).
 * 반영 항목은 확인 의무와 **같은 장부 파일**(`.living/obligations.json`의 `reflections`)에 든다. 상태:
 *   waiting(대기) → ready(확인 대기 — 그 항목을 선언한 작업의 체크포인트에서 대상 섹션·앵커 화면이 실제로 바뀜) → resolved(반영됨 — 사람의 반영 확인)
 *   → recheck(재확인 필요 — 확인 대상 지문이 바뀜) / withdrawn(철회 — 닫힘). 이번 버전 범위 제외(defers[])는 그 버전 최종 빌드에만 적용된다.
 * **발행 차단은 그 퍼블 종류의 미처리 항목만**(Admin 미처리가 Front 발행을 막지 않는다). 기획서 대상(`spec`) 항목은 퍼블 발행을 막지 않는다.
 * 확인 대상 지문은 v2(디스크립션 `history` 제외, `lib/sources.js`). 확인 의무의 예외 승인(`--accept-unverified`)으로 넘기지 못한다.
 */
const RF_RE = /^rf-\d{3,}$/;
const FP_VERSION = 2;
const QUEUE_FORMAT = 'living-review-queue';
const QUEUE_FORMAT_VERSION = 2;
const nowIso = () => new Date().toISOString();
const c0 = (qi) => qi.content.anchor;
const STATE_LABEL = { waiting: '대기', ready: '확인 대기', resolved: '반영됨', recheck: '재확인 필요', withdrawn: '철회', undecided: '대상 미결정' };
const VERDICT_LABEL = { ok: '진행 가능', check: '확인 필요', 'anchor-missing': '앵커 없음' };
const DOC_LABEL = { spec: '기획서', front: 'Front 퍼블리싱 화면', admin: 'Admin 퍼블리싱 화면' };
const TARGET_LABEL = { spec: '기획서', front: 'Front 퍼블', admin: 'Admin 퍼블' };
const TARGETS = ['spec', 'front', 'admin'];
const SECTION_LABEL = { 2: '기획', 3: '퍼블' };
const ob = () => require('./obligations'); // 순환 참조 회피(obligations가 조회·빌드 재검사에서 이 모듈을 부른다)
const L = () => require('./layout');

// ---------------------------------------------------------------- 큐 형식

// 버전 id(§4-12 재정의 · §2-1): 기획서 `spec-{버전}`, 퍼블 `front-3-{버전}`·`admin-3-{버전}`
const SPEC_VID_RE = /^spec-([0-9A-Za-z][0-9A-Za-z._-]*)$/;
const PUB_VID_RE = /^(front|admin)-3-([0-9A-Za-z][0-9A-Za-z._-]*)$/;

/** 버전 id → { document, version } 또는 null. */
function parseVersionId(v) {
  const s = String(v || '');
  let m = SPEC_VID_RE.exec(s);
  if (m) return { document: 'spec', version: m[1] };
  m = PUB_VID_RE.exec(s);
  return m ? { document: m[1], version: m[2] } : null;
}

const OLD_FORMAT_HINT = '옛 형식 큐다(머리에 channel·targetRoom이 있다 — 채널마다 기획서였던 이전 구조). 지금 형식은 프로젝트 단위 큐다 — 플랫폼에서 반영 목록을 다시 내려받으세요.';

/**
 * 큐 형식 검사(§4-12 재정의). 반환 { queue, problems:[문장], items:[큐 항목] }.
 * 머리: { format: 'living-review-queue', formatVersion: 2, project, downloadedAt, downloadedBy, items: [...] }
 * 항목: { queueItemId, commentId, anchor:{screenId,state,overlayId,markerId}, body, replies:[{author, at, body}], decidedBy, decidedAt,
 *         source:{ document: spec|front|admin, versionId, buildId(없으면 null), bindingRegistryRevision?, bindingRegistryHash?(퍼블 출처에만) } }
 * 옛 형식(머리에 `channel`·`targetRoom`)은 거부한다.
 */
function parseQueue(rec, raw, file = '큐') {
  const problems = [];
  let q = raw;
  if (typeof raw === 'string') {
    try {
      q = JSON.parse(raw);
    } catch (err) {
      return { queue: null, problems: [`${file}: JSON이 아니다(${err.message})`], items: [] };
    }
  }
  if (!q || typeof q !== 'object' || Array.isArray(q)) return { queue: null, problems: [`${file}: 큐는 객체다`], items: [] };
  if (q.channel !== undefined || q.targetRoom !== undefined || q.originRoom !== undefined) return { queue: q, problems: [OLD_FORMAT_HINT], items: [], oldFormat: true };
  if (q.format !== QUEUE_FORMAT || q.formatVersion !== QUEUE_FORMAT_VERSION) problems.push(`format·formatVersion은 "${QUEUE_FORMAT}"·${QUEUE_FORMAT_VERSION}이다(받은 값 ${JSON.stringify(q.format)}·${JSON.stringify(q.formatVersion)})`);
  if (typeof q.project !== 'string' || !q.project.trim()) problems.push('project(프로젝트)가 필요하다');
  if (typeof q.downloadedAt !== 'string' || Number.isNaN(Date.parse(q.downloadedAt))) problems.push('downloadedAt(내려받은 시각, ISO)이 필요하다');
  if (typeof q.downloadedBy !== 'string' || !q.downloadedBy.trim()) problems.push('downloadedBy(내려받은 사람)가 필요하다');
  if (!Array.isArray(q.items) || !q.items.length) problems.push('items(항목 목록)가 비어 있다');
  const items = [];
  const seen = new Set();
  (Array.isArray(q.items) ? q.items : []).forEach((it, i) => {
    const where = `items[${i}]${it && it.queueItemId ? `(${it.queueItemId})` : ''}`;
    if (!it || typeof it !== 'object') return problems.push(`${where}: 객체가 아니다`);
    for (const k of ['targetRoom', 'targetBaseVersionId', 'needsPolicyUpdate', 'needsSourceUpdate']) if (it[k] !== undefined) problems.push(`${where}: ${k}는 큐에 없다 — 고칠 곳은 접수 뒤 \`living queue decide\`로 정한다(§4-12)`);
    const before = problems.length;
    if (typeof it.queueItemId !== 'string' || !it.queueItemId.trim()) problems.push(`${where}: queueItemId가 필요하다`);
    else if (seen.has(it.queueItemId)) problems.push(`${where}: 같은 큐 안에 queueItemId가 겹친다`);
    else seen.add(it.queueItemId);
    if (typeof it.commentId !== 'string' || !it.commentId.trim()) problems.push(`${where}: commentId가 필요하다(대상 묶음 판정)`);
    const a = it.anchor;
    const kindOfAnchor = a && typeof a.screenId === 'string' ? L().kindOfScreen(rec, a.screenId) : null;
    if (!a || typeof a !== 'object' || typeof a.screenId !== 'string' || !snap.SCREEN_ID_RE.test(a.screenId)) problems.push(`${where}: anchor.screenId(화면 ID)가 필요하다`);
    else if (!kindOfAnchor) problems.push(`${where}: anchor.screenId ${a.screenId}의 접두어가 프로젝트 기록의 퍼블 종류(Front/Admin) 접두어에 없다`);
    if (a && a.markerId !== null && a.markerId !== undefined && !(Number.isInteger(a.markerId) && a.markerId > 0)) problems.push(`${where}: anchor.markerId는 양의 정수 또는 null이다`);
    if (typeof it.body !== 'string' || !it.body.trim()) problems.push(`${where}: body(리뷰어 원문)가 필요하다`);
    if (!Array.isArray(it.replies) || !it.replies.every((r) => r && typeof r.body === 'string' && typeof r.author === 'string' && typeof r.at === 'string')) problems.push(`${where}: replies(결정 시점까지의 답글 — [{author, at, body}], 없으면 [])가 필요하다`);
    if (typeof it.decidedBy !== 'string' || !it.decidedBy.trim() || typeof it.decidedAt !== 'string') problems.push(`${where}: decidedBy·decidedAt(플랫폼의 반영 결정자·시각)이 필요하다`);
    const src = it.source;
    if (!src || typeof src !== 'object') problems.push(`${where}: source(출처 문서)가 필요하다`);
    else {
      if (!TARGETS.includes(src.document)) problems.push(`${where}: source.document는 spec·front·admin이다(받은 값 ${JSON.stringify(src.document)})`);
      const v = parseVersionId(src.versionId);
      if (!v) problems.push(`${where}: source.versionId(${JSON.stringify(src.versionId)}) 형식을 알 수 없다 — 기획서 \`spec-{버전}\`, 퍼블 \`front-3-{버전}\`·\`admin-3-{버전}\``);
      else if (v.document !== src.document) problems.push(`${where}: source.versionId(${src.versionId})의 문서와 source.document(${src.document})가 다르다`);
      if (src.buildId !== null && src.buildId !== undefined && (typeof src.buildId !== 'string' || !src.buildId)) problems.push(`${where}: source.buildId는 문자열 또는 null이다`);
      const hasRev = src.bindingRegistryRevision !== undefined && src.bindingRegistryRevision !== null;
      if (src.document === 'spec' && (hasRev || src.bindingRegistryHash)) problems.push(`${where}: 기획서 출처에는 바인딩 기준(bindingRegistryRevision·Hash)이 없다(퍼블 출처에만)`);
      if (src.document !== 'spec' && TARGETS.includes(src.document)) {
        if (!Number.isInteger(src.bindingRegistryRevision) || src.bindingRegistryRevision < 0 || typeof src.bindingRegistryHash !== 'string' || !src.bindingRegistryHash) problems.push(`${where}: 퍼블 출처는 bindingRegistryRevision(0 이상 정수)·bindingRegistryHash가 필요하다`);
        if (kindOfAnchor && kindOfAnchor !== src.document) problems.push(`${where}: anchor.screenId ${a.screenId}는 ${L().KIND_LABEL[kindOfAnchor]} 화면인데 출처는 ${DOC_LABEL[src.document]}다`);
      }
    }
    if (problems.length === before) items.push(it);
  });
  return { queue: q, problems, items };
}

/** 큐 항목 내용(같은 queueItemId 재접수 대조): 댓글·앵커·원문·답글·결정·출처. */
function contentOf(it) {
  const a = it.anchor;
  return {
    commentId: it.commentId,
    anchor: { screenId: a.screenId, state: a.state || null, overlayId: a.overlayId || null, markerId: a.markerId || null },
    body: it.body,
    replies: it.replies.map((r) => ({ author: r.author, at: r.at, body: r.body })),
    decidedBy: it.decidedBy,
    decidedAt: it.decidedAt,
    source: { document: it.source.document, versionId: it.source.versionId, buildId: it.source.buildId || null, bindingRegistryRevision: it.source.bindingRegistryRevision === undefined ? null : it.source.bindingRegistryRevision, bindingRegistryHash: it.source.bindingRegistryHash || null }
  };
}

const NEW_ID_HINT = '같은 queueItemId는 철회 후에도 다시 쓸 수 없다. 기준이 바뀐 요청은 새 queueItemId로 발행받아야 한다(플랫폼에서 다시 결정 → 다음 반영 목록).';

/** 같은 queueItemId의 등록 항목과 새 큐 항목 비교 — 내용이 모두 같을 때만 "이미 등록됨". 반환 { same } | { same:false, diffs }. */
function compareSame(existing, content) {
  const diffs = Object.keys(content).filter((k) => JSON.stringify(content[k]) !== JSON.stringify((existing.content || {})[k]))
    .map((k) => `${k}(등록: ${JSON.stringify((existing.content || {})[k])} / 이 큐: ${JSON.stringify(content[k])})`);
  return diffs.length ? { same: false, diffs } : { same: true };
}

// ---------------------------------------------------------------- 오래된 큐 판정

function readBinding(root, rec) {
  const dir = path.join(root, rec.binding);
  const events = [];
  let problem = null;
  try {
    const text = fs.readFileSync(path.join(dir, 'binding.log.jsonl'), 'utf8');
    for (const line of text.split('\n')) if (line.trim()) events.push(JSON.parse(line));
  } catch (err) {
    problem = `바인딩 로그를 읽을 수 없다(${err.message})`;
  }
  let registry = null;
  try {
    registry = JSON.parse(fs.readFileSync(path.join(dir, 'registry.json'), 'utf8'));
  } catch (err) {
    problem = problem || `레지스트리를 읽을 수 없다(${err.message})`;
  }
  return { events, registry, problem };
}

/** 이벤트가 앵커(화면·상태·오버레이·마커)를 건드리는가 — 반환: 건드린 앵커 부분 이름 또는 null. */
function touches(e, a) {
  if (e.kind === 'screen' && e.id === a.screenId) return '화면';
  if (e.screenId !== a.screenId && !(e.kind === 'overlay' && a.overlayId && e.id === a.overlayId)) return null;
  if (e.kind === 'marker' && a.markerId && String(e.id) === String(a.markerId)) return `마커 ${a.markerId}`;
  if (e.kind === 'state' && a.state && String(e.id) === String(a.state)) return `상태 ${a.state}`;
  if (e.kind === 'overlay' && a.overlayId && e.id === a.overlayId) return `오버레이 ${a.overlayId}`;
  return null;
}

/** 현재 레지스트리에 앵커가 살아 있는가 — 없는 부분 이름 목록. */
function missingInRegistry(registry, a) {
  const gone = (x) => !x || x.deleted || x.status === 'deleted';
  const s = registry && registry.screens ? registry.screens[a.screenId] : null;
  if (gone(s)) return ['화면'];
  const out = [];
  if (a.markerId && gone(s.markers && s.markers[String(a.markerId)])) out.push(`마커 ${a.markerId}`);
  if (a.state && gone(s.states && s.states[a.state])) out.push(`상태 ${a.state}`);
  if (a.overlayId && gone(s.overlays && s.overlays[a.overlayId])) out.push(`오버레이 ${a.overlayId}`);
  return out;
}

/** 완료된 빌드들(발행 기록 `.living/publish.journal.jsonl`의 의도+완료 짝): [{ buildId, name, channel(종류), version, specVersion, sources }]. */
function completedBuilds(root) {
  const j = publication.readJournal(root);
  if (j.problem) return { problem: `발행 기록을 신뢰할 수 없다(${j.problem}) — 기준 지문을 얻을 수 없다` };
  const map = new Map();
  for (const e of j.entries) {
    const b = map.get(e.buildId) || {};
    b[e.type] = e;
    map.set(e.buildId, b);
  }
  const builds = [];
  for (const [buildId, b] of map) {
    const i = b.intent;
    if (!i || !b.commit) continue;
    builds.push({ buildId, name: i.name, channel: i.channel, version: i.version, specVersion: i.specVersion || i.room2Version || null, draft: !!i.draft, sources: i.sources || null });
  }
  return { builds };
}

/**
 * 기준 지문(§4-12 판정 ⓒ — 출처 빌드의 화면 소스 지문): 대상 섹션(room 2 = 기획서, 3 = 그 종류 퍼블)·화면의 기록된 부분 지문. 반환 { slot, basis } 또는 { problem }.
 *   출처 빌드 ID가 있으면 그 빌드의 기록(같은 버전에 빌드가 여럿이어도 그 빌드 하나 — 계약 §8 9나-2 조건 ⑤).
 *   기획서 대상인데 출처가 기획서(빌드 없음)면 그 기획서 버전을 기준으로 한 완료 빌드들의 기획서 지문(모두 같을 때만).
 *   이전 구조 기록(`living-sources/1`)은 쓰지 않는다(전환 — 비교 미사용).
 */
function baseSlot(root, it, room, target, screen) {
  const all = completedBuilds(root);
  if (all.problem) return { problem: all.problem };
  const slotOf = (b) => (b.sources && sources.comparable(b.sources) && b.sources.screens[screen] ? b.sources.screens[screen][String(room)] || null : null);
  const src = it.source;
  if (src.buildId) {
    const b = all.builds.find((x) => x.buildId === src.buildId);
    if (!b) return { problem: `출처 빌드 ${src.buildId}의 발행 기록이 이 프로젝트에 없다` };
    if (!sources.comparable(b.sources)) return { problem: `출처 빌드 ${b.name}의 기록은 ${b.sources ? '이전 구조(채널) 기록이다 — 비교에 쓰지 않는다' : '화면 소스 지문이 없다(지문 기록 전 빌드)'}` };
    if (room === 3 && b.channel !== target) return { problem: `출처 빌드(${b.name})는 ${L().KIND_LABEL[b.channel] || b.channel} 빌드라 ${TARGET_LABEL[target]}의 기준이 아니다` };
    const slot = slotOf(b);
    if (!slot) return { problem: `출처 빌드(${b.name}) 기록에 화면 ${screen}의 ${SECTION_LABEL[room]} 지문이 없다` };
    return { slot, basis: `빌드 ${b.name}` };
  }
  if (room === 2 && src.document === 'spec') {
    const v = parseVersionId(src.versionId);
    // 기획서 버전 표기는 `v1.1`(기획서 meta·--room2-version)과 `1.1`(큐 `spec-1.1`)이 섞인다 — 앞의 v만 다르면 같은 버전으로 본다(이미 남은 발행 기록도 그대로 비교된다)
    const bare = (x) => String(x == null ? '' : x).replace(/^v/i, '');
    const hits = all.builds.filter((b) => v && b.specVersion != null && bare(b.specVersion) === bare(v.version) && slotOf(b));
    if (!hits.length) return { problem: `기획서 ${src.versionId}를 기준으로 한 완료 빌드 기록(화면 ${screen} 기획서 지문)이 없다` };
    const first = JSON.stringify(slotOf(hits[0]));
    if (hits.some((b) => JSON.stringify(slotOf(b)) !== first)) return { problem: `기획서 ${src.versionId} 기준 빌드 기록이 여럿이고(${hits.map((b) => b.name).join(', ')}) 화면 ${screen} 지문이 서로 다르다` };
    return { slot: slotOf(hits[0]), basis: `기획서 ${src.versionId} 기준 빌드 ${hits.map((b) => b.name).join(', ')}` };
  }
  return { problem: `출처(${DOC_LABEL[src.document]} ${src.versionId})에 ${TARGET_LABEL[target]}의 기준 빌드가 없다` };
}

/** 현재 입력의 화면 소스 지문(빌드 기록과 같은 형식). kind null = 기획서만. */
function currentSources(root, rec, kind, cache) {
  const ck = kind || 'spec';
  if (cache && cache[ck]) return cache[ck];
  const items = (kind ? ['2', `3/${kind}`] : ['2']).filter((i) => snap.itemInfo(root, rec, i).rel);
  const s = snap.take(root, rec, items);
  const O = ob();
  const out = sources.screenSources(root, rec, kind, s, { resourcesOf: O.resourcesOf, pageFileOf: O.pageFileOf });
  if (cache) cache[ck] = out;
  return out;
}

/**
 * 대상 하나의 판정(§4-12 재정의 "판정"): 반환 { code, label, reasons:[], events:[], changed:[] }.
 *   기획서 대상(`spec`) — **기획서 지문만**: ⓒ 출처 기준 기획서 지문 ≠ 현재 → 확인 필요, ⓓ 근거 없음 → 확인 필요. 바인딩 기준이 없다는 이유만으로 확인 필요로 두지 않는다.
 *   퍼블 대상(`front`·`admin`) — 그 종류의 페이지·바인딩 + 출처 빌드 지문: ⓐ 바인딩 기준 뒤 앵커 삭제(또는 현재 레지스트리에 없음) → 앵커 없음,
 *     ⓑ 이름·동작 변경 → 확인 필요, ⓒ 출처 빌드 지문 ≠ 현재 → 확인 필요, ⓓ 근거 없음(출처 빌드 없음·다른 종류 출처) → 확인 필요.
 *     기획서 출처 댓글의 화면 항목은 바인딩 기준이 없어 **접수 시점 현재 바인딩**을 기준으로 하고 확인 필요로 둔다.
 */
function judgeTarget(root, rec, qi, target, ctx) {
  const it = qi.content;
  const a = it.anchor;
  const reasons = [];
  const evs = [];
  let code = 'ok';
  const room = target === 'spec' ? 2 : 3;
  if (room === 3) {
    const b = ctx.binding;
    const fromPub = it.source.document !== 'spec';
    const rev = fromPub ? it.source.bindingRegistryRevision : (qi.acceptedBinding ? qi.acceptedBinding.revision : null);
    if (!fromPub) {
      reasons.push(`ⓓ 기획서 출처 댓글이라 바인딩 기준이 없다 — 접수 시점 현재 바인딩(revision ${rev === null ? '?' : rev})을 기준으로 본다`);
      code = 'check';
    }
    if (b.problem) {
      reasons.push(`ⓓ ${b.problem}`);
      code = 'check';
    } else if (rev === null || rev === undefined) {
      reasons.push('ⓓ 바인딩 기준 revision을 알 수 없다');
      code = 'check';
    } else if (rev > b.events.length) {
      reasons.push(`ⓓ 출처의 바인딩 revision(${rev})이 현재 로그 길이(${b.events.length})보다 크다 — 다른 바인딩을 기준으로 만든 큐일 수 있다`);
      code = 'check';
    } else {
      if (fromPub && b.registry && b.registry.revision === rev && b.registry.hash !== it.source.bindingRegistryHash) {
        reasons.push(`ⓓ 출처의 revision(${rev})은 현재와 같은데 hash가 다르다 — 비교 근거를 믿을 수 없다`);
        code = 'check';
      }
      for (const e of b.events.slice(rev)) {
        const part = touches(e, a);
        if (!part || !['delete', 'relabel', 'change'].includes(e.op)) continue;
        evs.push({ eventId: e.eventId, op: e.op, part });
        if (e.op === 'delete') {
          reasons.push(`ⓐ 바인딩 revision ${rev} 이후 ${part} 삭제(이벤트 ${e.eventId})`);
          code = 'anchor-missing';
        } else {
          reasons.push(`ⓑ 바인딩 revision ${rev} 이후 ${part} ${e.op === 'relabel' ? '이름 변경' : '동작 변경'}(이벤트 ${e.eventId})`);
          if (code === 'ok') code = 'check';
        }
      }
      const missing = missingInRegistry(b.registry, a);
      if (missing.length && code !== 'anchor-missing') {
        reasons.push(`ⓐ 현재 레지스트리에 ${missing.join('·')}이 없다`);
        code = 'anchor-missing';
      }
    }
  }
  let changed = [];
  const bs = baseSlot(root, it, room, target, a.screenId);
  if (bs.problem) {
    reasons.push(`ⓓ 비교 근거 없음 — ${bs.problem}`);
    if (code === 'ok') code = 'check';
  } else {
    const cur = currentSources(root, rec, room === 3 ? target : null, ctx.cache);
    const now = (cur.screens[a.screenId] || {})[String(room)] || {};
    changed = sources.diffBase(bs.slot, now); // 히스토리는 양쪽이 절별로 분리돼 있을 때만 뺀다(§4-12 ⓒ)
    if (changed.length) {
      reasons.push(`ⓒ 출처 기준(${bs.basis}) 뒤 화면 ${a.screenId}의 ${room === 3 ? TARGET_LABEL[target] : '기획서'} 소스가 바뀌었다: ${changed.slice(0, 6).join(', ')}${changed.length > 6 ? ` 외 ${changed.length - 6}건` : ''}`);
      if (code === 'ok') code = 'check';
    }
  }
  return { code, label: VERDICT_LABEL[code], reasons, events: evs, changed };
}

function readQueueFile(file) {
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch (err) {
    throw new GateError(`큐 파일을 읽을 수 없다: ${file}(${err.message})`, 1);
  }
  return { text: buf.toString('utf8'), sha256: snap.sha(buf) };
}

/** `living queue check <큐.json>`(읽기 전용): 형식 검사 + 항목마다 등록 상태·대상별 예상 판정(세 대상 모두 — 대상은 접수 뒤 정한다). */
function checkQueue(root, rec, file) {
  const raw = readQueueFile(file);
  const parsed = parseQueue(rec, raw.text, file);
  const ctx = { binding: readBinding(root, rec), cache: {} };
  const r0 = ob().read(root);
  const existing = r0.ledger ? r0.ledger.queueItems || [] : [];
  const items = parsed.items.map((it) => {
    const content = contentOf(it);
    const same = existing.find((x) => x.queueItemId === it.queueItemId);
    const qi = { content, acceptedBinding: ctx.binding.registry ? { revision: ctx.binding.registry.revision, hash: ctx.binding.registry.hash } : null };
    const verdicts = {};
    for (const t of availableTargets(rec)) verdicts[t] = judgeTarget(root, rec, qi, t, ctx);
    return {
      queueItemId: it.queueItemId,
      commentId: it.commentId,
      anchor: it.anchor,
      source: it.source,
      kindOfScreen: L().kindOfScreen(rec, it.anchor.screenId),
      verdicts,
      registered: same ? (() => {
        const cmp = compareSame(same, content);
        return cmp.same ? `이미 등록됨(${same.decision ? `대상 ${same.decision.targets.join(',')}` : '대상 미결정'})` : `충돌 — 등록된 항목과 다르다: ${cmp.diffs.join(', ')}. ${NEW_ID_HINT}`;
      })() : null
    };
  });
  return {
    ok: !parsed.problems.length,
    file,
    sha256: raw.sha256,
    problems: parsed.problems,
    project: parsed.queue ? parsed.queue.project || null : null,
    bindingRevision: ctx.binding.registry ? ctx.binding.registry.revision : null,
    items,
    basis: '기준 지문: 발행 기록(.living/publish.journal.jsonl)의 완료된 빌드 기록 `sources`(새 구조 형식 living-sources/2만 — 이전 구조 기록은 비교하지 않는다). 출처 빌드 ID가 있으면 그 빌드, 기획서 출처면 그 기획서 버전 기준 빌드.'
  };
}

/** 대상으로 고를 수 있는 것: 기획서(기획서가 있으면) + 퍼블 폴더가 있는 종류. */
function availableTargets(rec) {
  return [...(rec.plan ? ['spec'] : []), ...L().publishKinds(rec).map((k) => k.name)];
}

// ---------------------------------------------------------------- 접수·대상 정하기

/**
 * `living queue accept <큐.json> --confirmed-by <이름>`(잠금 안): 형식 검사 → **모든 새 큐 항목을 한 번의 장부 쓰기로** 대상 미결정으로 등록.
 * 같은 queueItemId·같은 내용은 "이미 등록됨"(건너뜀), 다른 내용이면 **충돌로 접수 전체 거부**. 장부가 손상·유실·판정 보류·불명이면 거부.
 */
function accept(root, rec, file, { by }) {
  const O = ob();
  const name = O.needName(by, 'queue accept');
  const raw = readQueueFile(file);
  const parsed = parseQueue(rec, raw.text, file);
  if (parsed.problems.length) throw new GateError(`큐 접수 거부(아무것도 등록하지 않았다):\n- ${parsed.problems.join('\n- ')}`, 1, { problems: parsed.problems });
  const r = O.read(root);
  if (r.kind !== 'ok' && r.kind !== 'none') throw new GateError(`큐 접수 거부 — ${r.problem}`, r.kind === 'lost' ? 1 : 2);
  if (r.kind === 'none' || r.ledger.state !== 'started') {
    throw new GateError(`큐 접수 거부 — 확인 의무 장부가 "${r.kind === 'none' ? '없음(확인 상태 불명)' : O.STATE_LABEL[r.ledger.state] || r.ledger.state}"이다. 장부가 시작된 뒤 접수한다(불명은 \`living obligations start\`, 유실은 \`living obligations resurvey\`).`, 1);
  }
  const ledger = O.loadForWrite(root);
  const list = ledger.queueItems || (ledger.queueItems = []);
  const conflicts = [];
  const already = [];
  const fresh = [];
  for (const it of parsed.items) {
    const content = contentOf(it);
    const same = list.find((x) => x.queueItemId === it.queueItemId);
    if (!same) fresh.push({ it, content });
    else {
      const cmp = compareSame(same, content);
      if (cmp.same) already.push(it.queueItemId);
      else conflicts.push(`${it.queueItemId}: 등록된 항목과 다르다 — ${cmp.diffs.join('; ')}`);
    }
  }
  if (conflicts.length) throw new GateError(`큐 접수 거부 — 같은 queueItemId로 내용이 다른 항목이 있다(충돌, 아무것도 등록하지 않았다):\n- ${conflicts.join('\n- ')}\n${NEW_ID_HINT}`, 1, { conflicts });
  const binding = readBinding(root, rec);
  const at = nowIso();
  const q = parsed.queue;
  const made = fresh.map(({ it, content }) => {
    const qi = {
      queueItemId: it.queueItemId,
      commentId: it.commentId,
      content,
      queue: { file: path.basename(file), sha256: raw.sha256, format: q.format, formatVersion: q.formatVersion, project: q.project, downloadedAt: q.downloadedAt, downloadedBy: q.downloadedBy },
      acceptedBinding: binding.registry ? { revision: binding.registry.revision, hash: binding.registry.hash } : null,
      accepted: { by: name, at },
      decision: null,
      rfs: [],
      history: [{ at, event: 'accepted', by: name }]
    };
    list.push(qi);
    return qi;
  });
  if (made.length) O.save(root, ledger, `queue-accept:${made.map((m) => m.queueItemId).join(',')}`);
  return {
    accepted: made.map((x) => publicQueueItem(x)),
    alreadyRegistered: already,
    targets: availableTargets(rec),
    note: made.length
      ? '큐 항목은 대상 미결정으로 등록됐다 — 대상이 정해질 때까지 선언(`--queue-item`)과 퍼블 최종 내보내기를 막는다. 항목마다 고칠 곳(기획서 spec / Front front / Admin admin — 하나 이상)과 이유를 정해 `living queue decide <큐 항목>=<대상,…> --reason "<이유>" --confirmed-by <이름>`으로 기록한다(댓글 화면과 다른 종류의 퍼블 대상은 `admin@SVC-BO-01-00`처럼 **고칠 화면을 함께 지정** — 없으면 거부된다. 고칠 화면이 없다고 판단되면 대상을 빼지 말고 "새 화면 필요 / 대상 재판단"으로 멈춰 사용자에게 알린다 — 그 항목은 대상 미결정으로 남아 최종 내보내기를 막는다). 작업을 시작하기 전에 작업을 시작하기 전에 나눈 결과를 기획자에게 보인다(§4-12 — 승인 단계 없음, 대화로 바로 정정).'
      : '새로 등록한 항목이 없다.'
  };
}

/**
 * `--decide <큐 항목>=spec,front,admin@SVC-BO-01-00` 값 파싱(§4-12 "대상별 앵커 화면" 2026-10-24). 반환 { queueItemId, targets, screens: { 대상: 화면 ID } }.
 * `@화면 ID`는 그 대상(퍼블 종류)에서 고칠 화면이다 — 댓글 화면의 종류와 다른 퍼블 대상에는 반드시 지정한다(존재·종류 검사는 `anchorsFor`).
 * `@?`는 "이 종류는 고쳐야 하지만 화면 미정(새 화면 필요·재판단)"(§4-12 "두 미정 상태") — 다른 종류 퍼블 대상에만, 반영 항목을 만들지 않고 큐 항목의 `decision.pending`에 남는다.
 */
function parseDecide(raw) {
  const text = String(raw === undefined || raw === null || raw === true ? '' : raw).trim();
  const m = /^([^=\s]+)=(.+)$/.exec(text);
  if (!m) throw new GateError(`queue decide: 대상은 \`<큐 항목>=spec|front|admin[@<화면 ID>][,…]\` 형식이다(받은 값 ${JSON.stringify(raw)}).`, 1);
  const targets = [];
  const screens = {};
  const bad = [];
  for (const part of m[2].split(',').map((x) => x.trim()).filter(Boolean)) {
    const pm = /^([A-Za-z]+)(?:@(\S+))?$/.exec(part);
    if (!pm || !TARGETS.includes(pm[1])) {
      bad.push(part);
      continue;
    }
    if (pm[2] !== undefined && pm[2] !== '?' && !snap.SCREEN_ID_RE.test(pm[2])) throw new GateError(`queue decide: ${pm[1]}@${pm[2]} — 화면 ID 형식이 아니다(예: ${pm[1] === 'admin' ? 'admin@SVC-BO-01-00' : 'front@SVC-WB-01-00'} — 화면을 아직 못 정했으면 ${pm[1]}@?).`, 1);
    targets.push(pm[1]);
    if (pm[2] !== undefined) screens[pm[1]] = pm[2];
  }
  if (bad.length) throw new GateError(`queue decide: 대상은 spec(기획서)·front(Front 퍼블)·admin(Admin 퍼블)이다 — 받은 값 ${bad.join(', ')}`, 1);
  if (!targets.length || new Set(targets).size !== targets.length) throw new GateError('queue decide: 대상은 하나 이상, 중복 없이 고른다.', 1);
  return { queueItemId: m[1], targets: TARGETS.filter((t) => targets.includes(t)), screens };
}

/**
 * 대상별 앵커 화면 결정·검사(§4-12 "대상별 앵커 화면"): 반환 { anchors: { 대상: { anchor, origin } }, pending: [화면 미정(`@?`) 대상] }. 문제가 하나라도 있으면 **전부 모아** 거부한다(아무것도 등록하지 않는다).
 *   - 기획서 대상·댓글 화면과 같은 종류의 퍼블 대상: 지정하지 않으면 댓글 앵커, 지정하면 댓글 화면과 같아야 한다.
 *   - 댓글 화면과 다른 종류의 퍼블 대상: `@화면 ID` 필수 — 그 종류의 등록 접두어이고 바인딩 레지스트리에 활성 화면이어야 한다. 앵커는 그 화면(상태·오버레이·마커 없음).
 */
function anchorsFor(root, rec, qi, targets, screens) {
  const origin = qi.content.anchor;
  const originKind = L().kindOfScreen(rec, origin.screenId);
  const binding = readBinding(root, rec);
  const problems = [];
  const out = {};
  const pending = [];
  for (const t of targets) {
    const want = screens[t];
    const sameKind = t === 'spec' || t === originKind;
    if (want === '?') {
      if (sameKind) problems.push(`${t}@?: ${t === 'spec' ? '기획서 대상' : `${TARGET_LABEL[t]} 대상`}은 댓글 화면(${origin.screenId})을 쓴다 — 화면 미정(@?)은 댓글과 다른 종류의 퍼블 대상에만 쓴다`);
      else pending.push(t);
      continue;
    }
    if (sameKind) {
      if (want !== undefined && want !== origin.screenId) {
        problems.push(`${t}@${want}: ${t === 'spec' ? '기획서 대상' : `${TARGET_LABEL[t]} 대상`}은 댓글 화면(${origin.screenId})을 쓴다 — 다른 화면을 지정할 수 없다(지정하려면 \`${t}@${origin.screenId}\`이거나 지정하지 않는다)`);
        continue;
      }
      out[t] = { anchor: origin, origin };
      continue;
    }
    if (want === undefined) {
      problems.push(`${TARGET_LABEL[t]} 대상은 고칠 ${TARGET_LABEL[t].replace(' 퍼블', '')} 화면을 \`${t}@<화면 ID>\`로 지정하세요(댓글은 ${L().KIND_LABEL[originKind] || originKind} 화면 ${origin.screenId}에 달렸다). 고칠 화면이 없어 보이면("새 화면 필요 / 대상 재판단") 그 종류만 \`${t}@?\`(화면 미정)로 두고 나머지 대상은 그대로 진행한다 — 사용자에게 알린다(그 종류의 최종 내보내기만 막힌다)`);
      continue;
    }
    if (L().kindOfScreen(rec, want) !== t) {
      problems.push(`${t}@${want}: ${want}는 ${TARGET_LABEL[t]} 화면이 아니다(${TARGET_LABEL[t].replace(' 퍼블', '')} 종류의 등록 접두어: ${((L().kindOf(rec, t) || { prefixes: [] }).prefixes).join(', ') || '없음'})`);
      continue;
    }
    if (binding.problem || !binding.registry) {
      problems.push(`${t}@${want}: 바인딩 레지스트리를 읽을 수 없어 화면 존재를 확인하지 못했다(${binding.problem || '레지스트리 없음'})`);
      continue;
    }
    if (missingInRegistry(binding.registry, { screenId: want, markerId: null, state: null, overlayId: null }).length) {
      problems.push(`${t}@${want}: 바인딩 레지스트리에 활성 화면으로 없다(없거나 삭제된 화면) — 새 화면이 필요하면 먼저 발급하거나 \`${t}@?\`(화면 미정)로 두고 사용자에게 알린다`);
      continue;
    }
    out[t] = { anchor: { screenId: want, state: null, overlayId: null, markerId: null }, origin };
  }
  if (problems.length) throw new GateError(`queue decide 거부(아무것도 등록하지 않았다):\n- ${problems.join('\n- ')}`, 1, { problems });
  return { anchors: out, pending };
}

/**
 * `living queue decide <큐 항목>=<대상,…> --reason "<이유>" --confirmed-by <이름>`(잠금 안): 대상마다 반영 항목(`rf-…`)을 만든다 — 같은 `commentId` 묶음.
 * 이미 정한 항목을 다시 정하는 것은 그 항목의 반영 항목이 모두 대기(선언·확인 없음)일 때만 — 빠지는 대상의 항목은 철회(사유: 대상 다시 정함)하고 새 대상만 만든다.
 */
/** 화면 미정 대상을 채우는 명령 예시 — 이미 확정한 대상의 화면은 그대로 적는다(다시 정하기는 바뀐 대상에만 영향). */
function fillCommand(qi, t) {
  const d = qi.decision || { targets: [], pending: [], screens: {} };
  const parts = (d.targets || []).map((x) => (x === t ? `${x}@<화면 ID>` : (d.pending || []).includes(x) ? `${x}@?` : (d.screens || {})[x] ? `${x}@${d.screens[x]}` : x));
  return `living queue decide ${qi.queueItemId}=${parts.join(',')} --reason "<이유>" --confirmed-by <이름>`;
}

function decide(root, rec, raw, { reason, by }) {
  const O = ob();
  const name = O.needName(by, 'queue decide');
  if (typeof reason !== 'string' || !reason.trim()) throw new GateError('queue decide에는 --reason "<이유>"가 필요하다(왜 그 대상을 고치는가 — 기획서 디스크립션·바인딩·페이지 소스를 근거로).', 1);
  const { queueItemId, targets, screens } = parseDecide(raw);
  const avail = availableTargets(rec);
  const unavailable = targets.filter((t) => !avail.includes(t));
  if (unavailable.length) throw new GateError(`queue decide: ${unavailable.map((t) => TARGET_LABEL[t]).join('·')}는 이 프로젝트에 없다(고를 수 있는 대상: ${avail.join(', ') || '없음'} — 퍼블 폴더가 있는 종류만).`, 1);
  const ledger = O.loadForWrite(root);
  if (ledger.state !== 'started') throw new GateError(`queue decide 거부 — 확인 의무 장부가 "${O.STATE_LABEL[ledger.state] || ledger.state}"이다.`, 1);
  const qi = (ledger.queueItems || []).find((x) => x.queueItemId === queueItemId);
  if (!qi) throw new GateError(`queue decide: 큐 항목 ${queueItemId}가 접수되지 않았다(\`living queue accept\` 먼저).`, 1);
  const { anchors, pending } = anchorsFor(root, rec, qi, targets, screens);
  const confirmed = targets.filter((t) => !pending.includes(t)); // 반영 항목을 만드는 대상(화면 확정). 화면 미정(@?) 대상은 `decision.pending`에만 남는다.
  const list = ledger.reflections || (ledger.reflections = []);
  const mine = qi.rfs.map((id) => list.find((x) => x.id === id)).filter(Boolean);
  let active = mine.filter((rf) => rf.state !== 'withdrawn');
  // 다시 정하기(§4-12): 빠지는 대상뿐 아니라 **대상 화면이 바뀌는** 대상도 선언·처리 전일 때만 철회하고 다시 만든다.
  const stale = (rf) => !confirmed.includes(rf.target) || rf.anchor.screenId !== anchors[rf.target].anchor.screenId;
  if (qi.decision) {
    const busy = active.filter((rf) => rf.state !== 'waiting' || (rf.links || []).length);
    if (active.some((rf) => stale(rf) && busy.includes(rf))) throw new GateError(`queue decide 거부 — ${queueItemId}의 반영 항목 ${busy.filter(stale).map((x) => x.id).join(', ')}가 이미 선언·처리 중이다. 그 대상을 빼거나 대상 화면을 바꾸려면 항목을 \`living queue withdraw\`로 철회한 뒤 다시 정한다.`, 1);
  }
  const at = nowIso();
  const ctx = { binding: readBinding(root, rec), cache: {} };
  const withdrawn = [];
  for (const rf of active) {
    if (!stale(rf)) continue;
    const why = confirmed.includes(rf.target) ? `대상 화면 다시 정함(${rf.target}@${anchors[rf.target].anchor.screenId})` : pending.includes(rf.target) ? `대상 화면을 미정으로 되돌림(${rf.target}@?)` : `대상 다시 정함(${targets.join(',')})`;
    // 다시 정하기로 빠진 대상 = 오분류 정정(처리 결과에 넣지 않는다 — `queue withdraw`의 실제 철회와 구별, 2026-10-27)
    rf.history.push({ at, event: 'withdrawn', by: name, reason: `${why} — ${reason.trim()}`, previous: rf.state, via: 'redecide' });
    rf.state = 'withdrawn';
    rf.withdrawn = { by: name, at, reason: `${why} — ${reason.trim()}`, redecided: true };
    withdrawn.push(rf.id);
  }
  active = active.filter((rf) => rf.state !== 'withdrawn');
  const made = [];
  for (const t of confirmed) {
    if (active.some((rf) => rf.target === t)) continue;
    const id = `rf-${String(ledger.nextRf || 1).padStart(3, '0')}`;
    ledger.nextRf = (ledger.nextRf || 1) + 1;
    const verdict = { ...judgeTarget(root, rec, qi, t, ctx), at };
    const c = qi.content;
    const rf = {
      id,
      queueItemId: qi.queueItemId,
      commentId: qi.commentId,
      target: t,
      room: t === 'spec' ? 2 : 3,
      channel: t === 'spec' ? L().kindOfScreen(rec, anchors[t].anchor.screenId) : t, // 앵커 화면 종류(기획서 대상) 또는 퍼블 종류
      kind: t === 'spec' ? 'spec' : 'screen',
      doc: DOC_LABEL[c.source.document],
      anchor: anchors[t].anchor, // 대상 화면 — 작업 연결·체크포인트·반영 확인·확인 대상 기본값의 기준
      origin: c.anchor, // 원래 댓글 위치 — 처리 결과(플랫폼)·HANDOFF 반영 항목 절·큐 재접수 대조·판정(출처 빌드 지문)의 기준
      originKind: L().kindOfScreen(rec, c.anchor.screenId),
      body: c.body,
      source: c.source,
      verdict,
      accepted: qi.accepted,
      decided: { by: name, at, reason: reason.trim() },
      state: 'waiting',
      links: [],
      ready: null,
      resolved: null,
      withdrawn: null,
      defers: [],
      firstFinal: null,
      history: [{ at, event: 'decided', by: name, target: t, reason: reason.trim(), verdict: verdict.code }]
    };
    list.push(rf);
    qi.rfs.push(id);
    made.push(rf);
  }
  qi.decision = { targets, pending, screens: Object.fromEntries(confirmed.filter((t) => anchors[t].anchor.screenId !== c0(qi).screenId).map((t) => [t, anchors[t].anchor.screenId])), reason: reason.trim(), by: name, at };
  qi.history.push({ at, event: qi.history.some((h) => h.event === 'decided') ? 'redecided' : 'decided', by: name, targets, pending, screens: qi.decision.screens, reason: reason.trim(), made: made.map((x) => x.id), withdrawn });
  O.save(root, ledger, `queue-decide:${queueItemId}=${targets.map((t) => (pending.includes(t) ? `${t}@?` : t)).join(',')}`);
  return { queueItem: publicQueueItem(qi, qi.rfs.map((id) => list.find((x) => x.id === id)).filter(Boolean)), made: made.map((x) => publicItem(x)), withdrawn, pending: pending.map((t) => ({ target: t, label: `${TARGET_LABEL[t].replace(' 퍼블', '')} 화면 미정`, fill: fillCommand(qi, t) })) };
}

// ---------------------------------------------------------------- 대상(확인 대상)

/** 반영 항목의 범위 항목: 기획서 대상 = `2`, 퍼블 대상 = `3/{종류}`. */
const itemOf = (rf) => (rf.room === 2 ? '2' : `3/${rf.target || rf.channel}`);

/**
 * 항목 찾기(rf 번호, 또는 `queueItemId` — 그 큐 항목의 반영 항목이 하나일 때만, `queueItemId:대상` 형식이면 그 대상).
 * 한 큐 항목에 대상이 여럿이면 queueItemId만으로는 모호하다 — rf 번호나 `:대상`을 쓴다.
 */
function find(list, idOrQ) {
  const byId = list.find((x) => x.id === idOrQ);
  if (byId) return byId;
  const m = /^(.+):(spec|front|admin)$/.exec(String(idOrQ));
  if (m) return list.find((x) => x.queueItemId === m[1] && x.target === m[2] && x.state !== 'withdrawn') || null;
  const hits = list.filter((x) => x.queueItemId === idOrQ && x.state !== 'withdrawn');
  return hits.length === 1 ? hits[0] : null;
}

function parseIds(raw, what) {
  const ids = String(raw === undefined || raw === null || raw === true ? '' : raw).split(',').map((s) => s.trim()).filter(Boolean);
  if (!ids.length) throw new GateError(`${what}: 반영 항목 번호(rf-nnn 또는 queueItemId)가 필요하다.`, 1);
  if (ids.some((id) => ['all', '*'].includes(id))) throw new GateError(`${what}: 일괄 처리(all·*)는 없다 — 항목별로 한다.`, 1);
  if (new Set(ids).size !== ids.length) throw new GateError(`${what}: 번호에 중복이 있다.`, 1);
  return ids;
}

/**
 * 기본 확인 대상(§4-12 표): 정책 → 앵커 마커 설명 + 화면 정보·정책·케이스 / 디자인 전 와이어프레임(기획 소스) → article + 앵커 마커 설명 /
 * 퍼블 → 페이지·map·그 페이지가 쓰는 공통 자원. 마커 없는 자유 댓글이면 화면 전체.
 */
function defaultTargets(rf) {
  const S = rf.anchor.screenId;
  const n = rf.anchor.markerId;
  if (rf.room === 3) return [`${S}:page`];
  if (!n) return [`${S}:screen`];
  // 기획서 대상(§4-12 재정의): 앵커 마커 설명 + 화면 정보·정책·케이스. 기획서에 달린 댓글(디자인 전 와이어프레임)이면 article도 함께.
  const base = [`${S}:marker:${n}`, `${S}:info`, `${S}:policy`, `${S}:cases`];
  return rf.kind === 'policy' || !(rf.source && rf.source.document === 'spec') ? base : [`${S}:article`, ...base];
}

/**
 * 확인자가 더하는 대상(`--scope a,b`): marker:N · info · policy · cases · article · screen(앵커 화면 전체) · screen:<화면 ID>(같은 채널 다른 화면 전체) · assets(그 섹션의 공통 부분).
 * 좁히기(`-…`)와 `history`(기획 쪽 유일한 제외)는 거부한다. 반환: 정규화된 대상 목록(기본값 포함).
 */
function targetsWith(rf, rec, rawScope) {
  const base = defaultTargets(rf);
  const S = rf.anchor.screenId;
  const adds = String(rawScope === undefined || rawScope === null ? '' : rawScope).split(',').map((s) => s.trim()).filter(Boolean);
  const out = [...base];
  // 같은 종류의 다른 화면(퍼블 대상은 그 종류, 기획서 대상은 앵커 화면 종류)
  const prefixes = (L().kindOf(rec, rf.channel) || { prefixes: [] }).prefixes;
  for (const a of adds) {
    if (a.startsWith('-')) throw new GateError(`--scope ${a}: 확인 대상은 기본값(${base.join(', ')})보다 좁힐 수 없다 — 더하기만 한다(§4-12).`, 1);
    let t = null;
    const m = /^(marker):(\d+)$/.exec(a) || /^(screen):(.+)$/.exec(a);
    if (a === 'history') throw new GateError('--scope history: 히스토리는 확인 대상에서 제외한다(기획 쪽 유일한 제외 — 화면 정보·정책·케이스는 제외하지 않는다).', 1);
    if (m && m[1] === 'marker') t = rf.room === 3 ? `${S}:page` : `${S}:marker:${m[2]}`;
    else if (m && m[1] === 'screen') {
      if (!snap.SCREEN_ID_RE.test(m[2]) || !prefixes.some((p) => m[2].startsWith(`${p}-`))) throw new GateError(`--scope ${a}: 같은 퍼블 종류(${L().KIND_LABEL[rf.channel] || rf.channel})의 화면 ID가 아니다.`, 1);
      t = rf.room === 3 ? `${m[2]}:page` : `${m[2]}:screen`;
    } else if (a === 'screen') t = rf.room === 3 ? `${S}:page` : `${S}:screen`;
    else if (a === 'assets') t = 'assets';
    else if (['info', 'policy', 'cases', 'article'].includes(a) && rf.room === 2) t = `${S}:${a}`;
    else throw new GateError(`--scope ${a}: 모르는 대상이다 — ${rf.room === 2 ? 'marker:N · info · policy · cases · article · ' : ''}screen · screen:<화면 ID> · assets.`, 1);
    if (!out.includes(t)) out.push(t);
  }
  return out;
}

/** 대상 목록 → 부분 키(스냅숏 기준 — 마커 목록·공통 자원 목록은 그 스냅숏에서 정한다). */
function keysOf(root, rec, rf, targets, snapshot) {
  const item = itemOf(rf);
  const info = snap.itemInfo(root, rec, item);
  const keys = new Set();
  const O = ob();
  for (const t of targets) {
    if (t === 'assets') {
      keys.add(`${item}|channel-assets|*`);
      continue;
    }
    const [S, part, n] = t.split(':');
    if (rf.room === 3) {
      keys.add(`${item}|page|${S}`);
      keys.add(`${item}|map|${S}`);
      if (info.rel) {
        let files = [];
        try {
          files = O.resourcesOf(root, info, O.pageFileOf(root, info, S));
        } catch (_) {
          files = [];
        }
        for (const f of files) keys.add(`${item}|file|${f}`);
      }
      continue;
    }
    const descKeys = (subs) => subs.forEach((x) => keys.add(`${item}|desc.${x}|${S}`));
    if (part === 'article') keys.add(`${item}|article|${S}`);
    else if (part === 'info') descKeys(['screen']);
    else if (part === 'policy') descKeys(['policy']);
    else if (part === 'cases') descKeys(['cases']);
    else if (part === 'marker') descKeys([`marker.${n}`]);
    else if (part === 'screen') {
      if (info.kind !== 'B') keys.add(`${item}|article|${S}`);
      const p = snapshot.parts && snapshot.parts[item] && snapshot.parts[item][S];
      descKeys(['screen', 'policy', 'cases', ...Object.keys((p && p.markers) || {}).map((x) => `marker.${x}`)]);
    }
  }
  return [...keys].sort();
}

function valuesOf(keys, snapshot) {
  const v = {};
  for (const k of keys) v[k] = sources.partValue(snapshot, k);
  return v;
}

// ---------------------------------------------------------------- 평가(재확인 필요)

/** 항목의 유효 상태: resolved인데 확인 대상 지문이 바뀌면 recheck(바뀐 대상 목록). 알 수 없는 지문 버전은 판정 불가. */
function evaluate(root, rec, ledger, { channel = null } = {}) {
  const cache = {};
  const take = (item) => cache[item] || (cache[item] = snap.take(root, rec, [item].filter((i) => snap.itemInfo(root, rec, i).rel)));
  return (ledger.reflections || [])
    .filter((rf) => !channel || rf.target === channel)
    .map((rf) => {
      const view = { ...rf, effective: rf.state, changed: [] };
      if (rf.state === 'recheck') {
        const last = [...(rf.history || [])].reverse().find((x) => x.event === 'recheck');
        if (last && Array.isArray(last.changed)) view.changed = last.changed; // 장부에 기록된 재확인 사유
      }
      if (rf.state === 'resolved' && rf.resolved) {
        const ver = rf.resolved.fpVersion === undefined ? null : rf.resolved.fpVersion;
        if (ver !== FP_VERSION) {
          view.effective = 'recheck';
          view.undeterminable = `확인 기록의 지문 방식 버전(${JSON.stringify(ver)})을 모른다 — 판정 불가(추정하지 않는다)`;
        } else {
          const s = take(itemOf(rf));
          const now = valuesOf(keysOf(root, rec, rf, rf.resolved.targets, s), s);
          const changed = sources.diff(rf.resolved.fingerprint, now);
          if (changed.length) {
            view.effective = 'recheck';
            view.changed = changed;
          }
        }
      }
      return view;
    });
}

/** 잠금 안: 재확인 필요를 장부에 반영(이력 + 상태). 반환: 바뀐 항목 번호. */
function persistRecheck(root, rec, ledger) {
  const out = [];
  for (const v of evaluate(root, rec, ledger)) {
    if (v.effective !== 'recheck' || v.state !== 'resolved' || v.undeterminable) continue;
    const rf = ledger.reflections.find((x) => x.id === v.id);
    rf.state = 'recheck';
    rf.history.push({ at: nowIso(), event: 'recheck', changed: v.changed, previous: { by: rf.resolved.by, at: rf.resolved.at } });
    out.push(rf.id);
  }
  return out;
}

// ---------------------------------------------------------------- 선언 연결·확인 대기·반영 확인

/**
 * `work plan … --queue-item <id,…>`(잠금 안, 선언 쓰기 전): 항목이 있고 열려 있으며(앵커 없음·철회·반영됨은 거부) 대상 섹션이 작업 범위 안이고
 * 앵커 화면이 이번 선언의 화면에 들어 있어야 한다. 반환 [{ id, room, channel, screen }] — 선언(plan.json)에 싣는다.
 */
function linkToPlan(root, rec, work, raw, screens) {
  const ids = parseIds(raw, '--queue-item');
  const r = ob().read(root);
  if (r.kind !== 'ok') throw new GateError(`--queue-item 거부 — ${r.problem || '확인 의무 장부가 없다'}`, r.kind === 'damaged' || r.kind === 'pending' ? 2 : 1);
  const list = r.ledger.reflections || [];
  const failures = [];
  const out = [];
  const undecided = (r.ledger.queueItems || []).filter((q) => !q.decision);
  if (undecided.length) failures.push(`대상 미결정 큐 항목이 있다(${undecided.map((q) => q.queueItemId).join(', ')}) — 먼저 \`living queue decide <큐 항목>=<대상,…> --reason\`로 고칠 곳을 정한다(§4-12 — 댓글과 다른 종류의 퍼블 대상은 \`admin@<화면 ID>\`처럼 고칠 화면을 함께 지정한다). 고칠 화면이 없어 보이면(새 화면이 필요하거나 판단이 서지 않음) 대상을 빼지 말고 사용자에게 "새 화면 필요 / 대상 재판단"을 알리고 이 큐 항목은 대상 미결정으로 둔다 — 그 종류의 최종 내보내기는 막힌 채 남는다`);
  for (const id of ids) {
    const rf = find(list, id);
    if (!rf) {
      const qi = (r.ledger.queueItems || []).find((q) => q.queueItemId === id);
      failures.push(qi && qi.rfs.length > 1 ? `${id}: 대상이 여럿(${qi.rfs.join(', ')})이다 — rf 번호나 \`${id}:<대상>\`으로 고른다` : `${id}: 반영 항목이 없다(\`living queue list\`)`);
      continue;
    }
    if (rf.state === 'withdrawn') failures.push(`${rf.id}: 철회된 항목이다`);
    else if (rf.state === 'resolved') failures.push(`${rf.id}: 이미 반영됐다 — 재확인 필요가 되면 다시 선언한다`);
    else if (rf.verdict && rf.verdict.code === 'anchor-missing') failures.push(`${rf.id}: 앵커 없음(${rf.verdict.reasons.join('; ')}) — 처리하지 않고 재요청한다(\`living queue withdraw\`)`);
    else if (!work.scope.includes(itemOf(rf))) failures.push(`${rf.id}: 대상 ${TARGET_LABEL[rf.target]}(범위 ${itemOf(rf)})이 작업 범위(${work.scope.join(', ')}) 밖이다`);
    else if (!screens.includes(rf.anchor.screenId)) failures.push(`${rf.id}: 앵커 화면 ${rf.anchor.screenId}이 이번 선언의 화면(${screens.join(', ') || '없음'})에 없다 — --screens에 넣는다`);
    else out.push({ id: rf.id, room: rf.room, channel: rf.channel, target: rf.target, screen: rf.anchor.screenId });
  }
  if (failures.length) throw new GateError(`--queue-item 거부(선언하지 않았다):\n- ${failures.join('\n- ')}`, 1, { failures });
  return out;
}

/** 체크포인트에서 연결 항목의 대상 섹션·앵커 화면이 기준(ref) 대비 실제로 바뀌었는가 — 기획은 히스토리만의 변경을 빼고 본다. 반환 바뀐 부분 키 목록. */
function changedSince(root, rec, link, ref, s2) {
  const item = link.room === 2 ? '2' : `3/${link.target || link.channel}`;
  const S = link.screen;
  if (link.room === 3) {
    const keys = [`${item}|page|${S}`, `${item}|map|${S}`];
    const changed = keys.filter((k) => (ref.components || {})[k] !== (s2.components || {})[k]);
    const O = ob();
    const info = snap.itemInfo(root, rec, item);
    let files = [];
    try {
      files = info.rel ? O.resourcesOf(root, info, O.pageFileOf(root, info, S)) : [];
    } catch (_) {
      files = [];
    }
    for (const f of files) if ((ref.files || {})[f] !== (s2.files || {})[f]) changed.push(`${item}|file|${f}`);
    return changed;
  }
  const changed = [];
  const art = `${item}|article|${S}`;
  if ((ref.components || {})[art] !== (s2.components || {})[art]) changed.push(art);
  const a = ref.parts && ref.parts[item] && ref.parts[item][S];
  const b = s2.parts && s2.parts[item] && s2.parts[item][S];
  if (a && b) {
    for (const p of sources.DESC_PARTS) if (a[p] !== b[p]) changed.push(`${item}|desc.${p}|${S}`);
    for (const n of new Set([...Object.keys(a.markers || {}), ...Object.keys(b.markers || {})])) if ((a.markers || {})[n] !== (b.markers || {})[n]) changed.push(`${item}|desc.marker.${n}|${S}`);
  } else {
    // 기준에 절별 지문이 없다(이전 기준선) — 디스크립션 구성물 지문으로 본다(히스토리만의 변경을 가려내지 못한다)
    for (const k of [`${item}|desc|${S}`, `${item}|descmd|${S}`]) if ((ref.components || {})[k] !== (s2.components || {})[k]) changed.push(k);
  }
  return changed;
}

/**
 * 반영 확인 요청 파싱(체크포인트 `--resolve` 묶음 또는 `queue resolve`): [{ id, resolution, evidence, scope }].
 * 해결 내용·근거가 빈 묶음은 "확인 대기로 남김"으로 돌려준다(오류가 아니다 — §4-12 "빈 항목은 확인 대기로 남는다").
 */
function splitResolves(groups) {
  const ok = [];
  const left = [];
  for (const g of groups || []) {
    if (!g || !g.id) continue;
    const res = typeof g.resolution === 'string' ? g.resolution.trim() : '';
    const ev = typeof g.evidence === 'string' ? g.evidence.trim() : '';
    if (!res || !ev) left.push({ id: g.id, missing: [!res ? '해결 내용(--resolution)' : null, !ev ? '근거(--resolve-evidence)' : null].filter(Boolean) });
    else ok.push({ id: g.id, resolution: res, evidence: ev, scope: g.scope || null });
  }
  return { ok, left };
}

/**
 * 반영 확인 조건 검사(잠금 안 — 기록하지 않는다): 항목이 확인 대기·재확인 필요, 대상 섹션·확인 대상이 체크포인트로 점검된 상태(snapshot이 있으면 그 스냅숏,
 * 없으면 그 항목을 덮은 마지막 체크포인트)와 같고, 같은 화면을 고치는 다른 열린 선언이 없을 것. 반환 { rf, targets, keys, fingerprint } 또는 던짐.
 */
function prepareResolve(root, rec, ledger, req, { snapshot = null, exceptWork = null, readyNow = [] }) {
  const O = ob();
  const rf = find(ledger.reflections || [], req.id);
  if (!rf) throw new Error(`${req.id}: 반영 항목이 없다`);
  const state = rf.state;
  if (!(state === 'ready' || state === 'recheck' || readyNow.includes(rf.id))) throw new Error(`${rf.id}: ${STATE_LABEL[state] || state} 상태다 — 반영 확인은 확인 대기·재확인 필요에서만(먼저 \`work plan --queue-item\`으로 선언하고 체크포인트에서 대상이 실제로 바뀌어야 한다)`);
  const targets = targetsWith(rf, rec, req.scope);
  const item = itemOf(rf);
  const decl = O.openDeclarationsOn(root, rec, { screens: [...new Set(targets.filter((t) => t !== 'assets').map((t) => t.split(':')[0]))], channel: rf.channel }, exceptWork);
  if (decl.length) throw new Error(`${rf.id}: 같은 화면을 고치는 열린 선언이 있다(작업 ${decl.join(', ')}) — 그 작업의 체크포인트 뒤에 확인한다`);
  const now = snap.take(root, rec, [item]);
  let basis = snapshot;
  if (!basis || !(basis.items || []).includes(item)) {
    basis = null;
    const ck = O.lastCheckpointFor(O.allCheckpoints(root), item);
    if (!ck) throw new Error(`${rf.id}: ${item}을 덮은 체크포인트가 없다 — 체크포인트로 점검된 상태에서만 확인한다`);
    basis = ck.snapshot;
  }
  const keys = keysOf(root, rec, rf, targets, now);
  // 점검된 상태와 같은가: 확인 대상의 구성물·파일 지문(입력 지문 — 히스토리 포함)으로 대조한다
  const compKeys = [...new Set(keys.map((k) => sources.originOf(k, snap.itemInfo(root, rec, item).kind === 'B')))];
  const moved = compKeys.filter((k) => sources.partValue(basis, k) !== sources.partValue(now, k));
  if (moved.length) throw new Error(`${rf.id}: 확인 대상이 마지막 체크포인트와 다르다 — 체크포인트 뒤에 손댄 흔적: ${moved.slice(0, 6).join(', ')}. 편집을 마쳤으면 체크포인트를 다시 만든 뒤 확인한다`);
  return { rf, targets, keys, fingerprint: valuesOf(keys, now) };
}

function applyResolve(prep, req, { by, via, checkpoint }) {
  const at = nowIso();
  const rf = prep.rf;
  const previous = rf.state;
  rf.state = 'resolved';
  rf.resolved = { by, at, resolution: req.resolution, evidence: req.evidence, via, checkpoint, targets: prep.targets, fpVersion: FP_VERSION, fingerprint: prep.fingerprint };
  rf.history.push({ at, event: 'resolved', by, resolution: req.resolution, evidence: req.evidence, via, checkpoint, targets: prep.targets, previous });
}

/**
 * 체크포인트 저장 때(잠금 안 — `checkpoint.saveCheckpoint`): 연결 항목 중 대상이 실제로 바뀐 것은 확인 대기로, `--resolve` 묶음 중 해결 내용·근거가 있는 것은
 * 반영됨으로(조건은 `prepareResolve` — 지금 만드는 체크포인트 스냅숏 기준). 하나의 장부 쓰기. 반환 { ready, resolved, left, failed }.
 */
function applyCheckpoint(root, rec, { workId, ckId, ready, resolves, by, snapshot }) {
  const O = ob();
  if (!ready.length && !resolves.length) return { ready: [], resolved: [], failed: [] };
  const ledger = O.loadForWrite(root);
  persistRecheck(root, rec, ledger);
  const at = nowIso();
  const readyIds = [];
  for (const r of ready) {
    const rf = find(ledger.reflections || [], r.id);
    if (!rf || rf.state === 'withdrawn' || rf.state === 'resolved') continue;
    if (rf.state !== 'ready') {
      rf.history.push({ at, event: 'ready', checkpoint: ckId, changed: r.changed, previous: rf.state });
      rf.state = 'ready';
    }
    rf.ready = { checkpoint: ckId, at, changed: r.changed };
    readyIds.push(rf.id);
  }
  const resolved = [];
  const failed = [];
  for (const req of resolves) {
    try {
      const prep = prepareResolve(root, rec, ledger, req, { snapshot, exceptWork: workId, readyNow: readyIds });
      applyResolve(prep, req, { by, via: 'checkpoint', checkpoint: ckId });
      resolved.push(prep.rf.id);
    } catch (err) {
      failed.push(err.message);
    }
  }
  O.save(root, ledger, `queue-checkpoint:${ckId}`);
  return { ready: readyIds, resolved, failed };
}

/** `living queue resolve <id> --resolution "<해결 내용>" --evidence "<근거>" [--scope …] --confirmed-by <이름>`(잠금 안). */
function resolve(root, rec, rawId, { resolution, evidence, scope, by }) {
  const O = ob();
  const name = O.needName(by, 'queue resolve');
  const [id] = parseIds(rawId, 'queue resolve');
  const { ok, left } = splitResolves([{ id, resolution, evidence, scope }]);
  if (left.length) throw new GateError(`queue resolve 거부 — ${left[0].missing.join('·')}이 필요하다(항목별 해결 내용과 근거).`, 1);
  const ledger = O.loadForWrite(root);
  if (ledger.state !== 'started') throw new GateError(`queue resolve 거부 — 확인 의무 장부가 "${O.STATE_LABEL[ledger.state] || ledger.state}"이다.`, 1);
  persistRecheck(root, rec, ledger);
  let prep;
  try {
    prep = prepareResolve(root, rec, ledger, ok[0], {});
  } catch (err) {
    throw new GateError(`반영 확인 거부(아무것도 기록하지 않았다): ${err.message}`, 1);
  }
  applyResolve(prep, ok[0], { by: name, via: 'queue-resolve', checkpoint: null });
  O.save(root, ledger, `queue-resolve:${prep.rf.id}`);
  return publicItem(prep.rf);
}

/** `living queue withdraw <id> --reason "<사유>" --confirmed-by <이름>`(잠금 안) — 요청 자체가 무효(댓글 취소·대체·앵커 없음 재요청 등), 닫힘. */
function withdraw(root, rec, rawId, { reason, by }) {
  const O = ob();
  const name = O.needName(by, 'queue withdraw');
  if (typeof reason !== 'string' || !reason.trim()) throw new GateError('queue withdraw에는 --reason "<사유>"가 필요하다(댓글 취소·대체·앵커 없음 재요청 등).', 1);
  const [id] = parseIds(rawId, 'queue withdraw');
  const ledger = O.loadForWrite(root);
  const rf = find(ledger.reflections || [], id);
  if (!rf) throw new GateError(`queue withdraw: ${id} 반영 항목이 없다.`, 1);
  if (rf.state === 'withdrawn') throw new GateError(`queue withdraw: ${rf.id}는 이미 철회됐다.`, 1);
  const at = nowIso();
  rf.history.push({ at, event: 'withdrawn', by: name, reason: reason.trim(), previous: rf.state });
  rf.state = 'withdrawn';
  rf.withdrawn = { by: name, at, reason: reason.trim() };
  O.save(root, ledger, `queue-withdraw:${rf.id}`);
  return publicItem(rf);
}

/**
 * `living queue defer <id> --version <퍼블 버전> --approved-by <이름> --reason "<왜 이 수정 없이도 이번 버전을 인계할 수 있는지>"`(잠금 안):
 * 그 버전 최종 빌드에만 적용된다 — 항목은 열린 채 남아 다음 버전 최종 빌드를 다시 막는다.
 */
function defer(root, rec, rawId, { version, reason, by }) {
  const O = ob();
  if (typeof by !== 'string' || !by.trim()) throw new GateError('queue defer에는 --approved-by <승인자>가 필요하다(이번 버전 범위를 바꾸는 승인이다).', 1);
  if (typeof reason !== 'string' || !reason.trim()) throw new GateError('queue defer에는 --reason "<왜 이 수정 없이도 이번 버전을 인계할 수 있는지>"가 필요하다.', 1);
  if (typeof version !== 'string' || !/^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(version)) throw new GateError('queue defer에는 --version <퍼블 버전>(이번 최종 빌드의 --version 값)이 필요하다.', 1);
  const [id] = parseIds(rawId, 'queue defer');
  const ledger = O.loadForWrite(root);
  const rf = find(ledger.reflections || [], id);
  if (!rf) throw new GateError(`queue defer: ${id} 반영 항목이 없다.`, 1);
  if (rf.state === 'withdrawn' || rf.state === 'resolved') throw new GateError(`queue defer: ${rf.id}는 ${STATE_LABEL[rf.state]} 상태다 — 범위 제외는 열린 항목에만.`, 1);
  if ((rf.defers || []).some((d) => d.version === version)) throw new GateError(`queue defer: ${rf.id}는 이미 버전 ${version}에서 범위 제외됐다.`, 1);
  const at = nowIso();
  (rf.defers = rf.defers || []).push({ version, by: by.trim(), reason: reason.trim(), at });
  rf.history.push({ at, event: 'deferred', version, by: by.trim(), reason: reason.trim() });
  O.save(root, ledger, `queue-defer:${rf.id}@${version}`);
  return publicItem(rf);
}

// ---------------------------------------------------------------- 빌드

/**
 * 빌드하는 퍼블 종류의 반영 항목 판정(§4-12 재정의 "발행 차단은 그 퍼블 종류의 미처리 항목만"): { items(그 종류 대상 — 유효 상태),
 * blocking(그 종류 대상의 대기·확인 대기·재확인 필요 — 그 버전 범위 제외 아님 + **대상 미결정 큐 항목**(어느 종류를 고칠지 모르므로 모든 종류를 막는다)),
 * pairs(같은 commentId 묶음의 대상별 상태 — 표시용, 다른 대상의 미처리는 이 종류를 막지 않는다), undeterminable }.
 * 기획서 대상 항목은 퍼블 발행을 막지 않는다(기준 기획서 버전·교차 검사로 확인한다). 닫힘 = 반영됨(재확인 필요 아님)·철회·그 버전 범위 제외.
 */
function buildView(root, rec, ledger, { channel, version }) {
  const all = evaluate(root, rec, ledger);
  const deferredFor = (v) => (v.defers || []).find((d) => d.version === version) || null;
  const closed = (v) => v.effective === 'resolved' || v.effective === 'withdrawn' || !!deferredFor(v);
  const mine = all.filter((v) => !channel || v.target === channel);
  const undecided = (ledger.queueItems || []).filter((q) => !q.decision);
  // 화면 미정(`@?`, §4-12 "두 미정 상태"): 이 종류의 화면이 정해지지 않은 큐 항목 — 그 종류만 막는다(대상 미결정은 종류 무관).
  const pendingOf = (q) => ((q.decision && q.decision.pending) || []).filter((t) => !channel || t === channel);
  const screenPending = (ledger.queueItems || []).filter((q) => pendingOf(q).length);
  const blocking = [
    ...mine.filter((v) => !closed(v)).map((v) => ({ id: v.id, queueItemId: v.queueItemId, state: v.effective, label: STATE_LABEL[v.effective], changed: v.changed, undeterminable: v.undeterminable })),
    ...undecided.map((q) => ({ id: q.queueItemId, queueItemId: q.queueItemId, state: 'undecided', label: STATE_LABEL.undecided })),
    ...screenPending.flatMap((q) => pendingOf(q).map((t) => ({ id: q.queueItemId, queueItemId: q.queueItemId, state: 'screen-pending', target: t, label: `${TARGET_LABEL[t].replace(' 퍼블', '')} 화면 미정`, fill: fillCommand(q, t) })))
  ];
  const pairs = [];
  const pendingByComment = (cid) => (ledger.queueItems || []).filter((q) => q.commentId === cid).flatMap((q) => ((q.decision && q.decision.pending) || []).map((t) => ({ target: t, queueItemId: q.queueItemId })));
  for (const cid of [...new Set([...mine.map((v) => v.commentId), ...screenPending.map((q) => q.commentId)])]) {
    const group = all.filter((v) => v.commentId === cid && v.effective !== 'withdrawn');
    const pend = pendingByComment(cid);
    if (group.length + pend.length < 2) continue;
    pairs.push({
      commentId: cid,
      members: [
        ...group.map((v) => ({ id: v.id, target: v.target, state: v.effective, label: STATE_LABEL[v.effective], deferred: deferredFor(v) ? version : null })),
        ...pend.map((p) => ({ id: null, target: p.target, state: 'screen-pending', label: '화면 미정', display: `${TARGET_LABEL[p.target].replace(' 퍼블', '')}: 화면 미정` }))
      ],
      closed: group.every(closed) && !pend.length
    });
  }
  return {
    items: mine.map((v) => ({ ...publicItem(v, v), deferredFor: deferredFor(v) })),
    blocking,
    undecided: undecided.map((q) => q.queueItemId),
    screenPending: screenPending.map((q) => ({ queueItemId: q.queueItemId, targets: pendingOf(q) })),
    pairs,
    pairBlocking: [], // 다른 대상의 미처리는 이 종류의 발행을 막지 않는다(§4-12 재정의 — 옛 짝 항목 차단 폐지)
    undeterminable: mine.filter((v) => v.undeterminable).map((v) => v.id),
    // 처리 결과(HANDOFF 고정 구간 — 빌드 ID는 빌드가 채운다)와 봉투 머리의 프로젝트 이름
    results: channel ? resultsFor(root, rec, ledger, { document: channel, version, views: all }) : [],
    project: resultsEnvelope(root, ledger, { document: channel || 'front', version, items: [] }).project
  };
}

/**
 * 최종 발행 뒤(잠금 안): 반영됨 항목과 **실제 철회**(`queue withdraw` — 다시 정하기로 빠진 대상은 아님) 항목 중 처음 들어간 최종 빌드 버전이 없는 것에 기록한다
 * (처리 결과 봉투의 담는 규칙 — 2026-10-27: 철회도 한 번은 처리 결과로 플랫폼에 나간다).
 */
function recordIncluded(root, rec, { channel, version, buildId }) {
  const O = ob();
  const r = O.read(root);
  if (r.kind !== 'ok') return [];
  const ledger = O.loadForWrite(root);
  const views = evaluate(root, rec, ledger, { channel });
  const at = nowIso();
  const set = [];
  for (const v of views) {
    if (v.effective !== 'resolved' && !(v.effective === 'withdrawn' && !isRedecided(v))) continue;
    const rf = ledger.reflections.find((x) => x.id === v.id);
    if (rf.firstFinal) continue;
    rf.firstFinal = { version, buildId, at };
    rf.history.push({ at, event: 'included', version, buildId });
    set.push(rf.id);
  }
  if (set.length) O.save(root, ledger, `queue-included:${version}`);
  return set;
}

// ---------------------------------------------------------------- 처리 결과(브리프 platform-review-loop-v2 C — 형식 living-review-results v1)

const RESULTS_FORMAT = 'living-review-results';
const RESULTS_FORMAT_VERSION = 1;
const REDECIDE_RE = /^(대상 다시 정함|대상 화면 다시 정함|대상 화면을 미정으로 되돌림)\(/;
/** 다시 정하기(`queue decide`)로 빠진 대상 = 오분류 정정 — 처리 결과·대상 스냅숏에 넣지 않는다. 표시가 없는 이전 기록은 사유 문구로 가린다. */
const isRedecided = (rf) => rf.state === 'withdrawn' && !!rf.withdrawn && (rf.withdrawn.redecided === true || REDECIDE_RE.test(String(rf.withdrawn.reason || '')));
const lastDefer = (rf) => ((rf.defers || []).length ? rf.defers[rf.defers.length - 1] : null);

/**
 * 한 큐 항목의 **현재 결정 대상 전체 스냅숏**(`targets`): 대상마다 { target, screen(화면 미정이면 "?"), state: applied|open|deferred|withdrawn|pending-screen }.
 * 범위 제외는 그 대상의 마지막 범위 제외 버전·사유를, 철회는 사유를 함께 싣는다. 다시 정하기로 빠진 대상은 넣지 않는다.
 */
function targetsSnapshot(qi, views) {
  const d = qi.decision;
  if (!d) return [];
  return (d.targets || []).map((t) => {
    if ((d.pending || []).includes(t)) return { target: t, screen: '?', state: 'pending-screen' };
    const mine = views.filter((v) => v.queueItemId === qi.queueItemId && v.target === t && !isRedecided(v));
    const v = mine[mine.length - 1];
    if (!v) return { target: t, screen: null, state: 'open' };
    if (v.effective === 'resolved') return { target: t, screen: v.anchor.screenId, state: 'applied' };
    if (v.effective === 'withdrawn') return { target: t, screen: v.anchor.screenId, state: 'withdrawn', reason: v.withdrawn.reason };
    const df = lastDefer(v);
    return df ? { target: t, screen: v.anchor.screenId, state: 'deferred', version: df.version, reason: df.reason } : { target: t, screen: v.anchor.screenId, state: 'open' };
  });
}

/**
 * 한 문서(`spec`|`front`|`admin`) 버전의 처리 결과 항목(계약 §4-12 "처리 결과 형식과 전달(2026-10-28)"). 담는 것 = 그 문서가 대상인 항목 중
 *   ⓐ 닫힌 결과 — 반영 확인(applied)·실제 철회(withdrawn)는 **이후 모든 내보내기에 계속 담는다**(로컬은 업로드됐는지 모른다 — 플랫폼이 재수신을 무시한다)
 *   ⓑ 이 버전 범위 제외(deferred) ⓒ (퍼블만) 화면 미정(`@?`) 대상(pending-screen) — 그 버전의 것만.
 * 열린 항목(대기·확인 대기·재확인 필요)은 넣지 않는다. `firstIncludedIn`(처음 담은 지점)은 기록(퍼블 `firstFinal`, 기획서 `includedIn`)이 있으면 그 값,
 * 없으면 **이번 버전**(첫 내보내기 — 성공 뒤 `recordIncluded`·`recordSpecIncluded`가 같은 값으로 확정한다). 제외 조건이 아니라 표시용이다.
 * `version`·`buildId`는 이번에 실어 보내는 값(퍼블이면 이 빌드, 기획서면 기획서 버전·null).
 */
const RESULTS_LIMIT = () => (process.env.LIVING_TEST_RESULTS_LIMIT !== undefined ? Number(process.env.LIVING_TEST_RESULTS_LIMIT) : 2000); // 플랫폼 bundle-upload의 한 봉투 한도(시험은 환경 값으로 낮춘다)
function resultsFor(root, rec, ledger, { document, version, buildId = null, views = null }) {
  const all = views || evaluate(root, rec, ledger);
  const qis = ledger.queueItems || [];
  const qiOf = (id) => qis.find((q) => q.queueItemId === id);
  const at = (rf) => (document === 'spec' ? rf.includedIn : rf.firstFinal);
  const bareV = (x) => String(x || '').replace(/^v/i, ''); // 기획서 버전은 "v1.1"·"1.1" 둘 다 쓰인다
  const first = (rf) => (rf && at(rf) ? { document, version: at(rf).version } : { document, version });
  const items = [];
  const base = (qi, v) => ({ queueItemId: qi.queueItemId, commentId: qi.commentId, target: document, version, buildId: document === 'spec' ? null : buildId, origin: qi.content.anchor, targets: targetsSnapshot(qi, all), firstIncludedIn: first(v), ...(v ? { anchor: v.anchor } : { anchor: null }) });
  for (const v of all.filter((x) => x.target === document && !isRedecided(x))) {
    const qi = qiOf(v.queueItemId);
    if (!qi) continue;
    if (v.effective === 'resolved') {
      items.push({ ...base(qi, v), result: 'applied', resolution: v.resolved.resolution, evidence: v.resolved.evidence, confirmedBy: v.resolved.by, confirmedAt: v.resolved.at, checkpoint: v.resolved.checkpoint || null });
    } else if (v.effective === 'withdrawn') {
      items.push({ ...base(qi, v), result: 'withdrawn', resolution: v.withdrawn.reason, evidence: null, confirmedBy: v.withdrawn.by, confirmedAt: v.withdrawn.at, checkpoint: null });
    } else {
      const df = (v.defers || []).find((x) => bareV(x.version) === bareV(version));
      if (df) items.push({ ...base(qi, v), firstIncludedIn: { document, version }, result: 'deferred', resolution: df.reason, evidence: null, confirmedBy: df.by, confirmedAt: df.at, checkpoint: null });
    }
  }
  if (document !== 'spec') {
    for (const qi of qis.filter((q) => q.decision && (q.decision.pending || []).includes(document))) {
      items.push({ ...base(qi, null), result: 'pending-screen', resolution: qi.decision.reason, evidence: null, confirmedBy: qi.decision.by, confirmedAt: qi.decision.at, checkpoint: null });
    }
  }
  return items.map((i) => ({ queueItemId: i.queueItemId, commentId: i.commentId, target: i.target, result: i.result, resolution: i.resolution, evidence: i.evidence, confirmedBy: i.confirmedBy, confirmedAt: i.confirmedAt, firstIncludedIn: i.firstIncludedIn, version: i.version, checkpoint: i.checkpoint, buildId: i.buildId, anchor: i.anchor, origin: i.origin, targets: i.targets }));
}

/** 봉투 한도(플랫폼 2,000건) — 넘으면 로컬 내보내기가 먼저 거부한다. 반환: 문제 문장 또는 null. */
function resultsLimitProblem(count) {
  const limit = RESULTS_LIMIT();
  return count > limit ? `처리 결과 ${count}건 — 플랫폼 한도 ${limit}건. 닫힌 결과는 이후 내보내기마다 다시 담기므로 쌓인다 — 수신 확인 연동(후속) 전까지는 프로젝트를 나누거나 설계 세션에 알린다.` : null;
}

/** 처리 결과 봉투(설계 C-7). project = 접수한 큐의 프로젝트 이름(없으면 작업 폴더 이름). */
function resultsEnvelope(root, ledger, { document, version, buildId = null, items, generatedAt = nowIso() }) {
  const q = (ledger.queueItems || []).find((x) => x.queue && x.queue.project);
  return { format: RESULTS_FORMAT, formatVersion: RESULTS_FORMAT_VERSION, project: q ? q.queue.project : path.basename(root), document, version, buildId: document === 'spec' ? null : buildId, generatedAt, items };
}

/** 기획서 내보내기(`living export spec`) 폴더 완성 뒤(잠금 안): 처음 담은 기획서 대상 항목에 기획서 포함 기록(`includedIn` — 퍼블의 firstFinal에 대응, 표시용·불변). 반환: 기록한 번호. */
function recordSpecIncluded(root, ledger, { version, ids }) {
  const at = nowIso();
  const set = [];
  for (const id of ids) {
    const rf = (ledger.reflections || []).find((x) => x.id === id);
    if (!rf || rf.includedIn) continue;
    rf.includedIn = { document: 'spec', version, at };
    rf.history.push({ at, event: 'included', document: 'spec', version });
    set.push(rf.id);
  }
  return set;
}

/**
 * 반영 확인 한 번(§4-12 "반영 확인을 한 번에" — 스킬 절차의 재료, `living queue pending [--target …]`, 읽기 전용): 확인 대기·재확인 필요 항목과
 * 항목마다 초안 재료(원 댓글·답글·대상 화면·덮은 체크포인트·바뀐 구성물), 덮는 체크포인트가 없는 대기 항목(먼저 체크포인트), 범위 제외 후보.
 */
function pending(root, rec, { channel = null } = {}) {
  const r = ob().read(root);
  if (r.kind !== 'ok') return { state: r.kind, problem: r.problem || null, ready: [], waiting: [] };
  const all = evaluate(root, rec, r.ledger).filter((v) => !channel || v.target === channel);
  const qiOf = (id) => (r.ledger.queueItems || []).find((q) => q.queueItemId === id);
  const draft = (v) => {
    const qi = qiOf(v.queueItemId);
    return {
      id: v.id, queueItemId: v.queueItemId, commentId: v.commentId, target: v.target, targetLabel: TARGET_LABEL[v.target], state: v.effective, label: STATE_LABEL[v.effective], location: locationText(v),
      body: v.body, replies: qi ? qi.content.replies : [], decidedReason: v.decided ? v.decided.reason : null,
      checkpoint: v.ready ? v.ready.checkpoint : null, changed: v.ready ? v.ready.changed : [], recheckChanged: v.changed && v.changed.length ? v.changed : undefined,
      resolveArgs: `--resolve ${v.id} --resolution "<해결 내용 — 고친 화면·문구 요약>" --resolve-evidence "<근거 — 체크포인트 ${v.ready ? v.ready.checkpoint : '?'}·바뀐 구성물>"`
    };
  };
  const ready = all.filter((v) => v.effective === 'ready' || v.effective === 'recheck').map(draft);
  const waiting = all.filter((v) => v.effective === 'waiting').map((v) => ({ id: v.id, queueItemId: v.queueItemId, target: v.target, targetLabel: TARGET_LABEL[v.target], location: locationText(v), linked: (v.links || []).length > 0, note: (v.links || []).length ? '선언은 됐지만 체크포인트에서 대상이 아직 바뀌지 않았다 — 고친 뒤 체크포인트를 만든다' : '선언(`work plan … --queue-item`)·수정·체크포인트를 먼저 만든다(자동 충족 아님)' }));
  return {
    state: r.ledger.state, ready, waiting,
    note: ready.length
      ? '항목마다 해결 내용·근거 초안을 쓰고 목록으로 한 번 보인 뒤, 기획자가 확인하면 항목마다 `--resolve … --resolution … --resolve-evidence …`(체크포인트) 또는 `living queue resolve`로 기록한다. 빼는 항목은 확인 대기로 남아 최종 내보내기를 막으므로 "이번 버전 범위 제외"(`living queue defer <rf> --version …`)를 묻는다.'
      : '확인 대기 항목이 없다.'
  };
}

// ---------------------------------------------------------------- 조회

/** 두 위치 표시(§4-12 대상별 앵커 화면): 같은 화면이면 "<종류> <화면>", 다르면 "원 댓글: Front SVC-WB-01-00 → 대상: Admin SVC-BO-01-00". */
function locationText(rf) {
  const o = rf.origin || rf.anchor;
  const a = rf.anchor;
  const kind = (k) => (k ? L().KIND_LABEL[k] || k : '');
  if (o.screenId === a.screenId) return `${kind(rf.originKind)} ${a.screenId}${a.markerId ? ` 마커 ${a.markerId}` : ''}`.trim();
  return `원 댓글: ${kind(rf.originKind)} ${o.screenId}${o.markerId ? ` 마커 ${o.markerId}` : ''} → 대상: ${kind(rf.target === 'spec' ? rf.channel : rf.target)} ${a.screenId}`.replace(/\s+/g, ' ');
}

function publicItem(rf, view) {
  const v = view || rf;
  return {
    id: rf.id,
    queueItemId: rf.queueItemId,
    commentId: rf.commentId,
    target: rf.target,
    targetLabel: TARGET_LABEL[rf.target],
    channel: rf.channel,
    room: rf.room,
    section: SECTION_LABEL[rf.room],
    kind: rf.kind,
    doc: rf.doc,
    source: rf.source,
    decided: rf.decided,
    anchor: rf.anchor,
    origin: rf.origin || rf.anchor,
    originKind: rf.originKind || null,
    crossKind: !!(rf.origin && rf.origin.screenId !== rf.anchor.screenId),
    location: locationText(rf),
    body: rf.body,
    // 판정은 접수 시점의 참고 표시다(§4-12) — 반영됨이면 미완료처럼 보이지 않게 "접수 때: …"로 적는다
    verdict: rf.verdict ? ((v.effective || rf.state) === 'resolved' ? { code: rf.verdict.code, label: `접수 때: ${rf.verdict.label}`, reasons: rf.verdict.reasons, atAcceptanceOnly: true } : { code: rf.verdict.code, label: rf.verdict.label, reasons: rf.verdict.reasons }) : null,
    state: v.effective || rf.state,
    label: STATE_LABEL[v.effective || rf.state],
    changed: v.changed && v.changed.length ? v.changed : undefined,
    undeterminable: v.undeterminable || undefined,
    links: rf.links,
    ready: rf.ready,
    resolved: rf.resolved ? { by: rf.resolved.by, at: rf.resolved.at, resolution: rf.resolved.resolution, evidence: rf.resolved.evidence, via: rf.resolved.via, checkpoint: rf.resolved.checkpoint, targets: rf.resolved.targets, fpVersion: rf.resolved.fpVersion } : null,
    withdrawn: rf.withdrawn,
    defers: rf.defers || [],
    firstFinal: rf.firstFinal,
    accepted: rf.accepted,
    history: rf.history
  };
}

/**
 * 큐 항목(대상 정하기 단위)의 공개 모양. 대상별 반영 항목이 모두 반영되면 "반영 확인", 일부면 "일부 반영"(§4-12 — 대상별 결과·전체 상태).
 * **화면 미정(`@?`) 대상은 전체 상태에 포함된다**(§4-12 "두 미정 상태") — 하나라도 남아 있으면 "반영 확인(모든 대상)"이 되지 않고
 * 반영된 항목이 있으면 "일부 반영 · Admin 화면 미정"이다.
 */
function publicQueueItem(qi, rfs) {
  const list = (rfs || []).filter((x) => x.state !== 'withdrawn');
  const done = list.filter((x) => (x.effective || x.state) === 'resolved' || (x.effective || x.state) === 'withdrawn');
  const pending = (qi.decision && qi.decision.pending) || [];
  const pendingText = pending.map((t) => `${TARGET_LABEL[t].replace(' 퍼블', '')} 화면 미정`).join('·');
  const base = !qi.decision ? 'undecided' : !list.length ? (pending.length ? 'open' : 'none') : done.length === list.length ? 'all-resolved' : done.length ? 'partial' : 'open';
  const overall = pending.length && base === 'all-resolved' ? 'partial' : base;
  const label = { undecided: '대상 미결정', none: '대상 없음', 'all-resolved': '반영 확인(모든 대상)', partial: '일부 반영', open: '처리 전' }[overall];
  return {
    queueItemId: qi.queueItemId,
    commentId: qi.commentId,
    anchor: qi.content.anchor,
    body: qi.content.body,
    replies: qi.content.replies,
    source: qi.content.source,
    decision: qi.decision,
    rfs: qi.rfs,
    overall,
    overallLabel: pending.length ? `${label} · ${pendingText}` : label,
    pending: pending.map((t) => ({ target: t, label: `${TARGET_LABEL[t].replace(' 퍼블', '')} 화면 미정`, fill: fillCommand(qi, t) })),
    accepted: qi.accepted,
    queue: qi.queue
  };
}

/** `living queue list [--target spec|front|admin]`(읽기 전용): 큐 항목(대상 정하기 단위 — 전체 상태)과 반영 항목(대상별). */
function list(root, rec, { channel = null } = {}) {
  const r = ob().read(root);
  if (r.kind !== 'ok' && r.kind !== 'pending') return { state: r.kind, problem: r.problem, queueItems: [], items: [] };
  const ledger = r.ledger || { reflections: [] };
  const all = evaluate(root, rec, ledger);
  const views = all.filter((v) => !channel || v.target === channel);
  const items = views.map((v) => publicItem(v, v));
  const counts = {};
  for (const i of items) counts[i.state] = (counts[i.state] || 0) + 1;
  const queueItems = (ledger.queueItems || []).map((qi) => publicQueueItem(qi, all.filter((v) => qi.rfs.includes(v.id))));
  const undecided = queueItems.filter((q) => q.overall === 'undecided').length;
  if (undecided) counts.undecided = undecided;
  const pendingItems = queueItems.filter((q) => q.pending.length);
  if (pendingItems.length) counts.screenPending = pendingItems.length;
  const note = undecided ? `대상 미결정 큐 항목 ${undecided}건 — \`living queue decide <큐 항목>=<대상,…> --reason\`로 정한다(댓글과 다른 종류의 퍼블 대상은 \`admin@<화면 ID>\`처럼 고칠 화면을 함께). 고칠 화면이 없어 보이면(새 화면 필요·대상 재판단) 대상을 빼지 말고 사용자에게 알리고 미결정으로 둔다 — 그 동안 퍼블 최종 내보내기는 막힌다.` : undefined;
  const pendingNote = pendingItems.length ? pendingItems.map((q) => q.pending.map((p) => `${q.queueItemId}: ${p.label} — \`${p.fill}\`로 채우세요(새 화면이 필요하면 먼저 발급). 그 종류의 최종 내보내기만 막는다`).join('; ')).join(' / ') : undefined;
  return { state: r.kind === 'pending' ? 'pending' : ledger.state, problem: r.problem || null, counts, ...(note ? { note } : {}), ...(pendingNote ? { pendingNote } : {}), queueItems, items };
}

module.exports = {
  RF_RE, STATE_LABEL, VERDICT_LABEL, TARGET_LABEL, TARGETS, FP_VERSION, QUEUE_FORMAT, QUEUE_FORMAT_VERSION, parseQueue, parseVersionId, parseDecide, checkQueue, judgeTarget, accept, decide, availableTargets,
  linkToPlan, changedSince, splitResolves, applyCheckpoint, resolve, withdraw, defer, evaluate, persistRecheck, buildView, recordIncluded, list, publicItem, publicQueueItem, defaultTargets, targetsWith, keysOf, find, itemOf,
  RESULTS_FORMAT, RESULTS_FORMAT_VERSION, isRedecided, targetsSnapshot, resultsFor, resultsLimitProblem, resultsEnvelope, recordSpecIncluded, pending
};
