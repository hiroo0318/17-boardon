'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const channelLib = require('../../pub-common/lib/channel');
const refs = require('../../pub-common/lib/refs');
const transform = require('./transform');
const docs = require('./docs');
const { extractIds } = require('../../pub-verify/lib/check');
const { verifyWithBinding, DEFAULT_CLI: BINDING_CLI } = require('../../pub-common/lib/binding');
const { sameScope } = require('../../pub-common/lib/scope');
const review = require('./review/assemble');
const { crossCheck, REVERSE_RULE, FORWARD_RULE } = require('./cross');
const os = require('node:os');
const { inputFiles } = require('../../sync-subst/lib/snapshot'); // 폴더 파일 목록·해시(체크포인트 스냅숏과 같은 함수) — --prev 일관성에 쓴다
// 체크포인트 연동(계약 §3-4-5): 관문 세션이 대조한다 — 세션이 없으면(관문을 거치지 않는 내부 모듈 호출) 아무것도 하지 않는다
const guard = require('../../living/lib/guard');
const { outputFingerprint } = require('../../living/lib/fingerprint'); // 산출물 지문 — 빌드·조회 공용
const publication = require('../../living/lib/publication'); // 발행 기록·판정·옆 사본(계약 §4-8 "발행 안전")
const testpoint = require('../../living/lib/testpoint'); // 시험용 끊김 지점(환경변수 — CLI 인자로 노출하지 않는다)

const PUB_VERIFY_BIN = path.join(__dirname, '..', '..', 'pub-verify', 'bin', 'pub-verify.js');
const LEFTOVER_RE = /^\.(tmp|bak)-/;
const HEADLESS_RUN = path.join(__dirname, 'review', 'headless-run.js');
const DESC_VERIFY_BIN = path.join(__dirname, '..', '..', 'desc-verify', 'bin', 'desc-verify.js');

/** 사람에게 사유를 보여주고 비0으로 끝내는 빌드 오류. */
class BuildError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'BuildError';
    this.details = details || {};
  }
}

/**
 * 인계 산출물 빌드(§4-8 출력 1~4). 출력 1(리뷰 문서)은 --desc가 있을 때만 만든다.
 * options: { channel, version, out, binding, prev?, desc?, force?, bindingCli?,
 *   room2Version?, inline?, headless?, headlessTimeout?(초, 기본 180), mobileViewport? }
 * hooks(테스트 주입용, CLI 인자로 노출하지 않는다): { strip(html), rename(from, to), now(),
 *   beforeRegistryRead(), beforeLogRead(), beforePublishCheck() } — 뒤 셋은 §4-8 바인딩 상태 일관성 경합 테스트용
 *   beforePendingCheck()(⑤), beforeForwardCheck()(⑥), spawnPending(cli, args) → { status, stdout, stderr, error } — 교차 검증 ⑤·⑥ 주입점(공용, args의 --room으로 구분)
 * 순서: 잔여물 확인 → 채널 범위(structure.yml screenPrefixes) 한 번 읽기 → pub-verify(빌드용) → 교차 검증 ①~⑥
 *   → 임시 폴더(.tmp-x/handoff/, .tmp-x/review.html)에서 완성·자기 검증 → 공개 직전 바인딩 재확인
 *   → 공동 발행(기존 대상 백업 → 폴더 rename → 파일 rename).
 * 채널 범위(§4-8, 2026-09-28): 같은 범위를 최초 pub-verify·흐름 B desc-verify 사전 검사·교차 검증 ①~⑥·공개 직전
 *   재검증에 전달하고, 각 단계가 실제로 쓴 범위를 대조한다(다르면 "검증 중 structure.yml이 바뀌었다 — 재시도").
 */
/**
 * 발행 기록에 남기는 출력 위치(계약 §3-2-1 — 다른 위치로 옮기거나 클론해도 기록이 맞아야 한다): 프로젝트 안이면 **프로젝트 기준 상대 경로**,
 * 밖이면 절대 경로(옮겨지지 않는 위치라 다른 PC에서는 그 산출물을 찾지 못할 뿐 — 판정에는 인계본 폴더 자체가 쓰인다).
 */
function recordedOutDir(projectRoot, out) {
  const abs = path.resolve(out);
  if (!projectRoot) return abs;
  const { realish } = require('../../living/lib/record');
  const root = realish(projectRoot);
  const real = realish(abs);
  if (real === root) return '.';
  return real.startsWith(`${root}${path.sep}`) ? path.relative(root, real) : abs;
}

