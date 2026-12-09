'use strict';

const YAML = require('yaml');

/**
 * `.desc.md` 파서(계약 §4A-6 4번 "문법(2026-09-27 확정)").
 * 폴더의 `*.desc.md`만 읽는다(다른 파일은 무시). 파일은 고치지 않는다.
 *
 * 파일 모델 { file, page (파일명에서 기대하는 페이지), frontMatter, fmError, sections[], markers[], headingProblems[] }
 *  - sections: `## 제목` 경계 — { title, line, content(다음 `##` 전까지, 원문) }
 *  - markers: 요소 설명 절의 `### [n] 요소명 (state: a, b) (overlay: id)` — { id, rawTitle, title(정규화), stateRaw, states, overlay, line, body(원문 Markdown) }
 *  - headingProblems: 요소 설명 절의 `###` 중 계약 정규식에 맞지 않는 것 { line, text, reason }
 */

const SECTION_TITLES = ['화면 정보', '요소 설명', '정책', '인터랙션/케이스', '히스토리'];
// 계약 §4A-6 정규식 그대로
const MARKER_HEADING_RE = /^### \[(\d+)\] (.+?)(?: \(state: ([^)]+)\))?(?: \(overlay: ([^)]+)\))?$/;
const TEMP_HEADING_RE = /^### \[(temp-[^\]]*)\]/;

/**
 * 제목 정규화(§4-8 제목 규칙): 앞뒤 공백 제거·연속 공백 한 칸. `spec-verify`의 `normalizeTitle`과 같은 규칙을
 * 계약대로 복제한다(모듈 import 금지 — test/title-parity.test.js가 같은 입력 표로 동일성을 고정).
 */
function normalizeTitle(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

function stateTokens(raw) {
  if (raw === null || raw === undefined) return null;
  return String(raw).split(',').map((t) => t.trim());
}

function splitFrontMatter(text) {
  const normalized = text.replace(/^﻿/, '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(normalized);
  if (!m) return { fm: null, body: normalized, bodyLine: 1, error: 'front-matter(--- … ---)가 없다' };
  const bodyLine = m[0].split('\n').length; // 본문 첫 줄의 번호(1부터) - 1
  try {
    const data = YAML.parse(m[1]);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { fm: null, body: normalized.slice(m[0].length), bodyLine, error: 'front-matter가 키-값 매핑이 아니다' };
    return { fm: data, body: normalized.slice(m[0].length), bodyLine };
  } catch (err) {
    return { fm: null, body: normalized.slice(m[0].length), bodyLine, error: `front-matter YAML 오류: ${err.message.split('\n')[0]}` };
  }
}

/** 파일 이름 + 본문 텍스트 → 파일 모델. 디스크를 읽지 않는다(읽기는 source.js의 스냅샷 한 곳). */
function parseFile(file, raw) {
  const { fm, body, bodyLine, error } = splitFrontMatter(raw);
  const lines = body.split(/\r?\n/);
  const offset = error === 'front-matter(--- … ---)가 없다' ? 0 : bodyLine - 1;

  // 코드 블록 안의 `##`·`###`는 제목이 아니다
  const sections = [];
  let current = null;
  let fence = null;
  lines.forEach((line, i) => {
    const lineNo = i + 1 + offset;
    const fenceMatch = /^\s*(```|~~~)/.exec(line);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1];
      else if (fenceMatch[1] === fence) fence = null;
    }
    if (!fence && /^## (?!#)/.test(line)) {
      current = { title: line.slice(3).trim(), line: lineNo, lines: [] };
      sections.push(current);
      return;
    }
    if (current) current.lines.push({ text: line, line: lineNo, inFence: !!fence || !!fenceMatch });
  });

  const markers = [];
  const headingProblems = [];
  const descSection = sections.find((s) => s.title === '요소 설명');
  if (descSection) {
    let marker = null;
    for (const { text, line, inFence } of descSection.lines) {
      if (!inFence && /^###(?!#)/.test(text)) {
        marker = null;
        const temp = TEMP_HEADING_RE.exec(text);
        if (temp) {
          headingProblems.push({ line, text, reason: 'temp', id: temp[1] });
          continue;
        }
        const m = MARKER_HEADING_RE.exec(text);
        if (!m) {
          headingProblems.push({ line, text, reason: 'format' });
          continue;
        }
        const rawTitle = m[2];
        if (/\((state|overlay):/.test(rawTitle)) {
          // 태그 순서가 뒤바뀌었거나(overlay 뒤 state) 형식이 어긋나 제목에 태그가 섞였다
          headingProblems.push({ line, text, reason: 'tag-order' });
          continue;
        }
        marker = {
          id: m[1],
          rawTitle,
          title: normalizeTitle(rawTitle),
          stateRaw: m[3] === undefined ? null : m[3],
          states: stateTokens(m[3] === undefined ? null : m[3]),
          overlay: m[4] === undefined ? null : m[4].trim(),
          line,
          bodyLines: []
        };
        markers.push(marker);
        continue;
      }
      if (marker) marker.bodyLines.push(text);
    }
  }
  markers.forEach((m) => {
    m.body = m.bodyLines.join('\n').trim();
    delete m.bodyLines;
  });
  sections.forEach((s) => {
    s.content = s.lines.map((l) => l.text).join('\n').trim();
    delete s.lines;
  });

  return {
    file,
    expectedPage: file.replace(/\.desc\.md$/, '.html'),
    frontMatter: fm,
    fmError: error || null,
    screenId: fm && fm.screenId !== undefined ? String(fm.screenId) : null,
    page: fm && fm.page !== undefined ? String(fm.page) : null,
    frontStates: fm ? normalizeFmList(fm.states) : null,
    frontOverlays: fm ? normalizeFmList(fm.overlays) : null,
    sections,
    markers,
    headingProblems
  };
}

/** 스냅샷(source.js의 readSnapshot 결과) → { dir, files: [파일 모델…](파일명 정렬) }. dir은 오류 메시지·출력용 경로일 뿐 다시 읽지 않는다. */
function loadSnapshot(snapshot, dir) {
  return { dir, files: snapshot.files.map((f) => parseFile(f.name, f.content.toString('utf8'))) };
}

/**
 * front-matter 목록(`states`/`overlays`, §4A-6 4번, 2026-09-27) 정규화. 항목은 문자열 id 또는 `{id, label}`.
 * 키가 없으면 null(현행 — 태그만). 배열이 아니면 `{ error: true }`. 형식이 아닌 항목은 `{ invalid: true, raw }`.
 */
function normalizeFmList(raw) {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) return { error: true, raw };
  return raw.map((item) => {
    if (typeof item === 'string') return { id: item, label: null };
    if (item && typeof item === 'object' && !Array.isArray(item) && typeof item.id === 'string') {
      return { id: item.id, label: item.label === undefined || item.label === null ? null : String(item.label) };
    }
    return { invalid: true, raw: item };
  });
}

/** 정규화된 목록에서 형식이 유효한 항목만(중복·`default`·id 문법 위반 제외, 순서 보존) — ids·export가 함께 쓴다. */
function validListEntries(list, idRe) {
  if (!list || list.error) return [];
  const seen = new Set();
  const out = [];
  (list || []).forEach((item) => {
    if (item.invalid || item.id === 'default' || !idRe.test(item.id) || seen.has(item.id)) return;
    seen.add(item.id);
    out.push(item);
  });
  return out;
}

module.exports = { SECTION_TITLES, MARKER_HEADING_RE, normalizeTitle, stateTokens, normalizeFmList, validListEntries, loadSnapshot, parseFile, splitFrontMatter };
