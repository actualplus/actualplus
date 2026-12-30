// @ts-check
'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const file = path.join(process.env.ACTUALPLUS_CACHE_DIR ?? '', 'ano-civil.sqlite');
process.env.AB_DIRECT_DB_PATH = file;
const SCHEMA = fs.readFileSync(path.join(__dirname, 'fixtures/actual-schema.sql'), 'utf8');
fs.rmSync(file, { force: true });
new Database(file).exec(SCHEMA).close();

const actual = require('../actual');
actual.loadBudgetContext = async () => null;
const pagedata = require('../daemon/pagedata');
const { fetchCashMonth } = require('../actual/cash-month.js');
const { payslipStore } = require('../actual/holerite.js');
const { debtContractsStore } = require('../actual/contratos-divida.js');
const { fetchHistoricoCompleto } = require('../actual/historico.js');
const { unavailableBudgetMonth } = require('../actual/budget-semantics.js');
const { rub, slip, doc, comHolerite } = require('./_grade-holerite-fixture.js');

/** Meses AAAAMM de `from` a `to`. @param {number} from @param {number} to */
function monthsBetween(from, to) {
  const out = [];
  for (let ym = from; ym <= to; ym = ym % 100 === 12 ? ym + 89 : ym + 1) out.push(ym);
  return out;
}

/**
 * Orçamento fictício: salário, mercado (estoura o orçado), aluguel, um gasto oculto e um sem
 * categoria por mês, com lançamentos até `today` e orçado de 2026 a 2029.
 * @param {{today: number, from?: number, mode?: string, unbudgeted?: number[],
 *   idle?: number[]}} o `idle`: meses sem nenhum lançamento.
 */
function seed({ today, from = 202512, mode = 'tracking', unbudgeted = [], idle = [] }) {
  const db = new Database(file);
  db.exec(`DELETE FROM preferences; DELETE FROM accounts; DELETE FROM category_groups;
    DELETE FROM categories; DELETE FROM transactions; DELETE FROM reflect_budgets;
    INSERT INTO preferences (id,value) VALUES ('budgetType','${mode}');
    INSERT INTO accounts (id,name,offbudget,closed) VALUES ('conta','Conta Teste',0,0);
    INSERT INTO category_groups (id,name,is_income) VALUES ('g-in','Receitas',1),('g-out','Despesas',0);
    INSERT INTO categories (id,name,cat_group,is_income,hidden) VALUES
      ('salario','Salário','g-in',1,0),('mercado','Mercado','g-out',0,0),
      ('aluguel','Aluguel','g-out',0,0),('antiga','Antiga','g-out',0,1);`);
  const txn = db.prepare(
    'INSERT INTO transactions (id,amount,date,acct,category) VALUES (?,?,?,?,?)');
  const rows = /** @type {[string, number, number, string|null][]} */ ([
    ['sal', 1000000, 5, 'salario'], ['mer', -200000, 6, 'mercado'], ['alu', -250000, 7, 'aluguel'],
    ['ocu', -3000, 8, 'antiga'], ['sem', -700, 9, null],
  ]);
  for (const ym of monthsBetween(from, Math.floor(today / 100))) {
    if (idle.includes(ym)) continue;
    for (const [key, amount, day, category] of rows) {
      const date = ym * 100 + day;
      if (date <= today) txn.run(`${key}-${ym}`, amount, date, 'conta', category);
    }
  }
  const budget = db.prepare(
    'INSERT INTO reflect_budgets (id,month,category,amount) VALUES (?,?,?,?)');
  for (const ym of monthsBetween(202601, 202912)) {
    if (unbudgeted.includes(ym)) continue;
    for (const [category, amount] of /** @type {[string, number][]} */ ([
      ['salario', 1000000], ['mercado', 150000], ['aluguel', 300000]])) {
      budget.run(`${category}-${ym}`, ym, category, amount);
    }
  }
  db.close();
}

/** @param {import('node:test').TestContext} t @param {number} today @param {object} [options] */
async function scenario(t, today, options = {}) {
  const [y, m, d] = [Math.floor(today / 10000), Math.floor(today / 100) % 100, today % 100];
  t.mock.timers.enable({ apis: ['Date'], now: new Date(y, m - 1, d, 12) });
  seed({ today, ...options });
  const year = /** @type {any} */ (await pagedata._buildForecastAnoData());
  const forecast = /** @type {any} */ (await pagedata._buildForecastData());
  return { year, forecast };
}

