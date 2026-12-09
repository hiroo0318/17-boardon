'use strict';

// 퍼블 종류·반영 대상 표시명(계약 §2-1·§4-12 재정의 — 사용자 용어는 퍼블 종류 Front/Admin)
const PUB_KIND_LABEL = { front: 'Front', admin: 'Admin' };
const TARGET_LABEL = { spec: '기획서', front: 'Front 퍼블', admin: 'Admin 퍼블' };

const fs = require('node:fs');
const path = require('node:path');
const { YAML, parseHtml, listFiles, collectNotes } = require('../../pub-common/lib/channel');
const { normalizeVersionQuery } = require('./transform');
const { changedLinesNote } = require('./line-diff');

const DOC_FILES = ['HANDOFF.md', 'CHANGELOG.md'];
/** 디스크립션 내보내기 사본의 옆 파일 이름(§4-8 "빌드 보강", 2026-10-13) — 인계본 폴더 밖이라 인계본 안에는 spec 흔적이 없다. */
const descCopyName = (handoffName) => `${handoffName}.desc.json`;

/** 표 칸: 줄바꿈·파이프를 이스케이프. */
function cell(value) {
  return String(value === undefined || value === null ? '' : value).replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

/**
 * §4B-3의 HTML 조각 → 읽을 수 있는 텍스트 줄. 표의 행은 `a | b`, 목록 항목은 `- `로.
 */
function htmlToLines(html) {
  if (!html) return [];
  const root = parseHtml(`<div>${html}</div>`);
  const lines = [];
  let current = '';
  const flush = () => {
    const text = current.replace(/\s+/g, ' ').trim();
    if (text) lines.push(text);
    current = '';
  };
  const BLOCK = new Set(['p', 'div', 'ul', 'ol', 'table', 'thead', 'tbody', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'section', 'blockquote']);
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        current += child.text;
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = child.tagName.toLowerCase();
      if (tag === 'br') {
        flush();
      } else if (tag === 'tr') {
        flush();
        const cells = child.childNodes.filter((n) => n.nodeType === 1 && ['td', 'th'].includes(n.tagName.toLowerCase()));
        lines.push(cells.map((c) => c.text.replace(/\s+/g, ' ').trim()).join(' | '));
      } else if (tag === 'li') {
        flush();
        walk(child);
        const text = current.replace(/\s+/g, ' ').trim();
        if (text) lines.push(`- ${text}`);
        current = '';
      } else if (BLOCK.has(tag)) {
        flush();
        walk(child);
        flush();
      } else {
        walk(child);
      }
    }
  };
  walk(root);
  flush();
  return lines.filter((l) => l.replace(/[|\s-]/g, '') !== '');
}

function frontMatter(data) {
  return `---\n${YAML.stringify(data).trimEnd()}\n---\n`;
}

/** `HANDOFF.md`의 front-matter를 읽는다. 없으면(구형) null. */
function readFrontMatter(file) {
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!m) return null;
  try {
    const data = YAML.parse(m[1]);
    return data && typeof data === 'object' ? data : null;
  } catch (_) {
    return null;
  }
}

/**
 * 인계 가이드(§4-8 출력 3). 절 6개: 폴더 구조 / CSS·JS 로드 순서와 유지 원칙 / 화면별 인수 기준 /
 * 데모용 동작 교체표 / 운영 데이터 확정 필요 항목 / 정적 점검 결과.
 */
