'use strict';
// Ferramenta MCP `plano`: orçamento explícito, alvo derivado e natureza do valor, com o motor real
// do relatório mensal sobre um orçamento sintético em memória (centavos).
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');
const { fetchMonthlySpendingReport } = require('../actual/insights.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources } = require('./_mcp-fixture.js');
const { NATUREZAS, comNatureza } = require('../daemon/ferramentas/natureza.js');

const MONTH = '2026-05';
const PLAN = Object.freeze({
  ...config.actualBudget, transferGroupPatterns: ['xfer'], fixedCategories: ['Moradia'], guiltFreeCategories: ['Lazer'],
  fixedRefs: undefined, guiltFreeRefs: undefined, investmentCategoryName: 'Aporte', savingsCategoryName: 'Colchao',
  fixedRatioMax: 0.6, guiltFreeRatioMax: 0.2, investmentRatioMin: 0.1, savingsRatioMin: 0.05,
});

function budgetDb(mode = 'tracking') {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER, tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE transactions (id TEXT, amount INTEGER, date INTEGER, category TEXT, tombstone INTEGER DEFAULT 0, isParent INTEGER, transferred_id TEXT, acct TEXT, description TEXT, imported_description TEXT, notes TEXT, sort_order INTEGER DEFAULT 0);
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE payees (id TEXT, name TEXT, transfer_acct TEXT);
    CREATE TABLE v_schedules (tombstone INTEGER DEFAULT 0, completed INTEGER DEFAULT 0, _amount INTEGER, _actions TEXT, _date TEXT, next_date INTEGER,
      posts_transaction INTEGER DEFAULT 0, _conditions TEXT);
    CREATE TABLE reflect_budgets (id TEXT, category TEXT, month INTEGER, amount INTEGER);
    CREATE TABLE zero_budgets (id TEXT, category TEXT, month INTEGER, amount INTEGER);
    CREATE TABLE preferences (id TEXT, value TEXT);
  `);
  db.prepare("INSERT INTO preferences VALUES ('budgetType', ?)").run(mode);
  const group = db.prepare('INSERT INTO category_groups (id, name, is_income) VALUES (?,?,?)');
  for (const row of [['g-inc', 'Receitas', 1], ['g-fix', 'Moradia', 0], ['g-free', 'Lazer', 0], ['g-save', 'Futuro', 0]]) group.run(...row);
  const category = db.prepare('INSERT INTO categories (id, name, cat_group, is_income) VALUES (?,?,?,?)');
  for (const row of [['c-inc', 'Salario', 'g-inc', 1], ['c-fix', 'Aluguel', 'g-fix', 0], ['c-free', 'Cinema', 'g-free', 0],
    ['c-inv', 'Aporte', 'g-save', 0], ['c-res', 'Colchao', 'g-save', 0]]) category.run(...row);
  db.prepare('INSERT INTO accounts (id, name) VALUES (?,?)').run('a1', 'Conta');
  db.prepare('INSERT INTO transactions (id, amount, date, category, isParent, acct) VALUES (?,?,?,?,0,?)').run('t1', 1000000, 20260505, 'c-inc', 'a1');
  return db;
}

/** @param {any} db @param {string} table @param {[string, number][]} rows */
function allocate(db, table, rows) {
  const insert = db.prepare(`INSERT INTO ${table} (id, category, month, amount) VALUES (?,?,202605,?)`);
  for (const [category, amount] of rows) insert.run(`b-${category}`, category, amount);
}

function scheduleAporte(db, category, amount) {
  db.prepare('INSERT INTO v_schedules (_amount, _actions, _date, next_date) VALUES (?,?,?,?)')
    .run(-amount, JSON.stringify([{ op: 'set', field: 'category', value: category }]), '2026-05-10', 20260510);
}

function envelopeSnapshot(allocations) {
  const category = (id, name, allocated) => ({ id, name, allocated, netActivity: 0, balance: allocated ?? null,
    carriedIn: allocated === null ? null : 0, capacity: allocated, overspentAmount: 0, state: null });
  return { mode: 'envelope', month: MONTH, available: true, totals: { toBudget: 0, allocated: 0 }, groups: [
    { id: 'g-inc', categories: [category('c-inc', 'Salario', null)] },
    { id: 'g-all', categories: ['c-fix', 'c-free', 'c-inv', 'c-res'].map(id => category(id, id, allocations[id] ?? 0)) },
  ] };
}

/** Executa a ferramenta sobre o relatório real, na forma que `_buildPlanoData` entrega. */
async function plano(db, options = {}) {
  const report = fetchMonthlySpendingReport(MONTH, db, 0, { planConfig: PLAN, referenceDate: new Date(2026, 5, 12),
    payslipDoc: null, contractsDoc: null, includeAccounts: false, ...options });
  const data = { ...report, regime: 'closed', allocation: options.allocation ?? null };
  const result = await runTool({ ...fakeSources(), plano: async () => data }, 'plano', { mes: MONTH });
  db.close();
  return result;
}

test('natureza: vocabulário fechado e valor ausente vira unavailable com motivo', () => {
  assert.deepEqual([...NATUREZAS], ['observed', 'budgeted', 'scheduled', 'estimated', 'target_derived', 'simulated', 'unavailable']);
  assert.deepEqual(comNatureza(0, 'budgeted'), { valor: 0, natureza: 'budgeted' });
  assert.deepEqual(comNatureza(null, 'budgeted', 'sem_orcamento'), { valor: null, natureza: 'unavailable', motivo: 'sem_orcamento' });
  assert.deepEqual(comNatureza(undefined, 'observed'), { valor: null, natureza: 'unavailable', motivo: 'sem_dado' });
  assert.throws(() => comNatureza(1, 'inventada'), /natureza desconhecida/);
});

test('F01.3: aporte por piso sai target_derived/piso e não como orçamento explícito', async () => {
  const result = await plano(budgetDb());
  assert.deepEqual(result.pilares.investimentos.alvo, { valor: 1000, natureza: 'target_derived', tipo: 'piso', percentual: 10 });
  assert.deepEqual(result.pilares.investimentos.orcamentoExplicito, { valor: null, natureza: 'unavailable', motivo: 'sem_orcamento' });
  assert.equal(result.blocos.investimentos.orcado, 1000, 'o campo legado continua igual');
});

test('aporte agendado acima do piso sai como agendado, sem percentual', async () => {
  const db = budgetDb();
  scheduleAporte(db, 'c-res', 90000);
  const result = await plano(db);
  assert.deepEqual(result.pilares.reserva.alvo, { valor: 900, natureza: 'target_derived', tipo: 'agendado' });
});

test('sem piso nem agendamento não há alvo', async () => {
  const result = await plano(budgetDb(), { planConfig: { ...PLAN, savingsRatioMin: 0 } });
  assert.deepEqual(result.pilares.reserva.alvo, { valor: null, natureza: 'unavailable', tipo: null, motivo: 'sem_piso_nem_agendamento' });
});

test('Tracking: orçamento ausente sai null, zero explícito sai 0 e o orçado soma por pilar', async () => {
  const db = budgetDb();
  allocate(db, 'reflect_budgets', [['c-fix', 250000], ['c-free', 0], ['c-inv', 30000]]);
  const result = await plano(db);
  assert.deepEqual(result.pilares.fixos.orcamentoExplicito, { valor: 2500, natureza: 'budgeted' });
  assert.deepEqual(result.pilares.gastoLivre.orcamentoExplicito, { valor: 0, natureza: 'budgeted' });
  assert.deepEqual(result.pilares.investimentos.orcamentoExplicito, { valor: 300, natureza: 'budgeted' });
  assert.deepEqual(result.pilares.reserva.orcamentoExplicito, { valor: null, natureza: 'unavailable', motivo: 'sem_orcamento' });
  assert.equal(result.pilares.fixos.alvo, null, 'Fixos tem teto, não alvo de aporte');
  assert.equal(result.pilares.gastoLivre.alvo, null);
});

test('pilar de aporte sem categoria no orçamento diz o motivo', async () => {
  const result = await plano(budgetDb(), { planConfig: { ...PLAN, savingsCategoryName: 'Inexistente' } });
  assert.equal(result.pilares.reserva.orcamentoExplicito.motivo, 'sem_categoria');
});

test('parcelas da receita-base trazem a natureza e o orçado de receita ausente sai null', async () => {
  const result = await plano(budgetDb());
  assert.deepEqual(result.receitaBase.parcelas, {
    recebida: { valor: 10000, natureza: 'observed' },
    agendada: { valor: 0, natureza: 'scheduled' },
    orcada: { valor: null, natureza: 'unavailable', motivo: 'sem_orcamento' },
    mediana: { valor: null, natureza: 'unavailable', motivo: 'sem_dado' },
  });
  assert.equal(result.receitaBase.orcada, 0, 'o campo legado continua 0');
  const db = budgetDb();
  allocate(db, 'reflect_budgets', [['c-inc', 900000]]);
  assert.deepEqual((await plano(db)).receitaBase.parcelas.orcada, { valor: 9000, natureza: 'budgeted' });
});

test('Envelope: alocação e zero explícito saem como orçamento; receita não se aplica', async () => {
  const db = budgetDb('envelope');
  allocate(db, 'zero_budgets', [['c-fix', 200000], ['c-free', 0]]);
  const result = await plano(db, { budgetSnapshot: envelopeSnapshot({ 'c-fix': 200000 }) });
  assert.equal(result.budgetMode, 'envelope');
  assert.deepEqual(result.pilares.fixos.orcamentoExplicito, { valor: 2000, natureza: 'budgeted' });
  assert.deepEqual(result.pilares.gastoLivre.orcamentoExplicito, { valor: 0, natureza: 'budgeted' });
  assert.equal(result.pilares.reserva.orcamentoExplicito.motivo, 'sem_orcamento');
  assert.deepEqual(result.receitaBase.parcelas.orcada, { valor: null, natureza: 'unavailable', motivo: 'nao_se_aplica' });
  assert.equal(result.pilares.investimentos.alvo.tipo, 'piso');
});

test('Envelope sem snapshot: o orçamento sai indisponível, nunca 0', async () => {
  const db = budgetDb('envelope');
  const result = await plano(db, { budgetSnapshot: { mode: 'envelope', available: false, unavailableReason: 'api_offline' } });
  const { ponte, ...pillars } = result.pilares;
  assert.equal(ponte.residual, null);
  for (const pillar of Object.values(pillars)) {
    assert.deepEqual(pillar.orcamentoExplicito, { valor: null, natureza: 'unavailable', motivo: 'orcamento_indisponivel' });
  }
});

test('mês sem plano calculado traz os campos novos como indisponíveis', async () => {
  const empty = { regime: 'closed', income: {}, expenses: null, pillars: {} };
  const result = await runTool({ ...fakeSources(), plano: async () => empty }, 'plano', { mes: MONTH });
  assert.deepEqual(result.pilares.investimentos.orcamentoExplicito, { valor: null, natureza: 'unavailable', motivo: 'sem_dado' });
  assert.equal(result.pilares.investimentos.alvo.natureza, 'unavailable');
});

for (const missing of [[], ['investment'], ['savings'], ['investment', 'savings']]) {
  test(`Plano, histórico Big 4, folga e MCP com pilares ausentes: ${missing.join(', ') || 'nenhum'}`, async () => {
    const db = budgetDb();
    db.exec(`INSERT INTO accounts (id, name, offbudget) VALUES ('inv', 'Investimentos', 1), ('sav', 'Economias', 1);
      INSERT INTO transactions (id, amount, date, category, transferred_id, acct) VALUES
        ('fixo', -123456, 20260507, 'c-fix', NULL, 'a1'),
        ('saida-inv', -120001, 20260509, 'c-inv', 'entrada-inv', 'a1'),
        ('entrada-inv', 120001, 20260509, NULL, 'saida-inv', 'inv'),
        ('saida-sav', -80003, 20260511, 'c-res', 'entrada-sav', 'a1'),
        ('entrada-sav', 80003, 20260511, NULL, 'saida-sav', 'sav');`);
    scheduleAporte(db, 'c-res', 80003);
    const planConfig = { ...PLAN,
      investmentAccountName: missing.includes('investment') ? '' : 'Investimentos',
      savingsAccountName: missing.includes('savings') ? '' : 'Economias',
    };
    const { buildAllocationSummary, computeSavingsRateTarget } = require('../actual/insights.js');
    const { _monthResultFromReport } = require('../actual/big4.js');
    const report = fetchMonthlySpendingReport(MONTH, db, 0, { planConfig,
      referenceDate: new Date(2026, 5, 12), payslipDoc: null, contractsDoc: null, includeAccounts: false });
    const allocation = buildAllocationSummary(report);
    const big4 = _monthResultFromReport(report, planConfig);
    const result = await plano(db, { planConfig, allocation });
    assert.equal(report.income.received, 1000000);
    assert.equal(report.expenses.total, 123456);
    let uses = report.expenses.total;
    const expected = /** @type {const} */ ([
      ['investment', 'investimento', 'investimentos', 120001, 100000],
      ['savings', 'reserva', 'reserva', 80003, 80003],
    ]);
    for (const [key, zone, mcp, amount, target] of expected) {
      if (missing.includes(key)) {
        assert.equal(report[zone].budgeted, null);
        assert.equal(report.pillars[key].reason, 'not_configured');
        assert.equal(big4[key].amount, null);
        assert.equal(big4[key].ok, null);
        assert.equal(result.blocos[mcp].realizado, null);
        assert.equal(result.pilares[mcp].alvo, null);
        assert.equal(result.pilares[mcp].configurarEm, '/configuracao?aba=contas');
        assert.equal(result.composicao.usos[mcp], null);
        assert.equal(result.pilares.ponte.parcelas.some(p => p.rotulo === mcp), false);
      } else {
        uses += amount;
        assert.equal(report.pillars[key].amount, amount);
        assert.equal(big4[key].targetAmount, target);
        assert.equal(result.pilares[mcp].alvo.valor, target / 100);
        assert.equal(result.pilares[mcp].alvo.natureza, 'target_derived');
        assert.equal(result.composicao.usos[mcp], amount / 100);
      }
    }
    assert.equal(allocation.signedUses, uses);
    assert.equal(allocation.unallocated, 1000000 - uses);
    if (missing.length === 2) assert.equal(computeSavingsRateTarget(report), null);
  });
}
