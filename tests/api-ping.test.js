'use strict';
require('./_setup');

// A tela de login sonda o alcance do servidor com frequência; `/api/health`
// consulta o SQLite e o orçamento. `/api/ping` só responde que o processo vive.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config.js');
const actual = require('../actual');
const { startTestServer, req } = require('./_http-helpers.js');

test('GET /api/ping responde sem sessão e sem tocar no banco', async () => {
  const original = actual.probeDb;
  let probes = 0;
  actual.probeDb = () => { probes += 1; return true; };
  const { port, stop } = await startTestServer();
  try {
    const response = await req(port, '/api/ping');
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(response.body), { ok: true });
    assert.equal(probes, 0, 'a sonda leve não consulta o SQLite');
  } finally {
    actual.probeDb = original;
    await stop();
  }
});

test('GET /api/ping continua respondendo enquanto a troca da primeira senha é obrigatória', async () => {
  const { port, stop } = await startTestServer();
  const previous = config.frontend.mustChangePassword;
  config.frontend.mustChangePassword = true;
  try {
    assert.equal((await req(port, '/api/ping')).status, 200);
  } finally {
    config.frontend.mustChangePassword = previous;
    await stop();
  }
});
