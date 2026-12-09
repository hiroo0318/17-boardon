'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { GateError } = require('./record');

/**
 * 기획서 내보내기 폴더(브리프 platform-review-loop-v2 C-9 · 계약 §4-8 "기획서 쪽은 ③-2b-2에서 같은 모양"):
 * `living export spec --version <버전> --out <dir> --confirmed-by <이름> [--force]`(관문·프로젝트 잠금 안 — 2026-10-28 이름 정리: `living spec export <html>`은 spec-verify export).
 *   ⓐ 기획서 HTML의 `living-spec-version`이 `<버전>`과 같아야 한다(앞의 v는 무시하고 비교 — 다르면 거부: 버전을 올리고 다시)
 *   ⓑ `spec-verify check`(바인딩·등록 접두어)가 정상이어야 한다
 *   ⓒ `<out>/spec_v{버전}/`에 기획서 HTML **사본**(요소 번호 `ls-e1`과 요소 응답 스크립트를 넣은 리뷰용 사본 — 계약 §4-10·§4-11, 2026-11-18.
 *      번호 속성과 `data-ls-anchor` 스크립트를 걷어내면 원본과 바이트가 같다)과 처리 결과 파일 `spec_results_v{버전}.json`(봉투 living-review-results v1, document "spec")
 *   ⓓ 담은 항목(반영 확인·실제 철회)에 기획서 포함 기록(`includedIn`)을 남긴다.
 *   ⓔ 같은 폴더에 기획서 변경 이력 `CHANGELOG.md`(계약 §4-8 "기획서 변경 이력", 2026-10-29) — 모든 화면 히스토리 표의 행을 버전별로 모은 글자 목록.
 * 같은 버전 재실행은 같은 집합(멱등 — 이 버전에 포함된 항목은 다시 담는다), 같은 폴더가 있으면 `--force`. 담을 항목이 없어도 폴더와 빈 봉투를 만든다(업로드 단위 하나).
 * 흐름 B(퍼블 우선) 기획서는 대상이 아니다(별도 설계).
 */
const bare = (v) => String(v || '').trim().replace(/^v/i, '');
const VERSION_RE = /^v?[0-9A-Za-z][0-9A-Za-z._-]*$/;
const metaOf = (html) => {
  const m = /<meta\s+name="living-spec-version"\s+content="([^"]*)"/.exec(html);
  return m ? m[1] : null;
};

// ---- 기획서 변경 이력(CHANGELOG.md) — 재료는 화면마다의 히스토리 표(`.ls-desc-panel .ls-hist-table`)뿐. 파서는 spec-verify의 것을 그대로 쓴다.
// 버전 읽기·비교는 기획서 뷰어의 히스토리 정렬(template.html historyOrder)과 같은 규칙: 숫자 마디(1.2.3)를 읽고, 못 읽으면 "버전 미표기".
const parseVersion = (x) => { const m = /(\d+(?:\.\d+)*)/.exec(String(x || '')); return m ? m[1].split('.').map(Number) : null; };
const cmpVersion = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i += 1) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d; } return 0; };
const cellText = (n) => (n ? n.text : '').replace(/\s+/g, ' ').trim();

/** 화면 순서(문서 순서)대로 히스토리 행 [{ screenId, name, date, version, content, author }]. 열은 머리(일자·버전·내용·작성자)로 찾고 없으면 그 순서. */
function historyRows(html) {
  const { buildModel } = require(path.join(__dirname, '..', '..', 'spec-verify', 'lib', 'parse'));
  const model = buildModel(html);
  const rows = [];
  for (const article of model.articles) {
    const panel = model.panels.find((p) => p.screenId === article.screenId);
    if (!panel) continue;
    for (const table of panel.node.querySelectorAll('.ls-hist-table')) {
      const heads = table.querySelectorAll('thead tr th, thead tr td').map((c) => cellText(c).replace(/\s+/g, ''));
      const at = (label, i) => (heads.indexOf(label) >= 0 ? heads.indexOf(label) : i);
      const col = { date: at('일자', 0), version: at('버전', 1), content: at('내용', 2), author: at('작성자', 3) };
      const body = table.querySelectorAll('tbody tr').length ? table.querySelectorAll('tbody tr') : table.querySelectorAll('tr').filter((tr) => !tr.querySelector('th'));
      for (const tr of body) {
        const cells = tr.querySelectorAll('td');
        if (!cells.length) continue;
        rows.push({ screenId: article.screenId, name: article.name || '', date: cellText(cells[col.date]), version: cellText(cells[col.version]), content: cellText(cells[col.content]), author: cellText(cells[col.author]) });
      }
    }
  }
  return rows;
}

