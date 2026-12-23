'use strict';
// @ts-check
require('./_setup');

/**
 * Sessão vencida e dado parcial no cache offline (web/lib/cache.js):
 *  - 401 apaga os dados locais do aparelho antes de ir ao login;
 *  - resposta parcial aparece na tela, mas não sobrescreve a última completa;
 *  - revalidação de /api/page/* não carimba o horário dos dados financeiros.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPage } = require('./_page-vm-harness.js');

const ROTA = '/api/mercado';
const PAGINA = '/api/page/dashboard';

/** Canal falso: `chegou` entrega uma mensagem como se viesse de outra aba. */
function canalFalso() {
  /** @type {any[]} */
  const abertos = [];
  class FakeBroadcastChannel {
    constructor(name) { this.name = name; this.onmessage = null; this.posted = []; abertos.push(this); }
    postMessage(msg) { this.posted.push(msg); }
    close() {}
  }
  return { FakeBroadcastChannel, abertos };
}

/** web/lib/cache.js real, com a sonda sempre dizendo que o servidor responde. */
function abre(t, globals = {}) {
  return loadPage(t, {
    scripts: ['web/lib/cache.js'],
    globals: {
      serverReachable: () => true, noteServerResponse: () => {},
      probeServer: () => Promise.resolve('online'), ...globals,
    },
  });
}

/** Espera `promise` no máximo `ms`; devolve 'pendente' se ela não terminar. */
function comPrazo(promise, ms = 500) {
  return Promise.race([
    promise.then(() => 'resolveu', (error) => error.name),
    new Promise(resolve => setTimeout(() => resolve('pendente'), ms)),
  ]);
}

test('401 no cachedFetch: apaga IndexedDB e Cache Storage antes de ir ao login', async (t) => {
  const canal = canalFalso();
  const page = abre(t, { BroadcastChannel: canal.FakeBroadcastChannel });
  await page.window._put('/api/contas', { valor: 1 }, '"v1"');
  await page.window._put(PAGINA, { ok: true, html: '<p>x</p>' }, null);
  page.localStorage.setItem('actualplus-last-sync', '123');
  page.route(() => ({ status: 401, body: { error: 'unauthorized' } }));

  const resultado = await page.window.cachedFetch(ROTA);
  await page.settle();

  assert.equal(resultado.data, null);
  assert.equal(page.window.indexedDB.databases.has('actualplus-cache'), false,
    'saldos e lançamentos continuariam abrindo offline');
  assert.equal(page.localStorage.getItem('actualplus-last-sync'), null);
  assert.equal(page.window.location.pathname, '/login');
  assert.deepEqual(page.navigations.at(-1), { type: 'assign', url: '/login' });
  assert.deepEqual(JSON.parse(JSON.stringify(canal.abertos.flatMap(c => c.posted))),
    [{ type: 'invalidate' }, { type: 'logout' }],
    'as outras abas ficam sabendo da invalidação e param de gravar no cache');
});

test('401 na revalidação: apaga os dados locais antes de ir ao login', async (t) => {
  const page = abre(t);
  page.route(() => ({ status: 200, headers: { ETag: '"v1"' }, body: { valor: 1 } }));
  await page.window.cachedFetch(ROTA);
  page.localStorage.setItem('actualplus-last-sync', '123');
  page.route(() => ({ status: 401 }));

  const resultado = await page.window.cachedFetch(ROTA, { onUpdate: () => {} });
  await page.settle();

  assert.equal(resultado.fromCache, true, 'a tela segue com a cópia enquanto a revalidação falha');
  assert.equal(page.window.indexedDB.databases.has('actualplus-cache'), false);
  assert.equal(page.localStorage.getItem('actualplus-last-sync'), null);
  assert.deepEqual(page.navigations.at(-1), { type: 'assign', url: '/login' });
});

test('401 aborta os pedidos pendentes antes de ir ao login', async (t) => {
  const page = abre(t);
  /** @type {(v: any) => void} */
  let liberar = () => {};
  page.route((req) => (req.url === '/api/pendente'
    ? new Promise(resolve => { liberar = resolve; })
    : { status: 401 }));
  const pendente = page.window.cachedFetch('/api/pendente');
  // O handler precisa existir antes do abort, senão a rejeição vira unhandled.
  const resultadoPendente = comPrazo(pendente);
  await page.settle();

  await page.window.cachedFetch(ROTA);
  await page.settle();

  assert.equal(await resultadoPendente, 'AbortError', 'pedido pendente continuaria esperando a rede');
  liberar({ status: 200, body: { ok: true } });
});

