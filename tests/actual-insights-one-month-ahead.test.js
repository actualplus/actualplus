'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { computeOneMonthAhead } = require('../actual/insights.js');

test('one month ahead: caixa do início do mês cobre as despesas projetadas', () => {
  const r = computeOneMonthAhead({
    openingBalance: 2000000, projectedExpenses: 1750000, currentMonthLabel: 'agosto de 2026',
  });
  assert.equal(r.hasData, true);
  assert.equal(r.achieved, true);
  assert.equal(r.shortfall, 0);
  assert.equal(r.coveragePct, 2000000 / 1750000);
  assert.equal(r.currentMonthLabel, 'agosto de 2026');
});

test('one month ahead: cobertura parcial devolve o que falta em centavos', () => {
  const r = computeOneMonthAhead({
    openingBalance: 1750000, projectedExpenses: 2000000, currentMonthLabel: 'agosto de 2026',
  });
  assert.equal(r.achieved, false);
  assert.equal(r.shortfall, 250000);
});

test('one month ahead: cobertura exata de 100% conta como atingida', () => {
  const r = computeOneMonthAhead({
    openingBalance: 1750000, projectedExpenses: 1750000, currentMonthLabel: 'agosto de 2026',
  });
  assert.equal(r.achieved, true);
  assert.equal(r.shortfall, 0);
});

test('one month ahead: caixa inicial ZERO é dado — falta o mês inteiro', () => {
  const r = computeOneMonthAhead({
    openingBalance: 0, projectedExpenses: 1750000, currentMonthLabel: 'agosto de 2026',
  });
  assert.equal(r.hasData, true);
  assert.equal(r.achieved, false);
  assert.equal(r.coveragePct, 0);
  assert.equal(r.shortfall, 1750000);
});

test('one month ahead: caixa inicial NEGATIVO soma o buraco ao que falta', () => {
  const r = computeOneMonthAhead({
    openingBalance: -50000, projectedExpenses: 1750000, currentMonthLabel: 'agosto de 2026',
  });
  assert.equal(r.hasData, true);
  assert.equal(r.achieved, false);
  assert.equal(r.coveragePct, -50000 / 1750000);
  assert.equal(r.shortfall, 1800000);
});

test('one month ahead: sem despesas projetadas não há dado (divisão por zero é ausência)', () => {
  const r = computeOneMonthAhead({
    openingBalance: 2000000, projectedExpenses: 0, currentMonthLabel: 'agosto de 2026',
  });
  assert.equal(r.hasData, false);
  assert.equal(r.coveragePct, null);
  assert.equal(r.shortfall, 0);
});

// ─── Perímetro do numerador ───────────────────────────────────────────────────
// Numerador e denominador do indicador precisam medir o MESMO universo:
// on-budget, BRL, contas abertas. O numerador vem de fetchCashOpeningBalance
// (historico.js → _fetchFinancialPosition, position.js), a mesma fonte do
// saldoInicial do Fluxo do mês — este teste prende a exclusão de USD/offbudget
// com um banco real em memória.

const Database = require('better-sqlite3');
const { fetchCashOpeningBalance } = require('../actual/historico.js');

function makeOpeningBalanceDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER, transferred_id TEXT, acct TEXT
    );
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0,
      closed INTEGER DEFAULT 0
    );
  `);
  db.prepare('INSERT INTO accounts (id, name, offbudget, tombstone, closed) VALUES (?,?,?,?,?)')
    .run('acc_brl', 'Checking', 0, 0, 0);
  db.prepare('INSERT INTO accounts (id, name, offbudget, tombstone, closed) VALUES (?,?,?,?,?)')
    .run('acc_usd', 'Cartão Dólar USD', 0, 0, 0);
  db.prepare('INSERT INTO accounts (id, name, offbudget, tombstone, closed) VALUES (?,?,?,?,?)')
    .run('acc_off', 'Investimentos', 1, 0, 0);
  db.prepare('INSERT INTO accounts (id, name, offbudget, tombstone, closed) VALUES (?,?,?,?,?)')
    .run('acc_closed', 'Conta encerrada', 0, 0, 1);
  const txn = (id, amount, acct) => db.prepare(
    'INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)'
  ).run(id, amount, 20260515, null, 0, null, null, acct);
  txn('tx_brl', 2000000, 'acc_brl');
  txn('tx_usd', 500000, 'acc_usd');
  txn('tx_off', 800000, 'acc_off');
  txn('tx_closed', 999999, 'acc_closed');
  return db;
}

test('caixa inicial exclui USD, offbudget e conta encerrada — mesmo universo da projeção', () => {
  const db = makeOpeningBalanceDb();
  try {
    const opening = fetchCashOpeningBalance(db, 20260601);
    assert.equal(opening, 2000000,
      'só o caixa on-budget BRL aberto entra no numerador');
  } finally {
    db.close();
  }
});