/** @param {any} list @param {string} key */
const sum = (list, key) => list.reduce((/** @type {number} */ s, /** @type {any} */ x) => s + x[key], 0);

/** @param {number} ym */
const monthKey = ym => `${Math.floor(ym / 100)}-${String(ym % 100).padStart(2, '0')}`;

/** Meses fechados do ano e a grade de Relatórios que os cobre. @param {any} year */
async function closedWithGrid(year) {
  const closed = year.meses.filter((/** @type {any} */ m) => m.estado === 'realizado');
  if (!closed.length) return [];
  const history = /** @type {any} */ (
    await pagedata._buildHistoricoData(monthKey(closed.at(-1).ym)));
  return closed.map((/** @type {any} */ month) => ({
    month, grid: history.grade.months.find((/** @type {any} */ g) => g.month === monthKey(month.ym)),
  }));
}

/** Sem holerite, cada mês fechado bate com o caixa e com a grade; os demais, com a Projeção.
 * @param {any} year @param {any} forecast */
async function assertSameSources(year, forecast) {
  for (const { month, grid } of await closedWithGrid(year)) {
    const cash = grid ? fetchCashMonth(monthKey(month.ym)) : null;
    for (const key of /** @type {const} */ (['receita', 'despesa'])) {
      assert.equal(month.projetado[key], cash?.[key] ?? null, `${key} ${month.ym} no caixa`);
      assert.equal(month.projetado[key], grid?.[key] ?? null, `${key} ${month.ym} na grade`);
    }
  }
  const aportes = new Set(forecast.aporteCatIds);
  const cats = forecast.buckets.flatMap((/** @type {any} */ b) => b.groups)
    .flatMap((/** @type {any} */ g) => g.cats).filter((/** @type {any} */ c) => !aportes.has(c.id));
  for (const month of year.meses.filter((/** @type {any} */ m) => m.estado !== 'realizado')) {
    const i = forecast.months.findIndex((/** @type {any} */ f) => f.ym === month.ym);
    const f = forecast.months[i];
    assert.equal(month.projetado.receita, f.receita, `receita ${month.ym}`);
    assert.equal(month.projetado.despesa, f.despesa, `despesa ${month.ym}`);
    assert.equal(month.orcado.receita, f.receitaOrcada, `receita orçada ${month.ym}`);
    const budgeted = f.receitaOrcada === null ? null
      : cats.reduce((/** @type {number} */ s, /** @type {any} */ c) => s + c.valuesBgt[i], 0);
    assert.equal(month.orcado.despesa, budgeted, `despesa orçada ${month.ym}`);
  }
  const december = forecast.months.find((/** @type {any} */ f) => f.ym === year.ano * 100 + 12);
  assert.equal(year.caixa.fimDezembro.projetado, december.acumulado);
}

/** As categorias fecham com a despesa do ano. @param {any} year */
function assertCategoriesClose(year) {
  assert.equal(sum(year.categorias, 'projetado'), year.totais.projetado.despesa);
  assert.equal(sum(year.categorias, 'orcado'), year.totais.orcado.despesa);
}

const DATES = [
  { nome: 'dezembro', today: 20261215, ano: 2027, fechados: 0 },
  { nome: 'janeiro', today: 20270115, ano: 2027, fechados: 0 },
  { nome: 'meio do ano', today: 20270615, ano: 2027, fechados: 5 },
  { nome: 'novembro', today: 20271115, ano: 2027, fechados: 10 },
  { nome: 'último dia de dezembro', today: 20271231, ano: 2028, fechados: 0 },
  { nome: 'primeiro dia de janeiro', today: 20280101, ano: 2028, fechados: 0 },
];

for (const { nome, today, ano, fechados } of DATES) {
  test(`ANO CIVIL: ${nome} bate com a grade e a Projeção`, async t => {
    const { year, forecast } = await scenario(t, today);
    assert.equal(year.ano, ano);
    assert.deepEqual(year.meses.map((/** @type {any} */ m) => m.ym),
      monthsBetween(ano * 100 + 1, ano * 100 + 12));
    const current = today < ano * 10000 ? 0 : 1;
    assert.deepEqual(year.meses.map((/** @type {any} */ m) => m.estado), [
      ...Array(fechados).fill('realizado'), ...Array(current).fill('em_curso'),
      ...Array(12 - fechados - current).fill('projetado'),
    ]);
    assert.equal(year.mesesRestantes, 12 - fechados);
    await assertSameSources(year, forecast);
    assertCategoriesClose(year);
  });
}