function build(options, hooks = {}) {
  const strip = hooks.strip || transform.stripSpecAttributes;
  const rename = hooks.rename || fs.renameSync;
  const now = hooks.now || (() => new Date());

  const { channel: channelDir, version, out, binding } = options;
  if (!channelDir) throw new BuildError('퍼블 폴더가 필요하다: pub-build <channel> --version <v> --out <dir> --binding <dir>');
  if (!version || !/^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(version)) {
    throw new BuildError(`--version은 영문·숫자·.·_·-로 된 값이다(예: 1.2.0) — 받은 값: ${JSON.stringify(version)}`);
  }
  if (!out) throw new BuildError('--out <dir>이 필요하다.');
  if (!binding) throw new BuildError('--binding <dir>이 필요하다 — 빌드는 바인딩 검증(pending 잔존·4분류)을 통과해야 한다.');
  if (options.room2Version !== undefined && !/^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(String(options.room2Version))) {
    throw new BuildError(`--room2-version은 영문·숫자·.·_·-로 된 값이다 — 받은 값: ${JSON.stringify(options.room2Version)}`);
  }
  if (options.mobileViewport !== undefined && !/^\d{2,4}x\d{2,4}$/.test(String(options.mobileViewport))) {
    throw new BuildError(`--mobile-viewport는 WxH 정수 형식이다(예: 393x852) — 받은 값: ${JSON.stringify(options.mobileViewport)}`);
  }
  if (options.headlessTimeout !== undefined && !(/^\d+$/.test(String(options.headlessTimeout)) && Number(options.headlessTimeout) >= 1 && Number(options.headlessTimeout) <= 3600)) {
    throw new BuildError(`--headless-timeout은 1~3600 사이의 정수(초)다(기본 180) — 받은 값: ${JSON.stringify(options.headlessTimeout)}`);
  }
  if (options.desc && options.descDir) {
    throw new BuildError('--desc와 --desc-dir은 함께 쓰지 않는다 — 흐름 A는 --desc <spec-verify export JSON>, 흐름 B는 --desc-dir <기획섹션 폴더>.');
  }
  const hasDesc = !!(options.desc || options.descDir);
  // 빌드 ID — 모든 빌드(§4-8 "발행 안전"): HANDOFF 새 방식 표시·옆 사본·발행 기록·예외 승인 기록이 같은 값을 쓴다. 파일을 옮기기 전에 정한다.
  const buildId = crypto.randomUUID();
  // 흐름 B(--desc-dir, 계약 §4A-6 결정 2026-11-06 flow-b-pilot): 디스크립션은 퍼블과 같은 버전이다 — 별도 기획서 버전이 없으므로 --room2-version을 받지 않는다.
  // 리뷰 문서 머리·HANDOFF에는 "기준 기획서" 대신 "디스크립션: 퍼블과 함께 작성(흐름 B)"를 쓰고, ls-binding의 room2는 이 퍼블 버전이다.
  if (options.descDir && options.room2Version !== undefined) {
    throw new BuildError('흐름 B(--desc-dir)는 디스크립션이 퍼블과 같은 버전이다 — --room2-version을 쓰지 않는다(계약 §4A-6). 리뷰 문서 머리·HANDOFF에는 "디스크립션: 퍼블과 함께 작성(흐름 B)"로 적힌다.');
  }
  if (options.desc && options.room2Version === undefined) {
    // §4-8 추가 세부 ⑥: room2=unknown은 ls-binding의 목적(어느 기획서 버전을 합성했는가)을 무너뜨린다
    throw new BuildError('--desc가 있으면 --room2-version <기획섹션 기획서 버전>이 필요하다(리뷰 문서 ls-binding의 room2).');
  }
  if (options.inline && options.noInline) throw new BuildError('--inline과 --no-inline은 함께 쓸 수 없다.');
  if (!hasDesc && (options.room2Version !== undefined || options.inline || options.noInline || options.headless || options.mobileViewport !== undefined)) {
    throw new BuildError('--room2-version·--inline·--no-inline·--headless·--mobile-viewport는 리뷰 문서 옵션이다 — --desc 또는 --desc-dir과 함께 쓴다(임시 퍼블리싱 파일에는 리뷰 문서가 없다).');
  }
  // 리뷰 문서는 기본으로 한 파일(--inline)이다 — 채널 폴더를 읽지 않으므로 이후 수정이 이전 버전 리뷰 문서에 보이지 않는다(§4-8 "빌드 보강" 버전 고정, F-20).
  // 끄려면 --no-inline(라이브러리 호출은 inline: false). 임시 인계본(--desc 없음)에는 리뷰 문서가 없다.
  const inline = hasDesc && !options.noInline && options.inline !== false;

  // --prev(계약 §4-8 "내보내기 폴더", 2026-10-25): 내보내기 폴더(`{종류}_v{버전}/`)를 주면 그 안의 퍼블리싱 파일 폴더 하나, 퍼블리싱 파일 폴더를 직접 주면 그대로 —
  // 이전 배치(`out/` 바로 아래에 나란히)의 퍼블리싱 파일 폴더도 그대로 받는다. 안에 없거나 둘 이상이면 거부(이유).
  let prevDir = null;
  if (options.prev) {
    if (!fs.existsSync(path.join(options.prev))) throw new BuildError(`--prev 폴더가 없다: ${options.prev}`);
    const rp = publication.resolveHandoffDir(options.prev);
    if (!rp.ok) throw new BuildError(`--prev 거부 — ${rp.reason}. 산출물을 만들지 않았다.`);
    prevDir = rp.handoffDir;
  }
  // --prev 일관성(계약 §3-4-5): 변경 목록이 읽는 이전 퍼블리싱 파일의 파일 목록·해시를 **시작에** 잡고(체크포인트 대조보다 먼저) 공개 직전에 다시 대조한다
  const prevBefore = prevDir ? snapshotPrev(prevDir) : null;

  // 검토본(계약 §3-4-5, 2026-10-03): `--desc --draft`는 리뷰 문서·임시 인계본을 `-draft` 이름으로 만들고 미검증을 경고로 허용한다
  const isDraft = !hasDesc || !!options.draft;
  // 체크포인트(계약 §3-4-5): 현재 입력이 작업 토큰의 마지막 빌드 전 체크포인트와 같아야 시작한다 — 기획 입력(--desc·--desc-dir)도 대조한다
  const guardData = { desc: options.desc, descDir: options.descDir, channelDir, version };
  const checkpoint = guard.assertCheckpoint('build:start', guardData);
  const accepted = parseAccepted(options, checkpoint, hasDesc && !isDraft);

  const unverifiedLeft = checkpoint ? checkpoint.unverified.filter((u) => !accepted.some((a) => a.id === u.id)).length : 0;

  // 잔여물: 자동 정리하지 않는다(바인딩 CLI의 오래된 잠금과 같은 원칙). 내보내기 폴더 층은 이름이 정해진 뒤(아래) 본다
  if (fs.existsSync(out)) {
    const leftovers = fs.readdirSync(out).filter((n) => LEFTOVER_RE.test(n));
    if (leftovers.length) {
      throw new BuildError(`--out에 이전 빌드 잔여물이 있다 — 사람이 확인 후 삭제: ${leftovers.join(', ')}`, { leftovers });
    }
  }

  // 채널 범위(§4-5 screenPrefixes → §4-8 "①~⑥ 모두 … 모든 단계에 전달"): 빌드 시작에 한 번 읽는다.
  // 파일이 없거나 틀리면 null — 구조 실패는 pub-verify가 보고한다.
  const scope = readScope(channelDir);
  const scopeMismatch = (label, got) =>
    new BuildError(`검증 단계의 퍼블 범위가 다르다(빌드 시작 structure.yml screenPrefixes [${(scope || []).join(', ')}] / ${label} [${(got || []).join(', ')}]) — 검증 중 structure.yml이 바뀌었다, 재시도. 산출물을 만들지 않았다.`);

  // 흐름 B(--desc-dir) 사전 검증(§4-8 "`--desc-dir` 사전 검증", 2026-09-27):
  // desc-verify check --binding(빌드용) → 실패면 중단 → desc-verify export(§4B-3 JSON) → 두 결과의 원본 해시 대조.
  // 흐름 A(--desc <json>)는 원본이 없으므로 사전 검증 없이 교차 검증 ④ⓑ의 제목 대조로만 덮는다.
  let descCheck = null;
  let descFile = options.desc;
  if (options.descDir) {
    descCheck = runDescCheck(options.descDir, binding, options.bindingCli, hooks, scope);
    if (hooks.afterDescCheck) hooks.afterDescCheck(descCheck);
    if (!sameScope(descCheck.scope, scope)) throw scopeMismatch('desc-verify check', descCheck.scope);
    const exported = exportDescDir(options.descDir, hooks, options.expect);
    if (hooks.afterDescExport) hooks.afterDescExport(exported);
    if (!descCheck.sourceHash || !exported.sourceHash || descCheck.sourceHash !== exported.sourceHash) {
      throw new BuildError(
        `검증 중 원본이 바뀌었다 — 재시도(desc-verify check 원본 해시 ${descCheck.sourceHash || '(없음)'} / export ${exported.sourceHash || '(없음)'}). 산출물을 만들지 않았다.`
      );
    }
    descFile = exported.file;
  }

  // 7. 빌드용 검증(pub-verify check --binding, --operation 없음)
  const verify = runPubVerify(channelDir, binding, options.bindingCli);
  if (hooks.afterPubVerify) hooks.afterPubVerify(verify);
  if (!verify.ok) {
    throw new BuildError('pub-verify(빌드용) 실패 — 산출물을 만들지 않았다:\n- ' + verify.failures.join('\n- '), { verify });
  }
  if (!sameScope(verify.scope, scope)) throw scopeMismatch('pub-verify', verify.scope);

  const model = channelLib.loadChannel(channelDir);
  const modelScope = channelLib.screenPrefixesOf(model.structure);
  if (!sameScope(modelScope, scope)) throw scopeMismatch('빌드 퍼블 폴더 읽기', modelScope);
  const channel = model.structure.channel;
  let desc = descFile ? readDesc(descFile) : null;
  // 종류별 추출(계약 §2-1, 2026-10-23): 프로젝트 기획서에는 Front·Admin 화면이 모두 있다 — 이 퍼블 종류 접두어 화면의 디스크립션만 쓴다.
  // 기록의 다른 종류 접두어 화면은 조용히 빼고 개수만 보고한다(오류 아님). 어느 종류에도 없는 접두어 화면은 남겨 두어 교차 검사 ③이 오류로 잡는다.
  const projectRoot = guard.projectRoot();
  const kindScope = kindScopeOf(projectRoot, channelDir, channel);
  let specScope = null;
  if (desc && kindScope) {
    const f = filterDescToKind(desc, kindScope);
    desc = f.desc;
    specScope = { kind: kindScope.kind, prefixes: kindScope.prefixes, used: desc.order.length, excluded: f.excluded.length };
  }
  const specVersion = options.room2Version === undefined ? null : String(options.room2Version);
  const descMode = options.descDir ? 'publishing-first' : null; // 흐름 B 표시(HANDOFF front-matter descMode·리뷰 문서 meta ls-desc-mode)
  // 기준 기획서 버전 표시(계약 §2-1): 막지 않는다 — 기획서 파일(흐름 A)의 living-spec-version과 다르면 분명히 알린다
  const planVersion = kindScope ? planSpecVersion(projectRoot, kindScope.record) : null;
  const descPages = options.descDir ? readDescPages(options.descDir) : null;
  const draft = !desc || !!options.draft;
  const name = `${channel}_handoff_v${version}${draft ? '-draft' : ''}`;
  // 내보내기 폴더(계약 §4-8, 2026-10-25): 내보내기 한 번 = `--out` 아래 폴더 하나 — 그 안에 퍼블리싱 파일 폴더·퍼블리싱 화면·옆 사본(안의 이름은 그대로).
  // 발행 위치(발행 기록 outDir·백업·임시 폴더)는 이 폴더다 — 위치 풀기는 그대로 outDir + 이름.
  const exportName = publication.exportNameOf(name); // `{종류}_v{버전}[-draft]`
  const exportDir = path.join(out, exportName);
  if (fs.existsSync(exportDir)) {
    const leftovers = fs.readdirSync(exportDir).filter((n) => LEFTOVER_RE.test(n));
    if (leftovers.length) {
      throw new BuildError(`내보내기 폴더 ${exportName}에 이전 빌드 잔여물이 있다 — 사람이 확인 후 삭제: ${leftovers.join(', ')}`, { leftovers });
    }
  }
  const finalPath = path.join(exportDir, name);
  const reviewName = `${channel}_review_v${version}${draft ? '-draft' : ''}.html`; // 같은 버전 검사는 내보내기 폴더 이름별 — 미리보기용(-draft)이 있어도 최종본은 --force 없이
  const reviewPath = desc ? path.join(exportDir, reviewName) : null;
  const descCopyPath = desc ? path.join(exportDir, docs.descCopyName(name)) : null; // 옆 사본(퍼블리싱 파일 폴더 밖 — 퍼블리싱 파일에는 spec 흔적이 없다)
  const existing = [finalPath, reviewPath, descCopyPath].filter((t) => t && fs.existsSync(t));
  if (existing.length && !options.force) {
    throw new BuildError(`같은 버전의 내보내기 폴더가 이미 있다: ${exportDir} — 교체하려면 --force(퍼블리싱 파일·퍼블리싱 화면·옆 사본에 함께 적용)`);
  }

  // 발행 판정(계약 §4-8 "발행 안전"): 관문 세션이 있으면(하네스 프로젝트) --prev와 같은 이름의 기존 인계본을 발행 기록으로 판정한다 —
  // 미완성 발행·확인 필요는 비교 기준으로도, 같은 이름으로 덮을 대상으로도 쓰지 않는다(사람이 복구한 뒤에 다시 빌드).
  const refuseUnusable = (dir, what) => {
    if (!projectRoot) return;
    const j = publication.judge(dir, { root: projectRoot });
    // 원본이든 이름이 다른 복사본이든 "확인 필요"면 사용 보류(2026-10-13 `changelog-freeze-fix` 검토 — 복사 뒤 고친 복사본도 예외 없음).
    // 내용이 완료 기록과 같은 그대로의 복사본은 정상 판정이므로 쓸 수 있다.
    if (j.verdict === 'incomplete' || j.verdict === 'needs-check') {
      throw new BuildError(
        `${what} 거부 — ${path.basename(dir)}은 ${j.label}이다: ${j.reasons.join('; ')}. 사용을 차단한다 — 사람이 정상본을 정해 복구한 뒤(\`living handoff verify ${path.basename(dir)} --project <프로젝트>\`의 안내) 다시 빌드한다. 산출물을 만들지 않았다.`,
        { judgement: j }
      );
    }
    return j;
  };
  const prevJudgement = prevDir ? refuseUnusable(prevDir, '--prev 사용') : null;
  // 최종 내보내기의 --prev는 직전에 플랫폼에 올린 퍼블리싱 파일 폴더만이다(계약 §3-2-1 "--prev의 뜻", 2026-10-21) — 검토본(-draft)은 미리보기용이라 비교·연결 기준이 될 수 없다
  if (prevDir && !isDraft) {
    const pm = publication.readHandoffMeta(prevDir);
    if (pm && pm.draft === true) {
      throw new BuildError(`최종 내보내기의 --prev에 미리보기용(-draft) 폴더(${path.basename(publication.exportDirOf(prevDir) || prevDir)})를 줄 수 없다 — 미리보기용은 미리보기용이다. 직전에 플랫폼에 올린 내보내기 폴더(작업 폴더 out/의 최종본 \`{종류}_v{버전}/\` 또는 그 안의 퍼블리싱 파일 폴더, 없으면 플랫폼의 현재 버전을 받아 둔 것)를 비교 기준으로 준다. 그 퍼블 종류의 첫 업로드면 --prev 없이 내보낸다.`);
    }
  }
  // 직전 빌드 ID(계약 §3-2-1): --prev 인계본이 정상 발행본으로 판정됐을 때(관문 세션 밖이면 판정 없이 HANDOFF의 표시) 그 빌드 ID. 이전 형식 HANDOFF(표시 없음)·--prev 없음 = null.
  const prevBuildId = (() => {
    if (!prevDir) return null;
    const meta = publication.readHandoffMeta(prevDir);
    if (!meta || !meta.buildId) return null;
    if (prevJudgement && prevJudgement.verdict !== 'ok') return null;
    return String(meta.buildId);
  })();
  if (existing.length && options.force && projectRoot && fs.existsSync(finalPath)) refuseUnusable(finalPath, '같은 이름 재발행');
  // --prev의 디스크립션 사본(옆 파일) 짝 확인: 이전 HANDOFF의 (빌드 ID·사본 해시)와 맞을 때만 비교한다. 빌드 시작·발행 직전에 다시 대조한다.
  const prevDesc = prevDir ? publication.readPairedDesc(prevDir) : null;

  // 바인딩 상태 일관성(§4-8 ②): pub-verify가 통과시킨 revision/hash와 지금 읽는 레지스트리·로그가 같아야 한다
  if (hooks.beforeRegistryRead) hooks.beforeRegistryRead();
  let registry;
  try {
    registry = JSON.parse(fs.readFileSync(path.join(binding, 'registry.json'), 'utf8'));
  } catch (err) {
    throw new BuildError(`바인딩 레지스트리를 읽지 못했다 — 확인·복구 후 재시도(§4-7-4): ${err.message}`);
  }
  if (descCheck) {
    // 흐름 B: desc-verify check·pub-verify·빌드 자신의 레지스트리 읽기 — 셋이 모두 같아야 한다(누락도 진행 불가)
    compareBindingStates([
      { label: 'desc-verify check', revision: descCheck.bindingRevision, hash: descCheck.bindingHash },
      { label: 'pub-verify', revision: verify.bindingRevision, hash: verify.bindingHash },
      { label: '빌드 레지스트리', revision: registry.revision, hash: registry.hash }
    ]);
  } else {
    compareBindingStates([
      { label: 'pub-verify', revision: verify.bindingRevision, hash: verify.bindingHash },
      { label: '빌드 레지스트리', revision: registry.revision, hash: registry.hash }
    ]);
  }
  if (hooks.beforeLogRead) hooks.beforeLogRead();
  let logEvents;
  try {
    logEvents = readLog(path.join(binding, 'binding.log.jsonl'));
  } catch (err) {
    throw new BuildError(`바인딩 로그를 읽지 못했다 — 확인·복구 후 재시도(§4-7-4): ${err.message}`);
  }
  if (logEvents.length !== registry.revision) {
    throw new BuildError(`로그 길이와 revision 불일치(로그 이벤트 ${logEvents.length}개 / 레지스트리 revision ${registry.revision}) — 읽는 사이 바인딩이 바뀌었다. 산출물을 만들지 않았다.`);
  }
  const bindingInfo = { revision: registry.revision, hash: registry.hash };

  // 빌드 교차 검증(§4-8 정의 ①~⑥): 최종 인계본에서만, pub-verify 통과 뒤·산출물 생성 전. 실패는 산출물 없음.
  // ①②③④는 읽어 둔 로그·레지스트리로, ⑤·⑥은 바인딩 CLI `pending --room 2|3 --scope` 결과만으로 판정한다. 모두 채널 범위 안.
  let cross = null;
  if (desc) {
    cross = crossCheck({ model, desc, registry, events: logEvents, descPages, scope: kindScope ? kindScope.prefixes : scope, registered: kindScope ? kindScope.registered : null, kindLabel: kindScope ? kindScope.label : null });
    const pendingArgs = { binding, bindingCli: options.bindingCli, scope, revision: bindingInfo.revision };
    const reverse = pendingCheck('reverse', pendingArgs, hooks);
    const forward = pendingCheck('forward', pendingArgs, hooks);
    const failures = [...cross.failures, ...reverse, ...forward];
    if (failures.length) {
      throw new BuildError('빌드 교차 검증 실패 — 산출물을 만들지 않았다:\n- ' + failures.join('\n- '), { cross: failures });
    }
    cross.passed.push({ rule: REVERSE_RULE.rule, label: REVERSE_RULE.label });
    cross.passed.push({ rule: FORWARD_RULE.rule, label: FORWARD_RULE.label });
  }

  fs.mkdirSync(out, { recursive: true });
  const madeExportDir = !fs.existsSync(exportDir); // 이 빌드가 만든 내보내기 폴더 — 발행 전에 실패하면 빈 폴더를 남기지 않는다
  fs.mkdirSync(exportDir, { recursive: true });
  // 임시 폴더 안에서 퍼블리싱 파일(handoff/)과 퍼블리싱 화면(review.html)을 분리해 완성한다 —
  // data-m을 담은 리뷰 HTML이 퍼블리싱 파일 폴더에 한순간도 들어가지 않는다(§4-8 공동 발행). 임시 폴더는 내보내기 폴더 안(발행 위치와 같은 층).
  const tmpRoot = path.join(exportDir, `.tmp-${crypto.randomUUID()}`);
  const tmpPath = path.join(tmpRoot, 'handoff');
  const tmpReview = path.join(tmpRoot, 'review.html');
  let warnings = [];
  let reviewResult = null;
  let headlessResult = null;
  let published = { cleanupNeeded: [] };
  let descCopy = null; // 옆 사본 { path, sha256 } — 디스크립션 빌드만
  try {
    fs.mkdirSync(tmpRoot);
    fs.mkdirSync(tmpPath);
    // 8. 인계본: spec/ 제외 복사, HTML에서 data-m·data-screen-id 제거, 캐시 버스팅 통일
    const copied = [];
    for (const file of model.files) {
      if (file === 'spec' || file.startsWith('spec/')) continue;
      const target = path.join(tmpPath, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (/\.html?$/i.test(file)) {
        let html = strip(fs.readFileSync(path.join(channelDir, file), 'utf8'));
        if (model.structure.cacheBusting === 'query') html = transform.cacheBust(html, version, file);
        fs.writeFileSync(target, html);
      } else {
        fs.copyFileSync(path.join(channelDir, file), target);
      }
      copied.push(file);
    }

    // 디스크립션 옆 사본(§4-8 "빌드 보강" 2026-10-13): 이 빌드가 검증하고 사용한 디스크립션 내보내기를 **읽은 바이트 그대로**(겉 JSON의 `desc` 문자열) 빌드 ID와 함께
    // (종류별 추출 뒤 — 계약 §2-1, 2026-10-23: 기획서에 다른 퍼블 종류 화면이 있으면 그 화면을 뺀 이 종류의 내보내기. 다음 빌드의 CHANGELOG도 같은 종류끼리 비교한다)
    // 인계본 **폴더 밖** 같은 출력 위치의 `{인계본 이름}.desc.json`으로 남긴다(다시 내보내지 않는다 — 빌드 입력 대조에 쓴 것과 같다). 임시 위치에서 만들어 해시를
    // 파일을 옮기기 **전에** HANDOFF에 적는다. 다음 빌드의 CHANGELOG "바뀐 내용"(정책·동작 변경)이 이 사본과 짝을 확인한 뒤 비교한다.
    const tmpDescCopy = path.join(tmpRoot, 'desc.json');
    if (desc) {
      fs.writeFileSync(tmpDescCopy, publication.sidecarContent({ buildId, channel, version, draft, descText: desc.text }));
      descCopy = { path: tmpDescCopy, sha256: publication.itemHash(tmpDescCopy) };
    }

    // 출력 1: 리뷰 문서(--desc가 있을 때만)
    const builtAt = toIso(now());
    const extraPassed = cross ? cross.passed.slice() : [];
    const extraWarnings = [];
    const bare = (v) => String(v).replace(/^v/i, ''); // 기획서 meta는 `v1.1`, --room2-version은 `1.1` — 앞의 v만 다르면 같은 버전
    if (desc && specVersion && planVersion && bare(planVersion) !== bare(specVersion)) {
      extraWarnings.push(`기준 기획서 버전 표시 — 기획서 파일은 ${planVersion}인데 이 내보내기는 ${specVersion} 기준으로 표시한다(--room2-version). 막지 않는다 — 기준 버전이 맞는지 확인한다(계약 §2-1).`);
    }
    if (desc) {
      const assembleInput = {
        model,
        desc: { order: desc.order, screens: desc.screens },
        descRaw: desc.raw,
        version,
        // 빌드 ID 표시(계약 §3-2-1 "묶음 일관성"): 리뷰 문서에도 HANDOFF·옆 사본과 같은 빌드 ID를 적는다 — 플랫폼 업로드가 짝을 확인한다
        buildId,
        room2Version: descMode ? version : options.room2Version, // 흐름 B: 디스크립션 = 이 퍼블 버전
        descMode,
        builtAt,
        reviewDir: exportDir,
        inline,
        mobileViewport: options.mobileViewport,
        rewriteInline: hooks.rewriteInline,
        draftNotice: draft ? `미리보기용(-draft)·미검증 ${unverifiedLeft}건` : null
      };
      // 검증 통과 직후·인라인 읽기 직전(테스트 주입점) — 여기서 자원이 바뀌어도 인라인 단계가 읽기 직전에 다시 판정한다
      if (hooks.beforeInline) hooks.beforeInline();
      try {
        reviewResult = review.assembleReview(assembleInput);
      } catch (err) {
        if (err instanceof review.InlineError) throw new BuildError(`--inline 실패 — 산출물을 만들지 않았다: ${err.message}`);
        throw err;
      }
      if (inline && reviewResult.inline.local.length) {
        throw new BuildError('--inline 단일 파일 검사 실패 — 로컬 자원 참조가 남았다:\n- ' + reviewResult.inline.local.join('\n- '), { local: reviewResult.inline.local });
      }
      fs.writeFileSync(tmpReview, reviewResult.html);
      extraPassed.push({ rule: 'review', label: `리뷰 문서 조립(\`${reviewName}\`, 화면 ${reviewResult.pages.length}개${inline ? ', --inline 단일 파일 검사 통과' : ''})` });
      if (!inline) extraWarnings.push('버전 고정 안 됨 — --no-inline: 리뷰 문서가 퍼블 폴더(<base href>)를 그대로 읽는다. 이후 퍼블 수정이 이 버전 리뷰 문서의 화면에도 보인다(단일 파일 --inline이 기본이다).');
      reviewResult.warnings.forEach((w) => extraWarnings.push(w));

      // headless(§4-8): Playwright가 있을 때만. 없거나 --headless가 없으면 "headless 미실행"을 남긴다
      if (options.headless) {
        // 결과 분류(§4-8 ⓐ~ⓔ): ⓐ 패키지 없음만 경고로 계속하고, 나머지는 모두 빌드 실패
        headlessResult = runHeadlessCheck(assembleInput, tmpRoot, reviewResult, hooks, (options.headlessTimeout === undefined ? 180 : Number(options.headlessTimeout)) * 1000);
        if (headlessResult.ran) extraPassed.push({ rule: 'headless', label: `리뷰 문서 headless 검사(화면·상태·오버레이 ${headlessResult.visited}곳 진입, JS 에러 0)` });
        else extraWarnings.push(`headless 미실행 — ${headlessResult.message}`);
      } else {
        extraWarnings.push('headless 미실행 — --headless를 주지 않았다(리뷰 문서 JS 에러·시나리오 실행은 검사하지 않았다).');
      }
    }

    if (checkpoint) {
      extraPassed.push({ rule: 'checkpoint', label: `체크포인트 ${checkpoint.id}(빌드 전, ${checkpoint.countsLabel})와 입력 동일` });
      if (draft && checkpoint.obligations && checkpoint.obligations.problem) {
        extraWarnings.push(`확인 의무 장부: ${checkpoint.obligations.problem}(${desc ? '미리보기용(-draft)이라' : '임시 퍼블리싱 파일이라'} 허용 — 최종 퍼블리싱 파일은 거부)`);
      }
      // 반영 항목(§4-12): 검토본은 경고·목록, 최종본은 parseAccepted가 거부한다(예외 승인으로 넘기지 못한다)
      const rv = checkpoint.reflections;
      if (draft && rv && (rv.blocking.length || rv.pairBlocking.length)) {
        extraWarnings.push(`닫히지 않은 반영 항목 ${rv.blocking.length}건${rv.pairBlocking.length ? `·닫히지 않은 짝 ${rv.pairBlocking.length}건` : ''}(${desc ? '미리보기용(-draft)이라' : '임시 퍼블리싱 파일이라'} 허용 — 최종 퍼블리싱 파일은 거부, 예외 승인으로 넘기지 못한다): ${[...rv.blocking.map((b) => `${b.id} ${b.queueItemId}(${b.label})`), ...rv.pairBlocking.map((p) => `짝 ${p.commentId}: ${p.members.map((m) => `${m.id} ${m.label}`).join(' / ')}`)].join(', ')}`);
      }
      if (draft && checkpoint.unverified.length) {
        extraWarnings.push(`미검증(열린 확인 의무) ${checkpoint.unverified.length}건(${desc ? '미리보기용(-draft)이라' : '임시 퍼블리싱 파일이라'} 허용 — 최종 퍼블리싱 파일은 거부 또는 항목별 --accept-unverified): ${checkpoint.unverified.map((u) => `${u.id} "${u.text}"${u.reopened ? '(재개방)' : ''}`).join(', ')}`);
      }
    }

    // 디자인 이후 표시 누락 경고(§4-12, 2026-10-14): 퍼블 페이지와 대응이 확인된 화면인데 기획서 article에 data-spec-designed가 없으면 알린다(막지 않는다).
    // 대응을 확인할 수 없는 화면은 세지 않는다. 하네스 프로젝트(관문 세션)에서만 — 기획서 경로를 프로젝트 기록에서 알 수 있다.
    if (projectRoot) {
      try {
        const designedLib = require('../../living/lib/designed');
        const projRec = require('../../living/lib/record').readRecord(projectRoot).record;
        const miss = projRec ? designedLib.missing(projectRoot, projRec, { name: channel, dir: path.resolve(channelDir) }) : null;
        if (miss && miss.screens.length) extraWarnings.push(designedLib.message(miss));
      } catch (_) {
        /* 경고용 확인이 실패해도 빌드는 막지 않는다 */
      }
    }

    // 9·10. HANDOFF.md, CHANGELOG.md — 빌드 ID(모든 빌드)와 옆 사본 해시가 새 방식 표시다(§4-8 "발행 안전"). 빌드 ID는 위에서 정했고 HANDOFF를 쓰기 전이라
    // 산출물 지문(HANDOFF 포함)이 ID를 담아도 순환이 없다.
    const handoff = docs.renderHandoff({
      checkpoint,
      buildId,
      prevBuildId,
      descCopy,
      acceptedUnverified: accepted,
      unverifiedCount: isDraft ? unverifiedLeft : accepted.length,
      reviewDraft: !!(desc && draft),
      unverifiedLeft,
      model,
      version,
      channel,
      draft,
      builtAt,
      binding: bindingInfo,
      notes: channelLib.collectNotes(model),
      desc: desc ? desc.screens : null,
      specVersion,
      specScope,
      descMode,
      descCount: desc ? desc.order.length : 0,
      verify: { passed: [...(verify.passed || []), ...extraPassed], warnings: [...(verify.warnings || []), ...extraWarnings] },
      handoffFiles: [...copied, ...docs.DOC_FILES].sort()
    });
    warnings = [...extraWarnings, ...handoff.warnings];
    fs.writeFileSync(path.join(tmpPath, 'HANDOFF.md'), handoff.text);
    // 변경 내역(§4-8 출력 4 "사람이 읽는 형식", 2026-11-17): 작성 경고(설명 없는 수정·주석 버전)는 파일이 아니라 빌드 경고로 — 막지 않는다
    const changelog = docs.renderChangelog({
      draft: isDraft,
      version, channel, prevDir: prevDir || null, newDir: tmpPath,
      // 화면 페이지 → 화면 ID·이름("바뀐 내용"의 화면 묶기·"바뀐 곳"의 머리)
      pages: model.pages.filter((p) => !p.preview).map((p) => ({ file: p.file, screenId: p.screenId })), names: desc ? desc.screens : null,
      descCompare: prevDir ? { hasDesc: !!desc, next: desc ? { order: desc.order, screens: desc.screens } : null, prev: prevDesc } : null
    });
    warnings.push(...changelog.warnings);
    fs.writeFileSync(path.join(tmpPath, 'CHANGELOG.md'), changelog.text);

    // 자기 검증: 제거 후 spec 흔적이 남으면 실패
    const problems = selfVerify(tmpPath, version, model.structure.cacheBusting === 'query');
    if (problems.length) throw new BuildError('인계본 자기 검증 실패 — 산출물을 만들지 않았다:\n- ' + problems.join('\n- '), { problems });

    // 공개 직전 재검증(§4-8 ③): 빌드용 binding verify를 다시 돌려 ok이고 revision/hash가 최초 검증값과 같아야 한다.
    // 검증 → rename 사이의 창은 남는다(§8 알려진 한계) — 이 재확인이 창을 줄일 뿐 없애지는 못한다.
    if (hooks.beforePublishCheck) hooks.beforePublishCheck();
    // 공개 직전 입력 재확인(계약 §3-4-5): 체크포인트 스냅숏과 다르면 산출물을 만들지 않는다
    guard.assertCheckpoint('build:publish', guardData);
    if (prevBefore) {
      const prevDiffs = filesDiff(prevBefore, snapshotPrev(prevDir));
      if (prevDiffs.length) {
        throw new BuildError(`공개 직전 --prev 폴더 재확인 실패 — 빌드 중 이전 인계본이 바뀌었다(CHANGELOG의 비교 기준). 산출물을 만들지 않았다: ${prevDiffs.slice(0, 10).join(', ')}`);
      }
    }
    if (prevDesc) {
      const again = publication.readPairedDesc(prevDir);
      if (again.state !== prevDesc.state || again.fileSha !== prevDesc.fileSha) {
        throw new BuildError('공개 직전 --prev 디스크립션 사본 재확인 실패 — 빌드 중 이전 버전의 옆 사본(또는 그 짝)이 바뀌었다(CHANGELOG 설명 변경의 비교 기준). 산출물을 만들지 않았다.');
      }
    }
    const recheck = verifyWithBinding(extractIds(model), { dir: binding, room: 3, cli: options.bindingCli, scope });
    if (!recheck.ok || recheck.revision !== bindingInfo.revision || recheck.hash !== bindingInfo.hash) {
      throw new BuildError(
        '공개 직전 바인딩 재검증 실패 — 산출물을 공개하지 않았다' +
          (recheck.ok ? `(revision ${bindingInfo.revision} → ${recheck.revision}, hash ${bindingInfo.hash} → ${recheck.hash}):` : ':') +
          '\n- ' + (recheck.failures.length ? recheck.failures.join('\n- ') : '검증 시점과 revision/hash가 다르다.'),
        { recheck }
      );
    }

    // 예외 승인 기록 순서(계약 §3-4-5 확인 의무 장부 "빌드", 2026-10-08 정정): 산출물이 임시 위치에 완성돼 지문이 정해졌으니
    // ① 승인 대상 전부를 장부에 **완료까지** 기록한다(대상이 장부에 없거나 열린 의무가 아니면 기록하지 않고 여기서 중단 — 건너뛰지 않는다)
    // ② **발행 직전 현재 장부를 다시 읽어** 승인 기록·장부 상태(손상·유실·불명·판정 보류 아님)를 확인한다(시작 때 읽어 둔 값으로 판정하지 않는다)
    // ③ 그 뒤에야 발행한다. 장부 기록 없이 발행된 인계본은 생기지 않는다(②에서 어긋나면 임시 산출물을 지우고 발행하지 않는다).
    // 예외 승인은 의무를 닫지 않는다 — 이 빌드 한 번(버전 이름 + 입력 지문 + 산출물 지문 + 빌드 id)의 기록이다.
    if (accepted.length) {
      guard.recordBuild({
        accepted,
        build: { version, name, review: reviewPath ? reviewName : null, at: accepted[0].at, output: outputFingerprint(tmpPath, desc ? tmpReview : null, name), id: buildId, outDir: exportDir }
      });
    }
    if (hooks.beforeLedgerRecheck) hooks.beforeLedgerRecheck();
    if (accepted.length || !draft) guard.verifyBuild({ accepted, final: !draft, version });

    // 발행(계약 §4-8 "발행 안전"): 의도 기록 → 같은 이름 기존 산출물을 이름만 바꿔 백업 → 산출물 전부 이동·해시 확인 → 완료 기록 → 백업 정리.
    // 산출물 목록은 빌드마다 다르다(디스크립션 빌드 = 인계본 + 리뷰 문서 + 옆 사본, 임시 빌드 = 인계본 하나).
    published = publish(
      [
        { kind: 'handoff', tmp: tmpPath, final: finalPath, sha: publication.itemHash(tmpPath) },
        ...(desc ? [{ kind: 'review', tmp: tmpReview, final: reviewPath, sha: publication.itemHash(tmpReview) }, { kind: 'desc', tmp: tmpDescCopy, final: descCopyPath, sha: descCopy.sha256 }] : [])
      ],
      exportDir,
      rename,
      {
        buildId, prevBuildId, name, channel, version, draft, outDir: recordedOutDir(projectRoot, exportDir), tmpName: path.basename(tmpRoot), hooks, record: (entry) => guard.recordPublish(entry),
        room2Version: specVersion,
        specVersion, // 기준 기획서 버전(계약 §2-1 — 정식 필드, room2Version은 옛 이름으로 함께 남긴다). 흐름 B는 null(디스크립션 = 퍼블 버전)
        ...(descMode ? { descMode } : {}),
        sources: guard.sourceRecord({ channel }) // 빌드별 화면 소스 지문(§4-8, 2026-10-12) — 체크포인트 스냅숏 값, 관문 세션이 없으면 null
      }
    );
    // 최종 발행 뒤: 반영됨 항목에 처음 들어간 최종 빌드 버전을 기록한다(§4-12) — 발행은 끝났으므로 실패는 경고로 알린다
    if (!draft) {
      try {
        guard.recordIncluded({ channel, version, buildId });
      } catch (err) {
        warnings.push(`반영 항목의 포함 버전 기록 실패(발행은 끝났다 — 다음 장부 쓰기 때 다시 기록되지 않는다, 사람이 확인): ${err.message}`);
      }
    }
    if (published.cleanupNeeded.length) {
      warnings.push(`정리 필요 — 새 발행본은 완료 기록까지 끝나 유지했지만 이전 백업을 지우지 못했다(사람이 확인 후 삭제·이동): ${published.cleanupNeeded.map((c) => `${c.path}(${c.error})`).join(', ')}`);
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch (err) {
    if (fs.existsSync(tmpRoot)) fs.rmSync(tmpRoot, { recursive: true, force: true });
    // 이 빌드가 만든 내보내기 폴더가 비었으면(발행 전 실패·되돌림) 지운다 — 백업·미완성 흔적이 남았으면 그대로 둔다(사람이 복구)
    try {
      if (madeExportDir && fs.existsSync(exportDir) && !fs.readdirSync(exportDir).length) fs.rmdirSync(exportDir);
    } catch (_) {
      /* 지우지 못하면 빈 폴더가 남을 뿐 */
    }
    throw err;
  }

  return {
    ok: true,
    output: finalPath,
    exportDir,
    name,
    channel,
    version,
    draft,
    buildId,
    prevBuildId,
    descCopy: descCopyPath ? { output: descCopyPath, name: path.basename(descCopyPath), sha256: descCopy.sha256 } : null,
    cleanupNeeded: published.cleanupNeeded.map((c) => c.path),
    review: reviewPath
      ? { output: reviewPath, name: reviewName, screens: reviewResult.pages.length, descHash: reviewResult.descHash, inline, frozen: reviewResult.freeze.frozen, mismatches: reviewResult.mismatches }
      : null,
    headless: desc ? headlessResult || { ran: false, reason: '--headless를 주지 않았다' } : null,
    bindingRevision: bindingInfo.revision,
    bindingHash: bindingInfo.hash,
    checkpoint: checkpoint ? { id: checkpoint.id, counts: checkpoint.counts, unverified: checkpoint.unverified.map((u) => u.id), acceptedUnverified: accepted.map((a) => a.id) } : null,
    scope,
    verify: { mode: verify.mode, passed: (verify.passed || []).map((p) => p.rule), warnings: verify.warnings || [] },
    warnings
  };
}

/** --prev 폴더의 파일 목록·해시(체크포인트 스냅숏과 같은 `inputFiles`). */
function snapshotPrev(prev) {
  const abs = path.resolve(prev);
  return inputFiles(path.dirname(abs), path.basename(abs), {
    escape: (rel, real) => new BuildError(`--prev 안의 ${rel}가 폴더 밖(${real})을 가리킨다 — 산출물을 만들지 않았다.`)
  });
}

function filesDiff(a, b) {
  const out = [];
  for (const f of Object.keys(a)) {
    if (!(f in b)) out.push(`삭제 ${f}`);
    else if (a[f] !== b[f]) out.push(`변경 ${f}`);
  }
  for (const f of Object.keys(b)) if (!(f in a)) out.push(`추가 ${f}`);
  return out;
}

/**
 * 미검증 정책(계약 §3-4-5): 임시 인계본은 경고로 허용, 최종 인계본(--desc·--desc-dir)은 미검증 0건이 기본 —
 * `--accept-unverified <항목,…> --confirmed-by <이름>`으로 항목별로만 승인한다(일괄 승인 없음). 반환: 승인 목록 [{id, text, by, at}].
 */
function parseAccepted(options, checkpoint, final) {
  const raw = options.acceptUnverified;
  const ids = raw === undefined ? [] : String(raw).split(',').map((s) => s.trim()).filter(Boolean);
  if (raw !== undefined && !ids.length) throw new BuildError('--accept-unverified에는 미검증 항목 id 목록이 필요하다(일괄 승인 없음).');
  if (ids.some((id) => ['all', '*'].includes(id))) throw new BuildError('--accept-unverified는 항목별로만 승인한다 — 일괄 승인(all·*)은 없다.');
  if (ids.length && (typeof options.confirmedBy !== 'string' || !options.confirmedBy.trim())) throw new BuildError('--accept-unverified에는 --confirmed-by <이름>이 필요하다.');
  if (!ids.length && options.confirmedBy !== undefined) throw new BuildError('--confirmed-by는 --accept-unverified와 함께 쓴다.');
  if (ids.length && !checkpoint) throw new BuildError('--accept-unverified: 체크포인트가 없는 빌드다(관문을 거치지 않았다).');
  // 확인 의무 장부(계약 §3-4-5, 2026-10-08): 미검증 = 빌드 채널 장부의 열린 의무. 장부가 없거나 불명·손 편집이면 최종본은 거부
  const ledger = checkpoint && checkpoint.obligations;
  if (final && ledger && ledger.state !== 'started') {
    throw new BuildError(
      `최종 퍼블리싱 파일 거부 — 확인 의무 장부: ${ledger.problem || ledger.state}. ` +
        (ledger.state === 'damaged'
          ? '`living obligations restore --confirmed-by <이름> --evidence "<메모>"`로 쓰기 기록의 마지막 완료 내용을 복원한 뒤 다시 빌드한다. '
          : ledger.state === 'pending'
            ? '`living obligations resolve-intent (--adopt | --discard) --confirmed-by <이름> --evidence "<메모>"`로 끊긴 쓰기 의도를 결정한 뒤 다시 빌드한다(미리보기용 `--draft`·임시 퍼블리싱 파일은 경고로 만들 수 있다). '
            : ledger.state === 'lost'
            ? '`living obligations resurvey`로 화면마다 재조사를 마친 뒤 다시 빌드한다(미리보기용 `--draft`·임시 퍼블리싱 파일은 경고로 만들 수 있다). '
            : '해소한 뒤 다시 빌드한다(미리보기용 `--draft`·임시 퍼블리싱 파일은 경고로 만들 수 있다). ') +
        '산출물을 만들지 않았다.'
    );
  }
  // 판정 불가(알 수 없는 지문 방식 버전 — §3-4-5 "항목 종류와 지문 버전"): 추정하지 않는다 — 최종본 거부, 예외 승인 대상도 아니다
  const undet = checkpoint && checkpoint.undeterminable ? checkpoint.undeterminable : [];
  const undetAccepted = ids.filter((id) => undet.some((u) => u.id === id));
  if (undetAccepted.length) throw new BuildError(`--accept-unverified ${undetAccepted.join(',')}: 판정 불가 의무(알 수 없는 지문 방식 버전)는 예외 승인으로 넘기지 못한다.`);
  if (final && undet.length) {
    throw new BuildError(`최종 퍼블리싱 파일 거부 — 판정 불가 확인 의무 ${undet.length}건(알 수 없는 지문 방식 버전 — 추정하지 않는다): ${undet.map((u) => `${u.id} "${u.text}"`).join(', ')}. 장부 기록을 사람이 확인한다. 예외 승인으로 넘기지 못한다. 산출물을 만들지 않았다.`);
  }
  // 반영 항목(§4-12 재정의 "발행 차단은 그 퍼블 종류의 미처리 항목만"): 이 종류 대상의 대기·확인 대기·재확인 필요(이 버전 범위 제외는 통과)와 대상 미결정 큐 항목이 있으면 최종 거부 — 예외 승인과 무관
  const rv = checkpoint && checkpoint.reflections;
  // 처리 결과 봉투 한도(계약 §4-12 2026-10-28 — 닫힌 결과는 이후 내보내기마다 다시 실으므로 쌓인다): 플랫폼 한도를 넘으면 로컬이 먼저 거부한다
  const resultsLimit = process.env.LIVING_TEST_RESULTS_LIMIT !== undefined ? Number(process.env.LIVING_TEST_RESULTS_LIMIT) : 2000;
  if (final && rv && Array.isArray(rv.results) && rv.results.length > resultsLimit) {
    throw new BuildError(`최종 내보내기 거부 — 처리 결과 ${rv.results.length}건 — 플랫폼 한도 ${resultsLimit}건. 닫힌 결과는 이후 내보내기마다 다시 담기므로 쌓인다 — 수신 확인 연동(후속) 전까지는 프로젝트를 나누거나 설계 세션에 알린다. 산출물을 만들지 않았다.`);
  }
  if (final && rv && (rv.blocking.length || rv.pairBlocking.length)) {
    const lines = [
      ...rv.blocking.map((b) => `${b.id} ${b.queueItemId} — ${b.label}${b.undeterminable ? `(${b.undeterminable})` : b.changed && b.changed.length ? `(확인 대상 변경: ${b.changed.slice(0, 3).join(', ')}${b.changed.length > 3 ? ' 외' : ''})` : ''}`),
      ...rv.pairBlocking.map((p) => `짝 항목(댓글 ${p.commentId}) — ${p.members.map((m) => `${m.id} ${m.label}`).join(' / ')}`)
    ];
    // 두 미정 상태(§4-12): 대상 미결정(종류 무관 — 먼저 decide) / 이 종류의 화면 미정(@? — 화면을 정해 채운다)을 구분해 안내한다
    const hasUndecided = rv.blocking.some((b) => b.state === 'undecided');
    const pend = rv.blocking.filter((b) => b.state === 'screen-pending');
    const guide = [
      hasUndecided ? '대상 미결정 큐 항목은 먼저 `living queue decide <큐 항목>=<spec|front|admin[@<화면 ID>],…> --reason "<이유>"`로 고칠 곳을 정한다.' : null,
      pend.length ? `${pend.map((b) => b.label).filter((x, k, a) => a.indexOf(x) === k).join('·')}: 이 종류의 화면이 아직 정해지지 않았다 — 새 화면이 필요하면 먼저 발급하고(\`lv-spec\`) \`${pend[0].fill || 'living queue decide <큐 항목>=…,<종류>@<화면 ID>'}\`로 채운다(다른 종류·기획서 대상 항목은 그대로 진행된다).` : null
    ].filter(Boolean).join('\n');
    throw new BuildError(
      `최종 내보내기 거부 — 닫히지 않은 반영 항목(이 퍼블 종류 대상·대상 미결정${pend.length ? '·화면 미정' : ''}, 버전 ${options.version}):\n- ${lines.join('\n- ')}\n` +
        (guide ? `${guide}\n` : '') +
        '반영 항목은 선언(`living work plan … --queue-item <rf-…>`) → 체크포인트 → 반영 확인(`--resolve` 또는 `living queue resolve`)으로 닫거나, 요청이 무효면 `living queue withdraw`, 이번 버전에서 빼려면 `living queue defer <rf-…> --version <버전> --approved-by <이름> --reason "<…>"`. 확인 의무의 예외 승인(--accept-unverified)으로는 넘기지 못한다. 산출물을 만들지 않았다.'
    );
  }
  const unverified = checkpoint ? checkpoint.unverified : [];
  const unknown = ids.filter((id) => !unverified.some((u) => u.id === id));
  if (unknown.length) throw new BuildError(`--accept-unverified ${unknown.join(',')}: 이 빌드 퍼블 종류의 열린 확인 의무가 아니다(미검증: ${unverified.map((u) => u.id).join(', ') || '없음'}).`);
  if (final) {
    const left = unverified.filter((u) => !ids.includes(u.id));
    if (left.length) {
      throw new BuildError(
        `최종 퍼블리싱 파일은 미검증 항목이 없어야 한다 — 열린 확인 의무 ${left.length}건(빌드 퍼블 종류 장부): ${left.map((u) => `${u.id} "${u.text}"${u.reopened ? `(재개방 — 바뀐 대상: ${(u.changed || []).slice(0, 3).join(', ')}${(u.changed || []).length > 3 ? ' 외' : ''})` : ''}`).join(', ')}. ` +
          '체크포인트 뒤 기획서·리뷰 문서를 열어 보고 `living confirm <ob-id> --confirmed-by <이름> --evidence "<메모>"`로 확인하거나(사유가 있으면 `--withdraw --reason`), 미검증인 채 이 빌드만 넘기려면 항목별 `--accept-unverified <ob-id> --confirmed-by <이름>`(의무는 닫히지 않는다). 산출물을 만들지 않았다.'
      );
    }
  }
  const at = new Date().toISOString();
  return ids.map((id) => ({ id, text: unverified.find((u) => u.id === id).text, by: options.confirmedBy.trim(), at }));
}

/**
 * 공동 발행(§4-8 "발행 안전", 2026-10-13): targets = [{ kind: 'handoff'|'review'|'desc', tmp, final, sha }] — 인계본 폴더, 리뷰 문서, 옆 사본 순.
 *  ① 의도 기록(이름·해시·백업 이름) ② 같은 이름의 기존 산출물을 같은 위치에서 이름만 바꿔 `.bak-{빌드 ID}-{n}`으로 백업 ③ 산출물 전부 이동
 *  ④ 이동한 산출물의 해시를 의도 기록과 대조 ⑤ **완료 기록**(목록·해시·빌드 ID) ⑥ 백업 정리.
 * 완료 기록 **전** 오류는 이동한 새 산출물을 임시로 되돌리고 **모든** 백업을 원래 이름으로 복원한다(반쪽 발행을 남기지 않는다 — 중단 기록도 남긴다).
 * 완료 기록 **후** 백업 정리만 실패하면 새 발행본을 유지하고(되돌리면 기록과 파일이 어긋난다) `cleanupNeeded`로 알린다.
 * 프로세스가 중간에 죽으면(SIGKILL) 되돌림이 실행되지 않는다 — 완료 기록이 없는 산출물이 남고, 판정(`publication.judge`)이 "미완성 발행"으로 쓰지 못하게 한다.
 * ctx가 없으면(옛 호출) 기록·해시 확인 없이 같은 순서로 교체한다. ctx.hooks.publishStep(name)·시험용 끊김 지점 `publish:<name>`(LIVING_TEST_KILL 등):
 *   after-intent · before-backup:<kind> · before-move:<kind> · before-hash-check · before-commit · after-commit · cleanup.
 */
function publish(targets, out, rename, ctx = {}) {
  const record = ctx.record || (() => null);
  const recorded = !!ctx.buildId;
  const step = (name) => {
    testpoint.hit(`publish:${name}`); // 시험용 강제 종료·장벽(LIVING_TEST_KILL·LIVING_TEST_BARRIER)
    testpoint.fail(`publish:${name}`); // 시험용 오류 주입(LIVING_TEST_FAIL)
    if (ctx.hooks && ctx.hooks.publishStep) ctx.hooks.publishStep(name);
  };
  const items = targets.map((t, i) => ({
    kind: t.kind || 'handoff',
    name: path.basename(t.final),
    sha256: t.sha || null,
    backup: fs.existsSync(t.final) ? `.bak-${ctx.buildId || crypto.randomUUID()}-${i}` : null,
    prevSha256: fs.existsSync(t.final) ? publication.itemHash(t.final) : null // 이전 정상본의 해시 — 내용이 같으면 복원본과 새 파일을 구분할 수 없고 잃는 것도 없다
  }));
  if (recorded) {
    try {
      record({ type: 'intent', buildId: ctx.buildId, prevBuildId: ctx.prevBuildId || null, name: ctx.name, channel: ctx.channel, version: ctx.version, draft: !!ctx.draft, outDir: ctx.outDir, tmp: ctx.tmpName, items, ...(ctx.room2Version !== undefined ? { room2Version: ctx.room2Version } : {}), ...(ctx.specVersion !== undefined ? { specVersion: ctx.specVersion } : {}), ...(ctx.sources ? { sources: ctx.sources } : {}) });
    } catch (err) {
      throw new BuildError(`발행 기록(의도)을 쓰지 못했다 — 산출물을 발행하지 않았다: ${err.message}`);
    }
  }
  const backups = [];
  const placed = [];
  let committed = false;
  const restore = () => {
    const errors = [];
    placed.slice().reverse().forEach((p) => {
      try {
        fs.renameSync(p.final, p.tmp);
      } catch (err) {
        errors.push(`${path.basename(p.final)}: ${err.message}`);
      }
    });
    backups.slice().reverse().forEach((b) => {
      try {
        if (!fs.existsSync(b.final)) fs.renameSync(b.backup, b.final);
      } catch (err) {
        errors.push(`${path.basename(b.final)} 백업 복원: ${err.message}`);
      }
    });
    if (recorded) {
      try {
        record({ type: 'abort', buildId: ctx.buildId, reason: '완료 기록 전 오류 — 이전 상태로 복원' });
      } catch (_) {
        /* 중단 기록은 최선 */
      }
    }
    return errors.length ? ` (복원 중 오류: ${errors.join('; ')} — 백업 파일은 남아 있다)` : '';
  };
  const labelOf = (kind) => ({ handoff: '인계본', review: '리뷰 문서', desc: '옆 사본' }[kind] || kind);
  try {
    step('after-intent');
    for (let i = 0; i < targets.length; i += 1) {
      if (!items[i].backup) continue;
      step(`before-backup:${items[i].kind}`);
      const backup = path.join(out, items[i].backup);
      rename(targets[i].final, backup);
      backups.push({ final: targets[i].final, backup });
    }
  } catch (err) {
    const extra = restore();
    throw new BuildError(`기존 산출물을 백업으로 옮기지 못했다 — 복원했다: ${err.message}${extra}`);
  }
  for (let i = 0; i < targets.length; i += 1) {
    try {
      step(`before-move:${items[i].kind}`);
      rename(targets[i].tmp, targets[i].final);
      placed.push(targets[i]);
    } catch (err) {
      const prior = placed.length;
      const extra = restore();
      const kind = items[i].kind;
      throw new BuildError(
        prior
          ? kind === 'review'
            ? `리뷰 문서 교체 실패 — 인계본 폴더까지 이전 상태로 복원했다: ${err.message}${extra}`
            : `${labelOf(kind)} 교체 실패 — 앞서 옮긴 산출물까지 이전 상태로 복원했다: ${err.message}${extra}`
          : `인계본 교체 실패 — 기존 폴더를 복원했다${backups.length > 1 ? '(리뷰 문서 포함)' : ''}: ${err.message}${extra}`
      );
    }
  }
  try {
    step('before-hash-check');
    if (recorded) {
      for (let i = 0; i < targets.length; i += 1) {
        const actual = publication.itemHash(targets[i].final);
        if (items[i].sha256 && actual !== items[i].sha256) throw new Error(`${items[i].name}의 해시가 의도 기록과 다르다(${actual})`);
      }
    }
    step('before-commit');
    if (recorded) record({ type: 'commit', buildId: ctx.buildId, items: items.map(({ kind, name, sha256 }) => ({ kind, name, sha256 })) });
    committed = true;
  } catch (err) {
    const extra = restore();
    throw new BuildError(`발행을 마치지 못했다 — 이전 상태로 복원했다: ${err.message}${extra}`);
  }
  // 완료 기록 뒤의 오류는 되돌리지 않는다 — 새 발행본을 유지하고 남은 백업을 "정리 필요"로 알린다
  const cleanupNeeded = [];
  try {
    step('after-commit');
    step('cleanup');
  } catch (err) {
    backups.forEach((b) => cleanupNeeded.push({ path: b.backup, error: err.message }));
    return { committed, cleanupNeeded };
  }
  backups.forEach((b) => {
    try {
      fs.rmSync(b.backup, { recursive: true, force: true });
      if (fs.existsSync(b.backup)) cleanupNeeded.push({ path: b.backup, error: '삭제되지 않았다' });
    } catch (err) {
      cleanupNeeded.push({ path: b.backup, error: err.message });
    }
  });
  return { committed, cleanupNeeded };
}

/** 옛 이름 유지(한 대상 교체) — publish의 특수한 경우(발행 기록 없음). */
function place(tmpPath, finalPath, out, rename) {
  return publish([{ tmp: tmpPath, final: finalPath }], out, rename);
}

/**
 * headless 검사를 자식 프로세스로 돌리고 결과를 분류한다(§4-8 결과 분류 ⓐ~ⓔ).
 *  ⓐ 자식 JSON `{ran:false, reason:'dependency-missing'}` → 미실행 경고로 계속(반환)
 *  ⓑ·ⓒ 자식 JSON `{fatal:true}`(로딩 고장·브라우저 실행 실패) → BuildError
 *  ⓓ 실행 경계 오류 — `error`(시간 초과 등)·`status !== 0`(JSON을 냈어도)·출력 파싱 불가 → BuildError
 *  ⓔ `{ran:true, ok:false}` → BuildError
 * --inline이 아니면 <base href>가 최종 위치 기준이라 임시 폴더 기준으로 다시 조립한 사본(.tmp-x/headless.html)으로 검사하고 지운다.
 * hooks.spawnHeadless(file, pagesFile, { timeout(ms) }) → { status, stdout, stderr, error } 로 실행 경계를 바꿔 끼울 수 있다(기본 spawnSync).
 */
function runHeadlessCheck(assembleInput, tmpRoot, reviewResult, hooks, timeout = 180000) {
  const spawn = hooks.spawnHeadless ||
    ((file, pagesFile, opts) => spawnSync(process.execPath, [HEADLESS_RUN, file, pagesFile], { encoding: 'utf8', timeout: opts.timeout }));
  const file = path.join(tmpRoot, 'headless.html');
  const html = assembleInput.inline ? reviewResult.html : review.assembleReview({ ...assembleInput, reviewDir: tmpRoot }).html;
  fs.writeFileSync(file, html);
  const pagesFile = path.join(tmpRoot, 'headless-pages.json');
  fs.writeFileSync(pagesFile, JSON.stringify(reviewResult.pages.map((p) => ({ screenId: p.screenId, states: p.states, overlays: p.overlays }))));
  let run;
  try {
    run = spawn(file, pagesFile, { timeout }) || {};
  } finally {
    fs.rmSync(file, { force: true });
    fs.rmSync(pagesFile, { force: true });
  }
  const firstLine = (text) => String(text || '').trim().split('\n')[0];
  const fail = (what, details) => {
    throw new BuildError(`리뷰 문서 headless 검사 실패 — 산출물을 만들지 않았다: ${what}`, { headless: details });
  };
  if (run.error) {
    fail(`실행 중 오류(${run.error.code || ''}${run.error.code === 'ETIMEDOUT' ? ' 시간 초과' : ''}): ${run.error.message}`, { ran: false, error: run.error.message });
  }
  if (run.status !== 0) {
    fail(`실행기가 비정상 종료했다(종료 코드 ${run.status}${run.signal ? `, 신호 ${run.signal}` : ''})${firstLine(run.stderr) ? `: ${firstLine(run.stderr)}` : ''}`, { ran: false, status: run.status });
  }
  let result;
  try {
    result = JSON.parse(run.stdout);
  } catch (_) {
    fail(`실행기 출력을 읽지 못했다(종료 코드 ${run.status}): ${firstLine(run.stdout) || '(빈 출력)'}`, { ran: false, status: run.status });
  }
  if (!result || typeof result !== 'object') fail('실행기 출력이 결과 객체가 아니다.', { ran: false });
  if (result.fatal) fail(result.reason || '브라우저·Playwright 실행 실패', result);
  if (result.ran === false) {
    if (result.reason === 'dependency-missing') {
      return { ran: false, reason: 'dependency-missing', message: 'playwright 패키지가 설치돼 있지 않다(cd tools/pub-build && npm install)' };
    }
    fail(`알 수 없는 미실행 사유: ${result.reason}`, result);
  }
  if (!result.ok) fail((result.problems || []).join(' / ') || '검사 실패', result);
  return result;
}

/** 인계본 자기 검증: spec/ 없음, data-m·data-screen-id 없음, §4-4 금지 흔적 없음, ?v= 통일. */
function selfVerify(dir, version, cacheBusting) {
  const problems = [];
  const files = channelLib.listFiles(dir);
  // 인계본에는 spec 흔적이 0건이다(§4 원칙 3) — 디스크립션 사본은 인계본 폴더 밖 옆 파일이다(2026-10-13)
  if (files.some((f) => f === 'spec' || f.startsWith('spec/'))) problems.push('인계본에 spec/이 남아 있다.');
  for (const file of files.filter((f) => /\.html?$/i.test(f))) {
    const html = fs.readFileSync(path.join(dir, file), 'utf8');
    const root = channelLib.parseHtml(html);
    const left = root.querySelectorAll('[data-m],[data-screen-id]');
    if (left.length) problems.push(`${file}: data-m·data-screen-id가 ${left.length}곳 남아 있다.`);
    problems.push(...channelLib.specTraces(root, file));
    if (cacheBusting && !file.includes('/')) {
      const page = { file, stylesheets: root.querySelectorAll('link').filter((n) => /stylesheet/i.test(n.getAttribute('rel') || '')).map((n) => n.getAttribute('href')), scripts: root.querySelectorAll('script').map((n) => n.getAttribute('src')).filter(Boolean) };
      for (const ref of [...page.stylesheets, ...page.scripts]) {
        if (!refs.isLocalRef(ref)) continue;
        if (refs.queryParam(ref, 'v') !== version) problems.push(`${file}: ${ref}의 ?v=가 ${version}이 아니다.`);
      }
    }
  }
  return problems;
}

function runPubVerify(channelDir, binding, bindingCli) {
  const args = [PUB_VERIFY_BIN, 'check', channelDir, '--binding', binding, '--quiet'];
  if (bindingCli) args.push('--binding-cli', bindingCli);
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  try {
    return JSON.parse(result.stdout);
  } catch (_) {
    return { ok: false, failures: [`pub-verify 출력을 읽지 못했다(종료 코드 ${result.status}): ${(result.stderr || result.stdout || '').trim()}`] };
  }
}

/**
 * 세 결과의 revision/hash 대조(§4-8 바인딩 상태 일관성·`--desc-dir` 사전 검증). 하나라도 없으면 대조 불가,
 * 다르면 "검증 중 레지스트리가 바뀌었다 — 재시도". 어느 쪽이든 산출물을 만들지 않는다.
 */
function compareBindingStates(entries) {
  const missing = [];
  entries.forEach((e) => {
    if (e.revision === undefined || e.revision === null) missing.push(`${e.label} revision 없음`);
    if (e.hash === undefined || e.hash === null) missing.push(`${e.label} hash 없음`);
  });
  if (missing.length) {
    throw new BuildError(`바인딩 상태를 대조할 수 없다(${missing.join(', ')}) — 레지스트리 확인·복구 후 재시도(§4-7-4). 산출물을 만들지 않았다.`);
  }
  const first = entries[0];
  if (entries.some((e) => e.revision !== first.revision || e.hash !== first.hash)) {
    throw new BuildError(
      `검증 중 레지스트리가 바뀌었다 — 재시도(${entries.map((e) => `${e.label} revision ${e.revision} · hash ${e.hash}`).join(' / ')}). 산출물을 만들지 않았다.`
    );
  }
}

/** desc-verify 실행 실패 메시지에 설치 안내를 덧붙인다(모듈을 찾지 못한 경우). */
function withInstallHint(text) {
  return /Cannot find module/.test(text) ? `${text}\n- desc-verify 의존성이 설치되지 않았다 — \`tools/desc-verify\`에서 \`npm install\` 후 다시 실행` : text;
}

function descVerifyFailure(what, result) {
  let failures = [];
  try {
    failures = JSON.parse(result.stdout).failures || [];
  } catch (_) {
    /* 출력이 JSON이 아니면 stderr를 싣는다 */
  }
  const detail = failures.length ? failures.join('\n- ') : withInstallHint(String(result.stderr || (result.error && result.error.message) || '').trim());
  return new BuildError(`${what} 실패(종료 코드 ${result.status}) — 산출물을 만들지 않았다:\n- ${detail}`, { descVerify: failures });
}

/**
 * 흐름 B 사전 검증: `desc-verify check <dir> --binding <b>`(빌드용 — pending 잔존·4분류·제목 대조·상태 일관성)를 CLI로.
 * 실패면 BuildError(export는 부르지 않는다). 결과 JSON(bindingRevision·bindingHash·sourceHash 포함)을 돌려준다.
 */
function runDescCheck(dir, binding, bindingCli, hooks = {}, scope = null) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new BuildError(`--desc-dir 폴더가 없다: ${dir}`);
  const bin = hooks.descVerifyBin || DESC_VERIFY_BIN;
  const args = [bin, 'check', dir, '--binding', binding, '--quiet'];
  if (bindingCli) args.push('--binding-cli', bindingCli);
  if (scope) args.push('--scope', scope.join(',')); // 채널 범위 — 4분류·제목 대조 모두 이 범위
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  let parsed = null;
  try {
    parsed = JSON.parse(result.stdout);
  } catch (_) {
    /* 아래에서 실패 처리 */
  }
  if (result.error || result.status !== 0 || !parsed || parsed.ok !== true) throw descVerifyFailure('desc-verify check(빌드용)', result);
  return parsed;
}

/**
 * 흐름 B: `desc-verify export <dir> --out <임시 JSON>`을 CLI로 부른다. 실패(검사·위험 마크업 등)면 BuildError.
 * 임시 JSON은 운영체제 임시 폴더에 두고(--out에 잔여물을 남기지 않는다) { file, sourceHash }를 돌려준다.
 */
function exportDescDir(dir, hooks = {}, expect) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new BuildError(`--desc-dir 폴더가 없다: ${dir}`);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pub-build-desc-'));
  const file = path.join(tmpDir, 'desc.json');
  const bin = hooks.descVerifyBin || DESC_VERIFY_BIN;
  // `export --out`은 변경 명령이라 공통 관문(계약 §3-4-3)을 거친다 — 빌드가 받은 기대 버전을 그대로 넘긴다
  const args = [bin, 'export', dir, '--out', file, '--quiet'];
  if (expect !== undefined) args.push('--expect', String(expect));
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  if (result.error || result.status !== 0 || !fs.existsSync(file)) throw descVerifyFailure('desc-verify export', result);
  let summary = {};
  try {
    summary = JSON.parse(result.stdout);
  } catch (_) {
    /* 요약이 없으면 sourceHash 없음 — 원본 해시 대조가 멈춘다 */
  }
  return { file, sourceHash: summary.sourceHash };
}

/** 채널 범위: `spec/structure.yml` `screenPrefixes`(올바른 목록이면 배열, 없거나 읽지 못하면 null — 구조 실패는 pub-verify 몫). */
function readScope(channelDir) {
  try {
    const structure = channelLib.YAML.parse(fs.readFileSync(path.join(channelDir, 'spec', 'structure.yml'), 'utf8'));
    return channelLib.screenPrefixesOf(structure);
  } catch (_) {
    return null;
  }
}

/**
 * 교차 검증 ⑤ 역방향·⑥ 정방향 반영(§4-8, 2026-09-28): `binding pending --room N [--scope <범위>] --format json`을 CLI로 부르고
 * 그 결과만 쓴다(결번 무효화·보상 해소 판정은 대기 목록과 같은 기준 — 여기서 다시 계산하지 않는다).
 *  ⑤ room 2 대기 중 `actorRoom: 3` 항목 = 퍼블리싱섹션 발생 변경을 기획섹션이 아직 반영하지 않음.
 *  ⑥ room 3 대기 중 `actorRoom: 2` 항목 = 기획섹션 발생 변경을 퍼블리싱섹션이 아직 반영하지 않음.
 * 결과 revision ≠ 검증한 revision → 재시도 중단. 비정상 종료·파싱 실패·items/revision 누락 → 빌드 실패(BuildError).
 */
const PENDING_CHECKS = {
  reverse: {
    no: '⑤', room: 2, origin: 3, hook: 'beforePendingCheck',
    text: '퍼블리싱섹션이 발생시킨 변경을 기획섹션이 반영(apply)하지 않았다 — 기획 원본에 반영하고 room 2 apply를 기록한 뒤 다시 빌드한다.'
  },
  forward: {
    no: '⑥', room: 3, origin: 2, hook: 'beforeForwardCheck',
    text: '기획섹션이 발생시킨 변경을 퍼블리싱섹션이 반영(apply)하지 않았다 — 퍼블 페이지·map.yml에 반영하고 room 3 apply(수동 확인 유형이면 --confirm 3=)를 기록한 뒤 다시 빌드한다.'
  }
};

function pendingCheck(kind, { binding, bindingCli, scope, revision }, hooks = {}) {
  const spec = PENDING_CHECKS[kind];
  if (hooks[spec.hook]) hooks[spec.hook]();
  const cli = bindingCli || BINDING_CLI;
  const args = ['pending', '--room', String(spec.room), '--format', 'json', '--dir', binding];
  if (scope) args.push('--scope', scope.join(','));
  const run = (hooks.spawnPending ? hooks.spawnPending(cli, args) : spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })) || {};
  const first = (text) => String(text || '').trim().split('\n')[0];
  const fail = (what) => new BuildError(`교차 검증 ${spec.no} 실패 — ${what}. 산출물을 만들지 않았다.`);
  if (run.error) throw fail(`binding pending을 실행하지 못했다: ${run.error.message}`);
  if (run.status !== 0) throw fail(`binding pending이 비정상 종료했다(종료 코드 ${run.status})${first(run.stderr) ? `: ${first(run.stderr)}` : ''}`);
  let parsed;
  try {
    parsed = JSON.parse(run.stdout);
  } catch (_) {
    throw fail(`binding pending 출력을 읽지 못했다: ${first(run.stdout) || '(빈 출력)'}`);
  }
  const missing = [];
  if (!parsed || !Array.isArray(parsed.items)) missing.push('items');
  if (!parsed || typeof parsed.revision !== 'number') missing.push('revision');
  if (missing.length) throw fail(`binding pending 결과에 ${missing.join('·')}가 없다`);
  if (parsed.revision !== revision) {
    throw new BuildError(`검증 중 레지스트리가 바뀌었다 — 재시도(교차 검증 ${spec.no} binding pending revision ${parsed.revision} / 검증한 revision ${revision}). 산출물을 만들지 않았다.`);
  }
  return parsed.items
    .filter((item) => Number(item.actorRoom) === spec.origin)
    .map((item) => {
      const target = item.kind === 'screen' ? item.id : `${item.screenId}/${item.id}`;
      return `${spec.no} ${item.eventId}(${item.op} ${item.kind} ${target}): ${spec.text}`;
    });
}

