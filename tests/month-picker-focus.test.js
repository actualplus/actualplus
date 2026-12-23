'use strict';
require('./_setup');

/**
 * Foco do seletor de mês: abrir o seletor e trocar o ano redesenham o
 * componente por innerHTML; o foco do teclado não pode cair no <body>.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { chromiumLaunchOptions, gotoQuiet } = require('./_web-harness.js');

/** @param {import('playwright').Page} page */
const focado = page => page.evaluate(() => {
  const el = document.activeElement;
  return el ? { classe: el.className, dir: el.getAttribute('data-dir'), ativo: el.classList.contains('active') } : null;
});

test('seletor de mês: foco no mês selecionado ao abrir e no botão de ano ao trocá-lo', async (t) => {
  const server = createFakeServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
  await page.clock.install({ time: new Date('2026-06-12T14:00:00') });
  await page.route('**/api/month-range', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ ok: true, min: '2024-01', max: '2026-12', maxByPage: {} }),
  }));
  try { await gotoQuiet(page, `http://127.0.0.1:${port}/dashboard`, { timeout: 20000 }); } catch { /* polling */ }
  const label = page.locator('.month-label').first();
  await label.waitFor({ state: 'visible', timeout: 12000 });

  await label.click();
  await page.waitForSelector('.month-picker', { state: 'visible', timeout: 5000 });
  const aberto = await focado(page);
  assert.ok(aberto && aberto.classe.includes('mp-cell') && aberto.ativo, 'abrir foca o mês selecionado');

  const anoBtn = page.locator('.mp-year-btn:not([disabled])').first();
  await anoBtn.waitFor({ state: 'attached', timeout: 5000 });
  const dir = await anoBtn.getAttribute('data-dir');
  await anoBtn.click();
  const trocado = await focado(page);
  assert.ok(trocado && trocado.classe.includes('mp-year-btn') && trocado.dir === dir,
    'trocar o ano mantém o foco no botão de ano');
});

test('seletor de mês: seta que chega ao teto da página passa o foco ao rótulo do mês', async (t) => {
  const server = createFakeServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await (await browser.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
  await page.clock.install({ time: new Date('2026-06-12T14:00:00') });
  await page.route('**/api/month-range', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ ok: true, min: '2024-01', max: '2026-12', maxByPage: { dashboard: '2026-07' } }),
  }));
  try { await gotoQuiet(page, `http://127.0.0.1:${port}/dashboard`, { timeout: 20000 }); } catch { /* polling */ }
  await page.locator('.month-label').first().waitFor({ state: 'visible', timeout: 12000 });

  const next = page.locator('#dash-btn-next');
  await next.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => /** @type {HTMLButtonElement|null} */ (document.querySelector('#dash-btn-next'))?.disabled, null, { timeout: 8000 });
  await page.waitForFunction(() => document.activeElement?.classList.contains('month-label'), null, { timeout: 8000 });
  const alvo = await focado(page);
  assert.ok(alvo && alvo.classe.includes('month-label'), 'o foco vai ao rótulo do mês, não ao body');
});
