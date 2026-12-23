'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const {
  accountMonthlyBalances,
  planBackfill,
  applyPlan,
  formatPlan,
} = require('../scripts/backfill-networth-account.js');
const { historicalTotalNetWorth, formatAmount } = require('../lib/utils.js');

function memDb() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE transactions (
    id TEXT, acct TEXT, date INTEGER, amount INTEGER,
    tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0)`);
  return db;
}

function insertTxn(db, { id, acct = 'acc-credora', date, amount, tombstone = 0, isParent = 0 }) {
  db.prepare('INSERT INTO transactions VALUES (?,?,?,?,?,?)')
    .run(id, acct, date, amount, tombstone, isParent);
}

const MESES = ['2025-11', '2025-12', '2026-01', '2026-02', '2026-03'];

test('accountMonthlyBalances: saldo acumulado do razão, mês a mês', () => {
  const db = memDb();
  insertTxn(db, { id: 't1', date: 20251231, amount: -31272551 }); // saldo inicial
  insertTxn(db, { id: 't2', date: 20260115, amount: 311342 });
  insertTxn(db, { id: 't3', date: 20260210, amount: 222726, tombstone: 1 }); // apagada
  insertTxn(db, { id: 't4', date: 20260220, amount: 999999, isParent: 1 }); // pai de split
  insertTxn(db, { id: 't5', date: 20260305, amount: 230175 });
  insertTxn(db, { id: 't6', acct: 'outra', date: 20260101, amount: 777 }); // outra conta

  const balances = accountMonthlyBalances(db, 'acc-credora', MESES);
  assert.equal(balances.has('2025-11'), false, 'mês anterior à 1ª transação fica de fora');
  assert.equal(balances.get('2025-12'), -31272551);
  assert.equal(balances.get('2026-01'), -30961209);
  assert.equal(balances.get('2026-02'), -30961209, 'tombstone e pai de split não somam');
  assert.equal(balances.get('2026-03'), -30731034);
  db.close();
});

test('accountMonthlyBalances: mês com transações e saldo zero ENTRA no mapa', () => {
  const db = memDb();
  insertTxn(db, { id: 't1', date: 20260110, amount: -5000 });
  insertTxn(db, { id: 't2', date: 20260210, amount: 5000 });
  const balances = accountMonthlyBalances(db, 'acc-credora', ['2026-01', '2026-02']);
  assert.equal(balances.get('2026-01'), -5000);
  assert.equal(balances.get('2026-02'), 0, 'conta existia e estava zerada — zero é fato, não ausência');
  db.close();
});

const TOTAL_OF = e => historicalTotalNetWorth(e);

/**
 * @param {Record<string, any>} history
 * @param {{appliedMonths?: string[], balances?: Map<string, number>,
 *   currentMonth?: string}} [opts]
 */
function plan(history, { appliedMonths = [], balances, currentMonth = '2026-04' } = {}) {
  return planBackfill({
    history,
    balances: balances ?? new Map([['2026-01', -100], ['2026-02', -200], ['2026-03', -300]]),
    rotulo: 'Empréstimo B',
    currentMonth,
    appliedMonths,
    totalOf: TOTAL_OF,
  });
}

test('planBackfill: número legado recebe o saldo SOMADO ao total', () => {
  const { months } = plan({ '2026-01': 114595213 });
  assert.deepEqual(months, [
    { month: '2026-01', kind: 'legacy-total', saldo: -100, antes: 114595213, depois: 114595113 },
  ]);
});

test('planBackfill: {balances} recebe a conta como chave nova pelo rótulo', () => {
  const { months } = plan({ '2026-02': { balances: { 'Conta B': 100000, 'Reserva USD': 500 } } });
  assert.equal(months.length, 1);
  assert.equal(months[0].kind, 'balances');
  assert.equal(months[0].antes, 100000, 'USD fica de fora do total BRL');
  assert.equal(months[0].depois, 99800);
});

test('planBackfill: mês corrente nunca é tocado', () => {
  const { months, skipped } = plan({ '2026-04': 1 }, {});
  assert.equal(months.length, 0);
  assert.match(skipped[0].motivo, /mês corrente/);
});

test('planBackfill: mês sem saldo reconstruído é pulado (conta não existia)', () => {
  const { months, skipped } = plan({ '2025-01': 5000 });
  assert.equal(months.length, 0);
  assert.match(skipped[0].motivo, /não existia/);
});

test('planBackfill: mês já backfilled é pulado — é o que torna a 2ª rodada no-op', () => {
  const { months, skipped } = plan({ '2026-01': 1000 }, { appliedMonths: ['2026-01'] });
  assert.equal(months.length, 0);
  assert.match(skipped[0].motivo, /já gravado/);
});

test('planBackfill: {balances} que já contém a conta com o mesmo saldo é no-op', () => {
  const { months, skipped } = plan({ '2026-01': { balances: { 'Empréstimo B': -100 } } });
  assert.equal(months.length, 0);
  assert.match(skipped[0].motivo, /já contém/);
});

test('planBackfill: formato desconhecido é pulado, nunca reescrito', () => {
  const { months, skipped } = plan({ '2026-01': null });
  assert.equal(months.length, 0);
  assert.match(skipped[0].motivo, /formato desconhecido/);
});

test('applyPlan: aplica o plano sem mutar o histórico original', () => {
  const history = {
    '2026-01': 114595213,
    '2026-02': { balances: { 'Conta B': 100000 } },
  };
  const { months } = plan(history);
  const novo = applyPlan(history, months, 'Empréstimo B');

  assert.equal(novo['2026-01'], 114595113);
  assert.deepEqual(novo['2026-02'], { balances: { 'Conta B': 100000, 'Empréstimo B': -200 } });
  assert.equal(history['2026-01'], 114595213, 'original intacto');
  assert.deepEqual(history['2026-02'], { balances: { 'Conta B': 100000 } }, 'original intacto');
});

test('rodada completa é idempotente: aplicar e replanejar com os meses gravados zera o plano', () => {
  const history = { '2026-01': 1000, '2026-02': { balances: { 'Conta B': 1 } } };
  const primeira = plan(history);
  const novo = applyPlan(history, primeira.months, 'Empréstimo B');

  const segunda = plan(novo, { appliedMonths: primeira.months.map(m => m.month) });
  assert.equal(segunda.months.length, 0);
});

test('formatPlan: tabela legível com saldo e totais por mês', () => {
  const { months, skipped } = plan({ '2026-01': 100000, '2026-04': 1 });
  const texto = formatPlan({
    rotulo: 'Empréstimo B', accountName: 'Empréstimo B', months, skipped,
  }, formatAmount);
  assert.match(texto, /Empréstimo B/);
  assert.match(texto, /2026-01/);
  assert.match(texto, /-R\$ 1,00/, 'saldo da conta aparece formatado');
  assert.match(texto, /mês corrente/);
});
