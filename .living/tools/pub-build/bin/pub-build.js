#!/usr/bin/env node
'use strict';

// 공통 관문(계약 §3-4-3): 파일을 바꾸는 명령은 모두 이 함수를 거친다 — 통합 명령 `living`도 이 실행 파일을 부른다
const gate = require('../../living/lib/gate');
const { build, BuildError } = require('../lib/build');

const USAGE = `pub-build — 퍼블리싱섹션 빌드: 리뷰 문서·인계본·HANDOFF·CHANGELOG (계약 §4-8 출력 1~4)

사용법: node tools/pub-build/bin/pub-build.js <channel> --version <v> --out <dir> --binding <dir>
                                              [--prev <직전 내보내기 폴더>] [--desc <export.json>] [--draft] [--force]
                                              [--room2-version <v>] [--no-inline] [--headless [--headless-timeout <초>]] [--mobile-viewport WxH]

  <channel>        퍼블 폴더(페이지 + resources/ + spec/)
  --version <v>    퍼블 종류 버전. 인계본 폴더명·HANDOFF front-matter·캐시 버스팅(?v=)에 들어간다
  --out <dir>      산출물을 둘 폴더. 내보내기 한 번 = 내보내기 폴더 하나 {종류}_v{version}[-draft]/가 생기고
                   그 안에 퍼블리싱 파일 폴더 {종류}_handoff_v{version}[-draft]/·퍼블리싱 화면·디스크립션 옆 사본이 있다
                   (플랫폼에는 이 내보내기 폴더 하나를 올린다)
  --binding <dir>  binding/ 폴더. 빌드 전 pub-verify check --binding(빌드용)을 통과해야 한다
  --prev <dir>     직전에 올린 내보내기 폴더(또는 그 안의 퍼블리싱 파일 폴더 — 이전 배치의 out/ 바로 아래 폴더도 받는다).
                   CHANGELOG.md(바뀐 내용·바뀐 곳 — 파일 비교·바뀐 줄·설명 변경)에 쓴다
  --desc <json>    기획섹션 디스크립션 내보내기(§4B-3, 흐름 A: spec-verify export). 없으면 임시 퍼블리싱 파일(-draft, draft: true)
  --desc-dir <dir> 흐름 B 기획섹션 폴더(*.desc.md) — desc-verify export를 불러 --desc와 같게 쓴다(--desc와 배타)
  --draft          미리보기용: --desc·--desc-dir와 함께 쓰면 리뷰 문서 {channel}_review_v{version}-draft.html과 임시 퍼블리싱 파일 {channel}_handoff_v{version}-draft를
                   만든다. 미검증 항목은 경고·목록으로 허용하고 리뷰 문서 안·HANDOFF에 "미리보기용(-draft)·미검증 n건"을 표시한다(최종 규칙은 그대로)
  --force          같은 이름의 산출물이 있으면 교체(인계본·리뷰 문서 함께, 백업 → rename → 백업 삭제). 같은 버전이어도 이름이 다르면(미리보기용 ↔ 최종본) 필요 없다

리뷰 문서(--desc가 있을 때만 {out}/{channel}_review_v{version}.html):
  --room2-version <v>      기획섹션 기획서 버전(흐름 A --desc 전용) → <meta name="ls-binding" content="room2=…;room3=…;descHash=…">.
                           흐름 B(--desc-dir)는 쓰지 않는다 — 디스크립션 = 퍼블 버전
  --inline                 단일 파일 — 페이지 CSS·JS·이미지를 data URI로 인라인. **기본값**(--desc·--desc-dir가 있을 때) — 퍼블 폴더를 읽지 않아 이후 수정이
                           이 버전 리뷰 문서에 보이지 않는다(버전 고정). 외부 URL 자원(웹폰트·CDN 스크립트·외부 이미지 등)이 남으면 "버전 고정 불완전"을 표시한다
  --no-inline              끈다 — <base href>로 퍼블 폴더를 그대로 참조(이후 수정이 이 리뷰 문서에도 보인다 — "버전 고정 안 됨" 경고)
  --headless-timeout <초>  headless 검사 시간 제한. 1~3600 정수, 기본 180. 범위 밖·정수 아님은 인자 오류(산출물 없음)
  --headless               Playwright(선택 의존성)로 리뷰 문서를 열어 화면·상태·오버레이 진입과 JS 에러 0 확인.
                           Playwright가 없으면 "headless 미실행" 경고를 stdout·HANDOFF에 남긴다
  --mobile-viewport WxH    모바일 미리보기 치수(기본 393x852)

퍼블 범위: spec/structure.yml screenPrefixes를 시작할 때 한 번 읽어 desc-verify·pub-verify·교차 검증 ①~⑥·공개 직전 재검증에
같은 값으로 넘긴다. ⑤ 역방향 반영 = binding pending --room 2 --scope에 퍼블리싱섹션 발생 항목이 남으면 최종 빌드 실패.

체크포인트(계약 §3-4-5): 빌드는 작업 토큰(--work)의 마지막 빌드 전 체크포인트(\`living checkpoint <토큰>\`)와 현재 입력이
같아야 시작하고, 공개(rename) 직전 입력을 다시 대조한다. HANDOFF·리뷰 문서에 체크포인트 id와 확인 종류별 건수를 적는다.
  기획 입력: --desc·--desc-dir가 있으면(--draft 무관) 체크포인트가 그 퍼블 종류의 2/{퍼블 종류}을 덮어야 한다. 흐름 A는 --desc JSON의 정규화 해시가
  체크포인트의 export 해시와 같아야 하고, 흐름 B는 --desc-dir이 체크포인트가 덮는 기획 폴더여야 한다(시작·공개 직전 대조). --desc 없는
  임시 퍼블리싱 파일은 3/{퍼블 종류}만 덮어도 된다.
  --prev: 시작에 그 폴더의 파일 목록·해시를 잡고 공개 직전에 다시 대조한다(다르면 산출물 없음).
  미검증 항목: 임시 퍼블리싱 파일은 경고와 목록으로 허용. 최종 퍼블리싱 파일(--desc·--desc-dir — 리뷰 문서와 함께 만든다)은 미검증 0건이 기본이며
  --accept-unverified <항목,…> --confirmed-by <이름>  항목별로만 승인(일괄 승인 없음) — HANDOFF에 "수동 승인된 미검증 항목"으로 기록

--out이나 그 버전의 내보내기 폴더에 .tmp-*·.bak-*(이전 빌드 잔여물)가 있으면 자동 정리하지 않고 거부한다 — 사람이 확인 후 삭제.
같은 버전의 내보내기 폴더가 있으면 --force로만 교체한다(미리보기용 -draft와 최종본은 폴더 이름이 달라 서로 막지 않는다).
종료 코드: 성공 0, 실패 1. 결과 요약은 stdout JSON.
`;

