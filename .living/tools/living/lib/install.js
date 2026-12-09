'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const record = require('./record');
const lock = require('./lock');
const testpoint = require('./testpoint');
const { HARNESS_VERSION } = require('./version');

const { GateError } = record;

/**
 * 초기화·재실행·업그레이드·채널 추가(계약 §3-4-1·§3-4-2·§3-4-4 "설치 진입·첫 설치·복구"·§3-4-6).
 *
 * 설치 항목(item)은 예정 경로·종류·소유 분류·**예정 내용 해시**를 갖고, 쓰기 전에 기록(설치 의도)에 먼저 적힌다.
 *   종류: tree(폴더 — 임시 폴더에 다 쓴 뒤 rename) · file(임시 파일 + rename) · block(문서의 하네스 관리 구간) ·
 *         user(사용자 소유 문서 — 없을 때만 만든다) · dir(빈 폴더 자리) · binding(바인딩 초기화 — 설치 중 내부 라이브러리 호출)
 *   소유 분류(§3-4-1): immutable(불변 설치 파일 — 전체 해시 대조) / managed(관리 구간 — 구간만 대조) / user(대조·자동 변경 없음)
 * 재실행 대조: 같으면 이어서(유지), 없으면 만들고, 다르면 **충돌**로 보이며 덮거나 지우지 않는다.
 *
 * 설치 원본은 제품 저장소(이 파일 기준 ../../..)다. 프로젝트 사본(.living/tools/living)에는 스킬·템플릿 원본이 없으므로
 * init·upgrade·channel add는 제품 저장소의 living으로 실행한다. 복구 명령(unlock·init --resume)은 기록의 설치자 실행 파일로.
 */
const REPO = path.resolve(__dirname, '..', '..', '..');
const TOOL_NAMES = ['binding', 'spec-verify', 'desc-verify', 'pub-common', 'pub-verify', 'pub-build', 'sync-diff', 'sync-subst', 'living'];
const SKILLS = [
  { name: 'lv-spec', original: 'living-spec', src: 'skills/living-spec/SKILL.md', assets: [['skills/living-spec/assets', 'assets']] },
  { name: 'lv-publish', original: 'living-publish', src: 'skills/living-publish/SKILL.md', assets: [['skills/living-publish/assets', 'assets']] },
  { name: 'lv-sync', original: 'living-sync', src: 'skills/living-sync/SKILL.md', assets: [] }
];
const PROJECT_BIN = '.living/bin/living';
// 도구별 스킬 폴더(계약 §3-4-2 "등록한 도구", 2026-11-02): `.living/skills`(원본 사본)는 항상, 도구 폴더는 기록의 `agents`에 있는 것만
const AGENT_SKILL_DIR = { claude: '.claude/skills', codex: '.agents/skills' };
const ALL_AGENTS = Object.keys(AGENT_SKILL_DIR);
const SPEC_VERSION_RULE = 'N.N.N';
const AGENT_REQUIRED = '--agent가 필요하다 — 이 세션의 도구를 적는다: Claude Code면 `--agent claude`, Codex면 `--agent codex`. 동료가 다른 도구를 쓰면 설치 뒤 `living agent add`.';
const hasSkillCopies = (root, agent) => {
  try {
    return fs.readdirSync(path.join(root, AGENT_SKILL_DIR[agent])).some((n) => /^lv-/.test(n));
  } catch (_) {
    return false;
  }
};
/** 기록에 `agents`가 없는 기존 프로젝트의 도구: 있는 사본 폴더로 추론한다(폴더를 만들거나 지우지 않는다). */
const inferAgents = (root) => ALL_AGENTS.filter((a) => hasSkillCopies(root, a));
const COMMAND_LINE_RE = /^.*<!-- living:command-path -->.*$/m;
const BLOCK_RE = /<!-- living:start -->[\s\S]*?<!-- living:end -->/;
// `.gitignore`의 하네스 관리 구간(계약 §3-2-1 "작업 폴더 동기화" — 브리프 git-sync-ready): 정책 파일 구간과 같은 방식, 주석 문법만 `#`.
const GITIGNORE_RE = /# living:start[^\n]*\n[\s\S]*?# living:end/;
const blockReOf = (item) => (item && (item.rel === '.gitignore' || item.rel === GITATTR) ? GITIGNORE_RE : BLOCK_RE);
// Windows(브리프 windows-install 2026-11-04): 프로젝트 명령의 Windows 짝 파일·`.gitattributes` 관리 구간·제품이 없을 때의 한 줄
const PROJECT_BIN_CMD = '.living/bin/living.cmd';
const GITATTR = '.gitattributes';
const NOT_INSTALLED = 'Living Plan이 이 PC에 설치되지 않았다 — 공유받은 묶음의 설치를 실행하세요.';
/** 제품 실행기(이 PC에 설치된 제품) — `os.homedir()` 기준(Windows는 %USERPROFILE%). */
const productLauncher = (home = os.homedir()) => path.join(home, '.living', 'product', 'bin', process.platform === 'win32' ? 'living.cmd' : 'living');
/**
 * 프로젝트 통합 명령(macOS·Linux, Windows의 Git Bash도 — 그때는 동봉 `node.exe`): sh와 Node가 함께 읽는 한 파일 — sh로 부르면 이 PC에 설치된 제품의 Node(동봉)로 이 파일을 다시 실행하고,
 * Node로 부르면(Windows 짝 파일·도구 내부·시험) 이 프로젝트의 도구 사본(`../tools/living`)을 실행한다. 제품 폴더의 도구는 실행하지 않는다(프로젝트별 버전 고정).
 */
const projectShim = (version) => [
  '#!/bin/sh',
  `":" //; n="$HOME/.living/product/node/node"; [ -x "$n" ] || n="$n.exe"; if [ ! -x "$n" ]; then echo "${NOT_INSTALLED}" >&2; exit 2; fi; exec "$n" "$0" "$@"`,
  `// Living 통합 명령(프로젝트 고정 사본 — 하네스 ${version}). macOS는 .living/bin/living, Windows는 .living/bin/living.cmd로 부른다(PATH에 기대지 않는다) — 둘 다 이 PC에 설치된 제품의 Node로 이 프로젝트의 도구 사본을 실행한다.`,
  "require('../tools/living/bin/living.js');",
  ''
].join('\n');
/** 프로젝트 통합 명령(Windows 짝 파일, CRLF): 제품의 동봉 Node로 같은 `living` 파일을 실행한다. */
const projectShimCmd = () => [
  '@echo off',
  'setlocal',
  'chcp 65001 >nul',
  'set "LP_NODE=%USERPROFILE%\\.living\\product\\node\\node.exe"',
  'if not exist "%LP_NODE%" goto missing',
  '"%LP_NODE%" "%~dp0living" %*',
  'exit /b %ERRORLEVEL%',
  ':missing',
  `echo ${NOT_INSTALLED} 1>&2`,
  'exit /b 2',
  ''
].join('\r\n');
/**
 * `.gitattributes` 관리 구간: 하네스가 해시로 대조하는 파일의 줄바꿈을 OS와 무관하게 고정한다 — 기본은 변환 없음(`-text`, 바이너리 그대로),
 * 텍스트 확장자는 LF, `.cmd`는 CRLF(Windows 명령 처리기). 해시 계산은 줄바꿈을 무시하지 않는다.
 */
const GITATTR_TEXT = ['js', 'cjs', 'mjs', 'ts', 'json', 'jsonl', 'md', 'markdown', 'yml', 'yaml', 'html', 'htm', 'css', 'svg', 'txt', 'sh', 'map'];
const GITATTR_DIRS = ['.living', '.claude/skills', '.agents/skills', 'binding'];
const GITATTR_BLOCK = [
  '# living:start — Living Plan 하네스 관리 구간(고치지 않는다 — living upgrade가 갱신한다. 구간 밖은 자유)',
  '# 하네스가 해시로 대조하는 파일의 줄바꿈 고정: 기본 변환 없음(바이너리 그대로) · 텍스트 LF · .cmd CRLF',
  ...GITATTR_DIRS.flatMap((d) => [`/${d}/** -text`, ...GITATTR_TEXT.map((x) => `/${d}/**/*.${x} text eol=lf`), `/${d}/**/*.cmd text eol=crlf`]),
  '/.living/bin/living text eol=lf',
  ...['AGENTS.md', 'CLAUDE.md', '.gitignore', GITATTR].map((f) => `/${f} text eol=lf`),
  '# living:end'
].join('\n');
/**
 * 저장소(Git)에 **넣지 않을** 것만 적는다 — 나머지는 전부 저장소에 들어간다(받는 쪽에 없으면 `doctor`가 실패하거나 확인 의무·반영 항목·발행 판정·바인딩이 사라지는 것).
 * 제외 = 이 PC에 묶인 것(작업 등록·토큰·잠금·해제 기록)과 재생성·복구용 임시물(업그레이드 백업·치환 백업·발행 중 임시·백업 폴더).
 * 마지막 두 줄은 방어선이다: 프로젝트 쪽 `.gitignore`의 `node_modules`류 규칙이 설치된 도구 사본의 의존성(`.living/tools/{도구}/node_modules` — 설치 파일의 일부)을 무시하지 않게 한다.
 */
const GITIGNORE_BLOCK = [
  '# living:start — Living Plan 하네스 관리 구간(고치지 않는다 — living upgrade가 갱신한다. 구간 밖은 자유)',
  '# 저장소에 넣는 것: .living/(project.json·obligations*·publish.journal.jsonl·history/·bin/·tools/·skills/), binding/, 등록한 도구의 스킬 폴더, 정책 파일, 기획서·퍼블 폴더, 출력 폴더(out/·dist/ 등)',
  '# 넣지 않는 것: 이 PC에 묶인 것(작업 등록·잠금)과 재생성·복구용 임시물',
  '/.living/active/',
  '/.living/project.lock',
  '/.living/released/',
  '/.living/work-release.log',
  '/.living/backups/',
  '/binding/registry.lock',
  '/.sync-backup/',
  '/.sync-work/',
  '**/.tmp-*',
  '**/.bak-*',
  '**/.recovered-*',
  '*.tmp-*',
  '.DS_Store',
  '!/.living/tools/',
  '!/.living/tools/**/node_modules/',
  '# living:end'
].join('\n');
const INIT_ASSETS = path.join(REPO, 'skills', 'living-init', 'assets');