/** 흐름 B 교차 검증 ③용: `.desc.md` front-matter의 screenId → page. (문법은 desc-verify가 이미 검사했다) */
function readDescPages(dir) {
  const pages = {};
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.desc.md')).sort()) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8').replace(/^\uFEFF/, '');
    const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    if (!m) continue;
    const fm = channelLib.YAML.parse(m[1]) || {};
    if (fm.screenId !== undefined && fm.page !== undefined) pages[String(fm.screenId)] = String(fm.page);
  }
  return pages;
}

/**
 * §4B-3 디스크립션 내보내기 JSON → 내부 모델 { order, screens, raw }.
 * 봉투 `{ order, screens }`와 옛 맵 `{ screenId: … }`(order = 키 순서) 둘 다 받는다.
 * 봉투의 order는 screens 키와 집합·길이가 정확히 같아야 한다(중복·누락·초과 모두 오류).
 */
/**
 * 이 퍼블 종류의 접두어 범위(계약 §2-1): 하네스 프로젝트 기록에서 퍼블 폴더(또는 structure.yml의 channel 이름)로 종류를 찾는다.
 * 반환 { kind, label, prefixes(이 종류), registered(기록의 모든 종류 접두어), record } 또는 null(관문 세션 밖·기록 없음·옛 기록 — structure.yml 범위만 쓴다).
 */
