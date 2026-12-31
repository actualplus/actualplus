'use strict';
require('./_setup');

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { criarOrcamento } = require('./_natureza-fixture.js');
const { workTripBalance, monthlyWorkTrips } = require('../actual/viagens.js');
const config = require('../config/config.js');

const settings = {
  travelAllowanceCategory: { id: 'c_sal', rotulo: 'Rótulo antigo da diária' },
  workTravelCategory: { id: 'c_casa', rotulo: 'Rótulo antigo da viagem' },
};
const month = n => ({ from: 20260001 + n * 100, to: 20260101 + n * 100 });
const totals = (allowance, reimbursement, grossExpense, balance) =>
  ({ allowance, reimbursement, grossExpense, balance, hasActivity: true });

function budget(t, file = ':memory:') {
  const fixture = criarOrcamento(file);
  t.after(() => fixture.db.close());
  return fixture;
}

function configure(t, extra = {}) {
  const active = config.actualBudget;
  const options = { ...settings, ...extra };
  const original = Object.fromEntries(Object.keys(options).map(key => [key, active[key]]));
  Object.assign(active, options);
  t.after(() => Object.assign(active, original));
}

test('diária sem gasto e estorno na mesma natureza', t => {
  const { db, add } = budget(t);
  add('diaria', 'cc', 300021, 20260110, { category: 'c_sal' });
  add('estorno', 'cc', -21, 20260110, { category: 'c_sal' });
  assert.deepEqual(workTripBalance(db, month(1), settings), totals(300000, 0, 0, 300000));
});

test('gasto, reembolso em outro mês, parcela e acumulado em centavos', t => {
  const { db, add } = budget(t);
  configure(t);
  add('dez-anterior', 'cc', 98765, 20251231, { category: 'c_sal' });
  add('diaria', 'cc', 300003, 20260110, { category: 'c_sal' });
  add('transporte', 'cc', -120007, 20260212, { category: 'c_casa' });
  add('reembolso', 'cc', 40011, 20260302, { category: 'c_casa' });
  add('hotel-2-de-4', 'cartao', -2123, 20260403, { category: 'c_casa' });
  add('posterior', 'cc', 700123, 20260501, { category: 'c_sal' });
  const results = [1, 2, 3, 4].map(n => monthlyWorkTrips(db, month(n)));
  assert.deepEqual(results, [
    { ...totals(300003, 0, 0, 300003), yearToDate: 300003 },
    { ...totals(0, 0, 120007, -120007), yearToDate: 179996 },
    { ...totals(0, 40011, 0, 40011), yearToDate: 220007 },
    { ...totals(0, 0, 2123, -2123), yearToDate: 217884 },
  ]);
  const period = workTripBalance(db, { from: month(1).from, to: month(4).to }, settings);
  assert.equal(period.balance, results.reduce((sum, row) => sum + row.balance, 0));
  assert.equal(period.balance, results[3].yearToDate);
  assert.equal(monthlyWorkTrips(db, month(6)), null, 'acumulado sem movimento no mês fica oculto');
});

test('reembolso em divisão, fusão de categoria, homônima e perímetro do fluxo', t => {
  const { db, add, transfer } = budget(t);
  db.exec(`INSERT INTO categories (id, name, cat_group, is_income, hidden)
    VALUES ('c_homonima', 'Aluguel', 'g_oculto', 0, 0)`);
  const date = 20260207;
  add('diaria', 'cc', 300000, date, { category: 'c_sal' });
  add('gasto', 'cc', -120000, date, { category: 'c_casa_antiga' });
  add('pai', 'cc', 42000, date, { category: 'c_casa_antiga', isParent: 1 });
  add('filho-viagem', 'cc', 40000, date, { category: 'c_casa_antiga', isChild: 1, parent: 'pai' });
  add('filho-outro', 'cc', 2000, date, { category: 'c_homonima', isChild: 1, parent: 'pai' });
  add('abertura', 'cc', 80000, date, { category: 'c_casa', flag: 1 });
  add('fora', 'fora', -50000, date, { category: 'c_casa' });
  add('usd', 'usd', 50000, date, { category: 'c_sal' });
  transfer('transferencia', 'cc', 'cartao', -60000, date, 'c_casa');
  const oldCategory = { ...settings, workTravelCategory: { id: 'c_casa_antiga', rotulo: 'Aluguel' } };
  assert.deepEqual(workTripBalance(db, month(2), oldCategory), totals(300000, 40000, 120000, 220000));
});

