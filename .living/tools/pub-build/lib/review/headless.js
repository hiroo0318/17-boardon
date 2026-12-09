'use strict';

const { pathToFileURL } = require('node:url');

/**
 * headless 검사(§4-8, 2026-09-27): Playwright(선택 의존성)가 있을 때만 리뷰 문서를 Chromium으로 열어
 * ① 콘솔 에러·페이지 에러 0 ② 모든 화면·상태·오버레이를 순회하며 진입 후 에러 0·위치 상태 일치를 확인한다.
 * 번들 Chromium이 없으면 설치된 Chrome(channel: 'chrome')으로 연다. 둘 다 실패하면 ⓒ(빌드 실패).
 */

/**
 * Playwright 로딩(§4-8 결과 분류): `MODULE_NOT_FOUND`이면서 찾지 못한 대상이 `playwright` 자체일 때만 ⓐ 패키지 없음.
 * 패키지는 있는데 내부 의존성이 없거나 로딩 중 예외가 나면 ⓑ 로딩 고장(fatal). requireFn은 테스트 주입점.
 */
function loadPlaywright(requireFn = require) {
  try {
    return { playwright: requireFn('playwright') };
  } catch (err) {
    const first = String((err && err.message) || '').split('\n')[0];
    if (err && err.code === 'MODULE_NOT_FOUND' && /^Cannot find module 'playwright'$/.test(first) && !requiredFromPlaywright(err)) {
      return { reason: 'dependency-missing', detail: first };
    }
    return { fatal: true, reason: `playwright 로딩 고장 — ${first || err}` };
  }
}

/** 찾지 못한 모듈을 요구한 쪽이 playwright 패키지 안이면(= 자체가 아니라 내부 의존성 문제) true. */
function requiredFromPlaywright(err) {
  const stack = Array.isArray(err.requireStack) ? err.requireStack : [];
  return stack.some((file) => /[\\/]node_modules[\\/]playwright(-core)?[\\/]/.test(file));
}

async function launch(options = {}) {
  const loaded = options.playwright ? { playwright: options.playwright } : loadPlaywright(options.requireFn);
  if (!loaded.playwright) return loaded;
  const { chromium } = loaded.playwright;
  const tried = [];
  for (const launchOptions of [{}, { channel: 'chrome' }]) {
    try {
      return { browser: await chromium.launch({ headless: true, ...launchOptions }) };
    } catch (err) {
      tried.push(`${launchOptions.channel || 'chromium(번들)'}: ${String(err.message).split('\n')[0]}`);
    }
  }
  // ⓒ 브라우저 미설치·실행 실패 — 빌드 실패. 시도한 채널과 설치 안내를 싣는다
  return { fatal: true, reason: `브라우저를 띄우지 못했다 — ${tried.join(' / ')} — \`npx playwright install chromium\`(tools/pub-build) 또는 Chrome 설치 후 다시 실행` };
}

/** 리뷰 문서를 열고 콘솔·페이지 에러를 모은다. 반환 { page, errors }. */
async function openReview(browser, file, query = '') {
  const page = await browser.newPage();
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  await page.goto(pathToFileURL(file).href + query);
  await page.waitForFunction(() => window.__lsReview && window.__lsReview.ready);
  await page.evaluate(() => window.__lsReview.ready);
  return { page, errors };
}

/** spec = assemble의 pages 요약 [{ screenId, states: {..}, overlays: {..} }]. */
async function runHeadless(file, pages, options = {}) {
  const started = await launch(options);
  if (!started.browser) return started.fatal ? { ran: false, fatal: true, reason: started.reason } : { ran: false, reason: started.reason, detail: started.detail };
  const { browser } = started;
  try {
    const { page, errors } = await openReview(browser, file);
    const targets = [];
    for (const p of pages) {
      targets.push({ screenId: p.screenId, state: null, overlayId: null });
      Object.keys(p.states).forEach((state) => targets.push({ screenId: p.screenId, state, overlayId: null }));
      Object.keys(p.overlays).forEach((overlayId) => targets.push({ screenId: p.screenId, state: null, overlayId }));
    }
    const problems = [];
    for (const target of targets) {
      const before = errors.length;
      const outcome = await page.evaluate(async (t) => {
        const result = await window.__lsReview.goTo(t);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return { result, location: window.__lsReview.location(), viewerErrors: window.__lsReview.errors.slice() };
      }, target);
      const label = [target.screenId, target.state, target.overlayId].filter(Boolean).join(' / ');
      if (!outcome.result || !outcome.result.ok) problems.push(`${label}: 진입 실패 ${JSON.stringify(outcome.result)}`);
      const loc = outcome.location;
      if (loc.screenId !== target.screenId || loc.state !== target.state || loc.overlayId !== target.overlayId) {
        problems.push(`${label}: 위치 상태 불일치 ${JSON.stringify({ screenId: loc.screenId, state: loc.state, overlayId: loc.overlayId })}`);
      }
      if (errors.length > before) problems.push(`${label}: 에러 ${errors.slice(before).join(' | ')}`);
    }
    if (errors.length && !problems.length) problems.push(...errors);
    await page.close();
    return { ran: true, ok: problems.length === 0, visited: targets.length, problems, errors };
  } finally {
    await browser.close();
  }
}

module.exports = { loadPlaywright, launch, openReview, runHeadless };
