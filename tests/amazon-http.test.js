'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAmazonHandler } = require('../daemon/amazon-http');
const PREFIX = '/api/integrations/amazon';
const COOKIE = 'session-id=SECRET-SESSION-ID';

function harness(manager) {
  const handler = createAmazonHandler(() => manager);
  const helpers = { authed: req => Boolean(req.session), json: (res, status, body) => { res.status = status; res.body = body; },
    readJson: async req => { if (req.badJson) throw new SyntaxError(`Unexpected token in ${COOKIE}`); return req.body ?? {}; } };
  /** @param {string} method @param {string} suffix @param {{session?: string, body?: any, badJson?: boolean}} [options] */
  return async (method, suffix, { session = 'a', body, badJson } = {}) => {
    const res = { status: null, body: null, headers: {}, setHeader(n, v) { this.headers[n] = v; }, writeHead(s, v) { this.status = s; Object.assign(this.headers, v); }, end() {} };
    const matched = await handler({ method, session, body, badJson, headers: {} }, res, new URL(`https://dash.example${PREFIX}${suffix}`), helpers);
    return { ...res, matched };
  };
}

const manager = (overrides = {}) => ({ status: () => ({ connected: false, state: 'none' }),
  connect: async () => ({ connected: true, state: 'active', validatedAt: 'x' }),
  query: async () => ({ orders: [], coverage: {} }), disconnect: async () => ({ connected: false, state: 'none' }), ...overrides });

test('todas as rotas exigem login antes de abrir credenciais', async () => {
  const request = harness(new Proxy({}, { get() { throw new Error('must-not-load'); } }));
  for (const [method, suffix] of [['GET', '/status'], ['PUT', '/session'], ['POST', '/query'], ['POST', '/disconnect']]) {
    const response = await request(method, suffix, { session: '' });
    assert.equal(response.status, 401);
    assert.equal(response.body.error, 'unauthorized');
    assert.equal(response.headers['Cache-Control'], 'no-store');
  }
});

test('rota fora do prefixo não é tratada; desconhecida é 404; método errado é 405', async () => {
  const handler = createAmazonHandler(() => manager());
  assert.equal(await handler({ method: 'GET', headers: {} }, {}, new URL('https://x/api/other'), {}), false);
  const request = harness(manager());
  assert.equal((await request('GET', '/nada')).status, 404);
  assert.equal((await request('GET', '/__proto__')).status, 404);
  const wrong = await request('GET', '/session');
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.Allow, 'PUT');
});

test('conectar devolve só o estado e nunca o cookie', async () => {
  let received;
  const request = harness(manager({ connect: async cookie => { received = cookie; return { connected: true, state: 'active', validatedAt: 'x' }; } }));
  const response = await request('PUT', '/session', { body: { cookie: COOKIE } });
  assert.equal(response.status, 200);
  assert.equal(received, COOKIE);
  assert.equal(response.body.ok, true);
  assert.ok(!JSON.stringify(response.body).includes('SECRET'));
});

test('sessão aceita User-Agent opcional sem devolvê-lo', async () => {
  const agent = 'Mozilla/5.0 (FakeBrowser/1.0) Test';
  let received = [];
  const request = harness(manager({ connect: async (...args) => { received = args; return { connected: true, state: 'active', validatedAt: 'x', userAgentSaved: true }; } }));
  const response = await request('PUT', '/session', { body: { cookie: COOKIE, userAgent: agent } });
  assert.equal(response.status, 200);
  assert.deepEqual(received, [COOKIE, agent]);
  assert.equal(JSON.stringify(response.body).includes(agent), false);
  const without = await request('PUT', '/session', { body: { cookie: COOKIE } });
  assert.equal(without.status, 200);
  assert.deepEqual(received, [COOKIE, undefined]);
});

test('User-Agent inválido no corpo é recusado sem repetir o valor', async () => {
  const agent = 'invalido\ncom quebra';
  const request = harness(manager({ connect: async (_cookie, userAgent) => {
    if (typeof userAgent !== 'string' || /[\r\n]/.test(userAgent)) throw new Error('AMAZON_CONFIG_INVALID');
    return { connected: true, state: 'active' };
  } }));
  const response = await request('PUT', '/session', { body: { cookie: COOKIE, userAgent: agent } });
  assert.equal(response.status, 400);
  assert.deepEqual(response.body, { ok: false, error: 'AMAZON_CONFIG_INVALID' });
  assert.equal(JSON.stringify(response.body).includes('invalido'), false);
  assert.equal(/** @type {any} */ (response.body).userAgentSaved, undefined);
});

test('corpo inválido ou com campos extras é recusado sem repetir o conteúdo', async () => {
  const request = harness(manager({ connect: async () => { throw new Error('must-not-connect'); } }));
  for (const body of [{}, { cookie: 1 }, { cookie: COOKIE, extra: 1 }, [COOKIE], null, 'x']) {
    const response = await request('PUT', '/session', { body });
    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'AMAZON_CONFIG_INVALID');
  }
  const bad = await request('PUT', '/session', { badJson: true });
  assert.equal(bad.status, 400);
  assert.ok(!JSON.stringify(bad.body).includes('SECRET'));
  const query = await harness(manager())('POST', '/query', { body: { id: 'x' } });
  assert.equal(query.status, 400);
});

test('códigos de erro viram status HTTP; erro desconhecido não vaza a mensagem', async () => {
  const cases = { AMAZON_SESSION_REQUIRED: 409, AMAZON_SESSION_INVALID: 409, AMAZON_VERIFICATION_REQUIRED: 409,
    AMAZON_CONFIG_INVALID: 400, AMAZON_SESSION_INCOMPLETE: 400, AMAZON_RATE_LIMITED: 429, AMAZON_NETWORK_ERROR: 502, AMAZON_TIMEOUT: 504,
    AMAZON_TOO_LARGE: 502, AMAZON_UNEXPECTED_PAGE: 502, AMAZON_REDIRECT_UNKNOWN: 502, AMAZON_UPSTREAM_ERROR: 502,
    AMAZON_STORAGE_ERROR: 500 };
  for (const [code, status] of Object.entries(cases)) {
    const response = await harness(manager({ query: async () => { throw new Error(code); } }))('POST', '/query');
    assert.equal(response.status, status, code);
    assert.deepEqual(response.body, { ok: false, error: code });
  }
  const unknown = await harness(manager({ query: async () => { throw new Error(`boom ${COOKIE}`); } }))('POST', '/query');
  assert.equal(unknown.status, 500);
  assert.deepEqual(unknown.body, { ok: false, error: 'AMAZON_INTERNAL_ERROR' });
});

test('status, consulta e desconexão passam pelo gerenciador', async () => {
  const request = harness(manager({ query: async () => ({ orders: [{ id: '702-1111111-2222222' }], coverage: { complete: false } }) }));
  assert.deepEqual((await request('GET', '/status')).body, { ok: true, connected: false, state: 'none' });
  assert.equal((await request('POST', '/query')).body.orders.length, 1);
  assert.equal((await request('POST', '/disconnect')).body.state, 'none');
});
