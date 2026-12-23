'use strict';
require('./_setup');

// Histórico de Relatórios no Chromium: troca de mês com resposta atrasada e falha do servidor.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { chromiumLaunchOptions } = require('./_web-harness.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { createFakeServer } = require('../tools/screenshots/' + 'generate.js');

test('Relatórios limpa histórico anterior e não derruba a página quando o novo histórico falha', async t => {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = /** @type {any} */ (server.address()).port;

  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.clock.install({ time: new Date('2026-08-01T12:00:00-03:00') });
  const browserErrors = [];
  page.on('console', msg => { if (msg.type() === 'error') browserErrors.push(msg.text()); });
  page.on('pageerror', error => browserErrors.push(error.message));

  /** @type {() => void} */
  let releaseJuly = () => {};
  const julyGate = new Promise(resolve => { releaseJuly = () => resolve(); });
  /** @type {() => void} */
  let signalJulyRequested = () => {};
  const julyRequested = new Promise(resolve => { signalJulyRequested = () => resolve(); });
  /** @type {() => void} */
  let signalJuneRequested = () => {};
  const juneRequested = new Promise(resolve => { signalJuneRequested = () => resolve(); });
  /** @type {() => void} */
  let signalWarmup = () => {};
  const warmupRequested = new Promise(resolve => { signalWarmup = () => resolve(); });
  // A página só mostra meses fechados: a abertura de agosto e o aquecimento
  // que pede agosto + julho caem todos na URL canônica de julho. O marcador
  // distingue a primeira resposta das revalidações do warm-up.
  let initialServed = false;
  let julyCount = 0;
  // Até o warm-up terminar, julho responde na hora e não conta: o portão é da
  // navegação.
  let measuring = false;
  const requestedMonths = [];
  await page.route('**/api/relatorios/historico*', async route => {
    const month = new URL(route.request().url()).searchParams.get('month');
    requestedMonths.push(month);
    if (month === '2026-07') {
      julyCount++;
      if (julyCount >= 2) signalWarmup();
    }
    if (month === '2026-07' && measuring) {
      signalJulyRequested();
      await julyGate;
    }
    if (month === '2026-06') {
      signalJuneRequested();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, error: 'histórico indisponível' }),
      });
      return;
    }
    const marker = !initialServed
      ? 'HISTÓRICO AGOSTO VISÍVEL'
      : (month === '2026-07' ? 'HISTÓRICO JULHO ATRASADO' : 'HISTÓRICO AGOSTO VISÍVEL');
    initialServed = true;
    const base = fixtures.relatoriosHistorico;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ...base,
        // O marcador visível vive no cabeçalho de mês da grade: o card
        // Transferências não lista mais as categorias numa legenda.
        grade: {
          ...base.grade,
          months: base.grade.months.map((m, i) => (i === 0 ? { ...m, month: undefined, label: marker } : m)),
        },
      }),
    });
  });

  try {
    await page.goto(`http://127.0.0.1:${port}/relatorios`);
    await page.getByText('HISTÓRICO AGOSTO VISÍVEL', { exact: true }).waitFor();
    assert.equal(await page.locator('#rel-content').isVisible(), true,
      JSON.stringify({ url: page.url(), browserErrors }));

    // `initRouter` (web/lib/router.js) agenda, 1s após o init, um warm-up de
    // cache que chama `prefetch()` de TODAS as páginas registradas — o de
    // Relatórios re-busca o histórico do mês corrente e do anterior. É request legítimo e
    // alheio ao que este teste mede, mas cai no mesmo `page.route`, e a
    // asserção final compara a lista inteira: sem absorvê-lo aqui, o teste
    // corre contra esse timer (era exatamente a falha intermitente que virou
    // permanente quando a sequência passou de 1s).
    await warmupRequested;
    await page.waitForLoadState('networkidle');
    requestedMonths.length = 0;
    measuring = true;

    const cachedJuly = {
      ...fixtures.relatoriosHistorico,
      grade: {
        ...fixtures.relatoriosHistorico.grade,
        months: fixtures.relatoriosHistorico.grade.months.map((m, i) => (
          i === 0 ? { ...m, month: undefined, label: 'HISTÓRICO JULHO EM CACHE' } : m
        )),
      },
    };
    await page.evaluate(({ url, data }) => new Promise((resolve, reject) => {
      const open = indexedDB.open('actualplus-cache', 1);
      open.onupgradeneeded = event => {
        const request = /** @type {IDBOpenDBRequest} */ (event.target);
        const db = request.result;
        if (!db.objectStoreNames.contains('api-responses')) {
          const store = db.createObjectStore('api-responses', { keyPath: 'url' });
          store.createIndex('timestamp', 'timestamp', { unique: false });
        }
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction('api-responses', 'readwrite');
        tx.objectStore('api-responses').put({ url, data, timestamp: Date.now() });
        tx.oncomplete = () => { open.result.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    }), {
      url: '/api/relatorios/historico?month=2026-07',
      data: cachedJuly,
    });

    await page.locator('#rel-btn-prev').click();
    await julyRequested;
    assert.equal(await page.getByText('HISTÓRICO AGOSTO VISÍVEL', { exact: true }).count(), 0,
      'o histórico anterior deve sair do DOM assim que começa a troca de mês');
    await page.getByText('HISTÓRICO JULHO EM CACHE', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Julho 2026' }).waitFor();
    assert.equal(await page.locator('#rel-xfers .card').first().isVisible(), true,
      'os cards do histórico devem renderizar a partir do cache enquanto a rede aguarda');

    await page.locator('#rel-btn-prev').click();
    await juneRequested;
    await page.getByRole('button', { name: 'Junho 2026' }).waitFor();
    await page.locator('[data-history-state="error"]').first().waitFor();
    assert.equal(await page.locator('#rel-content').isVisible(), true,
      'falha ao trocar de mês não pode derrubar a página inteira depois do primeiro render');
    assert.equal(await page.locator('#rel-xfers .card').first().isVisible(), true,
      'os slots de card continuam na página, cada um com seu estado de erro');
    assert.equal(await page.getByText('HISTÓRICO AGOSTO VISÍVEL', { exact: true }).count(), 0);

    const julyResponse = page.waitForResponse(response => (
      new URL(response.url()).pathname === '/api/relatorios/historico'
      && new URL(response.url()).searchParams.get('month') === '2026-07'
    ));
    releaseJuly();
    await julyResponse;
    await page.waitForLoadState('networkidle');
    assert.deepEqual(requestedMonths, ['2026-07', '2026-06']);
    assert.equal(await page.getByText('HISTÓRICO JULHO ATRASADO', { exact: true }).count(), 0,
      'revalidação SWR de uma geração anterior deve continuar ignorada');
    assert.equal(await page.getByText('HISTÓRICO JULHO EM CACHE', { exact: true }).count(), 0,
      'payload em IndexedDB de uma geração anterior não deve reaparecer');
    assert.ok(await page.locator('[data-history-state="error"]').count() > 0,
      'o erro do mês atual deve permanecer após a resposta antiga');
    assert.deepEqual(browserErrors, []);
  } finally {
    releaseJuly();
  }
});
