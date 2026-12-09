'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('node-html-parser');
const YAML = require('yaml');
const scopeLib = require('./scope');

/**
 * 퍼블리싱섹션 채널 폴더 파서(계약 §4-1·§4-4·§4-5·§4-6).
 * `pub-verify`·`pub-build`가 상대경로로 import한다. 파일을 고치지 않는다.
 *
 * 규칙 위반은 `[규칙] 메시지` 문자열로 모은다(spec-verify와 같은 형식).
 */

const SCENARIO_VERBS = {
  show: ['selector'],
  hide: ['selector'],
  addClass: ['selector', 'class'],
  removeClass: ['selector', 'class'],
  setValue: ['selector', 'value'],
  click: ['selector'],
  call: ['expr']
};
const STRUCTURE_KEYS_REQUIRED = ['channel', 'css', 'js'];
const CACHE_BUSTING = ['query', 'none'];

/**
 * 화면 ID·오버레이 ID 문법(계약 §4-3, 2026-09-24). 계약 문장의 정규식과 문자 그대로 같아야 한다
 * (계약이 단일 원본 — 동일성은 테스트가 계약 파일을 읽어 비교한다). spec-verify에도 같은 정규식이 복제돼 있다.
 */
const SCREEN_ID_RE = /^[A-Za-z0-9]+-[A-Za-z0-9]+-\d{2,}-00$/;
const OVERLAY_ID_RE = /^[A-Za-z0-9]+-[A-Za-z0-9]+-\d{2,}-00--[a-z0-9]+(-[a-z0-9]+)*$/;

function toPosix(p) {
  return p.split(path.sep).join('/');
}

/** 채널 폴더 아래 모든 파일(상대경로, `/` 구분, 정렬). 숨김 파일·node_modules 제외. */
function listFiles(dir) {
  const out = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile()) out.push(child);
    }
  };
  walk('');
  return out.sort();
}

function parseHtml(html) {
  return parse(html, { comment: true, blockTextElements: { script: true, style: true, noscript: true, pre: true } });
}

/** 문자열 위치 → 1부터 세는 줄 번호. */
function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) if (text.charCodeAt(i) === 10) line += 1;
  return line;
}

function isExternal(ref) {
  return /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(ref);
}

/** 참조에서 쿼리·해시를 떼어 채널 기준 경로로. 외부·앵커·javascript:·빈 값이면 null. */
function localTarget(ref, fromFile) {
  if (ref === undefined || ref === null) return null;
  const value = String(ref).trim();
  if (value === '' || value.startsWith('#') || isExternal(value)) return null;
  const bare = value.split('#')[0].split('?')[0];
  if (bare === '') return null;
  const base = path.posix.dirname(fromFile);
  return path.posix.normalize(base === '.' ? bare : `${base}/${bare}`);
}

/** HTML 한 페이지의 모델. */
function readPage(dir, file, previewPages) {
  const html = fs.readFileSync(path.join(dir, file), 'utf8');
  const root = parseHtml(html);
  const screenIdNodes = root.querySelectorAll('[data-screen-id]').map((node) => ({
    tag: node.tagName.toLowerCase(),
    value: node.getAttribute('data-screen-id'),
    node
  }));
  const body = root.querySelector('body');
  const bodyScreenId = body && body.hasAttribute('data-screen-id') ? body.getAttribute('data-screen-id') : null;
  const markers = root.querySelectorAll('[data-m]').map((node) => ({ id: String(node.getAttribute('data-m')), node }));
  const stylesheets = root
    .querySelectorAll('link')
    .filter((n) => /(^|\s)stylesheet(\s|$)/i.test(n.getAttribute('rel') || ''))
    .map((n) => n.getAttribute('href'))
    .filter((v) => v !== undefined && v !== null);
  const scripts = root
    .querySelectorAll('script')
    .map((n) => n.getAttribute('src'))
    .filter((v) => v !== undefined && v !== null);
  const refs = [];
  for (const node of root.querySelectorAll('[href],[src]')) {
    for (const attr of ['href', 'src']) {
      if (node.hasAttribute(attr)) refs.push({ tag: node.tagName.toLowerCase(), attr, value: node.getAttribute(attr) });
    }
  }
  const ids = root.querySelectorAll('[id]').map((n) => n.getAttribute('id'));
  return {
    file,
    preview: previewPages.includes(file),
    html,
    root,
    screenIdNodes,
    screenId: bodyScreenId,
    markers,
    stylesheets,
    scripts,
    refs,
    ids
  };
}

