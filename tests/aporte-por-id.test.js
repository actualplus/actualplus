'use strict';
// Aporte é a categoria CONFIGURADA: referência por ID vale só para aquele ID (ou o
// destino da fusão); só a configuração em texto casa por nome. Dados fictícios.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-aporte-id-'));
config.actualBudget.directDbPath = path.join(tmpDir, 'db.sqlite');
test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const { criarOrcamento } = require('./_natureza-fixture.js');
const { aporteCategoryIds, resolveAporteCategoryIds } = require('../actual/classificacao.js');
const { fetchContributionCategoryIds } = require('../actual/cash-events.js');
const { fetchMonthExclusions } = require('../actual/budget.js');
const { executores } = require('../daemon/ferramentas/modulos/20-resumo-mes.js');

const NOW = new Date(2026, 8, 15, 12);
const POR_ID = { id: 'c_invest', rotulo: 'Investimentos', tipo: 'categoria' };

/** Aponta a configuração de aporte para `investimento` durante o teste. */
function configurar(t, investimento, reserva = '') {
  const ab = config.actualBudget;
  const original = [ab.investmentCategoryName, ab.savingsCategoryName];
  ab.investmentCategoryName = investimento;
  ab.savingsCategoryName = reserva;
  t.after(() => { [ab.investmentCategoryName, ab.savingsCategoryName] = original; });
}

/** Orçamento com uma homônima de "Investimentos" no grupo Moradia, criada ANTES da
 * configurada, para quem casa por nome pegar a errada. */
function orcamentoComHomonima() {
  fs.rmSync(config.actualBudget.directDbPath, { force: true });
  const orcamento = criarOrcamento(config.actualBudget.directDbPath);
  orcamento.db.exec(`DELETE FROM categories WHERE id = 'c_invest';
    INSERT INTO categories (id, name, cat_group, is_income, hidden)
      VALUES ('c_hom', 'Investimentos', 'g_casa', 0, 0), ('c_invest', 'Investimentos', 'g_guardar', 0, 0);
    INSERT INTO category_mapping (id, transferId) VALUES ('c_hom', 'c_hom')`);
  return orcamento;
}

function gastos() {
  const orcamento = orcamentoComHomonima();
  orcamento.add('aporte', 'cc', -30000, 20260818, { category: 'c_invest' });
  orcamento.add('homonima', 'cc', -7000, 20260819, { category: 'c_hom' });
  orcamento.db.close();
}

const readonly = fn => {
  const Database = require('better-sqlite3');
  const db = new Database(config.actualBudget.directDbPath, { readonly: true });
  try { return fn(db); } finally { db.close(); }
};

const cat = (id, name, field, value) => ({ id, name, budgeted: 0, balance: 0, [field]: value });

async function resumo(raw) {
  return executores.resumo_mes({ today: () => '2026-09-15', budgetMonth: async () => raw,
    monthExclusions: async month => fetchMonthExclusions(month, NOW) }, { mes: '2026-08' });
}

test('homônima: só a categoria configurada por ID é aporte', t => {
  configurar(t, POR_ID);
  gastos();
  readonly(db => {
    assert.deepEqual([...aporteCategoryIds(db)], ['c_invest']);
    assert.deepEqual(resolveAporteCategoryIds(db), { investment: ['c_invest'], savings: [] });
  });
  assert.deepEqual([...fetchContributionCategoryIds()], ['c_invest']);
});

test('homônima: a despesa dela continua em Mês, Relatórios e agregar', t => {
  configurar(t, POR_ID);
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  gastos();
  const historico = require('../actual/historico.js');
  assert.equal(historico.fetchMonthlyProjection('2026-08').total.expense, 7000);
  assert.equal(historico.fetchMonthSummary('2026-08').totalExpenses, 7000);
  const txns = require('../actual/insights.js').fetchMonthTransactions('2026-08');
  const { total } = require('../actual/pergunte.js').summarizeSpending(txns,
    { flow: 'despesa', from: '2026-08-01', to: '2026-08-31', include: [] });
  assert.equal(Math.abs(total), 7000);
});

test('homônima: a despesa dela continua nos totais do resumo_mes', async t => {
  configurar(t, POR_ID);
  gastos();
  const result = await resumo({ budgetMode: 'tracking', totalBudgeted: 0, totalIncome: 0,
    totalSpent: -37000, totalBalance: 0, categoryGroups: [
      { name: 'Moradia', categories: [cat('c_hom', 'Investimentos', 'spent', -7000)] },
      { name: 'Guardar', categories: [cat('c_invest', 'Investimentos', 'spent', -30000)] }] });
  assert.equal(result.totals.spent, -70);
});

test('homônima: a Projeção não põe a despesa dela no pilar de investimentos', t => {
  configurar(t, POR_ID);
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  gastos();
  const forecast = require('../actual/forecast.js');
  const data = readonly(db => forecast.fetchBudgetForecastData(
    { endMonth: '2026-11', nMonths: 6, horizonMonths: 6 }, db));
  assert.deepEqual(data.investSavCats.map(c => c.id), ['c_invest']);
  const sets = forecast._bucketSetsForecast(data.expCats, data.investSavCats,
    { investmentCategoryName: 'Investimentos' }, data.aporteCategoryIds);
  assert.deepEqual([...sets.inv], ['c_invest']);
});

