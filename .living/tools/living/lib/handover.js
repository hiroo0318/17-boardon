'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

/**
 * 넘기기 점검(`living doctor --handover`, 계약 §3-2-1 "작업 폴더 동기화" — 브리프 git-sync-ready). 읽기 전용.
 * 넘길 수 없는 상태를 **모두** 보인다: 열린 작업 등록 · 진행 중 manifest · 프로젝트·바인딩·치환 잠금 · 장부의 판정 보류·손상·유실 · 미완성 발행 ·
 * 저장소에 들어가야 할 파일이 `.gitignore`에 걸림 · (Git 작업 트리라면) 커밋되지 않은 변경과 푸시되지 않은 커밋.
 * Git이 없거나 Git 작업 트리가 아니면 Git 항목만 건너뛴다(`skipped`).
 * 이 점검은 **이 PC의 기록과 상태만** 확인한다 — 상대가 pull했는지, 그동안 동시 작업이 없었는지, 병합으로 동료의 작업이 사라지지 않았는지는 증명하지 못한다.
 */
const NOTE =
  '이 점검은 이 PC의 기록과 상태만 확인한다 — 상대가 pull했는지, 동시 작업이 없었는지, 병합으로 동료의 작업이 사라지지 않았는지는 증명하지 못한다 ' +
  '(한쪽 파일을 통째로 고르는 병합은 유효한 기록이라 `doctor`도 탐지하지 못한다). 한 번에 한 명만 작업하는 운영 규칙으로 관리한다.';

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error || null };
}

/** Git 작업 트리 정보: { available, inside, top } */
function gitInfo(root) {
  const v = git(root, ['--version']);
  if (v.error || v.status !== 0) return { available: false, inside: false };
  const r = git(root, ['rev-parse', '--is-inside-work-tree']);
  return { available: true, inside: r.status === 0 && r.stdout.trim() === 'true' };
}

/**
 * 저장소에 반드시 들어가야 하는 경로(프로젝트 기준 상대) — 받는 쪽에 없으면 `doctor`가 실패하거나 확인 의무·반영 항목·발행 판정·바인딩이 사라지는 것.
 * 존재하는 것만 점검한다. 출력 폴더는 발행 기록이 가리키는 완료된 인계본과 옆 사본.
 */
function mustTrack(root, rec) {
  const rels = [
    '.living/project.json',
    '.living/obligations.json',
    '.living/obligations.journal.jsonl',
    '.living/publish.journal.jsonl',
    '.living/bin/living',
    '.living/bin/living.cmd', // Windows 짝 파일(windows-install 2026-11-04)
    '.living/history',
    '.living/obligations-lost',
    '.living/obligations-damaged',
    'AGENTS.md',
    'CLAUDE.md',
    '.gitattributes', // 줄바꿈 고정 관리 구간 — 넘겨받는 PC에서 해시가 어긋나지 않게
    // 등록한 도구의 스킬 폴더만(2026-11-02) — `agents` 기록이 없는 기존 프로젝트는 둘 다
    ...(rec.agents || ['claude', 'codex']).map((a) => (a === 'claude' ? '.claude/skills' : '.agents/skills')),
    '.living/skills',
    'binding/binding.log.jsonl',
    'binding/registry.json',
    'binding/pending/.gitkeep'
  ];
  // 설치된 도구 사본과 그 의존성(node_modules) — 프로젝트 쪽 .gitignore의 `node_modules`류 규칙이 걸리기 쉽다
  const tools = path.join(root, '.living', 'tools');
  if (fs.existsSync(tools)) {
    for (const t of fs.readdirSync(tools)) {
      rels.push(`.living/tools/${t}`);
      if (fs.existsSync(path.join(tools, t, 'node_modules'))) rels.push(`.living/tools/${t}/node_modules`);
    }
  }
  for (const k of require('./layout').publishKinds(rec)) rels.push(k.dir);
  if (rec.plan) rels.push(rec.plan);
  // 완료된 발행의 인계본·옆 사본·리뷰 문서(다음 빌드의 --prev와 직전 빌드 ID가 이것을 읽는다)
  try {
    const publication = require('./publication');
    const jr = publication.readJournal(root);
    if (!jr.problem) {
      for (const [, b] of publication.byBuild(jr.entries)) {
        if (!b.intent || !b.commit) continue;
        const out = path.isAbsolute(b.intent.outDir) ? b.intent.outDir : path.join(root, b.intent.outDir);
        for (const it of b.commit.items || []) {
          const rel = require('./record').relPosix(root, path.join(out, it.name)); // Git 경로와 같은 `/`
          if (!rel.startsWith('..') && !path.isAbsolute(rel)) rels.push(rel);
        }
      }
    }
  } catch (_) {
    /* 발행 기록을 못 읽으면 doctor가 따로 알린다 */
  }
  return [...new Set(rels)].filter((r) => fs.existsSync(path.join(root, r)));
}

