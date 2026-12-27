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
    assert.equal(r.headers['cache-control'], 'no-store');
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

async function withOccurrenceBudget(run) {
  const Database = require('better-sqlite3');
  const config = require('../config/config.js');
  const sdk = require('../actual/sdk.js');
  const { invalidateBudgetDbPathCache } = require('../actual/db.js');
  const { scheduleOccurrencesStore: store } = require('../actual/schedule-occurrences.js');
  const dbPath = path.join(fs.mkdtempSync(path.join(TMP, 'budget-')), 'budget.sqlite');
  const db = new Database(dbPath);
  const previousPath = config.actualBudget.directDbPath;
  const linkPayment = sdk.linkSchedulePayment;
  let sdkCalls = 0;
  try {
    db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
    db.prepare("INSERT INTO accounts (id, name) VALUES ('conta', 'Conta')").run();
    db.prepare("INSERT INTO rules (id, conditions, actions) VALUES ('r', ?, '[]')").run(JSON.stringify([
      { field: 'account', op: 'is', value: 'conta' },
      { field: 'amount', op: 'is', value: -1000 },
      { field: 'date', op: 'isapprox', value: { frequency: 'monthly', interval: 1, start: '2026-01-15' } },
    ]));
    db.exec(`
      INSERT INTO schedules (id, rule, active, completed) VALUES ('resolved', 'r', 1, 0);
      INSERT INTO schedules_next_date (id, schedule_id, local_next_date, base_next_date)
        VALUES ('next', 'resolved', 20261115, 20261115);
      INSERT INTO schedules_json_paths (schedule_id, payee, account, amount, date)
        VALUES ('resolved', '$[0]', '$[0]', '$[1]', '$[2]');
      INSERT INTO transactions (id, acct, amount, date, schedule) VALUES
        ('tx', 'conta', -1000, 20261115, 'resolved'), ('other', 'conta', -1000, 20261115, NULL);
    `);
    config.actualBudget.directDbPath = dbPath;
    invalidateBudgetDbPathCache();
    sdk.linkSchedulePayment = async (transactionId, scheduleId) => {
      sdkCalls++;
      db.prepare('UPDATE transactions SET schedule = ? WHERE id = ?').run(scheduleId, transactionId);
      return { dryRun: false };
    };
    const skipNext = async () => { sdkCalls++; return { dryRun: false, nextDate: '2026-12-15' }; };
    const id = 'resolved';
    const date = '2026-11-15';
    store.recordBatch({ scheduleId: id, occurrences: [
      { date, status: 'paga', source: 'vinculo', transactionId: 'tx', additionalTransactionIds: ['extra'] },
      { date: '2026-10-15', status: 'pulada', source: 'pular' },
    ] });
    await withActual({ skipScheduleNextDate: skipNext }, () => withServer(port =>
      run({ port, id, date, db, store, sdkCalls: () => sdkCalls })));
  } finally {
    sdk.linkSchedulePayment = linkPayment;
    config.actualBudget.directDbPath = previousPath;
    invalidateBudgetDbPathCache();
    db.close();
  }
}

test('ações de uma aba desatualizada preservam a ocorrência resolvida', () =>
  withOccurrenceBudget(async ({ port, id, date, sdkCalls, store }) => {
    const before = store.read();
    const stamp = store.stamp();
    const skip = await post(port, '/api/schedule-skip', { id, date });
    assert.equal(skip.status, 409);
    assert.equal(JSON.parse(skip.body).code, 'alreadyResolved');
    const paid = action => post(port, '/api/schedule-occurrence', { id, date, ...action });
    assert.equal((await paid({ action: 'paid' })).status, 200);
    assert.equal((await paid({ action: 'link', transactionId: 'tx' })).status, 200);
    assert.equal((await paid({ action: 'link', transactionId: 'other' })).status, 409);
    assert.equal((await paid({ date: '2026-10-15', action: 'paid' })).status, 409);
    assert.equal((await post(port, '/api/schedule-skip', { id, date: '2026-10-15' })).status, 200);
    assert.equal(sdkCalls(), 0);
    assert.deepEqual(store.read(), before);
    assert.equal(store.stamp(), stamp);
  }));

