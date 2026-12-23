'use strict';
// @ts-check
require('./_setup');

/**
 * Volta ao app sem navegador: web/lib/router.js (visibilidade e aquecimento) e
 * o bloco PULL-TO-REFRESH de web/app.js (`refreshVisiblePage`). O PWA sai da
 * suspensão sem recarregar; a tela visível repete a atualização do gesto quando
 * ficou escondida por 60 s ou mais, e o aquecimento das outras páginas sai
 * depois dela. Relógio falso: o limite de 60 s é exato.
 *
 * A página montada é mínima — um scroller com puxar-para-atualizar cuja
 * atualização pede os dados da tela, como dashboard.js faz. A ligação real do
 * Dashboard fica no ponta a ponta de volta-ao-app-browser.test.js.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPage, ORIGIN } = require('./_page-vm-harness.js');

const AGORA = '2026-08-01T12:00:00-03:00';
const PUXAR = {
  file: 'web/app.js', from: '// ─── PULL-TO-REFRESH', to: '// ─── MONTH SWIPE',
  contains: ['function initPullToRefresh', 'function refreshVisiblePage', 'let _visibleRefresh'],
};

/**
 * App aberto em /dashboard, com a abertura assentada (dados + aquecimento).
 * @param {import('node:test').TestContext} t
 */
async function abre(t) {
  // Servidor sempre ao alcance: o alcance tem os seus testes em servidor-alcance.test.js.
  const page = loadPage(t, {
    scripts: [], path: '/dashboard', now: AGORA,
    globals: { serverReachable: () => true, noteServerResponse: () => {}, probeServer: async () => 'online' },
  });
  page.route(() => ({ status: 200, body: { ok: true } }));
  const doc = page.document;
  /** @param {string} tag @param {string} [className] */
  const el = (tag, className = '') => Object.assign(doc.createElement(tag), { className });
  const container = Object.assign(el('main'), { id: 'page-content' });
  doc.body.appendChild(container);
  const scroll = el('div', 'db-scroll');
  const inner = el('div', 'db-inner');
  page.run(PUXAR);
  page.run('web/lib/cache.js');
  const w = page.window;
  w.Pages = {
    dashboard: {
      init(/** @type {any} */ root) {
        scroll.appendChild(inner);
        root.appendChild(scroll);
        w.initPullToRefresh(scroll, () => Promise.all([
          w.cachedFetch('/api/dashboard?month=2026-08'), w.cachedFetch('/api/horizonte'),
        ]));
        return Promise.resolve();
      },
      teardown() {},
    },
    forecast: { init() {}, prefetch: () => w.cachedFetch('/api/forecast') },
  };
  page.run('web/lib/router.js');
  await page.tick(1000);
  page.requests.length = 0;
  return {
    page, scroll, inner, el,
    /** Caminhos de /api pedidos desde a abertura, na ordem. */
    pedidos: () => page.requests.map(r => new URL(r.url, ORIGIN).pathname),
    /** Esconde o app por `ms`, volta e deixa o aquecimento (1 s depois) sair. @param {number} ms */
    async ausencia(ms) {
      page.setVisibility('hidden');
      await page.tick(ms);
      page.setVisibility('visible');
      await page.tick(1000);
    },
  };
}

test('escondida por 60 s ou mais, a tela visível volta ao servidor sem gesto', async (t) => {
  const app = await abre(t);
  await app.ausencia(61_000);
  assert.ok(app.pedidos().includes('/api/dashboard'), `pedidos: ${app.pedidos().join(', ')}`);
  assert.ok(app.pedidos().includes('/api/horizonte'), `pedidos: ${app.pedidos().join(', ')}`);
});

test('o limite é de 60 s exatos', async (t) => {
  await t.test('com 60 s a tela atualiza', async (st) => {
    const app = await abre(st);
    await app.ausencia(60_000);
    assert.ok(app.pedidos().includes('/api/dashboard'));
  });
  await t.test('com 1 ms a menos, não', async (st) => {
    const app = await abre(st);
    await app.ausencia(59_999);
    assert.deepEqual(app.pedidos(), []);
  });
});

test('troca rápida de app (menos de 60 s) não refaz pedidos', async (t) => {
  const app = await abre(t);
  await app.ausencia(30_000);
  assert.deepEqual(app.pedidos(), [], 'nem a tela nem o aquecimento, feito há menos de 15 min');
});

test('campo da página em edição: a volta não recarrega por cima', async (t) => {
  const app = await abre(t);
  const campo = app.el('input');
  app.inner.appendChild(campo);
  campo.focus();
  await app.ausencia(61_000);
  assert.ok(!app.pedidos().includes('/api/dashboard'), `pedidos: ${app.pedidos().join(', ')}`);
});

test('foco fora da página, ou num botão dela, não segura a atualização', async (t) => {
  await t.test('campo fora do scroller da página (ex.: busca da topbar)', async (st) => {
    const app = await abre(st);
    const busca = app.el('input');
    app.page.document.body.appendChild(busca);
    busca.focus();
    await app.ausencia(61_000);
    assert.ok(app.pedidos().includes('/api/dashboard'));
  });
  await t.test('botão dentro da página', async (st) => {
    const app = await abre(st);
    const botao = app.el('button');
    app.inner.appendChild(botao);
    botao.focus();
    await app.ausencia(61_000);
    assert.ok(app.pedidos().includes('/api/dashboard'));
  });
});

test('a volta após 60 s pede os alertas do sino de novo', async (t) => {
  const app = await abre(t);
  app.page.window.addEventListener('app:alerts-refresh', () => {
    app.page.window.cachedFetch('/api/alertas');
  });
  await app.ausencia(61_000);
  assert.ok(app.pedidos().includes('/api/alertas'), `pedidos: ${app.pedidos().join(', ')}`);
});

test('o aquecimento das outras páginas sai depois dos pedidos da tela', async (t) => {
  const app = await abre(t);
  await app.ausencia(16 * 60_000);
  const pedidos = app.pedidos();
  const tela = pedidos.indexOf('/api/dashboard');
  const outraPagina = pedidos.indexOf('/api/forecast');
  assert.ok(tela >= 0, `pedidos: ${pedidos.join(', ')}`);
  assert.ok(outraPagina > tela, `aquecimento antes da tela: ${pedidos.join(', ')}`);
});

test('aquecimento pede só o template quando o cliente sabe renderizá-lo', async t => {
  const { page } = await abre(t);
  page.window.Locale = { pageHtml() {} };
  await page.window.warmCache({ force: true });
  await page.settle();
  const partials = page.requests.filter(r => r.url.startsWith('/api/page/'));
  assert.equal(partials.length, 2);
  assert.ok(partials.every(r => r.headers['x-page-template'] === '1'));
});