/**
 * 채널 폴더 → 모델. 읽기 단계의 문제(structure.yml 없음·YAML 오류 등)는 `failures`에 담는다.
 * 하위 폴더의 HTML은 페이지가 아니다(§4-1 평면 구조) — 채널 루트의 `*.html`만 페이지다.
 */
function loadChannel(dir) {
  const failures = [];
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error(`채널 폴더가 없다: ${dir}`);
  }
  const files = listFiles(dir);

  let structure = null;
  const structureFile = path.join(dir, 'spec', 'structure.yml');
  if (!fs.existsSync(structureFile)) {
    failures.push('[structure] spec/structure.yml이 없다(§4-5 최소 스키마 필수).');
  } else {
    try {
      structure = YAML.parse(fs.readFileSync(structureFile, 'utf8'));
    } catch (err) {
      failures.push(`[structure] spec/structure.yml YAML 오류: ${err.message}`);
    }
  }
  failures.push(...checkStructure(structure, structure !== null || fs.existsSync(structureFile)));
  const previewPages = structure && Array.isArray(structure.previewPages) ? structure.previewPages.map(String) : [];

  const pages = files.filter((f) => !f.includes('/') && f.toLowerCase().endsWith('.html')).map((f) => readPage(dir, f, previewPages));

  const maps = new Map();
  for (const file of files.filter((f) => /^spec\/[^/]+\.map\.yml$/.test(f))) {
    const pageFile = file.slice('spec/'.length).replace(/\.map\.yml$/, '.html');
    try {
      const data = YAML.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      maps.set(pageFile, { file, pageFile, data: data && typeof data === 'object' ? data : {} });
    } catch (err) {
      failures.push(`[map] ${file} YAML 오류: ${err.message}`);
      maps.set(pageFile, { file, pageFile, data: null });
    }
  }

  return { dir, files, structure, pages, maps, failures };
}

/** `structure.yml` 최소 스키마(§4-5): 필수 channel·css·js, 선택 pageCss·pageJs·previewPages·cacheBusting. 그 외 키는 무시. */
function checkStructure(structure, present) {
  const failures = [];
  if (!present) return failures;
  if (!structure || typeof structure !== 'object' || Array.isArray(structure)) {
    if (structure !== null) failures.push('[structure] spec/structure.yml 최상위는 매핑이어야 한다.');
    return failures;
  }
  const fail = (m) => failures.push(`[structure] ${m}`);
  for (const key of STRUCTURE_KEYS_REQUIRED) {
    if (structure[key] === undefined) fail(`필수 키 \`${key}\`가 없다.`);
  }
  if (structure.channel !== undefined && (typeof structure.channel !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(structure.channel))) {
    fail(`channel은 채널 슬러그(영문·숫자·-·_) 문자열이어야 한다 — 받은 값: ${JSON.stringify(structure.channel)}`);
  }
  for (const key of ['css', 'js']) {
    if (structure[key] !== undefined && !isStringList(structure[key])) fail(`${key}는 파일명 문자열 목록이어야 한다.`);
  }
  for (const key of ['pageCss', 'pageJs']) {
    const value = structure[key];
    if (value === undefined) continue;
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.values(value).every(isStringList)) {
      fail(`${key}는 { 페이지.html: [파일…] } 매핑이어야 한다.`);
    }
  }
  if (structure.previewPages !== undefined && !isStringList(structure.previewPages)) fail('previewPages는 페이지 파일명 목록이어야 한다.');
  // 채널 범위(§4-3·§4-5, 2026-09-28): 선택. 레지스트리에 접두어가 둘 이상이면 바인딩 검증이 요구한다
  if (structure.screenPrefixes !== undefined) {
    scopeLib.listProblems(structure.screenPrefixes).forEach((p) => fail(`screenPrefixes: ${p}.`));
  }
  if (structure.cacheBusting !== undefined && !CACHE_BUSTING.includes(structure.cacheBusting)) {
    fail(`cacheBusting은 ${CACHE_BUSTING.join(' | ')} 중 하나다 — 받은 값: ${JSON.stringify(structure.cacheBusting)}`);
  }
  return failures;
}

