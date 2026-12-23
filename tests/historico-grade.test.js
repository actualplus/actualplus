'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

function historyDb(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures/actual-schema.sql'), 'utf8'));
  db.exec(`
    INSERT INTO preferences (id,value) VALUES ('budgetType','tracking');
    INSERT INTO accounts (id,name,offbudget,closed) VALUES ('abc123','Test Account',0,0);
    INSERT INTO category_groups (id,name,is_income) VALUES ('income','Receitas',1),('cost','Despesas',0);
    INSERT INTO categories (id,name,cat_group,is_income) VALUES
      ('salary','💼 Salário Líquido','income',1),('cost','Mercado','cost',0);
  `);
  return db;
}

function addHistoryTransaction(db, id, amount, date, { category = null, starting = 0, account = 'abc123' } = {}) {
  db.prepare(`
    INSERT INTO transactions (id,amount,date,acct,category,starting_balance_flag)
    VALUES (?,?,?,?,?,?)
  `).run(id, amount, date, account, category, starting);
}

test('HISTÓRICO: fetchHistoricoCompleto roda o relatório UMA vez por mês', t => {
  const historico = require('../actual/historico.js');
  const insights = require('../actual/insights.js');
  const chamadas = [];
  const original = insights.fetchMonthlySpendingReport;
  insights.fetchMonthlySpendingReport = (monthStr) => {
    chamadas.push(monthStr);
    return null;   // mês sem dado: exercita o caminho tolerante
  };
  try {
    const out = historico.fetchHistoricoCompleto(3, '2026-07', historyDb(t));
    assert.equal(chamadas.length, 3, 'seis chamadas seria o resumo e a grade buscando à parte');
    assert.deepEqual(chamadas, ['2026-05', '2026-06', '2026-07']);
    assert.equal(out.meses.length, 0, 'janela inteiramente indisponível não inventa colunas');
    assert.equal(out.grade.months.length, 0);
  } finally {
    insights.fetchMonthlySpendingReport = original;
  }
});

test('HISTÓRICO: a janela da grade é a MESMA de fetchHistorico', t => {
  const historico = require('../actual/historico.js');
  const insights = require('../actual/insights.js');
  const original = insights.fetchMonthlySpendingReport;
  insights.fetchMonthlySpendingReport = () => null;
  try {
    const out = historico.fetchHistoricoCompleto(6, '2026-07', historyDb(t));
    assert.deepEqual(
      out.grade.months.map(m => m.month),
      out.meses.map(m => m.month),
      'duas janelas livres para divergir dariam dois períodos sob um rótulo só',
    );
  } finally {
    insights.fetchMonthlySpendingReport = original;
  }
});

test('HISTÓRICO: começa no primeiro mês com dado', t => {
  const historico = require('../actual/historico.js');
  const insights = require('../actual/insights.js');
  const original = insights.fetchMonthlySpendingReport;
  insights.fetchMonthlySpendingReport = (month) => (month === '2026-06'
    ? { income: { effective: 100000 }, fixos: { spent: 1 } }
    : null);
  try {
    const out = historico.fetchHistoricoCompleto(2, '2026-06', historyDb(t));
    assert.deepEqual(out.meses.map(m => m.month), ['2026-06']);
    assert.deepEqual(out.meses.map(m => m.hasData), [true]);
    assert.deepEqual(out.grade.months.map(m => m.month), ['2026-06']);
  } finally {
    insights.fetchMonthlySpendingReport = original;
  }
});

test('HISTÓRICO: preserva lacunas internas e finais depois que a série começa', t => {
  const historico = require('../actual/historico.js');
  const insights = require('../actual/insights.js');
  const original = insights.fetchMonthlySpendingReport;
  insights.fetchMonthlySpendingReport = (month) => (month === '2026-05'
    ? { income: { effective: 100000 }, fixos: { spent: 1 } }
    : null);
  try {
    const out = historico.fetchHistoricoCompleto(3, '2026-07', historyDb(t));
    assert.deepEqual(out.meses.map(m => m.month), ['2026-05', '2026-06', '2026-07']);
    assert.deepEqual(out.meses.map(m => m.hasData), [true, false, false]);
    assert.deepEqual(out.grade.months.map(m => m.receita), [100000, null, null]);
  } finally {
    insights.fetchMonthlySpendingReport = original;
  }
});

test('HISTÓRICO: não monta o relatório por conta que o histórico descarta', t => {
  const historico = require('../actual/historico.js');
  const insights = require('../actual/insights.js');
  const original = insights.fetchMonthlySpendingReport;
  const recebidas = [];
  insights.fetchMonthlySpendingReport = (_month, _db, _scheduled, options) => {
    recebidas.push(options);
    return null;
  };
  try {
    historico.fetchHistoricoCompleto(3, '2026-07', historyDb(t));
  } finally {
    insights.fetchMonthlySpendingReport = original;
  }
  assert.equal(recebidas.length, 3);
  assert.deepEqual(recebidas.map(options => options?.includeAccounts), [false, false, false],
    'a grade e o resumo não leem saldos/transações/parcelas por conta');
  assert.deepEqual(recebidas.map(options => options?.includeTransactions), [false, false, false],
    'a grade descarta o detalhamento por categoria: não pode consultá-lo');
});

