'use strict';
// Natureza única (docs/PRODUCT.md, "Natureza do dinheiro"): a tabela de casos, a
// concordância entre a função e as consultas, a identidade do caixa e a paridade
// das superfícies. Dados fictícios.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-natureza-'));
config.actualBudget.directDbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.loanAccounts = ['Empréstimo'];
/** Sempre o mesmo arquivo: o caminho do orçamento fica guardado no processo. */
function novoOrcamento() {
  fs.rmSync(config.actualBudget.directDbPath, { force: true });
  return criarOrcamento(config.actualBudget.directDbPath);
}
test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const { criarOrcamento } = require('./_natureza-fixture.js');
const { naturezaDe, aporteCategoryIds } = require('../actual/classificacao.js');
const { fetchFlowRows, fetchTransferRows, fetchTransferItems, summarizeFlows } =
  require('../actual/fluxo.js');
const { fetchMonthTransactions } = require('../actual/insights.js');
const { summarizeSpending } = require('../actual/pergunte.js');

const APORTES = new Set(['c_invest', 'c_reserva']);
const RECEITA = { isIncome: 1, group: 'Receitas', categoryId: 'c_sal' };
const DESPESA = { isIncome: 0, group: 'Moradia', categoryId: 'c_casa' };
const XFER = { isIncome: 0, group: '🔄 Xfers', categoryId: 'c_emprestimo' };
const APORTE = { isIncome: 0, group: 'Guardar', categoryId: 'c_invest' };
const conta = (name, offBudget = 0) => ({ id: name, name, offBudget });

/** @type {Array<[string, any, string, string|null]>} */
const TABELA = [
  ['saldo inicial positivo', { startingBalance: true, ...RECEITA, amount: 100 }, 'abertura', null],
  ['saldo inicial negativo', { startingBalance: true, ...DESPESA, amount: -100 }, 'abertura', null],
  ['entrada sem categoria', { amount: 100 }, 'despesa', null],
  ['saída sem categoria', { amount: -100 }, 'despesa', null],
  ['reembolso em categoria de despesa', { ...DESPESA, amount: 100 }, 'despesa', null],
  ['estorno em categoria de receita', { ...RECEITA, amount: -100 }, 'receita', null],
  ['empréstimo com conta vinculada', { counterparty: conta('Empréstimo', 1), amount: 100 },
    'transferencia', 'emprestimo'],
  ['empréstimo sem vínculo', { ...XFER, amount: 100 }, 'transferencia', 'outra'],
  ['parcela: principal', { counterparty: conta('Empréstimo', 1), amount: -100 },
    'transferencia', 'emprestimo'],
  ['parcela: juros', { ...DESPESA, amount: -10 }, 'despesa', null],
  ['parcela não dividida', { ...DESPESA, counterparty: conta('Empréstimo', 1), amount: -100 },
    'despesa', null],
  ['aporte sem vínculo', { ...APORTE, amount: -100 }, 'transferencia', 'aporte'],
  ['aporte com vínculo', { ...APORTE, counterparty: conta('Investimentos', 1), amount: -100 },
    'transferencia', 'aporte'],
  ['resgate sem vínculo', { ...APORTE, amount: 100 }, 'transferencia', 'resgate'],
  ['resgate com vínculo', { ...APORTE, counterparty: conta('Investimentos', 1), amount: 100 },
    'transferencia', 'resgate'],
  ['fatura e movimento próprio', { counterparty: conta('Cartão'), inside: true, amount: -100 },
    'transferencia', 'interna'],
  ['para conta fechada', { counterparty: conta('Conta Antiga'), amount: -100 },
    'transferencia', 'outra'],
  ['para fora do orçamento', { counterparty: conta('Bem', 1), amount: -100 },
    'transferencia', 'outra'],
  ['para conta em dólar', { counterparty: conta('Conta (USD)'), amount: -100 },
    'transferencia', 'outra'],
  ['categoria oculta', { isIncome: 0, group: 'Oculto', categoryId: 'c_oculta' }, 'despesa', null],
  ['categoria apagada', { isIncome: null, categoryId: null }, 'despesa', null],
  ['categoria fundida', { ...DESPESA }, 'despesa', null],
  ['grupo de transferência renomeado', { ...XFER, group: 'Movimentos' }, 'despesa', null],
];

