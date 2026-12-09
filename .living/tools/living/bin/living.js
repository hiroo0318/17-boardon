#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const record = require('../lib/record');
const L = require('../lib/layout');
const gate = require('../lib/gate');
const lock = require('../lib/lock');
const work = require('../lib/work');
const fileLock = require('../lib/file-lock');
const testpoint = require('../lib/testpoint');
const checkpoint = require('../lib/checkpoint');
const install = require('../lib/install');
const obligations = require('../lib/obligations');
const publication = require('../lib/publication');
const commands = require('../lib/commands');

const { GateError } = record;
const TOOLS = path.join(__dirname, '..', '..');

/** 통합 명령이 감싸는 도구 8개의 실행 파일(pub-common은 라이브러리라 실행 파일이 없다). */
const TOOL_BINS = {
  binding: 'binding/bin/binding.js',
  'spec-verify': 'spec-verify/bin/spec-verify.js',
  spec: 'spec-verify/bin/spec-verify.js',
  'desc-verify': 'desc-verify/bin/desc-verify.js',
  desc: 'desc-verify/bin/desc-verify.js',
  'pub-verify': 'pub-verify/bin/pub-verify.js',
  'pub-build': 'pub-build/bin/pub-build.js',
  build: 'pub-build/bin/pub-build.js',
  'sync-diff': 'sync-diff/bin/sync-diff.js',
  'sync-subst': 'sync-subst/bin/sync-subst.js'
};

const USAGE = `living — 통합 명령 (계약 §3-4-3·§3-4-4)

스킬 문서는 이 명령만 부르고 자기 기대 버전을 --expect로 넘긴다. 도구의 실행 파일을 그대로 부르며,
**파일을 바꾸는 코드 앞의 공통 관문**은 통합 명령으로 부르든 개별 실행 파일로 부르든 똑같이 거친다(우회 옵션·환경변수 없음).

사용법: node tools/living/bin/living.js <도구> <하위 명령> [인자…] --expect <버전> [--work <토큰>]

  도구: binding · spec-verify(spec) · desc-verify(desc) · pub-verify · build(pub-build) · sync-diff · sync-subst
    예) living binding apply <operationId> --dir binding --check 2="…" --expect 1.0 --work <토큰>
        living build front --version 1.0.0 --out out --binding binding --expect 1.0

  작업 등록(프로젝트는 --project <폴더> 또는 --binding <dir>로 가리킨다 — 현재 작업 폴더를 쓰지 않는다)
  work start --scope <범위,…> --owner <세션> --expect <버전>        (범위: 2 = 기획서, 3/front·3/admin = 퍼블 종류, binding) 작업 토큰과 공개 id 출력(토큰 원문은 여기에만 나온다 — PID 없음, work end로만 해제)
  work end <토큰> --expect <버전>                                  실행 등록이 남아 있으면 거부
  work extend <토큰> --scope <범위,…> --expect <버전>               범위 확장(다른 등록과 겹치면 거부)
  work plan <토큰> --screens <화면,…> --change <구성물,…> [--expect-result "<문장>" [--both-sections]] [--add] --expect <버전>
                                                                   이번 변경 의도 선언(구성물: page·map / article·desc / descmd / channel-assets)
                                                                   확인할 결과의 대상 = 이 작업 범위의 섹션(--both-sections면 기획·퍼블 두 섹션 — 둘 다 체크포인트로 덮인 뒤에만 확인)
  checkpoint <토큰> [--for apply --operation <op> [--room <섹션,…>]] [--confirm <결과 id,…> --confirmed-by <이름> --evidence "<메모>"] --expect <버전>
                                                                   체크포인트(빌드 전 / 반영 전) — 선언 이행·선언 밖 변경·검증기·스냅숏 재확인
  work list [--format json]                                        등록(공개 id)·경과 시간·실행 등록·죽은 실행 PID·해제 미완
  work inspect <id>                                                죽은 등록의 부분 변경 상태와 상태 지문(등록은 건드리지 않는다)
  work release <id> --confirmed-by <이름> --seen <지문> --expect <버전>
                                                                   지문이 같을 때만 해제(의도 기록 → active/→released/ → 완료 기록)

  확인 의무 장부(.living/obligations.json — work plan --expect-result가 선언하는 순간 "열림"으로 만든다)
  confirm <ob-id,…> --confirmed-by <이름> --evidence "<메모>" --expect <버전>
                                                                   사람이 확인했다는 기록 — 체크포인트로 점검된 상태에서만(대상 = 마지막 체크포인트, 같은 화면의 열린 선언 없음)
  confirm <ob-id,…> --withdraw --reason "<사유>" --confirmed-by <이름> --expect <버전>
                                                                   사유 있는 철회
  obligations [--kind front|admin] [--format json|md]              상태별 목록(열림·재개방 사유·확인·철회) — 읽기 전용
  obligations start --confirmed-by <이름> --evidence "<메모>" --expect <버전>
                                                                   "확인 상태 불명" → 시작됨(과거 확인 이력이 없음을 사람이 인정하는 1회 기록 — 유실은 풀지 않는다)
  obligations restore --confirmed-by <이름> --evidence "<메모>" --expect <버전>
                                                                   장부 손상(쓰기 기록과 맞지 않음) → 쓰기 기록의 마지막 완료 내용으로 복원
  obligations resolve-intent (--adopt | --discard) --confirmed-by <이름> --evidence "<메모>" --expect <버전>
                                                                   판정 보류(끊긴 쓰기 의도) 결정 — --adopt는 열림 변경(새 의무)만 현재 장부에 더하고(닫힘 변경은 살리지 않는다), --discard는 의도를 버린다
  obligations resurvey                                             유실 장부의 재조사 단위(화면별)와 과거 결과 후보 — 읽기 전용
  obligations resurvey --screen <화면|*> [--kind front|admin|spec] (--candidate <c-…,…> | --register "<문장>" … | --none) --confirmed-by <이름> --evidence "<메모>" --expect <버전>
                                                                   한 화면 처리(의무 재등록 또는 "다시 확인할 결과 없음") — 모든 화면이 처리되면 시작됨

  handoff verify <내보내기 폴더 | 퍼블리싱 파일 폴더> [--project <프로젝트>]개발에 넘기기 전 전달 확인(읽기 전용) — 발행 판정: 정상 발행본 / 미완성 발행 / 확인 필요 / 기록 이전 발행본.
                                                                   "전달 가능"은 정상 발행본이고 디스크립션 빌드(최종본)일 때만. 옆 사본({이름}.desc.json)은 전달 범위가 아니다

  반영 큐(계약 §4-12 — 반영 항목은 확인 의무와 같은 장부 파일에 든다, 예외 승인으로 넘기지 못한다)
  queue check <큐.json>                                            형식·대상별 예상 판정(진행 가능·확인 필요·앵커 없음) — 읽기 전용
  queue accept <큐.json> --confirmed-by <이름> --expect <버전>      전 항목을 "대상 미결정"으로 한 번에 등록(같은 번호·다른 내용이면 전체 거부)
  queue decide <큐 항목>=spec|front|admin[@<화면 ID>|@?][,…] --reason "<이유>" --confirmed-by <이름> --expect <버전>
                                                                   고칠 곳(기획서·Front·Admin — 하나 이상)을 정해 대상마다 반영 항목(rf-nnn)을 만든다
  queue list [--target spec|front|admin]                           큐 항목(전체 상태)·반영 항목 상태 — 읽기 전용
  queue resolve <rf-…> --resolution "<해결 내용>" --resolve-evidence "<근거>" [--scope <대상 추가>] --confirmed-by <이름> --expect <버전>
  queue withdraw <rf-…> --reason "<사유>" --confirmed-by <이름> --expect <버전>
  queue defer <rf-…> --version <퍼블 버전> --approved-by <이름> --reason "<…>" --expect <버전>   그 버전만 범위 제외
  queue pending [--target spec|front|admin]                        반영 확인 한 번의 재료: 확인 대기 항목·초안 재료·체크포인트가 없는 항목 — 읽기 전용
  export spec --version <기획서 버전> --out <폴더> --confirmed-by <이름> [--force] --expect <버전>
                                                                   기획서 내보내기 폴더 <폴더>/spec_v{버전}/ = 기획서 사본 + 처리 결과 파일(spec_results_v{버전}.json).
                                                                   버전 불일치·spec-verify check 실패·처리 결과 한도 초과는 거부, 처음 담은 항목에 기획서 포함 기록
                                                                   (디스크립션 내보내기는 그대로 spec-verify export <기획서.html> — 별칭 spec)
  (work plan … --queue-item <rf-…,…> 로 선언에 연결, checkpoint … --resolve <rf-…> --resolution … --resolve-evidence … [--scope …] --confirmed-by 로 반영 확인
   — 반영 근거는 --resolve-evidence만 받는다. 확인 의무의 --evidence와 이름을 나눴다)

  init <폴더> --flow A|B --agent claude|codex [--plan <기획서 — 기본 흐름 A SB/spec.html, 흐름 B SB>] [--front <접두어,…> [--front-dir <폴더|none>]] [--admin <접두어,…> [--admin-dir <폴더|none>]](하나 이상) [--preview | --resume]
                                                  작업 환경 만들기(첫 설치·작업 환경 다시 확인·재개 — 설치된 제품 ~/.living/product의 living으로 실행). 기획서는 프로젝트 하나, 퍼블 종류는 Front/Admin
  kind add <front|admin> --project <폴더> --prefixes AA-BB,… [--dir <폴더|none>] [--preview] --expect <버전>   퍼블 종류·접두어 추가
  agent add <claude|codex> --project <폴더> --expect <버전>   다른 도구의 스킬 사본 추가
  install-product [--json]                        제품 설치(사용자 — 묶음의 설치.command가 부른다): ~/.living/product/ + 전역 입구 스킬(living-plan·living-init)
  bundle --out <폴더> [--os mac|win|all] [--force] [--node <24.x.y>] [--skip-tests]  OS별 배포 묶음(개발자 — 스킬 원본 5종·도구 9개·의존 모듈·동봉 Node·설치 실행 파일; Node는 큰 버전 24의 최신 패치, 도구 시험 전부 통과해야 만들어진다)
  upgrade <폴더> [--preview] [--spec-version-rule] [--kind <옛 채널>=front|admin …] [--confirmed-by <이름> --evidence "<메모>"]
                                                  설치 원본으로 불변 설치 파일·관리 구간 교체(진행 중 작업이 있으면 중단, 백업·복구).
                                                  이전 구조(채널마다 기획서) 기록이면 구조 전환도 한다(옛 기록 원형 보존 → 새 기준선 — 확인자·증거 필수)
  unlock --confirmed-by <이름> --expect <버전>     보유자가 죽은 프로젝트 잠금(.living/project.lock)을 사람이 해제(ready·installing)
  doctor [--expect <버전>] [--handover]            프로젝트·버전·잠금·등록 상태. --handover: 넘기기 점검(읽기 전용 — 열린 작업·manifest·잠금·장부·미완성 발행·
                                                   .gitignore에 걸린 파일·미커밋 변경·미푸시 커밋. 이 PC의 상태만 보며 병합 손실은 증명하지 못한다)

토큰은 권한 증명이 아니라 **소유 선언**이다 — 인증이 아니라 실수로 인한 작업 탈취를 줄이는 장치다. 거부 문구·목록·로그는 공개 id와 소유자만 보이고,
토큰 원문은 work start 출력과 --work 인자(프로세스 목록)에만 나타난다.
관리 영역(바인딩·퍼블 폴더·기획서·백업·.living/) 편집은 스킬(작업 등록)을 통해서만 한다 — 관문은 이를 강제하지 못한다.
종료 코드: 0 성공 / 1 거부 / 2 중단(프로젝트·기록·버전·경로·잠금).
`;