test('401 concorrente compartilha uma única limpeza e um único redirecionamento', async (t) => {
  const canal = canalFalso();
  const page = abre(t, { BroadcastChannel: canal.FakeBroadcastChannel });
  await page.window._put('/api/guardado', { valor: 1 }, '"v1"');
  page.route((req) => (req.url === '/api/a' || req.url === '/api/b')
    ? { status: 401, body: { error: 'unauthorized' } }
    : { status: 200, body: { ok: true } });

  const [a, b] = await Promise.all([page.window.cachedFetch('/api/a'), page.window.cachedFetch('/api/b')]);
  await page.settle();

  assert.equal(a.data, null);
  assert.equal(b.data, null);
  assert.equal(page.navigations.length, 1, 'uma navegação para o login por recusa de sessão');
  assert.equal(page.window.indexedDB.databases.has('actualplus-cache'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(canal.abertos.flatMap(c => c.posted))),
    [{ type: 'invalidate' }, { type: 'logout' }],
    'invalidação e logout anunciados uma vez só');
});

test('handleUnauthorized exposto aguarda a exclusão local antes de redirecionar', async (t) => {
  const base = abre(t);
  const fakeDB = base.window.indexedDB;
  /** @type {any} */
  let pedido = null;
  const page = abre(t, {
    indexedDB: {
      databases: fakeDB.databases,
      open: fakeDB.open.bind(fakeDB),
      deleteDatabase: () => (pedido = {}),
    },
  });
  assert.equal(typeof page.window.handleUnauthorized, 'function');
  const limpeza = page.window.handleUnauthorized();
  await page.settle();
  assert.equal(pedido !== null, true);
  assert.equal(page.navigations.length, 0, 'ainda limpa o cache local');
  pedido.onsuccess();
  await limpeza;
  assert.deepEqual(page.navigations, [{ type: 'assign', url: '/login' }]);
});

test('resposta parcial não sobrescreve a última cópia completa (cachedFetch)', async (t) => {
  const page = abre(t);
  page.route(() => ({ status: 200, headers: { ETag: '"v1"' }, body: { ok: true, valor: 1 } }));
  await page.window.cachedFetch(ROTA);

  page.route(() => ({
    status: 200, headers: { ETag: '"v2"' },
    body: { ok: true, incomplete: true, valor: 2 },
  }));
  const resultado = await page.window.cachedFetch(ROTA, { usable: () => false });
  await page.settle();

  assert.deepEqual(resultado.data, { ok: true, incomplete: true, valor: 2 },
    'a parcial precisa aparecer na tela');
  const guardado = await page.window._get(ROTA);
  assert.deepEqual(guardado.data, { ok: true, valor: 1 },
    'a cópia completa não pode virar parcial no IndexedDB');
});

test('resposta parcial nova substitui a parcial guardada', async (t) => {
  const page = abre(t);
  page.route(() => ({
    status: 200, headers: { ETag: '"v1"' },
    body: { ok: true, incomplete: true, valor: 1 },
  }));
  await page.window.cachedFetch(ROTA);

  page.route(() => ({
    status: 200, headers: { ETag: '"v2"' },
    body: { ok: true, incomplete: true, valor: 2 },
  }));
  const resultado = await page.window.cachedFetch(ROTA, { usable: () => false });
  await page.settle();

  assert.deepEqual(resultado.data, { ok: true, incomplete: true, valor: 2 });
  const guardado = await page.window._get(ROTA);
  assert.deepEqual(guardado.data, { ok: true, incomplete: true, valor: 2 },
    'a parcial mais nova precisa substituir a parcial guardada');
});

test('resposta parcial não sobrescreve a última cópia completa (revalidação)', async (t) => {
  const page = abre(t);
  page.route(() => ({ status: 200, headers: { ETag: '"v1"' }, body: { ok: true, valor: 1 } }));
  await page.window.cachedFetch(ROTA);

  page.route(() => ({
    status: 200, headers: { ETag: '"v2"' },
    body: { ok: true, unavailableBlocks: ['contas'], valor: 2 },
  }));
  /** @type {unknown[]} */
  const atualizacoes = [];
  await page.window.cachedFetch(ROTA, { onUpdate: d => atualizacoes.push(d) });
  await page.settle();

  assert.deepEqual(atualizacoes, [{ ok: true, unavailableBlocks: ['contas'], valor: 2 }]);
  const guardado = await page.window._get(ROTA);
  assert.deepEqual(guardado.data, { ok: true, valor: 1 });
});

