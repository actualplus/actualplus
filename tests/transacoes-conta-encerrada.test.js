'use strict';
// Conta encerrada sai só das transferências: despesa/receita dela seguem o perímetro de
// `flowPerimeterSql` (Dashboard, Plano, Relatórios) e, portanto, também entram nos totais
// de Transações. Fixture própria: o Fluxo do Dashboard mede o caixa por outro perímetro.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-conta-encerrada-'));
const dbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.directDbPath = dbPath;
config.actualBudget.contas = [...config.actualBudget.contas, { id: 'cartao', rotulo: 'Cartão', papel: 'cartao' },
  { id: 'emprestimo', rotulo: 'Empréstimo', papel: 'emprestimo' }];
config.actualBudget.accounts = [...config.actualBudget.accounts, { id: 'cartao', name: 'Cartão' }];
config.actualBudget.fixedCategories = ['Moradia', 'Encargos'];
config.actualBudget.guiltFreeCategories = ['Pessoal'];

const { buildFixture } = require('./_um-numero-fixture.js');
const { auditMonth, findDivergences } = require('../tools/auditoria-valores.js');
const { classifyTransaction } = require('../actual/fluxo.js');

buildFixture(dbPath, { budgetType: 'tracking' });
const db = new Database(dbPath);
db.prepare(`INSERT INTO transactions (id, acct, category, amount, description, notes, date, transferred_id, sort_order)
  VALUES ('despesa-antiga', 'antiga', 'c_mercado', -1700, NULL, 'despesa-antiga', 20260823, NULL, 0)`).run();
// Pagamento de dívida categorizado, feito pela conta que depois foi encerrada.
db.prepare(`INSERT INTO transactions (id, acct, category, amount, description, notes, date, transferred_id, sort_order)
  VALUES ('divida-antiga', 'antiga', 'c_iof', -2300, 'p_emp', 'divida-antiga', 20260824, 'divida-antiga-par', 0),
    ('divida-antiga-par', 'emprestimo', NULL, 2300, 'p_antiga', 'divida-antiga-par', 20260824, 'divida-antiga', 0)`).run();
db.close();
test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

test('despesa em conta encerrada soma igual em Transações e no Dashboard/Plano', t => {
  const now = new Date(2026, 8, 15, 12);
  t.mock.timers.enable({ apis: ['Date'], now });
  const audit = auditMonth('2026-08', { now });
  const resumo = JSON.stringify(audit);
  for (const subject of ['despesa', 'saidas', 'resultado']) {
    assert.equal(findDivergences({ [subject]: audit[subject] }).length, 0, `${subject}: ${resumo}`);
  }
  // A despesa e o pagamento de dívida da conta encerrada estão de fato nos três lados
  // (203346 = 199346 + 1700 + 2300).
  for (const source of ['Plano / Dashboard', 'Relatórios · barra', 'Relatórios · grade']) {
    assert.equal(audit.despesa[source], 203346, resumo);
  }
  assert.equal(audit.saidas['Transações'], 273179, resumo);
});

test('classifyTransaction: conta encerrada só tira transferência; despesa e receita seguem o perímetro', () => {
  const base = { offBudget: false, accountClosed: true, accountName: 'Antiga', counterparty: null, groupName: 'Moradia', isIncome: 0 };
  assert.equal(classifyTransaction(base), 'despesa');
  assert.equal(classifyTransaction({ ...base, isIncome: 1 }), 'receita');
  assert.equal(classifyTransaction({ ...base, counterparty: { offBudget: false, closed: false, name: 'Reserva' } }), 'fora');
  assert.equal(classifyTransaction({ ...base, groupName: '🔄 Xfers' }), 'fora');
  const divida = { id: 'emprestimo', offBudget: true, closed: false, name: 'Empréstimo' };
  assert.equal(classifyTransaction({ ...base, counterparty: divida }), 'despesa');
  assert.equal(classifyTransaction({ ...base, accountClosed: false, groupName: '🔄 Xfers' }), 'transferencia');
});
