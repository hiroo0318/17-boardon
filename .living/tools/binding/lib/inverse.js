'use strict';

/**
 * 역연산 정의(§4-7-6) — 보상 manifest의 **생성기**(cancel 자동 철회)와 **검증기**(plan --compensates)가
 * 이 표 하나만 공유한다. 생성기와 검증기가 역연산을 따로 정의하지 않는다.
 *
 *  원 이벤트                     →  역연산
 *  issue                        →  delete (같은 식별자)
 *  relabel {prev: A, new: B}    →  relabel {prev: B, new: A}
 *  change  {type, before X, after Y} → change {같은 type, before Y, after X}
 *  delete                       →  없음 — 역연산은 재발급인데 번호 재사용이 금지돼 있다
 */
const INVERSES = {
  issue: {
    op: 'delete',
    build: () => ({ reason: 'cancelled' }),
    // delete는 대상 식별자만 같으면 된다(사유는 자유)
    mismatch: () => null
  },
  relabel: {
    op: 'relabel',
    build: (orig) => ({ previousTitle: orig.newTitle, newTitle: orig.previousTitle }),
    mismatch: (orig, comp) =>
      comp.previousTitle !== orig.newTitle || comp.newTitle !== orig.previousTitle
        ? `relabel은 정확히 반대여야 합니다 — 기대 {previousTitle:"${orig.newTitle}", newTitle:"${orig.previousTitle}"}, 현재 {previousTitle:"${comp.previousTitle}", newTitle:"${comp.newTitle}"}.`
        : null
  },
  change: {
    op: 'change',
    build: (orig) => ({
      changeType: orig.changeType,
      description: `되돌림: ${orig.description || ''}`.trim(),
      before: orig.after,
      after: orig.before
    }),
    mismatch: (orig, comp) => {
      if (comp.changeType !== orig.changeType) {
        return `changeType이 원 이벤트(${orig.changeType})와 달라 역연산이 아닙니다 — 현재 ${comp.changeType}.`;
      }
      if (comp.before !== orig.after || comp.after !== orig.before) {
        return `change는 before/after가 정확히 반대여야 합니다 — 기대 {before:"${orig.after}", after:"${orig.before}"}, 현재 {before:"${comp.before}", after:"${comp.after}"}.`;
      }
      return null;
    }
  }
};

/** 식별자 키(보상 이벤트는 확정 ID만 쓴다 — screenRef가 실제 화면 ID면 허용). */
function keyOf(event) {
  if (event.kind === 'screen') return `screen|${event.id}`;
  const screenId = event.screenId || (event.screenRef && !String(event.screenRef).startsWith('temp-') ? event.screenRef : null);
  if (!screenId) return null;
  return `${screenId}|${event.kind}|${event.id}`;
}

function isReversible(op) {
  return Object.prototype.hasOwnProperty.call(INVERSES, op);
}

/**
 * 생성기: 원 변경 이벤트(로그의 확정 형태) → 역연산 이벤트의 골격.
 * eventId·actorRoom·versionId는 호출자가 채운다.
 */
function inverseOf(orig) {
  const rule = INVERSES[orig.op];
  if (!rule) return null;
  const event = {
    op: rule.op,
    kind: orig.kind,
    id: orig.id,
    payload: { ...rule.build(orig.payload || {}), compensatesEventId: orig.eventId }
  };
  if (orig.kind !== 'screen') event.screenId = orig.screenId;
  return event;
}

/** 검증기: 원 이벤트(로그의 확정 형태) ↔ 보상 이벤트가 정확한 역연산인지. 문제 목록을 돌려준다. */
function inverseProblems(at, orig, comp) {
  const rule = INVERSES[orig.op];
  if (!rule) return [`${at}: 원 ${orig.op}는 되돌릴 수 없습니다(역연산 없음).`];
  if (comp.op !== rule.op) {
    return [
      orig.op === 'issue'
        ? `${at}: 원 issue는 delete로 되돌립니다(현재 ${comp.op}).`
        : `${at}: 원 ${orig.op}은 역 ${rule.op}로 되돌립니다(현재 ${comp.op}).`
    ];
  }
  const origKey = keyOf(orig);
  const compKey = keyOf(comp);
  if (compKey !== origKey) {
    return [`${at}: 대상이 원 이벤트의 식별자(${origKey})와 다릅니다 — 현재 ${compKey || '(screenId 없음)'}.`];
  }
  const problem = rule.mismatch(orig.payload || {}, comp.payload || {});
  return problem ? [`${at}: ${problem}`] : [];
}

module.exports = { INVERSES, keyOf, isReversible, inverseOf, inverseProblems };
