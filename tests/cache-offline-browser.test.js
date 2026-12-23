'use strict';
// @ts-check
require('./_setup');

/**
 * Cache offline (web/lib/cache.js, web/lib/router.js, web/insights.js): o que o
 * app guarda para aparecer com o servidor fora de alcance.
 *
 * Servidor fora = `/api/*` inteiro recusado pela rota do Playwright, com
 * `navigator.onLine` verdadeiro — Wi-Fi sem a VPN.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');

/** @param {import('node:test').TestContext} t */
async function setup(t) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage();
  // Servidor sintético e navegador no mesmo mês (o aquecimento segue o mês do servidor).
  await page.clock.setFixedTime('2026-06-12T14:00:00');
  /** @type {string[]} */
  const pedidos = [];
  page.on('request', req => {
    const url = new URL(req.url());
    if (url.pathname.startsWith('/api/')) pedidos.push(url.pathname + url.search);
  });
  return { base: `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`, page, pedidos };
}

/** @param {import('playwright').Page} page */
async function aguardarAquecimento(page) {
  await page.waitForFunction(() => typeof warmCache === 'function');
  await page.evaluate(() => warmCache({ force: true }));
}

/**
 * O mês anterior ao de hoje no relógio do navegador, como `prevMonth(todayMonth())`.
 * @param {import('playwright').Page} page
 */
function mesAnterior(page) {
  return page.evaluate(() => prevMonth(todayMonth()));
}

test('CACHE: o aquecimento guarda também o mês anterior das páginas de mês', async t => {
  const { base, page, pedidos } = await setup(t);
  await page.goto(`${base}/dashboard`);
  await aguardarAquecimento(page);
  const anterior = await mesAnterior(page);
  for (const rota of ['dashboard', 'mes', 'transacoes', 'contas', 'plano']) {
    assert.ok(pedidos.includes(`/api/${rota}?month=${anterior}`),
      `/api/${rota} do mês anterior não foi aquecido: ${pedidos.join(', ')}`);
  }
  assert.ok(pedidos.includes(`/api/relatorios/historico?month=${anterior}`));
});

test('CACHE: mês anterior abre com o servidor fora, sem "Sem conexão"', async t => {
  const { base, page } = await setup(t);
  await page.goto(`${base}/dashboard`);
  await aguardarAquecimento(page);
  const anterior = await mesAnterior(page);

  await page.route('**/api/**', route => route.abort());
  const resultado = await page.evaluate(m => cachedFetch('/api/transacoes?month=' + m)
    .then(r => ({ ok: Boolean(r.data && r.data.ok), fromCache: r.fromCache }), e => e.message), anterior);
  assert.deepEqual(resultado, { ok: true, fromCache: true });
});

test('CACHE: Insights mostra os cards guardados com o servidor fora', async t => {
  const { base, page } = await setup(t);
  await page.goto(`${base}/insights`);
  await page.waitForFunction(() => {
    const el = document.getElementById('ins-recorrencias');
    return el && !/Carregando/.test(el.textContent || '') && !el.querySelector('[data-card-retry]');
  });
  await aguardarAquecimento(page);

  await page.route('**/api/**', route => route.abort());
  await page.goto(`${base}/insights`);
  await page.waitForFunction(() => document.querySelector('#offline-banner')?.hasAttribute('data-visible'));
  for (const slot of ['ins-custo-dinheiro', 'ins-fora-do-padrao', 'ins-dias-sem-gasto', 'ins-divida-reserva', 'ins-recorrencias']) {
    await page.waitForFunction(id => {
      const el = document.getElementById(id);
      return el && !/Carregando/.test(el.textContent || '') && el.querySelector('.card');
    }, slot);
    assert.equal(await page.locator(`#${slot} [data-card-retry]`).count(), 0,
      `${slot} falhou em vez de mostrar o guardado`);
  }
  assert.equal(await page.locator('[data-weekend-retry]').count(), 0, 'finais de semana falhou');
});

test('CACHE: guardado vencido com o servidor no ar vai à rede', async t => {
  const { base, page, pedidos } = await setup(t);
  await page.goto(`${base}/dashboard`);
  await page.evaluate(() => cachedFetch('/api/mercado'));
  const antes = pedidos.filter(p => p === '/api/mercado').length;
  const r = await page.evaluate(() => cachedFetch('/api/mercado', { usable: () => false })
    .then(x => x.fromCache));
  assert.equal(r, false, 'vencido com servidor no ar não pode vir do cache');
  assert.equal(pedidos.filter(p => p === '/api/mercado').length, antes + 1);
});

test('CACHE: servidor que volta reaquece o cache sem esperar os 15 min', async t => {
  const { base, page, pedidos } = await setup(t);
  await page.goto(`${base}/dashboard`);
  await aguardarAquecimento(page);
  let fora = true;
  await page.route('**/api/**', route => (fora ? route.abort() : route.fallback()));
  await page.evaluate(() => probeServer());
  pedidos.length = 0;

  fora = false;
  await page.evaluate(() => probeServer());
  await page.waitForFunction(() => serverReachable());
  const anterior = await mesAnterior(page);
  const alvo = `/api/transacoes?month=${anterior}`;
  for (let i = 0; i < 50 && !pedidos.includes(alvo); i++) await page.waitForTimeout(100);
  assert.ok(pedidos.some(p => p.startsWith('/api/page/')), 'estrutura das páginas não foi reaquecida');
  assert.ok(pedidos.includes(alvo), 'dados não foram reaquecidos');
});
