'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const config = require('../config/config.js');
const { loadState } = require('../lib/utils.js');

function freshApi(requestImpl) {
  const utils = require('../lib/utils.js');
  utils.request = requestImpl;
  delete require.cache[require.resolve('../pluggy/api.js')];
  const api = require('../pluggy/api.js');
  api._resetApiKeyCache();
  Object.assign(config.pluggy, { clientId: 'cid', clientSecret: 'csecret' });
  return api;
}

/** @param {any} [tokenBody] */
function recorder(tokenBody = { accessToken: 'tok-1' }) {
  const calls = [];
  const impl = async (url, opts, body) => {
    calls.push({ url, method: opts.method, headers: opts.headers, body });
    if (url.endsWith('/auth')) return { status: 200, body: { apiKey: 'api-key-1' } };
    return { status: 200, body: tokenBody };
  };
  return { calls, impl };
}

test('criarConnectToken: clientUserId vai dentro de options e itemId fica fora', async () => {
  const { calls, impl } = recorder();
  const api = freshApi(impl);
  const token = await api.criarConnectToken();
  assert.equal(token, 'tok-1');
  const post = calls.find(c => c.url === 'https://api.pluggy.ai/connect_token');
  assert.equal(post.method, 'POST');
  assert.equal(post.headers['X-API-KEY'], 'api-key-1');
  assert.deepEqual(Object.keys(post.body), ['options']);
  assert.match(post.body.options.clientUserId, /^[\w-]{16,}$/);
});

test('criarConnectToken: com itemId envia na raiz, mantendo o clientUserId em options', async () => {
  const { calls, impl } = recorder();
  const api = freshApi(impl);
  await api.criarConnectToken({ itemId: 'item-9' });
  const post = calls.find(c => c.url.endsWith('/connect_token'));
  assert.equal(post.body.itemId, 'item-9');
  assert.ok(post.body.options.clientUserId);
  assert.equal(post.body.clientUserId, undefined);
});

test('criarConnectToken: o clientUserId é o mesmo entre chamadas e fica gravado no estado', async () => {
  const { calls, impl } = recorder();
  const api = freshApi(impl);
  await api.criarConnectToken();
  await api.criarConnectToken({ itemId: 'x' });
  const ids = calls.filter(c => c.url.endsWith('/connect_token')).map(c => c.body.options.clientUserId);
  assert.equal(ids[0], ids[1]);
  assert.equal(loadState().pluggyClientUserId, ids[0]);
});

test('criarConnectToken: resposta sem accessToken falha sem expor a apiKey', async () => {
  const { impl } = recorder({});
  const api = freshApi(impl);
  await assert.rejects(api.criarConnectToken(), (/** @type {any} */ err) => {
    assert.match(err.message, /accessToken/);
    assert.doesNotMatch(err.message, /api-key-1/);
    return true;
  });
});

test('criarConnectToken: erro da API não reproduz o corpo bruto nem a apiKey', async () => {
  const api = freshApi(async url => (url.endsWith('/auth')
    ? { status: 200, body: { apiKey: 'api-key-1' } }
    : { status: 400, body: { message: 'ruim', apiKey: 'api-key-1', accessToken: 'tok-secreto' } }));
  await assert.rejects(api.criarConnectToken(), (/** @type {any} */ err) => {
    assert.match(err.message, /400/);
    assert.doesNotMatch(err.message, /tok-secreto|api-key-1/);
    return true;
  });
});

test('criarConnectToken: 401 renova a apiKey e repete uma vez', async () => {
  let posts = 0;
  const api = freshApi(async url => {
    if (url.endsWith('/auth')) return { status: 200, body: { apiKey: 'k' } };
    posts++;
    return posts === 1 ? { status: 401, body: {} } : { status: 200, body: { accessToken: 'ok' } };
  });
  assert.equal(await api.criarConnectToken(), 'ok');
  assert.equal(posts, 2);
});

test('listarContasDoItem: lê /accounts?itemId= e devolve só o que a tela usa', async () => {
  const urls = [];
  const api = freshApi(async url => {
    urls.push(url);
    if (url.endsWith('/auth')) return { status: 200, body: { apiKey: 'k' } };
    return { status: 200, body: { results: [
      { id: 'a1', name: 'Conta', type: 'BANK', subtype: 'CHECKING_ACCOUNT', number: '0001-123456', balance: 5, currencyCode: 'BRL', owner: 'Fulano',
        bankData: { transferNumber: '104/0001/123456' } },
      { id: 'a2', name: 'Cartão', type: 'CREDIT', marketingName: 'Nubank', number: '12' },
    ] } };
  });
  const contas = await api.listarContasDoItem('item-1', 'MeuPluggy');
  assert.deepEqual(contas, [
    { id: 'a1', name: 'Conta', type: 'BANK', institution: 'MeuPluggy', bank: 'Caixa Economica Federal', last4: '3456', balance: 5, currency: 'BRL' },
    { id: 'a2', name: 'Cartão', type: 'CREDIT', institution: 'Nubank', bank: null, last4: null, balance: null, currency: null },
  ]);
  assert.ok(urls.some(u => u.endsWith('/accounts?itemId=item-1')));
});