test('ANO CIVIL: totais, resultado acumulado, caixa e categorias no meio do ano', async t => {
  const { year, forecast } = await scenario(t, 20270615);
  const orcado = year.meses.map((/** @type {any} */ m) => m.orcado);
  const projetado = year.meses.map((/** @type {any} */ m) => m.projetado);
  assert.deepEqual(year.totais.orcado,
    { receita: 12000000, despesa: 5400000, resultado: 6600000 });
  assert.equal(year.totais.projetado.receita, sum(projetado, 'receita'));
  assert.equal(year.totais.projetado.despesa, sum(projetado, 'despesa'));
  assert.equal(year.totais.diferenca.despesa, year.totais.projetado.despesa - 5400000);
  assert.equal(orcado[11].resultadoAcumulado, 6600000);
  assert.equal(projetado[11].resultadoAcumulado, year.totais.projetado.resultado);

  // Orçado segue o modo "Orçado" da Projeção: caixa de partida mais o não alocado orçado.
  const orcadoDezembro = forecast.months.filter((/** @type {any} */ m) => m.ym <= 202712)
    .reduce((/** @type {number} */ s, /** @type {any} */ m) =>
      s + m.saldoOrcado + m.transferencias, forecast.kpis.saldoBase);
  assert.equal(year.caixa.fimDezembro.orcado, orcadoDezembro);
  // Fechamento real de janeiro: os 14 meses lançados de dezembro/25 a janeiro/27.
  assert.deepEqual(year.caixa.menorProjetado, { ym: 202701, valor: 14 * 546300 });

  const mercado = year.categorias.find((/** @type {any} */ c) => c.id === 'mercado');
  assert.equal(mercado.orcado, 1800000);
  assert.equal(mercado.gastoFechado, 1000000);
  assert.equal(mercado.disponivelPorMes, Math.floor(800000 / 7));
  assert.equal(mercado.excedente, 0);
  assert.equal(mercado.diferenca, mercado.projetado - 1800000);
  const outros = year.categorias.find((/** @type {any} */ c) => c.tipo === 'sem_categoria');
  assert.equal(outros.gastoFechado, 5 * 3700);
});

test('ANO CIVIL: a tela recebe o ano, a média mensal e se há holerite', async t => {
  const { year, forecast } = await scenario(t, 20270615);
  assert.equal(forecast.anoCivil, year.ano);
  const mercado = year.categorias.find((/** @type {any} */ c) => c.id === 'mercado');
  assert.equal(mercado.projetadoPorMes, Math.round(mercado.projetado / 12));
  const read = t.mock.method(payslipStore, 'read', comHolerite);
  assert.equal((await pagedata._buildForecastAnoData()).temHolerite, true);
  read.mock.mockImplementation(() => null);
  assert.equal((await pagedata._buildForecastAnoData()).temHolerite, false);
});

test('ANO CIVIL: orçado estourado dá zero por mês e mostra o excesso', async t => {
  const { year } = await scenario(t, 20271115);
  const mercado = year.categorias.find((/** @type {any} */ c) => c.id === 'mercado');
  assert.equal(mercado.disponivelPorMes, 0);
  assert.equal(mercado.excedente, 200000);
});

test('ANO CIVIL: mês sem orçamento deixa indisponível só o orçado', async t => {
  const { year } = await scenario(t, 20270615, { unbudgeted: [202708] });
  const august = year.meses[7];
  assert.deepEqual(august.orcado,
    { receita: null, despesa: null, resultado: null, resultadoAcumulado: null });
  assert.equal(august.motivos.orcado, 'mes_sem_orcamento');
  assert.equal(year.meses[6].orcado.resultadoAcumulado, 7 * 550000);
  assert.equal(year.meses[8].orcado.receita, 1000000);
  assert.equal(year.meses[8].orcado.resultadoAcumulado, null);
  assert.deepEqual(year.totais.orcado, { receita: null, despesa: null, resultado: null });
  assert.equal(year.totais.diferenca.resultado, null);
  assert.equal(year.totais.motivos.orcado, 'mes_sem_orcamento');
  assert.equal(year.caixa.fimDezembro.orcado, null);
  assert.equal(year.caixa.motivos.orcado, 'mes_sem_orcamento');
  assert.ok(year.totais.projetado.despesa > 0);
  assert.ok(year.caixa.fimDezembro.projetado > 0);
  for (const category of year.categorias) {
    assert.equal(category.orcado, null);
    assert.equal(category.disponivelPorMes, null);
    assert.equal(typeof category.projetado, 'number');
  }
});

