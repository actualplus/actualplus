'use strict';
// FR04: capacidade antes de aportes é um legado documentado; caixa e econômica
// publicam o próprio escopo com componentes reproduzíveis. Fixtures sintéticas,
// em centavos como nos motores da folha e do caixa.

require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const Database = require('better-sqlite3');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { checkRealizedPayslipCredits } = require('../actual/holerite-conferencia.js');
const { cashLoanPayments } = require('../actual/holerite-efeitos.js');
const { actualBudget } = require('../config/config.js');

const HOJE = '2026-06-12';

const rubrica = (codigo, tipo, natureza, valor, extra = {}) => ({ codigo, descricao: `Rubrica ${codigo}`,
  referencia: null, tipo, natureza, valor, saldoDevedor: null, ...extra });

/** Folha que fecha: o líquido sai das próprias rubricas. */
function folha(tipo, competencia, rubricas, extra = {}) {
  const soma = lado => rubricas.filter(r => r.tipo === lado).reduce((s, r) => s + r.valor, 0);
  return { competencia, tipo, parcela: null, disponibilidade: `${competencia}-28`,
    rubricas, totalVencimentos: soma('vencimento'), totalDescontos: soma('desconto'),
    liquido: soma('vencimento') - soma('desconto'), fgtsRecolher: 0, ...extra };
}

/** Holerite regular com uma retenção elegível: bruto 1.200, previdência 200, líquido 1.000. */
const MENSAL_MAIO = folha('mensal', '2026-05', [
  rubrica('10', 'vencimento', 'provento', 120000),
  rubrica('20', 'desconto', 'previdencia', 20000),
]);

const CONTRATOS = { schemaVersion: 1, contas: { emp: { contrato: { numero: '1' }, prestacoes: [
  { numero: 1, vencimento: '2026-05-28', pagamento: null, juros: 30000, correcao: 0, iof: 0,
    seguro: 0, taxas: 0, mora: 0 }] } } };

const EVIDENCIA = { contas: [], contractsDoc: null, months: null, fgtsStatement: null };

const docCom = (...slips) => ({ schemaVersion: 1, naturezas: {}, bancos: {},
  holerites: Object.fromEntries(slips.map(slip => [`${slip.competencia}:${slip.tipo}`, slip])) });

/** Plano sintético com o mesmo `monthResult` que `_buildPlanoData` passa a expor. */
function plano(month, { receivedRaw = 0, resultReceived = receivedRaw, expenses = 0, aporte = 0 } = {}) {
  const result = resultReceived - expenses;
  return {
    month, regime: month === '2026-06' ? 'current' : 'closed',
    income: { effective: resultReceived, pillarBase: resultReceived, pillarBaseKind: 'received', basis: 'received',
      source: 'received-only', resultReceived, receivedRaw },
    expenses: { total: expenses },
    fixos: { spent: 0 }, investimento: { netFlow: aporte }, reserva: { netFlow: 0 }, payroll: null,
    allocation: { monthResult: {
      income: resultReceived, expense: expenses, result, cash: result - aporte,
      aportes: aporte, consignadoPrincipal: 0, savings: 0,
    } },
  };
}

/** Fontes do caso; o plano e o caixa são indexados por mês AAAA-MM. */
function fontes({ planos = {}, caixas = {}, slips = [], evidencia = EVIDENCIA, conferencias = null } = {}) {
  const doc = docCom(...slips);
  const sources = {
    today: () => HOJE,
    plano: async month => planos[month] ?? { month, regime: 'future',
      income: { receivedRaw: 0, resultReceived: 0 }, expenses: null },
    cashMonth: async month => caixas[month] ?? null,
    debtService: async () => null,
    contas: async () => ({ accounts: { onBudget: [], offBudget: [] }, ptax: null, netWorthHistory: {} }),
    payslips: async () => doc,
    payrollEvidence: async () => evidencia,
  };
  if (conferencias) sources.realizedPayslipCredits = async () => conferencias;
  return sources;
}

const rodar = (sources, args = { de: '2026-05', ate: '2026-05' }) =>
  runTool(sources, 'indicadores_financeiros', args);
const indicadores = (result, mes) => result.rows.find(row => row.mes === mes).indicadores;

