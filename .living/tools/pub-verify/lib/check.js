'use strict';

const channel = require('../../pub-common/lib/channel');
const refs = require('../../pub-common/lib/refs');

/** 검사 규칙 이름(정적 점검 결과의 "통과 항목"은 이 목록에서 실패가 없는 것). */
const RULES = [
  'structure', 'screen-id', 'overlay-id-format', 'overlay-id-prefix', 'overlay-id-owner', 'preview', 'map', 'marker', 'selector', 'scenario',
  'spec-trace', 'demo-format', 'chg-format', 'temp-id', 'duplicate-id', 'href', 'resource', 'load-order'
];
const RULE_LABELS = {
  structure: '`structure.yml` 최소 스키마(§4-5)',
  'screen-id': '`data-screen-id`는 `<body>`에만·화면 ID 유일·§4-3 문법(§4-4)',
  'overlay-id-format': '오버레이 ID 형식 `{화면 ID}--{소문자 케밥}`(§4-3, `--binding` 여부와 무관)',
  'overlay-id-prefix': '오버레이 ID 접두어 = 현재 페이지 ID(`--binding`이 없을 때만)',
  'overlay-id-owner': '오버레이 원 발급 화면 실재(§4-3) — 소유 페이지·map.yml 선언, `--binding`이면 레지스트리 활성까지',
  preview: '미리보기 페이지에 `data-screen-id`·`data-m`·`map.yml` 없음',
  map: '화면 페이지 ↔ `map.yml` 1:1, `screenId`·`page` 일치',
  marker: '페이지 `data-m` ↔ `map.yml` markers 일치, 페이지 내 유일',
  selector: '`map.yml` 마커 셀렉터가 그 번호의 `data-m` 요소 하나로 해석·overlays 실재(§4-8 target 규칙)',
  scenario: 'states.*.apply 시나리오 어휘·셀렉터 실재(§4-5)',
  'spec-trace': '§4-4 금지 흔적 없음',
  'demo-format': '`DEMO:` 주석은 `| 교체: …` 형식(§4-6)',
  'chg-format': '`CHG` 변경 주석은 `CHG v{버전}: …` 형식(§4-6, 2026-10-29)',
  'temp-id': '잠정 번호(`temp-`) 잔존 없음',
  'duplicate-id': '페이지 내 중복 id 없음',
  href: '페이지 간 `href`가 실제 파일을 가리킴',
  resource: '자원 경로(`src`·`srcset`·stylesheet·`object data`·CSS `url()`·`@import`) 실재, 모든 로컬 참조가 채널 폴더 안(실체 경로 포함)',
  'load-order': '`structure.yml` CSS/JS 로드 순서가 모든 화면 페이지에서 동일(페이지 전용은 공통 뒤)'
};

