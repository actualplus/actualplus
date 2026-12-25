'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMercadoLivre } = require('../integrations/mercado-livre');
const { createMercadoLivreHandler, getConfiguredService } = require('../daemon/mercado-livre-http');
const PREFIX = '/api/integrations/mercado-livre';

function harness(getService) {
  let state = null;
  const client = createMercadoLivre({ clientId: '123', clientSecret: 'secret',
    redirectUri: `https://dash.example${PREFIX}/callback`,
    store: { read: () => state, write: value => { state = value; }, clear: () => { state = null; } },
    fetchImpl: async url => {
      if (String(url).endsWith('/oauth/token')) return Response.json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 });
      if (String(url).endsWith('/users/me')) return Response.json({ id: 123 });
      return Response.json({ results: [], paging: { total: 0 } });
    } });
  const handler = createMercadoLivreHandler(getService || (() => client));
  const helpers = { authed: req => Boolean(req.session), sessionId: req => req.session,
    json: (res, status, body) => { res.status = status; res.body = body; } };
  async function request(method, suffix, session = 'a', headers = {}) {
    const res = { status: null, body: null, headers: {},
      setHeader(name, value) { this.headers[name] = value; },
      writeHead(status, values) { this.status = status; Object.assign(this.headers, values); }, end() {} };
    const matched = await handler({ method, session, headers }, res,
      new URL(`https://dash.example${PREFIX}${suffix}`), helpers);
    return { ...res, matched };
  }
  return { request, handler, helpers };
}

test('todas as rotas exigem login antes de carregar credenciais', async () => {
  const { request } = harness(() => { throw new Error('must-not-load'); });
  for (const [method, suffix] of [['GET', '/status'], ['POST', '/authorize'],
    ['POST', '/probe'], ['POST', '/disconnect'], ['GET', '/settings'], ['PUT', '/settings'], ['POST', '/reset'], ['POST', '/order']]) {
    const response = await request(method, suffix, '');
    assert.equal(response.status, 401);
    assert.equal(response.body.error, 'unauthorized');
    assert.equal(response.headers['Cache-Control'], 'no-store');
  }
});

test('callback sem sessão redireciona ao login sem consumir o state', async () => {
  const { request } = harness();
  const started = await request('POST', '/authorize');
  const state = new URL(started.body.authorizationUrl).searchParams.get('state');
  const anonymous = await request('GET', `/callback?state=${state}&code=code`, '');
  assert.equal(anonymous.status, 303);
  assert.equal(anonymous.headers.Location, '/login');
  assert.equal(anonymous.headers['Cache-Control'], 'no-store');
  const completed = await request('GET', `/callback?state=${state}&code=code`);
  assert.equal(completed.headers.Location, '/configuracao?meli=ok#conexoes');
});

test('fluxo HTTP completo retorna URL, limpa callback e nunca expõe token', async () => {
  const { request } = harness();
  assert.equal((await request('GET', '/status')).body.connected, false);
  const started = await request('POST', '/authorize');
  assert.equal(started.status, 200);
  const authUrl = new URL(started.body.authorizationUrl);
  const callback = `/callback?state=${authUrl.searchParams.get('state')}&code=code`;
  const wrongSession = await request('GET', callback, 'b');
  assert.equal(wrongSession.status, 303);
  assert.match(wrongSession.headers.Location, /meli_error=MELI_STATE_INVALID/);
  const completed = await request('GET', callback);
  assert.equal(completed.status, 303);
  assert.equal(completed.headers.Location, '/configuracao?meli=ok#conexoes');
  assert.equal(completed.headers['Referrer-Policy'], 'no-referrer');
  assert.deepEqual((await request('GET', '/status')).body, { ok: true, enabled: true, connected: true });
  const probed = await request('POST', '/probe');
  assert.equal(probed.body.buyerId, '123');
  for (const field of ['accessToken', 'refreshToken', 'clientSecret']) assert.ok(!JSON.stringify(probed).includes(field));
  assert.equal((await request('POST', '/disconnect')).body.connected, false);
  assert.equal((await request('POST', '/probe')).body.error, 'MELI_AUTH_REQUIRED');
});