test('ANO CIVIL: Envelope não tem orçado e mantém o projetado', async t => {
  const { year, forecast } = await scenario(t, 20270615, { mode: 'envelope' });
  assert.equal(year.budgetMode, 'envelope');
  for (const month of year.meses) {
    assert.equal(month.orcado.receita, null);
    assert.equal(month.motivos.orcado, 'envelope_sem_orcado');
  }
  assert.equal(year.totais.orcado.despesa, null);
  assert.equal(year.caixa.fimDezembro.orcado, null);
  assert.equal(year.caixa.motivos.orcado, 'envelope_sem_orcado');
  await assertSameSources(year, forecast);
  assert.equal(sum(year.categorias, 'projetado'), year.totais.projetado.despesa);
});

test('ANO CIVIL: base nova não transforma mês fechado sem dado em zero', async t => {
  const { year } = await scenario(t, 20270615,
    { from: 202703, unbudgeted: monthsBetween(202601, 202702) });
  for (const month of year.meses.slice(0, 2)) {
    assert.deepEqual(month.projetado,
      { receita: null, despesa: null, resultado: null, resultadoAcumulado: null });
    assert.equal(month.motivos.projetado, 'mes_fechado_sem_dado');
  }
  assert.equal(year.meses[2].projetado.receita, 1000000);
  assert.equal(year.meses[2].projetado.resultadoAcumulado, null);
  assert.deepEqual(year.totais.projetado, { receita: null, despesa: null, resultado: null });
  assert.equal(year.totais.motivos.projetado, 'mes_fechado_sem_dado');
  assert.equal(year.totais.orcado.receita, null);
  assert.equal(year.meses[2].orcado.receita, 1000000);
  assert.equal(year.caixa.menorProjetado, null);
  assert.equal(year.caixa.motivos.menorProjetado, 'mes_fechado_sem_dado');
  assert.ok(year.caixa.fimDezembro.projetado > 0);
  const mercado = year.categorias.find((/** @type {any} */ c) => c.id === 'mercado');
  assert.equal(mercado.gastoFechado, null);
  assert.equal(mercado.projetado, null);
  assert.equal(mercado.disponivelPorMes, null);
  assert.equal(mercado.orcado, null);
});

test('ANO CIVIL: mês fechado sem dado no meio do histórico é indisponível', async t => {
  const { year } = await scenario(t, 20270615, { idle: [202703], unbudgeted: [202703] });
  const march = year.meses[2];
  assert.deepEqual(march.projetado,
    { receita: null, despesa: null, resultado: null, resultadoAcumulado: null });
  assert.equal(march.motivos.projetado, 'mes_fechado_sem_dado');
  assert.equal(year.meses[1].projetado.receita, 1000000);
  assert.equal(year.meses[3].projetado.receita, 1000000);
  assert.equal(year.meses[3].projetado.resultadoAcumulado, null);
  assert.deepEqual(year.totais.projetado, { receita: null, despesa: null, resultado: null });
  assert.deepEqual(year.totais.diferenca, { receita: null, despesa: null, resultado: null });
  assert.equal(year.totais.motivos.projetado, 'mes_fechado_sem_dado');
  assert.equal(year.caixa.menorProjetado, null);
  assert.equal(year.caixa.motivos.menorProjetado, 'mes_fechado_sem_dado');
  assert.ok(year.caixa.fimDezembro.projetado > 0);
  for (const category of year.categorias) {
    for (const key of ['gastoFechado', 'projetado', 'diferenca', 'disponivelPorMes', 'excedente']) {
      assert.equal(category[key], null, `${category.id} ${key}`);
    }
  }
  assert.equal(year.incomplete, undefined);
});

