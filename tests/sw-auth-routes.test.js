'use strict';
require('./_setup');

// /login e /primeira-senha mostram estado que muda no servidor (aviso de primeiro
// acesso, formulário de troca). Com stale-while-revalidate, um navegador já
// controlado pelo service worker via a cópia velha. Estas rotas vão pela rede e
// só caem no cache quando offline.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SW_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'web', 'sw.js'), 'utf8');

class FakeResponse {
  constructor(body, init = {}) {
    this.body = body; this.status = init.status ?? 200; this.statusText = '';
    this.headers = new Map(Object.entries(init.headers ?? {}));
    this.redirected = false;
  }
  clone() { return this; }
  text() { return Promise.resolve(this.body); }
}

/** Carrega o sw.js real com um Cache Storage mínimo e um `fetch` controlável. */
function loadServiceWorker({ cached = {}, network }) {
  const listeners = {};
  const store = new Map(Object.entries(cached).map(([k, v]) => [k, new FakeResponse(v)]));
  const cache = {
    match: key => Promise.resolve(store.get(typeof key === 'string' ? key : new URL(key.url).pathname)),
    put: (key, value) => { store.set(String(key), value); return Promise.resolve(); },
  };
  const context = {
    self: { addEventListener: (type, fn) => { listeners[type] = fn; }, location: { origin: 'https://x.test' },
      registration: { scope: 'https://x.test/' } },
    caches: { open: () => Promise.resolve(cache), keys: () => Promise.resolve([]), match: cache.match },
    fetch: url => network(typeof url === 'string' ? url : url.url),
    Response: FakeResponse, Headers: Map, URL, URLSearchParams, Promise, console,
    setTimeout, clearTimeout,
  };
  vm.runInNewContext(SW_SOURCE, context);
  return { listeners, store };
}

/** Dispara um `fetch` de navegação; devolve a resposta do SW, ou null se ele não intercepta. */
async function navigate(listeners, pathname) {
  let response = null;
  const waits = [];
  listeners.fetch({
    request: { method: 'GET', url: `https://x.test${pathname}`, mode: 'navigate',
      headers: { get: name => (name === 'accept' ? 'text/html' : null) } },
    respondWith: value => { response = value; },
    waitUntil: value => waits.push(value),
  });
  const result = response ? await response : null;
  await Promise.all(waits);
  return result;
}

for (const route of ['/login', '/primeira-senha']) {
  test(`${route}: com rede, mostra a página nova e não a cópia velha do cache`, async () => {
    const { listeners } = loadServiceWorker({
      cached: { [route]: '<html>aviso de primeiro acesso velho</html>', '/': '<html>shell</html>' },
      network: () => Promise.resolve(new FakeResponse('<html>página nova</html>')),
    });
    const response = await navigate(listeners, route);
    assert.equal(await response.text(), '<html>página nova</html>');
  });

  test(`${route}: offline, cai no shell em cache em vez de falhar`, async () => {
    const { listeners } = loadServiceWorker({
      cached: { '/': '<html>shell</html>' },
      network: () => Promise.reject(new TypeError('offline')),
    });
    const response = await navigate(listeners, route);
    assert.match(await response.text(), /shell/);
  });

  test(`${route}: a última página vista serve o caso offline, sem cair no shell`, async () => {
    let online = true;
    const { listeners } = loadServiceWorker({
      cached: { '/': '<html>shell</html>' },
      network: () => (online
        ? Promise.resolve(new FakeResponse(`<html>tela ${route}</html>`))
        : Promise.reject(new TypeError('offline'))),
    });
    await navigate(listeners, route);
    online = false;
    assert.match(await (await navigate(listeners, route)).text(), new RegExp(`tela ${route}`));
  });
}

test('rotas do shell continuam em stale-while-revalidate', async () => {
  const { listeners } = loadServiceWorker({
    cached: { '/contas': '<html>cópia</html>' },
    network: () => Promise.resolve(new FakeResponse('<html>nova</html>')),
  });
  const response = await navigate(listeners, '/contas');
  assert.match(await response.text(), /cópia/);
});

test('o pré-cache não guarda cópias das telas de autenticação', () => {
  const urls = ['ESSENTIAL_URLS', 'OPTIONAL_URLS'].flatMap((nome) => {
    const block = SW_SOURCE.match(new RegExp(`var ${nome} = (\\[[\\s\\S]*?\\n\\]);`));
    assert.ok(block, `${nome} não encontrado`);
    return new Function('VERSION', `return ${block[1]};`)('v');
  });
  assert.equal(urls.includes('/login'), false);
  assert.equal(urls.includes('/primeira-senha'), false);
});