test('texto: casa por nome sem diferenciar maiúsculas, acento incluído', t => {
  configurar(t, 'INVESTIMENTOS', 'emergência');
  const orcamento = orcamentoComHomonima();
  orcamento.db.exec("UPDATE categories SET name = 'EMERGÊNCIA' WHERE id = 'c_reserva'");
  assert.deepEqual(resolveAporteCategoryIds(orcamento.db),
    { investment: ['c_hom', 'c_invest'], savings: ['c_reserva'] });
  orcamento.db.close();
});

test('ID: categoria renomeada continua sendo aporte', t => {
  configurar(t, POR_ID);
  const orcamento = orcamentoComHomonima();
  orcamento.db.exec("UPDATE categories SET name = 'Carteira' WHERE id = 'c_invest'");
  assert.deepEqual([...aporteCategoryIds(orcamento.db)], ['c_invest']);
  orcamento.db.close();
});

test('ID: categoria fundida vale pelo destino', t => {
  configurar(t, POR_ID);
  const orcamento = orcamentoComHomonima();
  orcamento.db.exec(`UPDATE categories SET tombstone = 1 WHERE id = 'c_invest';
    UPDATE category_mapping SET transferId = 'c_reserva' WHERE id = 'c_invest'`);
  assert.deepEqual([...aporteCategoryIds(orcamento.db)].sort(), ['c_invest', 'c_reserva']);
  orcamento.db.close();
});

test('ID inexistente não cai na homônima do rótulo', t => {
  configurar(t, { id: 'sumiu', rotulo: 'Investimentos', tipo: 'categoria' });
  const orcamento = orcamentoComHomonima();
  assert.deepEqual(resolveAporteCategoryIds(orcamento.db), { investment: [], savings: [] });
  orcamento.db.close();
});

test('resumo_mes: saldo inicial em categoria já fora do total não é descontado de novo', async t => {
  configurar(t, POR_ID);
  const orcamento = orcamentoComHomonima();
  orcamento.add('aporte', 'cc', -30000, 20260818, { category: 'c_invest' });
  orcamento.add('abre-aporte', 'cc', -5000, 20260802, { category: 'c_invest', flag: 1 });
  orcamento.add('abre-xfer', 'cc', -2000, 20260802, { category: 'c_emprestimo', flag: 1 });
  orcamento.add('aluguel', 'cc', -100000, 20260810, { category: 'c_casa' });
  orcamento.db.close();
  const result = await resumo({ budgetMode: 'tracking', totalBudgeted: 0, totalIncome: 0,
    totalSpent: -137000, totalBalance: 0, categoryGroups: [
      { name: 'Moradia', categories: [cat('c_casa', 'Aluguel', 'spent', -100000)] },
      { name: '🔄 Xfers', categories: [cat('c_emprestimo', 'Empréstimos', 'spent', -2000)] },
      { name: 'Guardar', categories: [cat('c_invest', 'Investimentos', 'spent', -35000)] }] });
  assert.equal(result.totals.spent, -1000);
  // A linha do grupo de transferência segue como o Actual informa; a do aporte perde a abertura.
  assert.deepEqual(result.rows.map(row => row.spent), [-1000, -20, -300]);
});

test('texto: aporte sem vínculo em duas categorias sai do caixa projetado uma vez', t => {
  configurar(t, 'Investimentos');
  const { contas } = config.actualBudget;
  config.actualBudget.contas = [{ id: 'inv', rotulo: 'Investimentos', papel: 'investimento' }];
  t.after(() => { config.actualBudget.contas = contas; });
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const orcamento = orcamentoComHomonima();
  orcamento.add('sal', 'cc', 500000, 20260902, { category: 'c_sal' });
  orcamento.add('aluguel', 'cc', -200000, 20260903, { category: 'c_casa' });
  orcamento.add('abre', 'cc', 14000, 20260901, { category: 'c_sal', flag: 1 });
  orcamento.add('solto', 'cc', -30000, 20260904, { category: 'c_invest' });
  orcamento.add('solto-hom', 'cc', -7000, 20260905, { category: 'c_hom' });
  orcamento.transfer('vinculado', 'cc', 'inv', -11000, 20260906, 'c_invest');
  orcamento.transfer('parcela', 'cc', 'emp', -900, 20260907);
  orcamento.db.close();
  const forecast = require('../actual/forecast.js');
  const data = readonly(db => forecast.fetchBudgetForecastData(
    { nMonths: 6, horizonMonths: 6 }, db));
  const aportes = data.investSavCats.reduce((s, c) => s + data.catData[c.id].fc[202609], 0);
  assert.equal(aportes, 48000);
  assert.equal(data.transferencias[202609], -900);
  assert.deepEqual(data.transferenciasItens[202609].map(item => item.amount), [-900]);
  assert.equal(data.aberturaNoMes + data.incFcHybrid[202609] - data.totExpFcHybrid[202609]
    - aportes + data.transferencias[202609], 265100);
});

test('texto: aporte sem vínculo em categoria oculta fica em Transferências, com o item', t => {
  configurar(t, 'Investimentos');
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const orcamento = orcamentoComHomonima();
  orcamento.db.exec("UPDATE categories SET hidden = 1 WHERE id = 'c_hom'");
  orcamento.add('solto-hom', 'cc', -7000, 20260905, { category: 'c_hom' });
  orcamento.db.close();
  const forecast = require('../actual/forecast.js');
  const data = readonly(db => forecast.fetchBudgetForecastData(
    { nMonths: 6, horizonMonths: 6 }, db));
  assert.equal(data.totExpFcHybrid[202609], 0);
  assert.equal(data.transferencias[202609], -7000);
  assert.deepEqual(data.transferenciasItens[202609].map(item => item.amount), [-7000]);
});
