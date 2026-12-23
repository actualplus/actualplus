'use strict';
// @ts-check
require('./_setup');

/**
 * Alcance do servidor sem navegador: web/app.js (blocos FETCH e ALCANCE DO
 * SERVIDOR), web/lib/cache.js e web/login.js. O aparelho com rede e o servidor
 * fora — Wi-Fi sem a VPN — tem que acender o aviso; só uma resposta do servidor
 * prova alcance. Relógio falso: o teto da sonda (6 s), a espera da busca lenta
 * (5 s) e a nova tentativa (15 s) são exatos.
 * O ponta a ponta (fetch abortado de verdade, Chromium e WebKit) fica em
 * servidor-alcance-browser.test.js.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPage } = require('./_page-vm-harness.js');

const AGORA = '2026-08-01T12:00:00-03:00';
const FETCH = {
  file: 'web/app.js', from: '// ─── FETCH', to: '// ─── STATUS FORMATTING',
  contains: ['async function fetchWithTimeout'],
};
const ALCANCE = {
  file: 'web/app.js', from: '// ─── ALCANCE DO SERVIDOR',
  contains: ['function probeServer', 'function _scheduleServerRetry', 'function initServerBanner'],
};

/** Sem resposta: a conexão recusada ou caída. */
const falha = () => { throw new TypeError('Failed to fetch'); };
/** Nunca responde: o endereço da VPN sem a VPN, que não recusa a conexão. */
const pendura = () => new Promise(() => {});
/** @param {number} [status] */
const responde = (status = 200) => () => ({ status, body: { ok: status < 400 } });

/**
 * App aberto em /dashboard com o servidor respondendo como `rota` manda.
 * @param {import('node:test').TestContext} t @param {import('./_page-vm-harness.js').Route} rota
 */
async function abre(t, rota) {
  const page = loadPage(t, { scripts: [], path: '/dashboard', now: AGORA });
  page.route(rota);
  page.run(FETCH);
  page.run('web/lib/cache.js');
  page.run(ALCANCE);
  await page.settle();
  return {
    page,
    /** Texto do aviso, ou null se ele está apagado. */
    aviso() {
      const banner = page.el('offline-banner');
      return banner.hasAttribute('data-visible') ? banner.textContent : null;
    },
    alcance: () => page.window.serverReachable(),
  };
}

/**
 * `cachedFetch` sem esperar: o teste avança o relógio e lê o resultado.
 * @param {any} page @param {string} url
 */
function busca(page, url) {
  const r = { valor: /** @type {string|null} */ (null) };
  page.window.cachedFetch(url).then(() => { r.valor = 'resolveu'; }, (/** @type {Error} */ e) => { r.valor = e.message; });
  return r;
}

test('ALCANCE: rede ligada e servidor fora acende o aviso; a volta apaga', async (t) => {
  const app = await abre(t, falha);
  assert.equal(app.page.window.navigator.onLine, true, 'premissa: o aparelho tem rede');
  assert.match(String(app.aviso()), /^Sem conexão com o servidor/);
  assert.equal(app.alcance(), false);

  app.page.route(responde());
  app.page.setVisibility('visible');
  await app.page.settle();
  assert.equal(app.aviso(), null);
  assert.equal(app.alcance(), true);
});

test('ALCANCE: fora de alcance com o app à vista, tenta de novo a cada 15 s', async (t) => {
  const app = await abre(t, falha);
  app.page.route(responde());
  await app.page.tick(14_999);
  assert.match(String(app.aviso()), /^Sem conexão/, 'antes dos 15 s não pergunta de novo');
  await app.page.tick(1);
  assert.equal(app.aviso(), null);
});

test('ALCANCE: servidor que responde 503 está ao alcance', async (t) => {
  const app = await abre(t, responde(503));
  assert.equal(await app.page.window.probeServer(), 'online');
  assert.equal(app.aviso(), null);
});

test('ALCANCE: sem rede no aparelho o aviso diz Offline', async (t) => {
  const app = await abre(t, responde());
  await app.page.window.probeServer();
  assert.equal(app.aviso(), null);

  app.page.setOnline(false);
  await app.page.settle();
  assert.match(String(app.aviso()), /^Offline/);
});