function parse(argv) {
  const positional = [];
  const options = {};
  const FLAGS = {
    '--project': 'project', '--binding': 'binding', '--scope': 'scope', '--owner': 'owner', '--confirmed-by': 'confirmedBy', '--seen': 'seen', '--format': 'format',
    '--screens': 'screens', '--change': 'change', '--for': 'for', '--operation': 'operation', '--room': 'room', '--confirm': 'confirm', '--evidence': 'evidence',
    '--reason': 'reason', '--kind': 'kind', '--target': 'target', '--decide': 'decide', '--screen': 'screen', '--candidate': 'candidate',
    '--queue-item': 'queueItems', '--resolution': 'resolution', '--resolve-evidence': 'resolveEvidence', '--version': 'version', '--approved-by': 'approvedBy', '--out': 'out'
  };
  const REPEAT = { '--expect-result': 'results', '--register': 'register' };
  const BOOL = { '--handover': 'handover', '--add': 'add', '--withdraw': 'withdraw', '--both-sections': 'bothSections', '--none': 'none', '--adopt': 'adopt', '--discard': 'discard', '--force': 'force' };
  // 체크포인트의 반영 확인 묶음(§4-12): `--resolve <id>` 뒤의 `--resolution`·`--resolve-evidence`·`--scope`는 그 묶음에 붙는다.
  // 반영 근거는 `--resolve-evidence`로만 받는다(2026-10-14) — 확인 의무의 `--evidence`(`--confirm`, 첫 `--resolve` 앞)와 이름을 나눴다.
  // `--resolve` 뒤의 `--evidence`는 조용히 어느 쪽으로 해석하지 않고 거부한다. 여러 묶음 가능 — 항목별 해결 내용·근거.
  const GROUP = { '--resolution': 'resolution', '--resolve-evidence': 'evidence', '--scope': 'scope' };
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    if (t === '--channel') throw new GateError('--channel은 없어졌다(계약 §2-1 — "채널"은 사용자 용어가 아니다). 퍼블 종류는 --kind front|admin(재조사 공통 단위는 --kind spec), 반영 항목 목록은 --target spec|front|admin.', 1);
    if (t === '--resolve') {
      if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new GateError('--resolve에 반영 항목 번호(rf-nnn)가 필요하다.', 1);
      (options.resolves = options.resolves || []).push({ id: argv[i + 1] });
      i += 1;
    } else if (options.resolves && t === '--evidence') {
      throw new GateError('--resolve <rf-…> 뒤의 --evidence는 받지 않는다 — 반영 근거는 --resolve-evidence "<근거>"로 쓴다. (확인 의무 `--confirm`의 --evidence는 첫 --resolve 앞에 쓴다.)', 1);
    } else if (options.resolves && GROUP[t]) {
      if (argv[i + 1] === undefined) throw new GateError(`${t}에 값이 필요하다.`, 1);
      const g = options.resolves[options.resolves.length - 1];
      if (g[GROUP[t]] !== undefined) throw new GateError(`--resolve ${g.id}에 ${t}가 두 번 있다.`, 1);
      g[GROUP[t]] = argv[i + 1];
      i += 1;
    } else if (FLAGS[t]) {
      if (argv[i + 1] === undefined) throw new GateError(`${t}에 값이 필요하다.`, 1);
      options[FLAGS[t]] = argv[i + 1];
      i += 1;
    } else if (REPEAT[t]) {
      if (argv[i + 1] === undefined) throw new GateError(`${t}에 값이 필요하다.`, 1);
      (options[REPEAT[t]] = options[REPEAT[t]] || []).push(argv[i + 1]);
      i += 1;
    } else if (BOOL[t]) options[BOOL[t]] = true;
    else if (t.startsWith('--')) throw new GateError(`알 수 없는 옵션: ${t}`, 1);
    else positional.push(t);
  }
  return { positional, options };
}

/**
 * `init`·`kind add`·`upgrade` 인자(계약 §2-1): 기획서 `--plan <경로>`(프로젝트 하나), 퍼블 종류 `--front <접두어,…>`·`--admin <접두어,…>`
 * (퍼블 폴더 `--front-dir <폴더|none>`·`--admin-dir …` — 기본은 종류 이름). "채널"은 사용자 용어가 아니다 — 옛 `--channel`은 안내와 함께 거부한다.
 */