function isStringList(value) {
  return Array.isArray(value) && value.every((v) => typeof v === 'string' && v !== '');
}

/** 셀렉터 해석. 문법 오류면 { error }. */
function select(root, selector) {
  try {
    return { nodes: root.querySelectorAll(selector) };
  } catch (err) {
    return { error: err.message };
  }
}

/**
 * `map.yml` `overlays` 값(§4-5·§4-8 리뷰 문서 세부, 2026-09-27·2026-10-13): 문자열이면 셀렉터만(하위 호환),
 * 확장 형태 `{ selector, open?: [시나리오…], close?: [시나리오…] }`는 페이지 JS로만 열고 닫히는 오버레이용
 * (open·close는 states.apply와 같은 어휘). `close`는 리뷰 문서 뷰어가 오버레이를 닫아야 할 때 실행하고 실제로 닫혔는지 확인한다.
 * 반환: { selector, open: [], close: [] } 또는 { error }.
 */
function overlayEntry(value) {
  if (typeof value === 'string') return { selector: value, open: [], close: [] };
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { error: '셀렉터 문자열 또는 { selector, open?: [...], close?: [...] }이어야 한다' };
  }
  if (typeof value.selector !== 'string' || value.selector.trim() === '') return { error: 'selector(문자열)가 없다' };
  if (value.open !== undefined && !Array.isArray(value.open)) return { error: 'open은 시나리오 목록이어야 한다' };
  if (value.close !== undefined && !Array.isArray(value.close)) return { error: 'close는 시나리오 목록이어야 한다' };
  const extra = Object.keys(value).filter((k) => k !== 'selector' && k !== 'open' && k !== 'close');
  if (extra.length) return { error: `알 수 없는 키 ${extra.join(', ')} (selector·open·close만)` };
  return { selector: value.selector, open: value.open || [], close: value.close || [] };
}

const CALL_FORM_ERROR = 'call은 `함수경로(단순 값 인자, …)` 형태만 받는다(문자열·숫자·true·false·null) — 플랫폼은 문자열을 실행하지 않는다';

/**
 * `call` 한 줄의 나머지(§4-5 "직접 호출 형태만", 2026-10-28) → { path: ['app','ui','open'], params: ['x', 1, true, null] } 또는 null(형태 위반).
 * 함수 경로 = 점으로 이은 식별자(`[A-Za-z_$][\w$]*`), 인자 = 큰·작은따옴표 문자열(이스케이프 `\"`·`\'`·`\\`만), 숫자(`-12`·`3.5`), true·false·null — 인자 없음 허용.
 * 계산·식별자 인자·여러 문장·`;`·괄호 없음·배열·객체·화살표는 거부한다. `tools/pub-build/lib/review/logic.js` `parseCall`(브라우저용 사본)과 같은 규칙.
 */
function parseCall(rest) {
  const m = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/.exec(rest);
  if (!m) return null;
  const path = m[0].split('.');
  let i = m[0].length;
  const ws = () => {
    while (i < rest.length && /\s/.test(rest[i])) i += 1;
  };
  ws();
  if (rest[i] !== '(') return null;
  i += 1;
  const params = [];
  ws();
  if (rest[i] === ')') i += 1;
  else {
    for (;;) {
      ws();
      const c = rest[i];
      let value;
      if (c === '"' || c === "'") {
        let j = i + 1;
        let str = '';
        for (;;) {
          if (j >= rest.length) return null;
          const ch = rest[j];
          if (ch === '\\') {
            const nx = rest[j + 1];
            if (nx === '"' || nx === "'" || nx === '\\') {
              str += nx;
              j += 2;
              continue;
            }
            return null;
          }
          if (ch === c) break;
          str += ch;
          j += 1;
        }
        value = str;
        i = j + 1;
      } else {
        const nm = /^-?\d+(?:\.\d+)?|^(?:true|false|null)(?![\w$])/.exec(rest.slice(i));
        if (!nm) return null;
        const t = nm[0];
        value = t === 'true' ? true : t === 'false' ? false : t === 'null' ? null : Number(t);
        i += t.length;
      }
      params.push(value);
      ws();
      if (rest[i] === ',') {
        i += 1;
        continue;
      }
      if (rest[i] === ')') {
        i += 1;
        break;
      }
      return null;
    }
  }
  if (rest.slice(i).trim() !== '') return null;
  return { path, params };
}