const FLAGS = {
  '--version': 'version', '--out': 'out', '--binding': 'binding', '--prev': 'prev', '--desc': 'desc', '--binding-cli': 'bindingCli',
  '--room2-version': 'room2Version', '--desc-dir': 'descDir', '--headless-timeout': 'headlessTimeout', '--mobile-viewport': 'mobileViewport',
  '--accept-unverified': 'acceptUnverified', '--confirmed-by': 'confirmedBy'
};
const BOOL_FLAGS = { '--force': 'force', '--inline': 'inline', '--no-inline': 'noInline', '--headless': 'headless', '--draft': 'draft' };

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (FLAGS[token]) {
      options[FLAGS[token]] = argv[i + 1];
      i += 1;
    } else if (BOOL_FLAGS[token]) {
      options[BOOL_FLAGS[token]] = true;
    } else if (token === '-h' || token === '--help') {
      options.help = true;
    } else if (token.startsWith('--')) {
      throw new BuildError(`알 수 없는 옵션: ${token}`);
    } else {
      positional.push(token);
    }
  }
  return { positional, options };
}

function main(rawArgv) {
  const common = gate.extractCommon(rawArgv);
  const { positional, options } = parseArgs(common.argv);
  if (options.help || positional.length === 0) {
    process.stdout.write(USAGE);
    return options.help ? 0 : 1;
  }
  gate.enterOrExit({
    tool: 'pub-build',
    command: 'build',
    paths: { channel: positional[0], binding: options.binding, desc: options.desc, descDir: options.descDir, prev: options.prev, out: options.out },
    args: { version: options.version },
    expect: common.expect,
    work: common.work
  });
  // 기대 버전은 빌드가 부르는 변경 하위 명령(desc-verify export --out)에 그대로 넘긴다
  const result = build({ ...options, channel: positional[0], expect: common.expect });
  result.warnings.forEach((w) => process.stderr.write(`경고: ${w}\n`));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  if (err instanceof gate.GateError) {
    // 체크포인트 대조 실패(계약 §3-4-5): 산출물을 만들지 않았다
    process.stdout.write(JSON.stringify({ ok: false, gate: true, error: err.message, code: err.code }, null, 2) + '\n');
    process.stderr.write(`오류: [living 관문] ${err.message}\n`);
    process.exitCode = err.code;
    return;
  }
  if (!(err instanceof BuildError)) throw err;
  process.stdout.write(JSON.stringify({ ok: false, error: err.message, ...err.details }, null, 2) + '\n');
  process.stderr.write(`오류: ${err.message}\n`);
  process.exitCode = 1;
}