const sha = (v) => `sha256:${crypto.createHash('sha256').update(v).digest('hex')}`;
const today = () => new Date().toISOString().slice(0, 10);
const installerPath = () => path.join(REPO, 'tools', 'living', 'bin', 'living.js');

function assertProductSource() {
  if (!fs.existsSync(path.join(REPO, 'skills', 'living-init', 'assets')) || !fs.existsSync(path.join(REPO, 'skills', 'living-spec', 'SKILL.md'))) {
    throw new GateError(`작업 환경 만들기·업데이트는 설치된 제품(~/.living/product)의 living으로 실행한다 — 이 실행 파일(${installerPath()}) 옆에 스킬·템플릿 원본이 없다(프로젝트 사본일 수 있다).`, 2);
  }
}

// ---------------------------------------------------------------- 항목 내용·해시

/**
 * 실행 권한 표시: Windows 파일 시스템에는 실행 비트가 없어(그리고 Git이 넘겨줄 때도 잃는다) 이 OS에서 읽은 실행 표시는 대조에 쓸 수 없다(windows-install 사람 확인 ①).
 * 그래서 의도 기록에는 실행 표시를 뺀 두 번째 대조값 `hashLoose`를 함께 두고, 실행 표시를 읽을 수 없는 곳(Windows)에서는 그 값으로 대조한다.
 * 해시 형식(entriesHash)은 바꾸지 않는다 — 기존 기록은 그대로 유효하다. LIVING_TEST_NO_EXEC=1은 macOS 시험에서 Windows를 흉내 낸다.
 */
const EXEC_TRACKED = process.platform !== 'win32' && !process.env.LIVING_TEST_NO_EXEC;
const execOf = (st) => EXEC_TRACKED && !!(st.mode & 0o111);

/** 폴더 내용 목록: [{rel, sha, exec}] — 파일은 내용 해시, 빈 폴더는 'dir'. 링크는 따라가지 않고 'link:'로 표시(관리 영역 링크 금지). */
function diskEntries(dir) {
  const out = [];
  const walk = (abs, rel) => {
    const names = fs.readdirSync(abs).sort();
    if (!names.length && rel) out.push({ rel: `${rel}/`, sha: 'dir', exec: false });
    for (const n of names) {
      const a = path.join(abs, n);
      const r = rel ? `${rel}/${n}` : n;
      const st = fs.lstatSync(a);
      if (st.isSymbolicLink()) out.push({ rel: r, sha: `link:${fs.readlinkSync(a)}`, exec: false });
      else if (st.isDirectory()) walk(a, r);
      else out.push({ rel: r, sha: sha(fs.readFileSync(a)), exec: execOf(st) });
    }
  };
  walk(dir, '');
  return out;
}

const entriesHash = (entries) => sha(JSON.stringify(entries.map((e) => [e.rel, e.sha, !!e.exec]).sort((a, b) => (a[0] < b[0] ? -1 : 1))));
/** 실행 표시를 뺀 대조값(위 EXEC_TRACKED 설명). */
const looseHash = (entries) => entriesHash(entries.map((e) => ({ ...e, exec: false })));

/** 원본 폴더를 걸어 설치할 파일 목록(내용은 경로로 가리킨다). skip(rel, name)이 참이면 뺀다. 링크는 따라간 내용으로 복사한다. */
function sourceFiles(srcDir, destPrefix = '', skip = () => false) {
  const out = [];
  const walk = (abs, rel) => {
    for (const n of fs.readdirSync(abs).sort()) {
      const a = path.join(abs, n);
      const r = rel ? `${rel}/${n}` : n;
      if (n === '.DS_Store' || skip(r, n)) continue;
      const st = fs.statSync(a);
      if (st.isDirectory()) walk(a, r);
      else out.push({ rel: destPrefix ? `${destPrefix}/${r}` : r, src: a, exec: execOf(st) });
    }
  };
  walk(srcDir, '');
  return out;
}

function withHashes(files) {
  return files.map((f) => ({ ...f, sha: sha(f.data !== undefined ? f.data : fs.readFileSync(f.src)) }));
}

/** 도구 사본: 도구 폴더(test/·node_modules 제외) + 필수 의존성 node_modules(원본에 있으면 복사 — `.bin` 링크 제외). */
function toolFiles(name) {
  const src = path.join(REPO, 'tools', name);
  const pkg = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8'));
  const files = sourceFiles(src, '', (rel, n) => rel === 'test' || rel === 'node_modules' || n.startsWith('.tmp-'));
  const deps = Object.keys(pkg.dependencies || {});
  let npm = null;
  if (deps.length) {
    const nm = path.join(src, 'node_modules');
    if (fs.existsSync(nm)) files.push(...sourceFiles(nm, 'node_modules', (rel, n) => n === '.bin' || rel === '.package-lock.json'));
    else npm = deps; // 원본에 설치본이 없으면 사본에서 npm install(실패하면 중단)
  }
  return { files: withHashes(files), npm, optional: Object.keys(pkg.optionalDependencies || {}) };
}

/** 스킬 사본: 이름을 lv-*로, 통합 명령 경로 정의 한 줄을 프로젝트 실행 파일로, --expect를 하네스 버전으로. 본문의 `living …` 표기는 바꾸지 않는다. */
function skillFiles(skill, version) {
  let text = fs.readFileSync(path.join(REPO, skill.src), 'utf8');
  if (!COMMAND_LINE_RE.test(text)) throw new GateError(`스킬 원본 ${skill.src}에 통합 명령 경로 정의 줄(<!-- living:command-path -->)이 없다.`, 2);
  text = text
    .replace(/^name:\s*\S+/m, `name: ${skill.name}`)
    .replace(COMMAND_LINE_RE, `- **통합 명령 경로**: 이 문서의 \`living\`은 macOS \`${PROJECT_BIN}\`, Windows \`${PROJECT_BIN_CMD}\`(확장자까지 적어 부른다 — 프로젝트 루트 기준 — PATH에 기대지 않는다; \`--check\`·\`capture --\` 안의 명령도 같은 경로)다. 하네스 ${version} 고정 사본(원본 \`${skill.original}\`). <!-- living:command-path -->`)
    .replace(/--expect 1\.0\b/g, `--expect ${version}`);
  const files = [{ rel: 'SKILL.md', data: Buffer.from(text), exec: false }];
  for (const [from, to] of skill.assets) files.push(...sourceFiles(path.join(REPO, from), to));
  return withHashes(files);
}

function template(name, vars) {
  let t = fs.readFileSync(path.join(INIT_ASSETS, name), 'utf8');
  for (const [k, v] of Object.entries(vars)) t = t.split(`{{${k}}}`).join(v);
  return t;
}

const flowSentence = (flow) =>
  flow === 'B'
    ? '흐름: B(publishing-first) — 퍼블 폴더가 먼저 있고 기획섹션이 식별자·`.desc.md`를 붙인다(원본: `.living/project.json`의 `flow`).'
    : '흐름: A(planning-first) — 기획섹션이 기획서를 먼저 만들고 퍼블리싱섹션이 따른다(원본: `.living/project.json`의 `flow`).';

/** 빈 바인딩(설치 중 내부 호출 결과와 같아야 하는 예정 내용). */
function plannedBinding() {
  const registryLib = require('../../binding/lib/registry');
  return [
    { rel: 'binding.log.jsonl', sha: sha(''), exec: false },
    { rel: 'pending/', sha: 'dir', exec: false },
    { rel: 'registry.json', sha: sha(JSON.stringify(registryLib.emptyRegistry(), null, 2) + '\n'), exec: false }
  ];
}

const kindsOfSettings = (settings) => ['front', 'admin'].filter((k) => settings.publish && settings.publish[k]).map((k) => ({ name: k, dir: settings.publish[k].dir || null, prefixes: settings.publish[k].prefixes || [] }));

// ---------------------------------------------------------------- 설정·계획

/**
 * 요청 설정 정규화(계약 §2-1): { flow, plan, publish: { front?: {dir, prefixes}, admin?: {dir, prefixes} } }.
 * 기획서는 프로젝트 하나(흐름 A 파일 기본 `SB/spec.html`, 흐름 B 폴더 기본 `SB` — 2026-11-02, 기존 기록의 경로는 그대로). 퍼블 종류는 Front·Admin 둘만 — 각각 있을 수도 없을 수도(dir 'none' = 퍼블 폴더 없음).
 * 접두어 → 종류 귀속을 명시한다(종류마다 하나 이상, 겹치지 않게). 종류가 하나도 없으면 기획서 화면 접두어를 둘 곳이 없어 거부한다.
 */
function normalizeSettings(flow, req) {
  if (!['A', 'B'].includes(flow)) throw new GateError(`--flow는 A(planning-first) 또는 B(publishing-first)다 — 받은 값: ${flow}`, 1);
  const kinds = (req && req.kinds) || {};
  const names = Object.keys(kinds);
  const bad = names.filter((n) => !['front', 'admin'].includes(n));
  if (bad.length) throw new GateError(`퍼블 종류는 Front(--front)·Admin(--admin) 둘뿐이다 — 받은 값: ${bad.join(', ')}`, 1);
  if (!names.length) throw new GateError('퍼블 종류를 하나 이상 정한다 — `--front <접두어,…>`·`--admin <접두어,…>`(퍼블 폴더가 아직 없으면 `--front-dir none`). 기획서의 화면 접두어는 Front/Admin 중 하나에 귀속된다.', 1);
  const rel = (v, label) => {
    if (v === undefined || v === null) return undefined;
    if (path.isAbsolute(v) || String(v).split(/[\\/]/).includes('..') || !String(v).trim()) throw new GateError(`${label}는 프로젝트 기준 상대 경로다 — 받은 값: ${v}`, 1);
    return String(v).replace(/[\\/]+$/, '');
  };
  const seen = new Map();
  const publish = {};
  for (const n of ['front', 'admin']) {
    if (!kinds[n]) continue;
    const prefixes = kinds[n].prefixes || [];
    if (!prefixes.length) throw new GateError(`--${n}에 화면 ID 접두어(AA-BB)를 하나 이상 적는다.`, 1);
    const badP = prefixes.filter((p) => !record.PREFIX_RE.test(p));
    if (badP.length) throw new GateError(`화면 ID 접두어 형식(AA-BB)이 아니다: ${badP.join(', ')}`, 1);
    for (const p of prefixes) {
      if (seen.has(p)) throw new GateError(`접두어 ${p}가 ${seen.get(p)}와 ${n}에 둘 다 있다 — 접두어는 한 종류에만 귀속된다.`, 1);
      seen.set(p, n);
    }
    const dirRaw = kinds[n].dir;
    const dir = dirRaw === 'none' ? null : rel(dirRaw, `--${n}-dir`) || n;
    publish[n] = { dir, prefixes };
  }
  const plan = rel(req && req.plan, '--plan') || (flow === 'B' ? 'SB' : 'SB/spec.html');
  if (publish.front && publish.admin && publish.front.dir && publish.front.dir === publish.admin.dir) throw new GateError('Front와 Admin의 퍼블 폴더가 같다 — 종류마다 따로 둔다.', 1);
  return { flow, plan, publish };
}

