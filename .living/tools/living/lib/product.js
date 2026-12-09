'use strict';

/**
 * 제품 설치 한 번(계약 §3-4-2 "제품 설치", §8 9-3 — 브리프 product-install 2026-11-03).
 * - `living bundle --out <폴더>`(개발자): 저장소에서 배포 묶음 하나를 만든다 — `product/`(스킬 원본 5종·도구 9개·의존 모듈·안내) + 설치 실행 파일.
 * - `living install-product`(사용자 — 묶음의 설치 실행 파일 `Install-LivingPlan.command`·`.cmd`가 동봉 Node로 부른다): 그 묶음의 `product/`를 고정 위치 `~/.living/product/`로 옮기고(직전 내용은 한 단계 백업),
 *   전역 입구 스킬 `living-plan`·`lv-init`(원본 폴더 `living-init`)을 `~/.claude/skills/`·`~/.agents/skills/`에 쓴다(묻지 않는다 — 도구 등록은 프로젝트 초기화 때 `--agent`).
 * 고정 위치는 기획자가 고르지 않고 묻지 않는다. 바뀜 판단은 버전이 아니라 항목별 해시다(프로젝트 쪽 `living upgrade`·`doctor` 원본 대조) — 묶음 이름의 개정 표시는 배포본 구별용일 뿐이다.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { HARNESS_VERSION } = require('./version');
const { GateError } = require('./record');

const REPO = path.resolve(__dirname, '..', '..', '..');
/** 묶음에 담는 폴더 목록(숫자가 아니라 이 목록으로 묶음 시험이 대조한다). 템플릿은 `living-init/assets`·`living-spec/assets` 안에 있다. */
const PRODUCT_SKILLS = ['living-init', 'living-plan', 'living-spec', 'living-publish', 'living-sync'];
const PRODUCT_TOOLS = ['binding', 'desc-verify', 'living', 'pub-build', 'pub-common', 'pub-verify', 'spec-verify', 'sync-diff', 'sync-subst'];
/** 전역에 쓰는 입구 스킬과 도구별 전역 스킬 폴더. */
/** 전역 입구 스킬: 원본 폴더 → 설치(호출) 이름(2026-11-04 — 작업 스킬과 같은 짝 방식. 시작은 `living-plan` 하나로 보이게). */
const ENTRY_SKILLS = [{ src: 'living-plan', name: 'living-plan' }, { src: 'living-init', name: 'lv-init' }];
const ENTRY_NAMES = ENTRY_SKILLS.map((e) => e.name);
const GLOBAL_SKILL_DIRS = ['.claude/skills', '.agents/skills'];
const MARKER = '.living-product.json';
/**
 * 동봉 Node(브리프 windows-install 2026-11-04 — 계약 §3-4-2 "제품 설치" 보강): 사용자 PC의 Node는 검사·안내하지 않는다.
 * 묶음을 만들 때 nodejs.org 공식 배포본을 체크섬(SHASUMS256.txt)으로 확인해 받아 `product/node/`에 넣는다(받은 것은 캐시).
 * 버전 정책(브리프 node-version-policy 2026-11-04): **큰 버전만 고정**(`NODE_MAJOR` — 올림은 사람이 정한다: 상수 변경 + Windows 확인).
 * 묶음을 만들 때 nodejs.org 목록(`index.json`)에서 그 큰 버전의 최신 패치를 고르고(`--node`로 고정 가능), 동봉 Node로 저장소 도구 시험 전부를 통과해야 묶음을 남긴다.
 * 지원 하한 = 도구들의 engines(>=20).
 */
const NODE_MAJOR = 24;
const NODE_MIN_MAJOR = 20;
const TARGETS = {
  mac: { label: 'macOS(Apple Silicon)', plat: 'darwin-arm64', ext: 'tar.gz', inner: 'bin/node', listed: 'osx-arm64-tar', bin: 'node', installer: 'Install-LivingPlan.command' },
  win: { label: 'Windows(x64)', plat: 'win-x64', ext: 'zip', inner: 'node.exe', listed: 'win-x64-zip', bin: 'node.exe', installer: 'Install-LivingPlan.cmd' }
};
const archiveOf = (t, v) => `node-v${v}-${t.plat}.${t.ext}`;
const memberOf = (t, v) => `node-v${v}-${t.plat}/${t.inner}`;
const nodeCache = () => process.env.LIVING_NODE_CACHE || path.join(os.homedir(), '.living', 'cache', 'node');
/** 배포본 주소(시험은 LIVING_NODE_DIST로 가짜 서버를 가리킨다). */
const nodeDist = () => (process.env.LIVING_NODE_DIST || 'https://nodejs.org/dist').replace(/\/+$/, '');
const INSTALLER_NAME = TARGETS.mac.installer;

