'use strict';
require('./_setup');

/**
 * web/lib/router.js: gancho opcional `Pages[key].canLeave()`. Falso segura a
 * navegação (sem buscar a página nova, URL mantida); as demais páginas, que não
 * têm o gancho, navegam como sempre.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPage } = require('./_page-vm-harness.js');

/** @param {import('node:test').TestContext} t @param {{canLeave?: () => boolean, refresh?: () => Promise<void>}} cfg */
async function abre(t, cfg) {
  const rede = { online: true };
  const page = loadPage(t, {
    scripts: [], path: '/configuracao', now: '2026-08-01T12:00:00-03:00',
    globals: { serverReachable: () => rede.online, noteServerResponse: () => {}, probeServer: async () => 'online', offlineEmptyState: () => '<p>offline</p>' },
  });
  page.route(() => ({ status: 200, body: { ok: true, html: '<p>x</p>', meta: {} } }));
  const container = Object.assign(page.document.createElement('main'), { id: 'page-content' });
  page.document.body.appendChild(container);
  const w = page.window;
  w.Locale = { locale: 'pt-BR', pageHtml: (/** @type {any} */ j) => j.html, t: (/** @type {string} */ k) => k };
  Object.assign(page.document, { querySelectorAll: () => [], querySelector: () => null });
  let teardowns = 0;
  w.Pages = {
    configuracao: { init() {}, teardown() { teardowns++; }, ...cfg },
    forecast: { init() {}, teardown() {} },
  };
  page.run('web/lib/cache.js');
  page.run('web/lib/router.js');
  await page.tick(1000);
  page.requests.length = 0;
  const volta = async (/** @type {string} */ path) => {
    page.window.history.pushState({ key: 'forecast' }, '', path);
    page.window.dispatchEvent(Object.assign(new Event('popstate'), { state: { key: 'forecast' } }));
    await page.tick(500);
  };
  return { page, rede, volta, teardowns: () => teardowns, pedidos: () => page.requests.map(r => r.url) };
}

test('canLeave falso: não busca a página nova, não desmonta e mantém a URL', async t => {
  const app = await abre(t, { canLeave: () => false });
  await app.volta('/forecast');
  assert.deepEqual(app.pedidos(), []);
  assert.equal(app.teardowns(), 0);
  assert.equal(app.page.window.location.pathname, '/configuracao');
});

for (const [nome, cfg] of /** @type {Array<[string, {canLeave?: () => boolean}]>} */ ([
  ['canLeave verdadeiro', { canLeave: () => true }], ['sem canLeave', {}],
])) {
  test(`${nome}: navega e desmonta`, async t => {
    const app = await abre(t, cfg);
    await app.volta('/forecast');
    assert.ok(app.pedidos().some(u => u.includes('/api/page/forecast')), app.pedidos().join(','));
    assert.equal(app.teardowns(), 1);
  });
}

test('recusar Voltar/Avançar desfaz a travessia com history.go, sem empilhar nem apagar entradas', async t => {
  const app = await abre(t, { canLeave: () => false });
  const h = app.page.window.history;
  const idas = [];
  h.go = n => { idas.push(n); };
  const popstate = (state, path) => {
    h.state = state;
    app.page.window.location._go(path);
    app.page.window.dispatchEvent(Object.assign(new Event('popstate'), { state }));
  };
  const tamanho = h.length;
  // Voltar (destino idx -1 em relação à posição atual) e Avançar (idx +1).
  popstate({ key: 'forecast', idx: -1 }, '/forecast');
  await app.page.tick(500);
  assert.deepEqual(idas, [1]);
  // O popstate do history.go de reversão é ignorado: nem busca, nem outro go.
  popstate({ key: 'configuracao', idx: 0 }, '/configuracao');
  await app.page.tick(500);
  popstate({ key: 'forecast', idx: 1 }, '/forecast');
  await app.page.tick(500);
  assert.deepEqual(idas, [1, -1]);
  assert.equal(h.length, tamanho, 'nenhuma entrada acrescentada');
  assert.deepEqual(app.pedidos(), []);
  assert.equal(app.teardowns(), 0);
});

/** Clique simples num link interno (o router lê só `target.closest` e `getAttribute`). */
function clica(/** @type {any} */ page, /** @type {string} */ href) {
  const link = { getAttribute: () => href };
  const ev = Object.assign(new Event('click', { cancelable: true }), { button: 0 });
  Object.defineProperty(ev, 'target', { value: { closest: () => link } });
  page.document.dispatchEvent(ev);
  return ev;
}

test('clique no link da página atual com canLeave falso não busca nem desmonta', async t => {
  const app = await abre(t, { canLeave: () => false });
  const ev = clica(app.page, '/configuracao');
  await app.page.tick(500);
  assert.equal(ev.defaultPrevented, true);
  assert.deepEqual(app.pedidos(), []);
  assert.equal(app.teardowns(), 0);
});

test('clique no link da página atual com canLeave verdadeiro recarrega a página', async t => {
  const app = await abre(t, { canLeave: () => true });
  clica(app.page, '/configuracao');
  await app.page.tick(500);
  assert.equal(app.teardowns(), 1);
});

