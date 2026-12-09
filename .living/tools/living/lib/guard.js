'use strict';

/**
 * 읽기 시점 대조의 연결점(계약 §3-4-4 관문 보강): 관문을 통과한 변경 명령의 세션을 프로세스에 하나 둔다.
 * 도구는 범위 근거 입력(manifest·자리 목록·치환 실행 기록)을 **읽을 때마다** `assertScope(이름, 읽은 내용, {id: 요청한 식별자})`를 부른다.
 * 세션이 없으면(읽기 전용 명령, 관문을 거치지 않는 내부 모듈 단위 테스트) 아무것도 하지 않는다 — 실행 파일의 변경 명령은
 * 언제나 관문을 거쳐 세션을 만든다(관문 진입점 테스트가 고정).
 */
let session = null;

function set(s) {
  session = s;
}

/** opts.id = 도구가 **요청한 식별자**(파일 이름에서 온 operationId·runId) — 대조 키는 이것이다(계약 §3-4-4, 2026-10-02). */
function assertScope(name, content, opts) {
  if (session && typeof session.assertScope === 'function') session.assertScope(name, content, opts || {});
}

/**
 * 체크포인트 대조(계약 §3-4-5 "체크포인트 종류와 반영 중 대조"): 빌드(`build:start`·`build:publish`)·반영(`apply:①②③`)이
 * 정해진 지점에서 부른다. 세션이 없으면(관문을 거치지 않는 내부 모듈 단위 테스트) 아무것도 하지 않고 null을 돌려준다.
 */
function assertCheckpoint(point, data) {
  if (session && typeof session.assertCheckpoint === 'function') return session.assertCheckpoint(point, data);
  return null;
}

/** 빌드가 HANDOFF·리뷰 문서에 적을 체크포인트 요약(세션이 없으면 null). */
function checkpointInfo() {
  if (session && typeof session.checkpointInfo === 'function') return session.checkpointInfo();
  return null;
}

/**
 * 빌드 예외 승인 기록(**발행 전**, 계약 §3-4-5 확인 의무 장부 "빌드") — 장부에 완료까지 기록하고, 승인 대상이 장부에 없거나 열린 의무가 아니면 던진다.
 * 세션이 없으면 아무것도 하지 않는다.
 */
function recordBuild(info) {
  if (session && typeof session.recordBuild === 'function') return session.recordBuild(info);
  return null;
}

/** 발행 직전 장부 재검사(현재 장부를 다시 읽는다) — 승인 기록·장부 상태·(최종본) 열린 의무가 어긋나면 던진다. 세션이 없으면 아무것도 하지 않는다. */
function verifyBuild(info) {
  if (session && typeof session.verifyBuild === 'function') return session.verifyBuild(info);
  return null;
}

/**
 * 발행 기록(계약 §4-8 "발행 안전" — intent/commit/abort, `lib/publication.js`)을 프로젝트 잠금 안에서 덧붙인다. 세션이 없으면(관문을 거치지 않는 내부 모듈 호출) 아무것도 하지 않는다.
 * 의도 기록이 실패하면 던진다 — 산출물을 옮기기 전에 멈춘다.
 */
function recordPublish(entry) {
  if (session && typeof session.recordPublish === 'function') return session.recordPublish(entry);
  return null;
}

/** 빌드별 화면 소스 지문(§4-8, 2026-10-12) — 발행 의도 기록에 싣는다. 세션이 없으면 null. */
function sourceRecord(info) {
  if (session && typeof session.sources === 'function') return session.sources(info);
  return null;
}

/** 최종 발행 뒤 반영 항목의 처음 들어간 최종 빌드 버전 기록(§4-12). 세션이 없으면 아무것도 하지 않는다. */
function recordIncluded(info) {
  if (session && typeof session.recordIncluded === 'function') return session.recordIncluded(info);
  return null;
}

/** 이 세션의 프로젝트 폴더(발행 판정이 기록을 찾는 곳) — 세션이 없으면 null. */
function projectRoot() {
  return session && session.root ? session.root : null;
}

module.exports = { set, assertScope, assertCheckpoint, checkpointInfo, recordBuild, verifyBuild, recordPublish, sourceRecord, recordIncluded, projectRoot };
