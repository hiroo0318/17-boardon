'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { GateError, isInside } = require('./record');
const commands = require('./commands');
const { inputFiles } = require('../../sync-subst/lib/snapshot');

/**
 * 작업 체크포인트의 입력 스냅숏(계약 §3-4-5). 입력 = 작업 범위 항목(`{섹션}/{채널}`)의 경로 — 섹션 3은 채널 폴더(`publish`),
 * 섹션 2는 기획 원본(`plan`: 흐름 A 기획서 파일 / 흐름 B 기획섹션 폴더) — 와 바인딩 부분.
 * 자기 출력(관리 영역 밖이라 애초에 들어오지 않는다)·`.living/`·`.sync-backup/`·`.sync-work/`·임시 파일(`.tmp-*`·`.bak-*`·치환 임시 파일)은 뺀다.
 * 파일 목록·해시는 치환 도구의 입력 스냅숏과 같은 함수(`sync-subst/lib/snapshot.js` `inputFiles`)로 만든다.
 *
 * 구성물(대조 단위 — 파일이 아니라 화면별 내용과 채널 공통 자원):
 *   섹션 3(채널 폴더): `page`(그 화면의 `<body data-screen-id>` 페이지 파일), `map`(`spec/{page}.map.yml`, screenId로 귀속)
 *   섹션 2 흐름 A(기획서 파일): `article`(그 화면 `<article data-screen-id>`의 HTML), `desc`(`spec-verify export`의 그 화면 내용)
 *   섹션 2 흐름 B(기획섹션 폴더): `descmd`(front-matter `screenId`의 `.desc.md`)
 *   `channel-assets`: 그 항목에서 화면에 귀속되지 않은 나머지(공통 CSS·JS·이미지·미리보기 페이지·structure.yml 등 / 흐름 A는 화면 밖 HTML)
 * 바인딩(`binding/`)은 구성물이 아니다 — 선언 이행·선언 밖 판정에서 빼고 스냅숏 동일성에만 넣는다.
 */
const COMPONENTS = {
  3: ['page', 'map', 'channel-assets'],
  A: ['article', 'desc', 'channel-assets'],
  B: ['descmd', 'channel-assets']
};
const ALL_COMPONENTS = ['page', 'map', 'article', 'desc', 'descmd', 'channel-assets'];
const SKIP_NAMES = new Set(['.living', '.sync-backup', '.sync-work']);
const isTemp = (name) => /^\.(tmp|bak)-/.test(name);

const sha = (v) => `sha256:${crypto.createHash('sha256').update(v).digest('hex')}`;
const hashJson = (v) => sha(JSON.stringify(v));

/** 키 정렬 직렬화(공백·키 순서만 무시 — 배열 순서는 유지). 기획 입력(`spec-verify export` 결과) 정규화 해시용. */
function canonical(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map((v) => (canonical(v) === undefined ? 'null' : canonical(v))).join(',') + ']';
  const parts = [];
  for (const key of Object.keys(value).sort()) {
    const encoded = canonical(value[key]);
    if (encoded !== undefined) parts.push(JSON.stringify(key) + ':' + encoded);
  }
  return '{' + parts.join(',') + '}';
}

/** `spec-verify export` 전체 결과({order, screens})의 정규화 해시 — 체크포인트가 기록하고 빌드의 `--desc` JSON을 같은 방식으로 대조한다(계약 §3-4-5). */
const exportHashOf = (exported) => sha(canonical(exported));

/**
 * 범위 항목 → 입력 경로 정보(계약 §2-1): 기획 `2` = 프로젝트 기획서 하나(모든 종류의 화면 — 접두어 전부), 퍼블 `3/front`·`3/admin` = 그 종류의 퍼블 폴더.
 * 'binding'·경로 없는 항목은 path null. `channel`은 퍼블 종류 이름(기획 `2`는 null — 옛 필드 이름을 그대로 둔다).
 */
