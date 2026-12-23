'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SW_PATH = path.join(__dirname, '..', 'web', 'sw.js');

/**
 * Cache Storage falso, com o suficiente para o SW gravar e ler o destino
 * pendente. Guarda o corpo como string — é o que `Response.text()` devolveria.
 */
function makeCaches() {
  const stores = new Map();
  function lookup(store, key, options) {
    const wanted = key && typeof key === 'object' && key.url ? String(key.url) : String(key);
    if (store.has(wanted)) return store.get(wanted);
    if (options && options.ignoreSearch) {
      const bare = wanted.replace(/\?.*$/, '');
      for (const [stored, value] of store) if (String(stored).replace(/\?.*$/, '') === bare) return value;
    }
    return undefined;
  }
  const api = {
    _stores: stores,
    open: name => {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return Promise.resolve({
        put: (key, value) => { store.set(String(key), value); return Promise.resolve(); },
        match: (key, options) => Promise.resolve(lookup(store, key, options)),
        delete: key => Promise.resolve(store.delete(String(key))),
        addAll: () => Promise.resolve(),
      });
    },
    keys: () => Promise.resolve([...stores.keys()]),
    delete: name => Promise.resolve(stores.delete(name)),
    match: (key, options) => {
      for (const store of stores.values()) {
        const hit = lookup(store, key, options);
        if (hit !== undefined) return Promise.resolve(hit);
      }
      return Promise.resolve(undefined);
    },
  };
  return api;
}

/** Carrega o sw.js REAL. Stub do handler passaria verde sobre um SW divergente. */
function loadServiceWorker({ clients = [], caches = makeCaches(), now = 1_000_000, fetchFn = undefined } = {}) {
  const listeners = {};
  const calls = { notifications: [], posted: [], opened: [], focused: 0, focusThrows: false };

  const self = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    location: { origin: 'https://actual.example.com' },
    navigator: {},
    registration: {
      // `scope` é a base contra a qual o `navigate` declarativo é resolvido.
      scope: 'https://actual.example.com/',
      showNotification: (title, options) => {
        calls.notifications.push({ title, options });
        return Promise.resolve();
      },
    },
    clients: {
      matchAll: () => Promise.resolve(clients.map(() => ({
        focus: () => {
          calls.focused++;
          return calls.focusThrows
            ? Promise.reject(new TypeError('WindowClient focus failed'))
            : Promise.resolve();
        },
        postMessage: message => calls.posted.push(message),
      }))),
      openWindow: url => { calls.opened.push(url); return Promise.resolve(null); },
      claim: () => Promise.resolve(),
    },
    skipWaiting: () => {},
  };

  const context = {
    self,
    caches,
    fetch: fetchFn || (() => Promise.resolve({ ok: true, status: 200, redirected: false, clone: () => ({}) })),
    Promise, console, URL, Headers, Response,
    Date: { now: () => now },
  };
  vm.runInNewContext(fs.readFileSync(SW_PATH, 'utf8'), context, { filename: SW_PATH });
  return { listeners, calls, caches, self };
}

async function fireClick(sw, notificationData) {
  const waits = [];
  await sw.listeners.notificationclick({
    notification: { data: notificationData, close() {} },
    waitUntil: p => waits.push(p),
  });
  await Promise.all(waits);
}

/** Lê o destino pendente que o SW gravou, do jeito que a página o lerá. */
async function readPending(caches) {
  const cache = await caches.open('actualplus-nav');
  const hit = await cache.match('/__pending-nav');
  return hit ? JSON.parse(await hit.text()) : null;
}

// O iOS ignora a URL de `clients.openWindow()` quando o PWA foi encerrado e
// abre no `start_url` — WebKit 263687. Nosso start_url é /dashboard, e era
// exatamente onde o toque numa notificação de transação caía. O SW não
// consegue dirigir a janela que o iOS abriu, então ele deixa o destino num
// lugar que a página lê ao subir.
test('clique com o app FECHADO deixa o destino pendente para a página consumir', async () => {
  const sw = loadServiceWorker({ clients: [] });
  await fireClick(sw, { path: '/transacoes' });

  assert.deepEqual(sw.calls.opened, ['/transacoes'],
    'openWindow continua sendo chamado — funciona em Android e desktop');
  const pending = await readPending(sw.caches);
  assert.equal(pending?.path, '/transacoes',
    'sem o destino pendente, o iOS abre no start_url e o caminho se perde');
});