// ─── Logout interrompido: retomada na reabertura ────────────────────────────

const LOGOUT_KEY = 'actualplus-cache-logout';

/** localStorage em memória para semear o marcador antes da página carregar. */
/** @param {Record<string, string>} [inicial] */
function armazenamento(inicial = {}) {
  const itens = new Map(Object.entries(inicial));
  return {
    getItem: (/** @type {string} */ k) => (itens.has(k) ? /** @type {string} */ (itens.get(k)) : null),
    setItem: (/** @type {string} */ k, /** @type {unknown} */ v) => { itens.set(k, String(v)); },
    removeItem: (/** @type {string} */ k) => { itens.delete(k); },
    clear: () => { itens.clear(); },
  };
}

test('reabertura retoma o logout interrompido e o cache volta a funcionar', async (t) => {
  const anterior = abre(t);
  await anterior.window._put(ROTA, { valor: 1 }, '"v1"');
  const storage = armazenamento({ [LOGOUT_KEY]: 'pending:abc', 'actualplus-last-sync': '123' });
  const page = abre(t, { localStorage: storage, indexedDB: anterior.window.indexedDB });

  await page.settle();
  assert.equal(storage.getItem(LOGOUT_KEY), 'done:abc', 'a limpeza retomada precisa concluir o marcador');
  assert.equal(storage.getItem('actualplus-last-sync'), null);
  assert.equal(anterior.window.indexedDB.databases.has('actualplus-cache'), false,
    'a sessão anterior não pode continuar no aparelho');
  assert.deepEqual(page.navigations, [], 'a sessão nova não é encerrada nem redirecionada');
  assert.equal(page.requests.some(r => r.url === '/logout'), false,
    'a retomada é só local: não repete o POST de logout');

  page.route(() => ({ status: 200, headers: { ETag: '"v2"' }, body: { valor: 2 } }));
  const resultado = await page.window.cachedFetch(ROTA);
  await page.settle();
  assert.deepEqual(resultado.data, { valor: 2 });
  assert.equal(resultado.fromCache, false, 'nada da sessão anterior volta do cache');
});

test('retomada segura o cache até o IndexedDB confirmar a exclusão', async (t) => {
  const base = abre(t);
  const fakeDB = base.window.indexedDB;
  /** @type {any} */
  let pedido = null;
  const storage = armazenamento({ [LOGOUT_KEY]: 'pending:lento' });
  const page = abre(t, {
    localStorage: storage,
    indexedDB: {
      databases: fakeDB.databases,
      open: fakeDB.open.bind(fakeDB),
      deleteDatabase: () => (pedido = {}),
    },
  });
  page.route(() => ({ status: 200, body: { valor: 3 } }));

  const resultado = page.window.cachedFetch(ROTA);
  await page.settle();
  assert.equal(page.requests.length, 0, 'sem cache e sem rede antes da exclusão confirmar');
  assert.equal(storage.getItem(LOGOUT_KEY), 'pending:lento');

  pedido.onsuccess();
  await page.settle();
  const fim = await resultado;
  assert.deepEqual(fim.data, { valor: 3 });
  assert.equal(page.requests.length, 1);
  assert.equal(storage.getItem(LOGOUT_KEY), 'done:lento');
});

test('retomada não sobrescreve um logout mais novo e mantém o cache bloqueado', async (t) => {
  const base = abre(t);
  const storage = armazenamento({ [LOGOUT_KEY]: 'pending:antigo' });
  const page = abre(t, { localStorage: storage, indexedDB: base.window.indexedDB });
  // Outra aba começou um logout novo durante a retomada do antigo.
  storage.setItem(LOGOUT_KEY, 'pending:novo');
  await page.settle();
  assert.equal(storage.getItem(LOGOUT_KEY), 'pending:novo', 'o marcador mais novo manda');

  page.route(() => ({ status: 200, body: { valor: 4 } }));
  const resultado = await page.window.cachedFetch(ROTA);
  assert.equal(resultado.data, null);
  assert.equal(page.requests.length, 0, 'cache bloqueado enquanto o logout novo não confirma');

  // Quando o logout novo conclui, a próxima reabertura recupera o uso normal.
  storage.setItem(LOGOUT_KEY, 'done:novo');
  const reaberta = abre(t, { localStorage: storage, indexedDB: base.window.indexedDB });
  reaberta.route(() => ({ status: 200, body: { valor: 5 } }));
  const depois = await reaberta.window.cachedFetch(ROTA);
  assert.deepEqual(depois.data, { valor: 5 });
  assert.equal(depois.fromCache, false);
});