/**
 * 설치 계획: 항목 목록. 각 항목 { rel, kind, cls, hash, ...내용 }. hash는 예정 내용 해시(block은 구간 내용, user는 생성 내용).
 */
function buildPlan(root, settings, opts = {}) {
  const version = HARNESS_VERSION;
  const items = [];
  for (const t of TOOL_NAMES) {
    const { files, npm, optional } = toolFiles(t);
    items.push({ rel: `.living/tools/${t}`, kind: 'tree', cls: 'immutable', files, npm, optional, hash: entriesHash(files) });
  }
  const shim = projectShim(version);
  items.push({ rel: PROJECT_BIN, kind: 'file', cls: 'immutable', data: shim, exec: true, hash: entriesHash([{ rel: 'living', sha: sha(shim), exec: true }]) });
  const shimCmd = projectShimCmd();
  items.push({ rel: PROJECT_BIN_CMD, kind: 'file', cls: 'immutable', data: shimCmd, exec: false, hash: entriesHash([{ rel: 'living', sha: sha(shimCmd), exec: false }]) });
  for (const s of SKILLS) {
    const files = skillFiles(s, version);
    for (const base of ['.living/skills', ...(opts.agents || ALL_AGENTS).map((a) => AGENT_SKILL_DIR[a])]) items.push({ rel: `${base}/${s.name}`, kind: 'tree', cls: 'immutable', files, hash: entriesHash(files) });
  }
  // 정책 파일(관리 구간) — AGENTS.md가 없으면 기본 층 본문 + 구간, CLAUDE.md가 없으면 구간만
  const livingBlock = template('living-block.md', { VERSION: version }).trim();
  const claudeBlock = template('claude-block.md', { VERSION: version }).trim();
  items.push({ rel: 'AGENTS.md', kind: 'block', cls: 'managed', block: livingBlock, base: template('AGENTS.base.md', {}), hash: sha(livingBlock), baseLayer: true });
  items.push({ rel: 'CLAUDE.md', kind: 'block', cls: 'managed', block: claudeBlock, base: '', hash: sha(claudeBlock) });
  items.push({ rel: '.gitignore', kind: 'block', cls: 'managed', block: GITIGNORE_BLOCK, base: '', hash: sha(GITIGNORE_BLOCK) });
  items.push({ rel: GITATTR, kind: 'block', cls: 'managed', block: GITATTR_BLOCK, base: '', hash: sha(GITATTR_BLOCK) });
  const vars = { DATE: today(), VERSION: version, FLOW_SENTENCE: flowSentence(settings.flow), PURPOSE: opts.purpose || '(확인 필요)', DELIVERABLES: opts.deliverables || '(확인 필요)', PHASE: opts.phase || '(확인 필요)' };
  for (const [rel, name] of [['.codex/PROJECT_CONTEXT.md', 'PROJECT_CONTEXT.md'], ['.codex/DECISIONS.md', 'DECISIONS.md'], ['requirements.md', 'requirements.md']]) {
    const data = template(name, vars);
    items.push({ rel, kind: 'user', cls: 'user', data, hash: sha(data), flowDoc: rel !== '.codex/DECISIONS.md', baseLayer: rel.startsWith('.codex/') });
  }
  // 퍼블 폴더·기획서 폴더는 만들지 않는다(계약 §3-4-6, 2026-11-02) — 등록만 하고 작업을 시작할 때 스킬이 만든다
  items.push({ rel: '.sync-backup', kind: 'dir', cls: 'user', hash: 'dir' });
  items.push({ rel: 'binding', kind: 'binding', cls: 'binding', hash: entriesHash(plannedBinding()) });
  // Git은 빈 폴더를 저장하지 않는다 — 클론한 쪽에 `binding/pending/`이 없으면 바인딩 도구가 "초기화되지 않았다"로 멈춘다(브리프 git-sync-ready 실측).
  // 바인딩 도구는 pending/ 안의 `*.json`만 읽으므로 빈 표식 파일은 영향이 없다. 반드시 binding 항목 뒤에 둔다(binding이 폴더째 rename으로 들어온다).
  items.push({ rel: 'binding/pending/.gitkeep', kind: 'file', cls: 'immutable', data: '', exec: false, hash: entriesHash([{ rel: 'living', sha: sha(''), exec: false }]) });
  for (const i of items) i.hashLoose = i.kind === 'tree' ? looseHash(i.files) : i.kind === 'file' ? looseHash([{ rel: 'living', sha: sha(i.data), exec: false }]) : i.hash;
  return items;
}

/** 항목의 현재 상태: 'same' | 'missing' | 'conflict' | 'kept'(사용자 소유 — 대조하지 않음) | 'add-block'(관리 구간 없음) | 'existing'(기존 바인딩). */
function itemStatus(root, item, intentHash, intentLoose) {
  const abs = path.join(root, item.rel);
  const exists = fs.existsSync(abs) || isLink(abs);
  const want = intentHash || item.hash;
  if (item.kind === 'tree' || item.kind === 'file') {
    if (!exists) return 'missing';
    const entries = item.kind === 'tree' ? (fs.lstatSync(abs).isDirectory() ? diskEntries(abs) : [{ rel: '?', sha: 'not-dir' }]) : [{ rel: path.basename(abs), sha: fs.lstatSync(abs).isFile() ? sha(fs.readFileSync(abs)) : 'not-file', exec: execOf(fs.statSync(abs)) }];
    if (item.kind === 'file') entries[0].rel = 'living';
    if (EXEC_TRACKED) return entriesHash(entries) === want ? 'same' : 'conflict';
    // 실행 표시를 읽을 수 없는 곳(Windows): 실행 표시를 뺀 대조값으로. 그 값이 없는 옛 기록은 표시 포함 해시로(실행 파일이 든 항목은 충돌로 보인다 — 만든 PC에서 upgrade하면 채워진다)
    const loose = intentHash ? intentLoose : item.hashLoose;
    return loose ? (looseHash(entries) === loose ? 'same' : 'conflict') : (entriesHash(entries) === want ? 'same' : 'conflict');
  }
  if (item.kind === 'block') {
    if (!exists) return 'missing';
    const m = blockReOf(item).exec(fs.readFileSync(abs, 'utf8'));
    if (!m) return 'add-block';
    return sha(m[0].trim()) === want ? 'same' : 'conflict';
  }
  if (item.kind === 'user' || item.kind === 'dir') return exists ? 'kept' : 'missing';
  if (item.kind === 'binding') {
    if (!exists) return 'missing';
    if (!fs.lstatSync(abs).isDirectory()) return 'conflict';
    return entriesHash(diskEntries(abs)) === want ? 'same' : 'existing';
  }
  return 'conflict';
}

function isLink(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch (_) {
    return false;
  }
}

// ---------------------------------------------------------------- 쓰기(항목별 — 임시 + rename)

function writeTree(root, item, nonce) {
  const dest = path.join(root, item.rel);
  const tmp = path.join(path.dirname(dest), `.tmp-${path.basename(dest)}-${nonce}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  for (const f of item.files) {
    const to = path.join(tmp, f.rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (f.data !== undefined) fs.writeFileSync(to, f.data);
    else fs.copyFileSync(f.src, to);
    fs.chmodSync(to, f.exec ? 0o755 : 0o644);
  }
  if (item.npm) {
    const r = spawnSync('npm', ['install', '--omit=dev', '--omit=optional', '--no-audit', '--no-fund'], { cwd: tmp, encoding: 'utf8' });
    if (r.status !== 0) throw new GateError(`의존성 설치 실패(${item.rel}: npm install) — 네트워크·npm을 확인한 뒤 \`init --resume\`으로 이어 간다: ${(r.stderr || r.error || '').toString().trim().split('\n').slice(-3).join(' / ')}`, 2);
    fs.rmSync(path.join(tmp, 'node_modules', '.bin'), { recursive: true, force: true }); // 관리 영역 안 링크 금지
  }
  fs.renameSync(tmp, dest);
}

function writeFileAtomic(abs, data, exec) {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmp, data);
  fs.chmodSync(tmp, exec ? 0o755 : 0o644);
  fs.renameSync(tmp, abs);
}

function applyItem(root, item, status, nonce) {
  const abs = path.join(root, item.rel);
  if (item.kind === 'tree' && status === 'missing') writeTree(root, item, nonce);
  else if (item.kind === 'file' && status === 'missing') writeFileAtomic(abs, item.data, item.exec);
  else if (item.kind === 'block' && status === 'missing') writeFileAtomic(abs, `${item.base ? `${item.base.trimEnd()}\n\n` : ''}${item.block}\n`, false);
  else if (item.kind === 'block' && status === 'add-block') {
    const text = fs.readFileSync(abs, 'utf8');
    writeFileAtomic(abs, `${text.trimEnd()}${text.trim() ? '\n\n' : ''}${item.block}\n`, false);
  } else if (item.kind === 'user' && status === 'missing') writeFileAtomic(abs, item.data, false);
  else if (item.kind === 'dir' && status === 'missing') fs.mkdirSync(abs, { recursive: true });
  else if (item.kind === 'binding' && status === 'missing') writeBinding(root, item, nonce);
}