function parseInstallArgs(argv) {
  const positional = [];
  const options = { kinds: {}, kindMap: {} };
  const VALUE = { '--flow': 'flow', '--purpose': 'purpose', '--deliverables': 'deliverables', '--phase': 'phase', '--project': 'project', '--plan': 'plan', '--prefixes': 'prefixes', '--dir': 'dir', '--confirmed-by': 'confirmedBy', '--evidence': 'evidence', '--agent': 'agent' };
  const BOOL = { '--resume': 'resume', '--preview': 'preview', '--spec-version-rule': 'specVersionRule' };
  const list = (v) => v.split(',').map((x) => x.trim()).filter(Boolean);
  for (let i = 0; i < argv.length; i += 1) {
    const t = argv[i];
    const need = () => {
      if (argv[i + 1] === undefined) throw new GateError(`${t}에 값이 필요하다.`, 1);
      i += 1;
      return argv[i];
    };
    const km = /^--(front|admin)(-dir)?$/.exec(t);
    if (km) {
      const k = (options.kinds[km[1]] = options.kinds[km[1]] || {});
      if (km[2]) k.dir = need();
      else k.prefixes = list(need());
    } else if (t === '--kind') {
      const m = /^([A-Za-z0-9][A-Za-z0-9_-]*)=(front|admin)$/.exec(need());
      if (!m) throw new GateError('--kind는 `<옛 채널 이름>=front|admin`이다(구조 전환 때 채널을 퍼블 종류로 볼 때).', 1);
      options.kindMap[m[1]] = m[2];
    } else if (t === '--channel' || t === '--publish') {
      throw new GateError(`${t}는 없어졌다(계약 §2-1 — 기획서는 프로젝트 하나, 퍼블 종류는 Front/Admin). 예: --flow A --agent claude --plan SB/spec.html --front SVC-WB,SVC-MO [--admin SVC-BO] [--front-dir front]`, 1);
    } else if (VALUE[t]) options[VALUE[t]] = need();
    else if (BOOL[t]) options[BOOL[t]] = true;
    else if (t.startsWith('--')) throw new GateError(`알 수 없는 옵션: ${t}`, 1);
    else positional.push(t);
  }
  return { positional, options };
}

/** `living init <폴더> …` — 첫 설치·재초기화·재개·미리보기(계약 §3-4-4·§3-4-6·§2-1). */
function initCommand(argv) {
  const { positional, options } = parseInstallArgs(argv);
  if (!positional[0]) throw new GateError('init <프로젝트 폴더> --flow A|B --agent claude|codex [--plan <기획서>] [--front <접두어,…> [--front-dir <폴더|none>]] [--admin <접두어,…> [--admin-dir <폴더|none>]] [--preview | --resume] — 퍼블 종류(Front·Admin)는 하나 이상, 기획서만이면 --front <접두어> --front-dir none', 1);
  const root = path.resolve(positional[0]);
  let settings = null;
  if (options.flow || Object.keys(options.kinds).length || options.plan) settings = install.normalizeSettings(options.flow, { plan: options.plan, kinds: options.kinds });
  if (options.resume && !settings) {
    const st = install.stateOfLivingDir(root);
    if (st.record && st.record.install) settings = st.record.install.settings;
  }
  const rec = record.readRecord(root).record;
  if (!settings && rec && rec.state === 'ready') settings = null; // 재초기화: 기록의 설정
  else if (!settings) throw new GateError('--flow A|B와 퍼블 종류(--front <접두어,…>·--admin <접두어,…> 중 하나 이상)가 필요하다(작업 환경 다시 확인·재개는 기록의 설정을 쓴다).', 1);
  // 도구는 하나만, 추측하지 않는다(계약 §3-4-2, 2026-11-02) — 첫 설치에 필수, 재초기화·재개는 기록의 도구
  if (options.agent !== undefined && !install.ALL_AGENTS.includes(options.agent)) throw new GateError(`--agent는 claude 또는 codex 하나다 — 받은 값: ${options.agent}. 다른 도구는 설치 뒤 \`living agent add\`로 더한다.`, 1);
  if (options.agent === undefined && !fs.existsSync(path.join(root, '.living'))) throw new GateError(install.AGENT_REQUIRED, 1);
  const extra = { purpose: options.purpose, deliverables: options.deliverables, phase: options.phase, agents: options.agent ? [options.agent] : undefined };
  if (options.preview) return install.preview(root, settings || install.settingsOf(rec), extra);
  return install.init(root, settings, { ...extra, resume: !!options.resume });
}

/** `living kind add <front|admin> --project <폴더> --prefixes <접두어,…> [--dir <퍼블 폴더|none>] [--preview]` — 퍼블 종류·접두어 추가(계약 §2-1). */
function kindCommand(sub, argv, expect) {
  if (sub !== 'add') throw new GateError(`알 수 없는 kind 하위 명령: ${sub || '(없음)'} — add`, 1);
  const { positional, options } = parseInstallArgs(argv);
  const name = positional.shift();
  if (!['front', 'admin'].includes(name)) throw new GateError('kind add <front|admin> --project <폴더> --prefixes AA-BB,… [--dir <퍼블 폴더|none>] [--preview] --expect <버전>', 1);
  if (positional.length) throw new GateError(`알 수 없는 인자: ${positional.join(' ')}`, 1);
  const root = projectFrom(options);
  if (!options.preview) gate.checkRecord(root, { expect });
  return install.kindAdd(root, name, { prefixes: options.prefixes ? options.prefixes.split(',').map((x) => x.trim()).filter(Boolean) : [], dir: options.dir }, { preview: !!options.preview });
}

/** `living agent add <claude|codex> --project <폴더> --expect <버전>` — 다른 도구의 스킬 사본 추가(계약 §3-4-2). */
function agentCommand(sub, argv, expect) {
  if (sub !== 'add') throw new GateError(`알 수 없는 agent 하위 명령: ${sub || '(없음)'} — add`, 1);
  const { positional, options } = parseInstallArgs(argv);
  const name = positional.shift();
  if (!install.ALL_AGENTS.includes(name) || positional.length) throw new GateError('agent add <claude|codex> --project <폴더> --expect <버전>', 1);
  const root = projectFrom(options);
  gate.checkRecord(root, { expect });
  return install.agentAdd(root, name);
}

function upgradeCommand(argv) {
  const { positional, options } = parseInstallArgs(argv);
  if (!positional[0]) throw new GateError('upgrade <프로젝트 폴더> [--preview] [--kind <옛 채널>=front|admin …] [--confirmed-by <이름> --evidence "<메모>"(이전 구조 기록 전환 때)]', 1);
  return install.upgrade(path.resolve(positional[0]), { preview: !!options.preview, specVersionRule: !!options.specVersionRule, kindMap: options.kindMap, confirmedBy: options.confirmedBy, evidence: options.evidence });
}

/** 프로젝트 판별(--project 또는 --binding의 실제 경로 — 현재 작업 폴더를 쓰지 않는다). */
function projectFrom(options) {
  const p = options.project || options.binding;
  if (!p) throw new GateError('--project <프로젝트 폴더> 또는 --binding <dir>이 필요하다(현재 작업 폴더로 판별하지 않는다).', 1);
  const root = record.findProject(path.resolve(p));
  if (!root) throw new GateError(`중단 — 하네스 프로젝트를 찾지 못했다: ${path.resolve(p)}의 상위에 .living/이 없다.`, 2);
  return root;
}

/** 등록을 바꾸는 명령의 공통 절차: 기록·ready·--expect 확인 → 프로젝트 잠금 안에서 재확인 후 실행. */
function mutate(options, expect, command, fn) {
  const root = projectFrom(options);
  gate.checkRecord(root, { expect });
  return lock.withProjectLock(root, command, () => {
    const rec = gate.checkRecord(root, { expect });
    testpoint.hit('work:locked');
    return fn(root, rec);
  });
}

