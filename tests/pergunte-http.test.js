'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { handlePergunteRequest } = require('../daemon/pergunte-http.js');
async function call(pathname, { method = 'GET', auth = true, body = {}, service = {} } = {}) {
  /** @type {any} */ let answer;
  const matched = await handlePergunteRequest({ method }, {}, new URL(pathname, 'http://localhost'), {
    authed: () => auth, json: (_res, status, data) => { answer = { status, data }; },
    readJson: async () => body, service: () => service,
  });
  return { matched, ...answer };
}
test('autenticação vem antes de ler dados ou chamar IA', async () => {
  const result = await call('/api/pergunte', { method: 'POST', auth: false,
    service: { ask: () => assert.fail('não autorizado') } });
  assert.equal(result.status, 401);
  assert.equal((await call('/api/pergunte/status', { auth: false })).status, 401);
});
test('responde status e pergunta e não intercepta outras rotas', async () => {
  assert.equal((await call('/api/pergunte/status', { service: { status: () => ({ configured: false }) } })).data.configured, false);
  const result = await call('/api/pergunte', { method: 'POST', service: { ask: async () => ({ kind: 'expenses', total: 10 }) } });
  assert.equal(result.data.total, 10);
  assert.equal(result.status, 200);
  assert.equal((await call('/api/other')).matched, false);
});
test('erro público é fechado e métodos inesperados não executam', async () => {
  const result = await call('/api/pergunte', { method: 'POST', service: { ask: async () => { throw new Error('segredo do banco'); } } });
  assert.deepEqual(result.data, { ok: false, error: 'unavailable' });
  assert.equal((await call('/api/pergunte', { method: 'DELETE' })).status, 405);
  assert.equal((await call('/api/pergunte', { method: 'POST', service: { ask: async () => { throw new Error('monthly_limit'); } } })).status, 429);
});
