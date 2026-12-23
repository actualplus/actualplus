'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { authFields, isApiKeyRejected } = require('../lib/actual-auth.js');

const KEY = 'actual_' + 'A'.repeat(43);

test('com chave configurada o SDK recebe sessionToken e nunca a senha', () => {
  assert.deepEqual(authFields({ apiKey: KEY, password: 'senha' }), { sessionToken: KEY });
});

test('sem chave o SDK recebe a senha, como antes', () => {
  assert.deepEqual(authFields({ apiKey: '', password: 'senha' }), { password: 'senha' });
  assert.deepEqual(authFields({ password: 'senha' }), { password: 'senha' });
});

test('chave com espaços nas pontas é aparada', () => {
  assert.deepEqual(authFields({ apiKey: `  ${KEY}\n` }), { sessionToken: KEY });
});

test('só o token recusado do SDK conta como chave recusada', () => {
  const recusado = Object.assign(new Error('Authentication failed: invalid or expired session token'),
    { reason: 'token-expired' });
  assert.equal(isApiKeyRejected(recusado), true);
  assert.equal(isApiKeyRejected(new Error('Authentication failed: invalid or expired session token')), true);
  assert.equal(isApiKeyRejected(Object.assign(new Error('offline'), { reason: 'network-failure' })), false);
  assert.equal(isApiKeyRejected(new Error('boom')), false);
  assert.equal(isApiKeyRejected(null), false);
});
