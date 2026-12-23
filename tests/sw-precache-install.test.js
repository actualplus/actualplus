'use strict';
// @ts-check
require('./_setup');

/**
 * O `install` do service worker separa o que é essencial do que é opcional:
 * falha no shell (HTML/JS/CSS) rejeita a instalação e preserva a versão
 * anterior; logo de banco, bandeira ou ícone que falhe não impede a nova
 * versão de assumir.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SW_PATH = path.join(__dirname, '..', 'web', 'sw.js');
const SW_SOURCE = fs.readFileSync(SW_PATH, 'utf8');

/**
 * Carrega o sw.js real com Cache Storage e `fetch` controláveis pelo teste.
 * @param {{falhar?: (url: string) => boolean}} [opts]
 */
function loadServiceWorker({ falhar = () => false } = {}) {
  const listeners = /** @type {Record<string, (event: any) => void>} */ ({});
  /** @type {Map<string, any>} */
  const store = new Map();
  const estado = { skipWaiting: 0 };
  const cache = {
    put: (/** @type {any} */ key, /** @type {any} */ value) => {
      store.set(String(key), value);
      return Promise.resolve();
    },
    match: (/** @type {any} */ key) => Promise.resolve(store.get(String(key))),
  };
  const context = {
    self: {
      addEventListener: (/** @type {string} */ type, /** @type {any} */ fn) => { listeners[type] = fn; },
      skipWaiting: () => { estado.skipWaiting++; return Promise.resolve(); },
      clients: { claim: () => Promise.resolve() },
    },
    caches: {
      open: () => Promise.resolve(cache),
      keys: () => Promise.resolve([]),
      delete: () => Promise.resolve(true),
    },
    fetch: (/** @type {any} */ url) => (falhar(String(url))
      ? Promise.reject(new TypeError('rede indisponível'))
      : Promise.resolve({ status: 200, redirected: false, clone() { return this; } })),
    Promise, console, URL, URLSearchParams, Response,
  };
  vm.runInNewContext(SW_SOURCE, context, { filename: SW_PATH });
  return { listeners, store, estado };
}

/** Dispara o `install` e espera o `waitUntil` (rejeita se a instalação falhar). */
async function instalar(sw) {
  const waits = [];
  sw.listeners.install({ waitUntil: (/** @type {Promise<any>} */ p) => waits.push(p) });
  await Promise.all(waits);
}

/** Arrays do fonte, já com a versão resolvida como o servidor injeta. */
function listas() {
  const { _assetToken } = require('../daemon/http.js');
  const fonte = SW_SOURCE.replace('__VERSION__', _assetToken());
  const cacheName = (fonte.match(/var CACHE_NAME = '([^']+)';/) ?? [])[1];
  assert.ok(cacheName, 'CACHE_NAME não encontrado');
  const VERSION = cacheName.replace('actualplus-', '');
  /** @param {string} nome */
  const avaliar = (nome) => {
    const bloco = fonte.match(new RegExp(`var ${nome} = (\\[[\\s\\S]*?\\n\\]);`));
    assert.ok(bloco, `${nome} não encontrado em web/sw.js`);
    return new Function('VERSION', `return ${bloco[1]};`)(VERSION);
  };
  return { essenciais: avaliar('ESSENTIAL_URLS'), opcionais: avaliar('OPTIONAL_URLS'), VERSION };
}

test('lista essencial explícita: shell HTML/JS/CSS; logos e ícones são opcionais', () => {
  const { essenciais, opcionais, VERSION } = listas();
  for (const url of ['/', '/contas', '/transacoes', `/static/app.js?v=${VERSION}`,
    `/static/app.css?v=${VERSION}`, `/static/lib/cache.js?v=${VERSION}`]) {
    assert.equal(essenciais.includes(url), true, `${url} precisa ser essencial`);
  }
  for (const prefixo of ['/static/banks/', '/static/cards/', '/static/icons/']) {
    assert.equal(essenciais.some(u => u.startsWith(prefixo)), false, `${prefixo} não é shell`);
    assert.equal(opcionais.some(u => u.startsWith(prefixo)), true, `${prefixo} é opcional`);
  }
  assert.deepEqual(essenciais.filter(u => opcionais.includes(u)), [], 'as listas não se sobrepõem');
});

test('falha numa URL essencial rejeita o install e não ativa a versão nova', async () => {
  const sw = loadServiceWorker({ falhar: url => url.startsWith('/static/app.js?') });
  await assert.rejects(instalar(sw), /app\.js/);
  assert.equal(sw.estado.skipWaiting, 0, 'sem shell, a versão anterior precisa continuar ativa');
});

test('falha num recurso opcional não impede a versão nova de assumir', async () => {
  const sw = loadServiceWorker({ falhar: url => url.startsWith('/static/banks/') });
  await instalar(sw);
  assert.equal(sw.estado.skipWaiting, 1);
  assert.equal(sw.store.has('/'), true, 'o shell essencial foi pré-cacheado');
});
