'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const TMP = path.join(os.tmpdir(), `daemon-http-schedule-occurrence-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { startTestServer, req } = require('./_http-helpers.js');
const { createSession, makeSessionCookie } = require('../daemon/session.js');
const actual = require('../actual');

async function withActual(overrides, fn) {
  const previous = {};
  for (const [name, value] of Object.entries(overrides)) { previous[name] = actual[name]; actual[name] = value; }
  try { return await fn(); } finally {
    for (const [name, value] of Object.entries(previous)) actual[name] = value;
  }
}

function post(port, route, body, { authed = true } = {}) {
  /** @type {Record<string, string>} */
  const headers = { 'content-type': 'application/json' };
  if (authed) headers.cookie = makeSessionCookie(createSession());
  return req(port, route, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
}

async function withServer(fn) {
  const { port, stop } = await startTestServer();
  try { await fn(port); } finally { await stop(); }
}

test('POST /api/schedule-occurrence sem sessão é 401 e não grava', async () => {
  let called = 0;
  await withActual({ markScheduleOccurrencePaid: () => { called++; return {}; } }, () => withServer(async port => {
    const r = await post(port, '/api/schedule-occurrence', { id: 's1', date: '2026-11-15', action: 'paid' }, { authed: false });
    assert.equal(r.status, 401);
    assert.equal(called, 0);
  }));
});

test('POST /api/schedule-occurrence recusa corpo sem data ou sem ação', async () => {
  let called = 0;
  await withActual({ markScheduleOccurrencePaid: () => { called++; return {}; } }, () => withServer(async port => {
    for (const body of [{}, { id: 's1', date: '15/11/2026', action: 'paid' }, { id: 's1', date: '2026-11-15' },
      { id: 's1', date: '2026-11-15', action: 'talvez' }, { id: 's1', date: '2026-11-15', action: 'link' }]) {
      const r = await post(port, '/api/schedule-occurrence', body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(JSON.parse(r.body).ok, false);
    }
    assert.equal(called, 0);
  }));
});

test('POST /api/schedule-occurrence: "Já paga" e "Vincular pagamento" chamam o serviço', async () => {
  const calls = [];
  await withActual({
    markScheduleOccurrencePaid: (id, date) => { calls.push(['paid', id, date]); return { date, status: 'paga' }; },
    linkScheduleOccurrence: async (id, date, transactionId) => {
      calls.push(['link', id, date, transactionId]); return { date, status: 'paga', transactionId };
    },
  }, () => withServer(async port => {
    const paid = await post(port, '/api/schedule-occurrence', { id: 's1', date: '2026-11-15', action: 'paid' });
    assert.equal(paid.status, 200);
    assert.deepEqual(JSON.parse(paid.body), { ok: true, date: '2026-11-15', status: 'paga' });
    const link = await post(port, '/api/schedule-occurrence',
      { id: 's1', date: '2026-11-15', action: 'link', transactionId: 'tx1' });
    assert.equal(link.status, 200);
    assert.deepEqual(calls, [['paid', 's1', '2026-11-15'], ['link', 's1', '2026-11-15', 'tx1']]);
  }));
});

test('POST /api/schedule-occurrence: data que não é ocorrência é 409 localizado', async () => {
  const error = Object.assign(new Error('não é ocorrência'), { code: 'SCHEDULE_DATE_MISMATCH' });
  await withActual({ markScheduleOccurrencePaid: () => { throw error; } }, () => withServer(async port => {
    const r = await post(port, '/api/schedule-occurrence', { id: 's1', date: '2026-11-15', action: 'paid' });
    assert.equal(r.status, 409);
    assert.equal(JSON.parse(r.body).code, 'dateMismatch');
  }));
});

test('GET /api/schedule-payment-candidates devolve os lançamentos próximos', async () => {
  await withActual({
    fetchSchedulePaymentCandidates: (_id, _date) => [{ id: 'tx1', date: '2026-11-16', amount: -68000, payee: 'Condomínio', currency: 'USD' }],
  }, () => withServer(async port => {
    const headers = { cookie: makeSessionCookie(createSession()) };
    const r = await req(port, '/api/schedule-payment-candidates?id=s1&date=2026-11-15', { headers });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body).candidates,
      [{ id: 'tx1', date: '2026-11-16', amount: -68000, payee: 'Condomínio', currency: 'USD' }]);
  }));
});

test('GET /api/schedule-divergences exige sessão e publica a lista da saúde', async () => {
  await withActual({
    fetchOpenScheduleDivergences: () => [{ id: 's1', name: 'Condomínio', dates: ['2026-11-15'] }],
  }, () => withServer(async port => {
    const unauthenticated = await req(port, '/api/schedule-divergences');
    assert.equal(unauthenticated.status, 401);
    const headers = { cookie: makeSessionCookie(createSession()) };
    const r = await req(port, '/api/schedule-divergences', { headers });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true,
      divergences: [{ id: 's1', name: 'Condomínio', dates: ['2026-11-15'] }] });
  }));
});