function itemInfo(root, record, item) {
  const L = require('./layout');
  if (item === L.SPEC_ITEM) {
    const rel = record.plan || null;
    let kind = null;
    if (rel && fs.existsSync(path.join(root, rel))) kind = fs.statSync(path.join(root, rel)).isDirectory() ? 'B' : 'A';
    // 아직 없는 입력(새 프로젝트의 기획서 등): 입력은 비어 있지만 종류는 기록의 흐름으로 정한다(선언의 구성물은 "신규")
    const plannedKind = rel ? (record.flow === 'B' ? 'B' : 'A') : null;
    return { item, section: 2, channel: null, prefixes: L.allPrefixes(record), rel: kind ? rel : null, kind, plannedRel: rel, plannedKind };
  }
  const name = L.kindOfItem(item);
  if (!name) return { item, section: null, channel: null, rel: null, kind: null };
  const k = L.kindOf(record, name);
  const rel = k ? k.dir : null;
  const kind = rel && fs.existsSync(path.join(root, rel)) ? '3' : null;
  return { item, section: 3, channel: name, prefixes: k ? k.prefixes : [], rel: kind ? rel : null, kind, plannedRel: rel, plannedKind: rel ? '3' : null };
}

/** 기획서 문서(흐름 A 한 파일 / 흐름 B 폴더 — 하위 폴더 포함)에 들어 있는 화면 ID. 읽지 못하면 빈 목록(검증기가 따로 실패를 낸다). */
function docScreenIds(root, info) {
  if (!info.rel) return [];
  const abs = path.join(root, info.rel);
  try {
    if (info.kind === 'A') return require('../../spec-verify/lib/parse').loadModel(abs).articles.map((a) => a.screenId).filter(Boolean);
    const { splitFrontMatter } = require('../../desc-verify/lib/parse');
    const out = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(path.join(dir, e.name));
        else if (e.name.endsWith('.desc.md')) {
          const { fm } = splitFrontMatter(fs.readFileSync(path.join(dir, e.name), 'utf8'));
          if (fm && fm.screenId) out.push(String(fm.screenId));
        }
      }
    };
    walk(abs);
    return out;
  } catch (_) {
    return [];
  }
}

/**
 * 기획서 검사의 `--scope`(계약 §2-1 · §4-7-8, 2026-11-03 `unstarted-kind-scope`): 프로젝트 접두어 중
 * "레지스트리에 화면이 있는 것" ∪ "기획서 문서에 화면이 있는 것". 아직 시작하지 않은 종류(화면이 어디에도 없는 접두어)는 뺀다 —
 * 바인딩 CLI는 화면이 하나도 없는 접두어를 오타로 거부한다. 문서에만 있는 미발급 화면의 접두어는 들어가 지금처럼 거부된다.
 * 체크포인트와 `export spec`이 같은 함수를 쓴다. 비면 호출하는 쪽이 `--scope`를 넘기지 않는다.
 */
function specScopePrefixes(root, record, info) {
  const L = require('./layout');
  const scope = require('../../binding/lib/scope');
  let registered = [];
  try {
    registered = scope.registryPrefixes(JSON.parse(fs.readFileSync(path.join(root, record.binding, 'registry.json'), 'utf8')));
  } catch (_) {
    registered = [];
  }
  const inDoc = new Set(docScreenIds(root, info).map((id) => scope.prefixOf(id)).filter(Boolean));
  return L.allPrefixes(record).filter((p) => registered.includes(p) || inDoc.has(p));
}

function filesOf(root, record, info) {
  if (!info.rel) return {};
  const bindingDir = path.join(root, record.binding);
  const backup = path.join(root, '.sync-backup');
  return inputFiles(root, info.rel, {
    skip: (real, name) => SKIP_NAMES.has(name) || isTemp(name) || isInside(real, bindingDir) || isInside(real, backup),
    escape: (rel, real) => new GateError(`중단 — 입력 안의 ${rel}가 입력 밖(${real})을 가리킨다(관리 영역 안 링크).`, 2)
  });
}

const SCREEN_ID_RE = /^[A-Za-z0-9]+-[A-Za-z0-9]+-\d{2,}-00$/;