test('ANO CIVIL: mês fechado com orçamento e sem lançamento é zero conhecido', async t => {
  const { year, forecast } = await scenario(t, 20270615, { idle: [202703] });
  const march = year.meses[2];
  assert.equal(march.projetado.receita, 0);
  assert.equal(march.projetado.despesa, 0);
  assert.equal(march.projetado.resultado, 0);
  assert.equal(march.motivos.projetado, null);
  assert.equal(typeof year.totais.projetado.resultado, 'number');
  assert.ok(year.caixa.menorProjetado);
  await assertSameSources(year, forecast);
  assertCategoriesClose(year);
});

test('ANO CIVIL: falha ao ler o caixa de partida não vira zero', async t => {
  t.mock.method(actual, 'fetchCashOpeningBalance', () => { throw new Error('leitura'); });
  const { year } = await scenario(t, 20270615);
  assert.deepEqual(year.caixa.fimDezembro, { projetado: null, orcado: null });
  assert.equal(year.caixa.menorProjetado, null);
  assert.equal(year.caixa.motivos.projetado, 'caixa_indisponivel');
  assert.equal(year.incomplete, true);
  assert.ok(year.totais.projetado.receita > 0);
});

/** Falha de uma fonte: a resposta sai `incomplete`, não fica em cache e o pedido seguinte,
 * já com a leitura normal, vem completo.
 * @param {import('node:test').TestContext} t @param {any} target @param {string} method */
async function assertNotCached(t, target, method) {
  const { ROUTES } = require('../daemon/http');
  const route = /** @type {any} */ (ROUTES['GET /api/forecast/ano']);
  const get = async () => JSON.parse(
    (await route.cached.get('/api/forecast/ano', [])).body);
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2027, 5, 15, 12) });
  seed({ today: 20270615 });
  t.mock.method(target, method, () => { throw new Error('leitura'); }, { times: 1 });
  const failed = await get();
  assert.equal(failed.incomplete, true);
  const next = await get();
  assert.equal(next.incomplete, undefined);
  assert.ok(next.caixa.menorProjetado);
  return failed;
}

test('ANO CIVIL: falha nos fechamentos não fica em cache', async t => {
  const failed = await assertNotCached(t, actual, 'fetchCashBalanceHistory');
  assert.equal(failed.caixa.menorProjetado, null);
  assert.equal(failed.caixa.motivos.menorProjetado, 'caixa_indisponivel');
});

test('ANO CIVIL: falha no relatório de um mês fechado não fica em cache', async t => {
  const failed = await assertNotCached(
    t, require('../actual/insights.js'), 'fetchMonthlySpendingReport');
  // O primeiro relatório lido é o de janeiro: sem ele, o mês não sai como zero nem como completo.
  assert.equal(failed.meses[0].projetado.despesa, null);
  assert.equal(failed.totais.projetado.despesa, null);
});

test('ANO CIVIL: falha no contexto do orçamento não fica em cache', async t => {
  await assertNotCached(t, actual, 'loadBudgetContext');
});

test('ANO CIVIL: retrato de orçamento ilegível marca a resposta incompleta', async t => {
  t.mock.method(actual, 'loadBudgetContext', async () => ({
    mode: 'tracking',
    snapshots: new Map([['2027-03', unavailableBudgetMonth(
      '2027-03', 'tracking', 'snapshot_api_error')]]),
  }));
  const { year } = await scenario(t, 20270615);
  assert.equal(year.incomplete, true);
});

test('ANO CIVIL: falha em um corte de caixa da grade é sinalizada', () => {
  seed({ today: 20270615 });
  const db = new Database(file);
  let fail = true;
  const flaky = new Proxy(db, { get(target, key) {
    if (key !== 'prepare') return Reflect.get(target, key);
    return (/** @type {string} */ sql) => {
      if (fail) { fail = false; throw new Error('leitura'); }
      return target.prepare(sql);
    };
  } });
  assert.equal(fetchHistoricoCompleto(5, '2027-05', flaky).leituraFalhou, true);
  assert.equal(fetchHistoricoCompleto(5, '2027-05', db).leituraFalhou, false);
  db.close();
});

test('ANO CIVIL: ausência legítima não marca a resposta incompleta', async t => {
  const { year } = await scenario(t, 20270615,
    { from: 202703, unbudgeted: [...monthsBetween(202601, 202702), 202708] });
  assert.equal(year.meses[0].motivos.projetado, 'mes_fechado_sem_dado');
  assert.equal(year.meses[7].motivos.orcado, 'mes_sem_orcamento');
  assert.equal(year.incomplete, undefined);
});

