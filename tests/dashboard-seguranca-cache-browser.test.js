'use strict';
require('./_setup');

// Segurança (/api/seguranca) na virada de mês: um recorte cacheado do mês
// anterior não pode rebaixar a referência do Dashboard nem impedir a resposta
// fresca; o cache compatível e a falha recuperável seguem funcionando.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium, webkit } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');
const { buildDashboardFixturePayload } = require('../tools/screenshots/dashboard-fixture.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { chromiumLaunchOptions, semNbsp } = require('./_web-harness.js');

const MES = '2026-07';
const HOJE = '2026-07-11';
const MES_ANTERIOR = '2026-06';

function dashboardPayload(month) {
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: month === MES, currentMonth: MES,
  }));
  payload.today = HOJE;
  payload.currentMonth = MES;
  if (month !== MES) {
    payload.isCurrentMonth = false;
    payload.upcoming = [];
    payload.todaySchedules = [];
    payload.overdueSchedules = [];
    payload.salary = null;
    payload.dailyBudget = null;
  }
  return payload;
}

function seguranca(month, currentBalance) {
  return {
    ok: true,
    currentMonth: month,
    reserve: { ...fixtures.horizonte.reserve, currentBalance },
    oneMonthAhead: { ...fixtures.horizonte.oneMonthAhead, currentMonth: month, currentMonthLabel: undefined },
  };
}

/** Grava uma resposta no IndexedDB do aparelho antes da página abrir. */
async function gravarCache(page, url, data, etag = null) {
  await page.evaluate(({ url, data, etag }) => new Promise((resolve, reject) => {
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
      tx.objectStore('api-responses').put({ url, data, timestamp: Date.now(), etag });
      tx.oncomplete = () => { open.result.close(); resolve(undefined); };
      tx.onerror = () => reject(tx.error);
    };
  }), { url, data, etag });
}

/**
 * @param {import('node:test').TestContext} t
 * @param {{width: number, height: number}} [viewport]
 * @param {import('playwright').BrowserType} [engine]
 */
async function abrirBase(t, viewport = { width: 1440, height: 900 }, engine = chromium) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  const browser = await launchShared(engine, engine.name() === 'webkit' ? { headless: true } : chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport, timezoneId: 'America/Sao_Paulo' });
  await page.route('**/api/dashboard?*', route => {
    const month = new URL(route.request().url()).searchParams.get('month') || MES;
    route.fulfill({ json: dashboardPayload(month) });
  });
  await page.route('**/api/mes?*', route => route.fulfill({
    json: { ok: true, currentMonth: MES, ...fixtures.relatorios },
  }));
  await page.route('**/api/transacoes?*', route => route.fulfill({
    json: { ok: true, currentMonth: MES, today: HOJE, transactions: [] },
  }));
  await page.route('**/api/month-range', route => route.fulfill({
    json: { ok: true, min: '2026-01', max: MES, maxByPage: { dashboard: '2026-08', plano: MES } },
  }));
  await page.clock.setFixedTime(`${HOJE}T12:00:00`);
  return { base, page };
}

for (const engine of [chromium, webkit]) {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    test(`Segurança ${engine.name()} ${viewport.width}px: cache do mês anterior não rebaixa a referência nem impede a resposta fresca`, async t => {
      const { base, page } = await abrirBase(t, viewport, engine);
      await page.route('**/api/seguranca', route => route.fulfill({ json: seguranca(MES, 2200000) }));
      await page.goto(`${base}/sw.js`);
      await gravarCache(page, '/api/seguranca', seguranca(MES_ANTERIOR, 1100000), '"mes-anterior"');
      await page.goto(`${base}/dashboard`);
      const mobile = viewport.width < 760;
      if (mobile) await page.locator('#dash-mes-resumo .dash-sum-tab[data-sum-view="safety"]').click();
      const card = page.locator(mobile ? '#dash-mes-resumo .dash-sum-safety' : '#dash-horizonte .dash-safety-card');
      await card.waitFor({ state: 'visible' });
      assert.match(semNbsp(await card.innerText()), /R\$ 22\.000,00/,
        'a resposta fresca do mês ativo prevalece sobre o cache do mês anterior');
      assert.doesNotMatch(semNbsp(await card.innerText()), /R\$ 11\.000,00/);
      assert.equal(await page.locator('[data-safety-state="loading"]').count(), 0);
      assert.match(await page.locator('#dash-nav-mount .month-label').innerText(), /julho/i,
        'o mês de referência do servidor não é rebaixado pelo cache antigo');
      assert.equal(await page.locator('#dash-content').getAttribute('data-scope'), 'current');
      await page.close();
    });
  }
}