for (const [caso, fato, natureza, subtipo] of TABELA) {
  test(`tabela: ${caso}`, () => {
    assert.deepEqual(naturezaDe({ ...fato, aporteCatIds: APORTES }), { natureza, subtipo });
  });
}

test('tabela: lista de padrões vazia não marca grupo; vínculo e aporte continuam marcando', () => {
  const original = config.actualBudget.transferGroupPatterns;
  config.actualBudget.transferGroupPatterns = [];
  try {
    assert.equal(naturezaDe({ ...XFER }).natureza, 'despesa');
    assert.equal(naturezaDe({ ...APORTE, aporteCatIds: APORTES }).natureza, 'transferencia');
    assert.equal(naturezaDe({ counterparty: conta('Bem', 1) }).natureza, 'transferencia');
  } finally { config.actualBudget.transferGroupPatterns = original; }
});

// ── Orçamentos gerados ───────────────────────────────────────────────────────

function sorteio(seed) {
  let state = seed;
  return max => { state = (state * 48271) % 2147483647; return state % max; };
}

const GERADORES = [
  (o, id, v, d) => o.add(id, 'cc', v, d, { category: 'c_sal' }),
  (o, id, v, d) => o.add(id, 'cc', -v, d, { category: 'c_sal' }),
  (o, id, v, d) => o.add(id, 'cartao', -v, d, { category: 'c_casa' }),
  (o, id, v, d) => o.add(id, 'cc', v, d, { category: 'c_casa_antiga' }),
  (o, id, v, d) => o.add(id, 'cc', v, d),
  (o, id, v, d) => o.add(id, 'cc', -v, d, { category: 'c_oculta' }),
  (o, id, v, d) => o.add(id, 'cc', v, d, { category: 'c_emprestimo' }),
  (o, id, v, d) => o.add(id, 'cc', -v, d, { category: 'c_invest' }),
  (o, id, v, d) => o.add(id, 'cc', v, d, { category: 'c_reserva' }),
  (o, id, v, d) => o.transfer(id, 'cc', 'inv', -v, d, 'c_invest'),
  (o, id, v, d) => o.transfer(id, 'cc', 'emp', -v, d),
  (o, id, v, d) => o.transfer(id, 'cc', 'emp', -v, d, 'c_casa'),
  (o, id, v, d) => o.transfer(id, 'cc', 'cartao', -v, d),
  (o, id, v, d) => o.transfer(id, 'cc', 'antiga', -v, d),
  (o, id, v, d) => o.transfer(id, 'cc', 'usd', -v, d),
  (o, id, v, d) => o.transfer(id, 'cc', 'fora', -v, d),
  (o, id, v, d) => o.add(id, 'cc', v, d, { category: 'c_sal', flag: 1 }),
  (o, id, v, d) => o.add(id, 'cartao', -v, d, { category: 'c_casa', flag: 1 }),
  (o, id, v, d) => {
    o.add(id, 'cc', -2 * v, d, { isParent: 1 });
    o.add(`${id}-a`, 'cc', -v, d, { category: 'c_casa', isChild: 1, parent: id });
    o.add(`${id}-b`, 'cc', -v, d, { category: 'c_invest', isChild: 1, parent: id });
  },
  (o, id, v, d) => o.add(id, 'cc', -v, d, { category: 'c_hom' }),
  (o, id, v, d) => o.add(id, 'cc', -v, d, { category: 'c_hom_oculta' }),
  (o, id, v, d) => o.add(id, 'cc', -v, d, { category: 'c_velha' }),
  (o, id, v, d) => o.add(id, 'cc', -v, d, { category: 'c_invest', flag: 1 }),
  (o, id, v, d) => o.add(id, 'cartao', v, d, { category: 'c_invest', flag: 1 }),
];