test('HISTÓRICO: encaminha o snapshot correspondente a cada mês da grade', t => {
  const historico = require('../actual/historico.js');
  const insights = require('../actual/insights.js');
  const original = insights.fetchMonthlySpendingReport;
  const received = [];
  const snapshots = new Map([
    ['2026-05', { month: '2026-05', mode: 'envelope', available: true }],
    ['2026-06', { month: '2026-06', mode: 'envelope', available: false }],
    ['2026-07', { month: '2026-07', mode: 'envelope', available: true }],
  ]);
  insights.fetchMonthlySpendingReport = (month, _db, _scheduled, options) => {
    received.push([month, options?.budgetSnapshot]);
    return null;
  };
  try {
    historico.fetchHistoricoCompleto(3, '2026-07', historyDb(t), { budgetContextByMonth: snapshots });
    assert.deepEqual(received, [
      ['2026-05', snapshots.get('2026-05')],
      ['2026-06', snapshots.get('2026-06')],
      ['2026-07', snapshots.get('2026-07')],
    ]);
  } finally {
    insights.fetchMonthlySpendingReport = original;
  }
});


// Saldo inicial mede posição de abertura; não prova histórico do mês.
for (const { name, amount, category } of [
  { name: 'negativo sem categoria', amount: -250000, category: null },
  { name: 'positivo em receita', amount: 250000, category: 'salary' },
  { name: 'negativo em despesa', amount: -250000, category: 'cost' },
]) {
  test('HISTÓRICO: exclui mês só com saldo inicial ' + name + ' e preserva a abertura seguinte', t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-03-15T12:00:00-03:00') });
    const db = historyDb(t);
    const historico = require('../actual/historico.js');
    addHistoryTransaction(db, 'opening', amount, 20251231, { starting: 1, category });
    addHistoryTransaction(db, 'salary', 500000, 20260105, { category: 'salary' });
    addHistoryTransaction(db, 'expense', -100000, 20260110, { category: 'cost' });

    const out = historico.fetchHistoricoCompleto(3, '2026-01', db);
    assert.deepEqual(out.meses.map(m => m.month), ['2026-01']);
    assert.deepEqual(out.grade.months.map(m => m.month), ['2026-01']);
    assert.equal(out.meses[0].incomeEffective, 500000);
    assert.equal(out.meses[0].totalExpenses, 100000);
    assert.equal(historico.fetchCashOpeningBalance(db, 20260101), amount);
    assert.equal(historico.fetchCashBalanceHistory(1, '2026-01', db)[0].saldo, amount + 400000);
  });
}

test('HISTÓRICO: janela só com saldos iniciais não inventa meses disponíveis', t => {
  const db = historyDb(t);
  addHistoryTransaction(db, 'opening', 250000, 20251231, { starting: 1, category: 'salary' });
  const out = require('../actual/historico.js').fetchHistoricoCompleto(2, '2025-12', db);
  assert.deepEqual(out.meses, []);
  assert.deepEqual(out.grade.months, []);
});

test('HISTÓRICO: empréstimo real junto do saldo inicial mantém o mês mesmo sem receita ou despesa', t => {
  const db = historyDb(t);
  addHistoryTransaction(db, 'opening', 250000, 20251231, { starting: 1 });
  addHistoryTransaction(db, 'loan', 100000, 20251231);
  db.exec("INSERT INTO category_groups (id,name,is_income) VALUES ('xfers','Xfers',0)");
  db.exec("INSERT INTO categories (id,name,cat_group) VALUES ('loan','Empréstimos','xfers')");
  db.exec("UPDATE transactions SET category='loan' WHERE id IN ('loan','opening')");
  const out = require('../actual/historico.js').fetchHistoricoCompleto(2, '2025-12', db);
  assert.deepEqual(out.meses.map(m => m.month), ['2025-12']);
  assert.equal(out.grade.months[0].receita, 0);
  assert.equal(out.grade.months[0].despesa, 0);
  assert.equal(out.grade.months[0].transferencias, 350000);
});

test('HISTÓRICO: lançamentos excluídos do perímetro não tornam saldo inicial em histórico', t => {
  const db = historyDb(t);
  addHistoryTransaction(db, 'opening', 250000, 20251231, { starting: 1 });
  addHistoryTransaction(db, 'deleted', 10000, 20251210, { category: 'salary' });
  addHistoryTransaction(db, 'parent', 10000, 20251210, { category: 'salary' });
  db.exec("UPDATE transactions SET tombstone=1 WHERE id='deleted'");
  db.exec("UPDATE transactions SET isParent=1 WHERE id='parent'");
  db.exec(`
    INSERT INTO accounts (id,name,offbudget,closed) VALUES
      ('usd','Conta USD',0,0),('off','Fora do orçamento',1,0);
  `);
  addHistoryTransaction(db, 'usd', 10000, 20251210, { account: 'usd', category: 'salary' });
  addHistoryTransaction(db, 'off', 10000, 20251210, { account: 'off', category: 'salary' });
  const out = require('../actual/historico.js').fetchHistoricoCompleto(2, '2025-12', db);
  assert.deepEqual(out.meses, []);
});
