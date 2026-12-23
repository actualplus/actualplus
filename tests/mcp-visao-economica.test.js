'use strict';
// Visão econômica da comparação orçado × projetado × realizado: receita de
// caixa mais retenções elegíveis da folha, despesa de caixa mais o consumo da
// folha, poupança na folha e resultado antes de aportes e do principal da
// dívida. Dados sintéticos, em centavos como nos motores.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const Database = require('better-sqlite3');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources } = require('./_mcp-fixture.js');
const { fatosReais } = require('../daemon/pergunte-blocos.js');
const { checkRealizedPayslipCredits } = require('../actual/holerite-conferencia.js');
const { cashLoanPayments } = require('../actual/holerite-efeitos.js');
const { fetchCashMonth } = require('../actual/cash-month.js');
const { _budgetedLoanAccounts } = require('../actual/insights.js');
const { actualBudget } = require('../config/config.js');

const TOOL = 'comparar_orcado_previsto_realizado';
const MES = '2026-04';

const rubrica = (codigo, tipo, natureza, valor, extra = {}) => ({ codigo, descricao: `Rubrica ${codigo}`,
  referencia: null, tipo, natureza, valor, saldoDevedor: null, ...extra });

/** Folha que fecha: o líquido sai das próprias rubricas. */
function folha(tipo, rubricas, extra = {}) {
  const soma = lado => rubricas.filter(r => r.tipo === lado).reduce((s, r) => s + r.valor, 0);
  return { competencia: MES, tipo, parcela: null, disponibilidade: `${MES}-30`, rubricas,
    totalVencimentos: soma('vencimento'), totalDescontos: soma('desconto'),
    liquido: soma('vencimento') - soma('desconto'), fgtsRecolher: 0, ...extra };
}

const REGULAR = folha('mensal', [
  rubrica('10', 'vencimento', 'provento', 1000000),
  rubrica('20', 'desconto', 'imposto', 100000, { descricao: 'INSS' }),
  rubrica('21', 'desconto', 'imposto', 150000, { descricao: 'IRRF' }),
  rubrica('30', 'desconto', 'previdencia', 50000),
  rubrica('40', 'desconto', 'consignado', 80000, { conta: 'emp' }),
  rubrica('50', 'desconto', 'saude', 20000),
], { fgtsRecolher: 80000 });

const CONTRATOS = { schemaVersion: 1, contas: { emp: { contrato: { numero: '1' }, prestacoes: [
  { numero: 1, vencimento: `${MES}-30`, pagamento: null, juros: 30000, correcao: 0, iof: 0,
    seguro: 0, taxas: 0, mora: 0 }] } } };

const EVIDENCIA = {
  contas: [{ id: 'prev', papel: 'previdencia', contrapartida: 0.5, contrapartidaTeto: null }],
  contractsDoc: CONTRATOS,
  months: { [MES]: { budgetedLoanAccounts: [], aportes: [50000], investmentAccountId: 'prev' } },
  fgtsStatement: {},
};

const docCom = (...slips) => ({ schemaVersion: 1, naturezas: {}, bancos: {},
  holerites: Object.fromEntries(slips.map(slip => [`${slip.competencia}:${slip.tipo}`, slip])) });

const DOC = docCom(REGULAR);

/** Payload mínimo da Projeção: uma receita e nenhuma despesa por mês.
 * @param {{budgetMode?: string, coverage?: boolean[], months?: any[], buckets?: any[]}} [opcoes] */
function projecao({ budgetMode = 'tracking', coverage = [true], months, buckets = [] } = {}) {
  return { budgetMode, budgetCoverage: coverage, aporteCatIds: [], currentMo: 202605,
    months: months ?? [{ ym: 202605, label: 'Mai', receita: 100000, receitaOrcada: 100000, transferencias: 0 }],
    buckets, kpis: { saldoBase: 0, saldoHoje: 0, saldoFimAno: 0, saldo12m: 0 } };
}