function kindScopeOf(projectRoot, channelDir, channelName) {
  if (!projectRoot) return null;
  try {
    const rec = require('../../living/lib/record').readRecord(projectRoot).record;
    if (!rec) return null;
    const L = require('../../living/lib/layout');
    const rel = path.relative(projectRoot, fs.realpathSync(path.resolve(channelDir)));
    const k = L.kindByDir(rec, rel) || L.kindOf(rec, channelName);
    if (!k) return null;
    return { kind: k.name, label: L.KIND_LABEL[k.name], prefixes: k.prefixes, registered: L.allPrefixes(rec), record: rec };
  } catch (_) {
    return null;
  }
}

/** 디스크립션(export)을 이 종류 화면만으로: 기록의 다른 종류 접두어 화면은 뺀다(개수 보고). 바뀌면 옆 사본·해시용 원문도 걸러 다시 쓴다. */
function filterDescToKind(desc, ks) {
  const prefixOf = (id) => (/^([A-Za-z0-9]+-[A-Za-z0-9]+)-\d{2,}-00$/.exec(id) || [])[1] || null;
  const other = (id) => {
    const p = prefixOf(id);
    return p && ks.registered.includes(p) && !ks.prefixes.includes(p);
  };
  const excluded = desc.order.filter(other);
  if (!excluded.length) return { desc, excluded };
  const order = desc.order.filter((id) => !other(id));
  const screens = Object.fromEntries(order.map((id) => [id, desc.screens[id]]));
  const raw = Object.prototype.hasOwnProperty.call(desc.raw, 'screens') ? { ...desc.raw, order, screens } : screens;
  return { desc: { order, screens, raw, text: JSON.stringify(raw, null, 2) + '\n' }, excluded };
}