test('pagamento atrasado vinculado só ao filho do split protege a ocorrência de ações antigas', () =>
  withOccurrenceBudget(async ({ port, id, date, db, store, sdkCalls }) => {
    const { fetchSchedulesPage } = require('../actual/agendamentos.js');
    db.exec(`
      UPDATE transactions SET isParent = 1, amount = -1500, date = 20261118, schedule = NULL WHERE id = 'tx';
      INSERT INTO transactions (id, acct, amount, date, isChild, parent_id, schedule) VALUES
        ('child', 'conta', -1000, 20261118, 1, 'tx', 'resolved'),
        ('sibling', 'conta', -500, 20261118, 1, 'tx', NULL);
    `);
    store.recordBatch({ scheduleId: id, occurrences: [{ date, status: 'pendente', source: 'inferida' }] });
    fetchSchedulesPage(db, new Date(2026, 10, 20, 12));
    const before = store.read();
    assert.deepEqual(before.schedules[id].occurrences[date],
      { status: 'paga', source: 'vinculo', transactionId: 'child' });
    const stamp = store.stamp();

    const link = await post(port, '/api/schedule-occurrence', { id, date, action: 'link', transactionId: 'other' });
    assert.equal(link.status, 409, link.body);
    assert.equal(JSON.parse(link.body).code, 'alreadyResolved');
    const skip = await post(port, '/api/schedule-skip', { id, date });
    assert.equal(skip.status, 409, skip.body);
    assert.equal(JSON.parse(skip.body).code, 'alreadyResolved');
    const paid = await post(port, '/api/schedule-occurrence', { id, date, action: 'paid' });
    assert.equal(paid.status, 200, paid.body);

    assert.equal(db.prepare("SELECT schedule FROM transactions WHERE id = 'other'").pluck().get(), null);
    assert.equal(sdkCalls(), 0);
    assert.deepEqual(store.read(), before);
    assert.equal(store.stamp(), stamp);
  }));

for (const [member, memberId] of [['irmão de ID menor', 'a-sibling'], ['pai', 'tx']]) {
  test(`ocorrência paga pelo filho continua protegida após vincular o ${member} do split`, () =>
    withOccurrenceBudget(async ({ port, id, date, db, store, sdkCalls }) => {
      db.exec(`
        UPDATE transactions SET isParent = 1, amount = -1500, schedule = NULL WHERE id = 'tx';
        INSERT INTO transactions (id, acct, amount, date, isChild, parent_id, schedule) VALUES
          ('child', 'conta', -1000, 20261115, 1, 'tx', 'resolved'),
          ('a-sibling', 'conta', -500, 20261115, 1, 'tx', NULL);
      `);
      store.recordBatch({ scheduleId: id, occurrences: [
        { date, status: 'paga', source: 'vinculo', transactionId: 'child' },
      ] });
      db.prepare('UPDATE transactions SET schedule = ? WHERE id = ?').run(id, memberId);
      const before = store.read();
      const stamp = store.stamp();
      const link = transactionId => post(port, '/api/schedule-occurrence', { id, date, action: 'link', transactionId });

      const conflict = await link('other');
      assert.equal(conflict.status, 409, conflict.body);
      assert.equal(JSON.parse(conflict.body).code, 'alreadyResolved');
      const skip = await post(port, '/api/schedule-skip', { id, date });
      assert.equal(skip.status, 409, skip.body);
      assert.equal(JSON.parse(skip.body).code, 'alreadyResolved');
      assert.equal((await link('child')).status, 200);
      assert.equal(db.prepare("SELECT schedule FROM transactions WHERE id = 'other'").pluck().get(), null);
      assert.equal(sdkCalls(), 0);
      assert.deepEqual(store.read(), before);
      assert.equal(store.stamp(), stamp);
    }));
}