function elapsed(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '?';
  const m = Math.floor(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m}분`;
}

/**
 * 범위 항목이 기록에 있는가(계약 §2-1): `3/{종류}` = 퍼블 폴더가 있는 종류여야 한다. 없으면 관문처럼 중단(종료 2).
 * 기획 `2`는 늘 있다(기획서 파일이 아직 없어도 화면·마커 발급 같은 기획 섹션 바인딩 작업을 한다 — 입력은 "신규").
 */
function assertScopeInRecord(rec, scope) {
  const L = require('../lib/layout');
  const missing = scope.filter((s) => L.kindOfItem(s) && !(L.kindOf(rec, L.kindOfItem(s)) || {}).dir);
  if (missing.length) throw new GateError(`중단 — 범위 ${missing.join(', ')}가 프로젝트 기록에 없다(${missing.map((s) => `${L.KIND_LABEL[L.kindOfItem(s)]} 퍼블 폴더 없음`).join(', ')}) — 퍼블 종류는 \`living kind add\`로 더한다.`, 2);
}

function workCommand(sub, args, options, expect) {
  switch (sub) {
    case 'start': {
      const scope = work.parseScope(options.scope);
      if (!options.owner || !String(options.owner).trim()) throw new GateError('work start에는 --owner <세션>이 필요하다(누가 저작 중인지 — 소유 선언).', 1);
      return mutate(options, expect, 'work start', (root, rec) => {
        assertScopeInRecord(rec, scope);
        const w = work.startWork(root, { scope, owner: String(options.owner).trim() });
        return {
          ok: true,
          token: w.token,
          id: w.id,
          scope: w.scope,
          owner: w.owner,
          startedAt: w.startedAt,
          project: root,
          note: '토큰은 이 출력에만 나온다 — 이 세션이 --work로 쓰고 다른 곳에 적지 않는다. 다른 세션·목록에는 공개 id만 보인다. 토큰은 소유 선언이다(권한 증명 아님). 끝나면 work end <토큰>.'
        };
      });
    }
    case 'end':
      if (!args[0]) throw new GateError('work end <토큰>', 1);
      return mutate(options, expect, 'work end', (root) => work.endWork(root, args[0]));
    case 'extend': {
      if (!args[0]) throw new GateError('work extend <토큰> --scope <범위,…>(2·3/front·3/admin·binding)', 1);
      const scope = work.parseScope(options.scope);
      return mutate(options, expect, 'work extend', (root, rec) => {
        assertScopeInRecord(rec, scope);
        return work.extendWork(root, args[0], scope);
      });
    }
    case 'plan': {
      if (!args[0]) throw new GateError('work plan <토큰> --screens <화면,…> --change <구성물,…> [--expect-result "<문장>" [--both-sections]] [--add]', 1);
      return mutate(options, expect, 'work plan', (root, rec) => {
        const w = work.byToken(root, args[0]);
        return checkpoint.planWork(root, rec, w, { screens: options.screens, change: options.change, results: options.results || [], add: !!options.add, bothSections: !!options.bothSections, queueItems: options.queueItems === undefined ? null : options.queueItems });
      });
    }
    case 'inspect': {
      if (!args[0]) throw new GateError('work inspect <id>', 1);
      const root = projectFrom(options);
      const r = record.readRecord(root);
      if (r.problem) throw new GateError(`중단 — ${r.problem}`, 2);
      return lock.withProjectLock(root, 'work inspect', () => work.inspectWork(root, r.record, args[0]));
    }
    case 'release':
      if (!args[0]) throw new GateError('work release <id> --confirmed-by <이름> --seen <지문>', 1);
      return mutate(options, expect, 'work release', (root, rec) => work.releaseWork(root, rec, args[0], options.confirmedBy, options.seen));
    case 'list': {
      const root = projectFrom(options);
      const works = work.listWorks(root).map((w) => ({ ...work.publicView(w), elapsed: w.startedAt ? elapsed(w.startedAt) : '?' }));
      return { ok: true, project: root, works, incompleteReleases: work.incompleteReleases(root) };
    }
    default:
      throw new GateError(`알 수 없는 work 하위 명령: ${sub || '(없음)'} — start·end·extend·list·inspect·release`, 1);
  }
}