/** 프로젝트 기획서(흐름 A 파일)의 `living-spec-version` — 흐름 B·없음·읽기 실패는 null. */
function planSpecVersion(projectRoot, rec) {
  try {
    if (!rec || !rec.plan) return null;
    const f = path.join(projectRoot, rec.plan);
    if (!fs.statSync(f).isFile()) return null;
    const m = /<meta\s+name="living-spec-version"\s+content="([^"]*)"/i.exec(fs.readFileSync(f, 'utf8'));
    return m ? m[1] : null;
  } catch (_) {
    return null;
  }
}

function readDesc(file) {
  let data;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
    data = JSON.parse(text);
  } catch (err) {
    throw new BuildError(`--desc를 읽지 못했다: ${file} — ${err.message}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new BuildError('--desc는 { order, screens } 또는 { 화면 ID: {...} } 객체여야 한다(§4B-3).');
  const envelope = Object.prototype.hasOwnProperty.call(data, 'screens') || Object.prototype.hasOwnProperty.call(data, 'order');
  let order;
  let screens;
  if (envelope) {
    screens = data.screens;
    order = data.order;
    if (!screens || typeof screens !== 'object' || Array.isArray(screens)) throw new BuildError('--desc 봉투의 screens는 { 화면 ID: {...} } 객체여야 한다(§4B-3).');
    if (!Array.isArray(order) || !order.every((id) => typeof id === 'string')) throw new BuildError('--desc 봉투의 order는 화면 ID 문자열 배열이어야 한다(§4B-3).');
    const keys = Object.keys(screens);
    const dup = order.filter((id, i) => order.indexOf(id) !== i);
    const missing = keys.filter((id) => !order.includes(id));
    const extra = order.filter((id) => !Object.prototype.hasOwnProperty.call(screens, id));
    if (dup.length || missing.length || extra.length || order.length !== keys.length) {
      throw new BuildError(
        `--desc의 order가 screens 키와 다르다(§4B-3)` +
          (dup.length ? ` — 중복 ${[...new Set(dup)].join(', ')}` : '') +
          (missing.length ? ` — order에 없음 ${missing.join(', ')}` : '') +
          (extra.length ? ` — screens에 없음 ${extra.join(', ')}` : '')
      );
    }
  } else {
    screens = data;
    order = Object.keys(data);
  }
  for (const [screenId, entry] of Object.entries(screens)) {
    if (!entry || typeof entry !== 'object' || !entry.screen || typeof entry.screen !== 'object') {
      throw new BuildError(`--desc의 ${screenId}에 screen 객체가 없다(§4B-3).`);
    }
    if (entry.markers !== undefined && (typeof entry.markers !== 'object' || entry.markers === null || Array.isArray(entry.markers))) {
      throw new BuildError(`--desc의 ${screenId}.markers는 { 번호: {...} } 객체여야 한다(§4B-3).`);
    }
    if (entry.markers === undefined) entry.markers = {};
  }
  return { order, screens, raw: data, text };
}

function readLog(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
}

function toIso(date) {
  const pad = (n) => String(Math.abs(n)).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
  );
}

module.exports = { build, BuildError, selfVerify, place, publish, readDesc, outputFingerprint, PUB_VERIFY_BIN };