for (const [loss, sql] of [
  ['desvinculado', "UPDATE transactions SET schedule = NULL WHERE id = 'tx'"],
  ['apagado', "UPDATE transactions SET tombstone = 1 WHERE id = 'tx'"],
]) {
  for (const action of ['skip', 'paid', 'other', 'same']) {
    test(`ocorrência com lançamento ${loss} aceita ${action} e persiste a resolução`, () =>
      withOccurrenceBudget(async ({ port, id, date, db, store, sdkCalls }) => {
        const { fetchSchedulesPage } = require('../actual/agendamentos.js');
        const occurrence = () => fetchSchedulesPage(db, new Date(2026, 10, 20, 12))
          .months[0].occurrences.find(item => item.id === id && item.date === date);
        db.exec(sql);
        assert.equal(occurrence()?.status, 'overdue');

        const transactionId = action === 'same' ? 'tx' : 'other';
        const link = () => post(port, '/api/schedule-occurrence', { id, date, action: 'link', transactionId });
        if (action === 'same' && loss === 'apagado') {
          assert.equal((await link()).status, 400);
          // Desfazer a exclusão no Actual recupera o lançamento, com a FK limpa.
          db.exec("UPDATE transactions SET tombstone = 0, schedule = NULL WHERE id = 'tx'");
        }
        const resolve = action === 'skip' ? () => post(port, '/api/schedule-skip', { id, date })
          : action === 'paid' ? () => post(port, '/api/schedule-occurrence', { id, date, action }) : link;
        const result = await resolve();
        assert.equal(result.status, 200, result.body);
        const expected = action === 'skip' ? { status: 'pulada', source: 'pular' }
          : action === 'paid' ? { status: 'paga', source: 'manual' }
            : { status: 'paga', source: 'vinculo', transactionId };
        const record = store.read().schedules[id].occurrences[date];
        assert.equal(record.status, expected.status);
        assert.equal(record.source, expected.source);
        assert.equal(record.transactionId, expected.transactionId);
        if (expected.transactionId) {
          assert.equal(db.prepare('SELECT schedule FROM transactions WHERE id = ?').pluck().get(transactionId), id);
          assert.equal(occurrence()?.status, 'paid');
        } else {
          assert.notEqual(occurrence()?.status, 'overdue');
        }
        const calls = sdkCalls();
        const stamp = store.stamp();
        assert.equal((await resolve()).status, 200);
        assert.equal(sdkCalls(), calls);
        assert.equal(store.stamp(), stamp);
      }));
  }
}

for (const action of ['skip', 'paid', 'other', 'same']) {
  test(`revínculo de outubro para novembro libera outubro para ${action}`, () =>
    withOccurrenceBudget(async ({ port, id, date, db, store, sdkCalls }) => {
      const { fetchSchedulesPage } = require('../actual/agendamentos.js');
      const oldDate = '2026-10-15';
      const postOccurrence = (due, body) => post(port, '/api/schedule-occurrence', { id, date: due, ...body });
      const link = (due, transactionId) => postOccurrence(due, { action: 'link', transactionId });
      const skip = due => post(port, '/api/schedule-skip', { id, date: due });
      const status = due => fetchSchedulesPage(db, new Date(`${due.slice(0, 7)}-20T12:00:00`))
        .months[0].occurrences.find(item => item.id === id && item.date === due)?.status;
      store.recordBatch({ scheduleId: id, occurrences: [
        { date: oldDate, status: 'pendente', source: 'inferida' },
        { date, status: 'pendente', source: 'inferida' },
      ] });
      const unlink = () => db.exec("UPDATE transactions SET schedule = NULL WHERE id = 'tx'");
      unlink();
      assert.equal((await link(oldDate, 'tx')).status, 200);
      assert.deepEqual([status(oldDate), status(date)], ['paid', 'overdue']);
      unlink();
      assert.equal((await link(date, 'tx')).status, 200);
      assert.deepEqual([status(oldDate), status(date)], ['overdue', 'paid']);

      const stamp = store.stamp();
      assert.equal((await skip(date)).status, 409);
      assert.equal((await link(date, 'other')).status, 409);
      assert.equal((await postOccurrence(date, { action: 'paid' })).status, 200);
      assert.equal((await link(date, 'tx')).status, 200);
      assert.equal(sdkCalls(), 2);
      assert.equal(store.stamp(), stamp);

      if (action === 'same') unlink();
      const resolve = action === 'skip' ? () => skip(oldDate)
        : action === 'paid' ? () => postOccurrence(oldDate, { action: 'paid' })
          : () => link(oldDate, action === 'same' ? 'tx' : 'other');
      const result = await resolve();
      assert.equal(result.status, 200, result.body);
      const record = store.read().schedules[id].occurrences[oldDate];
      assert.equal(record.source, { skip: 'pular', paid: 'manual', other: 'vinculo', same: 'vinculo' }[action]);
      const resolvedStamp = store.stamp();
      const calls = sdkCalls();
      assert.equal((await resolve()).status, 200);
      assert.equal(store.stamp(), resolvedStamp);
      assert.equal(sdkCalls(), calls);
      assert.notEqual(status(oldDate), 'overdue');
    }));
}