function renderHandoff(ctx) {
  const { model, version, channel, draft, builtAt, binding, notes, desc, verify, handoffFiles } = ctx;
  const warnings = [];
  const s = model.structure;
  const screens = model.pages.filter((p) => !p.preview);
  const previews = model.pages.filter((p) => p.preview);
  const out = [];

  // 새 방식 표시(계약 §4-8 "발행 안전", 2026-10-13): 모든 빌드의 빌드 ID, 디스크립션 빌드면 옆 사본 해시 — 파일을 옮기기 전에 적는다.
  // 발행 판정(`living handoff verify`·`--prev`·같은 이름 재발행)이 이 표시와 발행 기록의 짝으로 정상 발행본을 가린다.
  out.push(frontMatter({
    version, channel, draft, builtAt, bindingRevision: binding.revision, bindingHash: binding.hash,
    // 기준 기획서 버전(계약 §2-1, 2026-10-23 — 퍼블리싱 화면 머리와 같은 값, 디스크립션 빌드만). 최신 기획서와 달라도 막지 않고 이 값으로 분명히 표시한다
    ...(ctx.specVersion ? { specVersion: ctx.specVersion } : {}),
    // 흐름 B(계약 §4A-6, 2026-11-06): 디스크립션은 퍼블과 함께 작성 — 별도 기획서 버전이 없다
    ...(ctx.descMode ? { descMode: ctx.descMode } : {}),
    // 직전 빌드 ID(계약 §3-2-1 "직전 빌드 = 플랫폼 최신 빌드" 검사용): --prev 인계본을 정상 발행본으로 판정해 썼을 때 그 빌드 ID, 없으면 null
    ...(ctx.buildId ? { buildId: ctx.buildId, prevBuildId: ctx.prevBuildId || null } : {}),
    ...(ctx.descCopy ? { descCopySha256: ctx.descCopy.sha256 } : {}),
    // 미검증 건수(계약 §3-2-1 "미검증 N건", 2026-10-21): 최종 빌드 = 기획자가 승인해 포함한 건수(승인 없이 0이면 0), 검토본 = 아직 남은 건수. 플랫폼이 읽어 경고로 보인다
    ...(ctx.buildId ? { unverified: ctx.unverifiedCount || 0 } : {})
  }));
  out.push(`# ${channel} 인계 가이드 v${version}`);
  out.push('');
  // 첫 줄(계약 §3-2-1·§4-8, 2026-10-21): 검토본·임시 인계본은 PC 미리보기 전용 — 플랫폼에 올리지 않는다. 미검증을 승인한 최종본은 건수를 첫 줄에 적는다.
  if (draft && ctx.reviewDraft) {
    out.push(`> **미리보기용 — 플랫폼에 올리지 않는다.** 미리보기용(-draft)·미검증 ${ctx.unverifiedLeft || 0}건 — 최종 퍼블리싱 파일이 아니다. 디스크립션은 포함하지만 미검증 항목이 있을 수 있다. 올릴 결과는 \`--draft\` 없이 최종 내보내기로 다시 만든다.`);
    out.push('');
  } else if (draft) {
    out.push('> **미리보기용 — 플랫폼에 올리지 않는다.** 디스크립션 미포함 임시 퍼블리싱 파일 — 최종 인계는 `--desc`로 다시 빌드한다. 화면별 인수 기준이 없다.');
    out.push('');
  } else if ((ctx.unverifiedCount || 0) > 0) {
    out.push(`> **미검증 ${ctx.unverifiedCount}건 포함(기획자 승인) — 목록은 아래**(4절 확인 의무의 "이 빌드에만 적용된 예외 승인").`);
    out.push('');
  }
  out.push('이 문서와 `CHANGELOG.md`는 빌드 산출물이다. 고칠 것이 있으면 저작 원본(페이지 또는 `spec/`)을 고치고 다시 빌드한다.');
  out.push('');
  if (ctx.descMode === 'publishing-first') {
    const kind = ctx.specScope ? ctx.specScope.kind : channel;
    out.push(`디스크립션: 퍼블과 함께 작성(흐름 B) · ${PUB_KIND_LABEL[kind] || kind} 화면 ${ctx.descCount || 0}개`);
    out.push('');
  } else if (ctx.specVersion) {
    const sc = ctx.specScope;
    out.push(`기준 기획서: ${ctx.specVersion}${sc ? ` · ${PUB_KIND_LABEL[sc.kind] || sc.kind} 화면 ${sc.used}개의 디스크립션(접두어 ${sc.prefixes.join(', ')})${sc.excluded ? ` — 기획서의 다른 퍼블 종류 화면 ${sc.excluded}개는 제외` : ''}` : ''}`);
    out.push('');
  }
  if (ctx.buildId) {
    out.push(`빌드 ID: \`${ctx.buildId}\` · 직전 빌드 ID: ${ctx.prevBuildId ? `\`${ctx.prevBuildId}\`` : '없음(첫 빌드이거나 --prev 없음 — 이전 형식 인계본이면 빌드 ID가 없다)'}`);
    out.push('');
  }

  // 1. 폴더 구조
  out.push('## 1. 폴더 구조');
  out.push('');
  out.push('```');
  handoffFiles.forEach((f) => out.push(f));
  out.push('```');
  out.push('');
  if (desc) {
    out.push('| 페이지 | 화면 ID | 화면명 |');
    out.push('|---|---|---|');
    screens.forEach((p) => out.push(`| ${cell(p.file)} | ${cell(p.screenId)} | ${cell(screenName(desc, p.screenId))} |`));
  } else {
    out.push('| 페이지 | 화면 ID |');
    out.push('|---|---|');
    screens.forEach((p) => out.push(`| ${cell(p.file)} | ${cell(p.screenId)} |`));
  }
  out.push('');
  if (previews.length) {
    out.push(`공통 팝업·얼럿 미리보기 페이지(화면 아님): ${previews.map((p) => `\`${p.file}\``).join(', ')}`);
    out.push('');
  }

  // 2. 로드 순서와 유지 원칙
  out.push('## 2. CSS/JS 로드 순서와 유지 원칙');
  out.push('');
  out.push('모든 화면 페이지가 아래 순서·집합으로 공통 파일을 불러온다.');
  out.push('');
  out.push('CSS (`resources/css/`):');
  (s.css || []).forEach((f, i) => out.push(`${i + 1}. \`${f}\``));
  out.push('');
  out.push('JS (`resources/js/`):');
  (s.js || []).forEach((f, i) => out.push(`${i + 1}. \`${f}\``));
  out.push('');
  const own = [];
  for (const [key, label] of [['pageCss', 'CSS'], ['pageJs', 'JS']]) {
    for (const [page, list] of Object.entries(s[key] || {})) own.push(`| ${cell(page)} | ${label} | ${cell(list.join(', '))} |`);
  }
  if (own.length) {
    out.push('페이지 전용 파일(공통 뒤에 로드):');
    out.push('');
    out.push('| 페이지 | 종류 | 파일 |');
    out.push('|---|---|---|');
    out.push(...own);
    out.push('');
  }
  out.push('유지 원칙:');
  out.push('- 공통 CSS/JS의 순서를 바꾸지 않는다. 바꿔야 하면 모든 화면 페이지에서 함께 바꾼다.');
  out.push('- 페이지 전용 파일은 항상 공통 파일 뒤에 둔다.');
  out.push(
    s.cacheBusting === 'query'
      ? `- 캐시 버스팅: 로컬 CSS/JS 참조의 \`?v=\` 값은 릴리스 버전(\`${version}\`)으로 통일돼 있다. 배포 시 같은 방식으로 올린다.`
      : '- 캐시 버스팅: 쓰지 않는다(`cacheBusting: none`).'
  );
  out.push('');

  // 3. 화면별 인수 기준
  out.push('## 3. 화면별 인수 기준');
  out.push('');
  if (!desc) {
    out.push('임시 퍼블리싱 파일 — 인수 기준 없음. 기획섹션 디스크립션 내보내기(`--desc`)로 다시 빌드하면 채워진다.');
    out.push('');
  } else {
    for (const page of screens) {
      const entry = desc[page.screenId];
      out.push(`### ${page.screenId}${entry && entry.screen && entry.screen.name ? ` ${entry.screen.name}` : ''} (\`${page.file}\`)`);
      out.push('');
      if (!entry) {
        out.push('디스크립션 내보내기에 이 화면이 없다.');
        out.push('');
        warnings.push(`--desc에 ${page.screenId}(${page.file})가 없어 인수 기준을 만들지 못했다.`);
        continue;
      }
      const info = htmlToLines(entry.screen && entry.screen.info);
      const cases = htmlToLines(entry.cases);
      out.push('화면 정보:');
      out.push(...(info.length ? info.map((l) => (l.startsWith('- ') ? l : `- ${l}`)) : ['- (없음)']));
      out.push('');
      out.push('인터랙션/케이스:');
      out.push(...(cases.length ? cases.map((l) => (l.startsWith('- ') ? l : `- ${l}`)) : ['- (없음)']));
      out.push('');
    }
  }

  // 4. DEMO
  const demos = notes.filter((n) => n.kind === 'DEMO');
  out.push('## 4. 데모용 동작 — 반드시 교체');
  out.push('');
  if (demos.length) {
    out.push('| # | 파일 | 줄 | 데모 동작 | 교체 지침 |');
    out.push('|---|---|---|---|---|');
    demos.forEach((n, i) => {
      out.push(`| ${i + 1} | ${cell(n.file)} | ${n.line} | ${cell(n.demo)} | ${cell(n.replace)} |`);
    });
  } else {
    out.push('`DEMO:` 주석이 없다.');
  }
  out.push('');

  // 5. TBD
  const tbds = notes.filter((n) => n.kind === 'TBD');
  out.push('## 5. 운영 데이터 확정 필요 항목');
  out.push('');
  if (tbds.length) {
    out.push('| # | 파일 | 줄 | 확정 필요 항목 |');
    out.push('|---|---|---|---|');
    tbds.forEach((n, i) => out.push(`| ${i + 1} | ${cell(n.file)} | ${n.line} | ${cell(n.text)} |`));
  } else {
    out.push('`TBD:` 주석이 없다.');
  }
  out.push('');

  // 6. 정적 점검
  out.push('## 6. 정적 점검 결과');
  out.push('');
  out.push(`\`pub-verify check --binding\`(빌드용, 바인딩 revision ${binding.revision}) 통과 항목:`);
  out.push('');
  verify.passed.forEach((p) => out.push(`- [x] ${p.label}`));
  out.push('');
  const allWarnings = [...verify.warnings, ...warnings];
  out.push('경고:');
  out.push('');
  out.push(...(allWarnings.length ? allWarnings.map((w) => `- ${w}`) : ['- 없음']));
  out.push('');
  out.push('설명성 텍스트 휴리스틱(§4-8)은 이 빌드에서 검사하지 않는다 — 사람이 확인한다.');
  out.push('');

  // 7. 체크포인트(계약 §3-4-5) — 관문을 거친 빌드에만
  const ck = ctx.checkpoint;
  if (ck) {
    out.push('## 7. 체크포인트');
    out.push('');
    out.push(`- 체크포인트: \`${ck.id}\`(빌드 전) — 이 빌드의 입력은 체크포인트 스냅숏과 같다(시작·공개 직전 대조).`);
    out.push(`- 확인 종류별 건수: ${ck.countsLabel}`);
    // 빌드 ID — 예외 승인이 있는 빌드만. 장부의 승인 기록과 같은 값이며, 조회·doctor가 이 인계본이 그 승인으로 발행됐는지 대조한다(계약 §3-4-5 "빌드")
    if (ctx.buildId) out.push(`- 빌드 ID: \`${ctx.buildId}\` (예외 승인 기록과 같은 값 — 장부의 승인 기록이 이 인계본의 것인지 대조한다)`);
    out.push('- 자동 검증은 구성물의 존재·형식·변경 여부까지다. 기획적 완성도는 증명하지 못한다 — 완료 선언은 작업자 책임.');
    out.push('');
    const ob = ck.obligations;
    const accepted = ctx.acceptedUnverified || [];
    if (!ob) {
      // 장부 정보가 없는 체크포인트 요약(이전 형식) — 체크포인트 항목만 적는다
      if (ck.manual.length) {
        out.push('수동 확인 항목:');
        out.push('');
        ck.manual.forEach((m) => out.push(`- ${m.id} "${m.text}" — 확인자 ${m.by}, ${m.at}${m.evidence ? `, 증거: ${m.evidence}` : ''}`));
        out.push('');
      }
    } else {
      // 확인 의무 장부(계약 §3-4-5, 2026-10-08): 이 버전 시점의 의무 전체 상태
      const stateLabel = { started: '시작됨', unknown: '확인 상태 불명', missing: '없음(확인 상태 불명)', lost: '유실', damaged: '장부 손상', pending: '판정 보류(끊긴 쓰기)' }[ob.state] || ob.state;
      out.push(`확인 의무(퍼블 종류 ${ob.channel || '?'} 장부 — ${stateLabel}${ob.problem ? `: ${ob.problem}` : ''}):`);
      out.push('');
      // 장부 복원·재조사 이력(계약 §3-4-5 "장부의 무결성과 복구")
      const restores = ob.restores || [];
      if (restores.length) {
        out.push(`- 장부 복원 ${restores.length}건:`);
        restores.forEach((x) => out.push(`  - ${x.at} — 복원자 ${x.by}, 사유: ${x.evidence} (손상: ${x.problem}${x.damaged && x.damaged.seal ? `, 되돌린 장부 봉인 ${x.damaged.seal}` : ''})`));
      }
      if (ob.resurvey && ob.resurvey.started) {
        out.push(`- 유실 뒤 재조사: ${ob.resurvey.startedAt} 시작, 처리 단위 ${ob.resurvey.done}개${ob.resurvey.completedAt ? `, ${ob.resurvey.completedAt} 완료` : `, 남은 단위 ${ob.resurvey.remaining}개`} (재등록한 의무는 열림으로 시작 — 과거 확인은 되살리지 않았다)`);
      }
      // 끊긴 쓰기 결정 이력(계약 §3-4-5 — 판정 보류의 결정: 누가·언제·증거·살린 것·적용하지 않은 것)
      const decisions = ob.decisions || [];
      if (decisions.length) {
        out.push(`- 끊긴 쓰기 결정 ${decisions.length}건:`);
        decisions.forEach((d) => out.push(`  - ${d.at} — ${d.by}, ${d.choice === 'adopt' ? `열림 변경만 살림${(d.applied || []).length ? `(새 의무 ${d.applied.join(', ')})` : ''}` : '의도를 버림'}, 증거: ${d.evidence}${(d.notApplied || []).length ? ` (적용하지 않은 변경 ${d.notApplied.length}건)` : ''}`));
      }
      if (ob.intent) out.push(`- **판정 보류**: 끊긴 쓰기 의도(${ob.intent.action || '?'}, ${ob.intent.at || '?'})가 결정되지 않았다 — ${ob.intent.summary}`);
      if (restores.length || decisions.length || ob.intent || (ob.resurvey && ob.resurvey.started)) out.push('');
      const items = ob.items || [];
      const confirmed = items.filter((i) => i.state === 'confirmed');
      const open = items.filter((i) => i.state === 'open');
      const withdrawn = items.filter((i) => i.state === 'withdrawn');
      const where = (i) => (i.screens && i.screens.length ? ` (${i.screens.join(', ')})` : '');
      out.push(`- 유효한 확인 ${confirmed.length}건${confirmed.length ? ':' : ''}`);
      confirmed.forEach((i) => out.push(`  - ${i.id} "${i.text}"${where(i)} — 확인자 ${i.confirmed.by}, ${i.confirmed.at}${i.confirmed.evidence ? `, 증거: ${i.confirmed.evidence}` : ''}`));
      out.push(`- 이 빌드에만 적용된 예외 승인 ${accepted.length}건${accepted.length ? ':' : ''}${accepted.length ? '' : ''}`);
      accepted.forEach((a) => out.push(`  - ${a.id} "${a.text}" — 승인자 ${a.by}, ${a.at} (의무는 열린 채로 남는다 — 다음 빌드는 다시 확인하거나 승인해야 한다)`));
      const left = open.filter((i) => !accepted.some((a) => a.id === i.id));
      out.push(`- 열림 ${open.length}건(재개방 ${open.filter((i) => i.reopened).length}건)${open.length ? ':' : ''}`);
      open.forEach((i) => out.push(`  - ${i.id} "${i.text}"${where(i)}${i.reopened ? ` — 재개방(확인 뒤 바뀐 대상: ${(i.changed || []).join(', ')})` : ''}${accepted.some((a) => a.id === i.id) ? ' — 이 빌드 예외 승인' : ''}`));
      out.push(`- 철회 ${withdrawn.length}건${withdrawn.length ? ':' : ''}`);
      withdrawn.forEach((i) => out.push(`  - ${i.id} "${i.text}"${where(i)} — 철회 ${i.withdrawn.by}, ${i.withdrawn.at}, 사유: ${i.withdrawn.reason}`));
      out.push('');
      if (left.length && ctx.draft) {
        out.push('미검증 항목(임시 퍼블리싱 파일·미리보기용 — 최종 인계 전에 확인 필요):');
        out.push('');
        left.forEach((u) => out.push(`- ${u.id} "${u.text}"`));
        out.push('');
      }
    }
    // 반영 항목(계약 §4-12, 2026-10-12 · 2026-10-23 재정의): 이 퍼블 종류가 대상인 항목 — 반영됨(해결 내용·근거·확인자·확인 대상), 이 버전 범위 제외(승인자·사유·버전),
    // 철회(사유), 열린 항목. 같은 댓글의 다른 대상(기획서·다른 종류) 상태는 참고로만 적는다(이 종류의 발행을 막지 않는다).
    const rv = ck.reflections;
    if (rv && rv.items && rv.items.length) {
      const items = rv.items;
      // 두 위치(§4-12 대상별 앵커 화면): 원 댓글 위치와 대상 화면이 다르면 둘 다 적는다("원 댓글: Front SVC-WB-01-00 → 대상: Admin SVC-BO-01-00")
      const q = (i) => `${i.id} ${i.queueItemId}(댓글 ${i.commentId} · ${i.targetLabel || i.section} · ${i.crossKind && i.location ? i.location : `${i.anchor.screenId}${i.anchor.markerId ? ` 마커 ${i.anchor.markerId}` : ''}`})`;
      const resolved = items.filter((i) => i.state === 'resolved');
      const deferred = items.filter((i) => i.deferredFor && i.state !== 'resolved' && i.state !== 'withdrawn');
      const withdrawn = items.filter((i) => i.state === 'withdrawn');
      const open = items.filter((i) => !['resolved', 'withdrawn'].includes(i.state) && !i.deferredFor);
      out.push(`반영 항목(${PUB_KIND_LABEL[ob && ob.channel] || (ob && ob.channel) || '?'} 퍼블 대상 — 플랫폼에서 반영으로 결정한 댓글이 요구한 수정):`);
      out.push('');
      out.push(`- 반영됨 ${resolved.length}건${resolved.length ? ':' : ''}`);
      // 닫힌 결과는 이후 내보내기마다 다시 싣는다(계약 §4-12 2026-10-28) — 처음 담은 버전은 그대로 적고 "다시 실음"을 덧붙인다
      const again = (i) => (i.firstFinal ? ` · 처음 들어간 최종 버전 ${i.firstFinal.version}${String(i.firstFinal.version) !== String(ctx.version) ? ' · 이번 내보내기에 다시 실음' : ''}` : '');
      resolved.forEach((i) => out.push(`  - ${q(i)} — 해결: ${i.resolved.resolution} · 근거: ${i.resolved.evidence} · 확인자 ${i.resolved.by}, ${i.resolved.at} · 확인 대상: ${(i.resolved.targets || []).join(', ')}${again(i)}`));
      out.push(`- 이 버전 범위 제외 ${deferred.length}건${deferred.length ? ':' : ''}`);
      deferred.forEach((i) => out.push(`  - ${q(i)} — 승인자 ${i.deferredFor.by}, ${i.deferredFor.at}, 버전 ${i.deferredFor.version}, 사유: ${i.deferredFor.reason} (항목은 열린 채 남는다 — 다음 버전 최종 빌드는 다시 막힌다)`));
      out.push(`- 철회 ${withdrawn.length}건${withdrawn.length ? ':' : ''}`);
      withdrawn.forEach((i) => out.push(`  - ${q(i)} — 철회 ${i.withdrawn.by}, ${i.withdrawn.at}, 사유: ${i.withdrawn.reason}${again(i)}`));
      out.push(`- 열림 ${open.length}건${open.length ? ':' : ''}`);
      open.forEach((i) => out.push(`  - ${q(i)} — ${i.label}${i.changed ? `(확인 대상 변경: ${i.changed.join(', ')})` : ''}`));
      if (rv.pairs && rv.pairs.length) {
        out.push(`- 같은 댓글의 대상별 상태(참고 — 다른 대상의 미처리는 이 종류의 발행을 막지 않는다) ${rv.pairs.length}묶음:`);
        rv.pairs.forEach((p) => out.push(`  - 댓글 ${p.commentId}: ${p.members.map((m) => (m.display ? m.display : `${m.id} ${TARGET_LABEL[m.target] || m.target} ${m.label}${m.deferred ? `(버전 ${m.deferred} 범위 제외)` : ''}`)).join(' / ')} — ${p.closed ? '모든 대상 닫힘' : p.members.some((m) => m.display) ? '일부 대상 열림·화면 미정(화면을 정해 채울 때까지 전체 반영 확인이 아니다)' : '일부 대상 열림'}`));
      }
      out.push('');
    }
    // 처리 결과 고정 구간(브리프 platform-review-loop-v2 C-8): 최종 내보내기마다 봉투 하나(결과가 없어도 items: []). 플랫폼은 경계 주석으로만 찾는다(문장을 검색하지 않는다).
    if (!ctx.draft) out.push(...resultsBlock(resultsEnvelopeOf(ctx, rv)));
  }

  return { text: out.join('\n'), warnings };
}