/** `CHANGELOG.md` 글자(계약 §4-8 2026-10-29): 이번 버전 → 이전 버전(내림차순) → 버전 미표기, 끝에 한계 한 줄. 이번 버전 행이 없으면 안내 한 줄(막지 않는다). */
function specChangelog(html, version) {
  const v = bare(version);
  const line = (r) => `- ${[r.screenId, r.name].filter(Boolean).join(' ')} — ${[r.content || '(내용 없음)', r.date, r.author].filter(Boolean).join(' · ')}`;
  const rows = historyRows(html);
  const current = [];
  const older = new Map(); // 버전 표기(앞 v 뗌) → { parts, rows }
  const unknown = [];
  for (const r of rows) {
    const parts = parseVersion(r.version);
    if (!parts) unknown.push(r);
    else if (bare(r.version) === v) current.push(r);
    else {
      const key = bare(r.version);
      if (!older.has(key)) older.set(key, { parts, rows: [] });
      older.get(key).rows.push(r);
    }
  }
  const out = [`# 기획서 변경 이력 v${v}`, '', `## 이번 버전 v${v}`];
  if (current.length) out.push(...current.map(line));
  else out.push(`이 버전(v${v})으로 적힌 히스토리 행이 없다 — 수정한 화면의 히스토리에 버전을 적었는지 확인.`);
  const groups = [...older.entries()].sort((a, b) => cmpVersion(b[1].parts, a[1].parts) || (a[0] < b[0] ? 1 : -1));
  if (groups.length) {
    out.push('', '## 이전 버전');
    for (const [key, g] of groups) out.push(`### v${key}`, ...g.rows.map(line), '');
    out.pop();
  }
  if (unknown.length) out.push('', '## 버전 미표기', ...unknown.map(line));
  out.push('', '이 목록은 각 화면 히스토리 표에 적힌 행을 모은 것이다. 파일 차이로 빠진 수정을 찾지는 않는다.');
  return { text: out.join('\n') + '\n', current: current.length };
}