/** Homônimas da categoria de aporte (visível e oculta) e uma fundida nela. */
const EXTRAS = `INSERT INTO categories (id, name, cat_group, is_income, hidden, tombstone)
    VALUES ('c_hom', 'Investimentos', 'g_casa', 0, 0, 0),
      ('c_hom_oculta', 'Investimentos', 'g_oculto', 0, 0, 0),
      ('c_velha', 'Carteira antiga', 'g_guardar', 0, 0, 1);
  INSERT INTO category_mapping (id, transferId)
    VALUES ('c_hom', 'c_hom'), ('c_hom_oculta', 'c_hom_oculta'), ('c_velha', 'c_invest')`;

const CONFIGS = {
  texto: 'Investimentos',
  id: { id: 'c_invest', rotulo: 'Investimentos', tipo: 'categoria' },
  fundida: { id: 'c_velha', rotulo: 'Carteira antiga', tipo: 'categoria' },
};

/** Aponta a configuração de aporte para `investimento` durante o teste. */
function configurar(t, investimento) {
  const ab = config.actualBudget;
  const original = [ab.investmentCategoryName, ab.savingsCategoryName];
  ab.investmentCategoryName = investimento;
  ab.savingsCategoryName = { id: 'c_reserva', rotulo: 'Economias', tipo: 'categoria' };
  t.after(() => { [ab.investmentCategoryName, ab.savingsCategoryName] = original; });
}

/** Abertura + receita − despesa − aportes + transferências do mês em andamento. */
function caixaProjetado(db, ym) {
  const data = require('../actual/forecast.js').fetchBudgetForecastData(
    { nMonths: 6, horizonMonths: 6 }, db);
  const aportes = soma(data.investSavCats, c => data.catData[c.id].fc[ym] || 0);
  return data.aberturaNoMes + (data.incFcHybrid[ym] || 0) - (data.totExpFcHybrid[ym] || 0)
    - aportes + (data.transferencias[ym] || 0);
}

const soma = (rows, value) => rows.reduce((total, row) => total + value(row), 0);
const liquido = row => row.credit - row.debit;

function gerar(seed) {
  const orcamento = novoOrcamento();
  orcamento.db.exec(EXTRAS);
  const rand = sorteio(seed);
  for (let i = 0; i < 80; i += 1) {
    // Os primeiros passam por todos os geradores; o resto é sorteado.
    const kind = i < GERADORES.length ? i : rand(GERADORES.length);
    GERADORES[kind](orcamento, `t${i}`, 1 + rand(100000), 20260801 + rand(28));
  }
  return orcamento.db;
}

for (const [seed, modo] of [7, 41, 1009].flatMap(n => Object.keys(CONFIGS).map(m => [n, m]))) {
  test(`propriedade ${seed}, ${modo}: cada lançamento tem uma natureza e o caixa fecha`, t => {
    configurar(t, CONFIGS[modo]);
    t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 7, 30, 12) });
    const db = gerar(seed);
    const window = { from: 20260801, to: 20260901 };
    const rows = fetchFlowRows(db, window);
    const flows = summarizeFlows(rows);
    const abertura = soma(rows.filter(r => r.kind === 'abertura'), liquido);
    const transferencias = soma(fetchTransferRows(db, window), liquido);
    const saldo = db.prepare(`SELECT COALESCE(SUM(t.amount), 0) AS v FROM transactions t
      JOIN accounts a ON a.id = t.acct
      WHERE t.isParent = 0 AND a.offbudget = 0 AND a.closed = 0 AND a.id <> 'usd'`).get().v;
    assert.equal(abertura + flows.receita - flows.despesa + transferencias, saldo);

    // As consultas em SQL concordam com a função, lançamento a lançamento.
    const listados = fetchMonthTransactions('2026-08')
      .filter(row => row.accountId === 'cc' || row.accountId === 'cartao');
    const porTipo = tipo => soma(listados.filter(r => r.flowKind === tipo), r => r.amount);
    assert.equal(porTipo('receita'), flows.receita, 'receita');
    assert.equal(porTipo('despesa'), -flows.despesa, 'despesa');
    assert.equal(porTipo('transferencia'), transferencias, 'transferência');
    assert.equal(porTipo('abertura'), abertura, 'abertura');
    assert.equal(porTipo('interna'), 0, 'interna soma zero');
    assert.equal(listados.filter(r => r.flowKind === 'fora').length, 0);
    assert.ok(listados.every(r => r.flowKind), 'toda linha tem uma natureza');
    assert.equal(caixaProjetado(db, 202608), saldo, 'caixa da Projeção');
    db.close();
  });
}