const RESULTS_BEGIN = '<!-- ls:results-begin -->';
const RESULTS_END = '<!-- ls:results-end -->';
/** 처리 결과 봉투(형식 living-review-results v1) — 항목은 장부(buildView.results)에서, 버전·빌드 ID는 이 빌드의 값. */
function resultsEnvelopeOf(ctx, rv) {
  const items = ((rv && rv.results) || []).map((i) => ({ ...i, version: i.result === 'deferred' ? i.version : ctx.version, buildId: ctx.buildId || null }));
  return { format: 'living-review-results', formatVersion: 1, project: (rv && rv.project) || null, document: ctx.channel, version: ctx.version, buildId: ctx.buildId || null, generatedAt: ctx.builtAt, items };
}
/** 고정 구간 줄들: 경계 주석 사이에 JSON 한 덩이. `<`는 \u003c로 적어 본문 문구가 경계를 흉내 내지 못하게 한다. */
function resultsBlock(env) {
  return [
    `처리 결과(플랫폼이 읽는 고정 구간 — 형식 ${env.format} v${env.formatVersion}, ${env.items.length}건 · 손으로 고치지 않는다):`,
    '',
    RESULTS_BEGIN,
    JSON.stringify(env, null, 2).replace(/</g, '\\u003c'),
    RESULTS_END,
    ''
  ];
}
/** HANDOFF 본문에서 처리 결과 봉투를 읽는다(경계로만). 없으면 null, 형식이 깨졌으면 { error }. */
function readResultsBlock(text) {
  const a = String(text).indexOf(RESULTS_BEGIN);
  if (a === -1) return null;
  const b = String(text).indexOf(RESULTS_END, a);
  if (b === -1) return { error: '처리 결과 구간의 끝 표시가 없다' };
  try {
    return { envelope: JSON.parse(String(text).slice(a + RESULTS_BEGIN.length, b)) };
  } catch (err) {
    return { error: `처리 결과 구간이 JSON이 아니다(${err.message})` };
  }
}

