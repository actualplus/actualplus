'use strict';
// Ferramenta MCP `plano`: ponte da receita-base e dos pilares com residual, sobre o motor real do
// relatório mensal e um orçamento sintético (centavos).
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const config = require('../config/config.js');
const { fetchMonthlySpendingReport, buildAllocationSummary } = require('../actual/insights.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources } = require('./_mcp-fixture.js');

const MONTH = '2026-05';
const CLOSED = new Date(2026, 5, 12);
const CURRENT = new Date(2026, 4, 12);
const PLAN = Object.freeze({
  ...config.actualBudget, transferGroupPatterns: ['xfer'], fixedCategories: ['Moradia'], guiltFreeCategories: ['Lazer'],
  fixedRefs: undefined, guiltFreeRefs: undefined, investmentCategoryName: 'Aporte', savingsCategoryName: 'Colchao',
  fixedRatioMax: 0.6, guiltFreeRatioMax: 0.2, investmentRatioMin: 0.1, savingsRatioMin: 0.05,
  recurringIncomeCategories: [], recurringIncomeRefs: undefined,
});

const SCHEMA = `
  CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER, tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
  CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
  CREATE TABLE transactions (id TEXT, amount INTEGER, date INTEGER, category TEXT, tombstone INTEGER DEFAULT 0, isParent INTEGER, isChild INTEGER, parent_id TEXT, transferred_id TEXT, acct TEXT, description TEXT, imported_description TEXT, notes TEXT, sort_order INTEGER DEFAULT 0, financial_id TEXT);
  CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0);
  CREATE TABLE category_mapping (id TEXT, transferId TEXT);
  CREATE TABLE payees (id TEXT, name TEXT, transfer_acct TEXT);
  CREATE TABLE v_schedules (tombstone INTEGER DEFAULT 0, completed INTEGER DEFAULT 0, _amount INTEGER, _actions TEXT, _date TEXT, next_date INTEGER, posts_transaction INTEGER DEFAULT 0, _conditions TEXT);
  CREATE TABLE reflect_budgets (id TEXT, category TEXT, month INTEGER, amount INTEGER);
  CREATE TABLE zero_budgets (id TEXT, category TEXT, month INTEGER, amount INTEGER);
  CREATE TABLE preferences (id TEXT, value TEXT);
  CREATE VIEW v_transactions AS SELECT id, amount, date, category, tombstone, isParent AS is_parent, transferred_id AS transfer_id,
    acct AS account, sort_order, NULL AS notes, NULL AS imported_payee, NULL AS schedule FROM transactions;
`;

/** Orçamento sintético. `credits`: [data AAAAMMDD, centavos] na categoria de receita. */
function budgetDb({ credits = [[20260505, 2_000_000]], mode = 'tracking', file = ':memory:' } = {}) {
  const db = new Database(file);
  db.exec(SCHEMA);
  db.prepare("INSERT INTO preferences VALUES ('budgetType', ?)").run(mode);
  const group = db.prepare('INSERT INTO category_groups (id, name, is_income) VALUES (?,?,?)');
  for (const row of [['g-inc', 'Receitas', 1], ['g-fix', 'Moradia', 0], ['g-free', 'Lazer', 0], ['g-save', 'Futuro', 0]]) group.run(...row);
  const category = db.prepare('INSERT INTO categories (id, name, cat_group, is_income) VALUES (?,?,?,?)');
  for (const row of [['c-inc', 'Salario', 'g-inc', 1], ['c-fix', 'Aluguel', 'g-fix', 0], ['c-free', 'Cinema', 'g-free', 0],
    ['c-inv', 'Aporte', 'g-save', 0], ['c-res', 'Colchao', 'g-save', 0]]) category.run(...row);
  db.prepare('INSERT INTO accounts (id, name) VALUES (?,?)').run('a1', 'Conta');
  const tx = db.prepare('INSERT INTO transactions (id, amount, date, category, isParent, acct) VALUES (?,?,?,?,0,?)');
  credits.forEach(([date, amount], i) => tx.run(`inc-${i}`, amount, date, 'c-inc', 'a1'));
  tx.run('rent', -500_000, 20260503, 'c-fix', 'a1');
  return db;
}

const rub = (codigo, tipo, valor, natureza) => ({ codigo, descricao: codigo, referencia: null, tipo, valor, natureza, saldoDevedor: null });
function slip(competencia, rubricas, liquido) {
  const sum = tipo => rubricas.filter(r => r.tipo === tipo).reduce((total, r) => total + r.valor, 0);
  return { competencia, tipo: 'mensal', parcela: null, rubricas, totalVencimentos: sum('vencimento'), totalDescontos: sum('desconto'),
    liquido: liquido ?? sum('vencimento') - sum('desconto'), disponibilidade: `${competencia}-05`, fgtsRecolher: 0 };
}
/** Vencimentos 38.000, impostos 8.000, retenções 10.000, líquido 20.000. */
const RUBRICAS = [rub('1', 'vencimento', 3_800_000, 'provento'), rub('2', 'desconto', 800_000, 'imposto'),
  rub('3', 'desconto', 600_000, 'saude'), rub('4', 'desconto', 400_000, 'previdencia')];
const doc = (...list) => ({ schemaVersion: 2, naturezas: {}, bancos: {},
  holerites: Object.fromEntries(list.map(p => [`${p.competencia}:${p.tipo}`, p])) });

/** Executa a ferramenta sobre o relatório real, na forma que `_buildPlanoData` entrega. */
async function plano(db, /** @type {Record<string, any>} */ { regime = 'closed', scheduled = 0, tool = 'plano', args = {}, ...options } = {}) {
  const report = fetchMonthlySpendingReport(MONTH, db, scheduled, { planConfig: PLAN, contractsDoc: null, payslipDoc: null,
    referenceDate: regime === 'closed' ? CLOSED : CURRENT, includeAccounts: false, ...options });
  const data = { ...report, regime, allocation: buildAllocationSummary(report, { isCurrentMonth: regime === 'current' }) };
  const result = await runTool({ ...fakeSources(), plano: async () => data }, tool, { mes: MONTH, ...args });
  db.close();
  return result;
}

const parts = bridge => Object.fromEntries(bridge.parcelas.map(p => [p.rotulo, [p.valor, p.natureza]]));
const candidate = (bridge, name) => bridge.candidatos.find(c => c.rotulo === name);

test('F01.1: crédito 20.000 + retenções 10.000 formam a base 30.000, residual 0', async () => {
  const result = await plano(budgetDb(), { payslipDoc: doc(slip('2026-05', RUBRICAS)) });
  assert.equal(result.receitaBase.valor, 30000);
  assert.deepEqual(parts(result.receitaBase.ponte), { 'credito-recebido': [20000, 'observed'], 'retencoes-folha': [10000, 'observed'] });
  assert.equal(result.receitaBase.ponte.residual, 0);
  assert.equal(result.receitaBase.ponte.regra, 'recebida');
  assert.equal(result.receitaBase.ponte.motivo, null);
});

test('compensação e extraordinário aparecem como parcelas próprias', async () => {
  const rubricas = [...RUBRICAS, rub('5', 'vencimento', 100_000, 'compensacao'), rub('6', 'desconto', 150_000, 'compensacao')];
  const plr = { ...slip('2026-05', [rub('1', 'vencimento', 300_000, 'provento')]), tipo: 'plr' };
  const db = budgetDb({ credits: [[20260505, 1_950_000], [20260508, 300_000]] });
  const result = await plano(db, { payslipDoc: doc(slip('2026-05', rubricas), plr) });
  assert.equal(result.receitaBase.valor, 30000);
  assert.deepEqual(parts(result.receitaBase.ponte), { 'credito-recebido': [22500, 'observed'], 'retencoes-folha': [10000, 'observed'],
    'compensacoes-folha': [500, 'observed'], 'extraordinario-fora-da-base': [-3000, 'observed'] });
  assert.equal(result.receitaBase.ponte.residual, 0);
  // A receita extraordinária entra como fonte na composição e fecha a ponte
  // dos pilares sem mexer na receita-base.
  assert.deepEqual(result.composicao.receitaExtraordinaria, { valor: 3000, natureza: 'observed' });
  assert.equal(result.composicao.naoAlocado, 18000);
  const bridge = parts(result.pilares.ponte);
  assert.deepEqual(bridge['receita-extraordinaria'], [-3000, 'observed']);
  assert.equal(bridge['nao-alocado'][0], 18000);
  assert.equal(result.pilares.ponte.residual, 0);
});

test('previdência da folha extraordinária fica só no campo informativo de Investimentos', async () => {
  const plr = { ...slip('2026-05', [rub('1', 'vencimento', 300_000, 'provento'),
    rub('2', 'desconto', 100_000, 'imposto'), rub('3', 'desconto', 50_000, 'previdencia')]), tipo: 'plr' };
  const db = budgetDb({ credits: [[20260505, 2_000_000], [20260508, 150_000]] });
  const result = await plano(db, { payslipDoc: doc(slip('2026-05', RUBRICAS), plr) });
  assert.deepEqual(result.composicao.receitaExtraordinaria, { valor: 1500, natureza: 'observed' });
  assert.equal(result.composicao.usos.investimentos, 4000);
  assert.equal(result.composicao.naoAlocado, 16500);
  assert.equal(result.composicao.deficit, 0);
  assert.equal(result.pilares.investimentos.previdenciaExtraordinaria, 500);
  assert.equal(result.pilares.investimentos.valor, 4000);
  assert.equal(result.pilares.ponte.residual, 0);
  assert.deepEqual(parts(result.pilares.ponte)['receita-extraordinaria'], [-1500, 'observed']);
});

test('sem extraordinário a composição traz 0 observed e a ponte não ganha parcela', async () => {
  const result = await plano(budgetDb(), { payslipDoc: doc(slip('2026-05', RUBRICAS)) });
  assert.deepEqual(result.composicao.receitaExtraordinaria, { valor: 0, natureza: 'observed' });
  assert.equal('receita-extraordinaria' in parts(result.pilares.ponte), false);
  assert.equal(result.pilares.ponte.residual, 0);
});

const HISTORY = [[20260205, 2_000_000], [20260305, 2_600_000], [20260405, 2_400_000]];

test('F01.2: a mediana vence o orçamento e sai com os meses e valores usados', async () => {
  const db = budgetDb({ credits: [[20260105, 100], ...HISTORY] });
  db.prepare('INSERT INTO reflect_budgets VALUES (?,?,202605,?)').run('b', 'c-inc', 2_200_000);
  const result = await plano(db, { regime: 'current' });
  const { ponte } = result.receitaBase;
  assert.equal(ponte.regra, 'mediana');
  assert.deepEqual(candidate(ponte, 'mediana'), { rotulo: 'mediana', valor: 24000, natureza: 'estimated',
    meses: [{ mes: '2026-02', valor: 20000 }, { mes: '2026-03', valor: 26000 }, { mes: '2026-04', valor: 24000 }] });
  assert.deepEqual(candidate(ponte, 'orcamento'), { rotulo: 'orcamento', valor: 22000, natureza: 'budgeted' });
  assert.deepEqual(parts(ponte), { 'credito-recebido': [0, 'observed'], 'diferenca-mediana': [24000, 'estimated'] });
  assert.equal(ponte.residual, 0);
});

test('F01.2: o orçamento vence a mediana', async () => {
  const db = budgetDb({ credits: [[20260105, 100], ...HISTORY] });
  db.prepare('INSERT INTO reflect_budgets VALUES (?,?,202605,?)').run('b', 'c-inc', 2_800_000);
  const { receitaBase } = await plano(db, { regime: 'current' });
  assert.equal(receitaBase.valor, 28000);
  assert.equal(receitaBase.ponte.regra, 'orcamento');
  assert.deepEqual(parts(receitaBase.ponte), { 'credito-recebido': [0, 'observed'], 'diferenca-orcamento': [28000, 'budgeted'] });
  assert.equal(receitaBase.ponte.residual, 0);
});

test('recebido mais agendado vence quando não há mediana nem orçamento', async () => {
  const { receitaBase } = await plano(budgetDb(), { regime: 'current', scheduled: 500_000 });
  assert.equal(receitaBase.ponte.regra, 'agendada');
  assert.deepEqual(parts(receitaBase.ponte), { 'credito-recebido': [20000, 'observed'], 'agendado-pendente': [5000, 'scheduled'] });
  assert.deepEqual(candidate(receitaBase.ponte, 'mediana'),
    { rotulo: 'mediana', valor: null, natureza: 'unavailable', motivo: 'amostra_insuficiente', meses: [] });
  assert.equal(receitaBase.ponte.residual, 0);
});

test('falha na leitura da mediana não é dita como amostra insuficiente', async () => {
  const empty = { regime: 'current', income: { referenceSource: 'unavailable' }, expenses: { total: 0 }, allocation: null };
  const result = await runTool({ ...fakeSources(), plano: async () => empty }, 'plano', { mes: MONTH });
  assert.equal(candidate(result.receitaBase.ponte, 'mediana').motivo, 'sem_dado');
});

test('F01.5: líquido que não bate com as rubricas deixa residual', async () => {
  const db = budgetDb({ credits: [[20260505, 1_990_000]] });
  const result = await plano(db, { payslipDoc: doc(slip('2026-05', RUBRICAS, 1_990_000)) });
  assert.equal(result.receitaBase.valor, 30000);
  assert.equal(result.receitaBase.ponte.residual, 100);
});

test('F01.6: sem folha não há parcela de folha', async () => {
  const { receitaBase } = await plano(budgetDb());
  assert.deepEqual(parts(receitaBase.ponte), { 'credito-recebido': [20000, 'observed'] });
  assert.equal(receitaBase.ponte.residual, 0);
});

test('D13: salário pendente usa o ajuste do último mensal, com natureza estimated', async () => {
  const db = budgetDb({ credits: [] });
  const { receitaBase } = await plano(db, { regime: 'current', scheduled: 2_000_000, salaryPending: true,
    payslipDoc: doc(slip('2026-04', RUBRICAS)) });
  assert.equal(receitaBase.valor, 30000);
  assert.deepEqual(parts(receitaBase.ponte), { 'credito-recebido': [0, 'observed'], 'agendado-pendente': [20000, 'scheduled'],
    'ajuste-folha-ultimo-mensal': [10000, 'estimated'] });
  assert.equal(candidate(receitaBase.ponte, 'agendada').natureza, 'estimated');
  assert.equal(receitaBase.ponte.residual, 0);
});

test('pilares.ponte: a base se divide em usos e não alocado, residual 0', async () => {
  const result = await plano(budgetDb(), { payslipDoc: doc(slip('2026-05', RUBRICAS)) });
  const { ponte } = result.pilares;
  assert.equal(ponte.base, 30000);
  // Fixos: 5.000 do orçamento + 6.000 de saúde na folha; Investimentos: 4.000 de previdência.
  assert.deepEqual(parts(ponte), { fixos: [11000, 'observed'], 'gasto-livre': [0, 'observed'], outros: [0, 'observed'],
    investimentos: [4000, 'observed'], reserva: [0, 'observed'], 'nao-alocado': [15000, 'observed'] });
  assert.equal(ponte.residual, 0);
  assert.equal(result.composicao.receitaBase, 30000);
});

test('pilares.ponte: residual não nulo quando a composição usa outra base', async () => {
  const db = budgetDb();
  const report = fetchMonthlySpendingReport(MONTH, db, 0, { planConfig: PLAN, referenceDate: CLOSED, payslipDoc: null });
  db.close();
  const allocation = { ...buildAllocationSummary(report), unallocated: 1_400_000 };
  const result = await runTool({ ...fakeSources(), plano: async () => ({ ...report, regime: 'closed', allocation }) },
    'plano', { mes: MONTH });
  assert.equal(result.pilares.ponte.residual, 1000);
});

test('mês futuro não tem composição: a ponte dos pilares diz o motivo', async () => {
  const empty = { regime: 'future', income: { pillarBase: 100, receivedRaw: 0, received: 0 }, expenses: { total: 0 },
    pillars: {}, allocation: null };
  const result = await runTool({ ...fakeSources(), plano: async () => empty }, 'plano', { mes: MONTH });
  assert.deepEqual(result.pilares.ponte, { base: 1, parcelas: null, residual: null, motivo: 'mes_sem_composicao' });
});

test('mês sem plano calculado: ponte dos pilares indisponível', async () => {
  const empty = { regime: 'closed', income: {}, expenses: null };
  const result = await runTool({ ...fakeSources(), plano: async () => empty }, 'plano', { mes: MONTH });
  assert.deepEqual(result.pilares.ponte, { base: null, parcelas: null, residual: null, motivo: 'sem_receita_base' });
});

test('Envelope: a ponte sai parcial, com motivo no que não se aplica', async () => {
  const db = budgetDb({ mode: 'envelope' });
  const budgetSnapshot = { mode: 'envelope', month: MONTH, available: true, totals: { toBudget: 0, allocated: 0 }, groups: [] };
  const result = await plano(db, { budgetSnapshot });
  assert.equal(result.receitaBase.ponte.motivo, 'envelope_sem_orcamento_de_receita');
  assert.deepEqual(candidate(result.receitaBase.ponte, 'orcamento'),
    { rotulo: 'orcamento', valor: null, natureza: 'unavailable', motivo: 'nao_se_aplica' });
  assert.equal(result.receitaBase.ponte.residual, 0);
  const { ponte } = result.pilares;
  assert.deepEqual(ponte.parcelas.at(-1), { rotulo: 'nao-alocado', valor: null, natureza: 'unavailable', motivo: 'nao_se_aplica' });
  assert.equal(ponte.residual, null);
  assert.equal(ponte.motivo, 'envelope_sem_sobra_pela_receita');
});

test('F01.4: os totais do MCP batem com o payload da tela, pelo mesmo montador', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-ponte-'));
  const saved = { ...config.actualBudget };
  t.after(() => {
    Object.assign(config.actualBudget, saved);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(dir, 'orcamento'));
  budgetDb({ file: path.join(dir, 'orcamento', 'db.sqlite') }).close();
  fs.writeFileSync(path.join(dir, 'orcamento', 'metadata.json'), JSON.stringify({ id: 'orcamento', groupId: config.actualBudget.syncId }));
  Object.assign(config.actualBudget, { ...PLAN, dataDir: dir });
  // Fronteira de rede: sem servidor do Actual, o montador lê só o banco local.
  t.mock.method(require('../actual'), 'loadBudgetContext', async () => null);
  const { _buildPlanoData } = require('../daemon/pagedata.js');
  const screen = await _buildPlanoData(MONTH);
  const result = await runTool({ ...fakeSources(), plano: _buildPlanoData }, 'plano', { mes: MONTH });
  const reais = cents => cents / 100;
  assert.equal(screen.income.pillarBase, 2_000_000);
  assert.equal(result.receitaBase.valor, reais(screen.income.pillarBase));
  assert.equal(result.composicao.receitaBase, reais(screen.allocation.incomeBasis));
  assert.equal(result.composicao.naoAlocado, reais(screen.allocation.unallocated));
  const uses = parts(result.pilares.ponte);
  assert.equal(uses.fixos[0], reais(screen.allocation.parcels.fixed));
  assert.equal(uses['nao-alocado'][0], reais(screen.allocation.unallocated));
  assert.equal(result.receitaBase.ponte.residual, 0);
  assert.equal(result.pilares.ponte.residual, 0);
  const bridge = result.memoria.pilares.fixos.ponteRealizado;
  assert.equal(bridge.realizadoEconomico.valor, reais(screen.pillars.fixed.amount));
  assert.equal(bridge.categoriasLiquidas.valor, reais(screen.fixos.budgetSpent));
  assert.equal(bridge.dataCorte, '2026-05-31');
});

test('plano: consignado sem composição sai em campo e parcela próprios, sem mudar o sentido dos legados', () => {
  const { pillarsBridge } = require('../daemon/mcp-plano-ponte.js');
  const allocation = { parcels: { fixed: 2000, guiltFree: 0, other: 0, investment: 0, savings: 0 },
    consignadoPrincipal: 0, consignadoSemComposicao: 8000, unallocated: 90000 };
  const bridge = pillarsBridge({ income: { pillarBase: 100000, pillarBaseKind: 'received' }, allocation }, 'tracking');
  assert.equal(bridge.parcelas.some(row => row.rotulo === 'amortizacao-consignado'), false);
  assert.equal(bridge.parcelas.find(row => row.rotulo === 'consignado-composicao-desconhecida').valor, 80);
  assert.equal(bridge.residual, 0);
});

function fixedBudget(mode = 'tracking') {
  const db = budgetDb({ mode });
  db.prepare("UPDATE transactions SET amount = -110000 WHERE id = 'rent'").run();
  db.prepare("INSERT INTO categories (id, name, cat_group, is_income) VALUES ('c-refund', 'Serviços', 'g-fix', 0)").run();
  db.prepare("INSERT INTO transactions (id, amount, date, category, isParent, acct) VALUES ('refund', 10000, 20260506, 'c-refund', 0, 'a1')").run();
  db.prepare("INSERT INTO reflect_budgets VALUES ('b', 'c-fix', 202605, 110000)").run();
  return db;
}

function fixedPayroll({ secondLoan = false, day = '05' } = {}) {
  const rubricas = [rub('1', 'vencimento', 2_060_000, 'provento'), rub('2', 'desconto', 10_000, 'imposto'),
    { ...rub('3', 'desconto', 35_000, 'consignado'), conta: 'loan' },
    rub('4', 'desconto', 4_000, 'contribuicao'), rub('5', 'desconto', 1_000, 'saude'),
    rub('6', 'desconto', 10_000, 'previdencia')];
  if (secondLoan) rubricas.push({ ...rub('7', 'desconto', 9_000, 'consignado'), conta: 'other-loan' });
  return doc({ ...slip(MONTH, rubricas), disponibilidade: `${MONTH}-${day}` });
}

const fixedContracts = { contas: { loan: { contrato: { numero: 'C1' }, prestacoes: [{
  vencimento: '2026-05-05', pagamento: '2026-05-05', juros: 12_000, seguro: 8_000,
}] } } };

test('Fixos: retenções elegíveis explicam a diferença e separam as duas comparações', async () => {
  const result = await plano(fixedBudget(), { payslipDoc: fixedPayroll(), contractsDoc: fixedContracts });
  const fixed = result.memoria.pilares.fixos;
  assert.deepEqual(fixed.reconciliacao.realizado, { categorias: 1000, pilar: 1250, residual: 250 });
  assert.equal(fixed.saldoOrcamentario.valor, -150);
  const bridge = fixed.ponteRealizado;
  assert.ok(bridge);
  assert.equal(bridge.dataCorte, '2026-05-31');
  assert.equal(bridge.categoriasLiquidas.valor, 1000);
  assert.equal(bridge.realizadoEconomico.valor, 1250);
  assert.equal(bridge.retencoes.valor, 250);
  assert.deepEqual(parts(bridge.retencoes), { 'juros-consignado': [120, 'observed'],
    'demais-encargos-consignado': [80, 'observed'], contribuicao: [40, 'observed'], saude: [10, 'observed'] });
  assert.equal(bridge.consignado.principal.valor, 150);
  assert.equal(bridge.ajustes.valor, 0);
  assert.equal(bridge.residual.valor, 0);
  assert.equal(bridge.cobertura.estado, 'completa');
  assert.equal(bridge.saldoPorCategorias.valor, 100);
  assert.equal(bridge.comparacaoEconomica.valor, -150);
});

test('Fixos: a comparação por categoria espelha o desvio orçamentário no mesmo perímetro', async () => {
  const options = { payslipDoc: fixedPayroll(), contractsDoc: fixedContracts };
  const result = await plano(fixedBudget(), options);
  const deviations = await plano(fixedBudget(), { ...options, tool: 'analise_desvios_orcamentarios', args: { agrupar: 'pilar' } });
  const bridge = result.memoria.pilares.fixos.ponteRealizado;
  const fixed = deviations.rows.find(row => row.chave === 'fixos');
  assert.equal(fixed.realizado, bridge.categoriasLiquidas.valor);
  assert.equal(-fixed.desvio, bridge.saldoPorCategorias.valor);
});

test('Fixos: consignado já reconhecido pelo relatório fica apenas nas categorias', async () => {
  const db = fixedBudget();
  db.prepare("INSERT INTO payees VALUES ('loan-payee', 'Empréstimo', 'loan')").run();
  db.prepare("UPDATE transactions SET amount = -90000 WHERE id = 'rent'").run();
  db.prepare(`INSERT INTO transactions (id, amount, date, category, isParent, acct, description)
    VALUES ('installment', -35000, 20260505, 'c-fix', 0, 'a1', 'loan-payee')`).run();
  const result = await plano(db, { payslipDoc: fixedPayroll(), contractsDoc: fixedContracts });
  const { ponteRealizado: bridge } = result.memoria.pilares.fixos;
  assert.equal(bridge.realizadoEconomico.valor, 1050);
  assert.equal(bridge.retencoes.valor, 50);
  assert.equal(bridge.consignado.contasJaReconhecidas, 1);
  assert.equal(bridge.residual.valor, 0);
});

test('Fixos: preserva a parte conhecida e explicita consignado sem composição', async () => {
  const result = await plano(fixedBudget(), { payslipDoc: fixedPayroll({ secondLoan: true }), contractsDoc: fixedContracts });
  const bridge = result.memoria.pilares.fixos.ponteRealizado;
  assert.equal(bridge.cobertura.estado, 'parcial');
  assert.ok(bridge.cobertura.motivos.includes('consignado_sem_composicao'));
  assert.equal(bridge.consignado.semComposicao.valor, 90);
  assert.equal(bridge.retencoes.valor, 250);
  assert.equal(bridge.residual.valor, 0);
});

for (const [charge, label, applied, principal, coverage] of [
  [20000, 'juros-correcao-consignado', 200, 150, 'completa'],
  [40000, 'encargos-correcao-limitados', 350, 0, 'parcial'],
]) {
  test(`Fixos: publica ${label} a partir da correção já usada pelo motor`, async () => {
    const db = fixedBudget();
    db.prepare("INSERT INTO accounts (id, name, offbudget) VALUES ('loan', 'Empréstimo', 1)").run();
    db.prepare(`INSERT INTO transactions (id, amount, date, isParent, acct, financial_id)
      VALUES ('charge', ?, 20260505, 0, 'loan', 'correcao:loan:2026-05-05')`).run(-charge);
    const result = await plano(db, { payslipDoc: fixedPayroll(), conditionsDoc: { contas: { loan: { separarJuros: true } } } });
    const bridge = result.memoria.pilares.fixos.ponteRealizado;
    const interest = bridge.retencoes.parcelas.find(part => part.rotulo === label);
    assert.equal(interest.valor, applied);
    assert.equal(interest.fonte, 'plano:folha_regular:correcao_automatica');
    assert.equal(bridge.consignado.principal.valor, principal);
    assert.equal(bridge.cobertura.estado, coverage);
    assert.equal(bridge.residual.valor, 0);
  });
}

test('Fixos: ausência de fonte da folha distingue valor desconhecido de zero aplicado', async () => {
  const result = await plano(fixedBudget());
  const bridge = result.memoria.pilares.fixos.ponteRealizado;
  assert.equal(bridge.retencoes.valor, null);
  assert.equal(bridge.retencoes.aplicado, 0);
  assert.equal(bridge.retencoes.motivo, 'folha_indisponivel');
  assert.equal(bridge.realizadoEconomico.valor, 1000);
  assert.equal(bridge.residual.valor, 0);
});

test('Fixos: folha e transações depois do corte ficam fora do mês em andamento', async () => {
  const db = fixedBudget();
  db.prepare("INSERT INTO transactions (id, amount, date, category, isParent, acct) VALUES ('late', -25000, 20260513, 'c-fix', 0, 'a1')").run();
  const result = await plano(db, { regime: 'current', payslipDoc: fixedPayroll({ day: '13' }), contractsDoc: fixedContracts });
  const bridge = result.memoria.pilares.fixos.ponteRealizado;
  assert.equal(bridge.dataCorte, '2026-05-12');
  assert.equal(bridge.retencoes.motivo, 'sem_folha_regular_ate_o_corte');
  assert.equal(bridge.realizadoEconomico.valor, 1000);
});

test('Fixos em Envelope: mantém a alocação do mês e as mesmas despesas líquidas', async () => {
  const budgetSnapshot = { mode: 'envelope', month: MONTH, available: true, totals: { toBudget: 0, allocated: 110000 },
    groups: [{ categories: [
      { id: 'c-fix', allocated: 110000, netActivity: -110000, carriedIn: 30000 },
      { id: 'c-refund', allocated: 0, netActivity: 10000, carriedIn: 0 },
    ] }] };
  const result = await plano(fixedBudget('envelope'), { budgetSnapshot, payslipDoc: fixedPayroll(), contractsDoc: fixedContracts });
  const bridge = result.memoria.pilares.fixos.ponteRealizado;
  assert.equal(bridge.realizadoEconomico.valor, 1250);
  assert.equal(bridge.saldoPorCategorias.valor, 100);
  assert.equal(bridge.comparacaoEconomica.valor, -150);
});

test('Fixos em Envelope sem snapshot: preserva o realizado e deixa as comparações indisponíveis', async () => {
  const result = await plano(fixedBudget('envelope'), { payslipDoc: fixedPayroll(), contractsDoc: fixedContracts });
  const bridge = result.memoria.pilares.fixos.ponteRealizado;
  assert.equal(bridge.realizadoEconomico.valor, 1250);
  assert.equal(bridge.saldoPorCategorias.valor, null);
  assert.equal(bridge.comparacaoEconomica.motivo, 'orcamento_indisponivel');
});

test('Fixos futuros: preserva o residual legado sobre a projeção e deixa o realizado econômico indisponível', async () => {
  const result = await plano(fixedBudget(), { regime: 'future', referenceDate: new Date(2026, 3, 12) });
  const fixed = result.memoria.pilares.fixos;
  assert.equal(fixed.reconciliacao.realizado.base, 'orcado_projetado');
  assert.equal(fixed.realizado, 1100);
  assert.equal(fixed.ponteRealizado.dataCorte, null);
  assert.equal(fixed.ponteRealizado.realizadoEconomico.motivo, 'mes_futuro');
  assert.equal(fixed.ponteRealizado.residual.valor, null);
});

test('Fixos: distingue o ajuste identificado no subtotal de uma diferença sem fonte', async () => {
  const db = fixedBudget();
  const report = fetchMonthlySpendingReport(MONTH, db, 0, { referenceDate: CLOSED, planConfig: PLAN,
    payslipDoc: fixedPayroll(), contractsDoc: fixedContracts, includeAccounts: false });
  db.close();
  // Simula um detalhamento incompleto e um valor adicional que o subtotal canônico não explica.
  report.fixos.groups[0].categories[0].realized -= 1500;
  report.pillars.fixed.amount += 500;
  const result = await runTool({ ...fakeSources(), plano: async () => report }, 'plano', { mes: MONTH });
  const fixed = result.memoria.pilares.fixos;
  assert.equal(fixed.reconciliacao.realizado.residual, 270);
  assert.equal(fixed.ponteRealizado.ajustes.valor, 15);
  assert.equal(fixed.ponteRealizado.residual.valor, 5);
  assert.ok(fixed.ponteRealizado.cobertura.motivos.includes('diferenca_nao_explicada'));
});
