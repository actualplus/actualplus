'use strict';
// @ts-check
require('./_setup');

/**
 * Telemetria do aparelho (web/lib/telemetry.js) num navegador real: o lote que
 * sai ao esconder o app, com as medições que só o navegador dá (Server-Timing,
 * conexão, protocolo). O que entra no lote e o servidor fora são testados sem
 * navegador em telemetry-lote.test.js.
 *
 * O servidor de fixtures não manda `Server-Timing`; a rota do Playwright o
 * acrescenta, como o daemon faz (daemon/http.js `_json`).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { webkit } = require('playwright');
const { chromiumLaunchOptions, assertNoOverflow } = require('./_web-harness.js');
const T = require('../daemon/telemetry.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');
const { IPHONE_VIEWPORT } = require('../tools/screenshots/viewports.js');

/** @param {import('node:test').TestContext} t */
async function setup(t) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  const page = await browser.newPage();
  t.after(async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await browser.close();
    server.close();
  });
  /** @type {any[]} */
  const lotes = [];
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/telemetry') {
      lotes.push(JSON.parse(route.request().postData() || 'null'));
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
      return;
    }
    try {
      const resp = await route.fetch();
      const headers = { ...resp.headers() };
      if (url.pathname !== '/api/health') headers['server-timing'] = 'app;dur=40';
      // Local, a resposta leva ~5 ms — menos que os 40 declarados. O atraso
      // faz o total passar do servidor, como na rede de verdade.
      if (url.pathname === '/api/dashboard') await new Promise(r => setTimeout(r, 80));
      await route.fulfill({ response: resp, headers });
    } catch { /* o aquecimento do cache ainda pedia quando o teste fechou a página */ }
  });
  return { base: `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`, page, lotes };
}

/**
 * Espera o n-ésimo lote chegar. Folga larga: com a suíte inteira rodando, a volta
 * do servidor ainda dispara o recarregamento da página e o aquecimento do cache.
 * @param {any[]} lotes @param {number} n
 */
async function esperarLote(lotes, n) {
  for (let i = 0; i < 100 && lotes.length < n; i++) await new Promise(r => setTimeout(r, 100));
}

/**
 * O iOS esconde o app: `visibilitychange` com o documento oculto.
 * @param {import('playwright').Page} page @param {'hidden'|'visible'} estado
 */
async function visibilidade(page, estado) {
  await page.evaluate(s => {
    Object.defineProperty(document, 'visibilityState', { value: s, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, estado);
}

test('TELEMETRIA: ao esconder o app sai um lote com rede × servidor, cache e tela', async t => {
  const { base, page, lotes } = await setup(t);
  await page.goto(`${base}/dashboard`);
  await page.waitForFunction(() => !document.getElementById('dash-content')?.hidden);
  await page.waitForTimeout(300);
  await visibilidade(page, 'hidden');
  await esperarLote(lotes, 1);

  assert.equal(lotes.length, 1, 'um lote ao esconder');
  const lote = lotes[0];
  const dash = lote.client['/api/dashboard'];
  assert.ok(dash && dash.total.n >= 1, `rota do Dashboard ausente: ${Object.keys(lote.client)}`);
  assert.equal(dash.net.n, dash.total.n);
  // O servidor declarou 40 ms em cada resposta: a rede é o total menos isso.
  const servidor = dash.total.sumMs - dash.net.sumMs;
  assert.ok(Math.abs(servidor - 40 * dash.total.n) <= dash.total.n,
    `servidor somou ${servidor}ms em ${dash.total.n} pedidos`);
  assert.equal(dash.newConn + dash.reused, dash.total.n);
  assert.ok(Object.keys(dash.protocols).length >= 1);
  assert.ok(lote.probe.newConn + lote.probe.reused >= 1, 'a sonda entra como conexão');
  assert.equal(lote.probe.connect.n, lote.probe.newConn, 'handshake só das conexões novas');
  assert.ok(lote.cache['/api/dashboard'], 'acerto/erro de cache do Dashboard');
  assert.ok(lote.paint['/dashboard'], 'tempo até a tela do Dashboard');
});

const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 '
  + '(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

/** Resumo de verdade, montado pelo próprio daemon/telemetry.js. */
function resumo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'telemetry-ui-'));
  const t = T.createTelemetry({ filePath: path.join(dir, 'telemetry.json') });
  const rotas = ['/api/dashboard', '/api/mes', '/api/horizonte', '/api/transacoes', '/api/contas',
    '/api/plano', '/api/relatorios/historico', '/api/forecast', '/api/insights/recorrencias',
    '/api/transacoes · outro mês', '/api/page/insights'];
  for (const r of rotas) for (const ms of [30, 160, 390]) t.recordServer(r, ms, 20_000);
  /** @param {number[]} xs */
  const h = xs => { const x = T.emptyHist(); xs.forEach(ms => T.addSample(x, ms)); return x; };
  for (const device of ['iphone', 'desktop']) {
    t.ingest({
      device,
      client: Object.fromEntries(rotas.map(r => [r, {
        total: h([520, 760, 1400]), net: h([250, 300, 1200]),
        newConn: 1, reused: 2, protocols: { h2: 2, h3: 1 },
      }])),
      cache: Object.fromEntries(rotas.map(r => [r, { hit: 3, miss: 1 }])),
      paint: { '/dashboard': { cache: h([18, 22]), net: h([900]) } },
      reach: { outages: 2, outageMs: 25 * 60_000, maxOutageMs: 20 * 60_000 },
      probe: { newConn: 3, reused: 9, connect: h([480, 510, 560]) },
    });
  }
  return { ok: true, retentionDays: 7, ...t.summary() };
}