/** 설치 중 내부 호출(계약 §3-4-4): binding init을 같은 프로세스에서 임시 폴더에 부르고 예정 해시와 대조한 뒤 rename. */
function writeBinding(root, item, nonce) {
  const { resolvePaths } = require('../../binding/lib/util');
  const init = require('../../binding/lib/commands/init');
  const tmp = path.join(root, '.living', `.tmp-binding-${nonce}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  init.run(resolvePaths(tmp));
  const got = entriesHash(diskEntries(tmp));
  if (got !== item.hash) throw new GateError(`바인딩 만들기 결과가 예정 해시와 다르다(${got} ≠ ${item.hash}) — 중단.`, 2);
  fs.renameSync(tmp, path.join(root, item.rel));
}

/** 바인딩 읽기 검증(ready 전): 로그 유효성 + 레지스트리가 로그 재생 결과와 같음. */
function verifyBinding(root) {
  const { resolvePaths, ensureInitialized } = require('../../binding/lib/util');
  const logLib = require('../../binding/lib/log');
  const registryLib = require('../../binding/lib/registry');
  const paths = resolvePaths(path.join(root, 'binding'));
  ensureInitialized(paths);
  const { events } = logLib.readLog(paths.logFile);
  const { failures } = logLib.validateEvents(events);
  if (failures.length) throw new GateError(`바인딩 읽기 검증 실패 — 로그가 무효하다: ${failures.slice(0, 5).join(' / ')}`, 2);
  const built = registryLib.build(events);
  const onDisk = registryLib.readRegistry(paths.registryFile);
  if (!onDisk || onDisk.hash !== built.hash || onDisk.revision !== built.revision) throw new GateError('바인딩 읽기 검증 실패 — registry.json이 로그 재생 결과와 다르다.', 2);
  return { revision: built.revision, events: events.length };
}

// ---------------------------------------------------------------- 버전·기록

function componentVersions() {
  const tools = {};
  for (const t of TOOL_NAMES) tools[t] = JSON.parse(fs.readFileSync(path.join(REPO, 'tools', t, 'package.json'), 'utf8')).version;
  const contract = path.join(REPO, 'living-plan-design.md');
  return {
    harness: HARNESS_VERSION,
    tools,
    skills: Object.fromEntries(SKILLS.map((s) => [s.name, { version: HARNESS_VERSION, original: s.original, sha256: sha(fs.readFileSync(path.join(REPO, s.src))) }])),
    templates: { version: HARNESS_VERSION, sha256: entriesHash(withHashes(sourceFiles(INIT_ASSETS))) },
    contract: { sha256: fs.existsSync(contract) ? sha(fs.readFileSync(contract)) : null }
  };
}

function baseSourceInfo() {
  const info = JSON.parse(fs.readFileSync(path.join(INIT_ASSETS, 'base-source.json'), 'utf8'));
  return { source: info.source, checkedAt: info.checkedAt, sha256: info.sha256, copies: ['AGENTS.md(관리 구간 밖 본문)', '.codex/PROJECT_CONTEXT.md', '.codex/DECISIONS.md'] };
}

function intentOf(items) {
  return Object.fromEntries(items.map((i) => [i.rel, { kind: i.kind, cls: i.cls, hash: i.hash, ...(i.hashLoose ? { hashLoose: i.hashLoose } : {}) }]));
}

function newRecord(settings, items, nonce, mode, agents) {
  return {
    schema: record.SCHEMA,
    state: 'installing',
    versions: componentVersions(),
    compat: { expect: [HARNESS_VERSION] },
    flow: settings.flow,
    binding: 'binding',
    plan: settings.plan,
    publish: settings.publish,
    agents,
    rules: { specVersion: SPEC_VERSION_RULE },
    commandPath: PROJECT_BIN,
    base: null,
    install: {
      nonce,
      mode,
      installer: { path: installerPath(), version: HARNESS_VERSION },
      startedAt: new Date().toISOString(),
      settings: settingsOf(settings),
      intent: intentOf(items),
      bindingExisted: false,
      completed: [],
      conflicts: []
    }
  };
}

const settingsOf = (x) => ({ flow: x.flow, plan: x.plan || null, publish: x.publish || {} });
const sameSettings = (a, b) => JSON.stringify(settingsOf(a)) === JSON.stringify(settingsOf(b));
const settingsText = (x) => `흐름 ${x.flow}, 기획서 ${x.plan || '없음'}, 퍼블 종류 ${kindsOfSettings(x).map((k) => `${k.name}[${k.prefixes.join(',')}]${k.dir ? `→${k.dir}` : '(폴더 없음)'}`).join(' ') || '없음'}`;
/** 설정을 다시 부르는 init 인자(복구 안내용). */
const settingsArgs = (x) => [`--flow ${x.flow}`, x.plan ? `--plan ${JSON.stringify(x.plan)}` : null, ...kindsOfSettings(x).map((k) => `--${k.name} ${k.prefixes.join(',')}${k.dir && k.dir !== k.name ? ` --${k.name}-dir ${JSON.stringify(k.dir)}` : !k.dir ? ` --${k.name}-dir none` : ''}`)].filter(Boolean).join(' ');

/** 항목을 차례로 대조·적용하고 결과 요약을 돌려준다. 쓰기 전에 의도가 기록에 있어야 한다(rec.install.intent). */
function runItems(root, rec, items, { onStep, mode } = {}) {
  const results = [];
  const nonce = rec.install.nonce;
  // 이 설치의 이전 시도가 남긴 임시 폴더(설치자 소유) 정리
  for (const dir of ['.living/tools', '.living/skills', '.claude/skills', '.agents/skills', '.living']) {
    const abs = path.join(root, dir);
    if (fs.existsSync(abs)) for (const n of fs.readdirSync(abs)) if (n.startsWith('.tmp-') && n.endsWith(`-${nonce}`)) fs.rmSync(path.join(abs, n), { recursive: true, force: true });
  }
  for (const item of items) {
    const intent = rec.install.intent[item.rel];
    if (!intent || intent.hash !== item.hash) throw new GateError(`설치 의도에 없는 항목이다(${item.rel}) — 쓰기 전에 의도를 기록해야 한다(내부 오류).`, 2);
    if (item.rel === PROJECT_BIN) testpoint.hit('install:before-bin');
    const status = itemStatus(root, item);
    // 설치가 끝난 뒤 binding/은 바인딩 CLI의 것이다 — 재초기화(existing)는 읽기 검증만 하고, 예정 해시 대조는 재개(설치 중)에서만
    if (item.kind === 'binding' && status === 'existing' && !rec.install.bindingExisted && mode !== 'existing') {
      results.push({ rel: item.rel, status: 'conflict', note: '설치가 만든 binding/이 예정 해시와 다르다 — 사람이 확인한다' });
      continue;
    }
    if (status === 'conflict') {
      results.push({ rel: item.rel, status: 'conflict', cls: item.cls, note: item.kind === 'block' ? '하네스 관리 구간이 예정 내용과 다르다(구간 안을 고쳤다) — 자동으로 덮지 않는다' : '설치 파일이 예정 해시와 다르다 — 자동으로 덮거나 지우지 않는다' });
      continue;
    }
    applyItem(root, item, status, nonce);
    results.push({ rel: item.rel, status: status === 'missing' ? 'created' : status === 'add-block' ? 'block-added' : status === 'kept' ? 'kept' : status === 'existing' ? 'existing' : 'same', cls: item.cls });
    if (item.rel === PROJECT_BIN) testpoint.hit('install:after-bin');
    if (item.kind === 'binding') {
      testpoint.hit('install:after-binding');
      testpoint.fail('install:after-binding');
    }
    if (onStep) onStep(item);
  }
  return results;
}

/** 이미 있는 사용자 문서에 덧붙일 흐름 문장(안내만 — 사용자 확인 후 스킬이 덧붙인다). */
function suggestions(root, items, results, flow) {
  const out = [];
  for (const item of items.filter((i) => i.flowDoc)) {
    const r = results.find((x) => x.rel === item.rel);
    if (r && r.status === 'kept') {
      const text = fs.readFileSync(path.join(root, item.rel), 'utf8');
      if (!text.includes(flowSentence(flow))) out.push({ file: item.rel, append: `- ${flowSentence(flow)}`, note: '사용자 소유 문서 — 자동으로 고치지 않았다. 사용자에게 보이고 확인받은 뒤에만 덧붙인다.' });
    }
  }
  return out;
}

function summarize(results) {
  const by = {};
  for (const r of results) (by[r.status] = by[r.status] || []).push(r.rel);
  return by;
}

// ---------------------------------------------------------------- 명령

/** 장부 ensure 결과 → 설치 결과 상태(created·same·lost·damaged). */
function ledgerResult(r) {
  return { created: 'created', kept: 'same', 'created(lost)': 'created(lost — 재조사)', damaged: 'damaged(복원 필요)', pending: 'pending(판정 보류 — resolve-intent로 결정)' }[r] || r;
}

/** `living init <폴더> --preview`: 아무것도 쓰지 않고 항목별 예정 동작을 보인다. */
function preview(root, settings, opts = {}) {
  assertProductSource();
  const rec = readRecordIf(root);
  const items = buildPlan(root, settings, { ...opts, agents: (rec && rec.agents) || opts.agents });
  return {
    ok: true,
    preview: true,
    project: root,
    state: rec ? rec.state : null,
    items: items.map((i) => {
      const st = itemStatus(root, i);
      return { rel: i.rel, cls: i.cls, action: { missing: i.kind === 'block' ? 'create' : 'create', same: 'keep', kept: 'keep(사용자 소유)', 'add-block': 'append-block', conflict: 'conflict', existing: 'keep(기존 바인딩 — 읽기 검증)' }[st] };
    })
  };
}

function readRecordIf(root) {
  const r = record.readRecord(root);
  return r.record || null;
}

function stateOfLivingDir(root) {
  const dir = path.join(root, '.living');
  let st = null;
  try {
    st = fs.lstatSync(dir);
  } catch (_) {
    return { exists: false };
  }
  if (st.isSymbolicLink()) return { exists: true, link: true };
  if (!st.isDirectory()) return { exists: true, notDir: true };
  const r = record.readRecord(root);
  return { exists: true, record: r.record || null, problem: r.problem || null, legacy: !!r.legacy, entries: fs.readdirSync(dir) };
}

const recoveryCommands = (root, rec) => {
  // 기록된 설치기 경로는 설치한 PC의 경로다 — 다른 위치·다른 PC로 옮긴 프로젝트에서는 없을 수 있다. 없으면 지금 실행 중인 설치기(제품 저장소)로 안내한다.
  const recorded = rec && rec.install && rec.install.installer ? rec.install.installer.path : null;
  const bin = recorded && fs.existsSync(recorded) ? recorded : installerPath();
  const v = rec && rec.install && rec.install.installer ? rec.install.installer.version : HARNESS_VERSION;
  // 설치된 제품의 living이면 제품 실행기(동봉 Node — 사용자 PC에 node가 없어도 된다)로 안내한다. 개발 저장소에서 직접 설치한 것은 지금처럼 node로.
  const launcher = productLauncher();
  const run = path.resolve(bin) === path.resolve(path.dirname(path.dirname(launcher)), 'tools', 'living', 'bin', 'living.js') && fs.existsSync(launcher) ? JSON.stringify(launcher) : `node ${JSON.stringify(bin)}`;
  return {
    unlock: `${run} unlock --project ${JSON.stringify(root)} --confirmed-by <이름> --expect ${v}`,
    resume: `${run} init ${JSON.stringify(root)} --resume ${rec && rec.install && rec.install.settings && rec.install.settings.publish ? settingsArgs(rec.install.settings) : '--flow <A|B> --front <접두어,…>'}`
  };
};

/**
 * `living init <폴더> --flow A|B [--plan <기획서>] --front <접두어,…> [--front-dir <폴더|none>] [--admin <접두어,…> [--admin-dir …]]` — 첫 설치(first) 또는
 * 이미 `ready`인 프로젝트의 재초기화(existing). `--resume`이면 resume.
 */
function init(root, settings, opts = {}) {
  assertProductSource();
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new GateError(`프로젝트 폴더가 없다: ${root}`, 1);
  root = fs.realpathSync(root);
  if (opts.resume) return resume(root, settings, opts);
  const st = stateOfLivingDir(root);
  if (!st.exists && !(opts.agents && opts.agents.length)) throw new GateError(AGENT_REQUIRED, 1);
  if (st.exists) {
    if (st.link) throw new GateError(`작업 환경 만들기 거부 — ${path.join(root, '.living')}이 심볼릭 링크다. 링크와 대상은 건드리지 않았다 — 사람이 확인한다.`, 1);
    if (st.notDir) throw new GateError(`작업 환경 만들기 거부 — ${path.join(root, '.living')}이 폴더가 아니다. 건드리지 않았다 — 사람이 확인한다.`, 1);
    if (!st.record && st.legacy) throw new GateError(`작업 환경 만들기 거부 — ${record.LEGACY_HINT}`, 1);
    if (!st.record) {
      throw new GateError(
        `작업 환경 만들기 거부 — 기록 없는 .living/이 이미 있다(항목 ${st.entries.length}개: ${st.entries.slice(0, 8).join(', ') || '비어 있음'}). 자동 재개·잠금 해제 대상이 아니다. ` +
          '원래 설치 프로세스가 끝났는지와 폴더 내용을 사람이 확인한 뒤 .living/을 지우고 작업 환경 만들기를 다시 한다. 아무것도 쓰지 않았다.',
        1
      );
    }
    if (st.record.state === 'installing') {
      const cmds = recoveryCommands(root, st.record);
      throw new GateError(`작업 환경 만들기 거부 — 설치가 끝나지 않았다(installing). 기록의 설치자 실행 파일로 재개한다: ${cmds.resume} (잠금이 남았으면 먼저 ${cmds.unlock})`, 1, { recovery: cmds });
    }
    return reinit(root, settings, opts, st.record);
  }
  // ① mkdir 선점 — 이미 있으면 건드리지 않고 거부(진 쪽은 잠금을 잡지 않고 아무것도 쓰지 않는다)
  testpoint.hit('init:before-mkdir');
  try {
    fs.mkdirSync(path.join(root, '.living'));
  } catch (err) {
    if (err.code === 'EEXIST') throw new GateError('작업 환경 만들기 거부 — 다른 설치가 방금 .living/을 만들었다(동시 첫 설치). 아무것도 쓰지 않았다.', 1);
    throw err;
  }
  testpoint.hit('init:after-mkdir');
  testpoint.fail('init:after-mkdir');
  const items = buildPlan(root, settings, opts);
  const nonce = crypto.randomBytes(8).toString('hex');
  const initial = newRecord(settings, items, nonce, 'first', opts.agents);
  initial.install.bindingExisted = fs.existsSync(path.join(root, 'binding'));
  initial.base = baseSourceInfo();
  return install(root, initial, items, 'first', settings);
}

function install(root, initial, items, mode, settings) {
  let results = null;
  const done = lock.withInstallLock(
    root,
    `init (${mode})`,
    (rec) => {
      testpoint.hit('install:before-write');
      // 확인 의무 장부(계약 §3-4-5): 새 초기화는 빈 장부("시작됨")로 시작한다 — 설치 초입(잠금 안)에 만들고, 재개 때 이미 있으면 그대로
      const ledgerStatus = ledgerResult(require('./obligations').ensure(root, 'started', 'init'));
      results = runItems(root, rec, items);
      results.push({ rel: '.living/obligations.json', status: ledgerStatus, cls: 'state' });
      const bindingCheck = verifyBinding(root);
      const conflicts = results.filter((r) => r.status === 'conflict');
      return require('./obligations').withIntroduced(root, { ...rec, install: { ...rec.install, completedAt: new Date().toISOString(), conflicts, bindingCheck, completed: results.filter((r) => r.status !== 'conflict').map((r) => r.rel) } });
    },
    { mode, initialRecord: initial }
  );
  const conflicts = results.filter((r) => r.status === 'conflict');
  return {
    ok: conflicts.length === 0,
    mode,
    project: root,
    state: done.state,
    nonce: done.record.install.nonce,
    flow: done.record.flow,
    plan: done.record.plan,
    publish: done.record.publish,
    commandPath: PROJECT_BIN,
    summary: summarize(results),
    conflicts,
    appendSuggestions: suggestions(root, items, results, settings.flow),
    next: [
      `${PROJECT_BIN} doctor --project . --expect ${HARNESS_VERSION}`,
      '세션을 새로 열거나 /reload-skills로 프로젝트 스킬(lv-spec·lv-publish·lv-sync)을 불러온 뒤 실제로 호출된 스킬의 위치·버전을 확인한다.'
    ]
  };
}

function resume(root, settings, opts) {
  const st = stateOfLivingDir(root);
  if (!st.exists) throw new GateError('재개 거부 — .living/이 없다. 첫 설치는 --resume 없이 `living init`.', 1);
  if (st.link || st.notDir) throw new GateError('재개 거부 — .living이 링크이거나 폴더가 아니다. 건드리지 않았다.', 1);
  if (!st.record) {
    throw new GateError(
      '재개 거부 — 기록 없는 .living/이다(설치 기록 게시 전에 끝났다). 자동 재개·잠금 해제 대상이 아니다 — 원래 설치 프로세스의 종료와 폴더 내용을 사람이 확인한 뒤 .living/을 지우고 다시 `living init`한다.',
      1
    );
  }
  if (st.record.state !== 'installing') throw new GateError(`재개 거부 — 기록 상태가 ${st.record.state}이다(재개는 installing일 때만). 작업 환경 다시 확인은 --resume 없이 \`living init\`.`, 1);
  const items = buildPlan(root, settings, { ...opts, agents: st.record.agents });
  let results = null;
  const done = lock.withInstallLock(
    root,
    'init (resume)',
    (rec) => {
      // 예정 해시는 설치 의도의 것 — 지금 계획과 다르면(원본이 바뀌었다) 재개하지 않는다
      const changed = items.filter((i) => !rec.install.intent[i.rel] || rec.install.intent[i.rel].hash !== i.hash).map((i) => i.rel);
      if (changed.length) throw new GateError(`재개 거부 — 설치 의도의 예정 해시와 지금 설치 원본이 다르다(${changed.slice(0, 5).join(', ')}). 제품 저장소가 바뀌었으면 기록의 설치자와 같은 원본으로 재개한다.`, 1);
      testpoint.hit('install:before-write');
      // 확인 의무 장부(계약 §3-4-5): 새 초기화는 빈 장부("시작됨")로 시작한다 — 설치 초입(잠금 안)에 만들고, 재개 때 이미 있으면 그대로
      const ledgerStatus = ledgerResult(require('./obligations').ensure(root, 'started', 'init'));
      results = runItems(root, rec, items);
      results.push({ rel: '.living/obligations.json', status: ledgerStatus, cls: 'state' });
      const bindingCheck = verifyBinding(root);
      const conflicts = results.filter((r) => r.status === 'conflict');
      return require('./obligations').withIntroduced(root, { ...rec, install: { ...rec.install, resumedAt: new Date().toISOString(), completedAt: new Date().toISOString(), conflicts, bindingCheck, completed: results.filter((r) => r.status !== 'conflict').map((r) => r.rel) } });
    },
    {
      mode: 'resume',
      accept: (rec) => {
        if (!sameSettings(rec.install.settings, settings)) {
          throw new GateError(`재개 거부 — 요청 설정(${settingsText(settings)})이 설치 의도(${settingsText(rec.install.settings)})와 다르다.`, 1);
        }
      }
    }
  );
  const conflicts = results.filter((r) => r.status === 'conflict');
  return { ok: conflicts.length === 0, mode: 'resume', project: root, state: done.state, nonce: done.record.install.nonce, summary: summarize(results), conflicts, appendSuggestions: suggestions(root, items, results, settings.flow) };
}

