'use strict';

const KIND_LABEL = { screen: '화면', marker: '마커', state: '상태', overlay: '오버레이' };
const WHO = { 2: '기획섹션', 3: '퍼블리싱섹션' };

function titleOf(registry, item) {
  if (item.kind === 'screen') {
    const screen = registry.screens[item.id];
    return (screen && screen.name) || (item.payload && item.payload.name) || '';
  }
  const screen = registry.screens[item.screenId];
  const bucket = screen && screen[{ marker: 'markers', state: 'states', overlay: 'overlays' }[item.kind]];
  const record = bucket && bucket[item.id];
  if (record) return record.title || record.label || '';
  return (item.payload && (item.payload.title || item.payload.label)) || '';
}

/** `binding pending --format md`의 한 줄 형식(§4B-4)과 같게. */
function bullet(registry, item) {
  const p = item.payload || {};
  const label = KIND_LABEL[item.kind] || item.kind;
  const title = titleOf(registry, item);
  const head = `${label} ${item.id}${title ? ` "${title}"` : ''}`;
  const who = `(${WHO[item.actorRoom] || `${item.actorRoom}번`}, ${item.versionId || '버전 미상'})`;
  if (item.op === 'issue') return `- [issue ${item.eventId}] ${head}${p.note || p.description ? ` — ${p.note || p.description}` : ''} ${who}`;
  if (item.op === 'relabel') return `- [relabel ${item.eventId}] ${label} ${item.id} "${p.previousTitle || ''}" → "${p.newTitle || ''}" ${who}`;
  if (item.op === 'delete') return `- [delete ${item.eventId}] ${head}${p.reason ? ` — ${p.reason}` : ''} ${who}`;
  const detail = p.before !== undefined || p.after !== undefined ? `before: ${p.before || '-'} / after: ${p.after || '-'}` : p.description || '';
  return `- [change ${item.eventId}${p.changeType ? ` ${p.changeType}` : ''}] ${head}${detail ? ` — ${detail}` : ''} ${who}`;
}

function manifestLines(manifests) {
  if (!manifests.length) return ['(없음)'];
  return manifests.map((m) => `- ${m.operationId} — phase ${m.phase} · 섹션 ${m.rooms.join(',') || '-'} · 화면 ${m.screenIds.join(', ') || '-'}`);
}

function verdict(channel) {
  if (!channel.blocked) return '최종 인계 가능(바인딩 기준)';
  const c = channel.counts;
  return `막힘 — ⑤ ${c.reverse}건 · ⑥ ${c.forward}건 · 진행 중 작업 ${c.manifests}건`;
}

function statusMarkdown(result) {
  const lines = [`# 동기화 현황 — binding revision ${result.revision} 기준${result.scope ? ` · 범위 ${result.scope.join(', ')}` : ''}`, ''];
  lines.push('> 판정은 **바인딩 기준**이다(교차 검증 ⑤·⑥·진행 중 작업). 산출물 검사(①~④)는 포함하지 않는다 — 최종 빌드가 따로 본다.', '');
  lines.push('## 진행 중 작업 (전역 — 범위와 무관하게 모든 퍼블 종류의 빌드를 막는다)', ...manifestLines(result.pendingManifests), '');
  for (const ch of result.channels) {
    lines.push(`## ${ch.prefix} — ${verdict(ch)}`);
    const sections = [
      ['⑤ 퍼블리싱섹션이 발생시킨 변경 — 기획섹션 미반영', ch.reverse],
      ['⑥ 기획섹션이 발생시킨 변경 — 퍼블리싱섹션 미반영', ch.forward],
      ['기획섹션 미완료(기획섹션 자기 작업)', ch.room2Incomplete],
      ['퍼블리싱섹션 미완료(퍼블리싱섹션 자기 작업)', ch.room3Incomplete]
    ];
    for (const [title, list] of sections) {
      lines.push(`### ${title}: ${list.length}건`);
      list.forEach((item) => lines.push(bullet(result.registry, item)));
    }
    lines.push('');
  }
  return lines.join('\n') + '\n';
}

function statusJson(result) {
  const { registry, ...rest } = result; // eslint-disable-line no-unused-vars
  return JSON.stringify(rest, null, 2) + '\n';
}

function diffMarkdown(result, classes) {
  const lines = [`# 동기화 대조 — binding revision ${result.revision} 기준${result.scope ? ` · 범위 ${result.scope.join(', ')}` : ''}`, ''];
  lines.push('## 요약');
  for (const [room, section] of Object.entries(result.sections)) {
    const name = room === '2' ? '기획섹션' : '퍼블리싱섹션';
    lines.push(`- ${name}(${section.input.kind}: ${section.input.path}) — ${classes.map((c) => `${c} ${section.counts[c]}`).join(' · ')}`);
  }
  lines.push('');
  const drift = result.items.filter((i) => ['누락', '결번 잔존', '미등록'].includes(i.class));
  const notable = result.items.filter((i) => ['대기', '대기(삭제)'].includes(i.class));
  const show = (title, list) => {
    lines.push(`## ${title}: ${list.length}건`);
    let current = null;
    for (const i of list) {
      const heading = `${i.section === 2 ? '기획섹션' : '퍼블리싱섹션'} · ${i.screenId}`;
      if (heading !== current) {
        lines.push(`### ${heading}`);
        current = heading;
      }
      lines.push(`- [${i.class}] ${KIND_LABEL[i.kind]} ${i.id}${i.registryTitle ? ` "${i.registryTitle}"` : ''}`);
    }
    lines.push('');
  };
  show('드리프트', drift);
  show('대기(드리프트 아님)', notable);
  lines.push(`## 재매핑 후보 묶음: ${result.candidates.length}건`);
  lines.push('(짝은 정하지 않았다 — 제안은 스킬이, 확정은 사람이 한다)');
  for (const c of result.candidates) {
    lines.push(`- ${c.section === 2 ? '기획섹션' : '퍼블리싱섹션'} · ${c.screenId || '(화면 종류)'} · ${KIND_LABEL[c.kind]}: 미등록 ${c.unregistered.join(', ')} ↔ ${c.absent.map((a) => `${a.class} ${a.id}${a.registryTitle ? ` "${a.registryTitle}"` : ''}`).join(', ')}`);
  }
  lines.push('', '## 범위 밖 산출물 식별자(분류하지 않음)');
  for (const [room, n] of Object.entries(result.outOfScope)) lines.push(`- ${room === '2' ? '기획섹션' : '퍼블리싱섹션'}: ${n}개`);
  lines.push('', '## 진행 중 작업(정상 진행 중 manifest는 대조를 막지 않는다)', ...manifestLines(result.pendingManifests));
  return lines.join('\n') + '\n';
}

function diffJson(result) {
  const { registry, ...rest } = result; // eslint-disable-line no-unused-vars
  return JSON.stringify(rest, null, 2) + '\n';
}

module.exports = { statusMarkdown, statusJson, diffMarkdown, diffJson, bullet, verdict };