/** 시나리오 한 줄 → { verb, args[, call] } 또는 { error }. 인자는 따옴표("…"/'…') 또는 공백 없는 토큰. `call`은 직접 호출 형태만(`parseCall`) — `args[0]`은 원문. */
function parseScenarioLine(line) {
  if (typeof line !== 'string' || line.trim() === '') return { error: '빈 줄' };
  const text = line.trim();
  const verb = text.split(/\s+/)[0];
  if (!SCENARIO_VERBS[verb]) return { error: `어휘 밖의 동작 \`${verb}\` (허용: ${Object.keys(SCENARIO_VERBS).join('|')})` };
  const rest = text.slice(verb.length).trim();
  if (verb === 'call') {
    const call = rest === '' ? null : parseCall(rest);
    return call ? { verb, args: [rest], call } : { error: CALL_FORM_ERROR };
  }
  const args = [];
  const re = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(\S+)/g;
  let m;
  while ((m = re.exec(rest))) args.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
  const want = SCENARIO_VERBS[verb].length;
  if (args.length !== want) return { error: `${verb}는 인자 ${want}개(${SCENARIO_VERBS[verb].join(', ')})를 받는다 — 받은 ${args.length}개` };
  return { verb, args };
}

/**
 * A-2·A-3 구조 검증: 화면/미리보기 페이지 구분, `data-screen-id`는 `<body>`에만(§4-4),
 * 화면 페이지 ↔ `map.yml` 1:1, `map.yml` 내용(screenId·page·markers·overlays·states).
 * 반환: `[규칙] 메시지` 목록.
 */
function checkStructureAndMaps(model, options = {}) {
  const failures = [];
  const fail = (rule, m) => failures.push(`[${rule}] ${m}`);
  const seenScreens = new Map();
  const previewPages = model.structure && Array.isArray(model.structure.previewPages) ? model.structure.previewPages : [];
  const screenPrefixes = screenPrefixesOf(model.structure);
  const pageFiles = new Set(model.pages.map((p) => p.file));
  previewPages.forEach((file) => {
    if (!pageFiles.has(file)) fail('structure', `previewPages의 \`${file}\`이 채널 폴더에 없다.`);
  });

  for (const page of model.pages) {
    const offBody = page.screenIdNodes.filter((n) => n.tag !== 'body');
    if (page.preview) {
      if (page.screenIdNodes.length) fail('preview', `${page.file}는 미리보기 페이지(previewPages)라 data-screen-id를 두지 않는다.`);
      if (page.markers.length) fail('preview', `${page.file}는 미리보기 페이지라 data-m을 두지 않는다 (${page.markers.length}개).`);
      if (model.maps.has(page.file)) fail('preview', `${page.file}는 미리보기 페이지라 map.yml(${model.maps.get(page.file).file})을 두지 않는다.`);
      continue;
    }
    if (offBody.length) {
      offBody.forEach((n) => fail('screen-id', `${page.file}: data-screen-id는 <body>에만 둔다 — <${n.tag}>에 \`${n.value}\`가 있다(§4-4).`));
    }
    if (page.screenIdNodes.length > 1) fail('screen-id', `${page.file}: data-screen-id가 ${page.screenIdNodes.length}곳에 있다 — <body> 한 곳만.`);
    if (!page.screenId) {
      if (!offBody.length) fail('screen-id', `${page.file}: 화면 페이지인데 <body data-screen-id>가 없다(미리보기 페이지면 structure.yml previewPages에 넣는다).`);
    } else {
      if (String(page.screenId).startsWith('temp-')) fail('temp-id', `${page.file}: 잠정 화면 ID \`${page.screenId}\`가 남아 있다.`);
      else if (!SCREEN_ID_RE.test(String(page.screenId))) fail('screen-id', `${page.file}: 화면 ID \`${page.screenId}\`가 AA-BB-11-00 형식이 아니다(§4-3 문법 ${SCREEN_ID_RE.source}).`);
      if (seenScreens.has(page.screenId)) fail('screen-id', `화면 ID \`${page.screenId}\`가 ${seenScreens.get(page.screenId)}와 ${page.file}에 중복된다.`);
      const prefix = scopeLib.prefixOf(page.screenId);
      if (screenPrefixes && prefix && !screenPrefixes.includes(prefix)) {
        fail('structure', `${page.file}: 화면 ID \`${page.screenId}\`의 접두어 \`${prefix}\`가 structure.yml screenPrefixes [${screenPrefixes.join(', ')}]에 없다(채널 범위 §4-3).`);
      }
      seenScreens.set(page.screenId, page.file);
    }
    if (!model.maps.has(page.file)) fail('map', `${page.file}: 화면 페이지인데 spec/${page.file.replace(/\.html$/i, '.map.yml')}가 없다.`);
  }

  for (const map of model.maps.values()) {
    const page = model.pages.find((p) => p.file === map.pageFile);
    if (!page) {
      fail('map', `${map.file}: 대응하는 페이지 ${map.pageFile}가 없다.`);
      continue;
    }
    if (page.preview || map.data === null) continue;
    failures.push(...checkMap(page, map, options, model));
  }
  return failures;
}