/** 재초기화(existing): ready 프로젝트를 다시 대조 — 같으면 유지, 없으면 만들고, 다르면 충돌(덮지 않음). 설정은 기록과 같아야 한다. */
function reinit(root, settings, opts, current) {
  const want = settings || settingsOf(current);
  if (settings && !sameSettings(settings, current)) {
    throw new GateError(`작업 환경 다시 확인 거부 — 요청 설정(${settingsText(settings)})이 기록(${settingsText(current)})과 다르다. 퍼블 종류·접두어 추가는 \`living kind add\`, 흐름·기획서 경로 변경은 범위 밖이다.`, 1);
  }
  if (opts.agents && current.agents && !opts.agents.every((a) => current.agents.includes(a))) throw new GateError(`작업 환경 다시 확인 거부 — 기록의 도구는 ${current.agents.join(', ')}이다. 다른 도구를 더하려면 \`living agent add ${opts.agents[0]}\`.`, 1);
  const items = buildPlan(root, want, { ...opts, agents: current.agents });
  let results = null;
  const done = lock.withInstallLock(
    root,
    'init (existing)',
    (rec) => {
      // 불변 설치 파일·관리 구간은 기록된 예정 해시와 대조한다(설치 원본이 바뀐 것은 upgrade의 일 — 재초기화는 바꾸지 않는다).
      // 없는 항목만 지금 원본으로 만든다(그 해시를 의도에 기록).
      const intent = (rec.install && rec.install.intent) || {};
      const outdated = [];
      const effective = items.map((i) => {
        const recorded = intent[i.rel];
        if (!recorded || i.cls === 'user') return i;
        const st = itemStatus(root, i, recorded.hash, recorded.hashLoose);
        if (st === 'missing') return i;
        if (recorded.hash !== i.hash) outdated.push(i.rel);
        // 실행 표시를 뺀 대조값: 기록에 있으면 그것, 없고 원본과 같은 내용이면 지금 계산한 것(옛 기록 채우기)
        return { ...i, hash: recorded.hash, hashLoose: recorded.hashLoose || (recorded.hash === i.hash ? i.hashLoose : undefined) };
      });
      const next = { ...rec, install: { ...(rec.install || { nonce: crypto.randomBytes(8).toString('hex') }), intent: { ...intent, ...intentOf(effective) } } };
      results = runItems(root, next, effective, { mode: 'existing' });
      // 확인 의무 장부(계약 §3-4-5): 재초기화 때 장부가 없으면 장부 도입 여부로 "불명"(도입 전) 또는 "유실"(도입 뒤 — 재조사) 장부를 만든다
      results.push({ rel: '.living/obligations.json', status: ledgerResult(require('./obligations').ensure(root, 'unknown', 'reinit')), cls: 'state' });
      verifyBinding(root);
      for (const r of results) if (outdated.includes(r.rel)) r.note = `${r.note ? `${r.note} · ` : ''}설치 원본이 기록과 다르다 — \`living upgrade\`로 바꾼다`;
      const conflicts = results.filter((r) => r.status === 'conflict');
      return require('./obligations').withIntroduced(root, { ...next, install: { ...next.install, reinitAt: new Date().toISOString(), conflicts } });
    },
    { mode: 'existing' }
  );
  const conflicts = results.filter((r) => r.status === 'conflict');
  return { ok: conflicts.length === 0, mode: 'existing', project: root, state: done.state, summary: summarize(results), conflicts, appendSuggestions: suggestions(root, items, results, want.flow) };
}