// ── Paridade das superfícies ─────────────────────────────────────────────────

function montarParidade() {
  const orcamento = novoOrcamento();
  orcamento.add('sal', 'cc', 500000, 20260805, { category: 'c_sal' });
  orcamento.add('aluguel', 'cc', -200000, 20260810, { category: 'c_casa' });
  orcamento.add('abre-mais', 'cc', 14000, 20260803, { category: 'c_sal', flag: 1 });
  orcamento.add('abre-menos', 'cartao', -9000, 20260804, { category: 'c_casa', flag: 1 });
  orcamento.add('aporte', 'cc', -30000, 20260818, { category: 'c_invest' });
  orcamento.db.close();
}

const ESPERADO = { receita: 500000, despesa: 200000 };
const NOW = new Date(2026, 8, 15, 12);
const readonly = fn => {
  const Database = require('better-sqlite3');
  const db = new Database(config.actualBudget.directDbPath, { readonly: true });
  try { return fn(db); } finally { db.close(); }
};

test('paridade: agregar e a lista de transações', () => {
  montarParidade();
  const txns = fetchMonthTransactions('2026-08');
  const total = flow => summarizeSpending(txns,
    { flow, from: '2026-08-01', to: '2026-08-31', include: [] }).total;
  assert.equal(total('receita'), ESPERADO.receita);
  assert.equal(Math.abs(total('despesa')), ESPERADO.despesa);
});

test('paridade: resumo_mes parte do total do Actual e tira abertura e aporte', async t => {
  montarParidade();
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { fetchMonthExclusions } = require('../actual/budget.js');
  const { executores } = require('../daemon/ferramentas/modulos/20-resumo-mes.js');
  const cat = (id, field, value) => ({ id, name: id, budgeted: 0, balance: 0, [field]: value });
  const raw = { budgetMode: 'tracking', totalBudgeted: 0, totalIncome: 514000,
    totalSpent: -239000, totalBalance: 0, categoryGroups: [
      { name: 'Receitas', is_income: true, categories: [cat('c_sal', 'received', 514000)] },
      { name: 'Moradia', categories: [cat('c_casa', 'spent', -209000)] },
      { name: 'Guardar', categories: [cat('c_invest', 'spent', -30000)] }] };
  const result = await executores.resumo_mes({ today: () => '2026-09-15',
    budgetMonth: async () => raw,
    monthExclusions: async month => fetchMonthExclusions(month) }, { mes: '2026-08' });
  assert.equal(result.totals.income, ESPERADO.receita / 100);
  assert.equal(result.totals.spent, -ESPERADO.despesa / 100);
});

test('paridade: comparativo, ano civil, Mês e Relatórios', t => {
  montarParidade();
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const caixa = require('../actual/cash-month.js').fetchCashMonth('2026-08', NOW);
  assert.deepEqual([caixa.receita, caixa.despesa], [ESPERADO.receita, ESPERADO.despesa]);
  const porCategoria = readonly(db => require('../actual/cash-month.js')
    .fetchCashMonthByCategory(db, '2026-08', NOW));
  assert.equal(porCategoria.despesa, ESPERADO.despesa);
  const mes = require('../actual/historico.js').fetchMonthlyProjection('2026-08');
  assert.deepEqual([mes.total.income, mes.total.expense],
    [ESPERADO.receita, ESPERADO.despesa]);
  assert.equal(mes.total.technical, -30000, 'as transferências do Mês não levam a abertura');
  assert.equal([...mes.byDay.values()].reduce((s, d) => s + (d.actual.opening || 0), 0), 5000);
  const relatorio = require('../actual/historico.js').fetchMonthSummary('2026-08');
  assert.equal(relatorio.incomeReceived, ESPERADO.receita);
  assert.equal(relatorio.totalExpenses, ESPERADO.despesa);
});

