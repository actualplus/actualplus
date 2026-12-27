'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const os       = require('os');
const path     = require('path');
const fs       = require('fs');

const TMP = path.join(os.tmpdir(), `daemon-http-schedule-skip-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { startTestServer, req } = require('./_http-helpers.js');
const { createSession, makeSessionCookie } = require('../daemon/session.js');
const actual = require('../actual');
const { tryAcquireSdk } = require('../daemon/sdk-gate.js');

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

function recorder(result = { dryRun: false, previousDate: '2026-11-05', nextDate: '2026-12-05' }) {
  const calls = [];
  return { calls, skip: async (id, date) => { calls.push([id, date]); return result; } };
}

function post(port, body, { authed = true, headers = {} } = {}) {
  /** @type {Record<string, string>} */
  const h = { 'content-type': 'application/json', ...headers };
  if (authed) h.cookie = makeSessionCookie(createSession());
  return req(port, '/api/schedule-skip', {
    method: 'POST', headers: h, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function withServer(fn) {
  const { port, stop } = await startTestServer();
  try { await fn(port); } finally { await stop(); }
}

test('POST /api/schedule-skip sem sessão é 401 e não grava', async () => {
  const { calls, skip } = recorder();
  await withActual({ skipScheduleNextDate: skip }, () => withServer(async port => {
    const r = await post(port, { id: 's1', date: '2026-11-05' }, { authed: false });
    assert.equal(r.status, 401);
    assert.equal(calls.length, 0);
  }));
});

test('POST /api/schedule-skip recusa origem de outro site (CSRF)', async () => {
  const { calls, skip } = recorder();
  await withActual({ skipScheduleNextDate: skip }, () => withServer(async port => {
    const r = await post(port, { id: 's1', date: '2026-11-05' }, { headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(r.status, 403);
    assert.equal(calls.length, 0);
  }));
});

test('POST /api/schedule-skip recusa id ausente, vazio, não-string, campo extra ou JSON inválido', async () => {
  const { calls, skip } = recorder();
  await withActual({ skipScheduleNextDate: skip }, () => withServer(async port => {
    for (const body of [{}, { id: 's1' }, { date: '2026-11-05' }, { id: '', date: '2026-11-05' }, { id: 42, date: '2026-11-05' },
    { id: 's1', date: '05/11/2026' }, { id: 's1', date: 20261105 }, { id: 's1', date: '2026-11-05', extra: 1 },
    { id: 'x'.repeat(200), date: '2026-11-05' }, 'não é json']) {
      const r = await post(port, body);
      assert.equal(r.status, 400, `corpo ${JSON.stringify(body)}`);
      assert.equal(JSON.parse(r.body).ok, false);
    }
    assert.equal(calls.length, 0);
  }));
});

test('POST /api/schedule-skip pula e devolve as datas', async () => {
  const { calls, skip } = recorder();
  await withActual({ skipScheduleNextDate: skip }, () => withServer(async port => {
    const r = await post(port, { id: 'skip-success', date: '2026-11-05' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, previousDate: '2026-11-05', nextDate: '2026-12-05' });
    assert.deepEqual(calls, [['skip-success', '2026-11-05']], 'a data exibida segue para a revalidação');
  }));
});

test('POST /api/schedule-skip: sem próxima data, concluído e inexistente têm código e status próprios', async () => {
  const cases = [
    ['SCHEDULE_NO_NEXT_DATE', 409, 'noNextDate'],
    ['SCHEDULE_COMPLETED', 409, 'completed'],
    ['SCHEDULE_NOT_FOUND', 404, 'notFound'],
    ['SCHEDULE_DATE_MISMATCH', 409, 'dateMismatch'],
  ];
  for (const [errCode, status, code] of /** @type {Array<[string, number, string]>} */ (cases)) {
    await withActual({ skipScheduleNextDate: async () => { throw Object.assign(new Error('x'), { code: errCode }); } },
      () => withServer(async port => {
        const r = await post(port, { id: 's1', date: '2026-11-05' });
        assert.equal(r.status, status, errCode);
        const data = JSON.parse(r.body);
        assert.equal(data.ok, false);
        assert.equal(data.code, code);
        assert.ok(typeof data.error === 'string' && !data.error.startsWith('dashboard:'), 'mensagem localizada');
      }));
  }
});

test('POST /api/schedule-skip: erro do SDK é 500 genérico', async () => {
  await withActual({ skipScheduleNextDate: async () => { throw new Error('detalhe interno do SDK'); } },
    () => withServer(async port => {
      const r = await post(port, { id: 's1', date: '2026-11-05' });
      assert.equal(r.status, 500);
      assert.doesNotMatch(r.body, /detalhe interno/);
    }));
});

test('POST /api/schedule-skip com o SDK ocupado é 409 e não grava; o gate não fica preso', async () => {
  const { calls, skip } = recorder();
  await withActual({ skipScheduleNextDate: skip }, () => withServer(async port => {
    const release = tryAcquireSdk();
    assert.ok(release);
    try {
      const r = await post(port, { id: 'skip-gate', date: '2026-11-05' });
      assert.equal(r.status, 409);
      assert.equal(calls.length, 0);
    } finally { release(); }
    assert.equal((await post(port, { id: 'skip-gate', date: '2026-11-05' })).status, 200);
  }));
});

test('POST /api/schedule-skip: data divergente do next_date é 409 localizado (pt-BR e en)', async () => {
  const divergent = async () => { throw Object.assign(new Error('x'), { code: 'SCHEDULE_DATE_MISMATCH' }); };
  await withActual({ skipScheduleNextDate: divergent }, () => withServer(async port => {
    const messages = {};
    for (const lang of ['pt-BR', 'en']) {
      const r = await post(port, { id: 's1', date: '2026-12-05' }, { headers: { 'accept-language': lang } });
      assert.equal(r.status, 409);
      const data = JSON.parse(r.body);
      assert.equal(data.code, 'dateMismatch');
      messages[lang] = data.error;
    }
    assert.notEqual(messages['pt-BR'], messages.en);
    assert.match(messages['pt-BR'], /próxima/i);
    assert.match(messages.en, /next/i);
  }));
});

test('POST /api/schedule-skip: pulo aplicado com sync pendente é 200 com syncPending', async () => {
  const { skip } = recorder({ dryRun: false, previousDate: '2026-11-05', nextDate: '2026-12-05', syncPending: true });
  await withActual({ skipScheduleNextDate: skip }, () => withServer(async port => {
    const r = await post(port, { id: 's1', date: '2026-11-05' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, previousDate: '2026-11-05', nextDate: '2026-12-05', syncPending: true });
  }));
});