test('métodos e rotas desconhecidos não iniciam autorização', async () => {
  const { request, handler, helpers } = harness(() => { throw new Error('must-not-load'); });
  assert.equal((await request('GET', '/authorize')).status, 405);
  assert.equal((await request('POST', '/callback')).status, 405);
  assert.equal((await request('POST', '/unknown')).status, 404);
  assert.equal(await handler({ method: 'GET' }, {}, new URL('https://dash.example/other'), helpers), false);
});

test('configuração ausente e erros inesperados são sanitizados', async () => {
  const disabled = harness(() => null);
  assert.deepEqual((await disabled.request('GET', '/status')).body, { ok: true, enabled: false, connected: false });
  assert.equal((await disabled.request('POST', '/authorize')).body.error, 'MELI_DISABLED');
  const broken = harness(() => { throw new Error('client-secret-token'); });
  const response = await broken.request('POST', '/authorize');
  assert.equal(response.status, 500);
  assert.equal(response.body.error, 'MELI_INTERNAL_ERROR');
});

test('carregamento default não depende de variáveis de ambiente', () => {
  process.env.MELI_ENABLED = '1';
  process.env.MELI_CLIENT_SECRET = 'ignored';
  try { assert.equal(getConfiguredService(), null); }
  finally { delete process.env.MELI_ENABLED; delete process.env.MELI_CLIENT_SECRET; }
});

test('configuração pode ser salva sem serviço previamente configurado e usa leitura estrita', async () => {
  let saved;
  const handler = createMercadoLivreHandler(() => { throw new Error('not-configured'); }, {
    read: () => ({ configured: false }), save: async body => { saved = body; return { configured: true }; },
  });
  const res = { body: null, status: 0, setHeader() {} };
  const body = { clientId: '123', clientSecret: 'private-input', redirectUri: 'https://dash.example/callback' };
  const helpers = { authed: () => true, json: (r, status, value) => { r.body = value; r.status = status; }, readJson: async () => body };
  await handler({ method: 'PUT' }, res, new URL(`https://dash.example${PREFIX}/settings`), helpers);
  assert.equal(res.status, 200);
  assert.deepEqual(saved, body);
  assert.ok(!JSON.stringify(res.body).includes('private-input'));
});

test('reconfiguração exige confirmação explícita e não carrega serviço com chave perdida', async () => {
  let resets = 0;
  const handler = createMercadoLivreHandler(() => { throw new Error('MELI_STORAGE_ERROR'); }, {
    read: () => ({}), save: async () => ({}), reset: async () => { resets++; return { configured: false }; },
  });
  const res = { status: 0, body: null, setHeader() {} };
  const helpers = { authed: () => true, json: (r, status, body) => { r.status = status; r.body = body; }, readJson: async () => ({}) };
  const url = new URL(`https://dash.example${PREFIX}/reset`);
  await handler({ method: 'POST' }, res, url, helpers);
  assert.equal(resets, 0);
  helpers.readJson = async () => ({ confirm: true });
  await handler({ method: 'POST' }, res, url, helpers);
  assert.equal(res.status, 200);
  assert.equal(resets, 1);
});

function captureErrors(fn) {
  const lines = [];
  const original = console.error;
  console.error = (...args) => { lines.push(args.join(' ')); };
  return fn().then(result => ({ result, lines }), error => { throw error; }).finally(() => { console.error = original; });
}

test('falha registra uma linha com rota, código, status e error do upstream, sem segredos', async () => {
  const client = createMercadoLivre({ clientId: '123', clientSecret: 'secret-xyz',
    redirectUri: `https://dash.example${PREFIX}/callback`,
    store: { read: () => null, write() {}, clear() {} },
    fetchImpl: async () => Response.json({ error: 'invalid_grant', message: 'refresh-leak' }, { status: 400 }) });
  const { request } = harness(() => client);
  const url = client.start('a');
  const state = new URL(url).searchParams.get('state');
  const { result, lines } = await captureErrors(() => request('GET', `/callback?state=${state}&code=code-abc`));
  assert.equal(result.headers.Location, '/configuracao?meli_error=MELI_CONFIG_INVALID#conexoes');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /route=\/callback code=MELI_CONFIG_INVALID status=400 upstream=invalid_grant/);
  for (const secret of ['secret-xyz', 'code-abc', state, 'refresh-leak', 'code_verifier']) assert.ok(!lines[0].includes(secret));
});