function checkMap(page, map, options = {}, model = { pages: [], maps: new Map() }) {
  const failures = [];
  const fail = (rule, m) => failures.push(`[${rule}] ${map.file}: ${m}`);
  const data = map.data;
  if (data.screenId === undefined) fail('map', 'screenId가 없다.');
  else if (!String(data.screenId).startsWith('temp-') && !SCREEN_ID_RE.test(String(data.screenId))) fail('screen-id', `screenId \`${data.screenId}\`가 AA-BB-11-00 형식이 아니다(§4-3).`);
  else if (page.screenId && String(data.screenId) !== String(page.screenId)) {
    fail('map', `screenId \`${data.screenId}\` ≠ 페이지 ${page.file}의 data-screen-id \`${page.screenId}\`.`);
  }
  if (data.page === undefined) fail('map', 'page가 없다.');
  else if (String(data.page) !== page.file) fail('map', `page \`${data.page}\` ≠ 파일명 \`${page.file}\`.`);

  // markers: 페이지의 data-m이 진실 — 차이를 양방향으로 보고한다
  const markers = data.markers && typeof data.markers === 'object' ? data.markers : {};
  if (data.markers !== undefined && (typeof data.markers !== 'object' || Array.isArray(data.markers))) fail('map', 'markers는 { 번호: 셀렉터 } 매핑이어야 한다.');
  const pageIds = new Set(page.markers.map((m) => m.id));
  const mapIds = new Set(Object.keys(markers).map(String));
  for (const id of pageIds) if (!mapIds.has(id)) fail('marker', `페이지 ${page.file}의 data-m="${id}"가 map.yml markers에 없다.`);
  for (const id of mapIds) if (!pageIds.has(id)) fail('marker', `map.yml markers의 ${id}가 페이지 ${page.file}의 data-m에 없다.`);
  for (const id of mapIds) if (id.startsWith('temp-')) fail('temp-id', `map.yml markers에 잠정 번호 \`${id}\`가 남아 있다.`);

  // target 규칙(§4-8): 셀렉터가 정확히 그 번호의 data-m 요소 하나로 해석돼야 한다
  for (const [id, selector] of Object.entries(markers)) {
    if (typeof selector !== 'string' || selector.trim() === '') {
      fail('selector', `markers.${id}의 셀렉터가 비어 있다.`);
      continue;
    }
    const found = select(page.root, selector);
    if (found.error) fail('selector', `markers.${id} 셀렉터 \`${selector}\`를 해석할 수 없다: ${found.error}`);
    else if (found.nodes.length === 0) fail('selector', `markers.${id} 셀렉터 \`${selector}\`가 페이지에서 아무 요소도 가리키지 않는다.`);
    else if (found.nodes.length > 1) fail('selector', `markers.${id} 셀렉터 \`${selector}\`가 요소 ${found.nodes.length}개로 해석된다 — 정확히 하나여야 한다.`);
    else if (String(found.nodes[0].getAttribute('data-m')) !== String(id)) {
      const other = found.nodes[0].getAttribute('data-m');
      fail('selector', `markers.${id} 셀렉터 \`${selector}\`가 data-m="${id}" 요소가 아닌 ${other === undefined ? 'data-m 없는 요소' : `data-m="${other}" 요소`}(<${found.nodes[0].tagName.toLowerCase()}>)로 해석된다.`);
    }
  }

  const overlays = data.overlays && typeof data.overlays === 'object' ? data.overlays : {};
  for (const [overlayId, value] of Object.entries(overlays)) {
    const entry = overlayEntry(value);
    const selector = entry.error ? value : entry.selector;
    // 형식(§4-3)은 --binding 여부와 무관하게 항상 검사한다. 바인딩 CLI는 발급 시 형식을 보지 않는다.
    if (!OVERLAY_ID_RE.test(String(overlayId))) {
      fail('overlay-id-format', `overlays의 \`${overlayId}\`가 \`{pageId}--{feature}\` 형식(화면 ID + -- + 소문자 케밥)이 아니다(§4-3).`);
    } else if (!options.binding && page.screenId && !String(overlayId).startsWith(`${page.screenId}--`)) {
      // 접두어 = 현재 페이지 ID는 --binding이 없을 때만. 있으면 공유 오버레이 여부를 binding verify ①이 판정한다.
      fail('overlay-id-prefix', `overlays의 \`${overlayId}\`의 접두어가 현재 페이지 ID \`${page.screenId}\`가 아니다(§4-3 — 공유 오버레이는 --binding으로 검증).`);
    }
    if (OVERLAY_ID_RE.test(String(overlayId))) failures.push(...checkOverlayOwner(page, map, String(overlayId), options, model));
    if (entry.error) {
      fail('map', `overlays.${overlayId}: ${entry.error}.`);
      continue;
    }
    const found = select(page.root, selector);
    if (found.error) fail('selector', `overlays.${overlayId} 셀렉터 \`${selector}\`를 해석할 수 없다: ${found.error}`);
    else if (found.nodes.length === 0) fail('selector', `overlays.${overlayId} 셀렉터 \`${selector}\`가 페이지에 없다.`);
    failures.push(...checkScenario(page, map, `overlays.${overlayId}.open`, entry.open));
    failures.push(...checkScenario(page, map, `overlays.${overlayId}.close`, entry.close));
  }

  const states = data.states && typeof data.states === 'object' ? data.states : {};
  for (const [state, def] of Object.entries(states)) {
    const lines = def && Array.isArray(def.apply) ? def.apply : null;
    if (!lines) {
      fail('scenario', `states.${state}.apply가 동작 목록이 아니다.`);
      continue;
    }
    failures.push(...checkScenario(page, map, `states.${state}.apply`, lines));
  }
  return failures;
}

