'use strict';
require('./_setup');

// Referência do Dashboard: /api/dashboard é a única fonte do par mês/data.
// Cache antigo de Mês/Transações, navegação A→B→A, callback após reset,
// abertura só com cache e revalidações 200/304 não podem rebaixar a referência
// nem deixar a Segurança presa no carregamento.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { launchShared } = require('./_browser-pool.js');
const { createFakeServer } = require('../tools/screenshots/generate.js');
const { buildDashboardFixturePayload } = require('../tools/screenshots/dashboard-fixture.js');
const fixtures = require('../tools/screenshots/fixtures.js');
const { chromiumLaunchOptions, semNbsp } = require('./_web-harness.js');
const { nextMonth } = require('../lib/format-shared.js');

const MES = '2026-07';
const HOJE = '2026-07-11';

/**
 * @param {string} month
 * @param {{currentMonth?: string, today?: string, isCurrentMonth?: boolean}} [opts]
 */
function dashboardPayload(month, { currentMonth = MES, today = HOJE, isCurrentMonth } = {}) {
  const current = isCurrentMonth === undefined ? month === currentMonth : isCurrentMonth;
  const payload = /** @type {any} */ (buildDashboardFixturePayload(fixtures.dashboard, fixtures.dashboardExtras, {
    isCurrentMonth: current, currentMonth,
  }));
  payload.currentMonth = currentMonth;
  payload.today = today;
  if (month && month > currentMonth) {
    return { ok: true, regime: 'future', currentMonth, today,
      scheduled: { income: 0, expense: 0, technical: 0, net: 0 }, upcoming: [] };
  }
  if (!current) {
    payload.isCurrentMonth = false;
    payload.upcoming = [];
    payload.todaySchedules = [];
    payload.overdueSchedules = [];
    payload.salary = null;
    payload.dailyBudget = null;
  }
  return payload;
}

function segurancaPayload(currentMonth = MES, currentBalance = 2200000) {
  return {
    ok: true,
    currentMonth,
    reserve: { ...fixtures.horizonte.reserve, currentBalance },
    oneMonthAhead: { ...fixtures.horizonte.oneMonthAhead, currentMonth, currentMonthLabel: undefined },
  };
}

/** @returns {{promessa: Promise<any>, resolver: (valor?: any) => void}} */
function criarSinal() {
  /** @type {(valor?: any) => void} */
  let resolver = () => {};
  const promessa = new Promise(resolve => { resolver = resolve; });
  return { promessa, resolver };
}

/**
 * Espera um sinal do teste ou falha no mesmo prazo das asserções da página.
 * @param {Promise<any>} promessa @param {string} rotulo @param {number} [ms]
 */
function comPrazo(promessa, rotulo, ms = 6000) {
  /** @type {ReturnType<typeof setTimeout>|undefined} */ let timer;
  return Promise.race([
    promessa,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`tempo esgotado esperando ${rotulo}`)), ms);
    }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

/**
 * Conta quando o app terminou de ler o JSON de respostas cuja URL contém o
 * trecho. O timer deixa a cadeia de promises do app rodar antes do sinal.
 * @param {import('playwright').Page} page @param {string} trecho
 */
async function marcarJsonConsumido(page, trecho) {
  await page.addInitScript(trecho => {
    const original = /** @type {any} */ (Response.prototype.json);
    const win = /** @type {any} */ (window);
    win.__jsonConsumidos = win.__jsonConsumidos || [];
    /** @type {any} */ (Response.prototype).json = function (...args) {
      const url = this.url || '';
      return original.apply(this, args).then(data => {
        if (url.includes(trecho)) {
          setTimeout(() => { /** @type {any} */ (window).__jsonConsumidos.push(url); }, 0);
        }
        return data;
      });
    };
  }, trecho);
}

/** @param {import('playwright').Page} page @param {string} trecho */
function jsonConsumidos(page, trecho) {
  return page.evaluate(trecho => (/** @type {any} */ (window).__jsonConsumidos || [])
    .filter(url => url.includes(trecho)).length, trecho);
}