function check(root, rec) {
  const work = require('./work');
  const obligations = require('./obligations');
  const publication = require('./publication');
  const lockLib = require('./file-lock');
  const blockers = [];
  const notes = [];
  const skipped = [];
  const block = (code, message, fix) => blockers.push({ code, message, fix });

  // 1. 열린 작업 등록 — 작업 등록은 이 PC에 묶여 있어 받는 쪽에서 이어지지 않는다
  const works = work.listWorks(root);
  for (const w of works) {
    block('open-work', `열린 작업 등록 ${w.id}(범위 ${(w.scope || []).join(', ') || '없음'}, 소유 ${w.owner || '?'}) — 작업 등록은 이 PC에 묶여 있어 받는 쪽에서 이어지지 않는다`, `living work end <토큰> --project . --expect <버전> (토큰이 없으면 living work inspect ${w.id} → living work release ${w.id} --confirmed-by <이름> --seen <지문>)`);
  }

  // 2. 진행 중 manifest(binding/pending)
  const pendingDir = path.join(root, rec.binding || 'binding', 'pending');
  let manifests = [];
  if (fs.existsSync(pendingDir)) manifests = fs.readdirSync(pendingDir).filter((n) => n.endsWith('.json')).sort();
  for (const m of manifests) {
    block('pending-manifest', `진행 중 바인딩 작업(manifest ${m}) — 끝내지 않은 채 넘기면 받는 쪽이 같은 작업을 이어받을 수 없다`, `living binding pending --dir ${rec.binding || 'binding'} --expect <버전> 로 상태를 보고 apply로 끝내거나 cancel로 되돌린다`);
  }

  // 2b. 보류·미완 치환 — 치환 백업(.sync-backup)은 저장소에 넣지 않으므로, 끝나지 않은 치환의 변경 파일만 넘어가면 되돌릴 수 없다
  for (const line of require('./install').pendingWork(root, rec).filter((x) => x.startsWith('보류·미완 치환'))) {
    block('pending-substitution', `${line} — 치환 백업은 저장소에 넣지 않아 받는 쪽에서 되돌릴 수 없다`, '`lv-sync`로 그 치환을 끝내거나 되돌린다(sync-subst restore·discard)');
  }

  // 3. 잠금(프로젝트·바인딩 레지스트리·치환)
  const locks = [
    ['project.lock', path.join(root, '.living', 'project.lock'), `living unlock --project . --confirmed-by <이름> --expect <버전>(보유자가 죽었을 때만)`],
    ['binding registry.lock', path.join(root, rec.binding || 'binding', 'registry.lock'), '바인딩 작업이 끝나면 사라진다 — 남아 있으면 `binding recover`'],
    ['sync.lock', path.join(root, '.sync-backup', 'sync.lock'), '치환 작업이 끝나면 사라진다 — 남아 있으면 `living sync-subst` 상태를 확인한다']
  ];
  for (const [label, file, fix] of locks) {
    if (!fs.existsSync(file)) continue;
    const held = lockLib.read(file);
    block('lock', `${label}이 남아 있다${held && held.data && held.data.pid ? `(보유 PID ${held.data.pid})` : ''} — 작업 중이거나 비정상 종료의 잔여물이다`, fix);
  }

  // 4. 확인 의무 장부 — 판정 보류·손상·유실
  const ob = obligations.status(root, rec, {});
  if (['pending', 'damaged', 'lost'].includes(ob.state)) {
    const fix = { pending: 'living obligations resolve-intent --adopt|--discard --confirmed-by <이름> --evidence "<메모>"', damaged: 'living obligations restore --confirmed-by <이름> --evidence "<메모>"', lost: 'living obligations resurvey …(화면마다 재조사를 끝낸다)' }[ob.state];
    block('ledger', `확인 의무 장부가 "${ob.state}"이다 — ${ob.problem || ''}`.trim(), fix);
  }

  // 5. 미완성 발행
  const pub = publication.openPublishes(root);
  if (pub.problem) block('publish-journal', `발행 기록을 확인할 수 없다 — ${pub.problem}`, 'living doctor 로 상세를 보고 사람이 판단한다');
  for (const o of pub.open || []) {
    block('incomplete-publish', `미완성 발행 ${o.name}(남은 파일 ${(o.evidence || []).map((e) => path.basename(e.path)).join(', ')}) — 정상본을 정하지 않고 넘기면 받는 쪽이 --prev로 쓸 수 없다`, 'living doctor 의 복구 순서(백업 폴더로 옮긴 뒤 다시 빌드)를 따른다');
  }

  // 6. Git 항목
  const g = gitInfo(root);
  if (!g.available) {
    skipped.push('Git이 없다 — Git 항목(.gitignore에 걸린 파일·미커밋 변경·미푸시 커밋)을 건너뛴다');
  } else if (!g.inside) {
    skipped.push('Git 작업 트리가 아니다 — Git 항목(.gitignore에 걸린 파일·미커밋 변경·미푸시 커밋)을 건너뛴다');
  } else {
    // 6a. 저장소에 들어가야 할 파일이 무시됨(.gitignore) — 추적 중인 파일은 무시 규칙이 걸려도 저장소에 있으므로 제외한다(check-ignore의 기본 동작)
    const tracked = mustTrack(root, rec);
    if (tracked.length) {
      const r = git(root, ['check-ignore', '-v', '--', ...tracked]);
      if (r.status === 0 && r.stdout.trim()) {
        const lines = r.stdout.trim().split('\n').map((l) => l.replace(/\t/, ' ← '));
        block('ignored-required', `저장소에 들어가야 할 파일이 .gitignore에 걸려 있다: ${lines.join('; ')}`, '해당 규칙을 .gitignore에서 빼거나 그 아래에 !부정 규칙을 둔다(하네스 관리 구간 밖에서) — `living upgrade`가 구간을 되돌린다');
      }
    }
    // 6b. 커밋되지 않은 변경 — 하네스 기록은 반드시, 그 밖(원본·산출물)도 알린다
    const st = git(root, ['status', '--porcelain', '--untracked-files=all']);
    if (st.status === 0) {
      const rows = st.stdout.split('\n').filter(Boolean).map((l) => ({ code: l.slice(0, 2), file: l.slice(3).replace(/^"|"$/g, '') }));
      const harness = rows.filter((x) => /^(\.living\/|binding\/)/.test(x.file));
      const others = rows.filter((x) => !/^(\.living\/|binding\/)/.test(x.file));
      if (harness.length) block('uncommitted-harness', `커밋되지 않은 하네스 기록 변경 ${harness.length}건: ${harness.slice(0, 8).map((x) => `${x.code.trim()} ${x.file}`).join(', ')}${harness.length > 8 ? ` 외 ${harness.length - 8}건` : ''}`, 'git add -A && git commit — 커밋한 뒤 다시 점검한다');
      if (others.length) block('uncommitted-other', `커밋되지 않은 변경(원본·산출물 등) ${others.length}건: ${others.slice(0, 8).map((x) => `${x.code.trim()} ${x.file}`).join(', ')}${others.length > 8 ? ` 외 ${others.length - 8}건` : ''}`, 'git add -A && git commit — 받는 쪽에 보이지 않는다');
    }
    // 6c. 푸시되지 않은 커밋
    const up = git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']);
    if (up.status === 0) {
      const ahead = git(root, ['rev-list', '--count', '@{upstream}..HEAD']);
      const n = Number(ahead.stdout.trim());
      if (ahead.status === 0 && n > 0) block('unpushed', `푸시되지 않은 커밋 ${n}개(${up.stdout.trim()} 기준)`, 'git push');
    } else {
      notes.push('추적하는 원격 브랜치(upstream)가 없어 푸시 여부를 확인하지 못했다 — `git push -u origin <브랜치>`로 올렸는지 직접 확인한다');
    }
  }

  return { ready: blockers.length === 0, label: blockers.length ? '넘길 수 없음' : '넘길 수 있음', blockers, notes, skipped, note: NOTE };
}

module.exports = { check, mustTrack, gitInfo, NOTE };
