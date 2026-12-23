'use strict';
// Transferência vinculada a um agendamento: o Actual copia a FK para a outra
// perna, e as duas são UM pagamento. Contra o schema real, com dados sintéticos.
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const { fetchSchedulesPage } = require('../actual/agendamentos.js');
const { fetchScheduleHistory } = require('../actual/schedule-history.js');
const { fetchTodaySchedules, fetchKnownCashEvents, fetchAccountCashEvents, _fetchLinkedTransactions } =
  require('../actual/cash-events.js');
const { coverageBySchedule, deriveOccurrences, scheduleOccurrencesStore: store } =
  require('../actual/schedule-occurrences.js');

const SCHEMA = fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8');

function budget(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(SCHEMA);
  db.exec(`
    INSERT INTO accounts (id, name, offbudget, closed) VALUES ('conta', 'Conta Exemplo', 0, 0),
      ('reserva', 'Reserva Exemplo', 1, 0), ('dolar', 'Reserva (USD)', 1, 0);
    INSERT INTO payees (id, name, transfer_acct) VALUES ('para-reserva', '', 'reserva');
    INSERT INTO payee_mapping VALUES ('para-reserva', 'para-reserva');
  `);
  return db;
}

/** @param {any} db @param {string} id @param {number} next
 * @param {{frequency?: string, amount?: number, account?: string, start?: string}} [options] */
function schedule(db, id, next, options = {}) {
  const { frequency = 'monthly', amount = -10000, account = 'conta',
    start = '2026-01-10' } = options;
  const date = { frequency, interval: 1, start, patterns: [], endMode: 'never' };
  const conditions = [
    { field: 'account', op: 'is', value: account },
    { field: 'amount', op: 'is', value: amount },
    { field: 'date', op: 'isapprox', value: date },
    { field: 'payee', op: 'is', value: 'para-reserva' },
  ];
  db.prepare('INSERT INTO rules (id, conditions, actions) VALUES (?, ?, ?)')
    .run(`r_${id}`, JSON.stringify(conditions), '[]');
  db.prepare('INSERT INTO schedules (id, rule, completed, name) VALUES (?, ?, 0, ?)')
    .run(id, `r_${id}`, id);
  db.prepare(`INSERT INTO schedules_next_date (id, schedule_id, local_next_date, local_next_date_ts,
    base_next_date, base_next_date_ts) VALUES (?, ?, ?, 0, ?, 0)`).run(`n_${id}`, id, next, next);
  db.prepare('INSERT INTO schedules_json_paths VALUES (?, ?, ?, ?, ?)')
    .run(id, '$[3]', '$[0]', '$[1]', '$[2]');
}