/** Orçado 100 em cada linha e só a abertura no mês: saldo como o Actual guarda. */
function somenteAbertura(valor, budgetMode) {
  const orcamento = novoOrcamento();
  for (const [id, categoria] of [['abre-desp', 'c_casa'], ['abre-rec', 'c_sal'],
    ['abre-aporte', 'c_invest']]) {
    orcamento.add(id, 'cc', valor, 20260803, { category: categoria, flag: 1 });
  }
  orcamento.db.close();
  const linha = (id, field, balance) =>
    ({ id, name: id, budgeted: 10000, balance, [field]: valor });
  return { budgetMode, totalBudgeted: budgetMode === 'envelope' ? -20000 : 20000,
    totalIncome: valor, totalSpent: 2 * valor, totalBalance: 20000 + 2 * valor,
    categoryGroups: [
      { name: 'Receitas', is_income: true,
        categories: [linha('c_sal', 'received', 10000 - valor)] },
      { name: 'Moradia', categories: [linha('c_casa', 'spent', 10000 + valor)] },
      { name: 'Guardar', categories: [linha('c_invest', 'spent', 10000 + valor)] }] };
}

for (const budgetMode of ['tracking', 'envelope']) {
  for (const valor of [-5000, 5000]) {
    test(`resumo_mes ${budgetMode}, abertura ${valor}: saldo igual com o mês aberto e fechado`,
      async t => {
        configurar(t, CONFIGS.id);
        const raw = somenteAbertura(valor, budgetMode);
        const { fetchMonthExclusions, fetchMonthActivity } = require('../actual/budget.js');
        const { executores } = require('../daemon/ferramentas/modulos/20-resumo-mes.js');
        const ler = today => executores.resumo_mes({ today: () => today,
          budgetMonth: async () => raw,
          monthActivity: async month => fetchMonthActivity(month, new Date(`${today}T12:00`)),
          monthExclusions: async month => fetchMonthExclusions(month, NOW) }, { mes: '2026-08' });
        const [aberto, fechado] = [await ler('2026-08-30'), await ler('2026-09-15')];
        assert.deepEqual(fechado.rows, aberto.rows);
        assert.deepEqual(fechado.totals, aberto.totals);
        assert.deepEqual(fechado.rows.map(row => row.balance), [100, 100, 100]);
        assert.equal(fechado.totals.balance, 100);
      });
  }
}

test('receita prevista vs recebida não conta o saldo inicial', () => {
  montarParidade();
  const { fetchIncomeBreakdown, fetchMonthExclusions } = require('../actual/budget.js');
  const snapshot = { available: true, mode: 'tracking', groups: [{ name: 'Receitas',
    isIncome: true, categories: [{ id: 'c_sal', name: 'Salário', allocated: 0,
      received: 514000 }] }] };
  const openings = fetchMonthExclusions('2026-08').openings;
  assert.equal(fetchIncomeBreakdown('2026-08', { snapshot, openings })[0].received, 500000);
  assert.equal(fetchIncomeBreakdown('2026-08')[0].received, 500000);
});

test('Projeção: a abertura não entra nas transferências', () => {
  montarParidade();
  readonly(db => {
    const itens = fetchTransferItems(db, { from: 20260801, to: 20260820,
      aporteAccounts: new Set(), pillarCatIds: aporteCategoryIds(db) });
    assert.deepEqual(itens, []);
  });
});