/**
 * `living kind add <front|admin> --prefixes <접두어,…> [--dir <퍼블 폴더|none>] [--preview]`(existing 모드, 계약 §2-1): 퍼블 종류를 더하거나
 * 있는 종류에 접두어를 더한다(접두어 귀속을 명시). **등록만 한다** — 퍼블 폴더 뼈대는 그 종류의 첫 작업 안에서 퍼블 스킬이 만든다(2026-11-02). 사용자 용어는 "퍼블 종류".
 */
function kindAdd(root, name, { prefixes = [], dir } = {}, opts = {}) {
  root = fs.realpathSync(root);
  const current = readRecordIf(root);
  if (!current) throw new GateError('퍼블 종류 추가 거부 — 하네스 기록이 없다(먼저 living init).', 2);
  if (!['front', 'admin'].includes(name)) throw new GateError(`퍼블 종류는 front·admin 둘뿐이다 — 받은 값: ${name}`, 1);
  const was = (current.publish || {})[name] || null;
  const add = prefixes.filter((p) => !(was && was.prefixes.includes(p)));
  if (!add.length && (dir === undefined || (was && (was.dir || 'none') === dir))) throw new GateError(`바꿀 것이 없다 — ${name}에 이미 같은 접두어·폴더가 있다.`, 1);
  if (was && was.dir && dir !== undefined && dir !== was.dir) throw new GateError(`${name}의 퍼블 폴더(${was.dir})는 바꾸지 않는다(폴더 이동은 범위 밖).`, 1);
  const kinds = {};
  for (const k of ['front', 'admin']) {
    const c = (current.publish || {})[k];
    if (c) kinds[k] = { prefixes: c.prefixes.slice(), dir: c.dir || 'none' };
  }
  kinds[name] = { prefixes: [...((was && was.prefixes) || []), ...add], dir: dir !== undefined ? dir : was ? was.dir || 'none' : undefined };
  const settings = normalizeSettings(current.flow, { plan: current.plan, kinds });
  const next = settings.publish[name];
  const plan = { kind: name, prefixes: next.prefixes, added: add, dir: next.dir };
  // 퍼블 폴더의 structure.yml(사용자 소유 — 고치지 않는다)의 screenPrefixes가 기록의 그 종류 접두어와 다르면 안내한다:
  // 공용 바인딩에 접두어가 둘 이상이 되면 산출물 검증(pub-verify)은 그 범위가 있어야 한다(없으면 "--scope 필요"로 멈춘다)
  plan.notes = [];
  for (const k of ['front', 'admin']) {
    const c = settings.publish[k];
    if (!c || !c.dir) continue;
    let text = null;
    try {
      text = fs.readFileSync(path.join(root, c.dir, 'spec', 'structure.yml'), 'utf8');
    } catch (_) {
      continue;
    }
    const m = /^screenPrefixes:\s*\[([^\]]*)\]/m.exec(text);
    const got = m ? m[1].split(',').map((x) => x.trim()).filter(Boolean) : null;
    if (!got || got.slice().sort().join(',') !== c.prefixes.slice().sort().join(',')) {
      plan.notes.push(`${c.dir}/spec/structure.yml의 screenPrefixes가 ${got ? `[${got.join(', ')}]` : '없다'} — 기록의 ${k === 'front' ? 'Front' : 'Admin'} 접두어 [${c.prefixes.join(', ')}]와 같게 \`screenPrefixes: [${c.prefixes.join(', ')}]\`로 적는다(공용 바인딩에 접두어가 둘 이상이면 산출물 검증에 범위가 필요하다 — 사용자 소유 파일이라 고치지 않았다).`);
    }
  }
  if (opts.preview) return { ok: true, preview: true, project: root, ...plan };
  lock.withInstallLock(
    root,
    'kind add',
    (rec) => {
      return { ...rec, publish: settings.publish, install: { ...rec.install, settings: settingsOf({ ...settings }) } };
    },
    { mode: 'existing' }
  );
  return { ok: true, project: root, ...plan };
}

// ---------------------------------------------------------------- agent add

/**
 * `living agent add <claude|codex> --project <폴더> --expect <버전>`(existing 모드, 계약 §3-4-2): 그 도구의 스킬 사본을 만들고 기록에 더한다.
 * 원본은 프로젝트의 `.living/skills/*`(이 프로젝트에 고정된 하네스 버전) — 같은 사본이 있으면 그대로, 다르면 충돌로 보이고 덮지 않는다. 이미 등록된 도구면 같음을 확인만.
 */
function agentAdd(root, agent) {
  root = fs.realpathSync(root);
  const current = readRecordIf(root);
  if (!current) throw new GateError('도구 추가 거부 — 하네스 기록이 없다(먼저 living init).', 2);
  if (!ALL_AGENTS.includes(agent)) throw new GateError(`도구는 claude·codex 중 하나다 — 받은 값: ${agent}`, 1);
  const base = AGENT_SKILL_DIR[agent];
  const copies = SKILLS.map((s) => {
    const from = path.join(root, '.living', 'skills', s.name);
    if (!fs.existsSync(from)) throw new GateError(`도구 추가 거부 — 원본 사본 .living/skills/${s.name}이 없다. \`living doctor\`로 설치 상태를 먼저 확인한다.`, 1);
    const rel = `${base}/${s.name}`;
    const abs = path.join(root, rel);
    const hash = entriesHash(diskEntries(from));
    const exists = fs.existsSync(abs);
    return { name: s.name, rel, abs, from, hash, status: !exists ? 'missing' : entriesHash(diskEntries(abs)) === hash ? 'same' : 'conflict' };
  });
  const already = (current.agents || []).includes(agent);
  const conflicts = copies.filter((c) => c.status === 'conflict').map((c) => ({ rel: c.rel, status: 'conflict', note: '`.living/skills` 원본 사본과 다르다 — 덮지 않았다. 사람이 확인한 뒤 지우거나 되돌리고 다시 한다.' }));
  if (conflicts.length) return { ok: false, project: root, agent, registered: already, agents: current.agents || inferAgents(root), conflicts };
  lock.withInstallLock(
    root,
    'agent add',
    (rec) => {
      const nonce = rec.install.nonce;
      for (const c of copies) {
        if (c.status !== 'missing') continue;
        const tmp = path.join(path.dirname(c.abs), `.tmp-${c.name}-${nonce}`);
        fs.rmSync(tmp, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(tmp), { recursive: true });
        fs.cpSync(c.from, tmp, { recursive: true });
        fs.renameSync(tmp, c.abs);
      }
      const agents = ALL_AGENTS.filter((a) => a === agent || (rec.agents || inferAgents(root)).includes(a));
      return { ...rec, agents, install: { ...rec.install, intent: { ...rec.install.intent, ...Object.fromEntries(copies.map((c) => [c.rel, { kind: 'tree', cls: 'immutable', hash: c.hash, hashLoose: looseHash(diskEntries(c.from)) }])) } } };
    },
    { mode: 'existing' }
  );
  const done = readRecordIf(root);
  return { ok: true, project: root, agent, already, agents: done.agents, created: copies.filter((c) => c.status === 'missing').map((c) => c.rel), same: copies.filter((c) => c.status === 'same').map((c) => c.rel) };
}

// ---------------------------------------------------------------- upgrade

/** 진행 중인 일: pending manifest, 끝나지 않은 치환 실행. */
function pendingWork(root, rec) {
  const out = [];
  const pending = path.join(root, rec.binding, 'pending');
  if (fs.existsSync(pending)) for (const n of fs.readdirSync(pending).filter((x) => x.endsWith('.json'))) out.push(`진행 중 바인딩 작업 ${n.replace(/\.json$/, '')}`);
  const backup = path.join(root, '.sync-backup');
  if (fs.existsSync(backup)) {
    for (const n of fs.readdirSync(backup)) {
      try {
        const plan = JSON.parse(fs.readFileSync(path.join(backup, n, 'plan.json'), 'utf8'));
        if (!['완료', 'restored', 'discarded', 'released'].includes(plan.state)) out.push(`보류·미완 치환 ${n}(${plan.state})`);
      } catch (_) {
        /* plan.json 없는 폴더 */
      }
    }
  }
  return out;
}