/** 시나리오 목록(states.*.apply·overlays.*.open·overlays.*.close) 검사: 어휘·인자 개수, 셀렉터 실재, `call`은 직접 호출 형태(함수가 페이지에 있는지는 실행 때 알린다). */
function checkScenario(page, map, label, lines) {
  const failures = [];
  const fail = (m) => failures.push(`[scenario] ${map.file}: ${m}`);
  lines.forEach((line, i) => {
    const parsed = parseScenarioLine(line);
    if (parsed.error) {
      fail(`${label}[${i}] \`${line}\`: ${parsed.error}`);
      return;
    }
    if (parsed.verb === 'call') return; // 형태는 위 파서가 이미 검사했다 — 함수가 페이지에 실제로 있는지는 묻지 않는다(실행 시점에 정의될 수 있다)
    const selector = parsed.args[0];
    const found = select(page.root, selector);
    if (found.error) fail(`${label}[${i}] 셀렉터 \`${selector}\`를 해석할 수 없다: ${found.error}`);
    else if (found.nodes.length === 0) fail(`${label}[${i}] 셀렉터 \`${selector}\`가 페이지에 없다.`);
  });
  return failures;
}

/**
 * `overlay-id-owner`(§4-3, 2026-09-24): 오버레이 ID의 접두어 화면(원 발급 화면)이 실재하는지.
 * ⓐ 항상: 그 화면이 채널의 화면 페이지이고 그 페이지의 map.yml이 같은 오버레이를 선언한다(현재 페이지가 소유자면 자기 선언).
 * ⓑ options.registry가 있을 때: 레지스트리에서 소유 화면이 활성이고 그 화면 아래 오버레이 기록도 활성이다.
 * `overlay-id-prefix`(접두어 = 현재 페이지)와 별개다 — 공유 오버레이는 접두어가 다른 페이지여도 소유자가 실재해야 한다.
 */