function doctor(options, expect) {
  const root = projectFrom(options);
  const r = record.readRecord(root);
  const out = { ok: true, project: root, problems: [] };
  if (r.problem) {
    out.ok = false;
    out.problems.push(r.problem);
    return out;
  }
  const rec = r.record;
  out.state = rec.state;
  out.versions = rec.versions;
  out.compat = rec.compat;
  out.flow = rec.flow;
  out.plan = rec.plan;
  out.publish = rec.publish;
  out.kinds = require('../lib/layout').kinds(rec).map((k) => ({ kind: k.name, label: require('../lib/layout').KIND_LABEL[k.name], dir: k.dir, prefixes: k.prefixes }));
  if (rec.state !== 'ready' && !(rec.install && rec.install.installer)) out.problems.push(`상태가 ${rec.state}이다(작업 환경 만들기가 끝나지 않음 — 재개 또는 복구)`);
  if (expect !== undefined) {
    out.expect = { given: String(expect), compatible: record.compatible(rec, expect) };
    if (!out.expect.compatible) out.problems.push(`기대 버전 ${expect}이 호환 표(${rec.compat.expect.join(', ')})에 없다`);
  }
  const held = fileLock.read(path.join(root, '.living', 'project.lock'));
  out.lock = held.missing ? null : held.data ? { ...held.data, alive: held.data.host === os.hostname() ? fileLock.alive(held.data.pid) : null } : { unreadable: true };
  if (out.lock && (out.lock.unreadable || out.lock.alive === false)) out.problems.push(out.lock.unreadable ? '프로젝트 잠금을 읽을 수 없다(수동 정리)' : '보유자가 죽은 프로젝트 잠금이 있다(living unlock)');
  out.works = work.listWorks(root).map((w) => ({ id: w.id, scope: w.scope, owner: w.owner || null, auto: !!w.auto, runs: w.runs.length, deadRuns: w.runs.filter((x) => x.alive === false).length }));
  if (out.works.some((w) => w.deadRuns)) out.problems.push('죽은 실행 등록이 있다(living work inspect <id> → work release <id> --confirmed-by --seen)');
  out.incompleteReleases = work.incompleteReleases(root);
  if (out.incompleteReleases.length) out.problems.push(`해제 미완 ${out.incompleteReleases.length}건 — ${out.incompleteReleases.map((x) => `${x.id}: ${x.note}`).join(' / ')}`);
  out.symlinks = record.symlinksIn(root, rec);
  if (out.symlinks.length) out.problems.push(`관리 영역 안에 심볼릭 링크가 있다: ${out.symlinks.join(', ')}`);
  // 확인 의무 장부(계약 §3-4-5): 상태·열린 의무 수 — 불명·없음·손 편집은 문제로 알린다
  const ob = obligations.status(root, rec, { publication: true });
  out.obligations = {
    acceptances: ob.acceptances && ob.acceptances.length ? ob.acceptances : undefined,
    state: ob.state,
    open: ob.counts.open,
    reopened: ob.counts.reopened,
    confirmed: ob.counts.confirmed,
    withdrawn: ob.counts.withdrawn,
    problem: ob.problem || undefined,
    ledgerState: ob.ledgerState || undefined,
    intent: ob.intent || undefined,
    decisions: ob.decisions && ob.decisions.length ? ob.decisions : undefined,
    restores: ob.restores && ob.restores.length ? ob.restores.map((x) => ({ at: x.at, by: x.by, evidence: x.evidence, problem: x.problem, damagedSeal: x.damaged ? x.damaged.seal : null })) : undefined,
    resurvey: ob.resurvey || undefined,
    journal: ob.journal || undefined,
    limits: '공통 자원은 퍼블 폴더 안에서 정적으로 찾은 파일만 대상이다(외부 URL·실행 중 로드 경로는 추적하지 않는다 — 종류 단위 선언도 마찬가지)'
  };
  if (ob.problem) out.problems.push(ob.problem);
  // 반영 항목(§4-12): 상태별 수 — 판정 불가(알 수 없는 지문 버전)는 문제로
  const rq = require('../lib/reflections').list(root, rec);
  out.queue = { counts: rq.counts || {}, undeterminable: (rq.items || []).filter((i) => i.undeterminable).map((i) => i.id) };
  if (out.queue.undeterminable.length) out.problems.push(`반영 항목 판정 불가(알 수 없는 지문 방식 버전): ${out.queue.undeterminable.join(', ')}`);
  // 발행 기록(계약 §4-8 "발행 안전"): 끝나지 않은 발행(의도는 있고 완료·중단 기록이 없다)과 남은 백업·임시 파일의 크기·정리 대상
  const pub = publication.openPublishes(root);
  out.publish = { journal: fs.existsSync(publication.journalOf(root)) ? 'present' : 'none', problem: pub.problem || undefined, incomplete: pub.open.map((o) => ({ buildId: o.buildId, name: o.name, outDir: o.outDir, at: o.at, evidence: o.evidence.map((e) => ({ role: { new: '미완성 새 파일', backup: '백업(이전 정상본)', tmp: '임시 폴더' }[e.role], kind: e.kind, path: e.path, size: e.size })), recovery: o.steps })) };
  out.publish.cleanup = publication.cleanupNeeded(root); // 완료 기록 뒤 지우지 못한 백업(정리 필요 — 새 발행본은 유지됨, 문제로 세지 않는다)
  if (pub.problem) out.problems.push(`발행 기록을 확인할 수 없다 — ${pub.problem}`);
  if (pub.open.length) out.problems.push(`미완성 발행 ${pub.open.length}건 — ${pub.open.map((o) => `${o.name}(${o.evidence.map((e) => path.basename(e.path)).join(', ')})`).join('; ')} — 사용 차단, 사람이 복구(doctor.publish.incomplete의 recovery)`);
  // 경고(막지 않는다): ① 연결된 반영 항목이 있는 작업의 기준선에 절별 지문(parts)이 없다 ② 디자인 이후 표시 누락(§4-12, 2026-10-14)
  out.warnings = [];
  const ckp = require('../lib/checkpoint');
  for (const w of work.listWorks(root)) {
    const plan = ckp.openPlan(root, w.id);
    if (plan && plan.queueItems && plan.queueItems.length && ckp.legacyBaseline(root, w.id)) {
      out.warnings.push(`작업 ${w.id}: 이 작업은 히스토리만의 변경을 가려내지 못한다 — 작업을 끝내고(work end) 다시 시작하라(연결된 반영 항목 ${plan.queueItems.map((x) => x.id).join(', ')}; 기준선에 절별 지문이 없다 — 이 기준 도입 전에 시작한 작업).`);
    }
  }
  const designedLib = require('../lib/designed');
  for (const c of require('../lib/layout').publishKinds(rec)) {
    const miss = designedLib.missing(root, rec, { name: c.name });
    if (miss.screens.length) out.warnings.push(designedLib.message(miss));
  }
  // 설치 점검(계약 §3-4-6): 설치 파일·정책 파일·통합 명령·검증기 동작·프로젝트 스킬·동명 스킬·기본 층 원본 대조·복구 명령
  const inst = install.installChecks(root, rec);
  out.install = inst;
  out.problems.push(...inst.problems.filter((p) => !out.problems.includes(p)));
  // 바인딩 기록 검증(계약 §3-2-1): 로그 유효성(해시 사슬·순번)과 registry.json = 로그 재생 결과 — 병합으로 줄이 섞이거나 어긋나면 여기서 잡힌다.
  // 읽기 전용이며 binding 도구를 부르지 않고 같은 라이브러리를 읽는다(초기화가 끝난 프로젝트만).
  if (rec.state === 'ready' && fs.existsSync(path.join(root, rec.binding || 'binding', 'binding.log.jsonl'))) {
    try {
      out.binding = { ok: true, ...install.verifyBinding(root) };
    } catch (err) {
      out.binding = { ok: false, problem: err.message };
      out.problems.push(`바인딩 기록 검증 실패 — ${err.message}`);
    }
  }
  // 넘기기 점검(계약 §3-2-1, 읽기 전용): 이 PC의 기록·상태만 본다
  if (options.handover) {
    const h = require('../lib/handover').check(root, rec);
    out.handover = h;
    if (!h.ready) out.problems.push(`넘길 수 없음 — ${h.blockers.length}건(handover.blockers 참고)`);
  }
  out.ok = out.problems.length === 0;
  return out;
}

/**
 * `living checkpoint <토큰> [--for apply --operation <op> [--room <섹션,…>]] [--confirm <항목,…> --confirmed-by <이름> [--evidence "<메모>"]]`.
 * 검증기는 프로젝트 잠금 밖에서 돌리고(오래 걸린다), 기록만 잠금 안에서 쓴다(그 사이 선언이 바뀌었으면 거부).
 */
// 시작하지 않은 종류(등록만 — 2026-11-02)와 빌드하려는 종류는 다르다: doctor·work는 통과, 그 종류의 checkpoint·build·handoff verify는 여기서 멈춘다
const NO_PUBLISH_FOLDER = (dir) => `퍼블 폴더가 없다 — 퍼블 작업을 먼저 시작한다(${dir}): \`work start --scope 3/{종류}\` 뒤 퍼블 스킬이 폴더를 만든다.`;
function checkpointCommand(token, options, expect) {
  if (!token) throw new GateError('checkpoint <토큰> [--for apply --operation <op> [--room <섹션,…>]] — 토큰은 work start 출력의 값이다.', 1);
  if (options.for !== undefined && options.for !== 'apply') throw new GateError(`--for는 apply만 받는다(빌드 전 체크포인트는 --for 없이) — 받은 값: ${options.for}`, 1);
  const root = projectFrom(options);
  const rec = gate.checkRecord(root, { expect });
  const w = lock.withProjectLock(root, 'checkpoint (조회)', () => work.byToken(root, token));
  for (const item of w.scope || []) {
    const k = L.kindOf(rec, L.kindOfItem(item));
    if (k && k.dir && !fs.existsSync(path.join(root, k.dir))) throw new GateError(`체크포인트 거부 — ${NO_PUBLISH_FOLDER(k.dir)}`, 1);
  }
  const planBefore = JSON.stringify(checkpoint.openPlan(root, w.id));
  const made = checkpoint.createCheckpoint(root, rec, w, {
    kind: options.for === 'apply' ? 'apply' : 'build',
    operation: options.operation,
    rooms: options.room,
    confirms: options.confirm,
    resolves: options.resolves || [],
    confirmedBy: options.confirmedBy,
    evidence: options.evidence,
    expect
  });
  return lock.withProjectLock(root, 'checkpoint', () => {
    gate.checkRecord(root, { expect });
    const again = work.byToken(root, token);
    if (again.id !== w.id || JSON.stringify(checkpoint.openPlan(root, w.id)) !== planBefore) throw new GateError('중단 — 체크포인트를 만드는 사이 작업 등록이나 완료 선언이 바뀌었다 — 다시 실행한다.', 2);
    const saved = checkpoint.saveCheckpoint(root, w.id, made);
    return {
      ok: true,
      ...checkpoint.summary(saved),
      items: saved.items.map(({ base, current, ...i }) => i),
      ledgerConfirmed: saved.ledgerConfirmed,
      queue: saved.queue || undefined,
      note: '자동 검증은 구성물의 존재·형식·변경 여부까지다 — 기획적 완성도는 작업자 책임. 선언은 닫혔다(다음 저작은 새 work plan). ' +
        '확인할 결과는 확인 의무 장부에 남는다 — 이 체크포인트 뒤 기획서·리뷰 문서를 열어 보고 `living confirm <ob-id>`로 확인한다(`living obligations`).'
    };
  });
}

