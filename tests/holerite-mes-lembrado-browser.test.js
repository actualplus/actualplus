'use strict';
// Mês lembrado entre páginas: o Holerite abre na competência escolhida em Transações e, ao
// trocar de competência, deixa o mês para a página seguinte. Servidor falso de
// tools/screenshots, navegação SPA real (sidebar), Chromium.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');

const FIXED_NOW = new Date('2026-06-12T14:00:00');

/** @param {any} t */
async function start(t) {
  const server = createFakeServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.clock.install({ time: FIXED_NOW });
  return { page, base: `http://127.0.0.1:${/** @type {any} */ (server.address()).port}` };
}

/** @param {import('playwright').Locator} locator */
const monthText = async locator => (await locator.innerText()).replace(/\u00a0/g, ' ').trim();

/** Escolhe a competência no seletor padrão de Transações. */
async function pickTrxMonth(page, month, expected) {
  await page.locator('#trx-nav-mount .month-label').click();
  await page.locator(`.mp-cell[data-month="${month}"]`).click();
  await page.waitForFunction(text =>
    (document.querySelector('#trx-nav-mount .month-label')?.textContent || '').includes(text), expected);
}

test('mês lembrado: Transações escolhe março e o Holerite abre em março', async t => {
  const { page, base } = await start(t);
  await page.goto(`${base}/transacoes`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#trx-content');
  await pickTrxMonth(page, '2026-03', 'Março');

  await page.locator('a.sb-item[href="/holerite"]').click();
  await page.waitForURL('**/holerite');
  await page.waitForSelector('#hol-content', { state: 'visible' });
  assert.equal(await monthText(page.locator('#hol-head .month-label')), 'Março 2026');
});

test('mês lembrado: trocar a competência no Holerite leva o mês para Transações', async t => {
  const { page, base } = await start(t);
  await page.goto(`${base}/transacoes`, { waitUntil: 'networkidle' });
  await page.waitForSelector('#trx-content');
  await pickTrxMonth(page, '2026-03', 'Março');
  await page.locator('a.sb-item[href="/holerite"]').click();
  await page.waitForURL('**/holerite');
  await page.waitForSelector('#hol-content', { state: 'visible' });

  await page.locator('#hol-btn-prev').click();
  await page.waitForFunction(() =>
    (document.querySelector('#hol-head .month-label')?.textContent || '').includes('Fevereiro'));
  assert.equal(await monthText(page.locator('#hol-head .month-label')), 'Fevereiro 2026');

  await page.locator('a.sb-item[href="/transacoes"]').click();
  await page.waitForURL('**/transacoes');
  await page.waitForSelector('#trx-content');
  assert.equal(await monthText(page.locator('#trx-nav-mount .month-label')), 'Fevereiro 2026');
});