test('falha do POST de logout depois da limpeza não deixa o cache bloqueado', async (t) => {
  const page = abre(t);
  await assert.rejects(
    page.window.clearLocalData({ afterClear: async () => { throw new Error('rede caiu'); } }),
    /rede caiu/,
  );
  assert.match(/** @type {string} */ (page.localStorage.getItem(LOGOUT_KEY)), /^done:/,
    'a exclusão local foi confirmada; só o servidor falhou');

  page.route(() => ({ status: 200, body: { valor: 6 } }));
  const resultado = await page.window.cachedFetch(ROTA);
  assert.deepEqual(resultado.data, { valor: 6 });
  assert.equal(resultado.fromCache, false);
});

test('retomada sem confirmação mantém o bloqueio e tenta de novo na reconexão', async (t) => {
  const base = abre(t);
  const fakeDB = base.window.indexedDB;
  /** @type {any} */
  let pedido = null;
  /** @type {boolean} */
  let falhar = true;
  const storage = armazenamento({ [LOGOUT_KEY]: 'pending:falha' });
  const page = abre(t, {
    localStorage: storage,
    indexedDB: {
      databases: fakeDB.databases,
      open: fakeDB.open.bind(fakeDB),
      deleteDatabase: (/** @type {string} */ nome) => {
        if (!falhar) return fakeDB.deleteDatabase(nome);
        pedido = {};
        return pedido;
      },
    },
  });
  await page.settle();
  pedido.error = new Error('exclusão falhou');
  pedido.onerror();
  await page.settle();

  page.route(() => ({ status: 200, body: { valor: 7 } }));
  const bloqueado = await page.window.cachedFetch(ROTA);
  assert.equal(bloqueado.data, null);
  assert.equal(page.requests.length, 0, 'sem exclusão confirmada nada repovoa o cache');
  assert.equal(storage.getItem(LOGOUT_KEY), 'pending:falha');

  falhar = false;
  page.setOnline(true);
  await page.settle();
  assert.equal(storage.getItem(LOGOUT_KEY), 'done:falha');
  const recuperado = await page.window.cachedFetch(ROTA);
  assert.deepEqual(recuperado.data, { valor: 7 });
  assert.equal(recuperado.fromCache, false);
});

test('/api/page/* não carimba o horário dos dados financeiros (busca e 304)', async (t) => {
  const page = abre(t);
  page.route(() => ({ status: 200, headers: { ETag: '"p1"' }, body: { ok: true, html: '<p>x</p>' } }));
  await page.window.cachedFetch(PAGINA);
  await page.settle();
  assert.equal(page.localStorage.getItem('actualplus-last-sync'), null,
    'estrutura de página não é dado financeiro');

  page.route(() => ({ status: 304, headers: { ETag: '"p1"' } }));
  await page.window.cachedFetch(PAGINA);
  await page.settle();
  assert.equal(page.localStorage.getItem('actualplus-last-sync'), null,
    'revalidação de template não atualiza o banner offline');

  page.route(() => ({ status: 200, headers: { ETag: '"v1"' }, body: { ok: true, valor: 1 } }));
  await page.window.cachedFetch(ROTA);
  await page.settle();
  assert.ok(page.localStorage.getItem('actualplus-last-sync'), 'resposta de dados carimba');
});

test('Contas com Dívidas indisponíveis aparece na tela sem entrar no cache offline vazio', async t => {
  const page = abre(t);
  const url = '/api/contas?month=2026-12';
  page.route(() => ({ status: 200, body: { ok: true, debts: null, unavailableBlocks: ['debts'] } }));
  assert.equal((await page.window.cachedFetch(url)).data.debts, null);
  await page.settle();
  assert.equal(await page.window._get(url), null);
});