/**
 * `living confirm <ob-id,…> --confirmed-by <이름> --evidence "<메모>"` / `--withdraw --reason "<사유>"`.
 * 작업 등록 불필요, 관문(기록·ready·--expect)·프로젝트 잠금 필수(mutate).
 */
function confirmCommand(args, options, expect) {
  if (!args[0]) throw new GateError('confirm <ob-id,…> --confirmed-by <이름> --evidence "<메모>" (철회: --withdraw --reason "<사유>")', 1);
  if (args.length > 1) throw new GateError(`알 수 없는 인자: ${args.slice(1).join(' ')} — 의무 번호는 쉼표로 잇는다(ob-001,ob-002).`, 1);
  obligations.parseIds(args[0]); // 형식·일괄 처리 거부는 잠금 전에
  if (options.withdraw && options.evidence !== undefined) throw new GateError('--withdraw에는 --evidence가 아니라 --reason "<사유>"를 쓴다.', 1);
  if (!options.withdraw && options.reason !== undefined) throw new GateError('--reason은 --withdraw와 함께 쓴다.', 1);
  return mutate(options, expect, options.withdraw ? 'confirm --withdraw' : 'confirm', (root, rec) => {
    const done = options.withdraw
      ? obligations.withdraw(root, rec, args[0], { by: options.confirmedBy, reason: options.reason })
      : obligations.confirm(root, rec, args[0], { by: options.confirmedBy, evidence: options.evidence });
    return { ok: true, project: root, [options.withdraw ? 'withdrawn' : 'confirmed']: done };
  });
}

/**
 * `living handoff verify <내보내기 폴더 | 퍼블리싱 파일 폴더> [--project <프로젝트>]`(읽기 전용, 계약 §4-8 "발행 안전"·"내보내기 폴더" — 개발 전달 확인).
 * 내보내기 폴더를 주면 그 안의 퍼블리싱 파일 폴더를 판정한다(이전 배치의 퍼블리싱 파일 폴더도 그대로).
 * 완료 기록·산출물 해시·짝을 확인해 판정을 낸다. ok = 사용 가능(정상 발행본 또는 기록 이전 발행본). `deliverable` = 최종 전달 가능 —
 * 정상 발행본이고 디스크립션 빌드(최종본)일 때만. 임시 인계본·검토본은 정상 발행본이어도 "최종 전달 가능"이 아니다.
 */
function handoffCommand(args, options) {
  if (args[0] !== 'verify') throw new GateError(`알 수 없는 handoff 하위 명령: ${args[0] || '(없음)'} — verify`, 1);
  if (args.length !== 2) throw new GateError('handoff verify <내보내기 폴더 | 퍼블리싱 파일 폴더> [--project <프로젝트>]', 1);
  const dir = path.resolve(args[1]);
  const root = options.project || options.binding ? projectFrom(options) : publication.findProject(dir);
  const hr = root ? record.readRecord(root).record : null;
  const unstarted = hr ? L.publishKinds(hr).find((k) => !fs.existsSync(path.join(root, k.dir)) && !fs.existsSync(dir) && (dir === path.join(root, k.dir) || path.basename(dir).startsWith(`${k.name}_`))) : null;
  if (unstarted) throw new GateError(NO_PUBLISH_FOLDER(unstarted.dir), 1);
  const j = publication.judge(dir, { root });
  const message = {
    ok: j.deliverable ? `전달 가능 — 정상 발행본(최종 퍼블리싱 파일)이다. 개발자에게는 퍼블리싱 파일 폴더(${path.basename(j.dir)})를 넘긴다 — 옆 사본(.desc.json)은 전달 범위가 아니다.${j.exportDir ? ` 플랫폼에는 내보내기 폴더(${path.basename(j.exportDir)}) 하나를 올린다.` : ''}` : null,
    'pre-record': '기록 이전 발행본 — 사용 가능하나 발행 기록·짝을 확인할 수 없다.',
    incomplete: '미완성 발행 — 사용 차단. 사람이 백업과 새 파일 중 정상본을 정해 복구한다(아래 recovery).',
    'needs-check': '확인 필요 — 사용 보류(기록을 확인할 수 없다).'
  };
  let note = message[j.verdict] || null;
  if (j.verdict === 'ok' && !j.deliverable) note = `정상 발행본이지만 ${j.kind === 'temp' ? '디스크립션 없는 임시 퍼블리싱 파일' : '미리보기용(-draft)'}이라 최종 전달 가능이 아니다 — --draft 없이 --desc로 최종 빌드한다.`;
  if (j.verdict === 'ok' && j.deliverable) note = message.ok;
  return { ok: j.usable, project: root, folder: dir, ...j, sidecar: { name: publication.sidecarName(path.basename(j.dir)), inDeliveryScope: false }, note };
}

/**
 * 반영 큐(계약 §4-12, 2026-10-12): `queue check <큐.json>`(읽기 전용 — 형식·라우팅·오래된 큐 판정), `queue accept <큐.json> --confirmed-by`(전 항목 한 번에 등록),
 * `queue list [--channel]`, `queue resolve <rf-…> --resolution --resolve-evidence [--scope] --confirmed-by`, `queue withdraw <rf-…> --reason --confirmed-by`,
 * `queue defer <rf-…> --version <버전> --approved-by <이름> --reason`. 쓰기는 관문·프로젝트 잠금(mutate).
 */
function queueCommand(sub, args, options, expect) {
  const reflections = require('../lib/reflections');
  const one = (what) => {
    if (!args[0]) throw new GateError(`queue ${sub} ${what}`, 1);
    if (args.length > 1) throw new GateError(`알 수 없는 인자: ${args.slice(1).join(' ')}`, 1);
    return args[0];
  };
  switch (sub) {
    case 'check': {
      const file = path.resolve(one('<큐.json>'));
      const root = projectFrom(options);
      const r = record.readRecord(root);
      if (r.problem) throw new GateError(`중단 — ${r.problem}`, 2);
      return { project: root, ...reflections.checkQueue(root, r.record, file) };
    }
    case 'list': {
      if (args.length) throw new GateError(`알 수 없는 인자: ${args.join(' ')}`, 1);
      const root = projectFrom(options);
      const r = record.readRecord(root);
      if (r.problem) throw new GateError(`중단 — ${r.problem}`, 2);
      if (options.target && !reflections.TARGETS.includes(options.target)) throw new GateError('--target은 spec·front·admin이다.', 1);
      return { ok: true, project: root, ...reflections.list(root, r.record, { channel: options.target || null }) };
    }
    case 'accept': {
      const file = path.resolve(one('<큐.json> --confirmed-by <이름>'));
      return mutate(options, expect, 'queue accept', (root, rec) => ({ ok: true, project: root, ...reflections.accept(root, rec, file, { by: options.confirmedBy }) }));
    }
    case 'decide': {
      // `queue decide <큐 항목>=<대상,…>` 또는 `queue decide --decide <큐 항목>=<대상,…>` — 한 번에 한 항목(이유가 항목마다 다르다)
      const raw = args.length ? one('<큐 항목>=spec|front|admin[,…] --reason "<이유>" --confirmed-by <이름>') : options.decide;
      if (args.length && options.decide !== undefined) throw new GateError('queue decide에는 대상을 한 번만 쓴다(인자 또는 --decide).', 1);
      return mutate(options, expect, 'queue decide', (root, rec) => ({ ok: true, project: root, ...reflections.decide(root, rec, raw, { reason: options.reason, by: options.confirmedBy }) }));
    }
    case 'resolve': {
      const id = one('<rf-…> --resolution "<해결 내용>" --resolve-evidence "<근거>" [--scope <대상 추가>] --confirmed-by <이름>');
      if (options.evidence !== undefined) throw new GateError('queue resolve에서 --evidence는 받지 않는다 — 반영 근거는 --resolve-evidence "<근거>"로 쓴다(확인 의무의 --evidence와 이름을 나눴다).', 1);
      return mutate(options, expect, 'queue resolve', (root, rec) => ({ ok: true, project: root, resolved: reflections.resolve(root, rec, id, { resolution: options.resolution, evidence: options.resolveEvidence, scope: options.scope, by: options.confirmedBy }) }));
    }
    case 'withdraw': {
      const id = one('<rf-…> --reason "<사유>" --confirmed-by <이름>');
      return mutate(options, expect, 'queue withdraw', (root, rec) => ({ ok: true, project: root, withdrawn: reflections.withdraw(root, rec, id, { reason: options.reason, by: options.confirmedBy }) }));
    }
    case 'pending': {
      if (args.length) throw new GateError(`알 수 없는 인자: ${args.join(' ')}`, 1);
      const root = projectFrom(options);
      const r = record.readRecord(root);
      if (r.problem) throw new GateError(`중단 — ${r.problem}`, 2);
      if (options.target && !reflections.TARGETS.includes(options.target)) throw new GateError('--target은 spec·front·admin이다.', 1);
      return { ok: true, project: root, ...reflections.pending(root, r.record, { channel: options.target || null }) };
    }
    case 'defer': {
      const id = one('<rf-…> --version <퍼블 버전> --approved-by <이름> --reason "<…>"');
      return mutate(options, expect, 'queue defer', (root, rec) => ({ ok: true, project: root, deferred: reflections.defer(root, rec, id, { version: options.version, reason: options.reason, by: options.approvedBy }) }));
    }
    default:
      throw new GateError(`알 수 없는 queue 하위 명령: ${sub || '(없음)'} — check·accept·decide·list·pending·resolve·withdraw·defer`, 1);
  }
}