test('FR04-A: caixa 400 e econômico 600 com receita de caixa 1.000, despesa 600 e retenção 200', async () => {
  const result = await rodar(fontes({
    planos: { '2026-05': plano('2026-05', { receivedRaw: 100000, resultReceived: 120000, expenses: 60000 }) },
    caixas: { '2026-05': { receita: 100000, despesa: 60000, aportes: 0 } },
    slips: [MENSAL_MAIO],
  }));
  const kpi = indicadores(result, '2026-05');

  assert.equal(kpi.capacidadeDeCaixa.valor, 400);
  assert.equal(kpi.capacidadeEconomica.valor, 600);
  assert.equal(kpi.capacidadeAntesDeAportes.valor, 600, 'legado continua igual ao Resultado do mês');

  assert.deepEqual(kpi.capacidadeDeCaixa.componentes, {
    receitaDeCaixa: 1000, despesaDeCaixa: 600, parcial: false,
  });
  assert.equal(kpi.capacidadeEconomica.componentes.receitaDeCaixa, 1000);
  assert.equal(kpi.capacidadeEconomica.componentes.retencoesElegiveis, 200);
  assert.equal(kpi.capacidadeEconomica.componentes.rendaEconomica, 1200);
  assert.equal(kpi.capacidadeEconomica.componentes.despesaDeCaixa, 600);
  assert.equal(kpi.capacidadeEconomica.componentes.despesaDaFolha, 0);
  assert.equal(kpi.capacidadeEconomica.componentes.principalConsignado, 0);
  assert.equal(kpi.capacidadeEconomica.componentes.composicaoDaDivida, 'sem_divida');
  assert.equal(kpi.capacidadeEconomica.motivo, null);
  assert.match(kpi.capacidadeAntesDeAportes.formula, /folha regular/i);
  assert.match(kpi.capacidadeAntesDeAportes.escopo, /extraordinária/i);
  assert.match(kpi.capacidadeDeCaixa.formula, /receita de caixa.*despesa de caixa/i);
  assert.match(kpi.capacidadeEconomica.escopo, /retenções|IRRF|INSS/i);
});

test('FR04-B: o mesmo fato em mês fechado e em andamento mantém o escopo; só o corte muda', async () => {
  const maio = folha('mensal', '2026-05', [
    rubrica('10', 'vencimento', 'provento', 120000), rubrica('20', 'desconto', 'previdencia', 20000)]);
  const junho = folha('mensal', '2026-06', [
    rubrica('10', 'vencimento', 'provento', 120000), rubrica('20', 'desconto', 'previdencia', 20000)]);
  const result = await rodar(fontes({
    planos: {
      '2026-05': plano('2026-05', { receivedRaw: 100000, resultReceived: 120000, expenses: 60000 }),
      '2026-06': plano('2026-06', { receivedRaw: 100000, resultReceived: 120000, expenses: 60000 }),
    },
    caixas: {
      '2026-05': { receita: 100000, despesa: 60000, aportes: 0 },
      '2026-06': { receita: 100000, despesa: 60000, aportes: 0 },
    },
    slips: [maio, junho],
    conferencias: [{ key: '2026-06:mensal', status: 'ok' }],
  }), { de: '2026-05', ate: '2026-06' });

  const fechado = indicadores(result, '2026-05');
  const andamento = indicadores(result, '2026-06');
  assert.equal(fechado.capacidadeDeCaixa.valor, 400);
  assert.equal(andamento.capacidadeDeCaixa.valor, 400);
  assert.equal(fechado.capacidadeEconomica.valor, 600);
  assert.equal(andamento.capacidadeEconomica.valor, 600);
  assert.equal(fechado.capacidadeEconomica.escopo, andamento.capacidadeEconomica.escopo);
  assert.equal(fechado.capacidadeEconomica.formula, andamento.capacidadeEconomica.formula);
  assert.equal(andamento.capacidadeEconomica.componentes.parcial, true);
  assert.equal(fechado.capacidadeEconomica.componentes.parcial, false);
  assert.equal(result.rows.find(row => row.mes === '2026-06').regime, 'em andamento');
});