function checkOverlayOwner(page, map, overlayId, options, model) {
  const failures = [];
  const fail = (m) => failures.push(`[overlay-id-owner] ${map.file}: overlays의 \`${overlayId}\` — ${m}`);
  const owner = overlayId.slice(0, overlayId.indexOf('--'));
  if (owner !== page.screenId) {
    const ownerPage = model.pages.find((p) => !p.preview && p.screenId === owner);
    if (!ownerPage) {
      fail(`접두어 화면 \`${owner}\`이 채널의 화면 페이지로 없다(페이지 없음).`);
    } else {
      const ownerMap = model.maps.get(ownerPage.file);
      const declared = ownerMap && ownerMap.data && ownerMap.data.overlays && Object.prototype.hasOwnProperty.call(ownerMap.data.overlays, overlayId);
      if (!declared) fail(`소유 페이지 ${ownerPage.file}의 map.yml이 이 오버레이를 선언하지 않았다(소유 map.yml 미선언).`);
    }
  }
  if (options.registry) {
    const screen = options.registry.screens && options.registry.screens[owner];
    if (!screen) {
      fail(`레지스트리에 소유 화면 \`${owner}\`이 없다(소유 화면 없음).`);
    } else if (screen.deleted) {
      fail(`소유 화면 \`${owner}\`이 삭제돼 비활성이다 — 소유 화면 아래 기록 비활성. 사용 페이지가 남아 있으면 삭제 전에 새 ID 발급·재매핑을 마쳐야 한다.`);
    } else {
      const record = screen.overlays && screen.overlays[overlayId];
      if (!record) fail(`소유 화면 \`${owner}\` 아래에 이 오버레이 기록이 없다.`);
      else if (record.deleted) fail(`소유 화면 \`${owner}\` 아래 기록 비활성(삭제된 오버레이).`);
    }
  }
  return failures;
}

/**
 * §4-4 금지 흔적. 페이지 루트(파싱 결과)를 받아 `[spec-trace] …` 목록을 돌려준다.
 * `data-screen-id`·`data-m`은 허용 흔적이라 여기서 보지 않는다(인계본 자기 검증은 따로 본다).
 */
function specTraces(root, file) {
  const found = [];
  const add = (m) => found.push(`[spec-trace] ${file}: ${m}`);
  for (const node of root.querySelectorAll('*')) {
    const tag = node.tagName ? node.tagName.toLowerCase() : '';
    for (const name of Object.keys(node.attributes || {})) {
      const lower = name.toLowerCase();
      if (lower.startsWith('data-spec-') || lower.startsWith('data-state-') || lower === 'data-goto' || lower.startsWith('data-goto-') || lower === 'data-open-overlay' ||
        lower === 'data-state' || lower === 'data-overlay-id' || lower === 'data-close-overlay') {
        add(`<${tag}>에 금지 속성 \`${name}\`가 있다(§4-4).`);
      }
    }
    const cls = node.getAttribute && node.getAttribute('class');
    if (cls) {
      cls.split(/\s+/).filter((c) => c.startsWith('ls-')).forEach((c) => add(`<${tag}>에 \`ls-\` 접두어 클래스 \`${c}\`가 있다(§4-4).`));
    }
    if (node.getAttribute && node.getAttribute('id') === 'spec-layer') add('#spec-layer 요소가 있다(§4-4).');
    if (tag === 'meta' && /^living-spec-/i.test(node.getAttribute('name') || '')) {
      add(`<meta name="${node.getAttribute('name')}">가 있다(§4-4).`);
    }
  }
  return found;
}

/**
 * `DEMO:`/`TBD:`/`CHG v{버전}:` 주석 수집(§4-6). HTML(`<!-- -->`, 인라인 script/style 안의 주석)·CSS·JS 전부.
 * 반환: [{ kind: 'DEMO'|'TBD', file, line, text, demo, replace }] · 변경 주석(2026-10-29)은 { kind: 'CHG', file, line, text, version }
 * (`version`은 앞 v를 뗀 값 — `CHG` 뒤에 `v{버전}:`이 없으면 null, pub-verify `chg-format`이 실패로 잡는다). `spec/`은 보지 않는다.
 */