function obligationsCommand(args, options, expect) {
  if (args.length > 1) throw new GateError(`알 수 없는 인자: ${args.slice(1).join(' ')}`, 1);
  if (args[0] === 'start') {
    return mutate(options, expect, 'obligations start', (root) => ({ ok: true, project: root, ...obligations.start(root, { by: options.confirmedBy, evidence: options.evidence }) }));
  }
  if (args[0] === 'restore') {
    return mutate(options, expect, 'obligations restore', (root, rec) => ({ ok: true, project: root, ...obligations.restore(root, rec, { by: options.confirmedBy, evidence: options.evidence }) }));
  }
  if (args[0] === 'resolve-intent') {
    if (options.adopt && options.discard) throw new GateError('--adopt와 --discard는 함께 쓸 수 없다.', 1);
    return mutate(options, expect, 'obligations resolve-intent', (root, rec) => ({
      ok: true,
      project: root,
      ...obligations.resolveIntent(root, rec, { choice: options.adopt ? 'adopt' : options.discard ? 'discard' : null, by: options.confirmedBy, evidence: options.evidence })
    }));
  }
  if (args[0] === 'resurvey') {
    const step = options.screen !== undefined || options.candidate !== undefined || options.register || options.none;
    if (!step) {
      // 조회(읽기 전용): 처리할 단위와 후보
      const root = projectFrom(options);
      const r = record.readRecord(root);
      if (r.problem) throw new GateError(`중단 — ${r.problem}`, 2);
      return { ok: true, project: root, ...obligations.resurveyView(root, r.record) };
    }
    return mutate(options, expect, 'obligations resurvey', (root, rec) => ({
      ok: true,
      project: root,
      ...obligations.resurveyStep(root, rec, { screen: options.screen, channel: options.kind, candidates: options.candidate, register: options.register || [], none: !!options.none, by: options.confirmedBy, evidence: options.evidence })
    }));
  }
  if (args.length) throw new GateError(`알 수 없는 obligations 하위 명령: ${args[0]} — start·restore·resolve-intent·resurvey (조회는 하위 명령 없이)`, 1);
  if (options.format !== undefined && !['json', 'md'].includes(options.format)) throw new GateError('--format은 json 또는 md다.', 1);
  const root = projectFrom(options);
  const r = record.readRecord(root);
  if (r.problem) throw new GateError(`중단 — ${r.problem}`, 2);
  if (options.kind && !require('../lib/layout').kindOf(r.record, options.kind)) throw new GateError(`퍼블 종류 ${options.kind}가 기록에 없다(${require('../lib/layout').kinds(r.record).map((k) => k.name).join(', ') || '없음'}).`, 1);
  const st = obligations.status(root, r.record, { channel: options.kind || null, publication: true });
  const out = { ok: true, project: root, kind: options.kind || null, ...st };
  if (options.format === 'md') out.text = obligationsMarkdown(st);
  return out;
}

