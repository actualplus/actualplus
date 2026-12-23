'use strict';
// @ts-check
require('./_setup');

/**
 * Router + Configuração no navegador real: Voltar e Avançar com a confirmação de
 * saída aberta. Só a travessia mais recente decide; as superadas não mexem no histórico.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { abrirConexao } = require('./_configuracao-harness.js');
const { writeParameters, baseParameters } = require('./_setup');
const { readForEditor } = require('../config/config-editor.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');

/** Histórico: configuracao → dashboard → contas → configuracao (com alteração não salva) → plano à frente. */
async function preparar(/** @type {import('node:test').TestContext} */ t) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  writeParameters(baseParameters());
  const payload = { ok: true, ...readForEditor(createLocaleContext('pt-BR')), financialProfiles: {},
    pendingAccounts: [], consentHealth: [], identityCandidates: [], nextSteps: null, sarcasmo: 'desativado' };
  await page.route('**/api/config', route => route.fulfill({ json: payload }));
  await page.route('**/api/config/sources', route => route.fulfill({ json: {
    ok: true, available: true, accounts: [], categories: [], groups: [] } }));
  // O documento nasce em /configuracao: só assim o histórico inteiro é do mesmo
  // documento (de outra página, entrar na Configuração é uma carga completa).
  await page.goto(`${base}/configuracao`);
  await page.waitForFunction(() => !!/** @type {any} */ (window).Pages?.configuracao && /** @type {any} */ (window).refreshCurrentPage);
  const vai = async (/** @type {string} */ href, /** @type {string} */ path) => {
    await page.evaluate(h => { const a = document.createElement('a'); a.href = h; document.body.appendChild(a); a.click(); a.remove(); }, href);
    await page.waitForFunction(p => location.pathname === p, path);
    await page.waitForTimeout(400);
  };
  await vai('/dashboard', '/dashboard');
  await vai('/contas', '/contas');
  await vai('/configuracao', '/configuracao');
  await vai('/plano', '/plano');
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => location.pathname === '/configuracao');
  await page.waitForTimeout(400);
  await page.waitForSelector('[data-aba]');
  await abrirConexao(page, 'llm');
  await page.locator('[data-path="llm.anthropic.apiKey"]').fill('sk-nova');
  return { page, base };
}

/** Voltar e Avançar em sequência, com a pergunta de saída ainda aberta. */
async function voltaEAvanca(/** @type {import('playwright').Page} */ page) {
  await page.evaluate(() => { history.back(); });
  await page.waitForFunction(() => document.querySelector('.overlay .confirm-card'));
  await page.evaluate(() => { history.forward(); });
  await page.waitForTimeout(300);
}

test('Voltar e Avançar com a confirmação aberta: cancelar mantém URL e página em Configuração', async t => {
  const { page } = await preparar(t);
  await voltaEAvanca(page);
  await page.locator('.overlay [data-confirm="cancel"]').click();
  await page.waitForTimeout(500);
  assert.equal(new URL(page.url()).pathname, '/configuracao');
  assert.equal(await page.evaluate(() => document.querySelectorAll('.overlay').length), 0);
  assert.ok(await page.evaluate(() => !!document.querySelector('#page-content [data-path], #page-content form')));
  // O histórico segue íntegro: Avançar ainda leva ao plano (a entrada à frente não foi apagada).
  await page.evaluate(() => history.forward());
  await page.waitForSelector('.overlay .confirm-card');
});

test('dois Voltar com a confirmação aberta: confirmar vai ao destino do último', async t => {
  const { page } = await preparar(t);
  await page.evaluate(() => { history.back(); });
  await page.waitForSelector('.overlay .confirm-card');
  await page.evaluate(() => { history.back(); });
  await page.waitForTimeout(300);
  await page.locator('.overlay [data-confirm="ok"]').click();
  await page.waitForFunction(() => location.pathname === '/dashboard');
  await page.waitForTimeout(500);
  assert.equal(new URL(page.url()).pathname, '/dashboard');
});

test('dois Voltar com a confirmação aberta: cancelar devolve ao histórico de Configuração', async t => {
  const { page } = await preparar(t);
  await page.evaluate(() => { history.back(); });
  await page.waitForSelector('.overlay .confirm-card');
  await page.evaluate(() => { history.back(); });
  await page.waitForTimeout(300);
  await page.locator('.overlay [data-confirm="cancel"]').click();
  await page.waitForFunction(() => location.pathname === '/configuracao');
  await page.waitForTimeout(500);
  assert.equal(new URL(page.url()).pathname, '/configuracao');
  assert.ok(await page.evaluate(() => !!document.querySelector('[data-path="llm.anthropic.apiKey"]')));
});