test('refreshCurrentPage recarrega sem consultar canLeave', async t => {
  let consultas = 0;
  const app = await abre(t, { canLeave: () => { consultas++; return false; } });
  await app.page.window.refreshCurrentPage();
  await app.page.tick(500);
  assert.equal(consultas, 0);
  assert.equal(app.teardowns(), 1);
});

test('navegação superada: a resposta atrasada não troca a página nem empilha o endereço', async t => {
  const app = await abre(t, {});
  const { page } = app;
  const w = page.window;
  /** @type {Record<string, (r: any) => void>} */
  const liberar = {};
  page.route((/** @type {any} */ req) => new Promise(resolve => {
    liberar[req.url.split('/api/page/')[1]] = () => resolve({ status: 200, body: { ok: true, html: '<p>x</p>', meta: {} } });
  }));
  const inits = [];
  // Páginas registradas depois do aquecimento: sem cache, a resposta vem da rede.
  w.Pages.plano = { init: () => inits.push('plano'), teardown() {} };
  w.Pages.mes = { init: () => inits.push('mes'), teardown() {} };
  clica(page, '/plano');
  await page.tick(10);
  clica(page, '/mes');
  await page.tick(10);
  liberar.mes();
  await page.tick(200);
  liberar.plano();
  await page.tick(200);
  assert.deepEqual(inits, ['mes']);
  assert.equal(w.location.pathname, '/mes');
});

test('recarga automática usa a atualização da página montada para preservar o rascunho', async t => {
  let recargas = 0;
  const app = await abre(t, { refresh: async () => { recargas++; } });
  await app.page.window.refreshCurrentPage();
  await app.page.tick(500);
  assert.equal(recargas, 1);
  assert.equal(app.teardowns(), 0);
});

test('offline sem cache mantém a página atual e oferece nova tentativa para o destino', async t => {
  const app = await abre(t, {});
  const { page } = app;
  page.window.Pages.plano = { init() {}, teardown() {} };
  page.route(() => { throw new TypeError('Failed to fetch'); });
  app.rede.online = false;
  clica(page, '/plano');
  await page.tick(500);
  assert.equal(app.teardowns(), 0);
  assert.equal(page.window.location.pathname, '/configuracao');
  const aviso = page.document.getElementById('page-offline-retry');
  assert.ok(aviso);
  app.rede.online = true;
  page.route(() => ({ status: 200, body: { ok: true, html: '<p>x</p>', meta: {} } }));
  aviso.querySelector('button').dispatch('click');
  await page.tick(500);
  assert.equal(page.window.location.pathname, '/plano');
  assert.equal(app.teardowns(), 1);
  assert.equal(aviso.hidden, true);
});

test('falha offline ao voltar restaura a posição sem criar outra entrada', async t => {
  const { page, rede, teardowns } = await abre(t, {});
  const w = page.window;
  w.Pages.plano = { init() {}, teardown() {} };
  const movimentos = [];
  w.history.go = n => movimentos.push(n);
  w.location._go('/plano?month=2026-08');
  w.history.state = { key: 'plano', idx: -1 };
  const tamanho = w.history.length;
  rede.online = false;
  page.route(() => { throw new TypeError('Failed to fetch'); });
  w.dispatchEvent(Object.assign(new Event('popstate'), { state: w.history.state }));
  await page.tick(500);
  assert.deepEqual(movimentos, [1]);
  assert.equal(w.history.length, tamanho);
  assert.equal(teardowns(), 0);
  w.location._go('/configuracao');
  w.dispatchEvent(Object.assign(new Event('popstate'), { state: { key: 'configuracao', idx: 0 } }));
  page.document.getElementById('page-offline-retry').querySelector('button').dispatch('click');
  assert.deepEqual(movimentos, [1, -1]);
});

test('navegação com push foca o conteúdo e a recarga preserva o foco externo', async t => {
  const { page } = await abre(t, {});
  clica(page, '/forecast');
  await page.tick(500);
  assert.equal(page.document.activeElement.id, 'page-content');
  const botao = page.document.createElement('button');
  page.document.body.appendChild(botao);
  botao.focus();
  await page.window.refreshCurrentPage();
  await page.tick(500);
  assert.equal(page.document.activeElement, botao);
});

test('recarga durante o intervalo até o swap da transição não descarta a navegação do usuário', async t => {
  const app = await abre(t, {});
  const doc = app.page.document;
  const swaps = [];
  Object.assign(doc, { startViewTransition: (/** @type {() => Promise<void>} */ cb) => { swaps.push(cb); return null; } });
  let inits = 0;
  app.page.window.Pages.forecast.init = () => { inits++; };
  const link = { getAttribute: () => '/forecast' };
  const alvo = { closest: () => link };
  doc.dispatchEvent(Object.defineProperties(new Event('click', { cancelable: true }), { button: { value: 0 }, target: { value: alvo } }));
  await app.page.tick(500);
  assert.equal(swaps.length, 1, 'transição agendada');
  const recarga = app.page.window.refreshCurrentPage();
  await app.page.tick(500);
  await swaps[0]();
  await recarga;
  assert.equal(inits, 1);
  assert.equal(app.page.window.location.pathname, '/forecast');
});
