'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const os       = require('os');
const path     = require('path');
const fs       = require('fs');

const TMP = path.join(os.tmpdir(), `daemon-http-schedule-pay-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { startTestServer, req } = require('./_http-helpers.js');
const { createSession, makeSessionCookie } = require('../daemon/session.js');
const actual = require('../actual');
const sdk = require('../actual/sdk.js');
const { tryAcquireSdk } = require('../daemon/sdk-gate.js');

const PAID = { dryRun: false, transactionId: 't1', date: '2026-11-02', dueDate: '2026-11-05',
  nextDate: '2026-12-05', completed: false };
const PREVIEW = { name: 'Aluguel', amount: -150000, estimated: false, accountName: 'Conta Exemplo',
  today: '2026-11-02', dueDate: '2026-11-05' };

async function withActual(overrides, fn) {
  const previous = {};
  for (const [name, value] of Object.entries(overrides)) {
    previous[name] = actual[name];
    actual[name] = value;
  }
  try { return await fn(); } finally {
    for (const [name, value] of Object.entries(previous)) actual[name] = value;
  }
}

async function withServer(fn) {
  const { port, stop } = await startTestServer();
  try { await fn(port); } finally { await stop(); }
}

/** @param {number} port @param {{method?: string, body?: object, query?: string,
 *   authed?: boolean, headers?: Record<string, string>}} [options] */
function call(port, { method = 'POST', body, query = '', authed = true, headers = {} } = {}) {
  /** @type {Record<string, string>} */
  const h = { 'content-type': 'application/json', ...headers };
  if (authed) h.cookie = makeSessionCookie(createSession());
  return req(port, '/api/schedule-pay' + query, {
    method, headers: h, ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

const BODY = { id: 's1', date: '2026-11-05' };
const QUERY = '?id=s1&date=2026-11-05';

function recorder(result = PAID) {
  const calls = [];
  return { calls, pay: async (id, date) => { calls.push([id, date]); return result; } };
}

test('schedule-pay sem sessão é 401 e de outro site é 403, sem lançar', async () => {
  const { calls, pay } = recorder();
  await withActual({ payScheduleOccurrence: pay, previewSchedulePay: pay },
    () => withServer(async port => {
      assert.equal((await call(port, { body: BODY, authed: false })).status, 401);
      assert.equal((await call(port, { method: 'GET', query: QUERY, authed: false })).status, 401);
      const cross = await call(port, { body: BODY, headers: { 'sec-fetch-site': 'cross-site' } });
      assert.equal(cross.status, 403);
      assert.equal(calls.length, 0);
    }));
});

test('schedule-pay recusa corpo e consulta inválidos', async () => {
  const { calls, pay } = recorder();
  await withActual({ payScheduleOccurrence: pay, previewSchedulePay: pay },
    () => withServer(async port => {
      for (const body of [{ id: 's1' }, { date: '2026-11-05' }, { id: '', date: '2026-11-05' },
        { id: 's1', date: '05/11/2026' }, { ...BODY, amount: 1 }]) {
        assert.equal((await call(port, { body })).status, 400, JSON.stringify(body));
      }
      assert.equal((await call(port, { method: 'GET', query: '?id=s1' })).status, 400);
      assert.equal(calls.length, 0);
    }));
});

test('GET devolve a prévia e POST o que foi lançado', async () => {
  const { calls, pay } = recorder();
  await withActual({ previewSchedulePay: async () => PREVIEW, payScheduleOccurrence: pay },
    () => withServer(async port => {
      const preview = await call(port, { method: 'GET', query: QUERY });
      assert.deepEqual(JSON.parse(preview.body), { ok: true, ...PREVIEW });
      const paid = await call(port, { body: BODY });
      assert.equal(paid.status, 200);
      const { dryRun: _dryRun, ...expected } = PAID;
      assert.deepEqual(JSON.parse(paid.body), { ok: true, ...expected });
      assert.deepEqual(calls, [['s1', '2026-11-05']]);
    }));
});

test('simulação não é sucesso: 409 dizendo que nada foi lançado', async () => {
  await withActual({ payScheduleOccurrence: async () => ({ dryRun: true }) },
    () => withServer(async port => {
      const r = await call(port, { body: BODY });
      assert.equal(r.status, 409);
      assert.equal(JSON.parse(r.body).code, 'dryRun');
    }));
});

test('o wrapper do SDK em simulação não carrega nem lança', async () => {
  sdk.configure({ dryRun: true });
  try { assert.deepEqual(await sdk.payScheduleOccurrence('s1', '2026-11-05'), { dryRun: true }); }
  finally { sdk.configure(); }
});

test('cada recusa do serviço vira status e mensagem próprios; o resto é 500 sem detalhe',
  async () => {
    for (const [code, status, key] of /** @type {Array<[string, number, string]>} */ ([
      ['SCHEDULE_NOT_FOUND', 404, 'notFound'], ['SCHEDULE_COMPLETED', 409, 'completed'],
      ['SCHEDULE_DATE_MISMATCH', 409, 'dateMismatch'], ['SCHEDULE_NO_ACCOUNT', 409, 'noAccount'],
      ['SCHEDULE_ACCOUNT_CLOSED', 409, 'accountClosed'],
      ['SCHEDULE_ALREADY_PAID', 409, 'alreadyPaid'], ['SCHEDULE_SYNC_FAILED', 503, 'syncFailed'],
      ['SCHEDULE_UNCONFIRMED', 502, 'unconfirmed'],
      ['OUTRO', 500, 'failed'],
    ])) {
      const fail = async () => { throw Object.assign(new Error('interno'), { code }); };
      await withActual({ payScheduleOccurrence: fail }, () => withServer(async port => {
        const r = await call(port, { body: BODY });
        const body = JSON.parse(r.body);
        assert.equal(r.status, status, code);
        assert.equal(body.code, key);
        assert.ok(body.error && !body.error.includes('interno') && !body.error.includes('http.'));
      }));
    }
  });

test('com outra escrita em andamento responde 409 sem lançar', async () => {
  const { calls, pay } = recorder();
  const release = tryAcquireSdk();
  try {
    await withActual({ payScheduleOccurrence: pay }, () => withServer(async port => {
      assert.equal((await call(port, { body: BODY })).status, 409);
      assert.equal(calls.length, 0);
    }));
  } finally { release(); }
});

test('na demonstração segue a regra do Pular: a escrita local é permitida', async () => {
  const { calls, pay } = recorder();
  process.env.ACTUALPLUS_DEMO = '1';
  try {
    await withActual({ payScheduleOccurrence: pay }, () => withServer(async port => {
      assert.equal((await call(port, { body: BODY })).status, 200);
      assert.equal(calls.length, 1);
    }));
  } finally { delete process.env.ACTUALPLUS_DEMO; }
});