/**
 * `living upgrade <폴더> [--preview] [--spec-version-rule]`: 설치 원본(이 제품 저장소)으로 불변 설치 파일·관리 구간을 바꾼다. 명시적 명령만.
 * 진행 중 바인딩 작업·보류 치환·살아 있는 등록(withInstallLock)이 있으면 중단. 바꿀 항목을 백업한 뒤 교체하고, 실패하면 백업에서 복구한다.
 */
function upgrade(root, opts = {}) {
  assertProductSource();
  root = fs.realpathSync(root);
  const rr = record.readRecord(root, { legacy: true });
  const current = rr.record || null;
  if (!current) throw new GateError(`업그레이드 거부 — 하네스 기록이 없다${rr.problem ? `(${rr.problem})` : ''}.`, 2);
  // 이전 구조(채널마다 기획서) 기록이면 전환을 함께 한다(계약 §2-1 "기존 기록 전환")
  const conv = rr.legacy ? require('./convert').plan(root, current, { kindMap: opts.kindMap || {} }) : null;
  const settings = conv ? conv.settings : settingsOf(current);
  // 도구 기록(계약 §3-4-2, 2026-11-02): 없는 기존 프로젝트는 있는 사본 폴더로 추론해 기록한다 — 폴더는 만들거나 지우지 않는다. 경로·폴더·버전 규칙은 건드리지 않는다.
  const inferred = current.agents ? null : inferAgents(root);
  const agents = current.agents || inferred;
  const items = buildPlan(root, settings, { ...opts, agents }).filter((i) => i.cls === 'immutable' || i.cls === 'managed');
  const intent = (current.install && current.install.intent) || {};
  const plan = items.map((i) => {
    const recorded = intent[i.rel] ? intent[i.rel].hash : null;
    const st = itemStatus(root, i, recorded || undefined, intent[i.rel] ? intent[i.rel].hashLoose : undefined);
    const tampered = st === 'conflict';
    // 관리 구간이 없거나(사용자가 지움) `.gitignore`·`.gitkeep`이 없으면 기록과 같아도 다시 만든다(§3-4-1 "구간이 없으면 추가") — 그 밖의 항목은 기록과 같으면 유지
    const restorable = st === 'add-block' || (st === 'missing' && (i.kind === 'block' || i.rel === 'binding/pending/.gitkeep'));
    return { rel: i.rel, cls: i.cls, from: recorded, to: i.hash, action: tampered ? 'conflict(설치 파일이 기록과 다르다 — 사람이 확인)' : recorded === i.hash && !restorable ? 'keep' : 'replace' };
  });
  const busy = pendingWork(root, current);
  // 확인 의무 장부: 없으면 업그레이드가 "확인 상태 불명" 장부를 만든다(장부 없는 기존 프로젝트 = 확인 0건이 아니라 불명, 계약 §3-4-5).
  // 장부 도입 뒤 장부·쓰기 기록이 사라졌으면 "유실" 장부(재조사), 쓰기 기록으로 복원할 수 있으면(장부 손상) 만들지 않는다
  const ledgerExists = fs.existsSync(path.join(root, '.living', 'obligations.json'));
  const ledgerKind = ledgerExists ? null : require('./obligations').read(root).kind;
  plan.push({
    rel: '.living/obligations.json',
    cls: 'state',
    from: null,
    to: null,
    action: ledgerExists ? 'keep' : ledgerKind === 'damaged' ? 'keep(장부 손상 — `living obligations restore`로 복원)' : ledgerKind === 'pending' ? 'keep(판정 보류 — 의무가 든 끊긴 첫 쓰기 의도 — `living obligations resolve-intent`로 결정)' : ledgerKind === 'lost' ? 'create(유실 — `living obligations resurvey`로 화면마다 재조사)' : 'create(확인 상태 불명 — `living obligations start`로 해소)'
  });
  if (conv) busy.push(...conv.blockedBy);
  const conversion = conv ? { from: '이전 구조(채널마다 기획서 — 기록 형식 1)', to: { flow: conv.settings.flow, plan: conv.settings.plan, publish: conv.settings.publish }, carry: conv.carry, notes: conv.notes, renames: conv.renames, needs: '--confirmed-by <이름> --evidence "<메모>"(새 장부 기준선 — obligations start와 같은 절차)' } : null;
  const preview = { project: root, from: current.versions.harness, to: HARNESS_VERSION, ...(conversion ? { conversion } : {}), agents, ...(inferred ? { agentsInferred: true } : {}), ...(opts.specVersionRule ? { rules: { ...(current.rules || {}), specVersion: SPEC_VERSION_RULE } } : {}), items: plan, blockedBy: busy };
  if (opts.preview) return { ok: true, preview: true, ...preview };
  if (busy.length) throw new GateError(`업그레이드 중단 — ${conv ? '구조 전환 전 조건이 맞지 않거나 ' : ''}진행 중인 일이 있다: ${busy.join('; ')}. 끝내거나 정리한 뒤 다시 한다.`, 1, { blockedBy: busy });
  if (conv) {
    const O = require('./obligations');
    O.needName(opts.confirmedBy, 'upgrade(구조 전환)');
    if (typeof opts.evidence !== 'string' || !opts.evidence.trim()) throw new GateError('구조 전환에는 --evidence "<메모>"가 필요하다(새 장부 기준선 — 지금 확인 상태를 무엇으로 판단했는가).', 1);
    verifyBinding(root); // 새 기준선 전 점검(바인딩 읽기 검증) — 실패하면 아무것도 쓰지 않는다
  }
  const conflicts = plan.filter((p) => p.action.startsWith('conflict'));
  if (conflicts.length) throw new GateError(`업그레이드 중단 — 설치 파일이 기록과 다르다(손으로 고쳤다): ${conflicts.map((c) => c.rel).join(', ')}. 사람이 확인한 뒤 되돌리고 다시 한다.`, 1, { conflicts });
  const replace = items.filter((i) => plan.find((p) => p.rel === i.rel).action === 'replace');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(root, '.living', 'backups', `upgrade-${stamp}`);
  let outcome = null;
  let ledgerOutcome = null;
  lock.withInstallLock(
    root,
    'upgrade',
    (rec0) => {
      let rec = rec0;
      let converted = null;
      // 구조 전환은 설치 파일 교체가 끝난 뒤에 한다(교체가 실패해 되돌리면 옛 기록 그대로 남는다). 전환할 때는 장부를 전환이 새로 시작한다.
      if (!conv) ledgerOutcome = require('./obligations').ensure(root, 'unknown', 'upgrade');
      fs.mkdirSync(backupDir, { recursive: true });
      fs.writeFileSync(path.join(backupDir, 'project.json'), JSON.stringify({ ...rec, state: 'ready' }, null, 2));
      const saved = [];
      for (const i of replace) {
        const abs = path.join(root, i.rel);
        if (!fs.existsSync(abs)) continue;
        const to = path.join(backupDir, 'files', i.rel);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.cpSync(abs, to, { recursive: true });
        saved.push(i.rel);
      }
      try {
        for (const i of replace) {
          const abs = path.join(root, i.rel);
          if (i.kind === 'block') {
            const text = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
            const re = blockReOf(i);
            writeFileAtomic(abs, re.test(text) ? text.replace(re, () => i.block) : `${text.trimEnd()}${text.trim() ? '\n\n' : ''}${i.block}\n`, false);
          } else {
            fs.rmSync(abs, { recursive: true, force: true });
            applyItem(root, i, 'missing', rec.install.nonce);
          }
          testpoint.fail('upgrade:after-item');
        }
      } catch (err) {
        // 복구: 바꾼 항목을 지우고 백업을 되돌린다 — 기록은 이전 버전 그대로 ready
        for (const i of replace) {
          const abs = path.join(root, i.rel);
          const from = path.join(backupDir, 'files', i.rel);
          if (saved.includes(i.rel)) {
            fs.rmSync(abs, { recursive: true, force: true });
            fs.cpSync(from, abs, { recursive: true });
          }
        }
        outcome = { ok: false, restored: true, error: err.message, backup: backupDir };
        return require('./obligations').withIntroduced(root, rec);
      }
      if (conv) {
        converted = require('./convert').apply(root, rec0, conv, { by: opts.confirmedBy.trim(), evidence: opts.evidence.trim() });
        rec = converted.record;
        ledgerOutcome = 'created(전환 — 새 기준선)';
      }
      outcome = { ok: true, backup: backupDir, replaced: replace.map((i) => i.rel), agents, ...(inferred ? { agentsInferred: true } : {}), ...(converted ? { conversion: converted.report } : {}), note: '도구를 갱신했다 — 갱신 전에 만든 체크포인트로는 빌드가 거부될 수 있다(내보내기 형식이 바뀐 경우, 파일 동일성 대조). 새 작업(`work start`)에서 체크포인트를 다시 만든다. 열린 작업 등록이 있으면 upgrade는 거부하므로 먼저 `work end`로 끝낸다.', obligations: ledgerOutcome === 'created' ? 'created(unknown)' : ledgerOutcome };
      const unregistered = ALL_AGENTS.filter((a) => !agents.includes(a)).map((a) => `${AGENT_SKILL_DIR[a]}/`);
      // 유지한 항목에도 실행 표시를 뺀 대조값을 채운다(옛 기록 — 원본과 같은 내용일 때만): 이 프로젝트를 Windows로 넘겨도 대조된다
      const filled = Object.fromEntries(items.filter((i) => i.hashLoose && rec.install.intent[i.rel] && rec.install.intent[i.rel].hash === i.hash && !rec.install.intent[i.rel].hashLoose).map((i) => [i.rel, { ...rec.install.intent[i.rel], hashLoose: i.hashLoose }]));
      const keptIntent = Object.fromEntries(Object.entries({ ...rec.install.intent, ...filled, ...intentOf(replace) }).filter(([rel]) => !unregistered.some((p) => rel.startsWith(p))));
      return require('./obligations').withIntroduced(root, { ...rec, agents, ...(opts.specVersionRule ? { rules: { ...(rec.rules || {}), specVersion: SPEC_VERSION_RULE } } : {}), versions: componentVersions(), compat: { expect: [...new Set([...rec.compat.expect, HARNESS_VERSION])] }, install: { ...rec.install, intent: keptIntent, upgradedAt: new Date().toISOString() } });
    },
    { mode: 'existing', legacy: !!conv }
  );
  return { ...outcome, project: root, preview };
}