function specExport(root, rec, { version, out, by, force = false, expect }) {
  const O = require('./obligations');
  const R = require('./reflections');
  const L = require('./layout');
  const name = O.needName(by, 'export spec');
  if (typeof version !== 'string' || !VERSION_RE.test(version.trim())) throw new GateError('export spec에는 --version <기획서 버전>(기획서 HTML의 living-spec-version과 같은 값)이 필요하다.', 1);
  if (typeof out !== 'string' || !out.trim()) throw new GateError('export spec에는 --out <폴더>(내보내기 폴더를 만들 곳 — 보통 out)가 필요하다.', 1);
  if (rec.flow !== 'A' || !rec.plan) throw new GateError(`export spec 거부 — 기획서 HTML 하나(흐름 A)인 프로젝트에서만 쓴다(이 프로젝트: 흐름 ${rec.flow || '?'}${rec.plan ? '' : ', 기획서 없음'}). 흐름 B 결과를 플랫폼 기획서로 올리는 방식은 별도 설계다.`, 1);
  const specFile = path.join(root, rec.plan);
  if (!fs.existsSync(specFile)) throw new GateError(`export spec 거부 — 기획서 파일이 없다: ${rec.plan}`, 1);
  const html = fs.readFileSync(specFile);
  const meta = metaOf(html.toString('utf8'));
  if (meta === null) throw new GateError('export spec 거부 — 기획서에 <meta name="living-spec-version">이 없다.', 1);
  // 세 자리 규칙(계약 §4A-1, 2026-11-02): 기록에 rules.specVersion이 있는 프로젝트만 — 없는 기존 프로젝트는 지금처럼
  if (rec.rules && rec.rules.specVersion === 'N.N.N') {
    const wrong = [[version, '--version'], [meta, '기획서 meta']].filter(([x]) => !/^\d+\.\d+\.\d+$/.test(bare(x)));
    if (wrong.length) throw new GateError(`export spec 거부 — 기획서 버전은 N.N.N 형식 — 예 1.0.0. 헤더 태그·meta·히스토리 표를 함께 고친다(받은 값: ${wrong.map(([x, l]) => `${l} ${x}`).join(', ')}).`, 1);
  }
  if (bare(meta) !== bare(version)) throw new GateError(`export spec 거부 — 기획서 버전(${meta})이 --version(${version})과 다르다. 기획서의 버전을 올리고(헤더 태그와 meta 함께) 체크포인트를 다시 만든 뒤 내보낸다.`, 1);
  // 문서 검사(체크포인트와 같은 검증기·같은 인자)
  const all = L.allPrefixes(rec);
  const info = require('./snapshot').itemInfo(root, rec, '2');
  const specScope = require('./snapshot').specScopePrefixes(root, rec, info);
  const scopeArg = specScope.length ? ['--scope', specScope.join(',')] : [];
  const args = [path.join(__dirname, '..', '..', 'spec-verify', 'bin', 'spec-verify.js'), 'check', specFile, '--binding', path.join(root, rec.binding), ...scopeArg, ...(all.length ? ['--prefixes', all.join(',')] : []), '--quiet', '--expect', String(expect)];
  const chk = spawnSync(process.execPath, args, { encoding: 'utf8' });
  if (chk.status !== 0) {
    let failures = [];
    try {
      failures = (JSON.parse(chk.stdout).failures || []).map((f) => (typeof f === 'string' ? f : f.message || JSON.stringify(f)));
    } catch (_) {
      failures = [(chk.stderr || chk.stdout || '').trim().split('\n').slice(-3).join(' / ')];
    }
    throw new GateError(`export spec 거부 — spec-verify check가 실패했다(종료 ${chk.status}): ${failures.slice(0, 6).join('; ')}`, 1, { failures });
  }
  const r = O.read(root);
  if (r.kind !== 'ok' && r.kind !== 'none') throw new GateError(`export spec 거부 — ${r.problem}`, r.kind === 'lost' ? 1 : 2);
  const v = bare(meta);
  const dir = path.join(path.resolve(out), `spec_v${v}`);
  const resultsName = `spec_results_v${v}.json`;
  if (fs.existsSync(dir) && !force) throw new GateError(`같은 버전의 기획서 내보내기 폴더가 이미 있다: ${dir} — 교체하려면 --force`, 1);
  const ledger = r.kind === 'ok' ? O.loadForWrite(root) : null;
  const items = ledger ? R.resultsFor(root, rec, ledger, { document: 'spec', version: meta }) : [];
  const over = R.resultsLimitProblem(items.length);
  if (over) throw new GateError(`export spec 거부 — ${over}`, 1);
  const envelope = ledger ? R.resultsEnvelope(root, ledger, { document: 'spec', version: meta, items }) : { format: R.RESULTS_FORMAT, formatVersion: R.RESULTS_FORMAT_VERSION, project: path.basename(root), document: 'spec', version: meta, buildId: null, generatedAt: new Date().toISOString(), items: [] };
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  // 사본에만 요소 번호(ls-e1)와 요소 응답 스크립트를 넣는다(계약 §4-10 "요소 연결" — 원본·변경 이력·처리 결과·버전 검사는 원본 글자 그대로)
  const numbered = require('../../pub-common/lib/element-number').numberSpec(html.toString('utf8'));
  fs.writeFileSync(path.join(dir, path.basename(specFile)), numbered.html);
  fs.writeFileSync(path.join(dir, resultsName), JSON.stringify(envelope, null, 2) + '\n');
  const changelog = specChangelog(html.toString('utf8'), meta);
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), changelog.text);
  // 기획서 포함 기록(반영 확인·실제 철회만 — 범위 제외는 열린 채 남는다)
  let recorded = [];
  if (ledger) {
    const ids = items.filter((i) => i.result === 'applied' || i.result === 'withdrawn').map((i) => (ledger.reflections || []).find((rf) => rf.queueItemId === i.queueItemId && rf.target === 'spec' && !R.isRedecided(rf) && (i.result === 'applied' ? rf.state === 'resolved' : rf.state === 'withdrawn'))).filter(Boolean).map((rf) => rf.id);
    recorded = R.recordSpecIncluded(root, ledger, { version: meta, ids });
    if (recorded.length) O.save(root, ledger, `spec-export:${meta}`);
  }
  return {
    exportDir: dir,
    files: [path.basename(specFile), resultsName, 'CHANGELOG.md'],
    changelog: { currentRows: changelog.current, ...(changelog.current ? {} : { warning: `이 버전(v${bare(meta)})으로 적힌 히스토리 행이 없다 — 수정한 화면의 히스토리에 버전을 적었는지 확인.` }) },
    version: meta,
    elements: { scheme: 'ls-e1', count: numbered.count },
    results: envelope.items.map((i) => ({ queueItemId: i.queueItemId, result: i.result })),
    included: recorded,
    by: name,
    note: envelope.items.length
      ? `플랫폼 기획서 올리기에는 이 폴더(${path.basename(dir)}/) 하나를 고른다 — 처리 결과 ${envelope.items.length}건이 원 댓글에 연결된다.`
      : `처리 결과가 없다(댓글 상태는 바뀌지 않는다). 플랫폼 기획서 올리기에는 이 폴더(${path.basename(dir)}/) 하나를 고른다.`
  };
}

module.exports = { specExport, specChangelog, bare };