function obligationsMarkdown(st) {
  const lines = [`# 확인 의무 장부 — ${obligations.STATE_LABEL[st.state] || st.state}`, ''];
  if (st.problem) lines.push(`> ${st.problem}`, '');
  if (st.intent) {
    lines.push(`## 끊긴 쓰기 의도 — ${st.intent.action || '?'} (${st.intent.at || '?'})`, '', `${st.intent.summary}`, '');
    for (const c of [...st.intent.changes.open, ...st.intent.changes.closed, ...st.intent.changes.accepted, ...st.intent.changes.other]) lines.push(`- ${c.sentence}`);
    lines.push('');
  }
  for (const d of st.decisions || []) lines.push(`- 끊긴 쓰기 결정: ${d.at} ${d.by} — ${d.choice === 'adopt' ? '열림 변경 살림' : '버림'}${(d.applied || []).length ? ` (${d.applied.join(', ')})` : ''}, 증거: ${d.evidence}`);
  if ((st.decisions || []).length) lines.push('');
  if ((st.acceptances || []).length) {
    lines.push('## 예외 승인 기록', '');
    for (const a of st.acceptances) lines.push(`- ${a.id} — ${a.build.name}(${a.by}, ${a.at}): **${a.publication.label}** — ${a.publication.reason}`);
    lines.push('');
  }
  for (const x of st.restores || []) lines.push(`- 복원: ${x.at} ${x.by} — ${x.evidence} (손상: ${x.problem}${x.damaged && x.damaged.seal ? `, 되돌린 장부 봉인 ${x.damaged.seal}` : ''})`);
  if ((st.restores || []).length) lines.push('');
  for (const [label, pick] of [['열림', (i) => i.state === 'open'], ['확인됨', (i) => i.state === 'confirmed'], ['철회', (i) => i.state === 'withdrawn']]) {
    const list = st.items.filter(pick);
    lines.push(`## ${label} ${list.length}건`, '');
    for (const i of list) {
      const where = `${i.channel}${i.screens.length ? ` · ${i.screens.join(', ')}` : ''}`;
      if (i.state === 'open') lines.push(`- ${i.id} "${i.text}" (${where}${i.sections ? ` · 대상 섹션 ${i.sections.join('·')}` : ''})${i.reopened ? ` — **재개방**: 바뀐 대상 ${i.changed.join(', ')}` : ''}`);
      else if (i.state === 'confirmed') lines.push(`- ${i.id} "${i.text}" (${where}) — 확인 ${i.confirmed.by}, ${i.confirmed.at}${i.confirmed.evidence ? `, 증거: ${i.confirmed.evidence}` : ''}`);
      else lines.push(`- ${i.id} "${i.text}" (${where}) — 철회 ${i.withdrawn.by}, ${i.withdrawn.at}, 사유: ${i.withdrawn.reason}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * `living binding … --check {섹션}=<명령>` — 바인딩은 그 값을 셸(macOS sh, Windows cmd.exe)로 그대로 실행한다.
 * 값의 맨 앞 토큰이 정확히 `living`이면 지금 실행 중인 Node와 이 `bin/living.js`의 절대 경로를 각각 따옴표로 감싼 호출로 바꿔
 * 넘긴다(따옴표 절대 경로는 sh·cmd.exe에서 같은 뜻이라 OS별 형식이 필요 없다). 그 밖의 값·인자는 손대지 않는다(바인딩 도구는 그대로).
 */
function bindingCheckArgs(args) {
  const q = (x) => `"${x}"`;
  const swap = (value) => (/^living(?=\s|$)/.test(value) ? `${q(process.execPath)} ${q(__filename)}${value.slice('living'.length)}` : value);
  const mapEntry = (entry) => {
    const at = entry.indexOf('=');
    if (at <= 0) return entry;
    return `${entry.slice(0, at + 1)}${swap(entry.slice(at + 1))}`;
  };
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    const t = args[i];
    if (t === '--check' && typeof args[i + 1] === 'string') {
      out.push(t, mapEntry(args[i + 1]));
      i += 1;
    } else if (t.startsWith('--check=')) out.push(`--check=${mapEntry(t.slice('--check='.length))}`);
    else out.push(t);
  }
  return out;
}

function main(rawArgv) {
  const head = rawArgv[0];
  if (!head || head === '-h' || head === '--help') {
    process.stdout.write(USAGE);
    return 0;
  }
  // 옛 이름 `living spec export --version …`(2026-10-27) — 기획서 내보내기 폴더는 `living export spec`이다(2026-10-28). `spec`은 spec-verify 별칭 그대로
  if (head === 'spec' && rawArgv[1] === 'export' && rawArgv.includes('--version')) {
    throw new GateError('`living spec export --version`은 없어졌다 — 기획서 내보내기 폴더는 `living export spec --version <버전> --out <폴더> --confirmed-by <이름>`로 만든다(`living spec export <기획서.html>`은 디스크립션 내보내기 — spec-verify export).', 1);
  }
  if (head === 'build' && rawArgv[1] && !rawArgv[1].startsWith('-') && !fs.existsSync(path.resolve(rawArgv[1]))) throw new GateError(`빌드 거부 — ${NO_PUBLISH_FOLDER(rawArgv[1])}`, 1);
  if (TOOL_BINS[head]) {
    const toolArgs = head === 'binding' ? bindingCheckArgs(rawArgv.slice(1)) : rawArgv.slice(1);
    const r = spawnSync(process.execPath, [path.join(TOOLS, TOOL_BINS[head]), ...toolArgs], { stdio: 'inherit' });
    if (r.error) throw new GateError(`도구 실행 실패(${head}): ${r.error.message}`, 2);
    if (r.signal) {
      process.stderr.write(`오류: ${head}가 신호(${r.signal})로 끝났다.\n`);
      return 2;
    }
    return r.status;
  }
  if (head === 'init' || head === 'upgrade') {
    const result = head === 'init' ? initCommand(rawArgv.slice(1)) : upgradeCommand(rawArgv.slice(1));
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return result.ok ? 0 : 1;
  }
  if (head === 'channel') throw new GateError('`living channel`은 없어졌다(계약 §2-1 — 퍼블 종류는 Front/Admin). 퍼블 종류·접두어 추가는 `living kind add <front|admin> --project . --prefixes AA-BB[,…] [--dir <폴더|none>]`.', 1);
  // 제품 설치(계약 §3-4-2 "제품 설치") — 프로젝트 관문 밖(프로젝트가 없다)
  if (head === 'install-product') {
    const result = require('../lib/product').installProduct();
    if (rawArgv.includes('--json')) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    else {
      process.stdout.write(result.message + '\n');
      for (const x of [...result.skills.skipped, ...(result.skills.notices || [])]) process.stdout.write(`알림: ${x.path} — ${x.reason}\n`);
    }
    return result.ok ? 0 : 1;
  }
  if (head === 'bundle') {
    const valued = ['--out', '--os', '--node'];
    const val = (o) => { const k = rawArgv.indexOf(o); return k === -1 ? undefined : rawArgv[k + 1]; };
    const unknown = rawArgv.slice(1).filter((t, k, a) => t.startsWith('--') && ![...valued, '--force', '--skip-tests'].includes(t) && !valued.includes(a[k - 1]));
    if (unknown.length) throw new GateError(`알 수 없는 옵션: ${unknown.join(' ')}`, 1);
    if (rawArgv.includes('--node') && (val('--node') === undefined || val('--node').startsWith('--'))) throw new GateError('--node에 버전이 필요하다(예: --node 24.22.2).', 1);
    const result = require('../lib/product').bundle(val('--out'), { force: rawArgv.includes('--force'), os: val('--os'), node: val('--node'), skipTests: rawArgv.includes('--skip-tests') });
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return 0;
  }
  if (head === 'agent') {
    const c = gate.extractCommon(rawArgv.slice(2));
    const result = agentCommand(rawArgv[1], c.argv, c.expect);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return result.ok ? 0 : 1;
  }
  if (head === 'kind') {
    const c = gate.extractCommon(rawArgv.slice(2));
    const result = kindCommand(rawArgv[1], c.argv, c.expect);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return result.ok ? 0 : 1;
  }
  const common = gate.extractCommon(rawArgv.slice(1));
  const { positional, options } = parse(common.argv);
  // `--resolve-evidence`는 `--resolve <rf-…>` 뒤(체크포인트)나 `queue resolve`에서만 쓴다
  if (options.resolveEvidence !== undefined && !(head === 'queue' && positional[0] === 'resolve')) {
    throw new GateError('--resolve-evidence는 체크포인트의 --resolve <rf-…> 뒤나 `living queue resolve`에서만 쓴다.', 1);
  }
  let result;
  // 명령 역할 표(계약 §3-4-3): living 자신의 명령도 표에 있어야 실행한다 — 변경 명령은 모두 관문(기록·ready·--expect)·프로젝트 잠금을 거친다(mutate)
  commands.livingCommand(head, positional);
  if (head === 'work') result = workCommand(positional[0], positional.slice(1), options, common.expect);
  else if (head === 'checkpoint') result = checkpointCommand(positional[0], options, common.expect);
  else if (head === 'confirm') result = confirmCommand(positional, options, common.expect);
  else if (head === 'obligations') result = obligationsCommand(positional, options, common.expect);
  else if (head === 'handoff') result = handoffCommand(positional, options);
  else if (head === 'queue') result = queueCommand(positional[0], positional.slice(1), options, common.expect);
  else if (head === 'export') {
    if (positional[0] !== 'spec' || positional.length > 1) throw new GateError(`export 하위 명령은 spec 하나다 — living export spec --version <버전> --out <폴더> --confirmed-by <이름>${positional.length > 1 ? `(알 수 없는 인자: ${positional.slice(1).join(' ')})` : ''}`, 1);
    const { specExport } = require('../lib/spec-export');
    result = mutate(options, common.expect, 'export spec', (root, rec) => ({ ok: true, project: root, ...specExport(root, rec, { version: options.version, out: options.out, by: options.confirmedBy, force: !!options.force, expect: common.expect }) }));
  }
  else if (head === 'unlock') {
    // 제한된 복구 명령(계약 §3-4-4): 상태 ready 또는 installing에서 허용 — installing이면 --expect를 설치 의도의 설치자 버전과 대조
    const root = projectFrom(options);
    const r = record.readRecord(root);
    if (r.record && r.record.state === 'installing') {
      const want = r.record.install && r.record.install.installer ? r.record.install.installer.version : null;
      if (common.expect === undefined || String(common.expect) !== String(want)) {
        throw new GateError(`중단 — 설치 중(installing) 잠금 해제의 --expect는 설치자 버전(${want || '기록 없음'})이어야 한다. 기록의 설치자 실행 파일로: ${install.recoveryCommands(root, r.record).unlock}`, 2);
      }
    } else gate.checkRecord(root, { expect: common.expect });
    result = lock.unlock(root, options.confirmedBy);
    if (r.record && r.record.state === 'installing') result.next = `설치를 이어 간다: ${install.recoveryCommands(root, r.record).resume}`;
  } else if (head === 'doctor') result = doctor(options, common.expect);
  else throw new GateError(`알 수 없는 명령: ${head} — living --help`, 1);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  return result.ok ? 0 : 1;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  if (err instanceof GateError) {
    process.stdout.write(JSON.stringify({ ok: false, error: err.message, code: err.code, ...(err.details || {}) }, null, 2) + '\n');
    process.stderr.write(`오류: ${err.message}\n`);
    process.exitCode = err.code;
  } else {
    process.stderr.write(`오류: ${err.stack || err.message}\n`);
    process.exitCode = 2;
  }
}