test('ALCANCE: servidor que pendura a conexão é declarado fora no teto da sonda (6 s)', async (t) => {
  const app = await abre(t, pendura);
  await app.page.tick(5_999);
  assert.equal(app.aviso(), null, 'antes do teto a sonda ainda espera');
  await app.page.tick(1);
  assert.match(String(app.aviso()), /^Sem conexão com o servidor/);
});

test('ALCANCE: busca sem cache com o servidor fora vira Sem conexão, não carregando', async (t) => {
  // O shell carrega com o servidor no ar; depois ele some no meio da sessão
  // (a VPN caiu): os dados penduram e a sonda falha.
  const app = await abre(t, responde());
  app.page.route((req) => (req.url.startsWith('/api/dashboard') ? pendura() : falha()));

  const primeira = busca(app.page, '/api/dashboard?month=2099-01');
  await app.page.tick(4_999);
  assert.equal(primeira.valor, null, 'antes dos 5 s a busca ainda espera a rede');
  await app.page.tick(1);
  assert.equal(primeira.valor, 'OFFLINE_NO_CACHE', 'a busca pendurada é abortada pela sonda');
  assert.match(String(app.aviso()), /^Sem conexão com o servidor/);

  // Já fora de alcance, a próxima busca não espera os 5 s.
  const segunda = busca(app.page, '/api/dashboard?month=2099-02');
  await app.page.tick(0);
  assert.equal(segunda.valor, 'OFFLINE_NO_CACHE');
});

test('ALCANCE: busca pendurada cai assim que outra sonda declara o servidor fora', async (t) => {
  const app = await abre(t, responde());
  app.page.route((req) => (req.url.startsWith('/api/dashboard') ? pendura() : falha()));
  const r = busca(app.page, '/api/dashboard?month=2099-01');
  await app.page.settle();
  // A volta ao app pergunta pelo servidor antes dos 5 s da busca.
  app.page.setVisibility('visible');
  await app.page.settle();
  assert.equal(r.valor, 'OFFLINE_NO_CACHE', 'a busca não esperou a própria sonda');
});

test('ALCANCE: busca recusada com o servidor caído pergunta à sonda e vira Sem conexão', async (t) => {
  const app = await abre(t, responde());
  // Servidor caiu de vez: a conexão é recusada, e o app ainda o tinha como no ar.
  app.page.route(falha);
  const r = busca(app.page, '/api/dashboard?month=2099-01');
  await app.page.settle();
  assert.equal(r.valor, 'OFFLINE_NO_CACHE');
  assert.match(String(app.aviso()), /^Sem conexão com o servidor/);
});

test('ALCANCE: falha de uma busca com o servidor no ar não vira "offline"', async (t) => {
  const app = await abre(t, (req) => (req.url.startsWith('/api/dashboard') ? falha() : responde()()));
  const r = busca(app.page, '/api/dashboard?month=2099-02');
  await app.page.settle();
  assert.equal(r.valor, 'Failed to fetch');
  assert.equal(app.alcance(), true);
  assert.equal(app.aviso(), null);
});

/**
 * Tela de login (web/login.html + web/login.js), que não carrega o app.js.
 * @param {import('node:test').TestContext} t @param {import('./_page-vm-harness.js').Route} rota
 */
async function abreLogin(t, rota) {
  const page = loadPage(t, { scripts: [], html: 'web/login.html', path: '/login', now: AGORA });
  page.route(rota);
  page.run('web/login.js');
  await page.settle();
  return { page, avisoVisivel: () => !page.el('offline-msg').hidden };
}

test('ALCANCE: login avisa quando o servidor não responde, com rede ligada', async (t) => {
  const login = await abreLogin(t, falha);
  assert.equal(login.avisoVisivel(), true);

  login.page.route(responde());
  login.page.setVisibility('visible');
  await login.page.settle();
  assert.equal(login.avisoVisivel(), false);
});

test('ALCANCE: login com o servidor pendurado avisa no teto de 6 s e tenta de novo em 15 s', async (t) => {
  const login = await abreLogin(t, pendura);
  await login.page.tick(5_999);
  assert.equal(login.avisoVisivel(), false);
  await login.page.tick(1);
  assert.equal(login.avisoVisivel(), true);

  login.page.route(responde());
  await login.page.tick(15_000);
  assert.equal(login.avisoVisivel(), false, 'a nova tentativa achou o servidor');
});
