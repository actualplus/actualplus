'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const os       = require('os');
const path     = require('path');
const fs       = require('fs');

// Diretório temporário isolado para .env e sessions
const TMP = path.join(os.tmpdir(), `http-tick-test-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

// .env de teste mínimo
const TEST_ENV = path.join(TMP, '.env.test');
fs.writeFileSync(TEST_ENV, 'AB_SERVER_URL=https://test.local\nAB_PASSWORD=pw\nAB_BUDGET_ID=bid\nAB_ACCOUNTS=abc:Test\n');

const { startTestServer, req } = require('./_http-helpers.js');
const { _tickInProgress, _setTickInProgress } = require('../daemon/daemon.js');
const { createSession, makeSessionCookie } = require('../daemon/session.js');
const actual = require('../actual');
const { tryAcquireSdk } = require('../daemon/sdk-gate.js');

async function withActual(overrides, fn) {
  const previous = {};
  for (const [name, value] of Object.entries(overrides)) {
    previous[name] = actual[name];
    actual[name] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [name, value] of Object.entries(previous)) actual[name] = value;
  }
}

// ─── /api/download-budget: guard contra tick em andamento ────────────────────

test('POST /api/download-budget retorna 409 quando _tickInProgress=true', async () => {
  _setTickInProgress(true);
  const { port, stop } = await startTestServer();
  try {
    const token  = createSession();
    const cookie = makeSessionCookie(token);
    const r = await req(port, '/api/download-budget', {
      method: 'POST',
      headers: { cookie },
    });
    assert.equal(r.status, 409, `status inesperado: ${r.status}`);
    const body = JSON.parse(r.body);
    assert.equal(body.error, 'tick_in_progress');
    assert.ok(typeof body.message === 'string' && body.message.length > 0);
  } finally {
    _setTickInProgress(false);
    await stop();
  }
});

test('POST /api/download-budget libera o gate quando o reload falha', async () => {
  assert.equal(_tickInProgress(), false, 'flag deveria iniciar false');
  const events = [];
  await withActual({
    redownloadBudget: async () => {
      events.push('redownload');
      throw new Error('reload falhou');
    },
  }, async () => {
    const { port, stop } = await startTestServer();
    try {
      const token  = createSession();
      const cookie = makeSessionCookie(token);
      const r = await req(port, '/api/download-budget', {
        method: 'POST',
        headers: { cookie },
      });
      assert.equal(r.status, 500);
      assert.deepEqual(events, ['redownload']);
      const release = tryAcquireSdk();
      assert.equal(typeof release, 'function');
      release();
    } finally { await stop(); }
  });
});

// O probe do banco fica estubado: o que este teste mede é o flag de tick, e sem
// o stub o resultado passaria a depender de a máquina que roda a suíte ter um
// orçamento em `dataDir` — que a de dev não tem.
test('GET /api/health não é afetado pelo flag _tickInProgress', async () => {
  _setTickInProgress(true);
  const { port, stop } = await startTestServer();
  try {
    await withActual({ probeDb: () => true }, async () => {
      const r = await req(port, '/api/health');
      assert.equal(r.status, 200);
      const body = JSON.parse(r.body);
      assert.equal(body.ok, true);
      assert.equal(body.db, true);
    });
  } finally {
    _setTickInProgress(false);
    await stop();
  }
});