/**
 * @param {import('playwright').Browser} browser @param {string} base
 * @param {{width: number, height: number}} viewport
 */
async function abrirDesempenho(browser, base, viewport) {
  const telefone = viewport.width <= 480;
  const context = await browser.newContext({
    viewport, hasTouch: telefone, isMobile: telefone,
    ...(telefone ? { userAgent: IPHONE_UA } : {}),
  });
  const page = await context.newPage();
  const corpo = JSON.stringify(resumo());
  await page.route('**/api/telemetry', route => route.fulfill({
    status: 200, contentType: 'application/json', body: corpo,
  }));
  await page.goto(`${base}/sobre`);
  await page.locator('#sb-more').click();
  await page.locator('[data-menu="detalhes"]').click();
  await page.waitForFunction(
    () => document.querySelectorAll('#sb-perf-rows .dtable-row').length > 0);
  return { context, page };
}

test('DESEMPENHO: o cartão dos Detalhes técnicos cabe no iPhone (WebKit, 390px)', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  let browser;
  try { browser = await launchShared(webkit, { headless: true }); }
  catch { t.skip('WebKit indisponível (npx playwright install webkit)'); return; }
  t.after(() => browser.close());
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  const { page } = await abrirDesempenho(browser, base, IPHONE_VIEWPORT);

  assert.equal(await page.locator('#sb-perf-rows .dtable-row').count(), 11);
  const hint = await page.locator('#sb-perf-hint').textContent();
  assert.match(String(hint), /^Medianas de hoje · aparelho: iPhone$/);
  assert.equal(await page.locator('#sb-perf-facts .sobre-row').count(), 7);
  assert.match(String(await page.locator('#sb-perf-facts').textContent()),
    /25% de 12 · TCP \+ TLS \d+ ms/);
  assert.match(String(await page.locator('#sb-perf-facts').textContent()),
    /2 vezes · 25 min no total/);
  await assertNoOverflow(page, { label: 'Desempenho 390px' });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    'a página não rola na horizontal');
});

test('DESEMPENHO: no computador (1920px) fatos e tabela lado a lado, sem transbordar', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  const { page } = await abrirDesempenho(browser, base, { width: 1920, height: 1080 });
  const fatos = await page.locator('#sb-perf-facts').boundingBox();
  const tabela = await page.locator('.sobre-perf-card').boundingBox();
  assert.ok(fatos && tabela && Math.abs(fatos.y - tabela.y) < 2 && tabela.x > fatos.x,
    'fatos e tabela na mesma linha');
  assert.match(String(await page.locator('#sb-perf-hint').textContent()), /aparelho: computador$/);
  await assertNoOverflow(page, { label: 'Desempenho 1920px' });
});