test('registro duplicado antigo só protege a data escolhida pelo pareamento', () =>
  withOccurrenceBudget(async ({ port, id, date, db, store, sdkCalls }) => {
    const { fetchSchedulesPage } = require('../actual/agendamentos.js');
    const oldDate = '2026-10-15';
    store.recordBatch({ scheduleId: id, occurrences: [
      { date: oldDate, status: 'paga', source: 'vinculo', transactionId: 'tx' },
    ] });
    const status = (due, month) => fetchSchedulesPage(db, new Date(2026, month, 20, 12))
      .months[0].occurrences.find(item => item.id === id && item.date === due)?.status;
    assert.equal(status(oldDate, 9), 'paid');
    assert.equal(status(date, 10), 'overdue');
    assert.equal((await post(port, '/api/schedule-skip', { id, date: oldDate })).status, 409);
    const paid = () => post(port, '/api/schedule-occurrence', { id, date, action: 'paid' });
    assert.equal((await paid()).status, 200);
    assert.deepEqual(store.read().schedules[id].occurrences[date], { status: 'paga', source: 'manual' });
    const stamp = store.stamp();
    assert.equal((await paid()).status, 200);
    assert.equal(store.stamp(), stamp);
    assert.equal(sdkCalls(), 0);
  }));

test('vínculo adicional vivo mantém o pareamento, o 409 e a repetição idempotente', () =>
  withOccurrenceBudget(async ({ port, id, date, db, store, sdkCalls }) => {
    const { fetchSchedulesPage } = require('../actual/agendamentos.js');
    db.exec(`
      UPDATE transactions SET schedule = NULL WHERE id = 'tx';
      INSERT INTO transactions (id, acct, amount, date, schedule)
        VALUES ('extra', 'conta', -1000, 20261215, 'resolved');
    `);
    const postOccurrence = action => post(port, '/api/schedule-occurrence', { id, date, ...action });
    const stamp = store.stamp();
    assert.equal((await post(port, '/api/schedule-skip', { id, date })).status, 409);
    assert.equal((await postOccurrence({ action: 'link', transactionId: 'other' })).status, 409);
    assert.equal((await postOccurrence({ action: 'link', transactionId: 'tx' })).status, 409);
    assert.equal((await postOccurrence({ action: 'link', transactionId: 'extra' })).status, 200);
    assert.equal(sdkCalls(), 0);
    assert.equal(store.stamp(), stamp);
    const page = fetchSchedulesPage(db, new Date(2026, 10, 20, 12));
    const occurrence = page.months[0].occurrences.find(item => item.id === id && item.date === date);
    assert.equal(occurrence?.status, 'paid');
    assert.equal(page.items.find(item => item.id === id).next.dueDate, '2026-12-15');
  }));