/** Fontes com Projeção, caixa dos meses fechados e as folhas sintéticas. */
function fontes({ forecast = projecao(), caixa = {}, doc = DOC, evidencia = EVIDENCIA, today = '2026-05-15' } = {}) {
  const sources = /** @type {any} */ ({
    ...fakeSources(), today: () => today, forecast: async () => forecast,
    cashMonth: async month => {
      if (!(month in caixa)) throw new Error(`mês sem caixa: ${month}`);
      return caixa[month];
    },
  });
  if (doc) {
    sources.payslips = async () => doc;
    sources.payrollEvidence = async () => evidencia;
  }
  return sources;
}

const porMes = (result, mes) => result.rows.find(row => row.mes === mes);
const CAIXA_ABRIL = { receita: 600000, despesa: 300000, aportes: 50000, motivo: null };

test('mês fechado com folha regular: receita econômica = caixa + retenções elegíveis', async () => {
  const result = await runTool(fontes({ caixa: { [MES]: CAIXA_ABRIL }, doc: DOC }), TOOL,
    { de: MES, ate: MES, visao: 'ambas' });
  const abril = porMes(result, MES);

  // Caixa: o líquido já entrou na conta; nada de descontar a retenção de novo.
  assert.equal(abril.realizado.receita, 6000);
  assert.equal(abril.realizado.resultado, 3000);

  const econ = abril.economica.realizado;
  assert.equal(econ.renda.valor, 7500, 'líquido (6.000) + previdência/consignado/saúde (1.500)');
  assert.equal(econ.renda.natureza, 'measured');
  assert.equal(econ.despesa.valor, 3500, 'despesa de caixa (3.000) + encargos do consignado e saúde (500)');
  assert.equal(econ.savingsContribution.valor, 1550, 'previdência (500) + contrapartida (250) + FGTS (800)');
  assert.equal(econ.savingsContribution.previdencia, 500);
  assert.equal(econ.savingsContribution.patronal, 250);
  assert.equal(econ.savingsContribution.fgts, 800);
  assert.equal(econ.resultado.valor, 4000);
  assert.equal(econ.resultado.valor, econ.renda.valor - econ.despesa.valor);
  assert.equal(econ.resultado.valor, abril.realizado.resultado + 1500 - 500,
    'a conta econômica reconcilia com o caixa mais as retenções e o consumo da folha');
  assert.match(result.escopo.economica.renda, /retenções|IRRF|INSS/i);
  assert.match(result.escopo.economica.despesa, /principal|consignado/i);
});

test('D7: impostos ficam fora da renda e não voltam como despesa; principal do consignado não é consumo', async () => {
  const result = await runTool(fontes({ caixa: { [MES]: CAIXA_ABRIL }, doc: DOC }), TOOL,
    { de: MES, ate: MES, visao: 'ambas' });
  const econ = porMes(result, MES).economica.realizado;

  // 250 de impostos já saíram da renda (1.000 de bruto → 750): não entram na despesa.
  assert.equal(econ.renda.valor, 7500);
  assert.equal(econ.despesa.valor, 3500, 'sem os 250 de INSS/IRRF e sem os 500 de principal do consignado');
});

test('consignado sem composição deixa despesa e resultado indisponíveis', async () => {
  const sources = fontes({ caixa: { [MES]: CAIXA_ABRIL }, evidencia: { ...EVIDENCIA, contractsDoc: null } });
  const result = await runTool(sources, TOOL, { de: MES, ate: '2026-05', visao: 'ambas' });

  const abril = porMes(result, MES);
  assert.equal(abril.realizado.despesa, 3000);
  assert.equal(abril.economica.realizado.renda.valor, 7500);
  assert.equal(abril.economica.realizado.savingsContribution.valor, 1550);
  const maio = porMes(result, '2026-05').economica;
  for (const coluna of [abril.economica.realizado, maio.orcado, maio.previsto]) {
    for (const total of [coluna.despesa, coluna.resultado]) {
      assert.equal(total.valor, null);
      assert.equal(total.natureza, null);
      assert.match(total.motivo, /consignado.*composição desconhecida/);
    }
  }
});