// WebKit 268797: com o PWA encerrado, `matchAll` pode devolver um cliente que
// ainda não recebe mensagens, e `focus()` chega a lançar
// `TypeError: WindowClient focus failed`. O destino pendente cobre esse caso.
test('clique com cliente encontrado também grava o pendente — postMessage pode se perder', async () => {
  const sw = loadServiceWorker({ clients: ['janela'] });
  await fireClick(sw, { path: '/transacoes' });

  // Campo a campo: o objeto nasce dentro do VM, e `deepEqual` estrito compara
  // protótipos entre realms.
  assert.equal(sw.calls.posted.length, 1);
  assert.equal(sw.calls.posted[0].type, 'navigate');
  assert.equal(sw.calls.posted[0].path, '/transacoes');
  assert.equal((await readPending(sw.caches))?.path, '/transacoes');
});

test('focus que lança não impede o destino pendente nem derruba o handler', async () => {
  const sw = loadServiceWorker({ clients: ['janela'] });
  sw.calls.focusThrows = true;
  await assert.doesNotReject(fireClick(sw, { path: '/transacoes' }));
  assert.equal((await readPending(sw.caches))?.path, '/transacoes');
});

test('o pendente carrega quando foi gravado — destino velho não sequestra uma abertura manual', async () => {
  const sw = loadServiceWorker({ clients: [], now: 1_700_000 });
  await fireClick(sw, { path: '/contas' });
  assert.equal((await readPending(sw.caches))?.at, 1_700_000);
});

// O activate apaga todo cache que não seja o CACHE_NAME. Sem a exceção, o
// destino pendente seria apagado justamente no deploy seguinte.
test('activate preserva o cache de navegação pendente', async () => {
  const caches = makeCaches();
  const sw = loadServiceWorker({ caches });
  await fireClick(sw, { path: '/transacoes' });
  await caches.open('actualplus-lixo-antigo');

  const waits = [];
  await sw.listeners.activate({ waitUntil: p => waits.push(p) });
  await Promise.all(waits);

  assert.equal(await readPending(caches) !== null, true,
    'o destino pendente não pode ser varrido pela limpeza de versão');
  assert.equal((await caches.keys()).includes('actualplus-lixo-antigo'), false,
    'a limpeza de versão continua funcionando');
});

// ─── DECLARATIVE WEB PUSH ────────────────────────────────────────────────────
// O servidor manda o envelope declarativo e o espelho legado no mesmo JSON. O
// service worker prefere o declarativo — é o mesmo que o browser leria sozinho
// se o JS falhasse, então divergir daqui seria mostrar uma coisa e navegar para
// outra.

async function firePush(sw, payload) {
  const waits = [];
  await sw.listeners.push({ data: { json: () => payload }, waitUntil: p => waits.push(p) });
  await Promise.all(waits);
  return sw.calls.notifications[0];
}

const declarativo = (over = {}) => ({
  web_push: 8030,
  notification: {
    title: '🆕 1 transação nova',
    body: 'Padaria · Conta Corrente A',
    navigate: 'https://actual.example.com/transacoes',
    tag: 'actualplus-new-txns',
    ...over,
  },
  // espelho legado, com destino DIFERENTE de propósito: se o SW ler daqui, o
  // teste denuncia.
  title: 'legado', body: 'legado', path: '/dashboard', tag: 'legado',
});

test('declarativo: o SW lê o envelope, não o espelho legado', async () => {
  const sw = loadServiceWorker();
  const shown = await firePush(sw, declarativo());
  assert.equal(shown.title, '🆕 1 transação nova');
  assert.equal(shown.options.body, 'Padaria · Conta Corrente A');
  assert.equal(shown.options.tag, 'actualplus-new-txns');
  // `navigate` é absoluto; o clique navega por caminho.
  assert.equal(shown.options.data.path, '/transacoes');
});

