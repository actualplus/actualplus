'use strict';
require('./_setup');

/**
 * D2 da revisão visual de 26/09/2026: Projeção ("Simular cenário") e Relatórios
 * ("Ir para a grade") ganharam um atalho para a grade que fecha a página. O que
 * este arquivo trava, no app completo do fake server de tools/screenshots:
 *
 * - o atalho leva a grade ao topo do scroller, sem ela ficar sob o shell;
 * - o foco vai junto (teclado e leitor de tela continuam de lá);
 * - a URL não muda — um `#hash` empilharia histórico e o "voltar" do router
 *   recarregaria a página em vez de devolver a rolagem;
 * - com movimento reduzido, a rolagem é instantânea.
 *
 * Desktop em Chromium 1920×1080; o telefone em WebKit 390×844 (o app é usado
 * só pelo iPhone), com skip declarado quando o binário não existe.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { chromiumLaunchOptions, gotoQuiet } = require('./_web-harness.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');

const CASES = [
  { route: '/forecast', link: 'a[data-jump="fc-grade"]', text: 'Ir para a grade', target: '#fc-grade' },
  { route: '/relatorios', link: 'a[data-jump="rel-grade"]', text: 'Ir para a grade', target: '#rel-grade' },
];

let server;
let base;

before(async () => {
  server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
});

after(() => server.close());

/** @param {import('playwright').Browser} browser @param {any} contextOpts
 * @param {{route: string, link: string, text: string, target: string}} c */
async function assertJump(browser, contextOpts, c) {
  const context = await browser.newContext({ colorScheme: 'dark', reducedMotion: 'reduce', ...contextOpts });
  const page = await context.newPage();
  try {
    await page.clock.install({ time: new Date('2026-06-12T14:00:00') });
    await gotoQuiet(page, `${base}${c.route}`, { timeout: 25000 }).catch(() => {});
    await page.waitForSelector(`${c.target} .grade-th`, { state: 'attached', timeout: 12000 });
    const link = page.locator(c.link);
    assert.equal((await link.innerText()).trim(), c.text);
    const before_ = page.url();
    const scrollerTop = await page.evaluate(() =>
      document.querySelector('.db-scroll')?.getBoundingClientRect().top ?? 0);

    await link.click();
    const geo = await page.evaluate(target => {
      const scroller = /** @type {HTMLElement} */ (document.querySelector('.db-scroll'));
      return {
        top: document.querySelector(target)?.getBoundingClientRect().top ?? -1,
        focused: document.activeElement === document.querySelector(target),
        scrolled: scroller.scrollTop,
        // Página que acaba antes: a rolagem para no fim e a grade fica à vista
        // mais abaixo — não há como trazê-la ao topo.
        atEnd: scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1,
        viewport: window.innerHeight,
      };
    }, c.target);
    assert.ok(geo.scrolled > 0, `${c.route}: o atalho não rolou a página`);
    assert.ok(geo.top >= scrollerTop, `${c.route}: grade sob o shell (${geo.top}px < ${scrollerTop}px)`);
    assert.ok(geo.top - scrollerTop < 40 || (geo.atEnd && geo.top < geo.viewport / 2),
      `${c.route}: grade a ${geo.top}px sem a rolagem ter chegado ao fim`);
    assert.equal(geo.focused, true, `${c.route}: o foco não acompanhou o atalho`);
    assert.equal(page.url(), before_, `${c.route}: o atalho mudou a URL`);
  } finally {
    await context.close();
  }
}

test('D2 · Chromium 1920×1080: atalho leva à grade, com foco e sem mudar a URL', async t => {
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const c of CASES) await assertJump(browser, { viewport: { width: 1920, height: 1080 } }, c);
});

test('D2 · WebKit 390×844: o mesmo atalho no telefone', async t => {
  try {
    await (await launchShared(webkit, { headless: true })).close();
  } catch {
    t.skip('WebKit indisponível (npx playwright install webkit && sudo npx playwright install-deps)');
    return;
  }
  const browser = await launchShared(webkit, { headless: true });
  t.after(() => browser.close());
  for (const c of CASES) {
    await assertJump(browser, { viewport: IPHONE_VIEWPORT, hasTouch: true, isMobile: true }, c);
  }
});
