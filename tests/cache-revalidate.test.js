'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { _sameJson, _parseRevalidationResponse } = require('../web/lib/cache.js');

test('_sameJson: identical payloads (same key order) are equal', () => {
  assert.equal(_sameJson({ a: 1, b: [1, 2] }, { a: 1, b: [1, 2] }), true);
});

test('_sameJson: a changed value is not equal', () => {
  assert.equal(_sameJson({ a: 1 }, { a: 2 }), false);
});

test('_sameJson: an added key is not equal', () => {
  assert.equal(_sameJson({ a: 1 }, { a: 1, b: 2 }), false);
});

test('_sameJson: null vs an object are not equal', () => {
  assert.equal(_sameJson(null, { a: 1 }), false);
});

test('_sameJson: two nulls are equal', () => {
  assert.equal(_sameJson(null, null), true);
});

test('_parseRevalidationResponse: accepts and parses a successful response', async () => {
  const payload = { ok: true, value: 42 };
  const result = await _parseRevalidationResponse({
    ok: true, status: 200, json: async () => payload,
  });
  assert.deepEqual(result, payload);
});

test('_parseRevalidationResponse: rejects HTTP errors before parsing or caching', async () => {
  let parsed = false;
  await assert.rejects(_parseRevalidationResponse({
    ok: false, status: 500,
    json: async () => { parsed = true; return { ok: false }; },
  }), /HTTP 500/);
  assert.equal(parsed, false);
});

// ─── Revalidação compartilhada e invalidação entre abas (web/lib/cache.js real) ───

const { loadPage } = require('./_page-vm-harness.js');

const ROTA = '/api/mercado';

/** Canal falso: `chegou` entrega uma mensagem como se viesse de outra aba. */
function canalFalso() {
  /** @type {any[]} */
  const abertos = [];
  class FakeBroadcastChannel {
    constructor(name) { this.name = name; this.onmessage = null; this.posted = []; abertos.push(this); }
    postMessage(msg) { this.posted.push(msg); }
    close() {}
  }
  const chegou = (name, data) => {
    for (const c of abertos) if (c.name === name && c.onmessage) c.onmessage({ data });
  };
  return { FakeBroadcastChannel, abertos, chegou };
}

/** Rota cujo corpo só sai quando o teste libera; cada pedido é anotado. */
function rotaPendurada(page, corpo) {
  /** @type {Array<() => void>} */
  const liberar = [];
  page.route(() => new Promise(resolve => {
    liberar.push(() => resolve({ status: 200, headers: { ETag: '"v2"' }, body: corpo }));
  }));
  return () => { liberar.splice(0).forEach(fn => fn()); };
}

async function comCacheAquecido(t, globals = {}, now) {
  const page = loadPage(t, {
    scripts: ['web/lib/cache.js'],
    now,
    globals: {
      serverReachable: () => true, noteServerResponse: () => {},
      probeServer: () => Promise.resolve('online'), ...globals,
    },
  });
  page.route(() => ({ status: 200, headers: { ETag: '"v1"' }, body: { valor: 1 } }));
  await page.window.cachedFetch(ROTA);
  await page.settle();
  page.requests.length = 0;
  return page;
}

test('revalidação em andamento: novo consumidor com onUpdate pendura-se nela, sem novo fetch', async (t) => {
  const page = await comCacheAquecido(t);
  const libera = rotaPendurada(page, { valor: 2 });
  const primeira = await page.window.cachedFetch(ROTA);
  const atualizacoes = [];
  const segunda = await page.window.cachedFetch(ROTA, { onUpdate: (d) => atualizacoes.push(d) });
  libera();
  await page.settle();
  assert.equal(primeira.fromCache, true);
  assert.equal(segunda.fromCache, true);
  assert.equal(page.requests.length, 1);
  assert.deepEqual(atualizacoes, [{ valor: 2 }]);
});

test('revalidação pendurada: o prazo aborta o pedido e libera a URL para nova tentativa', async (t) => {
  const page = await comCacheAquecido(t, {}, '2026-01-02T12:00:00');
  page.route(() => new Promise(() => { /* servidor que nunca responde */ }));
  await page.window.cachedFetch(ROTA);
  assert.equal(page.requests.length, 1);

  // Antes do prazo, outra abertura ainda se pendura na mesma revalidação.
  await page.window.cachedFetch(ROTA);
  assert.equal(page.requests.length, 1);

  // Passado o prazo, o pedido é abortado e a URL fica livre para tentar de novo.
  await page.tick(60000);
  const atualizacoes = [];
  page.route(() => ({ status: 200, headers: { ETag: '"v2"' }, body: { valor: 2 } }));
  const depois = await page.window.cachedFetch(ROTA, { onUpdate: (d) => atualizacoes.push(d) });
  await page.settle();
  assert.equal(depois.fromCache, true);
  assert.equal(page.requests.length, 2);
  assert.deepEqual(atualizacoes, [{ valor: 2 }]);
});

test('revalidação compartilhada: onUpdate não dispara se o dado é igual ao guardado do consumidor', async (t) => {
  const page = await comCacheAquecido(t);
  const libera = rotaPendurada(page, { valor: 1 });
  await page.window.cachedFetch(ROTA);
  const atualizacoes = [];
  await page.window.cachedFetch(ROTA, { onUpdate: (d) => atualizacoes.push(d) });
  libera();
  await page.settle();
  assert.equal(page.requests.length, 1);
  assert.deepEqual(atualizacoes, []);
});

