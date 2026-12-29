'use strict';
require('./_setup');

// Trava: rota nova nasce exigindo sessão. Abrir uma rota é uma decisão escrita aqui.
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { startTestServer, req } = require('./_http-helpers.js');
const { METHODS, apiPaths, pathsIn, prefixHandlers } = require('./_rotas.js');
const { ROUTES } = require('../daemon/http.js');
const { PAGES } = require('../daemon/chrome.js');

/** Respondem sem sessão de propósito. A lista só diminui. */
const PUBLICAS = new Set([
  'GET /', 'GET /login', 'POST /login', 'POST /logout', 'GET /dashboard', 'GET /categorias',
  'GET /csp', 'GET /setup', 'GET /sw.js', 'GET /atalhos/actualplus-captura.shortcut',
  'GET /api/health', 'GET /api/ping',
  'POST /api/captura', // autentica pelo token do aparelho no próprio handler
]);
/** O retorno do OAuth chega por navegação: sem sessão vai para o login. */
const REDIRECIONA = new Set(['GET /api/integrations/mercado-livre/callback']);

test('rota da tabela sem sessão é casca de página ou está na lista de públicas', () => {
  const abertas = Object.entries(ROUTES).filter(([route, entry]) => {
    const [method, pathname] = route.split(' ');
    const casca = method === 'GET' && Object.hasOwn(PAGES, pathname.slice(1));
    return !entry.auth && !PUBLICAS.has(route) && !casca;
  }).map(([route]) => route);
  assert.deepEqual(abertas, [], 'rota nova precisa de auth: true');
});

test('sem cookie, nenhum caminho /api/ responde dado, em método nenhum, nem o desconhecido', async () => {
  const { port, stop } = await startTestServer();
  const abertos = [];
  try {
    const caminhos = [...apiPaths(), '/api/rota-desconhecida', '/api/tags/desconhecida'];
    assert.ok(caminhos.length > 100, `descoberta curta: ${caminhos.length}`);
    for (const pathname of caminhos) {
      for (const method of METHODS) {
        const route = `${method} ${pathname}`;
        if (PUBLICAS.has(route) || REDIRECIONA.has(route)) continue;
        const r = await req(port, pathname, { method,
          headers: { 'Content-Type': 'application/json' }, body: ['POST', 'PUT', 'PATCH'].includes(method) ? '{}' : undefined });
        if (![401, 404, 405].includes(r.status)) abertos.push(`${route} → ${r.status}`);
      }
    }
    for (const method of METHODS) {
      const r = await req(port, '/api/rota-desconhecida', { method });
      assert.equal(r.status, 401, `${method} desconhecida`);
    }
  } finally { await stop(); }
  assert.deepEqual(abertos, []);
});

/** Chama o handler isolado, sem a barreira do daemon, com a sessão recusada. */
async function semSessao(handler, method, pathname) {
  const seen = { status: 0, tocou: [] };
  const res = { setHeader() {}, getHeader() {}, end() {}, writeHead(status) { seen.status = status; } };
  // Objeto simples: há handler que espalha os helpers, o que perderia um Proxy.
  const helpers = { authed: () => false, json: (_res, status) => { seen.status = status; } };
  for (const key of ['readJson', 'readJsonStrict', 'withWriteGate', 'readForm', 'redirect', 'service']) {
    helpers[key] = () => { seen.tocou.push(key); };
  }
  const tratou = await handler({ method, headers: {}, socket: {} }, res,
    new URL(pathname, 'http://localhost'), helpers);
  return { ...seen, tratou };
}

test('cada handler por prefixo confere a sessão sozinho em todo caminho que atende', async () => {
  // A captura é a única entrada por token do aparelho (está em `PUBLICAS`).
  const handlers = prefixHandlers().filter(h => h.name !== 'handleCapturaRequest');
  assert.ok(handlers.length >= 6, `descoberta curta: ${handlers.map(h => h.name)}`);
  const falhas = [];
  for (const { name, fn, source } of handlers) {
    let atendidos = 0;
    for (const pathname of pathsIn(source)) {
      for (const method of ['GET', 'POST', 'PUT']) {
        const route = `${method} ${pathname}`;
        const r = await semSessao(fn, method, pathname);
        if (!r.tratou) continue;
        atendidos++;
        const esperado = REDIRECIONA.has(route) ? 303 : 401;
        if (r.status !== esperado || r.tocou.some(k => k !== 'redirect')) {
          falhas.push(`${name} ${route} → ${r.status} ${r.tocou}`);
        }
      }
    }
    assert.ok(atendidos > 0, `${name} não atendeu nenhum caminho descoberto`);
  }
  assert.deepEqual(falhas, []);
});