test('FR04-C: mensal + 13º + férias + PLR entram uma vez; o legado só ajusta a regular', async () => {
  const slips = [
    folha('mensal', '2026-05', [rubrica('10', 'vencimento', 'provento', 120000),
      rubrica('20', 'desconto', 'previdencia', 20000)]),
    folha('decimoTerceiro', '2026-05', [rubrica('10', 'vencimento', 'provento', 60000),
      rubrica('20', 'desconto', 'previdencia', 10000)]),
    folha('ferias', '2026-05', [rubrica('10', 'vencimento', 'provento', 50000),
      rubrica('20', 'desconto', 'saude', 5000)]),
    folha('plr', '2026-05', [rubrica('10', 'vencimento', 'provento', 40000),
      rubrica('20', 'desconto', 'previdencia', 5000)]),
  ];
  const result = await rodar(fontes({
    planos: { '2026-05': plano('2026-05', { receivedRaw: 255000, resultReceived: 275000, expenses: 60000 }) },
    caixas: { '2026-05': { receita: 255000, despesa: 60000, aportes: 0 } },
    slips,
  }));
  const kpi = indicadores(result, '2026-05');

  assert.equal(kpi.capacidadeDeCaixa.valor, 1950, '2.550 − 600');
  assert.equal(kpi.capacidadeEconomica.valor, 2300, '2.550 + 400 de retenções − 650 de consumo');
  assert.equal(kpi.capacidadeEconomica.componentes.retencoesElegiveis, 400);
  assert.equal(kpi.capacidadeEconomica.componentes.despesaDaFolha, 50);
  assert.equal(kpi.capacidadeAntesDeAportes.valor, 2150, 'legado: 2.750 − 600 (só a regular ajusta)');
});

test('FR04-C: sem mensal, a extraordinária ainda compõe a econômica; sem folha, null com motivo', async () => {
  const soDecimo = folha('decimoTerceiro', '2026-05', [rubrica('10', 'vencimento', 'provento', 60000),
    rubrica('20', 'desconto', 'previdencia', 10000)]);
  const comExtra = await rodar(fontes({
    planos: { '2026-05': plano('2026-05', { receivedRaw: 50000, expenses: 60000 }) },
    caixas: { '2026-05': { receita: 50000, despesa: 60000, aportes: 0 } },
    slips: [soDecimo],
  }));
  const kpiExtra = indicadores(comExtra, '2026-05');
  assert.equal(kpiExtra.capacidadeDeCaixa.valor, -100);
  assert.equal(kpiExtra.capacidadeEconomica.valor, 0, '−100 de caixa + 100 de retenção do 13º');
  assert.equal(kpiExtra.capacidadeAntesDeAportes.valor, -100, 'sem folha regular, sem ajuste no legado');

  const semFolha = await rodar(fontes({
    planos: { '2026-05': plano('2026-05', { receivedRaw: 50000, expenses: 60000 }) },
    caixas: { '2026-05': { receita: 50000, despesa: 60000, aportes: 0 } },
  }));
  const kpiSemFolha = indicadores(semFolha, '2026-05');
  assert.equal(kpiSemFolha.capacidadeEconomica.valor, null);
  assert.match(kpiSemFolha.capacidadeEconomica.motivo, /sem holerite/i);
});

test('FR04-C: crédito pendente/divergente no mês em andamento não entra sem confirmação', async () => {
  const junho = folha('mensal', '2026-06', [rubrica('10', 'vencimento', 'provento', 120000),
    rubrica('20', 'desconto', 'previdencia', 20000)]);
  const pendente = await rodar(fontes({
    planos: { '2026-06': plano('2026-06', { receivedRaw: 100000, resultReceived: 120000, expenses: 60000 }) },
    caixas: { '2026-06': { receita: 100000, despesa: 60000, aportes: 0 } },
    slips: [junho],
    conferencias: [{ key: '2026-06:mensal', status: 'upcoming' }],
  }), { de: '2026-06', ate: '2026-06' });
  const semCredito = indicadores(pendente, '2026-06');
  assert.equal(semCredito.capacidadeEconomica.valor, null);
  assert.match(semCredito.capacidadeEconomica.motivo, /sem crédito/i);

  const divergente = await rodar(fontes({
    planos: { '2026-06': plano('2026-06', { receivedRaw: 100000, resultReceived: 120000, expenses: 60000 }) },
    caixas: { '2026-06': { receita: 100000, despesa: 60000, aportes: 0 } },
    slips: [junho],
    conferencias: [{ key: '2026-06:mensal', status: 'divergent' }],
  }), { de: '2026-06', ate: '2026-06' });
  const folhaDivergente = indicadores(divergente, '2026-06');
  assert.equal(folhaDivergente.capacidadeEconomica.valor, null);
  assert.match(folhaDivergente.capacidadeEconomica.motivo, /divergente|não confirmado/i);
});