test('declarativo: navega pelo PATHNAME — o app nunca sai da própria origem', async () => {
  // Origem estranha vira caminho na nossa casa, não uma saída dela. Descartar
  // para /dashboard seria pior: este app é alcançado por LAN e por Tailscale, e
  // um hostname diferente do FRONTEND_PUBLIC_URL viraria queda silenciosa.
  const sw = loadServiceWorker();
  const shown = await firePush(sw, declarativo({ navigate: 'https://outro-host.example/transacoes' }));
  assert.equal(shown.options.data.path, '/transacoes');
});

test('declarativo: navigate impossível de parsear cai no dashboard', async () => {
  const sw = loadServiceWorker();
  const shown = await firePush(sw, declarativo({ navigate: 'nao-e-url::' }));
  assert.equal(shown.options.data.path, '/dashboard');
});

test('declarativo: app_badge alimenta a Badging API', async () => {
  const sw = loadServiceWorker();
  sw.self.navigator.setAppBadge = n => { sw.calls.badge = n; return Promise.resolve(); };
  await firePush(sw, declarativo({ app_badge: 3 }));
  assert.equal(sw.calls.badge, 3);
});

test('declarativo sem app_badge não toca no ícone', async () => {
  const sw = loadServiceWorker();
  let tocou = false;
  sw.self.navigator.setAppBadge = () => { tocou = true; return Promise.resolve(); };
  sw.self.navigator.clearAppBadge = () => { tocou = true; return Promise.resolve(); };
  await firePush(sw, declarativo());
  assert.equal(tocou, false, 'informação não é pendência');
});

test('payload legado puro continua funcionando — browser sem suporte declarativo', async () => {
  const sw = loadServiceWorker();
  const shown = await firePush(sw, { title: 'T', body: 'B', path: '/contas', tag: 'x' });
  assert.equal(shown.title, 'T');
  assert.equal(shown.options.data.path, '/contas');
});

// ─── FETCH: rotas de navegação HTML ──────────────────────────────────────────
// O fetch do SW trata navegação HTML com stale-while-revalidate (chave por
// PATHNAME) e asset estático com cache-first (chave por request inteiro).
// /configuracao e /setup são páginas HTML — se caíssem no ramo de asset, o
// PWA serviria o shell como estático e a navegação quebraria. O teste dispara
// o fetch REAL do SW com accept SEM text/html: o único motivo para o ramo HTML
// ser acionado é o isHtmlPath, que é exatamente o que o M8 adicionou.

async function fireFetch(sw, pathname, { accept = '', method = 'GET' } = {}) {
  /** @type {Promise<Response>} */
  let responded;
  const event = {
    request: {
      url: 'https://actual.example.com' + pathname,
      method,
      headers: { get: () => accept },
    },
    respondWith: p => { responded = p; },
  };
  sw.listeners.fetch(event);
  return await responded;
}

function cacheHasKey(caches, key) {
  for (const store of caches._stores.values()) {
    if (store.has(String(key))) return true;
  }
  return false;
}

for (const pathname of ['/configuracao', '/setup', '/automacao', '/holerite']) {
  test(`fetch: ${pathname} é navegação HTML (chave por pathname)`, async () => {
    const sw = loadServiceWorker();
    await fireFetch(sw, pathname, { accept: '' });
    assert.ok(cacheHasKey(sw.caches, pathname),
      `${pathname} não foi chavado por pathname — caiu no cache-first de asset`);
  });
}

// O formulário de consentimento carrega client_id, state, code_challenge e CSRF
// do pedido de agora. O cache é chaveado por pathname, então guardar
// /oauth/authorize devolveria a autorização anterior a quem pedisse outra —
// o consentimento sairia para o fluxo errado. A página é dinâmica: passa direto.
test('fetch: /oauth/authorize passa direto — o consentimento nunca vem do cache', async () => {
  const sw = loadServiceWorker();
  const response = await fireFetch(sw, '/oauth/authorize?client_id=cli&state=abc&code_challenge=xyz',
    { accept: 'text/html' });
  assert.equal(response, undefined, 'sem respondWith, o browser busca a autorização atual na rede');
  assert.equal(cacheHasKey(sw.caches, '/oauth/authorize'), false,
    'a segunda autorização receberia o formulário da primeira');
});

