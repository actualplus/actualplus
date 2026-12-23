'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const config = require('../config/config.js');

function freshApi(requestImpl) {
  const utils = require('../lib/utils.js');
  utils.request = requestImpl;
  delete require.cache[require.resolve('../pluggy/api.js')];
  const api = require('../pluggy/api.js');
  api._resetApiKeyCache();
  return api;
}

function withPluggyApiConfig(overrides) {
  Object.assign(config.pluggy, { clientId: 'test-client-id', clientSecret: 'test-client-secret', ...overrides });
}

test('_connectorMatches: substring, palavra e iniciais', () => {
  const { _connectorMatches } = require('../pluggy/connections.js');
  assert.equal(_connectorMatches('Toro Investimentos', new Set(['Toro'])), true);
  assert.equal(_connectorMatches('Banco do Brasil', new Set(['BB'])), true);
  assert.equal(_connectorMatches('Caixa Econômica Federal', new Set(['CEF'])), true);
  assert.equal(_connectorMatches('Nubank', new Set(['Itaú'])), false);
  assert.equal(_connectorMatches('Qualquer', new Set()), true);
});

test('_ensureApiKey: POST /auth com clientId/clientSecret retorna apiKey', async () => {
  withPluggyApiConfig();
  let calls = 0;
  const api = freshApi(async (url, opts, body) => {
    calls++;
    assert.equal(url, 'https://api.pluggy.ai/auth');
    assert.equal(opts.method, 'POST');
    assert.deepEqual(body, { clientId: 'test-client-id', clientSecret: 'test-client-secret' });
    return { status: 200, body: { apiKey: 'fake-api-key' } };
  });
  const key = await api._ensureApiKey();
  assert.equal(key, 'fake-api-key');
  assert.equal(calls, 1);
});

test('_ensureApiKey: cacheia a apiKey — segunda chamada não bate em /auth de novo', async () => {
  withPluggyApiConfig();
  let calls = 0;
  const api = freshApi(async () => {
    calls++;
    return { status: 200, body: { apiKey: 'fake-api-key' } };
  });
  await api._ensureApiKey();
  await api._ensureApiKey();
  assert.equal(calls, 1);
});

test('_ensureApiKey: _resetApiKeyCache força nova chamada a /auth', async () => {
  withPluggyApiConfig();
  let calls = 0;
  const api = freshApi(async () => {
    calls++;
    return { status: 200, body: { apiKey: 'fake-api-key' } };
  });
  await api._ensureApiKey();
  api._resetApiKeyCache();
  await api._ensureApiKey();
  assert.equal(calls, 2);
});

test('_ensureApiKey: sem credencial da Pluggy lança apontando para onde se conserta', async () => {
  withPluggyApiConfig({ clientId: null, clientSecret: null });
  const api = freshApi(async () => { throw new Error('não deveria chamar a rede'); });
  await assert.rejects(() => api._ensureApiKey(), /\/configuracao/);
});

test('_ensureApiKey: /auth com erro HTTP lança com status', async () => {
  withPluggyApiConfig();
  const api = freshApi(async () => ({ status: 401, body: { message: 'Unauthorized' } }));
  await assert.rejects(() => api._ensureApiKey(), /401/);
});

test('_apiGet: 404 retorna null (não lança)', async () => {
  withPluggyApiConfig();
  const api = freshApi(async () => ({ status: 404, body: {} }));
  const result = await api._apiGet('fake-key', '/items/does-not-exist');
  assert.equal(result, null);
});

test('_apiGet: ≥400 (não-404) lança com o corpo do erro', async () => {
  withPluggyApiConfig();
  const api = freshApi(async () => ({ status: 500, body: { message: 'boom' } }));
  await assert.rejects(() => api._apiGet('fake-key', '/items/x'), /500/);
});

test('_apiGet: corpo de erro truncado redige o segredo antes de cortar', async () => {
  withPluggyApiConfig();
  const valor = `sintetico-${'z'.repeat(300)}`;
  const api = freshApi(async () => ({ status: 500, body: { clientSecret: valor } }));
  await assert.rejects(
    () => api._apiGet('fake-key', '/items/x'),
    erro => {
      const mensagem = erro instanceof Error ? erro.message : String(erro);
      assert.equal(mensagem.includes(valor.slice(0, 20)), false, 'o prefixo do segredo não pode vazar');
      assert.match(mensagem, /\[segredo\]/);
      return true;
    },
  );
});

test('_apiGet: 200 usa header X-API-KEY e devolve o body', async () => {
  withPluggyApiConfig();
  const api = freshApi(async (url, opts) => {
    assert.equal(opts.headers['X-API-KEY'], 'fake-key');
    assert.equal(url, 'https://api.pluggy.ai/items/abc');
    return { status: 200, body: { id: 'abc', status: 'UPDATED' } };
  });
  const result = await api._apiGet('fake-key', '/items/abc');
  assert.deepEqual(result, { id: 'abc', status: 'UPDATED' });
});

// ─── Renovação de chave e retentativa ───────────────────────────────────────