function collectNotes(model) {
  const notes = [];
  for (const file of model.files) {
    if (file.startsWith('spec/')) continue;
    const ext = path.posix.extname(file).toLowerCase();
    if (!['.html', '.htm', '.css', '.js'].includes(ext)) continue;
    const text = fs.readFileSync(path.join(model.dir, file), 'utf8');
    const comments = [];
    if (ext === '.html' || ext === '.htm') {
      scan(text, /<!--([\s\S]*?)-->/g, 0, comments);
      const blocks = /<(script|style)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
      let b;
      while ((b = blocks.exec(text))) {
        const offset = b.index + b[0].indexOf('>') + 1;
        scanCode(b[2], offset, comments, b[1].toLowerCase() === 'script');
      }
    } else {
      scanCode(text, 0, comments, ext === '.js');
    }
    for (const { body, index } of comments) {
      const cleaned = body.replace(/^[\s*]+/, '');
      const flat = (x) => x.split('\n').map((s) => s.replace(/^[\s*]+/, '').trim()).filter(Boolean).join(' ').trim();
      if (/^CHG\b/.test(cleaned)) {
        const c = /^CHG\s+v(\d[0-9A-Za-z._-]*)\s*:\s*([\s\S]*)$/.exec(cleaned);
        notes.push({ kind: 'CHG', file, line: lineAt(text, index), text: flat(c ? c[2] : cleaned.replace(/^CHG\b\s*:?\s*/, '')), version: c ? c[1] : null });
        continue;
      }
      const m = /^(DEMO|TBD):\s*([\s\S]*)$/.exec(cleaned);
      if (!m) continue;
      const first = flat(m[2]);
      const note = { kind: m[1], file, line: lineAt(text, index), text: first };
      if (m[1] === 'DEMO') {
        const split = first.split(/\s*\|\s*교체:\s*/);
        note.demo = split[0].trim();
        note.replace = split.length > 1 ? split.slice(1).join(' | ').trim() : null;
      }
      notes.push(note);
    }
  }
  return notes.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
}

function scan(text, re, offset, out) {
  let m;
  while ((m = re.exec(text))) out.push({ body: m[1], index: offset + m.index });
}

/** CSS/JS 본문의 주석. 문자열 리터럴 안의 `/*`·`//`는 주석으로 보지 않는다. */
function scanCode(text, offset, out, lineComments) {
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      i += 1;
      while (i < text.length && text[i] !== quote) i += text[i] === '\\' ? 2 : 1;
      i += 1;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end;
      out.push({ body: text.slice(i + 2, stop), index: offset + i });
      i = stop + 2;
    } else if (lineComments && c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? text.length : end;
      out.push({ body: text.slice(i + 2, stop), index: offset + i });
      i = stop;
    } else {
      i += 1;
    }
  }
}

/** 페이지의 로컬 CSS/JS 로드 목록 — `resources/css/`·`resources/js/` 기준 상대경로(쿼리 제거). */
function loadOrder(page) {
  const pick = (list, prefix) =>
    list
      .map((ref) => localTarget(ref, page.file))
      .filter((target) => target && target.startsWith(prefix))
      .map((target) => target.slice(prefix.length));
  return { css: pick(page.stylesheets, 'resources/css/'), js: pick(page.scripts, 'resources/js/') };
}

/**
 * `structure.yml` `screenPrefixes`(§4-5, 2026-09-28) — 올바른 목록이면 배열, 없거나 틀리면 null.
 * 이 값이 채널 범위이며, 바인딩 검증(`binding verify --scope`)·빌드의 모든 단계에 같은 값으로 전달된다.
 */
function screenPrefixesOf(structure) {
  if (!structure || typeof structure !== 'object' || Array.isArray(structure)) return null;
  return scopeLib.validList(structure.screenPrefixes);
}

module.exports = {
  SCREEN_ID_RE,
  OVERLAY_ID_RE,
  YAML, // 의존성은 pub-common이 소유한다 — pub-build는 이 재수출로 쓴다
  SCENARIO_VERBS,
  loadChannel,
  listFiles,
  parseHtml,
  checkStructure,
  checkStructureAndMaps,
  parseScenarioLine,
  parseCall,
  CALL_FORM_ERROR,
  overlayEntry,
  specTraces,
  collectNotes,
  loadOrder,
  screenPrefixesOf,
  localTarget,
  isExternal,
  select
};
