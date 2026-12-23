'use strict';
// Saldo inicial de conta não é receita recorrente nem variável. O Actual marca o
// lançamento de criação da conta com `starting_balance_flag` e o põe numa
// categoria de receita: a que se chama "starting balances" ou, sem ela, a
// primeira categoria de receita que achar (`getStartingBalancePayee` do core).
// Por isso a regra segue o MARCADOR, nunca o nome da categoria: renomear a
// categoria no Actual não muda o card Receita, e o saldo inicial que cai na
// categoria do salário sai sem levar o salário junto.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-saldo-inicial-'));
const dbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.directDbPath = dbPath;

const { buildFixture } = require('./_um-numero-fixture.js');
const { fetchStartingBalanceByCategory } = require('../actual/fluxo.js');
const { fetchHistorico, fetchHistoricoCompleto, fetchMonthSummary } = require('../actual/historico.js');

const ABERTURA = '🏁 Abertura de contas';
const SALARIO = '💼 Salário Líquido';
const NOW = new Date(2026, 8, 15, 12);

buildFixture(dbPath, { budgetType: 'tracking' });
(function addStartingBalances() {
  const db = new Database(dbPath);
  // Julho: o saldo inicial caiu na categoria do salário (o recuo do Actual).
  db.prepare("UPDATE transactions SET starting_balance_flag = 1 WHERE id = 'saldo-inicial'").run();
  // Agosto: categoria própria, com um nome que o código não conhece.
  db.prepare('INSERT INTO categories (id, name, cat_group, is_income, hidden) VALUES (?, ?, ?, 1, 0)')
    .run('c_abertura', ABERTURA, 'g_receitas');
  const mapping = db.prepare('INSERT INTO category_mapping (id, transferId) VALUES (?, ?)');
  mapping.run('c_abertura', 'c_abertura');
  mapping.run('c_abertura_antiga', 'c_abertura');
  const txn = db.prepare(`
    INSERT INTO transactions (id, acct, category, amount, date, starting_balance_flag, tombstone, sort_order)
    VALUES (@id, @acct, @category, @amount, @date, @flag, @tombstone, 0)
  `);
  const add = (id, acct, amount, date, extra = {}) =>
    txn.run({ id, acct, amount, date, category: 'c_abertura', flag: 1, tombstone: 0, ...extra });
  add('abertura-conta', 'abc123', 30000, 20260803);
  add('abertura-cartao-com-divida', 'cartao', -12000, 20260806);
  add('abertura-mesclada', 'abc123', 2000, 20260808, { category: 'c_abertura_antiga' });
  // Fora do que o relatório soma como receita: não há o que descontar.
  add('ajuste-sem-marcador', 'abc123', 7000, 20260804, { flag: 0 });
  add('abertura-usd', 'usd', 9000, 20260805);
  add('abertura-fora-do-orcamento', 'inv001', 50000, 20260805, { category: null });
  add('abertura-apagada', 'abc123', 99999, 20260807, { tombstone: 1 });
  db.close();
}());
test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

function withFixtureDb(fn) {
  const db = new Database(dbPath, { readonly: true });
  try { return fn(db); } finally { db.close(); }
}

test('saldo inicial por categoria soma só o lançamento marcado, com sinal', () => {
  const agosto = withFixtureDb(db => fetchStartingBalanceByCategory(db, { from: 20260801, to: 20260901 }));
  assert.deepEqual([...agosto], [[ABERTURA, 20000]]);
});

test('saldo inicial que caiu na categoria do salário sai com o nome dela', () => {
  const julho = withFixtureDb(db => fetchStartingBalanceByCategory(db, { from: 20260701, to: 20260801 }));
  assert.deepEqual([...julho], [[SALARIO, 1000000]]);
});

test('saldo inicial por categoria respeita a janela, com o fim exclusivo', () => {
  const antes = withFixtureDb(db => fetchStartingBalanceByCategory(db, { from: 20260801, to: 20260803 }));
  const noDia = withFixtureDb(db => fetchStartingBalanceByCategory(db, { from: 20260803, to: 20260804 }));
  assert.deepEqual([...antes], []);
  assert.deepEqual([...noDia], [[ABERTURA, 30000]]);
});

const SURFACES = {
  'histórico completo': () => fetchHistoricoCompleto(2, '2026-08').meses,
  'histórico': () => fetchHistorico(2, '2026-08'),
  'resumo do mês': () => [fetchMonthSummary('2026-07'), fetchMonthSummary('2026-08')],
};

for (const [surface, read] of Object.entries(SURFACES)) {
  test(`${surface}: saldo inicial na categoria do salário não vira receita recorrente`, t => {
    t.mock.timers.enable({ apis: ['Date'], now: NOW });
    const months = read();
    const julho = months.find(m => m.month === '2026-07');
    if (surface === 'histórico completo') {
      assert.deepEqual(months.map(m => m.month), ['2026-08'],
        'mês só com saldo inicial não inicia o histórico, mesmo categorizado como salário');
      return;
    }
    assert.equal(julho.incomeReceived, 1000000, 'o total recebido do mês não muda');
    assert.equal(julho.incomeRecurring, 0);
    assert.equal(julho.incomeVariable, 0);
  });

  test(`${surface}: categoria de saldo inicial com outro nome fica fora, menos o que não tem marcador`, t => {
    t.mock.timers.enable({ apis: ['Date'], now: NOW });
    const agosto = read().find(m => m.month === '2026-08');
    assert.equal(agosto.incomeReceived, 522321, 'o total recebido do mês não muda');
    assert.equal(agosto.incomeRecurring, 495321);
    assert.equal(agosto.incomeVariable, 7000);
  });
}