function apiComServidor(rotas, { esperas = [] } = {}) {
  const chamadas = [];
  const api = freshApi(async (url, opts, body) => {
    chamadas.push({ url, opts, body });
    return rotas(url, opts, chamadas);
  });
  api._setTemporizacao({ dormir: async ms => { esperas.push(ms); }, agora: () => Date.now(), sorteio: () => 0 });
  return { api, chamadas, esperas };
}

const posts = chamadas => chamadas.filter(c => c.url.endsWith('/auth'));

test('_apiGet: 401 descarta a chave em cache, renova por /auth e repete uma vez', async () => {
  withPluggyApiConfig();
  let auths = 0;
  const { api, chamadas } = apiComServidor((url, opts) => {
    if (url.endsWith('/auth')) return { status: 200, body: { apiKey: `chave-${++auths}` } };
    return opts.headers['X-API-KEY'] === 'chave-2'
      ? { status: 200, body: { ok: true } }
      : { status: 401, body: { message: 'revogada' } };
  });
  const emCache = await api._ensureApiKey();
  assert.deepEqual(await api._apiGet(emCache, '/items/x'), { ok: true });
  assert.equal(posts(chamadas).length, 2);
  assert.equal(chamadas.filter(c => c.url.endsWith('/items/x')).length, 2);
});

test('_apiGet: 403 também renova e repete', async () => {
  withPluggyApiConfig();
  const { api, chamadas } = apiComServidor((url, opts) => {
    if (url.endsWith('/auth')) return { status: 200, body: { apiKey: 'boa' } };
    return opts.headers['X-API-KEY'] === 'boa' ? { status: 200, body: { ok: 1 } } : { status: 403, body: {} };
  });
  assert.deepEqual(await api._apiGet('ruim', '/items/x'), { ok: 1 });
  assert.equal(posts(chamadas).length, 1);
});

test('_apiGet: 401 duas vezes falha com o erro de sempre, sem terceira tentativa', async () => {
  withPluggyApiConfig();
  const { api, chamadas } = apiComServidor(url =>
    url.endsWith('/auth') ? { status: 200, body: { apiKey: 'k' } } : { status: 401, body: { message: 'no' } });
  await assert.rejects(() => api._apiGet('velha', '/items/x'), (/** @type {any} */ err) => {
    assert.match(err.message, /Pluggy \/items\/x → 401/);
    assert.equal(err.status, 401);
    return true;
  });
  assert.equal(chamadas.filter(c => c.url.endsWith('/items/x')).length, 2);
});

test('_ensureApiKey: 401 no próprio /auth não repete', async () => {
  withPluggyApiConfig();
  const { api, chamadas } = apiComServidor(() => ({ status: 401, body: {} }));
  await assert.rejects(() => api._apiGet('velha', '/items/x'), /\/auth → 401/);
  assert.equal(posts(chamadas).length, 1);
});

test('_ensureApiKey: 3 chamadas concorrentes com cache frio fazem 1 POST /auth', async () => {
  withPluggyApiConfig();
  const { api, chamadas } = apiComServidor(async () => {
    await new Promise(r => setImmediate(r));
    return { status: 200, body: { apiKey: 'unica' } };
  });
  const chaves = await Promise.all([api._ensureApiKey(), api._ensureApiKey(), api._ensureApiKey()]);
  assert.deepEqual(chaves, ['unica', 'unica', 'unica']);
  assert.equal(posts(chamadas).length, 1);
});

test('_ensureApiKey: promessa compartilhada é descartada em falha', async () => {
  withPluggyApiConfig();
  let n = 0;
  const { api } = apiComServidor(() => (++n === 1 ? { status: 500, body: {} } : { status: 200, body: { apiKey: 'k2' } }));
  await assert.rejects(() => api._ensureApiKey(), /500/);
  assert.equal(await api._ensureApiKey(), 'k2');
});

test('_apiGet: 429 com Retry-After em segundos espera e repete', async () => {
  withPluggyApiConfig();
  let n = 0;
  const { api, esperas } = apiComServidor(() =>
    ++n === 1 ? { status: 429, body: {}, headers: { 'retry-after': '7' } } : { status: 200, body: { ok: 1 } });
  assert.deepEqual(await api._apiGet('k', '/items/x'), { ok: 1 });
  assert.deepEqual(esperas, [7000]);
});

test('_apiGet: Retry-After em data HTTP é respeitado', async () => {
  withPluggyApiConfig();
  let n = 0;
  const agora = Date.parse('2026-01-01T00:00:00Z');
  const { api, esperas } = apiComServidor(() =>
    ++n === 1
      ? { status: 503, body: {}, headers: { 'retry-after': new Date(agora + 5000).toUTCString() } }
      : { status: 200, body: {} });
  api._setTemporizacao({ dormir: async ms => { esperas.push(ms); }, agora: () => agora, sorteio: () => 0 });
  await api._apiGet('k', '/items/x');
  assert.deepEqual(esperas, [5000]);
});