test('ANO CIVIL: rota autenticada', () => {
  const { ROUTES } = require('../daemon/http');
  assert.equal(ROUTES['GET /api/forecast/ano'].auth, true);
});

// Vencimentos 16.000, IR/INSS 2.000, descontos em folha 4.000 (1.500 contribuição, 500 saúde,
// 1.900 previdência e 100 de consignado: 20 de juros e 80 de amortização). Líquido 10.000.
const holerite = () => ({
  ...slip('mensal', '2027-03-05', [
    rub('1', 'vencimento', 1600000, 'provento'), rub('2', 'desconto', 200000, 'imposto'),
    rub('3', 'desconto', 150000, 'contribuicao'), rub('4', 'desconto', 50000, 'saude'),
    rub('5', 'desconto', 190000, 'previdencia'),
    { ...rub('6', 'desconto', 10000, 'consignado'), conta: 'loan' },
  ]),
  competencia: '2027-03',
});
const contratos = () => ({ schemaVersion: 1, contas: { loan: { contrato: { numero: 'C1' },
  prestacoes: [{ vencimento: '2027-03-05', pagamento: '2027-03-05', saldoAnterior: 50000,
    juros: 2000, correcao: 0, iof: 0, seguro: 0, taxas: 0, mora: 0, amortizacao: 8000,
    amortizacaoJuros: 10000, fgts: null, prestacao: 10000, saldoApos: 42000 }] } } });

test('ANO CIVIL: com holerite, o mês fechado é o caixa: a grade menos a folha', async t => {
  t.mock.method(payslipStore, 'read', () => doc(holerite()));
  t.mock.method(debtContractsStore, 'read', contratos);
  const { year } = await scenario(t, 20270615);
  const [march] = (await closedWithGrid(year)).filter(
    (/** @type {any} */ c) => c.month.ym === 202703);
  const cash = fetchCashMonth('2027-03');
  assert.equal(march.month.projetado.receita, 1000000);
  assert.equal(march.month.projetado.receita, cash.receita);
  assert.equal(march.month.projetado.despesa, cash.despesa);
  assert.equal(march.month.projetado.resultado, cash.receita - cash.despesa);
  // Na grade entram os 4.000 descontados em folha; deles, 2.020 são despesa (a previdência é
  // aporte e os 80 amortizados não são consumo).
  assert.equal(march.grid.receita - march.month.projetado.receita, 400000);
  assert.equal(march.grid.despesa - march.month.projetado.despesa, 202000);
  assert.equal(year.categorias.some((/** @type {any} */ c) => c.tipo === 'folha'), false);
  assertCategoriesClose(year);
});

test('ANO CIVIL: aporte em grupo de despesa não é despesa em nenhum estado do mês', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2027, 5, 15, 12) });
  seed({ today: 20270615 });
  const before = /** @type {any} */ (await pagedata._buildForecastAnoData());
  const db = new Database(file);
  db.exec(`INSERT INTO categories (id,name,cat_group) VALUES ('aporte','Investimentos','g-out');`);
  // Fechado, em curso e projetado: orçado nos três e lançado nos três.
  for (const [ym, date] of [[202702, 20270210], [202706, 20270610], [202708, 20270810]]) {
    db.exec(`INSERT INTO reflect_budgets (id,month,category,amount)
        VALUES ('ap-${ym}',${ym},'aporte',90000);
      INSERT INTO transactions (id,amount,date,acct,category)
        VALUES ('ap-t-${ym}',-90000,${date},'conta','aporte');`);
  }
  db.close();
  const after = /** @type {any} */ (await pagedata._buildForecastAnoData());
  for (const [i, estado] of /** @type {[number, string][]} */ (
    [[1, 'realizado'], [5, 'em_curso'], [7, 'projetado']])) {
    assert.equal(after.meses[i].estado, estado);
    assert.equal(after.meses[i].projetado.despesa, before.meses[i].projetado.despesa, estado);
    assert.equal(after.meses[i].orcado.despesa, before.meses[i].orcado.despesa, estado);
  }
  assert.equal(after.categorias.some((/** @type {any} */ c) => c.id === 'aporte'), false);
  assertCategoriesClose(after);
});