test('sem as duas categorias por ID, ou se a categoria foi removida, não há resumo', t => {
  const { db, add } = budget(t);
  add('diaria', 'cc', 300000, 20260110, { category: 'c_sal' });
  assert.equal(workTripBalance(db, month(1), { ...settings, workTravelCategory: null }), null);
  assert.equal(workTripBalance(db, month(1), { ...settings, travelAllowanceCategory: null }), null);
  assert.equal(workTripBalance(db, month(1), { ...settings, workTravelCategory: 'Categoria inexistente' }), null);
  assert.equal(workTripBalance(db, month(1), {
    ...settings, workTravelCategory: { id: 'apagada', rotulo: 'Aluguel' },
  }), null);
  assert.equal(workTripBalance(db, month(1), {
    ...settings, workTravelCategory: { id: 'g_casa', rotulo: 'Moradia', tipo: 'grupo' },
  }), null, 'referência a grupo não vale');
});

test('nome literal único e vivo vale como o ID, sem diferenciar maiúsculas, em centavos', t => {
  const { db, add } = budget(t);
  add('diaria', 'cc', 300013, 20260110, { category: 'c_sal' });
  add('gasto', 'cc', -120007, 20260110, { category: 'c_casa' });
  add('reembolso', 'cc', 40011, 20260110, { category: 'c_casa' });
  const porNome = workTripBalance(db, month(1), {
    travelAllowanceCategory: 'salário',
    workTravelCategory: 'ALUGUEL',
  });
  assert.deepEqual(porNome, totals(300013, 40011, 120007, 220017));
  assert.deepEqual(porNome, workTripBalance(db, month(1), settings));
});

test('nome ambíguo no orçamento não escolhe uma categoria em silêncio', t => {
  const { db, add } = budget(t);
  db.exec(`INSERT INTO categories (id, name, cat_group, is_income, hidden)
    VALUES ('c_aluguel_outro', 'aluguel', 'g_oculto', 0, 0)`);
  add('diaria', 'cc', 300000, 20260110, { category: 'c_sal' });
  add('gasto', 'cc', -120000, 20260110, { category: 'c_casa' });
  assert.equal(workTripBalance(db, month(1), {
    travelAllowanceCategory: 'Salário',
    workTravelCategory: 'Aluguel',
  }), null);
});

test('o Executivo recebe o saldo do mês relatado e o acumulado, sem mudar a despesa líquida', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-viagens-'));
  const file = path.join(dir, 'db.sqlite');
  const { db, add } = criarOrcamento(file);
  try {
    add('diaria', 'cc', 300000, 20260109, { category: 'c_sal' });
    add('gasto', 'cc', -120000, 20260209, { category: 'c_casa' });
    add('reembolso', 'cc', 40000, 20260210, { category: 'c_casa' });
  } finally { db.close(); }
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  configure(t, { directDbPath: file });
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 5, 1, 12) });

  const { fetchExecutiveReportData } = require('../actual/reports.js');
  const result = fetchExecutiveReportData(2026, 2);
  assert.equal(result.despesas.operationalTotal, 80000);
  assert.deepEqual(result.workTrips, { ...totals(0, 40000, 120000, -80000), yearToDate: 220000 });
  assert.equal(fetchExecutiveReportData(2026, 3).workTrips, null);
});

test('a Revisão anual soma em centavos as mesmas viagens dos Executivos mensais', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-viagens-ano-'));
  const file = path.join(dir, 'db.sqlite');
  const { db, add } = criarOrcamento(file);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  configure(t, { directDbPath: file });
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-05T22:00:00-03:00') });
  add('anterior', 'cc', 98_765, 20251231, { category: 'c_sal' });
  add('diaria', 'cc', 300_003, 20260101, { category: 'c_sal' });
  add('gasto', 'cc', -120_007, 20260212, { category: 'c_casa' });
  add('reembolso', 'cc', 40_011, 20261231, { category: 'c_casa' });
  add('posterior', 'cc', 70_013, 20270101, { category: 'c_sal' });

  const { fetchExecutiveReportData } = require('../actual/reports.js');
  const { readAnnualSummary } = require('../actual/resumo-anual.js');
  const months = Array.from({ length: 12 }, (_, i) => fetchExecutiveReportData(2026, i + 1).workTrips).filter(Boolean);
  const annual = readAnnualSummary(db, 2026, { includeWorkTrips: true });
  assert.deepEqual(annual.workTrips, totals(300_003, 40_011, 120_007, 220_007));
  for (const key of ['allowance', 'reimbursement', 'grossExpense', 'balance']) {
    assert.equal(annual.workTrips[key], months.reduce((sum, row) => sum + row[key], 0), key);
  }
  add('sem-viagem', 'cc', -1234, 20240102, { category: null });
  assert.equal(readAnnualSummary(db, 2024, { includeWorkTrips: true }).workTrips, null);
  config.actualBudget.travelAllowanceCategory = null;
  assert.equal(readAnnualSummary(db, 2026, { includeWorkTrips: true }).workTrips, null);
});
