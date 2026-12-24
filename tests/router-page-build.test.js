'use strict';
require('./_setup');

/**
 * web/lib/router.js + web/lib/cache.js: o parcial guardado só é montado pelo
 * shell da mesma versão (`build`). Com o servidor ao alcance, o de outra versão
 * não serve; sem rede, o guardado abre a página.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPage } = require('./_page-vm-harness.js');

/**
 * Shell no build `shell`; o "servidor" responde o parcial do build `rede.build`.
 * @param {import('node:test').TestContext} t @param {string} shell
 */
function abre(t, shell) {
  const rede = { online: true, build: 'v1' };
  const page = loadPage(t, {
    scripts: [], path: '/mais', now: '2026-08-01T12:00:00-03:00',
    globals: {
      serverReachable: () => rede.online, noteServerResponse: () => {},
      probeServer: async () => (rede.online ? 'online' : 'offline'),
    },
  });
  page.route(req => {
    if (!rede.online) throw new TypeError('sem rede');
    const key = req.url.split('/').pop();
    return { status: 200, body: { ok: true, build: rede.build, html: `<p>${key} ${rede.build}</p>`, meta: {} } };
  });
  const container = Object.assign(page.document.createElement('main'), { id: 'page-content' });
  page.document.body.appendChild(container);
  Object.assign(page.document, { querySelectorAll: () => [], querySelector: () => null });
  const w = page.window;
  w.ActualShellBuild = shell;
  w.Locale = { locale: 'pt-BR', pageHtml: (/** @type {any} */ j) => j.html, t: (/** @type {string} */ k) => k };
  w.Pages = { mais: { init() {}, teardown() {} }, sobre: { init() {}, teardown() {} } };
  page.run('web/lib/cache.js');
  return { page, rede, container };
}

/** Guarda no IndexedDB o parcial de `build`, como uma visita anterior. */
async function guarda(app, url, build) {
  app.rede.build = build;
  await app.page.window.cachedFetch(url);
  await app.page.settle();
  app.page.requests.length = 0;
}

async function visita(app, path) {
  app.page.window.history.pushState({ key: path.slice(1) }, '', path);
  app.page.window.dispatchEvent(Object.assign(new Event('popstate'), { state: { key: path.slice(1) } }));
  await app.page.tick(500);
}

/** Builds guardados por URL. */
function guardados(app) {
  const db = app.page.window.indexedDB.databases.get('actualplus-cache');
  return Object.fromEntries([...db.stores.get('api-responses').records]
    .map(([url, r]) => [url, r.data.build]));
}

test('parcial de versão anterior no cache e servidor novo: monta o parcial novo', async t => {
  const app = abre(t, 'v2');
  await guarda(app, '/api/page/sobre', 'v1');
  app.rede.build = 'v2';
  app.page.run('web/lib/router.js');
  await visita(app, '/sobre');
  assert.equal(app.container.innerHTML, '<p>sobre v2</p>');
  assert.equal(guardados(app)['/api/page/sobre'], 'v2');
});

test('sem rede, o parcial de outra versão ainda abre a página', async t => {
  const app = abre(t, 'v2');
  await guarda(app, '/api/page/sobre', 'v1');
  app.rede.online = false;
  app.page.run('web/lib/router.js');
  await visita(app, '/sobre');
  assert.equal(app.container.innerHTML, '<p>sobre v1</p>');
  assert.deepEqual(app.page.window.location.navigations, []);
});

test('servidor em versão mais nova que o shell: carrega o documento em vez de montar', async t => {
  const app = abre(t, 'v1');
  app.page.run('web/lib/router.js');
  app.rede.build = 'v2';
  await visita(app, '/sobre');
  assert.equal(app.container.innerHTML, '');
  assert.deepEqual(app.page.window.location.navigations.map(n => n.type), ['reload']);
});

test('o aquecimento troca os parciais antigos e remove o de página que não existe mais', async t => {
  const app = abre(t, 'v2');
  await guarda(app, '/api/page/sobre', 'v1');
  await guarda(app, '/api/page/extinta', 'v1');
  await guarda(app, '/api/mercado', 'v1');
  app.rede.build = 'v2';
  app.page.run('web/lib/router.js');
  await app.page.tick(1000);
  assert.deepEqual(guardados(app), {
    '/api/page/mais': 'v2', '/api/page/sobre': 'v2', '/api/mercado': 'v1',
  });
});