test('FR04-D: principal não é consumo; juros e encargos entram uma vez', async () => {
  const consignado = folha('mensal', '2026-05', [
    rubrica('10', 'vencimento', 'provento', 100000),
    rubrica('20', 'desconto', 'consignado', 80000, { conta: 'emp' }),
  ]);
  const result = await rodar(fontes({
    planos: { '2026-05': plano('2026-05', { receivedRaw: 20000, resultReceived: 20000, expenses: 0 }) },
    caixas: { '2026-05': { receita: 20000, despesa: 0, aportes: 0 } },
    slips: [consignado],
    evidencia: { ...EVIDENCIA, contractsDoc: CONTRATOS },
  }));
  const kpi = indicadores(result, '2026-05');

  assert.equal(kpi.capacidadeEconomica.valor, 700, 'renda 1.000 − encargos 300');
  assert.equal(kpi.capacidadeEconomica.componentes.principalConsignado, 500);
  assert.equal(kpi.capacidadeEconomica.componentes.jurosEEncargosConsignado, 300);
  assert.equal(kpi.capacidadeEconomica.componentes.composicaoDaDivida, 'conhecida');
  assert.equal(kpi.capacidadeEconomica.motivo, null);
});

test('FR04-D: sem composição do consignado, a econômica é null com "desconhecido"', async () => {
  const consignado = folha('mensal', '2026-05', [
    rubrica('10', 'vencimento', 'provento', 100000),
    rubrica('20', 'desconto', 'consignado', 80000, { conta: 'emp' }),
  ]);
  const result = await rodar(fontes({
    planos: { '2026-05': plano('2026-05', { receivedRaw: 20000, resultReceived: 20000, expenses: 0 }) },
    caixas: { '2026-05': { receita: 20000, despesa: 0, aportes: 0 } },
    slips: [consignado],
  }));
  const kpi = indicadores(result, '2026-05');

  assert.equal(kpi.capacidadeEconomica.valor, null);
  assert.equal(kpi.capacidadeEconomica.componentes.composicaoDaDivida, 'desconhecida');
  assert.match(kpi.capacidadeEconomica.motivo, /composição desconhecida/i);
  assert.equal(kpi.capacidadeDeCaixa.valor, 200, 'a leitura de caixa segue disponível');
});