test('exceção fora de MELI_* registra só o name; sem acesso offline responde 409', async () => {
  const boom = harness(() => { throw new TypeError('quebrou'); });
  const first = await captureErrors(() => boom.request('POST', '/authorize'));
  assert.equal(first.result.status, 500);
  assert.match(first.lines[0], /code=MELI_INTERNAL_ERROR name=TypeError$/);
  assert.ok(!first.lines[0].includes('quebrou'));
  const client = createMercadoLivre({ clientId: '123', clientSecret: 'secret',
    redirectUri: `https://dash.example${PREFIX}/callback`,
    store: { read: () => null, write() {}, clear() {} },
    fetchImpl: async () => Response.json({ access_token: 'tok-leak', expires_in: 3600 }) });
  const { request } = harness(() => client);
  const state = new URL(client.start('a')).searchParams.get('state');
  const { result, lines } = await captureErrors(() => request('GET', `/callback?state=${state}&code=c`));
  assert.equal(result.headers.Location, '/configuracao?meli_error=MELI_OFFLINE_ACCESS_REQUIRED#conexoes');
  assert.ok(!lines.join('').includes('tok-leak'));
  const direct = harness(() => ({ probe: async () => { throw new Error('MELI_OFFLINE_ACCESS_REQUIRED'); } }));
  assert.equal((await captureErrors(() => direct.request('POST', '/probe'))).result.status, 409);
});

test('JSON malformado com Secret falso responde 400 e não vaza no log', async () => {
  const { helpers } = harness(() => null);
  const handler = createMercadoLivreHandler(() => null, { read: () => ({}), save: async () => ({}) });
  const body = '{"clientSecret":secret-xyz}';
  const h = { ...helpers, readJson: async () => JSON.parse(body) };
  const res = { status: null, body: null, headers: {}, setHeader() {}, writeHead() {}, end() {} };
  const { lines } = await captureErrors(() => handler({ method: 'PUT', session: 'a', headers: {} }, res,
    new URL(`https://dash.example${PREFIX}/settings`), h));
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'MELI_BODY_INVALID');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /code=MELI_BODY_INVALID/);
  assert.ok(!lines.join('').includes('secret-xyz'));
});

function settingsRequest(publicUrl) {
  const handler = createMercadoLivreHandler(() => null, { read: () => ({ configured: false, clientId: '' }), save: async () => ({}) },
    () => publicUrl);
  const res = { status: null, body: null, setHeader() {}, writeHead() {}, end() {} };
  const helpers = { authed: () => true, json: (r, status, body) => { r.status = status; r.body = body; } };
  return handler({ method: 'GET', headers: {} }, res, new URL(`https://dash.example${PREFIX}/settings`), helpers).then(() => res);
}

test('settings sugere a URL de retorno a partir da URL base, sem barra dupla', async () => {
  for (const base of ['https://dash.example', 'https://dash.example/', 'https://dash.example//']) {
    const res = await settingsRequest(base);
    assert.equal(res.body.suggestedRedirectUri, `https://dash.example${PREFIX}/callback`);
  }
});

test('settings sem URL base devolve sugestão vazia e nenhum outro campo de configuração', async () => {
  const res = await settingsRequest('');
  assert.equal(res.body.suggestedRedirectUri, '');
  assert.deepEqual(Object.keys(res.body).sort(), ['clientId', 'configured', 'ok', 'suggestedRedirectUri']);
});

test('PUT /settings e POST /reset também devolvem a URL de retorno sugerida', async () => {
  const settings = { read: () => ({}), save: async () => ({ configured: true }), reset: async () => ({ configured: false }) };
  const handler = createMercadoLivreHandler(() => null, settings, () => 'https://dash.example/');
  const expected = `https://dash.example${PREFIX}/callback`;
  for (const [suffix, method] of [['/settings', 'PUT'], ['/reset', 'POST']]) {
    const res = { status: null, body: null, setHeader() {}, writeHead() {}, end() {} };
    const helpers = { authed: () => true, readJson: async () => ({ confirm: true }), json: (r, status, body) => { r.status = status; r.body = body; } };
    await handler({ method, headers: {} }, res, new URL(`https://dash.example${PREFIX}${suffix}`), helpers);
    assert.equal(res.status, 200);
    assert.equal(res.body.suggestedRedirectUri, expected);
  }
});