/** 섹션 3 채널 폴더: 페이지·map을 화면에 귀속, 나머지는 공통 자원. */
function channelComponents(root, info, files) {
  const comps = {};
  const used = new Set();
  const base = info.rel;
  for (const rel of Object.keys(files)) {
    const inner = path.relative(base, rel).split(path.sep).join('/');
    if (/^[^/]+\.html?$/i.test(inner)) {
      const html = fs.readFileSync(path.join(root, rel), 'utf8');
      const m = /<body\b[^>]*\bdata-screen-id\s*=\s*["']([^"']+)["']/i.exec(html);
      if (m && SCREEN_ID_RE.test(m[1])) {
        comps[`${info.item}|page|${m[1]}`] = files[rel];
        used.add(rel);
      }
    } else if (/^spec\/[^/]+\.map\.ya?ml$/i.test(inner)) {
      const text = fs.readFileSync(path.join(root, rel), 'utf8');
      const m = /^screenId:\s*["']?([^"'\s#]+)/m.exec(text);
      if (m && SCREEN_ID_RE.test(m[1])) {
        comps[`${info.item}|map|${m[1]}`] = files[rel];
        used.add(rel);
      }
    }
  }
  comps[`${info.item}|channel-assets|*`] = hashJson(Object.keys(files).filter((f) => !used.has(f)).sort().map((f) => [f, files[f]]));
  return comps;
}

/**
 * 디스크립션 절별 지문(계약 §3-4-5 "지문 버전" v2·§4-12 확인 대상·§4-8 빌드별 화면 소스 지문, 2026-10-12):
 * 내보내기(§4B-3)의 화면 하나 → { screen(화면 정보·경로·그룹·상태 정보 — 흐름 B는 states·overlays 포함), policy, cases, history, markers:{번호: 해시} }.
 * 구성물 지문(`desc`·`descmd`)과 별개의 **보조 기록**이다 — 체크포인트·빌드 입력 대조(`components`·`files`)에는 쓰지 않는다.
 */
function screenParts(s) {
  const { screen, markers, policy, cases, history, ...rest } = s || {};
  const out = { screen: hashJson({ screen: screen === undefined ? null : screen, ...rest }), policy: hashJson(policy === undefined ? null : policy), cases: hashJson(cases === undefined ? null : cases), history: hashJson(history === undefined ? null : history), markers: {} };
  for (const [n, m] of Object.entries(markers || {})) out.markers[n] = hashJson(m);
  return out;
}

/**
 * 흐름 A 내보내기의 **확인 근거 지문**용 화면(계약 §3-4-5 "내보내기 형식 추가와 지문", 2026-10-15): 형식 추가로 생긴 `states`·`overlays`를 뺀다 —
 * 흐름 A의 표시명은 화면 `article` 지문이 이미 덮고, 빼야 기존 v1·v2 확인 기록과 빌드별 소스 지문 값이 그대로다(지문 버전을 올리지 않는다).
 * 파일 동일성 대조(`exportHashOf` ↔ `--desc`)는 이 함수를 거치지 않는다(두 키 포함). 흐름 B(`.desc.md`)는 지금처럼 이름이 `screen` 지문에 들어간다.
 */
function fingerprintScreen(s) {
  if (!s || typeof s !== 'object') return s;
  const { states: _states, overlays: _overlays, ...rest } = s;
  return rest;
}

/** 섹션 2 흐름 B 기획섹션 폴더: `.desc.md`를 front-matter screenId로 귀속. */
function descDirComponents(root, info, files, out = {}) {
  const comps = {};
  const used = new Set();
  for (const rel of Object.keys(files)) {
    if (!/\.desc\.md$/.test(rel)) continue;
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    const m = fm ? /^screenId:\s*["']?([^"'\s#]+)/m.exec(fm[1]) : null;
    if (m && SCREEN_ID_RE.test(m[1])) {
      comps[`${info.item}|descmd|${m[1]}`] = files[rel];
      used.add(rel);
      try {
        const { loadSnapshot } = require('../../desc-verify/lib/parse');
        const { exportDesc } = require('../../desc-verify/lib/export');
        const exported = exportDesc(loadSnapshot({ files: [{ name: path.basename(rel), content: Buffer.from(text) }] }, path.dirname(path.join(root, rel)))).data;
        if (exported.screens[m[1]]) (out.parts = out.parts || {})[m[1]] = screenParts(exported.screens[m[1]]);
      } catch (_) {
        /* 읽을 수 없는 .desc.md — 절별 지문 없음(구성물 지문은 그대로) */
      }
    }
  }
  comps[`${info.item}|channel-assets|*`] = hashJson(Object.keys(files).filter((f) => !used.has(f)).sort().map((f) => [f, files[f]]));
  return comps;
}

/** 섹션 2 흐름 A 기획서: 화면별 `article` HTML과 `spec-verify export`의 화면 내용, 화면 밖 나머지. */
function specComponents(root, info, out = {}) {
  const { buildModel } = require('../../spec-verify/lib/parse');
  const { exportDesc } = require('../../spec-verify/lib/export');
  const html = fs.readFileSync(path.join(root, info.rel), 'utf8');
  const model = buildModel(html, path.join(root, info.rel));
  const exported = exportDesc(model);
  out.exportHash = exportHashOf(exported); // 전체 결과(order·screens)의 정규화 해시 — 화면별 desc 해시와 별개
  const comps = {};
  const cut = [];
  for (const a of model.articles) {
    if (!SCREEN_ID_RE.test(String(a.screenId))) continue;
    comps[`${info.item}|article|${a.screenId}`] = sha(a.node.toString());
    if (a.node.range) cut.push(a.node.range);
    if (exported.screens[a.screenId]) {
      comps[`${info.item}|desc|${a.screenId}`] = hashJson(fingerprintScreen(exported.screens[a.screenId]));
      (out.parts = out.parts || {})[a.screenId] = screenParts(fingerprintScreen(exported.screens[a.screenId]));
    }
    const panel = model.panels.find((p) => p.screenId === a.screenId);
    if (panel && panel.node.range) cut.push(panel.node.range);
  }
  let rest = '';
  let at = 0;
  for (const [s, e] of cut.sort((x, y) => x[0] - y[0])) {
    if (s < at) continue;
    rest += html.slice(at, s);
    at = e;
  }
  rest += html.slice(at);
  comps[`${info.item}|channel-assets|*`] = sha(rest);
  return comps;
}

function componentsOf(root, info, files, out = {}) {
  if (!info.rel) return {};
  if (info.kind === '3') return channelComponents(root, info, files);
  if (info.kind === 'B') return descDirComponents(root, info, files, out);
  return specComponents(root, info, out);
}

/**
 * 바인딩 부분(동일성 대조용): 로그 바이트(크기·해시), 레지스트리 바이트 해시, pending manifest — 파일 이름별 내용 해시.
 * `operation`의 manifest는 도구가 정상 갱신하는 값(`phase`·`applyStatus`·`resolvedIds`·`updatedAt`)을 뺀 나머지(§3-4-4 내용 일관성과 같은 목록).
 */
function bindingPart(bindingDir, operation = null) {
  const log = path.join(bindingDir, 'binding.log.jsonl');
  const reg = path.join(bindingDir, 'registry.json');
  const buf = fs.existsSync(log) ? fs.readFileSync(log) : Buffer.alloc(0);
  const manifests = {};
  const pending = path.join(bindingDir, 'pending');
  if (fs.existsSync(pending)) {
    for (const n of fs.readdirSync(pending).filter((x) => x.endsWith('.json')).sort()) {
      const raw = fs.readFileSync(path.join(pending, n));
      const id = n.replace(/\.json$/, '');
      let value = sha(raw);
      if (operation && id === operation) {
        try {
          value = hashJson(commands.manifestContent(JSON.parse(raw.toString('utf8'))));
        } catch (_) {
          /* 읽을 수 없으면 바이트 해시 그대로 */
        }
      }
      manifests[n] = value;
    }
  }
  return { log: { size: buf.length, sha256: sha(buf) }, registry: fs.existsSync(reg) ? sha(fs.readFileSync(reg)) : null, manifests, operation: operation || null };
}

/** 범위 항목 전체의 스냅숏: { items, files, components, binding }. */
function take(root, record, scope, { operation = null } = {}) {
  const items = scope.filter((s) => s !== 'binding');
  const files = {};
  const components = {};
  const exports = {}; // 흐름 A 기획 원본(기획 `2` — 프로젝트 기획서)의 export 전체 정규화 해시
  const parts = {}; // 기획 원본의 화면별 디스크립션 절별 지문(보조 기록 — 대조에 쓰지 않는다)
  const infos = [];
  for (const item of items) {
    const info = itemInfo(root, record, item);
    infos.push({ item, rel: info.rel, kind: info.kind });
    const f = filesOf(root, record, info);
    Object.assign(files, f);
    const out = {};
    Object.assign(components, componentsOf(root, info, f, out));
    if (out.exportHash) exports[item] = out.exportHash;
    if (out.parts) parts[item] = out.parts;
  }
  return { items, inputs: infos, files, components, exports, parts, binding: bindingPart(path.join(root, record.binding), operation) };
}

/** 파일 목록 차이(문장 목록). */
function fileDifferences(a, b) {
  const out = [];
  for (const f of Object.keys(a)) {
    if (!(f in b)) out.push(`삭제 ${f}`);
    else if (a[f] !== b[f]) out.push(`변경 ${f}`);
  }
  for (const f of Object.keys(b)) if (!(f in a)) out.push(`추가 ${f}`);
  return out;
}

/** 바인딩 부분 차이(문장 목록). `appended`가 있으면 기대 로그 = 기준 로그 바이트 + 추가 텍스트. */
function bindingDifferences(base, now, bindingDir, appended = '') {
  const out = [];
  const extra = Buffer.from(appended, 'utf8');
  const logFile = path.join(bindingDir, 'binding.log.jsonl');
  const buf = fs.existsSync(logFile) ? fs.readFileSync(logFile) : Buffer.alloc(0);
  if (buf.length !== base.log.size + extra.length || sha(buf.subarray(0, base.log.size)) !== base.log.sha256 || !buf.subarray(base.log.size).equals(extra)) {
    out.push(extra.length ? '바인딩 로그 ≠ 체크포인트 로그 + 이 호출이 추가한 텍스트' : '바인딩 로그가 체크포인트와 다르다');
  }
  if (!extra.length) {
    if (now.registry !== base.registry) out.push('바인딩 레지스트리가 체크포인트와 다르다');
  } else {
    // 이 호출이 로그에 쓴 뒤에는 레지스트리가 재생성된다 — 기대 로그(체크포인트 로그 바이트 + 이 호출의 추가 텍스트)를
    // **재생한 결과**와 registry.json 전체(revision·hash·본문)를 비교한다(revision 수만 보지 않는다 — 계약 §3-4-5, 2026-10-03).
    // 로그 바이트가 기대와 같을 때만(위에서 이미 같음을 확인) 로그 자체가 기대 로그다.
    if (!out.length) {
      let problem = null;
      try {
        const registryLib = require('../../binding/lib/registry');
        const { canonicalJson } = require('../../binding/lib/util');
        const events = buf.toString('utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
        const expected = registryLib.build(events);
        const onDisk = JSON.parse(fs.readFileSync(path.join(bindingDir, 'registry.json'), 'utf8'));
        if (canonicalJson(onDisk) !== canonicalJson(expected)) problem = `바인딩 레지스트리(revision ${onDisk.revision})가 기대 로그를 재생한 결과(revision ${expected.revision})와 다르다`;
      } catch (err) {
        problem = `바인딩 레지스트리를 기대 로그 재생 결과와 대조하지 못했다(${err.message})`;
      }
      if (problem) out.push(problem);
    }
  }
  for (const f of Object.keys(base.manifests)) {
    if (!(f in now.manifests)) out.push(`pending manifest 사라짐 ${f}`);
    else if (base.manifests[f] !== now.manifests[f]) out.push(`pending manifest 변경 ${f}`);
  }
  for (const f of Object.keys(now.manifests)) if (!(f in base.manifests)) out.push(`pending manifest 추가 ${f}`);
  return out;
}

/** 저작 구성물 변경(기준 → 현재): 키 목록. */
function changedComponents(base, now) {
  const keys = new Set([...Object.keys(base), ...Object.keys(now)]);
  return [...keys].filter((k) => base[k] !== now[k]).sort();
}

module.exports = { fingerprintScreen, screenParts, canonical, exportHashOf, COMPONENTS, ALL_COMPONENTS, SCREEN_ID_RE, itemInfo, specScopePrefixes, take, bindingPart, fileDifferences, bindingDifferences, changedComponents, sha, hashJson };
