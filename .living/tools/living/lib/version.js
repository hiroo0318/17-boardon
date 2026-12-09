'use strict';

/**
 * 하네스 버전(계약 §3-4-2, `living-gate` 열린 질문 결정 2026-10-01): 버전 하나로 통일한다 — 스킬은 `--expect <하네스 버전>`을 넘기고
 * `.living/project.json`의 호환 표(`compat.expect`)에 허용 버전 목록을 둔다. 구성요소별 버전(도구 8·living·스킬 3·템플릿·계약)은
 * 기록용이며 판정은 하네스 버전으로 한다.
 */
const HARNESS_VERSION = '1.0';

module.exports = { HARNESS_VERSION };