test('_apiGet: RateLimit-Reset em segundos é respeitado', async () => {
  withPluggyApiConfig();
  let n = 0;
  const { api, esperas } = apiComServidor(() =>
    ++n === 1 ? { status: 429, body: {}, headers: { 'ratelimit-reset': '3' } } : { status: 200, body: {} });
  await api._apiGet('k', '/items/x');
  assert.deepEqual(esperas, [3000]);
});

test('_apiGet: espera acima do teto falha sem esperar', async () => {
  withPluggyApiConfig();
  const { api, chamadas, esperas } = apiComServidor(() =>
    ({ status: 429, body: {}, headers: { 'retry-after': '120' } }));
  await assert.rejects(() => api._apiGet('k', '/items/x'), /→ 429/);
  assert.equal(chamadas.length, 1);
  assert.deepEqual(esperas, []);
});

test('_apiGet: 503 três vezes falha com a mensagem atual e o x-request-id', async () => {
  withPluggyApiConfig();
  const { api, chamadas, esperas } = apiComServidor(() =>
    ({ status: 503, body: { message: 'indisponivel' }, headers: { 'x-request-id': 'req-abc' } }));
  await assert.rejects(() => api._apiGet('k', '/items/x'), (/** @type {any} */ err) => {
    assert.match(err.message, /^Pluggy \/items\/x → 503: /);
    assert.match(err.message, /req-abc/);
    assert.equal(err.status, 503);
    return true;
  });
  assert.equal(chamadas.length, 3);
  assert.equal(esperas.length, 2);
  assert.ok(esperas[1] >= esperas[0]);
});

test('_apiGet: 500 e 502 também repetem', async () => {
  withPluggyApiConfig();
  for (const status of [500, 502, 504]) {
    let n = 0;
    const { api, chamadas } = apiComServidor(() => (++n === 1 ? { status, body: {} } : { status: 200, body: {} }));
    await api._apiGet('k', '/items/x');
    assert.equal(chamadas.length, 2, `status ${status}`);
  }
});

test('_apiGet: 400 e 404 não repetem', async () => {
  withPluggyApiConfig();
  const a = apiComServidor(() => ({ status: 400, body: {} }));
  await assert.rejects(() => a.api._apiGet('k', '/items/x'), /→ 400/);
  assert.equal(a.chamadas.length, 1);
  const b = apiComServidor(() => ({ status: 404, body: {} }));
  assert.equal(await b.api._apiGet('k', '/items/x'), null);
  assert.equal(b.chamadas.length, 1);
});

test('_apiGet: noRetry não repete 5xx', async () => {
  withPluggyApiConfig();
  const { api, chamadas } = apiComServidor(() => ({ status: 503, body: {} }));
  await assert.rejects(() => api._apiGet('k', '/items/x', { noRetry: true }), /→ 503/);
  assert.equal(chamadas.length, 1);
});

for (const [codeDescription, code, apiOutage] of [
  ['CLIENT_SECRET_EXPIRED', 'pluggy-secret-expired'],
  ['CLIENT_KEYS_UNAUTHORIZED', 'pluggy-keys-unauthorized'],
  ['CLIENT_DISABLED', 'pluggy-client-disabled'],
]) {
  test(`/auth 401 ${codeDescription}: erro tipado, sem retry e sem apiOutage`, async () => {
    withPluggyApiConfig();
    let calls = 0;
    const api = freshApi(async () => {
      calls++;
      return { status: 401, body: { codeDescription, message: 'corpo com clientSecret=test-client-secret' } };
    });
    await assert.rejects(api._ensureApiKey(), (/** @type {any} */ err) => {
      assert.equal(err.code, code);
      assert.equal(err.apiOutage, apiOutage ?? false);
      assert.doesNotMatch(err.message, /test-client-secret/);
      return true;
    });
    assert.equal(calls, 1);
    assert.equal(api.estadoDaAutenticacao().falha, code);
  });
}

test('/auth: erro 500 e erro de rede mantêm o comportamento genérico', async () => {
  withPluggyApiConfig();
  const api500 = freshApi(async () => ({ status: 500, body: { message: 'x' } }));
  await assert.rejects(api500._ensureApiKey(), (/** @type {any} */ err) => err.apiOutage === true && err.code === undefined);
  const apiRede = freshApi(async () => { throw new Error('ECONNRESET'); });
  await assert.rejects(apiRede._ensureApiKey(), (/** @type {any} */ err) => err.apiOutage === true && err.code === undefined);
  assert.equal(apiRede.estadoDaAutenticacao().falha, undefined, 'falha genérica não decide sobre o secret');
});

test('/auth: sucesso depois de falha tipada limpa o estado observado', async () => {
  withPluggyApiConfig();
  let ok = false;
  const api = freshApi(async () => (ok
    ? { status: 200, body: { apiKey: 'k' } }
    : { status: 401, body: { codeDescription: 'CLIENT_SECRET_EXPIRED' } }));
  await assert.rejects(api._ensureApiKey());
  ok = true;
  await api._ensureApiKey();
  assert.equal(api.estadoDaAutenticacao().falha, null);
});
