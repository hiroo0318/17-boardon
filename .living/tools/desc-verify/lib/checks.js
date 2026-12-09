'use strict';

const { SECTION_TITLES, validListEntries } = require('./parse');

// 계약 §4-3 문법(모든 검증기가 문자 그대로 쓴다)
const SCREEN_ID_RE = /^[A-Za-z0-9]+-[A-Za-z0-9]+-\d{2,}-00$/;
const OVERLAY_ID_RE = /^[A-Za-z0-9]+-[A-Za-z0-9]+-\d{2,}-00--[a-z0-9]+(-[a-z0-9]+)*$/;
const STATE_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const OPTIONAL_KEYS = ['name', 'path', 'group'];

/**
 * `.desc.md` 폴더 검사(§4A-6 문법·§4A-5 태그 규칙). 반환 { failures, warnings } — `[규칙] 파일: 메시지`.
 * `(state: default)` 단독이 상태 섹션 없는 화면에서만 허용되는지는 퍼블 페이지를 모르므로 보지 않는다(경고도 없음).
 */
function check(model) {
  const failures = [];
  const warnings = [];
  const fail = (rule, file, m) => failures.push(`[${rule}] ${file}: ${m}`);

  if (model.files.length === 0) failures.push(`[file] ${model.dir}: *.desc.md가 하나도 없다.`);

  const seen = new Map();
  for (const f of model.files) {
    // front-matter
    if (f.fmError) fail('front-matter', f.file, f.fmError + '.');
    else {
      const fm = f.frontMatter;
      if (fm.screenId === undefined || fm.screenId === null || fm.screenId === '') fail('front-matter', f.file, '필수 키 `screenId`가 없다.');
      else if (String(fm.screenId).startsWith('temp-')) fail('temp-id', f.file, `잠정 화면 ID \`${fm.screenId}\`가 남아 있다.`);
      else if (!SCREEN_ID_RE.test(String(fm.screenId))) fail('screen-id', f.file, `screenId \`${fm.screenId}\`가 AA-BB-11-00 형식이 아니다(§4-3 문법 ${SCREEN_ID_RE.source}).`);
      if (fm.page === undefined || fm.page === null || fm.page === '') fail('front-matter', f.file, '필수 키 `page`가 없다.');
      else if (String(fm.page) !== f.expectedPage) fail('page', f.file, `page \`${fm.page}\`가 파일명과 대응하지 않는다(${f.file} ↔ page: ${f.expectedPage}).`);
      for (const key of OPTIONAL_KEYS) {
        if (fm[key] !== undefined && fm[key] !== null && typeof fm[key] !== 'string') fail('front-matter', f.file, `선택 키 \`${key}\`는 문자열이어야 한다.`);
      }
      if (f.screenId && SCREEN_ID_RE.test(f.screenId)) {
        if (seen.has(f.screenId)) fail('screen-id', f.file, `screenId \`${f.screenId}\`가 ${seen.get(f.screenId)}와 중복된다.`);
        else seen.set(f.screenId, f.file);
      }
    }

    // front-matter states/overlays 목록(§4A-6 4번, 2026-09-27) — 선택. 있으면 본문 태그가 전부 목록 안에 있어야 한다
    const validStates = checkFmList(fail, f.file, 'states', f.frontStates, STATE_RE, '상태 케밥');
    const validOverlays = checkFmList(fail, f.file, 'overlays', f.frontOverlays, OVERLAY_ID_RE, '오버레이(§4-3)');

    // 다섯 절: 존재·순서·중복·알 수 없는 절
    const titles = f.sections.map((s) => s.title);
    for (const t of SECTION_TITLES) if (!titles.includes(t)) fail('section', f.file, `절 \`## ${t}\`이 없다(다섯 절 필수, 내용은 비어도 된다).`);
    titles.forEach((t, i) => {
      if (!SECTION_TITLES.includes(t)) fail('section', f.file, `알 수 없는 절 \`## ${t}\`(${f.sections[i].line}행) — 허용: ${SECTION_TITLES.map((x) => `## ${x}`).join(' → ')}.`);
      else if (titles.indexOf(t) !== i) fail('section', f.file, `절 \`## ${t}\`이 두 번 있다(${f.sections[i].line}행).`);
    });
    const known = titles.filter((t, i) => SECTION_TITLES.includes(t) && titles.indexOf(t) === i);
    const expectedOrder = SECTION_TITLES.filter((t) => known.includes(t));
    if (known.join('|') !== expectedOrder.join('|')) {
      fail('section', f.file, `절 순서가 다르다 — 지금 ${known.join(' → ')} / 계약 ${SECTION_TITLES.join(' → ')}.`);
    }

    // 화면 정보·히스토리 형식(§4A-6 열린 항목 → 결정 2026-11-06 flow-b-pilot): 둘 다 선택 — 있을 때만 본다
    checkScreenInfo(fail, f);
    checkHistory(fail, f);

    // 마커 헤딩
    for (const p of f.headingProblems) {
      if (p.reason === 'temp') fail('temp-id', f.file, `잠정 번호 \`${p.id}\` 헤딩이 남아 있다(${p.line}행).`);
      else if (p.reason === 'tag-order') fail('marker', f.file, `마커 헤딩의 태그 순서·형식이 다르다(${p.line}행 \`${p.text}\`) — \`### [n] 요소명 (state: a, b) (overlay: id)\` 순서.`);
      else fail('marker', f.file, `마커 헤딩 형식이 아니다(${p.line}행 \`${p.text}\`) — \`### [n] 요소명\` 뒤에 선택 태그 \`(state: …)\`·\`(overlay: …)\`.`);
    }
    const ids = new Map();
    for (const m of f.markers) {
      if (ids.has(m.id)) fail('marker', f.file, `마커 번호 [${m.id}]가 두 번 있다(${ids.get(m.id)}행·${m.line}행).`);
      else ids.set(m.id, m.line);
      if (m.title === '') fail('marker', f.file, `마커 [${m.id}]의 요소명이 비어 있다(${m.line}행).`);
      if (m.states) {
        if (m.states.some((t) => t === '')) fail('tag', f.file, `마커 [${m.id}]의 (state: …)에 빈 항목이 있다(${m.line}행) — 콤마 목록 \`(state: a, b)\`.`);
        m.states.filter((t) => t !== '' && !STATE_RE.test(t)).forEach((t) => fail('tag', f.file, `마커 [${m.id}]의 상태 \`${t}\`가 영문 소문자 케밥이 아니다(${m.line}행).`));
        const dup = m.states.filter((t, i) => t !== '' && m.states.indexOf(t) !== i);
        if (dup.length) fail('tag', f.file, `마커 [${m.id}]의 상태 \`${dup[0]}\`가 중복된다(${m.line}행).`);
      }
      if (m.overlay !== null) {
        if (!OVERLAY_ID_RE.test(m.overlay)) fail('tag', f.file, `마커 [${m.id}]의 오버레이 \`${m.overlay}\`가 \`{pageId}--{feature}\` 형식이 아니다(${m.line}행).`);
        if (m.states) fail('tag', f.file, `마커 [${m.id}]는 오버레이 항목이라 (state: …)를 붙이지 않는다(§4A-5 — 오버레이는 페이지 단위라 모든 상태에서 보인다, ${m.line}행).`);
      }
      if (validStates && m.states) {
        m.states.filter((t) => t !== '' && t !== 'default' && STATE_RE.test(t)).forEach((t) => {
          if (!validStates.has(t)) fail('tag', f.file, `마커 [${m.id}]의 상태 \`${t}\`가 목록에 없는 상태다(states, ${m.line}행).`);
        });
      }
      if (validOverlays && m.overlay !== null && OVERLAY_ID_RE.test(m.overlay) && !validOverlays.has(m.overlay)) {
        fail('tag', f.file, `마커 [${m.id}]의 오버레이 \`${m.overlay}\`가 목록에 없는 오버레이다(overlays, ${m.line}행).`);
      }
    }
  }
  return { failures, warnings };
}

/** 펜스(```·~~~) 밖의 줄만 — 코드 블록 안의 예시는 형식 검사 대상이 아니다. */
function bareLines(content) {
  const out = [];
  let fence = null;
  String(content || '').split(/\r?\n/).forEach((line) => {
    const m = /^\s*(```|~~~)/.exec(line);
    if (m) { fence = fence ? (m[1] === fence ? null : fence) : m[1]; return; }
    if (!fence) out.push(line);
  });
  return out;
}

/** `## 화면 정보` 목록 줄 네 가지(§4A-6 정정 2026-11-06 저녁) — 줄 머리 이름과 내보내기 필드 이름. */
const INFO_LINES = [
  ['핵심 기능', 'features'],
  ['접근 권한', 'access'],
  ['상태 정보', 'stateInfo'],
  ['연결 화면', 'links']
];
const INFO_LINE_RE = /^ {0,3}[-*]\s+(핵심 기능|접근 권한|상태 정보|연결 화면)\s*:\s*(.*)$/;

/**
 * `## 화면 정보`를 목록 줄 네 가지와 나머지(자유 문단 등)로 나눈다. 펜스 안의 줄은 나머지에 그대로 둔다.
 * 반환 { lines: [{ label, key, value }](나온 순서), rest: 나머지 Markdown }.
 */
function splitScreenInfo(content) {
  const lines = [];
  const rest = [];
  let fence = null;
  String(content || '').split(/\r?\n/).forEach((line) => {
    const f = /^\s*(```|~~~)/.exec(line);
    if (f) { fence = fence ? (f[1] === fence ? null : fence) : f[1]; rest.push(line); return; }
    const m = fence ? null : INFO_LINE_RE.exec(line);
    if (!m) { rest.push(line); return; }
    const key = INFO_LINES.find(([label]) => label === m[1])[1];
    lines.push({ label: m[1], key, value: m[2].trim() });
  });
  return { lines, rest: rest.join('\n').trim() };
}

/**
 * `## 화면 정보`: 자유 문단 + 선택 목록 `- 핵심 기능:`·`- 접근 권한:`·`- 상태 정보:`·`- 연결 화면: <화면 ID, …>`(넷 다 없어도 된다).
 * 줄 문법(값이 비지 않음·같은 줄 두 번 없음)과 "연결 화면"의 화면 ID **문법만** 본다(쉼표로 나눈 각 항목) — 실재는 보지 않는다
 * (다른 퍼블 종류의 화면일 수 있다).
 */
function checkScreenInfo(fail, f) {
  const sec = f.sections.find((x) => x.title === '화면 정보');
  if (!sec) return;
  const seen = new Set();
  for (const { label, value } of splitScreenInfo(sec.content).lines) {
    if (seen.has(label)) fail('screen-info', f.file, `\`- ${label}:\` 줄이 두 번 나온다 — 한 줄로 합친다.`);
    seen.add(label);
    if (value === '') { fail('screen-info', f.file, `\`- ${label}:\` 뒤에 ${label === '연결 화면' ? '화면 ID가' : '내용이'} 없다 — 없으면 줄을 지운다.`); continue; }
    if (label !== '연결 화면') continue;
    value.split(',').map((t) => t.trim()).forEach((id) => {
      if (id === '') fail('screen-info', f.file, `\`- 연결 화면:\`에 빈 항목이 있다(\`${value}\`) — 쉼표로 나눈 화면 ID 목록.`);
      else if (!SCREEN_ID_RE.test(id)) fail('screen-info', f.file, `연결 화면 \`${id}\`가 화면 ID(AA-BB-11-00) 형식이 아니다 — 화면 이름이 아니라 ID를 쓴다.`);
    });
  }
}

/** 표 한 줄의 칸 수(앞뒤 `|` 제외, `\|`는 칸 나눔이 아니다). */
function tableCells(line) {
  const t = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return t.split(/(?<!\\)\|/).length;
}

/**
 * `## 히스토리`: 흐름 A 기획서의 히스토리 표(`ls-hist-table`)와 같은 네 열 `| 일자 | 버전 | 내용 | 작성자 |` — 비어 있으면 표 없이 비워 둔다.
 * 표가 있으면 모든 줄(머리·구분·행)이 네 칸인지만 본다(열 이름·값 형식은 보지 않는다).
 */
function checkHistory(fail, f) {
  const sec = f.sections.find((x) => x.title === '히스토리');
  if (!sec) return;
  bareLines(sec.content).forEach((line) => {
    if (!/^\s*\|/.test(line)) return;
    const n = tableCells(line);
    if (n !== 4) fail('history', f.file, `히스토리 표는 네 열(\`| 일자 | 버전 | 내용 | 작성자 |\`)이다 — ${n}칸인 줄: \`${line.trim()}\`.`);
  });
}

/**
 * front-matter 목록(`states`/`overlays`) 검사. 없으면(null) null(현행 — 태그만). 배열이 아니거나
 * 항목 형식이 틀리면 실패, 반환값은 orphan 태그 검사를 건너뛰도록 null. 형식이 맞으면 유효 id의 Set을 돌려준다
 * (개별 항목 오류는 이미 보고했으므로 orphan 검사는 유효한 것만 기준으로 한다).
 */
function checkFmList(fail, file, key, list, idRe, idLabel) {
  if (list === null) return null;
  if (list.error) {
    fail('front-matter', file, `선택 키 \`${key}\`는 배열이어야 한다.`);
    return null;
  }
  const valid = new Set();
  list.forEach((item, i) => {
    if (item.invalid) {
      fail('front-matter', file, `\`${key}\`[${i}]가 문자열 id 또는 {id, label} 형식이 아니다.`);
      return;
    }
    if (item.id === 'default') {
      fail('front-matter', file, `\`${key}\`에 예약어 \`default\`를 쓸 수 없다.`);
      return;
    }
    if (!idRe.test(item.id)) {
      fail('front-matter', file, `\`${key}\`의 \`${item.id}\`가 ${idLabel} 형식이 아니다.`);
      return;
    }
    if (valid.has(item.id)) {
      fail('front-matter', file, `\`${key}\`에 \`${item.id}\`가 중복된다.`);
      return;
    }
    valid.add(item.id);
  });
  return valid;
}

module.exports = { check, splitScreenInfo, SCREEN_ID_RE, OVERLAY_ID_RE, STATE_RE };