function txn(db, id, scheduleId, date, extra = {}) {
  const row = { amount: -10000, acct: 'conta', isParent: 0, parent: null, peer: null, ...extra };
  db.prepare(`INSERT INTO transactions (id, acct, amount, date, schedule, isParent, isChild,
    parent_id, transferred_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, row.acct, row.amount,
    date, scheduleId, row.isParent, row.parent ? 1 : 0, row.parent, row.peer);
}

/** As duas pernas de uma transferência, ambas vinculadas salvo `linked`. */
function transfer(db, id, scheduleId, date, { amount = -10000, peerAmount = -amount,
  account = 'conta', peerAccount = 'reserva', linked = 'both' } = {}) {
  txn(db, `${id}-saida`, linked === 'peer' ? null : scheduleId, date,
    { amount, acct: account, peer: `${id}-entrada` });
  txn(db, `${id}-entrada`, linked === 'own' ? null : scheduleId, date,
    { amount: peerAmount, acct: peerAccount, peer: `${id}-saida` });
}

const NOW = new Date(2026, 0, 11, 12);
const item = (db, id, now = NOW) => fetchSchedulesPage(db, now).items.find(row => row.id === id);
const history = (db, id, now = NOW) =>
  fetchScheduleHistory({ from: '2026-01-10', to: '2026-03-31' }, db, now)
    .find(row => row.scheduleId === id);
const paid = row => row.occurrences.filter(o => o.status === 'paga')
  .map(o => [o.dueDate, o.paidAmount, o.transactions.map(x => x.id)]);

test('diário: transferência paga só num dia não quita o dia seguinte', t => {
  const db = budget(t);
  schedule(db, 'diario', 20260111, { frequency: 'daily' });
  transfer(db, 'd', 'diario', 20260110);
  assert.deepEqual(item(db, 'diario').detail.payments, [{ date: '2026-01-10', amount: -10000 }]);
  assert.deepEqual(paid(history(db, 'diario')), [['2026-01-10', -10000, ['d-saida']]]);
  const [today] = fetchTodaySchedules(db, NOW);
  assert.equal(today.paid, false);
});

test('mensal: duas transferências não bastam para o aviso de valor desatualizado', t => {
  const db = budget(t);
  schedule(db, 'mensal', 20260310);
  transfer(db, 'jan', 'mensal', 20260110, { amount: -12000 });
  transfer(db, 'fev', 'mensal', 20260210, { amount: -12000 });
  const { detail } = item(db, 'mensal', new Date(2026, 1, 11, 12));
  assert.deepEqual(detail.payments.map(p => [p.date, p.amount]),
    [['2026-02-10', -12000], ['2026-01-10', -12000]]);
  assert.equal(detail.stale, null);
});

test('par com uma perna sem vínculo: a perna vinculada vale', t => {
  const db = budget(t);
  schedule(db, 'so-conta', 20260210);
  schedule(db, 'so-outra', 20260210);
  transfer(db, 'a', 'so-conta', 20260110, { linked: 'own' });
  transfer(db, 'b', 'so-outra', 20260110, { linked: 'peer' });
  assert.deepEqual(paid(history(db, 'so-conta')), [['2026-01-10', -10000, ['a-saida']]]);
  assert.deepEqual(paid(history(db, 'so-outra')), [['2026-01-10', 10000, ['b-entrada']]]);
});

test('BRL e USD: fica a perna da conta do agendamento, com sinal e moeda dela', t => {
  const db = budget(t);
  schedule(db, 'cambio', 20260210, { account: 'dolar', amount: -2000 });
  transfer(db, 'c', 'cambio', 20260110,
    { account: 'dolar', amount: -2000, peerAccount: 'conta', peerAmount: 11000 });
  const row = history(db, 'cambio');
  assert.deepEqual(paid(row), [['2026-01-10', -2000, ['c-saida']]]);
  assert.equal(row.occurrences[0].currency, 'USD');
  assert.deepEqual(item(db, 'cambio').detail.payments, [{ date: '2026-01-10', amount: -2000 }]);
});

test('agendamento na conta de destino fica com a entrada', t => {
  const db = budget(t);
  schedule(db, 'destino', 20260210, { account: 'reserva', amount: 10000 });
  transfer(db, 'e', 'destino', 20260110);
  assert.deepEqual(paid(history(db, 'destino')), [['2026-01-10', 10000, ['e-entrada']]]);
});

for (const [nome, childSchedule] of [['no pai e no filho', true], ['só no pai', false]]) {
  test(`split com transferência, vínculo ${nome}: um pagamento, com o total do pai`, t => {
    const db = budget(t);
    const id = childSchedule ? 'split-filho' : 'split-pai';
    schedule(db, id, 20260210, { amount: -15000 });
    txn(db, `${id}-p`, id, 20260110, { amount: -15000, isParent: 1 });
    txn(db, `${id}-c1`, childSchedule ? id : null, 20260110,
      { amount: -10000, parent: `${id}-p`, peer: `${id}-out` });
    txn(db, `${id}-c2`, null, 20260110, { amount: -5000, parent: `${id}-p` });
    txn(db, `${id}-out`, id, 20260110,
      { amount: 10000, acct: 'reserva', peer: `${id}-c1` });
    assert.deepEqual(paid(history(db, id)), [['2026-01-10', -15000, [`${id}-p`]]]);
    assert.deepEqual(history(db, id).unassignedTransactionIds, []);
    assert.deepEqual(item(db, id).detail.payments, [{ date: '2026-01-10', amount: -15000 }]);
  });
}

test('registro antigo com o ID da outra perna continua válido', t => {
  const db = budget(t);
  schedule(db, 'antigo', 20260410);
  transfer(db, 'f', 'antigo', 20260213);
  store.record({ scheduleId: 'antigo', date: '2026-02-10', status: 'paga', source: 'vinculo',
    transactionId: 'f-entrada' });
  const now = new Date(2026, 2, 1, 12);
  assert.deepEqual(paid(history(db, 'antigo', now)), [['2026-02-10', -10000, ['f-saida']]]);
  assert.deepEqual(item(db, 'antigo', now).detail.payments,
    [{ date: '2026-02-13', amount: -10000 }]);
});

test('o lançamento da outra perna também leva o vencimento atribuído', () => {
  const derived = deriveOccurrences({ dates: [20260110], nextDateInt: 20260210,
    linked: [{ id: 'saida', date: 20260110, aliasIds: ['entrada'] }] });
  assert.equal(derived.paymentDueDates.get('entrada'), 20260110);
});

const coverage = db => coverageBySchedule(_fetchLinkedTransactions(db,
  db.prepare('SELECT id FROM schedules').all().map(row => row.id)));
const covered = (db, id) => (coverage(db).get(id) ?? [])
  .map(p => [p.id, p.amount]).sort(([a], [b]) => String(a).localeCompare(String(b)));

for (const parentLinked of [true, false]) {
  const nome = parentLinked ? 'com' : 'sem';

  test(`${nome} vínculo no pai: quem tem as duas pernas continua pago`, t => {
    const db = budget(t);
    schedule(db, 'a1', 20260210, { amount: -15000 });
    schedule(db, 'a2', 20260210);
    txn(db, 'p', parentLinked ? 'a1' : null, 20260110, { amount: -15000, isParent: 1 });
    txn(db, 'c', 'a2', 20260110, { parent: 'p', peer: 'out' });
    txn(db, 'out', 'a2', 20260110, { amount: 10000, acct: 'reserva', peer: 'c' });
    const [kept, amount] = parentLinked ? ['out', 10000] : ['c', -10000];
    assert.deepEqual(covered(db, 'a2'), [[kept, amount]]);
    assert.deepEqual(item(db, 'a2').detail.payments, [{ date: '2026-01-10', amount }]);
    assert.deepEqual(paid(history(db, 'a2')), [['2026-01-10', amount, [kept]]]);
    assert.deepEqual(history(db, 'a2').unassignedTransactionIds, []);
  });

  /** Split de saída com duas transferências para a conta do agendamento. */
  const twoEntries = (t, second, options) => {
    const db = budget(t);
    schedule(db, 'entradas', 20260111, { account: 'reserva', amount: 10000, ...options });
    txn(db, 'p', parentLinked ? 'entradas' : null, 20260110,
      { amount: -10000 - second, isParent: 1 });
    for (const [n, amount] of [[1, 10000], [2, second]]) {
      txn(db, `c${n}`, 'entradas', 20260110, { amount: -amount, parent: 'p', peer: `in${n}` });
      txn(db, `in${n}`, 'entradas', 20260110, { amount, acct: 'reserva', peer: `c${n}` });
    }
    return db;
  };

  test(`${nome} vínculo no pai: duas entradas do split são dois pagamentos`, t => {
    const db = twoEntries(t, 5000);
    assert.deepEqual(covered(db, 'entradas'), [['in1', 10000], ['in2', 5000]]);
    assert.deepEqual(item(db, 'entradas').detail.payments.map(p => p.amount).sort(),
      [10000, 5000]);
    const row = history(db, 'entradas');
    // Um vencimento mensal leva um pagamento; o outro continua visível.
    assert.deepEqual(paid(row), [['2026-01-10', 10000, ['in1']]]);
    assert.deepEqual(row.unassignedTransactionIds, ['in2']);
  });

  test(`${nome} vínculo no pai: duas entradas iguais quitam dois dias`, t => {
    const db = twoEntries(t, 10000, { frequency: 'daily' });
    assert.deepEqual(paid(history(db, 'entradas')),
      [['2026-01-10', 10000, ['in1']], ['2026-01-11', 10000, ['in2']]]);
  });

  test(`${nome} vínculo no pai: agendamento na origem vê o split inteiro uma vez`, t => {
    const db = budget(t);
    schedule(db, 'origem', 20260210, { amount: -15000 });
    txn(db, 'p', parentLinked ? 'origem' : null, 20260110, { amount: -15000, isParent: 1 });
    for (const [n, amount] of [[1, 10000], [2, 5000]]) {
      txn(db, `c${n}`, 'origem', 20260110, { amount: -amount, parent: 'p', peer: `in${n}` });
      txn(db, `in${n}`, 'origem', 20260110, { amount, acct: 'reserva', peer: `c${n}` });
    }
    const ids = parentLinked ? ['p'] : ['c1', 'c2'];
    assert.deepEqual(paid(history(db, 'origem')), [['2026-01-10', -15000, ids]]);
    assert.deepEqual(history(db, 'origem').unassignedTransactionIds, []);
    assert.deepEqual(item(db, 'origem').detail.payments.length, 1);
  });
}

test('agendamento sem conta: o split fica inteiro, sem repetir as entradas', t => {
  const db = budget(t);
  schedule(db, 'sem-conta', 20260210, { account: null });
  txn(db, 'p', 'sem-conta', 20260110, { amount: -15000, isParent: 1 });
  txn(db, 'c1', null, 20260110, { parent: 'p', peer: 'a-in' });
  txn(db, 'a-in', 'sem-conta', 20260110, { amount: 10000, acct: 'reserva', peer: 'c1' });
  assert.deepEqual(covered(db, 'sem-conta'), [['p', -15000]]);
});

test('registro antigo com o ID de um filho quita com a entrada dele', () => {
  const linked = coverageBySchedule(new Map([['a', [
    { id: 'c1', date: 20260110, isChild: true, parentId: 'p', accountId: 'x', peerId: 'in1' },
    { id: 'c2', date: 20260110, isChild: true, parentId: 'p', accountId: 'x', peerId: 'in2' },
    ...['in1', 'in2'].map((id, n) => ({ id, date: 20260110, accountId: 'r',
      peerId: `c${n + 1}`, peerParentId: 'p' })),
  ].map(payment => ({ ...payment, scheduleAccountId: 'r' }))]])).get('a');
  assert.deepEqual(linked.map(p => [p.id, p.aliasIds]),
    [['in1', ['c1', 'p']], ['in2', ['c2', 'p']]]);
});

for (const parentLinked of [true, false]) {
  const nome = parentLinked ? 'com' : 'sem';

  test(`${nome} vínculo no pai: filho vinculado sem entrada continua visível sem quitar`, t => {
    const db = budget(t);
    schedule(db, 'misto', 20260112, { account: 'reserva', amount: 10000, frequency: 'daily' });
    txn(db, 'p', parentLinked ? 'misto' : null, 20260110, { amount: -15000, isParent: 1 });
    txn(db, 'c1', 'misto', 20260110, { parent: 'p', peer: 'in1' });
    txn(db, 'c2', 'misto', 20260110, { amount: -5000, parent: 'p' });
    txn(db, 'in1', 'misto', 20260110, { amount: 10000, acct: 'reserva', peer: 'c1' });
    const row = history(db, 'misto');
    assert.deepEqual(paid(row), [['2026-01-10', 10000, ['in1']]]);
    assert.deepEqual(row.unassignedTransactionIds, ['c2']);
    assert.equal(row.coverage.status, 'parcial');
    assert.ok(row.coverage.reasons.includes('pagamento-nao-atribuido'));
    assert.deepEqual(item(db, 'misto').detail.payments, [{ date: '2026-01-10', amount: 10000 }]);
  });
}

test('filho sem entrada não marca o dia como pago', t => {
  const db = budget(t);
  schedule(db, 'hoje', 20260111, { amount: 10000, frequency: 'daily' });
  txn(db, 'p', null, 20260111, { acct: 'reserva', amount: -15000, isParent: 1 });
  txn(db, 'c1', 'hoje', 20260111, { acct: 'reserva', parent: 'p', peer: 'in1' });
  txn(db, 'c2', 'hoje', 20260111, { acct: 'reserva', amount: -5000, parent: 'p' });
  txn(db, 'in1', 'hoje', 20260110, { amount: 10000, peer: 'c1' });
  assert.equal(fetchTodaySchedules(db, NOW)[0].paid, false);
});

/** Split com duas entradas; `order` é a ordem de leitura das linhas. */
const splitEntries = order => coverageBySchedule(new Map([['a', order.map(id => ({
  id, date: 20260110, accountId: 'r', scheduleAccountId: 'r',
  peerId: id === 'in1' ? 'c1' : 'c2', peerParentId: 'p',
})).concat([1, 2].map(n => ({ id: `c${n}`, date: 20260110, isChild: true, parentId: 'p',
  accountId: 'x', peerId: `in${n}`, scheduleAccountId: 'r' })))]])).get('a');

const settled = (order, records) => [...deriveOccurrences({
  dates: [20260110, 20261110, 20261210], nextDateInt: 20270110, linked: splitEntries(order),
  records: new Map(records.map(([date, transactionId]) =>
    [date, { status: 'paga', source: 'vinculo', transactionId }])),
}).covered].map(([date, entry]) => [date, entry.transactionId]).sort(([a], [b]) => Number(a) - Number(b));

for (const order of [['in1', 'in2'], ['in2', 'in1']]) {
  test(`leitura ${order}: ID exato antes do ID do pai`, () => {
    assert.deepEqual(settled(order, [[20261110, 'p'], [20261210, 'in2']]),
      [[20261110, 'in1'], [20261210, 'in2']]);
  });

  test(`leitura ${order}: ID de um filho antes do ID do pai`, () => {
    assert.deepEqual(settled(order, [[20261110, 'p'], [20261210, 'c1']]),
      [[20261110, 'in2'], [20261210, 'in1']]);
  });

  test(`leitura ${order}: só o registro do pai fica com a primeira entrada`, () => {
    assert.deepEqual(settled(order, [[20261110, 'p']]),
      [[20260110, 'in2'], [20261110, 'in1']]);
  });
}

/** Categoria visível definida pela ação do agendamento. */
function categorize(db, scheduleId) {
  db.exec(`
    INSERT OR IGNORE INTO category_groups (id, name) VALUES ('grupo', 'Grupo Exemplo');
    INSERT OR IGNORE INTO categories (id, name, cat_group) VALUES ('cat', 'Categoria Exemplo', 'grupo');
    INSERT OR IGNORE INTO category_mapping (id, transferId) VALUES ('cat', 'cat');
  `);
  db.prepare('UPDATE rules SET actions = ? WHERE id = ?')
    .run(JSON.stringify([{ op: 'set', field: 'category', value: 'cat' }]), `r_${scheduleId}`);
}

/** A entrada vem da conta: o favorecido é a transferência de volta, não a própria conta. */
function payFromAccount(db, scheduleId) {
  db.exec(`
    INSERT OR IGNORE INTO payees (id, name, transfer_acct) VALUES ('para-conta', '', 'conta');
    INSERT OR IGNORE INTO payee_mapping VALUES ('para-conta', 'para-conta');
  `);
  db.prepare("UPDATE rules SET conditions = replace(conditions, 'para-reserva', 'para-conta') WHERE id = ?")
    .run(`r_${scheduleId}`);
}

// O caixa dá um ID próprio ao que não tem categoria.
for (const read of [fetchKnownCashEvents, fetchAccountCashEvents]) {
  const consolidated = read === fetchKnownCashEvents;
  const ids = consolidated ? ['c1', 'c2', 'comum'] : ['c1', 'c2', 'comum', 'in1'];
  for (const parentLinked of [true, false]) {
    const nome = parentLinked ? 'com' : 'sem';

    test(`${read.name}, ${nome} vínculo no pai: filho não atribuído fica sem categoria`, t => {
      const db = budget(t);
      const split = `caixa-${read.name}-${nome}`;
      const plain = `${split}-comum`;
      schedule(db, split, 20260115, { account: 'reserva', amount: 10000, start: '2026-01-15' });
      schedule(db, plain, 20260116, { start: '2026-01-16' });
      payFromAccount(db, split);
      categorize(db, split);
      categorize(db, plain);
      txn(db, 'p', parentLinked ? split : null, 20260115, { amount: -15000, isParent: 1 });
      txn(db, 'c1', split, 20260115, { parent: 'p', peer: 'in1' });
      txn(db, 'c2', split, 20260115, { amount: -5000, parent: 'p' });
      txn(db, 'in1', split, 20260115, { amount: 10000, acct: 'reserva', peer: 'c1' });
      txn(db, 'comum', plain, 20260116);
      const events = read(30, db, NOW).filter(e => e.kind === 'future-transaction');
      assert.deepEqual(events.map(e => e.id).sort(), ids);
      const category = Object.fromEntries(events.map(e => [e.id, e.categoryId]));
      assert.equal(category.c2, '__forecast_unallocated__');
      assert.equal(category.c1, 'cat');
      assert.equal(category.comum, 'cat');
      assert.deepEqual(events.filter(e => e.id === 'c2').map(e => [e.date, e.amount]),
        [['2026-01-15', -5000]]);
    });
  }
}

for (const read of [fetchKnownCashEvents, fetchAccountCashEvents]) {
  for (const parentLinked of [true, false]) {
    const nome = parentLinked ? 'com' : 'sem';

    test(`${read.name}, ${nome} vínculo no pai: entrada sem vencimento fica sem categoria`, t => {
      const db = budget(t);
      const split = `duas-${read.name}-${nome}`;
      schedule(db, split, 20260115, { account: 'reserva', amount: 10000, start: '2026-01-15' });
      payFromAccount(db, split);
      categorize(db, split);
      txn(db, 'p', parentLinked ? split : null, 20260115, { amount: -15000, isParent: 1 });
      txn(db, 'c1', split, 20260115, { parent: 'p', peer: 'in1' });
      txn(db, 'c2', split, 20260115, { amount: -5000, parent: 'p', peer: 'in2' });
      txn(db, 'in1', split, 20260115, { amount: 10000, acct: 'reserva', peer: 'c1' });
      txn(db, 'in2', split, 20260115, { amount: 5000, acct: 'reserva', peer: 'c2' });
      const events = read(30, db, NOW).filter(e => e.kind === 'future-transaction');
      const category = Object.fromEntries(events.map(e => [e.id, e.categoryId]));
      assert.equal(category.c1, 'cat');
      assert.equal(category.c2, '__forecast_unallocated__');
      if (read === fetchAccountCashEvents) {
        assert.equal(category.in1, 'cat');
        assert.equal(category.in2, '__forecast_unallocated__');
      }
      assert.deepEqual(events.filter(e => e.id === 'c2').map(e => [e.date, e.amount]),
        [['2026-01-15', -5000]]);
    });
  }
}

// Registro em data que o calendário não tem: ele só fica com o que as datas da
// regra não usarem, inclusive quando aponta para uma transferência.

const linkRecord = (scheduleId, date, transactionId) => store.record(
  { scheduleId, date, status: 'paga', source: 'vinculo', transactionId });
const MARCH = new Date(2026, 2, 1, 12);

for (const [nome, recorded] of [['do pai', 'fora-p-p'], ['da outra perna', 'fora-o-out']]) {
  test(`split com transferência: registro ${nome} fora do calendário libera o pagamento`, t => {
    const db = budget(t);
    const id = recorded.slice(0, 6);
    schedule(db, id, 20260310, { amount: -15000 });
    txn(db, `${id}-p`, id, 20260110, { amount: -15000, isParent: 1 });
    txn(db, `${id}-c1`, id, 20260110, { parent: `${id}-p`, peer: `${id}-out` });
    txn(db, `${id}-c2`, null, 20260110, { amount: -5000, parent: `${id}-p` });
    txn(db, `${id}-out`, id, 20260110, { amount: 10000, acct: 'reserva', peer: `${id}-c1` });
    linkRecord(id, '2026-01-20', recorded);
    const row = history(db, id, MARCH);
    assert.deepEqual(paid(row), [['2026-01-10', -15000, [`${id}-p`]]]);
    assert.ok(!row.occurrences.some(o => o.dueDate === '2026-01-20'));
    assert.ok(!row.coverage.reasons.includes('registro-fora-do-calendario'));
    assert.deepEqual(row.unassignedTransactionIds, []);
    assert.ok(store.read().schedules[id].occurrences['2026-01-20']);
  });
}

for (const order of [['in1', 'in2'], ['in2', 'in1']]) {
  for (const offDate of [20261105, 20261115]) {
    /** Dois registros do pai: um em data da regra (10/11) e outro em `offDate`. */
    const derive = dates => deriveOccurrences({
      dates, nextDateInt: 20261210, linked: splitEntries(order), offCalendar: new Set([offDate]),
      records: new Map([offDate, 20261110].map(date =>
        [date, { status: 'paga', source: 'vinculo', transactionId: 'p' }])),
    });
    const covered = derived => [...derived.covered]
      .map(([date, entry]) => [date, entry.transactionId]).sort(([a], [b]) => Number(a) - Number(b));

    test(`leitura ${order}, pai em ${offDate}: a entrada livre vai para a data da regra`, () => {
      const derived = derive([20260110, 20261110]);
      assert.deepEqual(covered(derived), [[20260110, 'in2'], [20261110, 'in1']]);
      assert.deepEqual(derived.superseded, [offDate]);
    });

    test(`leitura ${order}, pai em ${offDate}: sem data da regra, o registro fica com ela`, () => {
      const derived = derive([20261110]);
      assert.deepEqual(covered(derived), [[offDate, 'in2'], [20261110, 'in1']]
        .sort(([a], [b]) => Number(a) - Number(b)));
      assert.deepEqual(derived.superseded, []);
    });
  }
}

for (const parentLinked of [true, false]) {
  const nome = parentLinked ? 'com' : 'sem';

  test(`${nome} vínculo no pai: filho sem entrada não quita pelo registro fora do calendário`, t => {
    const db = budget(t);
    const id = `solto-${nome}`;
    schedule(db, id, 20260310, { account: 'reserva', amount: 10000 });
    txn(db, `${id}-p`, parentLinked ? id : null, 20260110, { amount: -15000, isParent: 1 });
    txn(db, `${id}-c1`, id, 20260110, { parent: `${id}-p`, peer: `${id}-in` });
    txn(db, `${id}-c2`, id, 20260110, { amount: -5000, parent: `${id}-p` });
    txn(db, `${id}-in`, id, 20260110, { amount: 10000, acct: 'reserva', peer: `${id}-c1` });
    linkRecord(id, '2026-01-20', `${id}-c2`);
    const row = history(db, id, MARCH);
    assert.deepEqual(paid(row), [['2026-01-10', 10000, [`${id}-in`]]]);
    assert.deepEqual(row.unassignedTransactionIds, [`${id}-c2`]);
    // O ID do filho é apelido da entrada, que ficou com a data da regra.
    assert.ok(!row.occurrences.some(o => o.dueDate === '2026-01-20'));
    assert.ok(!row.coverage.reasons.includes('registro-fora-do-calendario'));
    assert.ok(store.read().schedules[id].occurrences['2026-01-20']);
  });
}