test('FR04-F: salário e parcela lançados hoje seguem o corte do razão e a conciliação é reproduzível', async t => {
  const mes = '2026-06';
  const contas = { schemaVersion: 1, contas: { emp: { contrato: { numero: '1' }, prestacoes: [
    { numero: 1, vencimento: HOJE, pagamento: null, juros: 30000, correcao: 0, iof: 0,
      seguro: 0, taxas: 0, mora: 0 }] } } };
  const mensal = folha('mensal', mes, [
    rubrica('10', 'vencimento', 'provento', 120000),
    rubrica('20', 'desconto', 'previdencia', 20000),
    rubrica('40', 'desconto', 'consignado', 80000, { conta: 'emp' }),
  ], { disponibilidade: HOJE });
  const contasConfig = actualBudget.contas;
  actualBudget.contas = [...contasConfig, { id: 'emp', rotulo: 'Consignado Exemplo', papel: 'emprestimo' }];
  const db = new Database(':memory:');
  t.after(() => { db.close(); actualBudget.contas = contasConfig; });
  db.exec(readFileSync(join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  db.exec(`INSERT INTO accounts (id, name, offbudget) VALUES ('banco', 'Conta Exemplo', 0), ('emp', 'Consignado Exemplo', 1);
    INSERT INTO category_groups (id, name, is_income) VALUES ('gasto', 'Despesas', 0), ('renda', 'Renda', 1);
    INSERT INTO categories (id, name, cat_group) VALUES ('parcela', 'Consignado', 'gasto'),
      ('salario', '💼 Salário Líquido', 'renda');
    INSERT INTO payees (id, name, transfer_acct) VALUES ('credor', 'Consignado Exemplo', 'emp');
    INSERT INTO transactions (id, acct, date, amount, category, description, transferred_id) VALUES
      ('salario', 'banco', 20260612, 20000, 'salario', NULL, NULL),
      ('pagamento', 'banco', 20260612, -80000, 'parcela', 'credor', 'contrapartida'),
      ('contrapartida', 'emp', 20260612, 80000, NULL, NULL, 'pagamento');`);
  const evidencia = corte => ({
    contas: [],
    contractsDoc: contas,
    months: { [mes]: { budgetedLoanAccounts: ['emp'], aportes: [], investmentAccountId: null,
      cashLoanPayments: cashLoanPayments(db, { from: 20260601, to: Number(corte.to.replaceAll('-', '')),
        openAccountsOnly: corte.openAccountsOnly }) } },
    fgtsStatement: {},
  });
  const sources = fontes({
    planos: { [mes]: plano(mes, { receivedRaw: 20000, resultReceived: 120000, expenses: 80000 }) },
    caixas: { [mes]: { receita: 20000, despesa: 80000, aportes: 0 } },
    slips: [mensal],
  });
  sources.payrollEvidence = async (_meses, corte) => evidencia(corte);
  sources.realizedPayslipCredits = async input => checkRealizedPayslipCredits({ ...input, db });

  const kpi = indicadores(await rodar(sources, { de: mes, ate: mes }), mes);

  assert.equal(kpi.capacidadeDeCaixa.valor, -600, '200 de receita − 800 de despesa de caixa');
  assert.equal(kpi.capacidadeEconomica.valor, 900, 'renda 1.200 − (800 + 300 − 800) de despesa econômica');
  const caixa = kpi.capacidadeDeCaixa.componentes;
  assert.equal(caixa.receitaDeCaixa - caixa.despesaDeCaixa, kpi.capacidadeDeCaixa.valor);
  const economica = kpi.capacidadeEconomica.componentes;
  assert.equal(economica.parcelaConciliada, 800, 'parcela paga no caixa e descontada na folha');
  assert.equal(economica.receitaDeCaixa + economica.retencoesElegiveis
    - (economica.despesaDeCaixa + economica.despesaDaFolha - economica.parcelaConciliada),
  kpi.capacidadeEconomica.valor, 'a fórmula publicada reproduz o valor a partir dos componentes');
  assert.match(kpi.capacidadeEconomica.formula, /parcela conciliada/i);
});

test('FR04-E: a econômica reconcilia com comparar_orcado_previsto_realizado no mesmo período', async () => {
  const sources = fontes({
    planos: { '2026-05': plano('2026-05', { receivedRaw: 100000, resultReceived: 120000, expenses: 60000 }) },
    caixas: { '2026-05': { receita: 100000, despesa: 60000, aportes: 0 } },
    slips: [MENSAL_MAIO],
  });
  const forecast = {
    budgetMode: 'tracking',
    budgetCoverage: [true],
    aporteCatIds: [],
    currentMo: 202606,
    months: [{ ym: 202605, label: 'Mai', receita: 100000, receitaOrcada: 100000, transferencias: 0 }],
    buckets: [],
    kpis: { saldoBase: 0, saldoHoje: 0, saldoFimAno: 0, saldo12m: 0 },
  };
  const comparacao = await runTool({ ...sources, forecast: async () => forecast },
    'comparar_orcado_previsto_realizado', { de: '2026-05', ate: '2026-05', visao: 'ambas' });
  const indicador = indicadores(await rodar(sources), '2026-05');

  const linha = comparacao.rows.find(row => row.mes === '2026-05');
  assert.equal(indicador.capacidadeDeCaixa.valor, linha.realizado.resultado);
  assert.equal(indicador.capacidadeEconomica.valor, linha.economica.realizado.resultado.valor);
});