test('consignado pago no caixa conta os encargos uma vez e exclui o principal', async t => {
  const db = new Database(':memory:');
  const contas = actualBudget.contas;
  actualBudget.contas = [...contas, { id: 'emp', rotulo: 'Consignado Exemplo', papel: 'emprestimo' }];
  t.after(() => { db.close(); actualBudget.contas = contas; });
  db.exec(readFileSync(join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  db.exec(`INSERT INTO accounts (id, name, offbudget) VALUES ('banco', 'Conta Exemplo', 0), ('emp', 'Consignado Exemplo', 1);
    INSERT INTO category_groups (id, name, is_income) VALUES ('gasto', 'Despesas', 0), ('renda', 'Renda', 1);
    INSERT INTO categories (id, name, cat_group) VALUES ('parcela', 'Consignado', 'gasto'),
      ('salario', '💼 Salário Líquido', 'renda');
    INSERT INTO payees (id, name, transfer_acct) VALUES ('credor', 'Consignado Exemplo', 'emp');
    INSERT INTO transactions (id, acct, date, amount, category, description, transferred_id) VALUES
      ('salario', 'banco', 20260430, 600000, 'salario', NULL, NULL),
      ('outras-despesas', 'banco', 20260430, -220000, 'parcela', NULL, NULL),
      ('pagamento', 'banco', 20260430, -80000, 'parcela', 'credor', 'contrapartida'),
      ('contrapartida', 'emp', 20260430, 80000, NULL, NULL, 'pagamento');`);
  const window = { from: 20260401, to: 20260501, openAccountsOnly: false };
  const facts = { ...EVIDENCIA.months[MES], budgetedLoanAccounts: [..._budgetedLoanAccounts(db, window.from, window.to)],
    cashLoanPayments: cashLoanPayments(db, window) };
  const caixa = { [MES]: fetchCashMonth(MES, new Date(2026, 4, 15), db) };
  const executar = contractsDoc => runTool(fontes({ caixa,
    evidencia: { ...EVIDENCIA, contractsDoc, months: { [MES]: facts } } }), TOOL, { de: MES, ate: MES, visao: 'ambas' });

  assert.deepEqual(facts.budgetedLoanAccounts, ['emp']);
  assert.deepEqual([...facts.cashLoanPayments], [['emp', 80000]]);
  const { rows: [abril] } = await executar(CONTRATOS);
  assert.equal(abril.realizado.despesa, 3000);
  assert.equal(abril.economica.realizado.despesa.valor, 2700, '2.200 de outras despesas + 300 de encargos + 200 de saúde');
  assert.equal(abril.economica.realizado.resultado.valor, 4800);

  const { rows: [semComposicao] } = await executar(null);
  for (const total of [semComposicao.economica.realizado.despesa, semComposicao.economica.realizado.resultado]) {
    assert.equal(total.valor, null);
    assert.match(total.motivo, /consignado.*composição desconhecida/);
  }
});

test('mês em andamento confirma o salário dividido em categorias mescladas e filtra as demais folhas pelo caixa', async t => {
  const mes = '2026-05';
  const hoje = `${mes}-15`;
  const slip = (tipo, dia, bruto) => folha(tipo, [rubrica('10', 'vencimento', 'provento', bruto),
    rubrica('30', 'desconto', 'previdencia', 5000), rubrica('50', 'desconto', 'saude', 1000)],
  { competencia: mes, disponibilidade: `${mes}-${dia}` });
  const recebida = slip('mensal', '10', 100000);
  const ausente = slip('plr', '05', 200000);
  const divergente = { ...slip('rescisao', '08', 150000), competencia: '2026-04' };
  const deHoje = slip('ferias', '15', 300000);
  const futura = slip('decimoTerceiro', '30', 400000);
  const payslips = [recebida, ausente, divergente, deHoje, futura];
  const forecast = projecao();
  const creditoConfirmado = recebida.liquido + 100;
  const creditoDivergente = divergente.liquido + 101;
  const realizado = { receita: creditoConfirmado + creditoDivergente, despesa: 2000, aportes: 0 };
  Object.assign(forecast.months[0], { realizado, receita: payslips.reduce((total, p) => total + p.liquido, 0) });
  const sources = fontes({ doc: docCom(...payslips), forecast, today: hoje,
    evidencia: { ...EVIDENCIA, contas: [] },
    caixa: { [mes]: { ...realizado, receita: realizado.receita + deHoje.liquido } } });
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(readFileSync(join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  db.exec(`INSERT INTO accounts (id, name, offbudget) VALUES ('banco', 'Conta Exemplo', 0), ('fora', 'Conta Fora', 1);
    INSERT INTO category_groups (id, name, is_income) VALUES ('renda', 'Renda', 1);
    INSERT INTO categories (id, name, cat_group) VALUES ('salario', '💼 Salário Líquido', 'renda');
    INSERT INTO categories (id, name, cat_group, tombstone) VALUES ('salario-antigo', 'Salário Antigo', 'renda', 1);
    INSERT INTO category_mapping (id, transferId) VALUES ('salario-antigo', 'salario');`);
  const lancar = db.prepare(`INSERT INTO transactions (id, acct, date, amount, category) VALUES (?, ?, ?, ?, ?)`);
  db.prepare('INSERT INTO transactions (id, acct, date, amount, isParent) VALUES (?, ?, ?, ?, 1)')
    .run(recebida.tipo, 'banco', 20260510, creditoConfirmado);
  const filho = db.prepare(`INSERT INTO transactions (id, acct, date, amount, category, parent_id, isChild)
    VALUES (?, 'banco', 20260510, ?, ?, ?, 1)`);
  filho.run('salario-1', 50000, 'salario-antigo', recebida.tipo);
  filho.run('salario-2', creditoConfirmado - 50000, 'salario', recebida.tipo);
  lancar.run(ausente.tipo, 'fora', 20260505, ausente.liquido, 'salario');
  lancar.run(divergente.tipo, 'banco', 20260508, creditoDivergente, 'salario');
  lancar.run(deHoje.tipo, 'banco', 20260515, deHoje.liquido, 'salario');
  lancar.run(futura.tipo, 'banco', 20260530, futura.liquido, 'salario');
  sources.realizedPayslipCredits = input => checkRealizedPayslipCredits({ ...input, db });

  const args = { de: mes, ate: mes, visao: 'ambas' };
  const [row] = (await runTool(sources, TOOL, args)).rows;
  assert.equal(row.realizado.receita, 2382.01);
  assert.equal(row.economica.realizado.parcial, true);
  assert.equal(row.economica.realizado.renda.valor, 2442.01);
  assert.match(row.economica.motivos.realizado, /rescisao.*2026-04/);
  assert.match(row.economica.motivos.realizado, /plr.*2026-05/);
  assert.doesNotMatch(row.economica.motivos.realizado, /mensal|ferias|decimoTerceiro/);
  assert.deepEqual(row.economica.motivos.folhasExcluidas, ['plr (2026-05)', 'rescisao (2026-04)']);
  assert.equal(row.economica.realizado.despesa.valor, 30);
  assert.equal(row.economica.realizado.resultado.valor, 2412.01);
  assert.deepEqual(row.economica.realizado.savingsContribution.porTipoFolha.map(item => item.tipoFolha), ['mensal']);
  assert.equal(row.economica.realizado.savingsContribution.valor, 50);
  assert.equal(row.economica.previsto.renda.valor, 11500);
  assert.equal(row.economica.previsto.despesa.valor, 50);
  assert.equal(row.economica.previsto.savingsContribution.valor, 250);

  delete forecast.months[0].realizado;
  const [semSplit] = (await runTool(sources, TOOL, args)).rows;
  assert.equal(semSplit.economica.realizado.renda.valor, 5442.01, 'a fonte de caixa inclui o crédito de hoje');

  db.exec("DELETE FROM transactions WHERE acct = 'banco'");
  const [semCredito] = (await runTool(sources, TOOL, args)).rows;
  assert.equal(semCredito.economica.realizado, null);
  assert.match(semCredito.economica.motivos.realizado, /crédito.*confirmado/);

  sources.realizedPayslipCredits = async () => { throw new Error('erro de leitura'); };
  const [semConferencia] = (await runTool(sources, TOOL, args)).rows;
  assert.equal(semConferencia.economica.realizado, null);
  assert.match(semConferencia.economica.motivos.realizado, /conferência indisponível/);
});

test('D4: contrapartida e FGTS calculados sem extrato saem estimated', async () => {
  const result = await runTool(fontes({ caixa: { [MES]: CAIXA_ABRIL }, doc: DOC }), TOOL,
    { de: MES, ate: MES, visao: 'economica' });
  const savings = result.rows[0].economica.realizado.savingsContribution;

  assert.equal(savings.patronal, 250);
  assert.equal(savings.natureza, 'estimated');
  assert.equal(savings.porTipoFolha[0].natureza, 'estimated');
});

test('D8: folha não regular entra em savingsContribution com o tipo declarado', async () => {
  const decimo = folha('decimoTerceiro', [
    rubrica('10', 'vencimento', 'provento', 200000),
    rubrica('30', 'desconto', 'previdencia', 10000),
  ], { competencia: '2026-03', disponibilidade: '2026-03-20', fgtsRecolher: 8000 });
  const doc = docCom(decimo);
  const sources = fontes({ doc, caixa: { '2026-03': { receita: 190000, despesa: 0, aportes: 10000, motivo: null } } });
  const result = await runTool(sources, TOOL, { de: '2026-03', ate: '2026-05', visao: 'economica' });
  const savings = result.rows[0].economica.realizado.savingsContribution;

  assert.deepEqual(savings.porTipoFolha.map(item => item.tipoFolha), ['decimoTerceiro']);
  assert.equal(savings.porTipoFolha[0].previdencia, 100);
  assert.equal(savings.porTipoFolha[0].fgts, 80);
  const maio = porMes(result, '2026-05').economica;
  assert.equal(maio.orcado, null);
  assert.equal(maio.previsto, null);
  assert.match(maio.motivos.previsto, /sem holerite mensal de referência/);
});

test('referência de mês misto reaproveita apenas a folha regular', async () => {
  const plr = folha('plr', [
    rubrica('10', 'vencimento', 'provento', 200000),
    rubrica('30', 'desconto', 'previdencia', 10000),
    rubrica('50', 'desconto', 'saude', 5000),
  ], { competencia: '2026-03' });
  const sources = fontes({ doc: docCom(REGULAR, plr), caixa: { [MES]: CAIXA_ABRIL } });
  const result = await runTool(sources, TOOL, { de: MES, ate: '2026-05', visao: 'ambas' });

  const abril = porMes(result, MES).economica.realizado;
  assert.equal(abril.renda.valor, 7650);
  assert.equal(abril.despesa.valor, 3550);
  assert.deepEqual(abril.savingsContribution.porTipoFolha.map(item => item.tipoFolha), ['mensal', 'plr']);

  const maio = porMes(result, '2026-05').economica;
  for (const coluna of [maio.orcado, maio.previsto]) {
    assert.equal(coluna.renda.valor, 2500);
    assert.equal(coluna.despesa.valor, 500);
    assert.equal(coluna.savingsContribution.valor, 1550);
    assert.deepEqual(coluna.savingsContribution.porTipoFolha.map(item => item.tipoFolha), ['mensal']);
  }
});

const MAIO = '2026-05';
const JUNHO = '2026-06';
const DISPONIVEL_EM_MAIO = { competencia: MAIO, disponibilidade: `${MAIO}-30` };
const ADIANTAMENTO_ABRIL = folha('adiantamento', [
  rubrica('10', 'vencimento', 'provento', 20000), rubrica('50', 'desconto', 'saude', 3000),
], { fgtsRecolher: 7000 });
const ADIANTAMENTO_MAIO = folha('adiantamento', [
  rubrica('10', 'vencimento', 'provento', 30000), rubrica('50', 'desconto', 'saude', 4000),
], { ...DISPONIVEL_EM_MAIO, fgtsRecolher: 2000 });
const PLR_MAIO = folha('plr', [
  rubrica('10', 'vencimento', 'provento', 200000), rubrica('30', 'desconto', 'previdencia', 10000),
  rubrica('50', 'desconto', 'saude', 2500),
], DISPONIVEL_EM_MAIO);
const MENSAL_MAIO = folha('mensal', [
  rubrica('10', 'vencimento', 'provento', 100000), rubrica('50', 'desconto', 'saude', 8000),
  rubrica('60', 'desconto', 'compensacao', 30000),
], DISPONIVEL_EM_MAIO);

function projetarMaioEJunho(doc) {
  const forecast = projecao({ coverage: [true, true], months: [
    { ym: 202605, label: 'Mai', receita: 100000, receitaOrcada: 100000, transferencias: 0 },
    { ym: 202606, label: 'Jun', receita: 200000, receitaOrcada: 200000, transferencias: 0 },
  ] });
  return runTool(fontes({ forecast, doc }), TOOL, { de: MAIO, ate: JUNHO, visao: 'ambas' });
}

function verificarEstimativa(row, retencoes, despesa, poupanca, motivo) {
  for (const nome of ['orcado', 'previsto']) {
    const coluna = row.economica[nome];
    assert.equal(coluna.renda.valor, row[nome].receita + retencoes);
    assert.equal(coluna.despesa.valor, despesa);
    assert.equal(coluna.resultado.valor, coluna.renda.valor - despesa);
    assert.deepEqual(Object.fromEntries(coluna.savingsContribution.porTipoFolha
      .map(item => [item.tipoFolha, item.valor])), poupanca);
    assert.equal(coluna.savingsContribution.valor, Object.values(poupanca).reduce((total, valor) => total + valor, 0));
    assert.equal(coluna.renda.natureza, 'estimated');
    if (motivo) assert.match(row.economica.motivos[nome], motivo);
  }
}

test('mês só com adiantamento usa a mensal de referência e mantém um adiantamento por mês', async () => {
  const { rows: [maio, junho] } = await projetarMaioEJunho(docCom(REGULAR, ADIANTAMENTO_ABRIL, ADIANTAMENTO_MAIO));

  verificarEstimativa(maio, 1540, 540, { mensal: 1550, adiantamento: 20 }, /sem holerite mensal.*2026-04/);
  verificarEstimativa(junho, 1530, 530, { mensal: 1550, adiantamento: 70 }, /sem holerite mensal.*2026-04/);
});

test('mês só com PLR soma seus efeitos aos regulares de referência uma vez', async () => {
  const { rows: [maio, junho] } = await projetarMaioEJunho(docCom(REGULAR, ADIANTAMENTO_ABRIL, PLR_MAIO));

  verificarEstimativa(maio, 1655, 555, { mensal: 1550, adiantamento: 70, plr: 150 }, /sem holerite mensal.*2026-04/);
  verificarEstimativa(junho, 1530, 530, { mensal: 1550, adiantamento: 70 });
});

test('mês com mensal usa suas próprias folhas e vira referência regular do mês seguinte', async () => {
  const { rows: [maio, junho] } = await projetarMaioEJunho(docCom(REGULAR, ADIANTAMENTO_ABRIL,
    ADIANTAMENTO_MAIO, PLR_MAIO, MENSAL_MAIO));

  verificarEstimativa(maio, 245, 145, { mensal: 0, adiantamento: 20, plr: 150 });
  verificarEstimativa(junho, 120, 120, { mensal: 0, adiantamento: 20 });
});

test('folha mensal com crédito futuro só entra no próprio mês', async () => {
  const mensalJunho = { ...MENSAL_MAIO, disponibilidade: `${JUNHO}-01` };
  const { rows: [maio, junho] } = await projetarMaioEJunho(docCom(ADIANTAMENTO_MAIO, mensalJunho));

  verificarEstimativa(maio, 40, 40, { adiantamento: 20 }, /sem holerite mensal de referência/);
  verificarEstimativa(junho, 80, 80, { mensal: 0 });
});

test('mês sem folhas próprias nem mensal de referência tem planos econômicos indisponíveis', async () => {
  const { rows: [, junho] } = await projetarMaioEJunho(docCom(ADIANTAMENTO_MAIO));

  for (const nome of ['orcado', 'previsto']) {
    assert.equal(junho.economica[nome], null);
    assert.match(junho.economica.motivos[nome], /sem holerite mensal de referência/);
  }
});

test('D5: mês sem plano econômico sai null com motivo; projetado vem da referência como estimado', async () => {
  const forecast = projecao({ coverage: [true, false], months: [
    { ym: 202605, label: 'Mai', receita: 100000, receitaOrcada: 100000, transferencias: 0 },
    { ym: 202606, label: 'Jun', receita: 100000, receitaOrcada: null, transferencias: 0 },
  ] });
  const result = await runTool(fontes({ forecast, doc: DOC }), TOOL,
    { de: '2026-05', ate: '2026-06', visao: 'ambas' });
  const junho = porMes(result, '2026-06');

  assert.equal(junho.economica.orcado, null);
  assert.match(junho.economica.motivos.orcado, /sem plano|orçamento/i);
  assert.equal(junho.economica.previsto.renda.valor, 2500, 'receita projetada (1.000) + retenções da referência (1.500)');
  assert.equal(junho.economica.previsto.renda.natureza, 'estimated');
  assert.equal(junho.economica.previsto.despesa.valor, 500);
  assert.match(result.escopo.economica.estimativa, /último mês|referência|estimat/i);
});

test('D10: Envelope sai parcial, sem orçado econômico por mês', async () => {
  const forecast = projecao({ budgetMode: 'envelope', coverage: [true, true], months: [
    { ym: 202605, label: 'Mai', receita: 100000, receitaOrcada: 100000, transferencias: 0 },
    { ym: 202606, label: 'Jun', receita: 100000, receitaOrcada: 100000, transferencias: 0 },
  ] });
  const result = await runTool(fontes({ forecast, doc: DOC }), TOOL,
    { de: '2026-05', ate: '2026-06', visao: 'ambas' });

  assert.equal(result.comparacaoParcial, true);
  for (const row of result.rows) {
    assert.equal(row.economica.orcado, null);
    assert.match(row.economica.motivos.orcado, /Envelope/i);
    assert.equal(row.economica.comparavel.comparavel, false);
    assert.match(row.economica.comparavel.motivo, /Envelope/i);
  }
});

test('visão padrão (caixa) não ganha campos; economica e ambas mudam só o recorte', async () => {
  const caixa = { [MES]: CAIXA_ABRIL };
  const padrao = await runTool(fontes({ caixa, doc: DOC }), TOOL, { de: MES, ate: MES });
  assert.equal('economica' in padrao.rows[0], false);
  assert.equal('economica' in padrao.escopo, false);

  const economica = await runTool(fontes({ caixa, doc: DOC }), TOOL, { de: MES, ate: MES, visao: 'economica' });
  assert.equal('orcado' in economica.rows[0], false);
  assert.equal('realizado' in economica.rows[0], false);
  assert.ok(economica.rows[0].economica.realizado);

  const ambas = await runTool(fontes({ caixa, doc: DOC }), TOOL, { de: MES, ate: MES, visao: 'ambas' });
  assert.ok(ambas.rows[0].realizado);
  assert.ok(ambas.rows[0].economica.realizado);
});

test('visão desconhecida é erro de entrada', async () => {
  await assert.rejects(
    runTool(fontes({ caixa: { [MES]: CAIXA_ABRIL }, doc: DOC }), TOOL, { de: MES, ate: MES, visao: 'mercado' }),
    /invalid_arguments/);
});

test('Pergunte: os valores econômicos saem formatados em reais nos fatos', async () => {
  const result = await runTool(fontes({ caixa: { [MES]: CAIXA_ABRIL }, doc: DOC }), TOOL,
    { de: MES, ate: MES, visao: 'ambas' });
  const fato = fatosReais(result, TOOL, '', 'BRL', '');
  const econ = fato.rows[0].economica.realizado;

  assert.equal(econ.renda.valor, 'R$ 7.500,00');
  assert.equal(econ.despesa.valor, 'R$ 3.500,00');
  assert.equal(econ.savingsContribution.valor, 'R$ 1.550,00');
  assert.equal(econ.savingsContribution.patronal, 'R$ 250,00');
  assert.equal(econ.resultado.valor, 'R$ 4.000,00');
});