function screenName(desc, screenId) {
  const entry = desc && desc[screenId];
  return entry && entry.screen && entry.screen.name ? entry.screen.name : '';
}

/**
 * 변경 내역(§4-8 출력 4 "사람이 읽는 형식", 2026-11-17 `pub-changelog-readable`). `--prev`가 없으면 "최초 버전".
 * 사람이 읽는 문서다 — 기획자·리뷰어·개발자가 어디의 무엇이 바뀌었는지 보고 반영하도록. 도구의 매핑 기록(바인딩 발급·삭제, 기록 번호)은 적지 않는다.
 *   "바뀐 내용": 이번 버전 `CHG` 문장(글자가 같으면 화면을 묶어 한 줄 — 반영 번호는 끝 괄호, 묶는 기준이 아니다) · 새 화면·삭제된 화면 ·
 *               디스크립션 비교의 정책·동작 변경(기록 변경은 적지 않는다) · 설명 없는 수정("설명이 없습니다" — 의미를 지어내지 않는다) · 비교하지 못한 범위 한 줄.
 *   "바뀐 곳": 파일마다 `머리: 경로 바뀐 줄 — 문장`(바뀐 줄은 `line-diff.js` 그대로, 절반 이상이면 "파일 전체") + 안내 두 줄.
 * 파일 비교는 인계본끼리(HANDOFF·CHANGELOG 제외, HTML의 `?v=` 값만 다른 파일은 수정이 아니다).
 * 작성 경고(수정했는데 이번 버전 `CHG` 없음 · `CHG`는 있는데 파일은 그대로)는 변경 내역이 아니라 반환값 `warnings`로 — 빌드 출력 경고(막지 않는다).
 * ctx.pages = [{ file, screenId }](화면 페이지), ctx.names = 디스크립션 screens(화면 이름 — 없으면 ID), ctx.descCompare = 디스크립션 비교 재료.
 * 반환: { text, warnings }.
 */
