'use strict';
// @ts-check
require('./_setup');

/**
 * Shell no computador entre 1024 e 1920px: nada estoura na horizontal nos pontos
 * que já estouraram (botão de recolher, agenda, pilares, sparkline) e a barra
 * lateral nasce recolhida quando aberta ela espremeria o conteúdo. Servidor
 * falso + fixtures, WebKit. `SHOTS_DIR` grava as capturas.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');

const WIDTHS = [1024, 1440, 1920];
const PAGES = [
  { route: '/dashboard', ready: '.dash-agenda-grid' },
  { route: '/transacoes', ready: '#trx-content .txn-row' },
  { route: '/agendamentos', ready: '.ag-rows' },
  { route: '/mercado', ready: '.mkt-spark-wrap' },
];
const BOXES = '#btn-sidebar-toggle, .dash-agenda-grid, .ag-rows, .ag-rows > *, '
  + '.mkt-spark-wrap, .db-scroll';

/** @param {import('node:test').TestContext} t
 * @param {{width: number, stored?: string, mobile?: boolean}} screen */
async function open(t, { width, stored, mobile = false }) {
  try { await (await launchShared(webkit, { headless: true })).close(); } catch {
    t.skip('WebKit indisponível');
    return null;
  }
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const browser = await launchShared(webkit, { headless: true });
  const viewport = mobile ? IPHONE_VIEWPORT : { width, height: 900 };
  const context = await browser.newContext({ viewport, hasTouch: mobile, isMobile: mobile });
  const page = await context.newPage();
  // O mês das fixtures: no relógio real Transações vem vazia.
  await page.clock.setFixedTime(new Date('2026-06-12T14:00:00'));
  t.after(async () => {
    await context.close();
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(() => resolve(undefined)));
  });
  if (stored !== undefined) {
    await page.addInitScript(value => localStorage.setItem('actualplus-sidebar-collapsed', value),
      stored);
  }
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  return { page, base };
}

/**
 * @param {import('playwright').Page} page
 * @param {string} base
 * @param {{route: string, ready: string}} target
 * @param {'visible'|'attached'} [state] */
async function visit(page, base, { route, ready }, state = 'visible') {
  await page.goto(base + route, { waitUntil: 'load' });
  await page.locator(ready).first().waitFor({ state: /** @type {any} */ (state) });
}

/** @param {import('playwright').Page} page */
const collapsed = page => page.evaluate(
  () => document.documentElement.classList.contains('sidebar-collapsed'));

for (const width of WIDTHS) {
  test(`${width}px: sem estouro horizontal`, async t => {
    const session = await open(t, { width });
    if (!session) return;
    const { page, base } = session;
    for (const target of PAGES) {
      await visit(page, base, target);
      const found = await page.evaluate(selector => [...document.querySelectorAll(selector)]
        .filter(el => el.getClientRects().length && el.scrollWidth > el.clientWidth)
        .map(el => `${el.id || el.className} ${el.scrollWidth}/${el.clientWidth}`), BOXES);
      assert.deepEqual(found, [], `${target.route} em ${width}px`);
      if (process.env.SHOTS_DIR) {
        const name = `${target.route.slice(1)}-${width}.png`;
        await page.screenshot({ path: path.join(process.env.SHOTS_DIR, name), fullPage: true });
      }
    }
  });
}

test('sem escolha gravada, a lateral recolhe abaixo de 1200px e acompanha a janela', async t => {
  const session = await open(t, { width: 1024 });
  if (!session) return;
  const { page, base } = session;
  await visit(page, base, PAGES[1]);
  assert.equal(await collapsed(page), true);
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.waitForFunction(
    () => !document.documentElement.classList.contains('sidebar-collapsed'));
  await page.setViewportSize({ width: 1199, height: 900 });
  await page.waitForFunction(
    () => document.documentElement.classList.contains('sidebar-collapsed'));
});

test('a escolha de manter a lateral aberta vale em 1024px', async t => {
  const session = await open(t, { width: 1024, stored: '0' });
  if (!session) return;
  await visit(session.page, session.base, PAGES[1]);
  assert.equal(await collapsed(session.page), false);
});

test('o botão de recolher mantém o alvo maior que o desenho', async t => {
  const session = await open(t, { width: 1440 });
  if (!session) return;
  const { page, base } = session;
  await visit(page, base, PAGES[0]);
  // `offsetWidth`: escondido, o botão está reduzido por `scale`.
  const size = await page.locator('#btn-sidebar-toggle')
    .evaluate(el => [/** @type {HTMLElement} */ (el).offsetWidth,
      /** @type {HTMLElement} */ (el).offsetHeight]);
  assert.deepEqual(size, [46, 46]);
});

test('390px: capturas do telefone', { skip: !process.env.SHOTS_DIR }, async t => {
  const session = await open(t, { width: 390, mobile: true });
  if (!session) return;
  for (const target of PAGES) {
    // No telefone os pilares ficam dobrados: basta existirem.
    await visit(session.page, session.base, target, 'attached');
    await session.page.waitForLoadState('networkidle');
    const name = `${target.route.slice(1)}-390.png`;
    await session.page.screenshot({ path: path.join(String(process.env.SHOTS_DIR), name) });
  }
});