test('Segurança: cache do mesmo mês revalida e aplica a resposta fresca', async t => {
  const { base, page } = await abrirBase(t);
  /** @type {string|null} */ let etagRecebida = null;
  await page.route('**/api/seguranca', route => {
    etagRecebida = route.request().headers()['if-none-match'] || null;
    route.fulfill({ json: seguranca(MES, 2200000), headers: { ETag: '"versao-nova"' } });
  });
  await page.goto(`${base}/sw.js`);
  await gravarCache(page, '/api/seguranca', seguranca(MES, 1100000), '"versao-antiga"');
  await page.goto(`${base}/dashboard`);

  await page.waitForFunction(() => {
    const card = document.querySelector('#dash-horizonte .dash-safety-card');
    return !!card && /R\$ 22\.000,00/.test(card.textContent.replace(/\u00A0/g, ' '));
  });
  assert.equal(etagRecebida, '"versao-antiga"', 'a revalidação manda a ETag do cache compatível');
  assert.doesNotMatch(semNbsp(await page.locator('#dash-horizonte .dash-safety-card').innerText()),
    /R\$ 11\.000,00/);
  assert.equal(await page.locator('#dash-horizonte [data-safety-state="loading"]').count(), 0);
});

test('Segurança: cache compatível continua servindo quando a revalidação falha', async t => {
  const { base, page } = await abrirBase(t, { width: 390, height: 844 });
  await page.route('**/api/seguranca', route => route.abort('failed'));
  await page.goto(`${base}/sw.js`);
  await gravarCache(page, '/api/seguranca', seguranca(MES, 1100000), '"compativel"');
  await page.goto(`${base}/dashboard`);
  await page.locator('#dash-mes-resumo .dash-sum-tab[data-sum-view="safety"]').click();

  const safety = page.locator('#dash-mes-resumo .dash-sum-safety');
  await safety.waitFor({ state: 'visible' });
  assert.match(semNbsp(await safety.innerText()), /R\$ 11\.000,00/,
    'o recorte guardado do mês ativo continua aparecendo sem rede');
  assert.equal(await page.locator('#dash-mes-resumo [data-safety-state="error"]').count(), 0);
  assert.equal(await page.locator('#dash-mes-resumo [data-safety-state="loading"]').count(), 0);
});

test('Segurança: cache do mês anterior não vira erro permanente; retry recupera', async t => {
  const { base, page } = await abrirBase(t);
  /** @type {'falha'|'ok'} */ let fase = 'falha';
  await page.route('**/api/seguranca', route => {
    if (fase === 'falha') {
      return route.fulfill({ status: 500, contentType: 'application/json', body: '{"ok":false}' });
    }
    return route.fulfill({ json: seguranca(MES, 2200000) });
  });
  await page.goto(`${base}/sw.js`);
  await gravarCache(page, '/api/seguranca', seguranca(MES_ANTERIOR, 1100000), '"mes-anterior"');
  await page.goto(`${base}/dashboard`);

  const erro = page.locator('#dash-horizonte [data-safety-state="error"]');
  await erro.waitFor({ state: 'visible' });
  assert.match(semNbsp(await erro.innerText()), /Não foi possível carregar a Segurança\./);
  fase = 'ok';
  await erro.locator('[data-retry]').click();
  const card = page.locator('#dash-horizonte .dash-safety-card');
  await card.waitFor({ state: 'visible' });
  assert.match(semNbsp(await card.innerText()), /R\$ 22\.000,00/);
  assert.equal(await page.locator('#dash-horizonte [data-safety-state="error"]').count(), 0);
  assert.match(await page.locator('#dash-nav-mount .month-label').innerText(), /julho/i);
});

test('Segurança: navegação rápida conserva o mês ativo e aplica a resposta quando volta', async t => {
  const { base, page } = await abrirBase(t);
  /** @type {any} */ let pendente = null;
  let chamadas = 0;
  await page.route('**/api/seguranca', route => {
    chamadas++;
    if (chamadas === 1) { pendente = route; return; }
    return route.fulfill({ json: seguranca(MES, 2200000) });
  });
  await page.goto(`${base}/dashboard`);
  await page.locator('#dash-content[data-scope="current"]').waitFor();
  await page.waitForFunction(() => !!document.querySelector('#dash-content[data-scope="current"]'));
  // Vai para o mês passado e volta enquanto a primeira leitura ainda está em voo.
  await page.locator('#dash-btn-prev').click();
  await page.locator('#dash-content[data-scope="past"]').waitFor();
  await page.locator('#dash-btn-next').click();
  await page.locator('#dash-content[data-scope="current"]').waitFor();
  assert.ok(pendente, 'a leitura de Segurança ficou em voo durante a navegação');
  await pendente.fulfill({ json: seguranca(MES, 2200000) });

  const card = page.locator('#dash-horizonte .dash-safety-card');
  await card.waitFor({ state: 'visible' });
  assert.match(semNbsp(await card.innerText()), /R\$ 22\.000,00/);
  assert.equal(await page.locator('#dash-horizonte [data-safety-state="loading"]').count(), 0);
  assert.equal(await page.locator('#dash-horizonte [data-safety-state="error"]').count(), 0);
  assert.match(await page.locator('#dash-nav-mount .month-label').innerText(), /julho/i);
});