function renderChangelog(ctx) {
  const { version, channel, prevDir, newDir, descCompare = null } = ctx; // ctx.draft: 검토본이면 true
  const v = String(version).replace(/^v/i, '');
  const out = [`# ${PUB_KIND_LABEL[channel] || channel} v${v} 변경 내역`, ''];
  const warnings = [];
  if (!prevDir) {
    out.push('최초 버전.');
    out.push('');
    return { text: out.join('\n'), warnings };
  }
  const prevHandoff = path.join(prevDir, 'HANDOFF.md');
  const prevMeta = readFrontMatter(prevHandoff);
  out.splice(1, 1, `${prevMeta && prevMeta.version ? `v${prevMeta.version}` : '이전 버전'} 대비${ctx.draft ? ' (검토본)' : ''}`, '');

  const prevFiles = listFiles(prevDir).filter((f) => !DOC_FILES.includes(f));
  const newFiles = listFiles(newDir).filter((f) => !DOC_FILES.includes(f));
  const added = newFiles.filter((f) => !prevFiles.includes(f));
  const removed = prevFiles.filter((f) => !newFiles.includes(f));
  const modified = newFiles.filter((f) => prevFiles.includes(f) && !sameContent(path.join(prevDir, f), path.join(newDir, f)));
  const chg = collectNotes({ dir: newDir, files: newFiles }).filter((n) => n.kind === 'CHG' && n.version === v);
  const sentences = (f) => chg.filter((n) => n.file === f).map(splitRf);
  const stale = newFiles.filter((f) => !added.includes(f) && !modified.includes(f) && sentences(f).length);

  // 화면 페이지 → 화면 이름(모르면 화면 ID). 삭제된 페이지는 이전 HANDOFF의 페이지 표에서 찾는다.
  const prevPages = prevPageTable(prevHandoff);
  const pageScreen = (f) => {
    const p = (ctx.pages || []).find((x) => x.file === f && x.screenId);
    if (p) return { screenId: p.screenId, name: screenName(ctx.names, p.screenId) || p.screenId };
    return null;
  };
  const removedScreen = (f) => prevPages.get(f) || null;
  const kindHead = (f) => (/\.css$/i.test(f) ? '스타일 파일' : /\.(m?js|cjs)$/i.test(f) ? '스크립트 파일' : '파일');
  // 읽는 순서: 화면 페이지는 화면 순서(디스크립션 순서, 없으면 페이지 순서) → 그 밖의 파일은 경로 순
  const screenOrder = [...((descCompare && descCompare.next && descCompare.next.order) || []), ...(ctx.pages || []).map((x) => x.screenId)];
  const rank = (f) => { const s = pageScreen(f) || removedScreen(f); const i = s ? screenOrder.indexOf(s.screenId) : -1; return s ? (i < 0 ? screenOrder.length : i) : Infinity; };
  const byReading = (a, b) => rank(a) - rank(b) || (rank(a) === Infinity ? a.localeCompare(b) : 0) || a.localeCompare(b);
  [added, removed, modified].forEach((list) => list.sort(byReading));

  // ---------- 바뀐 내용 ----------
  const what = [];
  const screenLines = new Set(); // 새 화면·삭제된 화면 — 화면 ID로 한 번만
  const screenLine = (kind, s) => {
    const key = `${kind}:${s.screenId}`;
    if (screenLines.has(key)) return;
    screenLines.add(key);
    what.push(`- ${kind} — ${s.name}`);
  };
  added.forEach((f) => { const s = pageScreen(f); if (s) screenLine('새 화면', s); });
  removed.forEach((f) => { const s = removedScreen(f); if (s) screenLine('삭제된 화면', s); });
  const desc = descChanges(descCompare);
  desc.diffs.forEach((d) => {
    const s = { screenId: d.screenId, name: d.name || d.screenId };
    if (d.added) screenLine('새 화면', s);
    else if (d.removed) screenLine('삭제된 화면', s);
  });
  // CHG 문장 묶기: 글자가 같으면 한 줄, 화면 이름은 앞에(셋까지 + 외 N개 화면), 반영 번호는 끝 괄호
  const groups = new Map();
  [...modified, ...added].sort(byReading).forEach((f) => {
    const s = pageScreen(f);
    sentences(f).forEach((n) => {
      if (!groups.has(n.text)) groups.set(n.text, { screens: [], rfs: [] });
      const g = groups.get(n.text);
      if (s && !g.screens.includes(s.name)) g.screens.push(s.name);
      n.rfs.forEach((rf) => { if (!g.rfs.includes(rf)) g.rfs.push(rf); });
    });
  });
  for (const [text, g] of groups) {
    const who = g.screens.length ? `${g.screens.slice(0, 3).join(', ')}${g.screens.length > 3 ? ` 외 ${g.screens.length - 3}개 화면` : ''} — ` : '';
    what.push(`- ${who}${text}${g.rfs.length ? ` (${g.rfs.join(', ')})` : ''}`);
  }
  desc.diffs.forEach((d) => {
    if (d.added || d.removed) return;
    d.policy.forEach((l) => what.push(`- ${d.name || d.screenId} — 정책·동작: ${l}`));
  });
  modified.forEach((f) => {
    if (sentences(f).length) return;
    const s = pageScreen(f);
    what.push(`- ${s ? s.name : f} — 설명이 없습니다`);
    warnings.push(`설명 없는 수정 — ${f}: 이전 버전과 내용이 바뀌었지만 이번 버전 \`CHG v${v}:\` 주석이 없다. 실제로 바뀐 자리를 확인해 그 바로 앞에 \`CHG v${v}: 바뀐 내용\` 한 줄을 넣고 다시 빌드한다(지금은 변경 내역에 "설명이 없습니다"로 나온다).`);
  });
  added.forEach((f) => { if (!pageScreen(f) && !sentences(f).length) what.push(`- 새 파일 ${f} — 설명이 없습니다`); });
  removed.forEach((f) => { if (!removedScreen(f)) what.push(`- 삭제된 파일 — ${f}`); });
  stale.forEach((f) => warnings.push(`주석 버전 확인 — ${f}: 이번 버전 \`CHG v${v}:\` 주석이 있지만 파일은 이전 버전과 같다. 이번에 고친 것이 아니면 그 주석의 버전을 원래 버전으로 되돌린다(변경 내역에는 넣지 않았다).`));

  out.push('## 바뀐 내용');
  out.push('');
  if (!what.length) out.push('변경 없음.');
  else what.forEach((l) => out.push(l));
  if (desc.notCompared) {
    out.push('');
    out.push(desc.notCompared);
  }
  out.push('');

  // ---------- 바뀐 곳 ----------
  const where = [];
  const join = (f) => sentences(f).map((n) => n.text).join(' · ');
  modified.forEach((f) => {
    const s = pageScreen(f);
    const lines = changedLinesOf(path.join(prevDir, f), path.join(newDir, f));
    where.push(`- ${s ? s.name : kindHead(f)}: ${f}${lines ? ` ${lines}` : ''} — ${join(f) || '설명 없음'}`);
  });
  added.forEach((f) => where.push(`- 추가: ${f}${join(f) ? ` — ${join(f)}` : ''}`));
  removed.forEach((f) => where.push(`- 삭제: ${f}`));
  if (where.length) {
    out.push('## 바뀐 곳');
    out.push('');
    where.forEach((l) => out.push(l));
    out.push('');
    out.push('줄 번호는 이번에 전달한 파일 기준입니다.');
    out.push(`파일 안의 CHG v${v} 주석으로 변경 설명을 찾을 수 있습니다.`);
    out.push('');
  }
  return { text: out.join('\n'), warnings };
}