// O stale-while-revalidate é do shell do app. Qualquer outra resposta HTML
// (consentimento, erro, página de terceiro) é dinâmica e não pode entrar num
// cache chaveado só pelo pathname.
test('fetch: HTML fora das rotas do shell não entra no cache', async () => {
  const sw = loadServiceWorker();
  const response = await fireFetch(sw, '/pagina-dinamica', { accept: 'text/html' });
  assert.equal(response, undefined, 'só as rotas do shell usam stale-while-revalidate');
  assert.equal(cacheHasKey(sw.caches, '/pagina-dinamica'), false);
});

test('fetch: asset estático continua cache-first (NÃO chavado por pathname)', async () => {
  const sw = loadServiceWorker();
  await fireFetch(sw, '/static/app.js', { accept: '' });
  assert.ok(!cacheHasKey(sw.caches, '/static/app.js'),
    'asset chavado por pathname seria o ramo de navegação, não o de asset');
});

test('cached HTML is marked without waiting for network, retains CSP and keeps revalidation alive', async () => {
  const caches = makeCaches();
  const cache = await caches.open('actualplus-__VERSION__');
  await cache.put('/configuracao', new Response('<html lang="pt-BR"><body>old</body></html>', {
    headers: { 'Content-Length': '99', 'Content-Encoding': 'gzip', 'Content-Security-Policy': "script-src 'self'" },
  }));
  /** @type {(response: Response) => void} */
  let complete;
  const sw = loadServiceWorker({ caches, fetchFn: () => new Promise(resolve => { complete = resolve; }) });
  const waits = [];
  /** @type {Promise<Response>} */
  let response;
  sw.listeners.fetch({ request: { url: 'https://actual.example.com/configuracao?month=2026-10', method: 'GET', headers: { get: () => 'text/html' } },
    waitUntil: value => waits.push(value), respondWith: value => { response = value; } });
  const cached = await response;
  assert.match(await cached.text(), /<html data-cached-shell="true" lang="pt-BR">/);
  assert.equal(cached.headers.get('Content-Length'), null);
  assert.equal(cached.headers.get('Content-Encoding'), null);
  assert.equal(cached.headers.get('Content-Security-Policy'), "script-src 'self'");
  assert.equal(waits.length, 1);
  complete(new Response('<html lang="en">new</html>'));
  await Promise.all(waits);
  assert.equal(await (await cache.match('/configuracao')).text(), '<html lang="en">new</html>');
});

test('fresh-shell bypass prefers authoritative HTML; offline fallback remains marked', async () => {
  for (const offline of [false, true]) {
    const caches = makeCaches();
    const cache = await caches.open('actualplus-__VERSION__');
    await cache.put('/configuracao', new Response('<html lang="pt-BR">cached</html>'));
    const sw = loadServiceWorker({ caches, fetchFn: () => offline ? Promise.reject(new Error('offline')) : Promise.resolve(new Response('<html lang="en">server</html>')) });
    const response = await fireFetch(sw, '/configuracao?__actualplus_fresh_shell=1');
    const html = await response.text();
    assert.match(html, offline ? /data-cached-shell="true"/ : /<html lang="en">server/);
    if (!offline) assert.doesNotMatch(html, /data-cached-shell/);
  }
});

test('fetch: manifesto de um idioma não cai no fallback ignoreSearch do outro', async () => {
  const caches = makeCaches();
  const cache = await caches.open('actualplus-__VERSION__');
  await cache.put('https://actual.example.com/static/manifest.json?locale=pt-BR', new Response('{"lang":"pt-BR"}'));
  const sw = loadServiceWorker({ caches, fetchFn: () => Promise.reject(new Error('offline')) });
  const response = await fireFetch(sw, '/static/manifest.json?locale=en');
  assert.equal(response, undefined,
    'servir o manifest pt-BR numa requisição en anunciaria o idioma errado');
});

// O worker tem `connect-src 'self'`: um `fetch()` dele para o CDN é bloqueado, e
// o script do widget Pluggy nunca chegaria à página.
test('fetch: pedido de outra origem passa direto — o SDK do widget não vira fetch do worker', () => {
  const sw = loadServiceWorker();
  let respondeu = false;
  sw.listeners.fetch({
    request: { url: 'https://cdn.pluggy.ai/pluggy-connect/v2.11.0/pluggy-connect.js', method: 'GET', headers: { get: () => '*/*' } },
    respondWith: () => { respondeu = true; },
  });
  assert.equal(respondeu, false);
});
