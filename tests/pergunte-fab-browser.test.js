'use strict';
// @ts-check
require('./_setup');

// O botão flutuante do Pergunte é só ícone e nunca cobre conteúdo nem ações da tela.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');
const { readForEditor } = require('../config/config-editor.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { writeParameters, baseParameters } = require('./_setup');

const LARGURAS = [390, 820, 1440];

/** @param {{x: number, y: number, width: number, height: number}} a @param {{x: number, y: number, width: number, height: number}} b */
function seCruzam(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

/** @param {import('playwright').Page} page */
async function rolarAteOFim(page) {
  await page.evaluate(() => { const s = document.querySelector('.db-scroll'); if (s) s.scrollTop = s.scrollHeight; });
  await page.waitForTimeout(200);
}

/** @param {import('playwright').Page} page */
async function simularConfiguracao(page) {
  writeParameters(baseParameters());
  const payload = {
    ok: true, ...readForEditor(createLocaleContext('pt-BR')), financialProfiles: {}, pendingAccounts: [],
    consentHealth: [], identityCandidates: [], nextSteps: null, sarcasmo: 'desativado',
  };
  await page.route('**/api/config', route => route.request().method() === 'GET'
    ? route.fulfill({ json: payload }) : route.fulfill({ json: { ok: true } }));
  await page.route('**/api/config/sources', route => route.fulfill({ json: {
    ok: true, available: true, accounts: [], categories: [], groups: [] } }));
}

test('Pergunte: botão só com ícone, alvo de toque ≥ 44px e sem cobrir o Salvar nem o fim das listas', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());

  for (const width of LARGURAS) {
    const page = await browser.newPage({ viewport: { width, height: 844 } });
    await page.route('**/api/pergunte/status', route => route.fulfill({ json: {
      ok: true, configured: true, provider: 'anthropic', questions: 0, limit: 100, consentVersion: 4 } }));
    await simularConfiguracao(page);
    const fab = page.locator('#pergunte-open');

    await page.goto(`${base}/transacoes`);
    await page.locator('#trx-list > *').first().waitFor();
    assert.equal((await fab.innerText()).trim(), '', `rótulo textual visível @${width}`);
    assert.equal(await fab.getAttribute('aria-label'), 'Pergunte');
    assert.equal(await fab.getAttribute('title'), 'Pergunte');
    await rolarAteOFim(page);
    const box = /** @type {any} */ (await fab.boundingBox());
    assert.ok(box.width >= 44 && box.height >= 44, `alvo de toque ${box.width}x${box.height} @${width}`);
    const ultimo = /** @type {any} */ (await page.locator('#trx-list > *').last().boundingBox());
    assert.ok(!seCruzam(box, ultimo), `o botão cobre o último item da lista @${width}`);

    await page.goto(`${base}/configuracao`);
    await page.click('#cfg-tabs .viewtab:has-text("Conexões")');
    const editar = page.locator('[data-editar="actual"]');
    if (await editar.getAttribute('aria-expanded') !== 'true') await editar.click();
    await page.fill('[data-path="actual.budgetName"]', 'Alterado');
    await page.locator('[data-path="actual.budgetName"]').blur();
    await page.locator('#cfg-save').waitFor();
    await rolarAteOFim(page);
    const salvar = /** @type {any} */ (await page.locator('#cfg-save').boundingBox());
    const barra = /** @type {any} */ (await page.locator('#cfg-actions').boundingBox());
    const fabConfig = /** @type {any} */ (await fab.boundingBox());
    assert.ok(!seCruzam(fabConfig, salvar), `o botão cobre o Salvar @${width}`);
    assert.ok(!seCruzam(fabConfig, barra), `o botão cobre a barra de ação @${width}`);
    assert.ok(fabConfig.y >= 0 && fabConfig.y + fabConfig.height <= 844, `o botão saiu da tela @${width}`);

    await page.click('#cfg-reset');
    await page.waitForTimeout(100);
    const solto = /** @type {any} */ (await fab.boundingBox());
    assert.ok(solto.y > fabConfig.y, `o botão não desce quando a barra some @${width}`);
    await page.close();
  }
});

test('Pergunte: botão recolhe ao rolar para baixo, volta ao rolar para cima e ao parar', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  const browser = await chromium.launch(chromiumLaunchOptions());
  t.after(() => browser.close());
  for (const width of LARGURAS) {
    const page = await browser.newPage({ viewport: { width, height: 500 } });
    await page.route('**/api/pergunte/status', route => route.fulfill({ json: {
      ok: true, configured: true, provider: 'anthropic', questions: 0, limit: 100, consentVersion: 4 } }));
    await page.goto(`${base}/transacoes`);
    await page.locator('#trx-list > *').first().waitFor();
    const fab = page.locator('#pergunte-open');
    const rolar = top => page.evaluate(y => { document.querySelector('.db-scroll').scrollTop = y; }, top);
    const quieto = async () => (await fab.getAttribute('data-quiet')) !== null;
    assert.equal(await quieto(), false, `parado @${width}`);
    await rolar(150);
    await page.waitForTimeout(300);
    assert.equal(await quieto(), true, `rolando para baixo @${width}`);
    await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('#pergunte-open')).opacity) < 0.5, null, { timeout: 500 });
    await rolar(20);
    await page.waitForTimeout(300);
    assert.equal(await quieto(), false, `rolando para cima @${width}`);
    await rolar(190);
    await page.waitForTimeout(150);
    assert.equal(await quieto(), true);
    await page.waitForTimeout(900);
    assert.equal(await quieto(), false, `ao parar @${width}`);
    await page.close();
  }
});