/** `CHG` 한 줄 → { text(끝의 반영 번호 괄호를 뗀 문장), rfs }. */
function splitRf(n) {
  const m = /\s*\(((?:rf-[^()\s,]+)(?:\s*,\s*rf-[^()\s,]+)*)\)\s*$/.exec(n.text);
  return { text: (m ? n.text.slice(0, m.index) : n.text).trim(), rfs: m ? m[1].split(/\s*,\s*/) : [] };
}

/** 이전 HANDOFF.md의 페이지 표(`| 페이지 | 화면 ID | 화면명 |`) → Map(파일 → { screenId, name }). 없으면 빈 Map. */
function prevPageTable(handoffPath) {
  const map = new Map();
  let text;
  try { text = fs.readFileSync(handoffPath, 'utf8'); } catch { return map; }
  text.split(/\r?\n/).forEach((line) => {
    const m = /^\|\s*([^|]+?\.html?)\s*\|\s*([^|\s]+)\s*\|\s*([^|]*?)\s*\|$/.exec(line);
    if (m && m[1] !== '페이지') map.set(m[1], { screenId: m[2], name: m[3] || m[2] });
  });
  return map;
}

// ---------- 설명(디스크립션) 변경 — 변경 내역 "바뀐 내용"의 정책·동작 변경(§4-8 "빌드 보강"·"사람이 읽는 형식" — 디스크립션은 파일 비교만으로는 보이지 않는다) ----------