/** 채널 폴더 검사(§4-4·§4-5·§4-8). 반환 { failures, warnings, passed }. */
function check(model, options = {}) {
  const failures = [...model.failures, ...channel.checkStructureAndMaps(model, { binding: !!options.binding, registry: options.registry })];
  const warnings = [];
  const fail = (rule, m) => failures.push(`[${rule}] ${m}`);
  // 로컬 참조(§4-8 "로컬 참조의 분류와 경로 봉쇄"): 수집기 하나(pub-common/lib/refs)로 페이지·CSS 파일을 모으고
  // 같은 참조를 두 번 보고하지 않는다(페이지가 링크한 CSS는 재귀로 따라가고, 모든 CSS 파일도 따로 훑는다).
  const seenRefs = new Set();
  const checkRef = (ref) => {
    const key = `${ref.from}|${ref.tag}|${ref.attr}|${ref.value}`;
    if (seenRefs.has(key)) return;
    seenRefs.add(key);
    const display = ref.tag === 'css' || ref.tag === 'style' || ref.attr === '@import' || ref.attr === 'url()'
      ? `${ref.attr === '@import' ? '@import ' : 'url('}${ref.value}${ref.attr === '@import' ? '' : ')'}`
      : `<${ref.tag} ${ref.attr}="${ref.value}">`;
    if (ref.kind === 'unsupported') {
      const hint = ref.tag === 'area' ? 'a[href]로 바꾼다' : ref.tag === 'form' ? '제출 동작은 DEMO 주석으로 대체한다' : '중첩 프레임은 쓸 수 없다';
      fail('href', `${ref.from}: ${display}는 리뷰 문서가 지원하지 않는다 — ${hint}.`);
      return;
    }
    if (ref.error) {
      fail('resource', `${ref.from}: ${display}의 ${ref.error}.`);
      return;
    }
    const inside = refs.resolveInside(model.dir, ref.target);
    if (!inside.ok) {
      fail('resource', inside.reason === 'symlink-outside'
        ? `${ref.from}: ${display}가 채널 밖 경로 ${inside.real}을 가리킨다(채널 안 심볼릭 링크 ${ref.target}의 실체).`
        : `${ref.from}: ${display}가 채널 밖 경로 ${ref.target}을 가리킨다.`);
      return;
    }
    if (inside.exists) return;
    if (ref.attr === 'url()' || ref.attr === '@import') fail('resource', `${ref.from}: ${display}가 가리키는 ${ref.target}이 없다.`);
    else fail(ref.kind === 'link' ? 'href' : 'resource', `${ref.from}: ${display}가 가리키는 ${ref.target}이 없다.`);
  };

  for (const page of model.pages) {
    failures.push(...channel.specTraces(page.root, page.file));

    const seenM = new Map();
    for (const marker of page.markers) {
      if (marker.id.startsWith('temp-')) fail('temp-id', `${page.file}: 잠정 번호 data-m="${marker.id}"가 남아 있다.`);
      seenM.set(marker.id, (seenM.get(marker.id) || 0) + 1);
    }
    for (const [id, count] of seenM) if (count > 1) fail('marker', `${page.file}: data-m="${id}"가 ${count}번 있다 — 페이지 안에서 유일해야 한다.`);

    const seenIds = new Map();
    page.ids.forEach((id) => seenIds.set(id, (seenIds.get(id) || 0) + 1));
    for (const [id, count] of seenIds) if (count > 1) fail('duplicate-id', `${page.file}: id="${id}"가 ${count}번 있다.`);

    refs.collectLocalRefs(page, model.dir).forEach(checkRef);
  }

  // §4-6: `DEMO:` 주석은 `| 교체: …`가 있어야 한다 — 없으면 인계 문서에 교체 지침을 쓸 수 없다
  for (const note of channel.collectNotes(model)) {
    if (note.kind === 'DEMO' && !note.replace) {
      fail('demo-format', `${note.file}:${note.line} DEMO: 주석에 \`| 교체: …\`가 없다(§4-6 형식 \`DEMO: 동작 | 교체: 지침\`).`);
    }
    // 변경 주석(2026-10-29): 버전이 없으면 CHANGELOG에 모을 수 없다
    if (note.kind === 'CHG' && !note.version) {
      fail('chg-format', `${note.file}:${note.line} CHG 주석에 버전이 없다(§4-6 형식 \`CHG v{버전}: 바뀐 내용\` — 버전은 이 변경이 실려 나갈 퍼블 버전).`);
    }
  }

  // CSS 안의 url() 자원
  for (const file of model.files.filter((f) => f.endsWith('.css') && !f.startsWith('spec/'))) {
    refs.collectLocalRefs({ file }, model.dir).forEach(checkRef);
  }

  // 로드 순서: 모든 화면 페이지 = structure.css(+ pageCss[page]) · structure.js(+ pageJs[page])
  const s = model.structure;
  if (s && Array.isArray(s.css) && Array.isArray(s.js)) {
    for (const page of model.pages.filter((p) => !p.preview)) {
      const actual = channel.loadOrder(page);
      for (const kind of ['css', 'js']) {
        const own = (s[kind === 'css' ? 'pageCss' : 'pageJs'] || {})[page.file] || [];
        const expected = [...s[kind], ...own];
        if (JSON.stringify(actual[kind]) !== JSON.stringify(expected)) {
          fail('load-order', `${page.file}: ${kind.toUpperCase()} 로드 순서 [${actual[kind].join(', ')}] ≠ structure.yml [${expected.join(', ')}]`);
        }
      }
    }
  }

  // 미리보기 페이지: 공통 css/js 순서의 부분 수열이면 통과. 순서 뒤바뀜·structure.yml에 없는 공통 경로는 실패
  if (s && Array.isArray(s.css) && Array.isArray(s.js)) {
    for (const page of model.pages.filter((p) => p.preview)) {
      const actual = channel.loadOrder(page);
      for (const kind of ['css', 'js']) {
        const common = s[kind];
        let cursor = -1;
        for (const file of actual[kind]) {
          const at = common.indexOf(file);
          if (at === -1) {
            fail('load-order', `${page.file}: 공통 ${kind.toUpperCase()} \`${file}\`가 structure.yml ${kind} 목록에 없다 [${common.join(', ')}].`);
          } else if (at <= cursor) {
            fail('load-order', `${page.file}: ${kind.toUpperCase()} 로드 순서 [${actual[kind].join(', ')}]가 structure.yml [${common.join(', ')}]의 순서를 따르지 않는다(부분 수열이어야 한다).`);
            break;
          } else {
            cursor = at;
          }
        }
      }
    }
  }

  const failedRules = new Set(failures.map((f) => (/^\[([^\]]+)\]/.exec(f) || [])[1]));
  const passed = RULES.filter((r) => !failedRules.has(r)).map((r) => ({ rule: r, label: RULE_LABELS[r] }));
  return { failures, warnings, passed };
}

/** `binding verify --ids` 입력(§4-7-8): 화면 페이지만. states·overlays는 map.yml 키. */
function extractIds(model) {
  const ids = { screens: [], markers: {}, states: {}, overlays: {} };
  for (const page of model.pages) {
    if (page.preview || !page.screenId) continue;
    const screenId = page.screenId;
    ids.screens.push(screenId);
    ids.markers[screenId] = [...new Set(page.markers.map((m) => m.id))].sort(byNumberThenText);
    const map = model.maps.get(page.file);
    const data = (map && map.data) || {};
    ids.states[screenId] = Object.keys(data.states && typeof data.states === 'object' ? data.states : {});
    ids.overlays[screenId] = Object.keys(data.overlays && typeof data.overlays === 'object' ? data.overlays : {});
  }
  return ids;
}

function byNumberThenText(a, b) {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isInteger(na) && Number.isInteger(nb)) return na - nb;
  return String(a).localeCompare(String(b));
}

module.exports = { RULES, RULE_LABELS, check, extractIds };