const productDir = (home = os.homedir()) => path.join(home, '.living', 'product');
const productBin = (home) => path.join(productDir(home), 'tools', 'living', 'bin', 'living.js');

/** 뺄 것: 테스트·임시·운영체제 찌꺼기. 의존 모듈은 의존이 있는 도구만(`.bin`·잠금 파일 제외) — 프로젝트 설치(`toolFiles`)와 같은 규칙. */
function skip(rel, name, hasDeps) {
  const top = rel.split('/')[0];
  if (top === 'test' || name.startsWith('.tmp-') || name === '.DS_Store') return true;
  if (top === 'node_modules') return !hasDeps || name === '.bin' || rel === 'node_modules/.package-lock.json';
  return false;
}

function copyTree(src, dest, filter = () => false) {
  fs.mkdirSync(dest, { recursive: true });
  const walk = (abs, rel) => {
    for (const n of fs.readdirSync(abs).sort()) {
      const r = rel ? `${rel}/${n}` : n;
      if (filter(r, n)) continue;
      const a = path.join(abs, n);
      const st = fs.lstatSync(a);
      const to = path.join(dest, r);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        fs.mkdirSync(to, { recursive: true });
        walk(a, r);
      } else {
        fs.copyFileSync(a, to);
        fs.chmodSync(to, st.mode & 0o777);
      }
    }
  };
  walk(src, '');
}

/** 제품 폴더 하나를 만든다: 목록의 스킬·도구만(의존 모듈 포함) + 안내 + 제품 표시(product.json). src는 저장소 또는 묶음의 product/(같은 모양). */
function copyProduct(src, dest, info) {
  for (const s of PRODUCT_SKILLS) {
    const from = path.join(src, 'skills', s);
    if (!fs.existsSync(path.join(from, 'SKILL.md'))) throw new GateError(`제품 원본에 스킬 ${s}가 없다(${from}).`, 2);
    copyTree(from, path.join(dest, 'skills', s), (rel, n) => skip(rel, n, false));
  }
  for (const t of PRODUCT_TOOLS) {
    const from = path.join(src, 'tools', t);
    const pkg = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8'));
    const hasDeps = Object.keys(pkg.dependencies || {}).length > 0;
    if (hasDeps && !fs.existsSync(path.join(from, 'node_modules'))) throw new GateError(`도구 ${t}의 의존 모듈이 없다 — 묶음은 네트워크 없이 설치되어야 하므로 먼저 \`npm install\`(tools/${t})을 한다.`, 2);
    copyTree(from, path.join(dest, 'tools', t), (rel, n) => skip(rel, n, hasDeps));
  }
  // 묶음의 product/에는 동봉 Node와 제품 실행기가 있다 — 설치 때 함께 옮긴다(저장소에서 직접 설치하면 없다)
  for (const d of ['node', 'bin']) if (fs.existsSync(path.join(src, d))) copyTree(path.join(src, d), path.join(dest, d));
  fs.writeFileSync(path.join(dest, 'README.md'), productReadme());
  fs.writeFileSync(path.join(dest, 'product.json'), JSON.stringify(info, null, 2) + '\n');
}

/** 동봉 Node를 받아 캐시한다(체크섬 확인). 반환: 캐시의 실행 파일 경로. 만드는 PC(macOS)의 curl·tar·unzip을 쓴다. */
const VERSION_RE = /^v?(\d+)\.(\d+)\.(\d+)$/;
const cmpVersion = (a, b) => { const x = a.match(VERSION_RE).slice(1).map(Number); const y = b.match(VERSION_RE).slice(1).map(Number); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };

/** nodejs.org 목록(index.json 배열)에서 큰 버전이 major이고 두 OS 배포본(macOS arm64 tar·Windows x64 zip)이 다 있는 가장 높은 버전. 없으면 null. */
function pickNodeVersion(list, major = NODE_MAJOR) {
  const ok = (Array.isArray(list) ? list : [])
    .filter((e) => e && typeof e.version === 'string' && VERSION_RE.test(e.version) && Number(e.version.match(VERSION_RE)[1]) === major)
    .filter((e) => Array.isArray(e.files) && Object.values(TARGETS).every((t) => e.files.includes(t.listed)))
    .map((e) => e.version.replace(/^v/, ''));
  return ok.sort(cmpVersion).pop() || null;
}

/** 이번 묶음의 Node 버전: `--node`(큰 버전이 NODE_MAJOR와 같아야 함) 또는 목록의 최신 패치. 목록을 못 받으면 멈춘다(캐시된 옛 버전으로 조용히 만들지 않는다). */
function resolveNodeVersion(fixed) {
  if (fixed !== undefined) {
    const m = String(fixed).match(VERSION_RE);
    if (!m) throw new GateError(`--node는 ${NODE_MAJOR}.x.y 형식이다 — 받은 값: ${fixed}`, 1);
    if (Number(m[1]) !== NODE_MAJOR) throw new GateError(`--node ${fixed}: 큰 버전이 ${NODE_MAJOR}이 아니다 — 큰 버전 올림은 사람이 정한다(NODE_MAJOR 변경 + Windows 확인).`, 1);
    return { version: m.slice(1).join('.'), source: '--node' };
  }
  const url = `${nodeDist()}/index.json`;
  const r = spawnSync('curl', ['-fsSL', '--retry', '2', url], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  let list = null;
  if (r.status === 0) { try { list = JSON.parse(r.stdout); } catch (_) { list = null; } }
  if (!list) throw new GateError(`Node 버전 목록을 받지 못했다(${url}) — 묶음을 만드는 PC는 네트워크가 필요하다.`, 2);
  const version = pickNodeVersion(list);
  if (!version) throw new GateError(`Node 버전 목록에 ${NODE_MAJOR}.x(macOS·Windows 배포본)가 없다(${url}).`, 2);
  return { version, source: 'index.json' };
}

function fetchNode(os_, version) {
  const t = TARGETS[os_];
  const archiveName = archiveOf(t, version);
  const member = memberOf(t, version);
  const dir = path.join(nodeCache(), version, os_);
  const binPath = path.join(dir, t.bin);
  if (fs.existsSync(binPath)) return binPath;
  fs.mkdirSync(dir, { recursive: true });
  const base = `${nodeDist()}/v${version}`;
  const get = (name) => {
    const to = path.join(nodeCache(), version, name);
    if (fs.existsSync(to)) return to;
    const tmp = `${to}.tmp-${crypto.randomBytes(4).toString('hex')}`;
    const r = spawnSync('curl', ['-fsSL', '--retry', '2', '-o', tmp, `${base}/${name}`], { encoding: 'utf8' });
    if (r.status !== 0) {
      fs.rmSync(tmp, { force: true });
      throw new GateError(`Node ${version}을 받지 못했다(${name}) — 묶음을 만드는 PC는 네트워크가 필요하다(받은 것은 ${nodeCache()}에 캐시). ${(r.stderr || '').trim()}`, 2);
    }
    fs.renameSync(tmp, to);
    return to;
  };
  const sums = fs.readFileSync(get('SHASUMS256.txt'), 'utf8');
  const archive = get(archiveName);
  const want = (sums.split('\n').find((l) => l.trim().endsWith(`  ${archiveName}`)) || '').split(/\s+/)[0];
  const got = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  if (!want || want !== got) {
    fs.rmSync(archive, { force: true });
    throw new GateError(`Node 배포본 체크섬이 맞지 않는다(${archiveName}) — 받은 파일을 지웠다. 다시 만든다.`, 2);
  }
  const ex = path.join(dir, `.tmp-x-${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(ex, { recursive: true });
  const r = t.ext === 'zip'
    ? spawnSync('unzip', ['-q', '-o', archive, member, '-d', ex], { encoding: 'utf8' })
    : spawnSync('tar', ['-xzf', archive, '-C', ex, member], { encoding: 'utf8' });
  if (r.status !== 0) throw new GateError(`Node 배포본을 풀지 못했다(${archiveName}): ${(r.stderr || '').trim()}`, 2);
  fs.renameSync(path.join(ex, member), binPath);
  fs.chmodSync(binPath, 0o755);
  fs.rmSync(ex, { recursive: true, force: true });
  return binPath;
}

/** 제품 실행기(OS 무관하게 같은 이름): macOS `product/bin/living`(sh), Windows `product/bin/living.cmd` — 동봉 Node로 제품의 living을 실행. */
const productLauncherSh = () => ['#!/bin/sh', '# Living Plan 제품 실행기 — 동봉 Node로 이 제품의 living을 실행한다(PATH의 node를 쓰지 않는다).', 'd=$(cd "$(dirname "$0")/.." && pwd)', 'n="$d/node/node"; [ -x "$n" ] || n="$n.exe"  # Windows의 Git Bash', 'exec "$n" "$d/tools/living/bin/living.js" "$@"', ''].join('\n');
const productLauncherCmd = () => ['@echo off', 'setlocal', 'chcp 65001 >nul', '"%~dp0..\\node\\node.exe" "%~dp0..\\tools\\living\\bin\\living.js" %*', 'exit /b %ERRORLEVEL%', ''].join('\r\n');

function productReadme() {
  return [
    '# Living Plan',
    '',
    '이 폴더는 이 컴퓨터에 설치된 Living Plan입니다(설치가 만든 고정 위치 — 직접 고치지 않습니다).',
    '',
    '- 시작: 작업 폴더에서 Claude Code 또는 Codex를 열고 "Living Plan 시작"이라고 말합니다.',
    '- 업데이트: 새 묶음을 받아 그 안의 설치를 다시 실행합니다(같은 위치가 갱신되고 직전 내용은 `~/.living/product.prev/`에 한 단계 남습니다).',
    '  이미 만든 프로젝트는 갱신 뒤 `node ~/.living/product/tools/living/bin/living.js upgrade <프로젝트 폴더>`로 따라옵니다.',
    ''
  ].join('\n');
}

/**
 * 묶음 이름의 시각 표시 `YYYYMMDD-HHMM`(만드는 PC의 현지 시각). 한 번의 `bundle`에서 한 번만 정해 두 OS 묶음이 같은 표시를 쓴다.
 * 커밋 해시는 이름에 넣지 않는다 — `product.json`의 `revision`과 `읽어 주세요.txt`에만 남긴다.
 * `LIVING_BUNDLE_STAMP`(같은 형식)는 시험용이다 — 같은 이름 거부를 분이 바뀌어도 흔들림 없이 시험하려고 쓴다. 평소에는 쓰지 않는다.
 */
const STAMP_RE = /^\d{8}-\d{4}$/;
function stampOf(d = new Date()) {
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
}
function bundleStamp() {
  const fixed = process.env.LIVING_BUNDLE_STAMP;
  if (fixed === undefined || fixed === '') return stampOf();
  if (!STAMP_RE.test(fixed)) throw new GateError(`LIVING_BUNDLE_STAMP는 YYYYMMDD-HHMM 형식이다 — 받은 값: ${fixed}`, 1);
  return fixed;
}

function revisionOf() {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const git = spawnSync('git', ['-C', REPO, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' });
  return git.status === 0 && git.stdout.trim() ? `${day}-${git.stdout.trim()}` : day;
}

/** 설치 실행 파일 — 묻는 것 없이 동봉 Node로 `install-product`를 실행한다(사용자 PC의 Node는 보지 않는다). 이름은 ASCII. */
function installerScript(os_) {
  if (os_ === 'win') {
    return ['@echo off', 'chcp 65001 >nul', 'cd /d "%~dp0"', '"product\\node\\node.exe" "product\\tools\\living\\bin\\living.js" install-product', 'echo.', 'echo 이 창은 닫아도 됩니다.', 'pause', ''].join('\r\n');
  }
  return [
    '#!/bin/sh',
    '# Living Plan 설치 — 더블클릭하거나 터미널에서 `sh Install-LivingPlan.command`. 묻는 것은 없습니다.',
    'cd "$(dirname "$0")" || exit 1',
    './product/node/node product/tools/living/bin/living.js install-product',
    'status=$?',
    'echo ""',
    'echo "이 창은 닫아도 됩니다."',
    'exit $status',
    ''
  ].join('\n');
}

function bundleReadme(name, os_, revision) {
  const t = TARGETS[os_];
  const lines = [`Living Plan ${name} (${t.label})`, `개정: ${revision}`, ''];
  if (os_ === 'win') {
    lines.push('설치: "Install-LivingPlan.cmd"를 더블클릭합니다. 묻는 것은 없습니다.', '      "Windows의 PC 보호" 창이 뜨면 "추가 정보(자세히)" → "실행"을 누릅니다.');
  } else {
    lines.push('설치: "Install-LivingPlan.command"를 더블클릭합니다. 묻는 것은 없습니다.', '      "확인되지 않은 개발자"라며 열리지 않으면 Control-클릭(오른쪽 클릭) → 열기 → 열기.', '      터미널에서는 이 폴더에서  sh Install-LivingPlan.command');
  }
  lines.push('설치가 끝나면 이 폴더와 압축 파일은 지워도 됩니다. Node.js를 따로 설치할 필요는 없습니다(제품에 들어 있습니다).', '');
  return lines.join(os_ === 'win' ? '\r\n' : '\n');
}

/**
 * 시험 관문(브리프 node-version-policy): 동봉할 macOS Node로 저장소의 도구 시험 전부(각 도구의 `test` 폴더 `.test.js`)를 돌린다.
 * 하나라도 실패하면 GateError(종료 1, 실패한 시험 한 줄) — 묶음은 아직 만들지 않은 상태라 남는 것이 없다.
 * 시험 프로세스에는 `LIVING_BUNDLE_GATE=1`을 넘긴다 — 묶음을 다시 만드는 시험(`living/test/product.test.js`)은 이를 보고 건너뛴다(재귀·네트워크 방지).
 * 동봉 Node의 폴더를 PATH 앞에 둔다(시험이 `node`를 이름으로 부르면 동봉 Node가 돈다).
 * `LIVING_BUNDLE_GATE_DIRS`(경로 구분자로 나눈 도구 폴더 목록)는 관문 자체를 시험하기 위한 것이다 — 평소에는 쓰지 않는다.
 */
function gateDirs() {
  if (process.env.LIVING_BUNDLE_GATE_DIRS) return process.env.LIVING_BUNDLE_GATE_DIRS.split(path.delimiter).filter(Boolean);
  const tools = path.join(REPO, 'tools');
  return fs.readdirSync(tools).sort().map((t) => path.join(tools, t)).filter((d) => fs.existsSync(path.join(d, 'test')));
}

/** 관문 시험의 환경: 관문 안 표시, 동봉 Node를 PATH 앞에. 바깥 시험 실행기의 NODE_TEST_CONTEXT는 뺀다(있으면 안쪽 실행기가 TAP 대신 부모용 형식으로 써서 결과를 읽지 못한다). */
function gateEnv(nodeBin) {
  const env = { ...process.env, LIVING_BUNDLE_GATE: '1', PATH: `${path.dirname(nodeBin)}${path.delimiter}${process.env.PATH || ''}` };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function runGate(nodeBin, version) {
  const results = [];
  const started = Date.now();
  for (const dir of gateDirs()) {
    const tool = path.basename(dir);
    const files = fs.readdirSync(path.join(dir, 'test')).filter((f) => f.endsWith('.test.js')).sort().map((f) => path.join('test', f));
    if (!files.length) continue;
    const r = spawnSync(nodeBin, ['--test', '--test-reporter=tap', ...files], {
      cwd: dir,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      env: gateEnv(nodeBin)
    });
    const out = `${r.stdout || ''}`;
    const count = (k) => { const m = out.match(new RegExp(`^# ${k} (\\d+)`, 'm')); return m ? Number(m[1]) : 0; };
    const row = { tool, pass: count('pass'), fail: count('fail'), skipped: count('skipped') };
    results.push(row);
    if (r.status !== 0 || row.fail > 0) {
      const failed = [...out.matchAll(/^\s*not ok \d+ - (.+?)\s*(?:#.*)?$/gm)].map((m) => m[1]);
      const what = failed.length ? `"${failed[0]}"${failed.length > 1 ? ` 외 ${failed.length - 1}건` : ''}` : `종료 코드 ${r.status}${r.error ? ` — ${r.error.message}` : ''}`;
      throw new GateError(`시험 관문 실패 — 묶음을 만들지 않았다: ${tool} ${what} (동봉 Node ${version})`, 1, { gate: { node: version, results } });
    }
  }
  return { node: version, seconds: Math.round((Date.now() - started) / 1000), results };
}

/**
 * `living bundle --out <폴더> [--os mac|win|all] [--force] [--node <버전>] [--skip-tests]`(개발자): OS별 묶음 `<out>/living-plan-{호환 버전}-{YYYYMMDD}-{HHMM}-{os}/`과 같은 이름의 `.zip`
 * (시각은 만드는 PC의 현지 시각 — 커밋 해시는 이름에 없고 `product.json`의 `revision`·`읽어 주세요.txt`에 남는다).
 * 각 묶음 = product/(스킬 원본 5종·도구 9개·의존 모듈·동봉 Node·제품 실행기·안내) + 설치 실행 파일(ASCII 이름) + `읽어 주세요.txt`.
 * 순서: Node 버전 정하기(목록의 최신 패치 또는 --node) → 배포본 받기(체크섬) → 시험 관문(macOS 동봉 Node — --skip-tests면 건너뛰고 tested: false) → 묶음 쓰기.
 * 두 OS 묶음에 같은 버전을 넣는다(Windows 묶음은 같은 배포본의 같은 버전이므로 macOS 관문 통과로 본다).
 * 개정 표시 = 만든 날짜 + 커밋 짧은 해시(없으면 날짜) — 배포본 구별용, 업데이트 판단에 쓰지 않는다. 기본 --os는 이 PC의 OS(macOS면 mac).
 */
function bundle(out, { force = false, revision, os: which, node: fixedNode, skipTests = false } = {}) {
  if (typeof out !== 'string' || !out.trim()) throw new GateError('bundle --out <폴더>가 필요하다.', 1);
  const pick = which || (process.platform === 'win32' ? 'win' : 'mac');
  const list = pick === 'all' ? ['mac', 'win'] : [pick];
  if (!list.every((x) => TARGETS[x])) throw new GateError(`--os는 mac·win·all 중 하나다 — 받은 값: ${which}`, 1);
  const rev = revision || revisionOf();
  const stamp = bundleStamp();
  const root = path.resolve(out);
  const nameOf = (os_) => `living-plan-${HARNESS_VERSION}-${stamp}-${os_}`;
  for (const os_ of list) {
    const dir = path.join(root, nameOf(os_));
    if (fs.existsSync(dir) && !force) throw new GateError(`같은 이름의 묶음이 이미 있다: ${dir} — 바꾸려면 --force`, 1);
  }
  if (!skipTests && !(process.platform === 'darwin' && process.arch === 'arm64')) {
    throw new GateError('시험 관문은 macOS(Apple Silicon)에서 동봉 Node로 돈다 — 다른 PC에서는 --skip-tests로만 만들 수 있다(tested: false 기록).', 1);
  }
  const { version, source } = resolveNodeVersion(fixedNode);
  const nodeBins = {};
  for (const os_ of list) nodeBins[os_] = fetchNode(os_, version);
  const gate = skipTests ? null : runGate(nodeBins.mac || fetchNode('mac', version), version);
  fs.mkdirSync(root, { recursive: true });
  const bundles = [];
  for (const os_ of list) {
    const t = TARGETS[os_];
    const name = nameOf(os_);
    const dir = path.join(root, name);
    const tmp = path.join(root, `.tmp-${name}-${crypto.randomBytes(4).toString('hex')}`);
    fs.rmSync(tmp, { recursive: true, force: true });
    const info = { product: 'living-plan', harness: HARNESS_VERSION, revision: rev, os: os_, node: version, tested: !skipTests, builtAt: new Date().toISOString(), skills: PRODUCT_SKILLS, tools: PRODUCT_TOOLS };
    const prod = path.join(tmp, 'product');
    copyProduct(REPO, prod, info);
    fs.mkdirSync(path.join(prod, 'node'), { recursive: true });
    fs.copyFileSync(nodeBins[os_], path.join(prod, 'node', t.bin));
    fs.chmodSync(path.join(prod, 'node', t.bin), 0o755);
    fs.mkdirSync(path.join(prod, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(prod, 'bin', 'living'), productLauncherSh(), { mode: 0o755 });
    fs.writeFileSync(path.join(prod, 'bin', 'living.cmd'), productLauncherCmd());
    fs.writeFileSync(path.join(tmp, t.installer), installerScript(os_), { mode: 0o755 });
    fs.writeFileSync(path.join(tmp, '읽어 주세요.txt'), bundleReadme(name, os_, rev));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(tmp, dir);
    const zipPath = `${dir}.zip`;
    writeZip(zipPath, root, name);
    bundles.push({ os: os_, name, dir, zip: zipPath, installer: t.installer, node: version });
  }
  const first = bundles[0];
  return { ok: true, name: first.name, dir: first.dir, zip: first.zip, bundles, revision: rev, harness: HARNESS_VERSION, node: version, nodeSource: source, tested: !skipTests, gate, skills: PRODUCT_SKILLS, tools: PRODUCT_TOOLS };
}

/**
 * 압축 파일 하나(Deflate)를 직접 쓴다 — 모든 항목에 UTF-8 이름 표시(일반 목적 비트 11)를 붙여 한글 이름(`읽어 주세요.txt`)이 Windows 탐색기에서 깨지지 않게 한다
 * (macOS의 zip은 이 표시를 붙이지 않는다). 실행 권한은 유닉스 속성으로 남긴다(macOS에서 풀 때 설치 실행 파일·동봉 Node).
 */
function writeZip(zipPath, base, name) {
  const zlib = require('node:zlib');
  const entries = [];
  const walk = (rel) => {
    const abs = path.join(base, rel);
    const st = fs.statSync(abs);
    if (st.isDirectory()) {
      entries.push({ name: `${rel}/`, dir: true, mode: st.mode });
      for (const n of fs.readdirSync(abs).sort()) walk(`${rel}/${n}`);
    } else entries.push({ name: rel, data: fs.readFileSync(abs), mode: st.mode });
  };
  walk(name);
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const raw = e.dir ? Buffer.alloc(0) : e.data;
    const packed = e.dir ? raw : zlib.deflateRawSync(raw, { level: 9 });
    const method = e.dir ? 0 : 8;
    const crc = e.dir ? 0 : zlib.crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); local.writeUInt16LE(0x21, 12); local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, packed);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE((3 << 8) | 20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(method, 10);
    cen.writeUInt16LE(0, 12); cen.writeUInt16LE(0x21, 14); cen.writeUInt32LE(crc >>> 0, 16); cen.writeUInt32LE(packed.length, 20); cen.writeUInt32LE(raw.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28); cen.writeUInt16LE(0, 30); cen.writeUInt16LE(0, 32); cen.writeUInt16LE(0, 34); cen.writeUInt16LE(0, 36);
    cen.writeUInt32LE((((e.dir ? 0o040755 : (e.mode & 0o111 ? 0o100755 : 0o100644)) << 16) | (e.dir ? 0x10 : 0)) >>> 0, 38); cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += local.length + nameBuf.length + packed.length;
  }
  const cenBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cenBuf.length, 12); end.writeUInt32LE(offset, 16);
  const tmp = `${zipPath}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, Buffer.concat([...chunks, cenBuf, end]));
  fs.renameSync(tmp, zipPath);
}

/** 이 폴더가 제품의 입구 스킬 사본인가: 제품 표시가 있거나, 이름(frontmatter)이 같은 Living Plan 스킬(예전 손 복사본). */
function isProductCopy(dir, skill) {
  if (fs.existsSync(path.join(dir, MARKER))) return true;
  try {
    const text = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8');
    return new RegExp(`^name:\\s*${skill}\\s*$`, 'm').test(text) && /Living/.test(text);
  } catch (_) {
    return false;
  }
}

/**
 * `living install-product`(사용자 — 묻는 것 없음): 실행 중인 제품(묶음의 product/)을 고정 위치에 설치하고 전역 입구 스킬을 쓴다.
 * home은 시험용(기본 os.homedir()).
 */
function installProduct({ home = os.homedir() } = {}) {
  const src = REPO;
  const target = productDir(home);
  if (path.resolve(src) === path.resolve(target)) throw new GateError('이미 설치된 위치에서 실행했습니다 — 공유받은 묶음의 설치를 실행하세요.', 1);
  const info = fs.existsSync(path.join(src, 'product.json'))
    ? JSON.parse(fs.readFileSync(path.join(src, 'product.json'), 'utf8'))
    : { product: 'living-plan', harness: HARNESS_VERSION, revision: `dev-${revisionOf()}`, builtAt: new Date().toISOString(), skills: PRODUCT_SKILLS, tools: PRODUCT_TOOLS };
  const base = path.dirname(target);
  fs.mkdirSync(base, { recursive: true });
  const tmp = path.join(base, `.tmp-product-${crypto.randomBytes(4).toString('hex')}`);
  copyProduct(src, tmp, { ...info, installedAt: new Date().toISOString() });
  // 업데이트: 같은 위치를 갈고 직전 내용은 한 단계만 남긴다
  const prev = path.join(base, 'product.prev');
  let backup = null;
  if (fs.existsSync(target)) {
    fs.rmSync(prev, { recursive: true, force: true });
    fs.renameSync(target, prev);
    backup = prev;
  }
  fs.renameSync(tmp, target);
  // 전역 입구 스킬: 제품 사본만 갈고, 같은 이름의 다른 스킬 폴더는 덮지 않고 알린다
  const written = [];
  const skipped = [];
  const notices = [];
  for (const d of GLOBAL_SKILL_DIRS) {
    for (const { src: from, name: s } of ENTRY_SKILLS) {
      const dest = path.join(home, d, s);
      const shown = `~/${d}/${s}`;
      // 옛 이름(원본 폴더 이름)으로 설치된 제품 사본은 지운다 — 제품 표시가 있는 것만. 표시 없는 같은 이름 폴더(사용자 소유)는 그대로 두고 알린다
      if (from !== s) {
        const old = path.join(home, d, from);
        if (fs.existsSync(path.join(old, MARKER))) fs.rmSync(old, { recursive: true, force: true });
        else if (fs.existsSync(old)) notices.push({ path: `~/${d}/${from}`, reason: `예전 이름의 스킬 폴더라 그대로 두었습니다(제품 표시 없음) — 이제 이름은 ${s}입니다. 쓰지 않으면 지우세요.` });
      }
      if (fs.existsSync(dest) && !isProductCopy(dest, s)) {
        skipped.push({ path: shown, reason: '같은 이름의 다른 스킬 폴더가 있어 덮지 않았습니다 — 이름을 바꾸거나 옮긴 뒤 설치를 다시 실행하세요.' });
        continue;
      }
      const t = path.join(home, d, `.tmp-${s}-${crypto.randomBytes(4).toString('hex')}`);
      copyTree(path.join(target, 'skills', from), t);
      fs.writeFileSync(path.join(t, MARKER), JSON.stringify({ product: 'living-plan', skill: s, harness: info.harness, revision: info.revision, source: `~/.living/product/skills/${from}` }, null, 2) + '\n');
      fs.rmSync(dest, { recursive: true, force: true });
      fs.renameSync(t, dest);
      written.push(shown);
    }
  }
  const message = `Living Plan이 설치됐습니다. 작업 폴더에서 Claude Code 또는 Codex를 열고 'Living Plan 시작'이라고 말하세요.${backup ? ' (이전에 설치된 내용은 갱신했습니다 — 이미 만든 프로젝트는 그 프로젝트에서 업그레이드하면 따라옵니다.)' : ''}`;
  return { ok: skipped.length === 0, product: target, harness: info.harness, revision: info.revision, backup, skills: { written, skipped, notices }, message };
}

module.exports = { PRODUCT_SKILLS, PRODUCT_TOOLS, ENTRY_SKILLS, ENTRY_NAMES, GLOBAL_SKILL_DIRS, MARKER, INSTALLER_NAME, TARGETS, NODE_MAJOR, NODE_MIN_MAJOR, pickNodeVersion, stampOf, productDir, productBin, bundle, installProduct, isProductCopy };