/**
 * 디스크립션 내보내기 JSON → { order, screens }(봉투 또는 옛 맵). 읽을 수 없는 모양이면 null.
 */
function normalizeDesc(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (data.screens && typeof data.screens === 'object') return data; // 봉투 { order, screens }
  return { order: Object.keys(data), screens: data }; // 옛 맵 { 화면 ID: {...} } (§4B-3)
}

const norm = (html) => String(html === undefined || html === null ? '' : html).replace(/\s+/g, ' ').trim();
const clip = (text, n = 70) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

/** 한 절(HTML)의 바뀐 줄 요약: 텍스트 줄 단위로 추가·삭제만(전문이 아니다). */
function lineChange(prevHtml, nextHtml) {
  const a = htmlToLines(prevHtml);
  const b = htmlToLines(nextHtml);
  const sa = new Set(a);
  const sb = new Set(b);
  const added = b.filter((l) => !sa.has(l));
  const removed = a.filter((l) => !sb.has(l));
  const parts = [];
  const show = (label, list) => {
    if (!list.length) return;
    parts.push(`${label} ${list.slice(0, 3).map((l) => `"${clip(l)}"`).join(', ')}${list.length > 3 ? ` 외 ${list.length - 3}줄` : ''}`);
  };
  show('추가', added);
  show('삭제', removed);
  return parts.length ? parts.join(' / ') : '줄 순서·서식만 바뀜';
}

/**
 * 화면별 디스크립션 비교. 반환: [{ screenId, name, added, removed, policy: [문장…](정책·동작 변경), record: [문장…](기록 변경) }]
 *   정책·동작: 화면 정보(이름·경로·그룹 포함)·요소 설명(마커 번호별 추가·삭제·제목·설명·상태·오버레이 변경)·정책·인터랙션/케이스
 *   기록: 히스토리
 */