/** @param {import('playwright').Page} page @param {string} trecho @param {number} minimo */
async function esperarJsonConsumido(page, trecho, minimo) {
  await page.waitForFunction(({ trecho, minimo }) =>
    (/** @type {any} */ (window).__jsonConsumidos || [])
      .filter(url => url.includes(trecho)).length >= minimo, { trecho, minimo });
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
 * @param {{
 *   viewport?: {width: number, height: number},
 *   browserNow?: string,
 *   state?: {serverMonth: string, serverToday: string, holdSafety?: boolean, holdTrans?: boolean},
 *   search?: string,
 *   offline?: boolean,
 *   initScript?: (() => void) | {content: string},
 *   beforeGoto?: (page: import('playwright').Page, base: string) => Promise<void>,
 *   dashboard?: (ctx: any) => any,
 *   mes?: (ctx: any) => any,
 *   transacoes?: (ctx: any) => any,
 *   seguranca?: (ctx: any) => any,
 * }} [o]
 */
async function abrir(t, o = {}) {
  const server = createFakeServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`;
  const browser = await launchShared(chromium, chromiumLaunchOptions());
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: o.viewport || { width: 1440, height: 900 }, timezoneId: 'America/Sao_Paulo' });
  const state = o.state || { serverMonth: MES, serverToday: HOJE };
  if (o.initScript) await page.addInitScript(o.initScript);
  const offline = () => o.offline === true;

  await page.route('**/api/month-range', route => {
    if (offline()) return route.abort('failed');
    return route.fulfill({
      json: { ok: true, min: '2026-01', max: state.serverMonth,
        maxByPage: { transacoes: nextMonth(state.serverMonth), dashboard: nextMonth(state.serverMonth), plano: state.serverMonth } },
    });
  });
  await page.route('**/api/dashboard?*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const month = url.searchParams.get('month') || state.serverMonth;
    if (o.dashboard && await o.dashboard({ route, request, month, url, state }) !== false) return;
    if (offline()) { await route.abort('failed'); return; }
    await route.fulfill({ json: dashboardPayload(month, { currentMonth: state.serverMonth, today: state.serverToday }) });
  });
  await page.route('**/api/mes?*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (o.mes && await o.mes({ route, request, url, state }) !== false) return;
    if (offline()) { await route.abort('failed'); return; }
    await route.fulfill({ json: { ok: true, currentMonth: state.serverMonth, ...fixtures.relatorios } });
  });
  await page.route('**/api/transacoes?*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (o.transacoes && await o.transacoes({ route, request, url, state }) !== false) return;
    if (offline()) { await route.abort('failed'); return; }
    await route.fulfill({ json: { ok: true, currentMonth: state.serverMonth, today: state.serverToday, transactions: [] } });
  });
  await page.route('**/api/seguranca', async route => {
    if (o.seguranca && await o.seguranca({ route, state }) !== false) return;
    if (offline()) { await route.abort('failed'); return; }
    await route.fulfill({ json: segurancaPayload(state.serverMonth) });
  });
  if (o.beforeGoto) await o.beforeGoto(page, base);
  await page.clock.setFixedTime(o.browserNow || `${state.serverToday}T12:00:00`);
  await page.goto(`${base}/dashboard${o.search || ''}`, { waitUntil: 'domcontentloaded' });
  return { page, base, state };
}

test('cache antigo de Mês e Transações atrasados não rebaixa a referência nem descarta a Segurança', async t => {
  const segurancaRetida = criarSinal();
  const oldMesUrl = `/api/mes?month=${MES}`;
  const oldTransUrl = `/api/transacoes?month=${MES}&recent=1`;
  const { page } = await abrir(t, {
    viewport: { width: 1440, height: 900 },
    initScript: {
      content: `(() => {
        const orig = IDBObjectStore.prototype.get;
        const delayed = new Set(['${oldMesUrl}', '${oldTransUrl}']);
        IDBObjectStore.prototype.get = function(key) {
          const real = orig.call(this, key);
          if (!delayed.has(key)) return real;
          const entregues = window.__cachesAntigos = window.__cachesAntigos || [];
          let userSuccess = null;
          const proxy = new Proxy(real, {
            set(target, prop, value) {
              if (prop === 'onsuccess') {
                userSuccess = value;
                target.onsuccess = event => setTimeout(() => {
                  userSuccess.call(proxy, event);
                  setTimeout(() => entregues.push(key), 0);
                }, 180);
                return true;
              }
              target[prop] = value;
              return true;
            },
            get(target, prop) {
              if (prop === 'onsuccess') return userSuccess;
              const value = target[prop];
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
          return proxy;
        };
      })();`,
    },
    beforeGoto: async (page, base) => {
      await page.goto(`${base}/sw.js`);
      await gravarCache(page, oldMesUrl,
        { ok: true, currentMonth: '2026-06', timeline: null, expenseFlow: null, fixedRatioMax: 0.7 }, '"old-mes"');
      await gravarCache(page, oldTransUrl, {
        ok: true, currentMonth: '2026-06', today: '2026-06-30',
        transactions: [{ id: 'old-cache', date: HOJE, description: 'Do cache antigo', amount: -1234,
          currency: 'BRL', accountName: 'Conta Corrente', accountType: 'checking' }],
      }, '"old-trans"');
    },
    mes: async ({ route }) => {
      if (route.request().headers()['if-none-match'] === '"old-mes"') {
        await route.fulfill({ status: 304, headers: { ETag: '"old-mes"' } });
      } else {
        await route.fulfill({ json: { ok: true, currentMonth: MES, ...fixtures.relatorios } });
      }
      return true;
    },
    transacoes: async ({ route, url }) => {
      const inm = route.request().headers()['if-none-match'];
      if (url.searchParams.get('recent') === '1' && inm === '"old-trans"') {
        await route.fulfill({ status: 304, headers: { ETag: '"old-trans"' } });
        return true;
      }
      await route.fulfill({ json: { ok: true, currentMonth: MES, today: HOJE, transactions: [] } });
      return true;
    },
    seguranca: ({ route }) => { segurancaRetida.resolver(route); return true; },
  });
  page.setDefaultTimeout(5000);
  const heldSafety = await comPrazo(segurancaRetida.promessa, 'leitura de Segurança retida');
  await page.locator('#dash-content[data-scope="current"]').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !!document.querySelector('#dash-nav-mount .month-label')?.textContent?.match(/julho/i));
  await page.waitForFunction(urls => {
    const entregues = /** @type {any} */ (window).__cachesAntigos || [];
    return urls.every(url => entregues.includes(url));
  }, [oldMesUrl, oldTransUrl]);
  await page.locator('#dash-today .dash-today-row', { hasText: 'Do cache antigo' }).waitFor({ state: 'visible' });
  await heldSafety.fulfill({ json: segurancaPayload(MES, 2200000) });
  const card = page.locator('#dash-horizonte .dash-safety-card');
  await card.waitFor({ state: 'visible' });
  assert.match(semNbsp(await card.innerText()), /R\$ 22\.000,00/);
  assert.equal(await page.locator('[data-safety-state="loading"]').count(), 0);
  assert.match(await page.locator('#dash-nav-mount .month-label').innerText(), /julho/i);
  assert.equal(await page.locator('#dash-content').getAttribute('data-scope'), 'current');
  assert.match(await page.locator('#dash-today h2').innerText(), /^Últimas transações/i,
    'Transações usa o par confirmado pelo Dashboard, não o currentMonth/today do cache antigo');
  await page.locator('#dash-today .dash-today-row', { hasText: 'Do cache antigo' }).waitFor({ state: 'visible' });
});

test('A→B→A: resposta atrasada de Transações não rebaixa a referência nem descarta a Segurança de A', async t => {
  const juneTransRetida = criarSinal();
  const segurancaRetida = criarSinal();
  /** @type {any[]} */ const heldSafety = [];
  const juneTransUrl = '/api/transacoes?month=2026-06';
  const { page } = await abrir(t, {
    beforeGoto: async page => { await marcarJsonConsumido(page, juneTransUrl); },
    seguranca: ({ route }) => {
      heldSafety.push(route);
      segurancaRetida.resolver(route);
      return true;
    },
    transacoes: async ({ route, url }) => {
      if (url.searchParams.get('month') === '2026-06') {
        juneTransRetida.resolver(route);
        return true;
      }
      await route.fulfill({
        json: { ok: true, currentMonth: MES, today: HOJE,
          transactions: [{ id: 'julho', date: HOJE, description: 'Lançamento de julho', amount: -1000,
            currency: 'BRL', accountName: 'Conta Corrente', accountType: 'checking' }] },
      });
      return true;
    },
  });
  page.setDefaultTimeout(6000);
  await page.locator('#dash-content[data-scope="current"]').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !!document.querySelector('#dash-nav-mount .month-label')?.textContent?.match(/julho/i));
  await page.waitForFunction(() => !!document.querySelector('#dash-horizonte [data-safety-state="loading"]'));
  await comPrazo(segurancaRetida.promessa, 'leitura de Segurança de julho retida');
  await page.locator('#dash-btn-prev').click();
  await page.locator('#dash-content[data-scope="past"]').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !!document.querySelector('#dash-nav-mount .month-label')?.textContent?.match(/junho/i));
  const heldJuneTrans = await comPrazo(juneTransRetida.promessa, 'transações de junho retidas');
  await page.locator('#dash-btn-next').click();
  await page.locator('#dash-content[data-scope="current"]').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !!document.querySelector('#dash-nav-mount .month-label')?.textContent?.match(/julho/i));
  await page.waitForFunction(() => !!document.querySelector('#dash-horizonte [data-safety-state="loading"]'));
  const lidosJunho = await jsonConsumidos(page, juneTransUrl);
  await heldJuneTrans.fulfill({
    json: { ok: true, currentMonth: '2026-06', today: '2026-06-30', transactions: [] },
  });
  await esperarJsonConsumido(page, juneTransUrl, lidosJunho + 1);
  await heldSafety[0].fulfill({ json: segurancaPayload(MES, 2200000) });
  const card = page.locator('#dash-horizonte .dash-safety-card');
  await card.waitFor({ state: 'visible' });
  assert.match(semNbsp(await card.innerText()), /R\$ 22\.000,00/);
  assert.equal(await page.locator('[data-safety-state="loading"]').count(), 0);
  assert.match(await page.locator('#dash-nav-mount .month-label').innerText(), /julho/i);
  assert.match(await page.locator('#dash-today h2').innerText(), /^Últimas transações/i);
});

test('virada do mês confirmada invalida a Segurança em voo e carrega o recorte do mês novo', async t => {
  const primeiraSeguranca = criarSinal();
  const segundaSeguranca = criarSinal();
  /** @type {any[]} */ const safetyCalls = [];
  const { page, state } = await abrir(t, {
    browserNow: '2026-07-31T12:00:00',
    seguranca: async ({ route, state: current }) => {
      if (safetyCalls.length === 0) {
        safetyCalls.push(route);
        primeiraSeguranca.resolver(route);
        return true;
      }
      await route.fulfill({
        json: segurancaPayload(current.serverMonth, current.serverMonth === '2026-08' ? 2200000 : 1100000),
      });
      safetyCalls.push(route);
      if (safetyCalls.length === 2) segundaSeguranca.resolver(route);
      return true;
    },
  });
  page.setDefaultTimeout(6000);
  await page.locator('#dash-content[data-scope="current"]').waitFor({ state: 'visible' });
  await comPrazo(primeiraSeguranca.promessa, 'primeira leitura de Segurança retida');
  // Vai para o mês seguinte (futuro) e o servidor vira para ele enquanto a
  // primeira leitura de Segurança ainda está em voo.
  await page.locator('#dash-btn-next').click();
  await page.locator('#dash-content[data-scope="future"]').waitFor({ state: 'visible' });
  state.serverMonth = '2026-08';
  state.serverToday = '2026-08-03';
  await page.evaluate(() => { /** @type {any} */ (window).refreshVisiblePage(); });
  await page.locator('#dash-content[data-scope="current"]').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !!document.querySelector('#dash-nav-mount .month-label')?.textContent?.match(/agosto/i));
  await page.waitForFunction(() => !!document.querySelector('#dash-horizonte [data-safety-state="loading"]'));
  // A resposta antiga (julho) chega primeiro; o recorte de agosto precisa ser
  // buscado de novo e renderizado.
  await safetyCalls[0].fulfill({ json: segurancaPayload(MES, 1100000) });
  await comPrazo(segundaSeguranca.promessa, 'nova leitura de Segurança após a virada');
  const card = page.locator('#dash-horizonte .dash-safety-card');
  await card.waitFor({ state: 'visible' });
  assert.match(semNbsp(await card.innerText()), /R\$ 22\.000,00/);
  assert.ok(safetyCalls.length >= 2, 'a leitura obsoleta foi invalidada e o recorte correto foi pedido');
  assert.equal(await page.locator('[data-safety-state="loading"]').count(), 0);
  assert.equal(await page.locator('[data-safety-state="error"]').count(), 0);
  assert.match(await page.locator('#dash-nav-mount .month-label').innerText(), /agosto/i);
});

test('callback após reset da montagem não repovoa a referência nem descarta a Segurança do mês novo', async t => {
  const state = { serverMonth: MES, serverToday: HOJE, holdSafety: false, holdTrans: false };
  const transRetida = criarSinal();
  const segurancaRetida = criarSinal();
  /** @type {any[]} */ const heldSafety = [];
  const transAntigaUrl = `/api/transacoes?month=${MES}&recent=1`;
  const { page, state: live } = await abrir(t, {
    state,
    beforeGoto: async page => { await marcarJsonConsumido(page, transAntigaUrl); },
    transacoes: async ({ route, url, state: current }) => {
      if (url.searchParams.get('recent') === '1' && current.holdTrans) {
        current.holdTrans = false;
        transRetida.resolver(route);
        return true;
      }
      await route.fulfill({
        json: { ok: true, currentMonth: current.serverMonth, today: current.serverToday, transactions: [] },
      });
      return true;
    },
    seguranca: async ({ route, state: current }) => {
      if (current.holdSafety) {
        heldSafety.push(route);
        segurancaRetida.resolver(route);
        return true;
      }
      await route.fulfill({
        json: segurancaPayload(current.serverMonth, current.serverMonth === MES ? 1100000 : 2200000),
      });
      return true;
    },
  });
  page.setDefaultTimeout(6000);
  await page.locator('#dash-content[data-scope="current"]').waitFor({ state: 'visible' });
  await page.locator('#dash-horizonte .dash-safety-card').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !!document.querySelector('#dash-nav-mount .month-label')?.textContent?.match(/julho/i));
  // Dispara refresh e segura a revalidação de Transações em voo.
  live.holdTrans = true;
  await page.evaluate(() => { /** @type {any} */ (window).refreshVisiblePage(); });
  const heldTrans = await comPrazo(transRetida.promessa, 'revalidação de Transações retida');
  // A montagem é encerrada e refeita já no mês novo, com a Segurança em voo.
  live.serverMonth = '2026-08';
  live.serverToday = '2026-08-03';
  await page.evaluate(async () => {
    await /** @type {any} */ (window)._navigate('sobre', '/sobre', true);
  });
  live.holdSafety = true;
  await page.evaluate(async () => {
    await /** @type {any} */ (window)._navigate('dashboard', '/dashboard?mes=2026-08', true);
  });
  await page.locator('#dash-content[data-scope="current"]').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !!document.querySelector('#dash-nav-mount .month-label')?.textContent?.match(/agosto/i));
  await comPrazo(segurancaRetida.promessa, 'leitura de Segurança do mês novo retida');
  const lidosAntes = await jsonConsumidos(page, transAntigaUrl);
  // Resposta antiga da montagem anterior chega depois do reset.
  await heldTrans.fulfill({
    json: { ok: true, currentMonth: MES, today: HOJE,
      transactions: [{ id: 'antiga', date: HOJE, description: 'Resposta antiga', amount: -100,
        currency: 'BRL', accountName: 'Conta Corrente', accountType: 'checking' }] },
  });
  await esperarJsonConsumido(page, transAntigaUrl, lidosAntes + 1);
  // O aquecimento de cache pode pedir /api/seguranca de novo enquanto a
  // montagem nova está segurada; todas as leituras retidas precisam sair.
  live.holdSafety = false;
  const segurancasRetidas = heldSafety.slice();
  for (const route of segurancasRetidas) {
    await route.fulfill({ json: segurancaPayload('2026-08', 2200000) });
  }
  const card = page.locator('#dash-horizonte .dash-safety-card');
  await card.waitFor({ state: 'visible' });
  assert.match(semNbsp(await card.innerText()), /R\$ 22\.000,00/);
  assert.equal(await page.locator('[data-safety-state="loading"]').count(), 0);
  assert.match(await page.locator('#dash-nav-mount .month-label').innerText(), /agosto/i);
  assert.equal(await page.locator('#dash-content').getAttribute('data-scope'), 'current');
});

test('abertura só com cache em 390 e 1440 mantém mês/data, totais, escala e tooltips', async t => {
  const browserNow = '2026-07-12T12:00:00';
  const dashUrl = `/api/dashboard?month=${MES}`;
  const mesUrl = `/api/mes?month=${MES}`;
  const transUrl = `/api/transacoes?month=${MES}&recent=1`;
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    const { page } = await abrir(t, {
      viewport,
      browserNow,
      offline: true,
      beforeGoto: async (page, base) => {
        await page.goto(`${base}/sw.js`);
        await gravarCache(page, dashUrl, dashboardPayload(MES, { today: HOJE }), '"dash"');
        await gravarCache(page, mesUrl, { ok: true, currentMonth: MES, ...fixtures.relatorios }, '"mes"');
        await gravarCache(page, transUrl, {
          ok: true, currentMonth: MES, today: HOJE,
          transactions: [{ id: 'cache', date: HOJE, description: 'Do cache do servidor', amount: -1500,
            currency: 'BRL', accountName: 'Conta Corrente', accountType: 'checking' }],
        }, '"trans"');
        await gravarCache(page, '/api/seguranca', segurancaPayload(MES, 1100000), '"seg"');
      },
    });
    page.setDefaultTimeout(6000);
    await page.locator('#dash-content[data-scope="current"]').waitFor({ state: 'visible' });
    await page.waitForFunction(() => !!document.querySelector('#dash-nav-mount .month-label')?.textContent?.match(/julho/i));
    const mobile = viewport.width < 760;
    if (mobile) {
      await page.locator('#dash-mes-resumo .dash-sum-tab[data-sum-view="safety"]').click();
    }
    const card = page.locator(mobile
      ? '#dash-mes-resumo .dash-sum-safety' : '#dash-horizonte .dash-safety-card');
    await card.waitFor({ state: 'visible' });
    const cardText = semNbsp(await card.innerText());
    assert.match(cardText, /Reserva/);
    assert.match(cardText, /Mês à frente/);
    assert.match(cardText, /R\$ 11\.000,00/);
    const tips = await card.locator('[data-tooltip]').evaluateAll(els =>
      els.map(el => el.getAttribute('data-tooltip') || ''));
    assert.ok(tips.some(tip => /guardado para imprevistos/i.test(semNbsp(tip))), `${viewport.width}px: tooltip da Reserva`);
    assert.ok(tips.some(tip => /dinheiro que havia no começo do mês/i.test(semNbsp(tip))), `${viewport.width}px: tooltip do Mês à frente`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      `${viewport.width}px: sem overflow horizontal`);
    if (!mobile) {
      const fontes = await page.evaluate(() => ['.destino-hd-val', '.dash-safety-value', '.dash-safety-amount']
        .map(sel => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const cs = getComputedStyle(el);
          return `${cs.fontSize}/${cs.fontWeight}`;
        }).filter(Boolean));
      assert.equal(new Set(fontes).size, 1, `${viewport.width}px: escala monetária preservada (${fontes})`);
    }
    assert.match(await page.locator('#dash-today h2').innerText(), /^Últimas transações/i);
    const row = page.locator('#dash-today .dash-today-row', { hasText: 'Do cache do servidor' });
    await row.waitFor({ state: 'visible' });
    assert.match(semNbsp(await row.innerText()), /11\/07/);
    assert.doesNotMatch(semNbsp(await page.locator('#dash-today').innerText()), /12\/07/);
    assert.equal(await page.locator('[data-safety-state="loading"]').count(), 0);
    await page.close();
  }
});

test('revalidação 200 com data antiga não rebaixa a referência mais recente', async t => {
  const transRetida = criarSinal();
  const dashUrl = `/api/dashboard?month=${MES}`;
  const rows = [
    { id: 'hoje', date: HOJE, description: 'Do dia mais recente', amount: -1000,
      currency: 'BRL', accountName: 'Conta Corrente', accountType: 'checking' },
    { id: 'ontem', date: '2026-07-10', description: 'Do dia anterior', amount: -2000,
      currency: 'BRL', accountName: 'Conta Corrente', accountType: 'checking' },
  ];
  const { page } = await abrir(t, {
    browserNow: '2026-07-11T12:00:00',
    beforeGoto: async page => { await marcarJsonConsumido(page, dashUrl); },
    dashboard: async ({ route, request }) => {
      if (request.headers()['if-none-match'] === '"v2"') {
        await route.fulfill({ json: dashboardPayload(MES, { today: '2026-07-10' }), headers: { ETag: '"v1"' } });
      } else {
        await route.fulfill({ json: dashboardPayload(MES, { today: HOJE }), headers: { ETag: '"v2"' } });
      }
      return true;
    },
    transacoes: async ({ route, url, request }) => {
      if (url.searchParams.get('recent') !== '1') return false;
      if (!request.headers()['if-none-match']) {
        await route.fulfill({ json: { ok: true, transactions: rows }, headers: { ETag: '"t1"' } });
        return true;
      }
      transRetida.resolver(route);
      return true;
    },
  });
  page.setDefaultTimeout(6000);
  await page.locator('#dash-content[data-scope="current"]').waitFor({ state: 'visible' });
  await page.locator('#dash-today .dash-today-row').first().waitFor({ state: 'visible' });
  assert.equal(await page.locator('#dash-today .dash-today-row').count(), 2);
  await esperarJsonConsumido(page, dashUrl, 1);
  const dashLidosAntes = await jsonConsumidos(page, dashUrl);
  await page.evaluate(() => /** @type {any} */ (window).refreshVisiblePage());
  const heldTrans = await comPrazo(transRetida.promessa, 'revalidação de Transações retida');
  await esperarJsonConsumido(page, dashUrl, dashLidosAntes + 1);
  await heldTrans.fulfill({
    json: { ok: true, transactions: [...rows, { ...rows[1], id: 'extra', description: 'Extra' }] },
    headers: { ETag: '"t2"' },
  });
  await page.locator('#dash-today .dash-today-row', { hasText: 'Extra' }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('#dash-today .dash-today-row').count(), 3,
    'a referência continua no dia 11; a revalidação 200 com dia 10 não rebaixa o par');
  assert.match(await page.locator('#dash-nav-mount .month-label').innerText(), /julho/i);
  assert.equal(await page.locator('#dash-content').getAttribute('data-scope'), 'current');
});

test('revalidação 304 preserva o par provisório do cache e não usa o relógio do navegador', async t => {
  /** @type {string|null} */ let etagEnviada = null;
  const dashUrl = `/api/dashboard?month=${MES}`;
  const { page } = await abrir(t, {
    browserNow: '2026-07-12T12:00:00',
    beforeGoto: async (page, base) => {
      await page.goto(`${base}/sw.js`);
      await gravarCache(page, dashUrl, dashboardPayload(MES, { today: HOJE }), '"v1"');
    },
    dashboard: async ({ route }) => {
      etagEnviada = route.request().headers()['if-none-match'] || null;
      await route.fulfill({ status: 304, headers: { ETag: '"v1"' } });
      return true;
    },
    transacoes: async ({ route, url }) => {
      if (url.searchParams.get('recent') !== '1') return false;
      await route.fulfill({ json: { ok: true, transactions: [
        { id: 'servidor', date: HOJE, description: 'Do dia do servidor', amount: -1000,
          currency: 'BRL', accountName: 'Conta Corrente', accountType: 'checking' },
        { id: 'navegador', date: '2026-07-12', description: 'Do relógio do navegador', amount: -2000,
          currency: 'BRL', accountName: 'Conta Corrente', accountType: 'checking' },
      ] } });
      return true;
    },
  });
  page.setDefaultTimeout(6000);
  await page.locator('#dash-content[data-scope="current"]').waitFor({ state: 'visible' });
  await page.locator('#dash-today .dash-today-row', { hasText: 'Do dia do servidor' }).waitFor({ state: 'visible' });
  assert.equal(etagEnviada, '"v1"', 'a revalidação usa a ETag guardada');
  assert.equal(await page.locator('#dash-today .dash-today-row', { hasText: 'Do relógio do navegador' }).count(), 0);
  assert.match(await page.locator('#dash-nav-mount .month-label').innerText(), /julho/i);
});