// ---------------------------------------------------------------- 점검(doctor 확장)

const HOME_SKILL_DIRS = ['.claude/skills', '.agents/skills', '.codex/skills'];

/** 설치 점검: 설치 파일·관리 구간·스킬 사본·검증기 동작·동명 스킬·기본 층 원본 대조·복구 명령. */
function installChecks(root, rec) {
  const out = { problems: [], notes: [] };
  if (rec.state === 'installing') {
    const cmds = recoveryCommands(root, rec);
    out.recovery = cmds;
    out.problems.push(`설치가 끝나지 않았다(installing) — 기록의 설치자 실행 파일로 복구한다: ${cmds.resume} (잠금이 남았으면 먼저 ${cmds.unlock})`);
  }
  const intent = rec.install ? rec.install.intent : null;
  if (!intent) {
    out.notes.push('설치 의도 기록이 없다(작업 환경 만들기 도구로 만든 기록이 아니다 — 테스트 픽스처·이전 기록). 설치 파일 대조를 건너뛴다.');
  } else {
    const files = [];
    const looseMissing = [];
    for (const [rel, it] of Object.entries(intent)) {
      if (it.cls !== 'immutable' && it.cls !== 'managed') continue;
      const st = itemStatus(root, { rel, kind: it.kind, cls: it.cls, hash: it.hash }, it.hash, it.hashLoose);
      if (st === 'conflict' && !EXEC_TRACKED && !it.hashLoose && (it.kind === 'tree' || it.kind === 'file')) looseMissing.push(rel);
      files.push({ rel, status: st });
      if (st !== 'same') out.problems.push(`설치 항목 ${rel}: ${st === 'missing' ? '없다' : st === 'add-block' ? '하네스 관리 구간이 없다' : '기록과 다르다(충돌)'}`);
    }
    out.installFiles = files;
    if (looseMissing.length) out.notes.push(`이 PC(Windows)에서는 실행 권한을 대조할 수 없는데, 기록에 실행 권한을 뺀 대조값이 없는 항목이 있다(${looseMissing.join(', ')}) — 만든 PC(macOS)에서 새 제품으로 \`upgrade\`한 뒤 다시 넘기면 대조된다.`);
  }
  // 설치기 경로(기록만 하는 값): 다른 위치·다른 PC에서는 없을 수 있다 — 실패 원인이 아니다. upgrade·init --resume은 이 PC에 설치된 제품(~/.living/product — 개발 중에는 저장소)의 실행 파일로 한다.
  const recordedInstaller = rec.install && rec.install.installer ? rec.install.installer.path : null;
  if (recordedInstaller && !fs.existsSync(recordedInstaller) && !fs.existsSync(productLauncher())) {
    // 다른 PC로 넘겨받았는데 이 PC에 제품이 없다(브리프 windows-install) — 프로젝트 명령은 sh/.cmd 단계에서 같은 한 줄로 멈춘다
    out.installer = { recorded: recordedInstaller, exists: false, product: false };
    out.problems.push(NOT_INSTALLED);
  } else if (recordedInstaller && !fs.existsSync(recordedInstaller)) {
    out.installer = { recorded: recordedInstaller, exists: false };
    out.notes.push(`설치기 경로(${recordedInstaller})가 이 PC에 없다 — 다른 위치·PC로 옮긴 프로젝트다(문제 아님). \`upgrade\`·\`init --resume\`은 이 PC에 설치된 제품으로 한다: node ~/.living/product/tools/living/bin/living.js upgrade <이 프로젝트 폴더>(제품이 없으면 공유받은 묶음의 설치를 먼저 실행)`);
  }
  // 정책 파일·통합 명령
  const agents = path.join(root, 'AGENTS.md');
  const claude = path.join(root, 'CLAUDE.md');
  out.policy = {
    agentsBlock: fs.existsSync(agents) && BLOCK_RE.test(fs.readFileSync(agents, 'utf8')),
    claudeImport: fs.existsSync(claude) && /^@AGENTS\.md\s*$/m.test(fs.readFileSync(claude, 'utf8')),
    howToConfirm: '등록한 도구에서 새 세션을 열고 "AGENTS.md의 Living 작업 규칙(하네스 관리 구간)을 그대로 인용해 줘"라고 요청해 구간 내용이 나오는지 확인한다(Claude Code는 CLAUDE.md의 @AGENTS.md 가져오기, Codex는 AGENTS.md를 직접 읽는다). 자동 확인 불가 — 사람이 수행한다.'
  };
  if (!out.policy.agentsBlock) out.problems.push('AGENTS.md에 Living 관리 구간이 없다');
  if (!out.policy.claudeImport) out.problems.push('CLAUDE.md에 @AGENTS.md 가져오기 줄이 없다');
  const bin = path.join(root, PROJECT_BIN);
  out.commandPath = { path: PROJECT_BIN, exists: fs.existsSync(bin) };
  if (!out.commandPath.exists) out.problems.push(`통합 명령 ${PROJECT_BIN}이 없다`);
  // 검증기 동작(프로젝트 사본)
  const verifiers = {};
  for (const [name, rel] of [['pub-verify', 'pub-verify/bin/pub-verify.js'], ['spec-verify', 'spec-verify/bin/spec-verify.js'], ['desc-verify', 'desc-verify/bin/desc-verify.js'], ['binding', 'binding/bin/binding.js']]) {
    const abs = path.join(root, '.living', 'tools', rel);
    if (!fs.existsSync(abs)) {
      verifiers[name] = 'missing';
      continue;
    }
    const r = spawnSync(process.execPath, [abs, '--help'], { encoding: 'utf8' });
    verifiers[name] = r.status === 0 ? 'ok' : `exit ${r.status}: ${(r.stderr || '').trim().split('\n').slice(-1)[0]}`;
    if (verifiers[name] !== 'ok') out.problems.push(`검증기 ${name}(프로젝트 사본)이 동작하지 않는다 — ${verifiers[name]}`);
  }
  out.verifiers = verifiers;
  // 스킬: 프로젝트 사본·동명/유사 전역 스킬
  out.skills = SKILLS.map((s) => ({
    name: s.name,
    claude: fs.existsSync(path.join(root, '.claude', 'skills', s.name, 'SKILL.md')),
    agents: fs.existsSync(path.join(root, '.agents', 'skills', s.name, 'SKILL.md'))
  }));
  // 등록된 도구의 사본만 "없다"로 본다. `agents` 기록이 없는 기존 프로젝트는 업그레이드 전까지 지금처럼 둘 다 본다.
  const registered = rec.agents || ALL_AGENTS;
  for (const s of out.skills) {
    const lacking = registered.filter((a) => !s[a === 'claude' ? 'claude' : 'agents']).map((a) => AGENT_SKILL_DIR[a]);
    if (lacking.length) out.problems.push(`프로젝트 스킬 ${s.name} 사본이 없다(${lacking.join('·')})`);
  }
  for (const a of ALL_AGENTS.filter((x) => !registered.includes(x) && hasSkillCopies(root, x))) {
    out.problems.push(`\`${AGENT_SKILL_DIR[a]}/lv-*\`가 있는데 ${a}가 등록되지 않았다 — 낡은 사본일 수 있다. \`living agent add ${a}\`로 등록(같으면 그대로, 다르면 충돌)하거나 폴더를 지운다.`);
  }
  const home = os.homedir();
  const similar = [];
  for (const d of HOME_SKILL_DIRS) {
    const abs = path.join(home, d);
    if (!fs.existsSync(abs)) continue;
    for (const n of fs.readdirSync(abs)) {
      const names = SKILLS.flatMap((s) => [s.name, s.original]);
      if (names.includes(n) || /^lv-|^living-/.test(n)) similar.push(`~/${d}/${n}`);
    }
  }
  out.similarSkills = similar;
  if (similar.some((p) => SKILLS.some((s) => p.endsWith(`/${s.name}`)))) out.problems.push(`프로젝트 스킬과 같은 이름의 개인(전역) 스킬이 있다: ${similar.filter((p) => SKILLS.some((s) => p.endsWith(`/${s.name}`))).join(', ')} — Claude Code는 개인 스킬이 프로젝트 스킬을 이긴다. 전역 스킬은 건드리지 않았다 — 사용자가 이름을 바꾸거나 지운다.`);
  else if (similar.length) out.notes.push(`비슷한 이름의 전역 스킬: ${similar.join(', ')} — 이 프로젝트의 작업 스킬은 /lv-spec·/lv-publish·/lv-sync다(전역은 건드리지 않음).`);
  out.notes.push('세션 시작 뒤에 생긴 .claude/skills/는 /reload-skills 또는 새 세션에서 보인다.');
  // 기본 층 원본 대조
  if (rec.base && rec.base.source) {
    const src = rec.base.source.replace(/^~(?=\/)/, home);
    let cmp;
    try {
      cmp = sha(fs.readFileSync(src)) === rec.base.sha256 ? '같음' : '다름 — 원본 규칙이 복제 뒤 바뀌었다(복제본 갱신 검토)';
    } catch (_) {
      cmp = '비교 불가 — 원본에 접근할 수 없다';
    }
    out.baseLayer = { source: rec.base.source, checkedAt: rec.base.checkedAt, comparison: cmp };
    if (cmp.startsWith('다름')) out.notes.push(`기본 층 규칙 원본 대조: ${cmp}`);
  }
  return out;
}

module.exports = {
  kindAdd, agentAdd, AGENT_SKILL_DIR, AGENT_REQUIRED, ALL_AGENTS, kindsOfSettings, settingsOf, settingsArgs,
  REPO, TOOL_NAMES, SKILLS, PROJECT_BIN, PROJECT_BIN_CMD, GITATTR, GITATTR_BLOCK, NOT_INSTALLED, productLauncher, normalizeSettings, buildPlan, itemStatus, preview, init, upgrade, installChecks,
  recoveryCommands, diskEntries, entriesHash, verifyBinding, flowSentence, stateOfLivingDir, pendingWork
};