function diffDescriptions(prev, next) {
  const prevOrder = Array.isArray(prev.order) ? prev.order : Object.keys(prev.screens);
  const nextOrder = Array.isArray(next.order) ? next.order : Object.keys(next.screens);
  const ids = [...nextOrder, ...prevOrder.filter((id) => !nextOrder.includes(id))];
  const result = [];
  for (const screenId of ids) {
    const a = prev.screens[screenId];
    const b = next.screens[screenId];
    const name = screenName(next.screens, screenId) || screenName(prev.screens, screenId);
    if (!a && b) {
      result.push({ screenId, name, added: true, removed: false, policy: [], record: [] });
      continue;
    }
    if (a && !b) {
      result.push({ screenId, name, added: false, removed: true, policy: [], record: [] });
      continue;
    }
    const policy = [];
    const record = [];
    const sa = a.screen || {};
    const sb = b.screen || {};
    for (const [key, label] of [['name', '화면 이름'], ['path', '경로'], ['group', '그룹']]) {
      if ((sa[key] || null) !== (sb[key] || null)) policy.push(`${label} 변경: ${sa[key] || '(없음)'} → ${sb[key] || '(없음)'}`);
    }
    // 상태·오버레이 표시명 변경(§4-8 "CHANGELOG 디스크립션 변경", 2026-10-15): 두 사본 모두 `states`·`overlays`가 있을 때만 — 한쪽에 키가 없으면(이전 내보내기) 비교하지 않는다
    for (const [key, label] of [['states', '상태'], ['overlays', '오버레이']]) {
      if (!Array.isArray(a[key]) || !Array.isArray(b[key])) continue;
      const before = new Map(a[key].map((e) => [e.id, e.label || null]));
      for (const e of b[key]) {
        if (before.has(e.id) && before.get(e.id) !== (e.label || null)) policy.push(`${label} 표시명 변경(${e.id}): ${before.get(e.id) || '(없음)'} → ${e.label || '(없음)'}`);
      }
    }
    if (norm(sa.info) !== norm(sb.info)) policy.push(`화면 정보 변경 — ${lineChange(sa.info, sb.info)}`);
    const ma = a.markers || {};
    const mb = b.markers || {};
    const numbers = [...new Set([...Object.keys(mb), ...Object.keys(ma)])].sort((x, y) => Number(x) - Number(y) || String(x).localeCompare(String(y)));
    for (const n of numbers) {
      const x = ma[n];
      const y = mb[n];
      if (!x && y) policy.push(`요소 설명 마커 ${n} 추가${y.title ? ` — "${clip(y.title)}"` : ''}`);
      else if (x && !y) policy.push(`요소 설명 마커 ${n} 삭제${x.title ? ` — "${clip(x.title)}"` : ''}`);
      else if (x && y) {
        const what = [];
        if (norm(x.title) !== norm(y.title)) what.push(`제목 "${clip(x.title || '')}" → "${clip(y.title || '')}"`);
        if (norm(x.body) !== norm(y.body)) what.push(`설명 ${lineChange(x.body, y.body)}`);
        if ((x.state || null) !== (y.state || null)) what.push(`상태 태그 ${x.state || '(없음)'} → ${y.state || '(없음)'}`);
        if ((x.overlay || null) !== (y.overlay || null)) what.push(`오버레이 ${x.overlay || '(없음)'} → ${y.overlay || '(없음)'}`);
        if (what.length) policy.push(`요소 설명 마커 ${n}${y.title ? ` "${clip(y.title)}"` : ''} 변경 — ${what.join('; ')}`);
      }
    }
    if (norm(a.policy) !== norm(b.policy)) policy.push(`정책 변경 — ${lineChange(a.policy, b.policy)}`);
    if (norm(a.cases) !== norm(b.cases)) policy.push(`인터랙션/케이스 변경 — ${lineChange(a.cases, b.cases)}`);
    if (norm(a.history) !== norm(b.history)) record.push(`히스토리 변경 — ${lineChange(a.history, b.history)}`);
    if (policy.length || record.length) result.push({ screenId, name, added: false, removed: false, policy, record });
  }
  return result;
}

/**
 * `descCompare` = { hasDesc, next: 이번 빌드의 디스크립션({order, screens}), prev: { state: 'paired'|'none'|'unpaired', desc, reason } }.
 * 이전 버전의 **옆 사본**이 이전 HANDOFF의 (빌드 ID, 사본 해시)와 짝이 맞을 때(`paired`)만 비교한다.
 * 반환: { diffs(diffDescriptions 결과 — 비교했을 때만), notCompared(비교하지 못했으면 사람 말 한 줄, 아니면 null) }.
 */
function descChanges(descCompare) {
  const c = descCompare || { hasDesc: false };
  if (!c.hasDesc) return { diffs: [], notCompared: '이번 빌드에는 설명 자료가 없어 설명 변경은 비교하지 못했습니다.' };
  const prev = c.prev && c.prev.state === 'paired' ? normalizeDesc(c.prev.desc) : null;
  if (!prev) return { diffs: [], notCompared: '이전 설명 자료가 없어 설명 변경은 비교하지 못했습니다.' };
  return { diffs: diffDescriptions(prev, c.next), notCompared: null };
}
/** 수정 파일의 바뀐 줄(이전 인계본과 줄 단위 비교, 새 인계본 줄 번호 — "바뀐 곳" 표기). 이진 파일(0 바이트가 있는 것)은 줄이 없어 적지 않는다. */
function changedLinesOf(prevFile, newFile) {
  const left = fs.readFileSync(prevFile);
  const right = fs.readFileSync(newFile);
  if (left.includes(0) || right.includes(0)) return null;
  const note = changedLinesNote(left.toString('utf8'), right.toString('utf8'), { html: /\.html?$/i.test(newFile) });
  if (!note) return null;
  // 변경 내역 "바뀐 곳" 표기(2026-11-17): `바뀐 줄: 18, 40(앞에서 삭제)` → `18, 40(앞에서 삭제)줄`, 절반 이상이면 `파일 전체(…)` — 계산은 line-diff.js 그대로
  const most = /^대부분 바뀜\(([^)]*)\)/.exec(note);
  if (most) return `파일 전체(${most[1]} 바뀜)`;
  return `${note.replace(/^바뀐 줄:\s*/, '')}줄`;
}

function sameContent(a, b) {
  const left = fs.readFileSync(a);
  const right = fs.readFileSync(b);
  if (left.equals(right)) return true;
  if (!/\.html?$/i.test(a)) return false;
  return normalizeVersionQuery(left.toString('utf8')) === normalizeVersionQuery(right.toString('utf8'));
}

module.exports = { DOC_FILES, descCopyName, normalizeDesc, diffDescriptions, htmlToLines, renderHandoff, renderChangelog, readFrontMatter, RESULTS_BEGIN, RESULTS_END, resultsEnvelopeOf, resultsBlock, readResultsBlock };
