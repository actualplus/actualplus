'use strict';
// @ts-check
require('./_setup');

/**
 * Revalidação com versão (web/lib/cache.js), sem navegador: o aparelho guarda a
 * ETag junto do dado e a manda no `If-None-Match`; 304 confirma que a tela está
 * atual, sem corpo e sem redesenho. `ensureCached` só busca o que falta.
 * A premissa de motor — o WebKit entrega o 304 ao JavaScript quando o
 * `If-None-Match` é posto à mão — fica em cache-etag-browser.test.js.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPage } = require('./_page-vm-harness.js');

const ROTA = '/api/mercado';

/**
 * web/lib/cache.js real, com o servidor da rota versionando o corpo e
 * respondendo 304 a quem já tem a versão.
 * @param {import('node:test').TestContext} t
 */
function abre(t) {
  const servidor = { versao: '"v1"', corpo: /** @type {unknown} */ ({ ok: true, valor: 1 }), alcance: true };
  const page = loadPage(t, {
    scripts: ['web/lib/cache.js'],
    globals: {
      serverReachable: () => servidor.alcance,
      noteServerResponse: () => {},
      probeServer: () => Promise.resolve('online'),
    },
  });
  page.route((req) => {
    const headers = { ETag: servidor.versao, 'Cache-Control': 'no-store' };
    if (req.headers['if-none-match'] === servidor.versao) return { status: 304, headers };
    return { status: 200, headers, body: servidor.corpo };
  });
  /** `If-None-Match` de cada pedido à rota (null: sem versão). */
  const recebidos = () => page.requests.filter(r => r.url === ROTA).map(r => r.headers['if-none-match'] ?? null);
  return { page, servidor, recebidos };
}

/**
 * cachedFetch com onUpdate; devolve o que a tela recebeu e as atualizações
 * depois de a revalidação em segundo plano assentar.
 * @param {ReturnType<typeof loadPage>} page
 */
async function busca(page) {
  /** @type {unknown[]} */
  const atualizacoes = [];
  const r = await page.window.cachedFetch(ROTA, { onUpdate: (/** @type {unknown} */ d) => atualizacoes.push(d) });
  await page.settle();
  return { data: r.data, fromCache: r.fromCache, atualizacoes };
}

test('dado igual no servidor: a revalidação manda a versão e recebe 304, sem redesenho', async (t) => {
  const { page, recebidos } = abre(t);
  await busca(page);
  page.requests.length = 0;
  const segunda = await busca(page);
  assert.equal(segunda.fromCache, true);
  assert.deepEqual(recebidos(), ['"v1"']);
  assert.deepEqual(segunda.atualizacoes, []);
});

test('304 conta como confirmação de que o dado está atual (carimbo de sincronia)', async (t) => {
  const { page } = abre(t);
  await busca(page);
  page.localStorage.removeItem('actualplus-last-sync');
  await busca(page);
  assert.ok(page.localStorage.getItem('actualplus-last-sync'), 'o 304 grava o carimbo');
});

test('dado novo no servidor: 200 com versão nova atualiza a tela e a versão guardada', async (t) => {
  const { page, servidor, recebidos } = abre(t);
  await busca(page);
  servidor.versao = '"v2"';
  servidor.corpo = { ok: true, valor: 2 };
  const segunda = await busca(page);
  assert.deepEqual(segunda.atualizacoes, [{ ok: true, valor: 2 }]);
  page.requests.length = 0;
  const terceira = await busca(page);
  assert.deepEqual(terceira.data, { ok: true, valor: 2 });
  assert.deepEqual(recebidos(), ['"v2"']);
  assert.deepEqual(terceira.atualizacoes, []);
});

test('ensureCached: busca o que falta no aparelho, uma vez só para pedidos simultâneos', async (t) => {
  const { page, recebidos } = abre(t);
  await Promise.all([1, 2, 3].map(() => page.window.ensureCached(ROTA)));
  assert.deepEqual(recebidos(), [null], 'um pedido, sem versão');
  const guardado = await busca(page);
  assert.equal(guardado.fromCache, true, 'o que foi buscado ficou no aparelho');
});

test('ensureCached: o que já está no aparelho não gera pedido', async (t) => {
  const { page, recebidos } = abre(t);
  await busca(page);
  page.requests.length = 0;
  await page.window.ensureCached(ROTA);
  await page.settle();
  assert.deepEqual(recebidos(), []);
});

test('ensureCached: com o servidor fora de alcance não pede nem falha', async (t) => {
  const { page, servidor, recebidos } = abre(t);
  servidor.alcance = false;
  await page.window.ensureCached(ROTA);
  assert.deepEqual(recebidos(), []);
});
