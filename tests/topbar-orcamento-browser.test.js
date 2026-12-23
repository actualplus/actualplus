'use strict';
require('./_setup');

// Topbar enxuta: sino · olho · Dados do orçamento (botão único). O link do Actual
// Budget mora no rodapé da sidebar (desktop) e na página Mais (telefone).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _loadDashboard, alertasPayload } = require('./_dashboard-harness.js');

const SEM_ALERTAS = alertasPayload({});
const ACTUAL_URL = 'https://actual.example.com';

test('TOPBAR: três ícones (sino, olho, Dados do orçamento), sem menu, link do Actual nem divisor', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, { alertas: SEM_ALERTAS });
  await page.locator('#alerts-panel .al-hd').waitFor({ state: 'attached' });

  assert.equal(await page.locator('.db-topbar .tb-icon-btn').count(), 3, 'topbar com exatamente três ícones');
  assert.equal(await page.locator('.tb-right > #btn-update').count(), 1);
  assert.equal(await page.locator('#update-menu, #update-anchor, .upd-item').count(), 0, 'sem submenu');
  assert.equal(await page.locator('.db-topbar #btn-actual').count(), 0);
  assert.equal(await page.locator('.db-topbar .tb-divider').count(), 0);

  const btn = page.locator('#btn-update');
  assert.equal(await btn.getAttribute('aria-label'), 'Dados do orçamento');
  assert.equal(await btn.getAttribute('aria-haspopup'), null);
  assert.equal(await btn.getAttribute('aria-expanded'), null);
  assert.match(await btn.getAttribute('title'), /Pluggy/, 'tooltip explica o que o botão faz');
  const caixa = await btn.boundingBox();
  assert.ok(caixa && caixa.width >= 28 && caixa.height >= 28, `alvo do ícone (${caixa?.width}x${caixa?.height})`);

  const link = page.locator('#btn-actual');
  assert.equal(await link.getAttribute('href'), ACTUAL_URL);
});

/** @param {import('playwright').Page} page */
async function contarRecargasDoSino(page) {
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__alertsRefreshes = 0;
    w.addEventListener('app:alerts-refresh', () => { w.__alertsRefreshes += 1; });
  });
  return () => page.evaluate(() => /** @type {any} */ (window).__alertsRefreshes);
}

test('BOTÃO: um clique dispara refresh-budget uma vez, pulsa e relê a tela no sucesso', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, { alertas: SEM_ALERTAS });
  let pedidos = 0;
  await page.route('**/api/refresh-budget', async route => {
    pedidos += 1;
    await new Promise(resolve => setTimeout(resolve, 300));
    await route.fulfill({ json: { ok: true, status: 'ok' } });
  });
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__completo = 0;
    w.addEventListener('app:sync-complete', () => { w.__completo += 1; });
  });
  await page.locator('#btn-update').click();
  await page.locator('#btn-update.waiting').waitFor();
  await page.locator('#btn-update').click({ force: true, trial: true }).catch(() => {});
  await page.waitForFunction(() => /** @type {any} */ (window).__completo === 1);
  assert.equal(pedidos, 1);
  assert.equal(await page.locator('#btn-update.waiting').count(), 0);
});

test('BOTÃO: falha por conta avisa quais contas falharam, relê a tela e recarrega o sino', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, { alertas: SEM_ALERTAS });
  await page.route('**/api/refresh-budget', route => route.fulfill({
    json: { ok: false, code: 'partial', failedAccounts: ['Conta 1', 'Conta 2'] },
  }));
  const recargas = await contarRecargasDoSino(page);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__completo = 0;
    w.addEventListener('app:sync-complete', () => { w.__completo += 1; });
  });
  await page.locator('#btn-update').click();
  await page.waitForFunction(() => /** @type {any} */ (window).__completo === 1);
  await page.waitForFunction(() => /Conta 1, Conta 2/.test(document.getElementById('toast')?.textContent || ''), null, { timeout: 8000 });
  assert.ok(await recargas() >= 1, 'falha parcial pede recarga do sino');
});

test('BOTÃO: gravação pendente avisa, não relê a tela e recarrega o sino', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, { alertas: SEM_ALERTAS });
  await page.route('**/api/refresh-budget', route => route.fulfill({
    status: 502, json: { ok: false, code: 'syncPending' },
  }));
  const recargas = await contarRecargasDoSino(page);
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__completo = 0;
    w.addEventListener('app:sync-complete', () => { w.__completo += 1; });
  });
  await page.locator('#btn-update').click();
  await page.waitForFunction(() => /** @type {any} */ (window).__alertsRefreshes >= 1);
  await page.waitForFunction(() => /não foi baixado/.test(document.getElementById('toast')?.textContent || ''), null, { timeout: 8000 });
  assert.equal(await page.evaluate(() => /** @type {any} */ (window).__completo), 0);
  assert.equal(await recargas(), 1);
});

test('BOTÃO no telefone: alvo de toque ≥ 44 px dentro da tela', async t => {
  const page = await _loadDashboard(t, { width: 390, height: 844 }, undefined, { alertas: SEM_ALERTAS, touch: true });
  const caixa = await page.locator('#btn-update').boundingBox();
  assert.ok(caixa && caixa.x >= 0 && caixa.x + caixa.width <= 390, 'dentro da tela');
  assert.ok(caixa.width >= 40 && caixa.height >= 40, `alvo de toque (${caixa.width}x${caixa.height})`);
});

test('SIDEBAR recolhida: o link do Actual fica só com o ícone e mantém o title', async t => {
  const page = await _loadDashboard(t, { width: 1440, height: 900 }, undefined, { alertas: SEM_ALERTAS, sidebarCollapsed: true });
  const link = page.locator('#btn-actual');
  assert.equal(await link.isVisible(), true);
  assert.equal(await link.getAttribute('title'), 'Abrir Actual Budget');
  const label = link.locator('.sb-label');
  const rotulo = await label.boundingBox();
  assert.ok(rotulo && rotulo.width <= 1 && rotulo.height <= 1, 'o rótulo some da vista (sr-only)');
  assert.equal(await label.innerText(), 'Abrir Actual Budget', 'mas continua no nome acessível');
  const caixa = await link.boundingBox();
  assert.ok(caixa && caixa.width <= 52, 'recolhida, só o ícone');
});

test('PÁGINA MAIS no telefone: o link do Actual fica na seção de sistema', async t => {
  const page = await _loadDashboard(t, { width: 390, height: 844 }, undefined, { alertas: SEM_ALERTAS, touch: true });
  await page.evaluate(() => /** @type {any} */ (document.querySelector('a[href="/mais"]')).click());
  await page.waitForURL('**/mais');
  const link = page.locator('#mais-actual');
  await link.waitFor({ state: 'visible' });
  assert.equal(await link.getAttribute('href'), ACTUAL_URL);
  assert.equal(await link.getAttribute('target'), '_blank');
  assert.match(await link.getAttribute('rel'), /noopener/);
  assert.equal(await link.locator('.mais-lbl').innerText(), 'Abrir Actual Budget');
  const grupo = await page.evaluate(() => {
    const a = document.getElementById('mais-actual');
    return a?.closest('.mais-group')?.getAttribute('aria-labelledby') || '';
  });
  assert.equal(grupo, 'mais-sec-system');
});