test('invalidação de outra aba: resposta pendente iniciada antes dela não grava no IndexedDB', async (t) => {
  const canal = canalFalso();
  const page = loadPage(t, {
    scripts: ['web/lib/cache.js'],
    globals: {
      serverReachable: () => true, noteServerResponse: () => {},
      probeServer: () => Promise.resolve('online'), BroadcastChannel: canal.FakeBroadcastChannel,
    },
  });
  const libera = rotaPendurada(page, { valor: 1 });
  const pedido = page.window.cachedFetch(ROTA);
  await page.settle();
  canal.chegou('actualplus-cache', { type: 'invalidate' });
  libera();
  const resultado = await pedido;
  await page.settle();
  assert.equal(resultado.data, null);
  page.route(() => ({ status: 200, headers: {}, body: { valor: 2 } }));
  const depois = await page.window.cachedFetch(ROTA);
  assert.equal(depois.fromCache, false, 'nada da resposta antiga foi guardado');
});

test('invalidação de outra aba: revalidação pendente não grava nem atualiza a tela', async (t) => {
  const canal = canalFalso();
  const page = await comCacheAquecido(t, { BroadcastChannel: canal.FakeBroadcastChannel });
  const libera = rotaPendurada(page, { valor: 2 });
  const atualizacoes = [];
  await page.window.cachedFetch(ROTA, { onUpdate: (d) => atualizacoes.push(d) });
  canal.chegou('actualplus-cache', { type: 'invalidate' });
  libera();
  await page.settle();
  assert.deepEqual(atualizacoes, []);
  page.route(() => ({ status: 200, headers: {}, body: { valor: 3 } }));
  const depois = await page.window.cachedFetch(ROTA);
  assert.deepEqual(depois.data, { valor: 1 }, 'o cache seguiu com o dado guardado antes (valor 2 não entrou)');
});

test('invalidateFinancialCache avisa as outras abas pelo canal', async (t) => {
  const canal = canalFalso();
  const page = await comCacheAquecido(t, { BroadcastChannel: canal.FakeBroadcastChannel });
  await page.window.invalidateFinancialCache();
  const enviadas = canal.abertos.flatMap(c => c.posted);
  assert.deepEqual(JSON.parse(JSON.stringify(enviadas)), [{ type: 'invalidate' }]);
});

test('sem BroadcastChannel: evento storage de outra aba invalida a geração', async (t) => {
  const page = loadPage(t, {
    scripts: ['web/lib/cache.js'],
    globals: {
      serverReachable: () => true, noteServerResponse: () => {},
      probeServer: () => Promise.resolve('online'),
    },
  });
  const libera = rotaPendurada(page, { valor: 1 });
  const pedido = page.window.cachedFetch(ROTA);
  await page.settle();
  page.window.dispatchEvent(Object.assign(new Event('storage'), { key: 'actualplus-cache-generation' }));
  libera();
  assert.equal((await pedido).data, null);
});

test('sem BroadcastChannel e sem localStorage: invalidar segue funcionando', async () => {
  const { invalidateFinancialCache } = require('../web/lib/cache.js');
  await invalidateFinancialCache();
});

test('logout aguarda IndexedDB desbloquear e descarta respostas pendentes de outra aba', async t => {
  const { FakeBroadcastChannel, abertos, chegou } = canalFalso();
  const outra = await comCacheAquecido(t, { BroadcastChannel: FakeBroadcastChannel });
  const aba = loadPage(t, { scripts: ['web/lib/cache.js'], globals: { BroadcastChannel: FakeBroadcastChannel } });
  const req = { onblocked() {}, onsuccess() {} };
  aba.window.indexedDB.deleteDatabase = () => req;
  const liberar = rotaPendurada(outra, { valor: 2 });
  const pendente = outra.window.cachedFetch('/api/frio');
  await outra.settle();
  let limpo = false;
  const limpeza = aba.window.clearLocalData().then(() => { limpo = true; });
  req.onblocked();
  await aba.settle();
  const canal = abertos.at(-1);
  for (const msg of canal.posted) chegou(canal.name, msg);
  liberar();
  const resposta = await pendente;
  assert.equal(limpo, false);
  assert.equal(resposta.data, null);
  const total = outra.requests.length;
  assert.equal((await outra.window.cachedFetch(ROTA)).data, null);
  assert.equal(outra.requests.length, total);
  req.onsuccess();
  await limpeza;
  assert.equal(limpo, true);
});

test('logout propaga falha de exclusão do IndexedDB', async t => {
  const aba = loadPage(t, { scripts: ['web/lib/cache.js'] });
  const req = { error: new Error('falha de exclusão'), onerror() {} };
  aba.window.indexedDB.deleteDatabase = () => req;
  const limpeza = aba.window.clearLocalData();
  req.onerror();
  await assert.rejects(limpeza, /falha de exclusão/);
});

for (const status of [200, 500]) {
  test(`primeira carga: corpo do ${status} que não termina cai no prazo e libera a URL`, async (t) => {
    const page = loadPage(t, {
      scripts: ['web/lib/cache.js'],
      now: '2026-01-02T12:00:00',
      globals: {
        serverReachable: () => true, noteServerResponse: () => {}, DOMException,
        probeServer: () => Promise.resolve('online'),
      },
    });
    const servidor = page.window.fetch;
    page.window.fetch = (_url, init) => Promise.resolve({
      status, ok: status === 200, headers: { get: () => null },
      json: () => new Promise((_, reject) => {
        // Como o Chromium: corpo cortado rejeita com AbortError, não com o motivo.
        init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }),
    });
    const pedido = assert.rejects(page.window.cachedFetch(ROTA), { name: 'TimeoutError' });
    await page.settle();
    await page.tick(60000);
    await pedido;
    page.window.fetch = servidor;
    page.route(() => ({ status: 200, headers: {}, body: { valor: 2 } }));
    const depois = await page.window.cachedFetch(ROTA);
    assert.equal(depois.fromCache, false);
    assert.equal(depois.data.valor, 2);
  });
}
