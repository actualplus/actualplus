'use strict';
// @ts-check
require('./_setup');

/**
 * Volta à aba na Sobre com o router real: web/lib/router.js e a Sobre escutam
 * `visibilitychange`, e a ordem dos ouvintes muda com o caminho de entrada.
 * Na carga direta de /sobre a página registra antes do router; na navegação
 * interna, depois. Nas duas, a volta é uma leitura e uma cadeia de 30 s, e a
 * falha dela é automática (aviso só na 2ª seguida).
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadPage } = require('./_page-vm-harness.js');

const PARTIAL = fs.readFileSync(path.join(__dirname, '..', 'web', 'partials', 'sobre.html'), 'utf8');
const DIAG = {
  ok: true, version: '2.135.5', uptime: 3600,
  abServerUrl: 'http://localhost:5006', syncWindows: [7, 13, 19, 22],
};
const PUXAR = {
  file: 'web/app.js', from: '// ─── PULL-TO-REFRESH', to: '// ─── MONTH SWIPE',
  contains: ['function initPullToRefresh', 'function refreshVisiblePage', 'let _visibleRefresh'],
};

/**
 * App com o router e a Sobre abertos, a primeira leitura feita e válida.
 * @param {import('node:test').TestContext} t
 * @param {'direta'|'interna'} entrada
 */
async function abre(t, entrada) {
  const direta = entrada === 'direta';
  const gravados = [];
  const page = loadPage(t, {
    shared: true,
    scripts: [],
    html: direta ? 'web/partials/sobre.html' : undefined,
    path: direta ? '/sobre' : '/dashboard',
    now: '2026-08-01T12:00:00-03:00',
    globals: { serverReachable: () => true, noteServerResponse: () => {}, probeServer: async () => 'online' },
  });
  let status = 200;
  page.route((req) => {
    if (req.url === '/api/diagnostics') return { status, body: DIAG };
    if (req.url === '/api/page/sobre') {
      const meta = { title: 'Sobre', navKey: 'sobre', pageTitle: null };
      return { status: 200, body: { ok: true, html: PARTIAL, meta } };
    }
    return { status: 200, body: { ok: true } };
  });
  const doc = /** @type {any} */ (page.document);
  doc.querySelector = () => null;
  doc.querySelectorAll = () => [];
  doc.body.appendChild(Object.assign(doc.createElement('main'), { id: 'page-content' }));
  const w = page.window;
  w.NotificationHistory = { captureLocal: (/** @type {unknown} */ e) => gravados.push(e) };
  page.run(PUXAR);
  page.run('web/lib/cache.js');
  page.run('web/sobre-model.js');
  page.run('web/sobre.js');
  const sobre = w.Pages.sobre;
  // O harness não monta a árvore do partial: o puxar-para-atualizar precisa do `.db-inner`.
  w.Pages.sobre = {
    ...sobre,
    init(/** @type {unknown} */ root) {
      const inner = Object.assign(doc.createElement('div'), { className: 'db-inner' });
      page.el('sb-scroll').appendChild(inner);
      return sobre.init(root);
    },
  };
  w.Pages.dashboard = { init() {}, teardown() {} };
  // A relocalização usa <template>, que o harness não tem: o HTML da rota já vem pronto.
  w.Locale = { ...w.Locale, pageHtml: (/** @type {{html: string}} */ p) => p.html };
  page.run('web/lib/router.js');
  await page.settle();
  if (!direta) {
    const link = { getAttribute: () => '/sobre' };
    const clique = Object.assign(new Event('click'), { button: 0 });
    Object.defineProperty(clique, 'target', { value: { closest: () => link } });
    doc.dispatchEvent(clique);
    await page.settle();
    await page.tick(250);
  }
  await page.tick(1000);
  assert.equal(page.el('sb-h-version').textContent, 'v2.135.5', 'a Sobre precisa estar montada');
  page.requests.length = 0;
  return {
    page,
    gravados,
    falhar: () => { status = 503; },
    chamadas: (/** @type {string} */ url) => page.requests.filter(r => r.url === url).length,
    /** @param {number} ms */
    async ausencia(ms) {
      page.setVisibility('hidden');
      await page.tick(ms);
      page.setVisibility('visible');
      await page.settle();
    },
  };
}

for (const entrada of /** @type {const} */ (['direta', 'interna'])) {
  test(`Sobre com router, entrada ${entrada}: volta à aba`, async (t) => {
    for (const ms of [30_000, 61_000]) {
      await t.test(`após ${ms / 1000} s: uma leitura e uma cadeia de 30 s`, async (st) => {
        const app = await abre(st, entrada);
        await app.ausencia(ms);
        assert.equal(app.chamadas('/api/diagnostics'), 1);
        await app.page.tick(30_000);
        assert.equal(app.chamadas('/api/diagnostics'), 2);
        await app.page.tick(30_000);
        assert.equal(app.chamadas('/api/diagnostics'), 3);
      });
    }

    await t.test('falha na volta automática só avisa na 2ª seguida', async (st) => {
      const app = await abre(st, entrada);
      app.falhar();
      await app.ausencia(61_000);
      assert.equal(app.page.el('sb-diag-status').hidden, true);
      assert.equal(app.gravados.length, 0);

      await app.page.tick(30_000);
      assert.equal(app.page.el('sb-diag-status').hidden, false);
      assert.equal(app.gravados.length, 1);
    });

    await t.test('com os Detalhes abertos, a volta relê o desempenho uma vez', async (st) => {
      const app = await abre(st, entrada);
      const item = app.page.document.createElement('button');
      item.dataset.menu = 'detalhes';
      app.page.el('sb-menu').dispatch('click', { target: item });
      await app.page.settle();
      app.page.requests.length = 0;
      await app.ausencia(61_000);
      assert.equal(app.chamadas('/api/telemetry'), 1);
      assert.equal(app.chamadas('/api/diagnostics'), 1);
    });
  });
}
