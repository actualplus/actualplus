// @ts-check
'use strict';
require('./_setup');

/**
 * Payload da folha para o cenário (`actual/cenario-folha.js`): só o último
 * `mensal`, com os proventos escolhíveis, o consignado vinculado à conta de
 * dívida e a data prevista de fim pelo contrato. Sem holerite, `null`.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildScenarioPayroll } = require('../actual/cenario-folha.js');
const Cenario = require('../web/cenario-model.js');

const rubrica = (codigo, descricao, tipo, valor, natureza, extra = {}) => ({
  codigo, descricao, referencia: null, tipo, valor, natureza, saldoDevedor: null, ...extra,
});

/** @returns {any} */
function payslip(competencia, tipo, extra = {}) {
  const rubricas = [
    rubrica('0001', 'SALARIO BASE', 'vencimento', 800000, 'provento'),
    rubrica('0002', 'ADICIONAL EXEMPLO', 'vencimento', 100000, 'provento'),
    rubrica('1001', 'INSS EXEMPLO', 'desconto', 90000, 'imposto'),
    rubrica('1002', 'IRRF EXEMPLO', 'desconto', 120000, 'imposto'),
    rubrica('2001', 'CONTRIB FUNDO S/ REMUN', 'desconto', 50000, 'previdencia'),
    rubrica('4001', 'EMPRESTIMO CONSIGNADO', 'desconto', 150000, 'consignado',
      { conta: 'emprestimo', saldoDevedor: 3000000 }),
  ];
  return { competencia, tipo, parcela: null, rubricas,
    totalVencimentos: 900000, totalDescontos: 420000, liquido: 480000,
    baseIrrf: 700000, dependentesIrrf: 1, disponibilidade: `${competencia}-30`, ...extra };
}

/** @returns {any} */
function document() {
  const holerites = {
    '2026-08:mensal': payslip('2026-08', 'mensal'),
    '2026-09:mensal': payslip('2026-09', 'mensal'),
    '2026-09:ferias': payslip('2026-09', 'ferias', { totalVencimentos: 500000, liquido: 300000 }),
  };
  return { schemaVersion: 2, naturezas: {}, holerites, bancos: {} };
}

/** @returns {any} */
const contracts = () => ({
  schemaVersion: 1,
  contas: {
    emprestimo: {
      contrato: { instituicao: 'Credora Sintética', numero: 'C-1', amortizacao: 'PRICE',
        indexador: null, juros: { taxa: 0.015, periodo: 'mensal' }, prestacao: 150000,
        prazoRemanescente: 6, desconto: 'folha', extratoEm: '2026-09-10' },
      prestacoes: [
        { vencimento: '2026-08-10', pagamento: '2026-08-10', saldoAnterior: 3120000, juros: 46800,
          correcao: null, iof: null, seguro: null, taxas: null, mora: null, amortizacao: 103200,
          amortizacaoJuros: null, fgts: null, prestacao: 150000, saldoApos: 3016800 },
        { vencimento: '2026-09-10', pagamento: '2026-09-10', saldoAnterior: 3016800, juros: 45252,
          correcao: null, iof: null, seguro: null, taxas: null, mora: null, amortizacao: 104748,
          amortizacaoJuros: null, fgts: null, prestacao: 150000, saldoApos: 2912052 },
      ],
    },
  },
});

test('sem nenhum holerite o cenário da folha não existe', () => {
  assert.equal(buildScenarioPayroll({ doc: /** @type {any} */ ({ holerites: {} }), contractsDoc: contracts() }), null);
});

test('usa o último mensal, não a folha de férias da mesma competência', () => {
  const payroll = buildScenarioPayroll({ doc: document(), contractsDoc: contracts(), today: '2026-10-01' });
  assert.equal(payroll.month, '2026-09');
  assert.equal(payroll.net, 480000);
  assert.equal(payroll.gross, 900000);
  assert.equal(payroll.pension, 50000);
  assert.equal(payroll.dependents, 1);
  assert.equal(payroll.payDay, '2026-09-30');
});

test('o par de compensação das férias fica fora do bruto e da conversão do cenário', () => {
  // Reapresentação de férias: o vencimento e o desconto de compensação se anulam
  // e já ficam fora de `earnings`; o bruto do cenário não pode inflá-los.
  const slip = {
    competencia: '2026-09', tipo: 'mensal', parcela: null,
    rubricas: [
      rubrica('0001', 'SALARIO BASE', 'vencimento', 600000, 'provento'),
      rubrica('9001', 'REAPRESENTACAO FERIAS', 'vencimento', 300000, 'compensacao'),
      rubrica('9002', 'COMPENSACAO FERIAS', 'desconto', 300000, 'compensacao'),
    ],
    totalVencimentos: 900000, totalDescontos: 300000, liquido: 600000,
    baseIrrf: null, dependentesIrrf: 0, disponibilidade: '2026-09-30',
  };
  const doc = /** @type {any} */ ({ schemaVersion: 2, naturezas: {}, holerites: { '2026-09:mensal': slip }, bancos: {} });
  const payroll = buildScenarioPayroll({ doc, contractsDoc: contracts(), today: '2026-10-01' });
  assert.equal(payroll.gross, 600000, 'bruto = proventos efetivos, sem a compensação');
  assert.deepEqual(payroll.earnings.map(item => item.codigo), ['0001']);
  // Sem previdência nem dependentes, o ganho de R$ 1.000 sobre R$ 6.000 vale
  // R$ 490,35; sobre o total inflado de R$ 9.000 daria R$ 725,00.
  const impact = Cenario.payrollImpact({ payroll }, [{
    id: 'op-1', type: 'payroll', kind: 'gain', amount: 100000, from: '2026-10-01' }]);
  assert.equal(impact.deltaNet, 49035);
});

test('a base tributável vem da baseIrrf impressa, reconstruída como em figures', () => {
  const payroll = buildScenarioPayroll({ doc: document(), contractsDoc: contracts(), today: '2026-10-01' });
  // Base impressa 7.000 + INSS 900 + previdência 500 + 1 dependente (189,59).
  assert.equal(payroll.taxable, 858959);
  // O bruto efetivo continua somando os proventos, inclusive os isentos.
  assert.equal(payroll.gross, 900000);
});

test('holerite sem base impressa usa os proventos tributáveis como base do cenário', () => {
  const slip = payslip('2026-09', 'mensal', { baseIrrf: null });
  const doc = /** @type {any} */ ({ schemaVersion: 2, naturezas: {}, holerites: { '2026-09:mensal': slip }, bancos: {} });
  const payroll = buildScenarioPayroll({ doc, contractsDoc: contracts(), today: '2026-10-01' });
  // Sem base impressa, a base é a dos proventos tributáveis (o mesmo que `figures`).
  assert.equal(payroll.taxable, 900000);
  assert.equal(payroll.gross, 900000);
});

test('sem base impressa, o provento isento também fica fora da base tributável', () => {
  const slip = {
    competencia: '2026-09', tipo: 'mensal', parcela: null,
    rubricas: [
      rubrica('0001', 'SALARIO BASE', 'vencimento', 800000, 'provento'),
      rubrica('0002', 'AUXILIO CRECHE', 'vencimento', 100000, 'isento'),
    ],
    totalVencimentos: 900000, totalDescontos: 0, liquido: 900000,
    baseIrrf: null, dependentesIrrf: 0, disponibilidade: '2026-09-30',
  };
  const doc = /** @type {any} */ ({ schemaVersion: 2, naturezas: {}, holerites: { '2026-09:mensal': slip }, bancos: {} });
  const payroll = buildScenarioPayroll({ doc, contractsDoc: contracts(), today: '2026-10-01' });
  assert.equal(payroll.gross, 900000);
  assert.equal(payroll.taxable, 800000);
});

/** Holerite de R$ 10.000,00 com INSS de R$ 988,09 e a previdência `desc` de R$ 400,00.
 * @param {string} desc @param {number} baseIrrf */
function pensionPayroll(desc, baseIrrf) {
  const slip = {
    competencia: '2026-09', tipo: 'mensal', parcela: null,
    rubricas: [
      rubrica('0001', 'SALARIO BASE', 'vencimento', 1000000, 'provento'),
      rubrica('1001', 'INSS EXEMPLO', 'desconto', 98809, 'imposto'),
      rubrica('2001', desc, 'desconto', 40000, 'previdencia'),
    ],
    totalVencimentos: 1000000, totalDescontos: 138809, liquido: 861191,
    baseIrrf, dependentesIrrf: 0, disponibilidade: '2026-09-30',
  };
  const doc = /** @type {any} */ ({ schemaVersion: 2, naturezas: {}, holerites: { '2026-09:mensal': slip }, bancos: {} });
  return buildScenarioPayroll({ doc, contractsDoc: contracts(), today: '2026-10-01' });
}

test('previdência fora da base (plano família) segue separada e não abate o IRRF do cenário', () => {
  const outside = pensionPayroll('PLANO FAMILIA', 901191);
  assert.equal(outside.taxable, 1000000, 'base impressa 9.011,91 + INSS 988,09');
  assert.equal(outside.pension, 40000, 'o total continua descontado do líquido');
  assert.equal(outside.pensionOutside, 40000);
  const official = pensionPayroll('CONTRIB FUNDO S/ REMUN', 861191);
  assert.equal(official.taxable, 1000000, 'base impressa 8.611,91 + INSS + previdência abatida');
  assert.equal(official.pension, 40000);
  assert.equal(official.pensionOutside, 0);
  const gain = [{ id: 'op-1', type: 'payroll', kind: 'gain', amount: 100000, from: '2026-10-01' }];
  const deltaOutside = Cenario.payrollImpact({ payroll: outside }, gain).deltaNet;
  const deltaOfficial = Cenario.payrollImpact({ payroll: official }, gain).deltaNet;
  assert.equal(deltaOutside, 68500, 'base IRRF 9.011,91, previdência proporcional só no líquido');
  assert.equal(deltaOfficial, 69600, 'base IRRF 8.611,91, previdência proporcional abatida da base');
});

test('provento isento não infla a base: mesmo ganho, mesmo delta com e sem a rubrica', () => {
  /** @param {any[]} isentos */
  const monthly = isentos => ({
    competencia: '2026-09', tipo: 'mensal', parcela: null,
    rubricas: [
      rubrica('0001', 'SALARIO BASE', 'vencimento', 800000, 'provento'),
      ...isentos,
      rubrica('1001', 'INSS EXEMPLO', 'desconto', 90000, 'imposto'),
      rubrica('2001', 'CONTRIB FUNDO S/ REMUN', 'desconto', 50000, 'previdencia'),
    ],
    totalVencimentos: 800000 + isentos.reduce((sum, item) => sum + item.valor, 0),
    totalDescontos: 140000, liquido: 660000 + isentos.reduce((sum, item) => sum + item.valor, 0),
    // Base impressa: 8.000,00 − INSS 900,00 − previdência 500,00, sem o auxílio-creche.
    baseIrrf: 660000, dependentesIrrf: 0, disponibilidade: '2026-09-30',
  });
  const payroll = (/** @type {any[]} */ isentos) => {
    const doc = /** @type {any} */ ({ schemaVersion: 2, naturezas: {},
      holerites: { '2026-09:mensal': monthly(isentos) }, bancos: {} });
    return buildScenarioPayroll({ doc, contractsDoc: { contas: {} }, today: '2026-10-01' });
  };
  const gain = { id: 'op-1', type: 'payroll', kind: 'gain', amount: 100000, from: '2026-10-01' };
  const delta = (/** @type {any[]} */ isentos) =>
    Cenario.payrollImpact({ payroll: payroll(isentos) }, [gain]).deltaNet;
  const creche = [rubrica('0002', 'AUXILIO CRECHE', 'vencimento', 100000, 'isento')];
  assert.equal(payroll(creche).gross, 900000, 'o isento está no bruto efetivo');
  assert.equal(payroll(creche).taxable, 800000, 'e fora da base tributável');
  assert.equal(delta(creche), delta([]));
  assert.equal(delta(creche), 63141, 'base 8.000,00 → 9.000,00');
});

test('proventos escolhíveis: só vencimentos efetivos, com o valor do mês', () => {
  const payroll = buildScenarioPayroll({ doc: document(), contractsDoc: contracts(), today: '2026-10-01' });
  assert.deepEqual(payroll.earnings, [
    { codigo: '0001', descricao: 'SALARIO BASE', valor: 800000 },
    { codigo: '0002', descricao: 'ADICIONAL EXEMPLO', valor: 100000 },
  ]);
});

test('consignado: saldo do holerite e fim previsto pelo prazo remanescente do contrato', () => {
  const payroll = buildScenarioPayroll({ doc: document(), contractsDoc: contracts(), today: '2026-10-01' });
  const item = payroll.consignados[0];
  assert.equal(item.codigo, '4001');
  assert.equal(item.conta, 'emprestimo');
  assert.equal(item.valor, 150000);
  assert.equal(item.balance, 3000000);
  // Última prestação paga em 10/09 + 6 restantes.
  assert.equal(item.endDate, '2027-03-10');
});

test('consignado sem saldo no holerite continua listado, mas sem valor para quitar antes', () => {
  const doc = document();
  doc.holerites['2026-09:mensal'].rubricas.find(r => r.codigo === '4001').saldoDevedor = null;
  const payroll = buildScenarioPayroll({ doc, contractsDoc: contracts(), today: '2026-10-01' });
  assert.equal(payroll.consignados[0].balance, null);
});

test('sem contrato registrado, a referência da rubrica (parcela atual/total) dá o fim previsto', () => {
  const doc = document();
  doc.holerites['2026-09:mensal'].rubricas.find(r => r.codigo === '4001').referencia = '10/12';
  const payroll = buildScenarioPayroll({ doc, contractsDoc: { contas: {} }, today: '2026-10-01' });
  // Competência 09/26 é a parcela 10 de 12: faltam duas → novembro/26.
  assert.equal(payroll.consignados[0].endDate, '2026-11-30');
});

test('participação em saúde abatida pelo holerite segue separada no payload', () => {
  const slip = {
    competencia: '2026-09', tipo: 'mensal', parcela: null,
    rubricas: [
      rubrica('0001', 'SALARIO BASE', 'vencimento', 520000, 'provento'),
      rubrica('3001', 'PARTICIPACAO PLANO SAUDE', 'desconto', 20000, 'saude'),
    ],
    totalVencimentos: 520000, totalDescontos: 20000, liquido: 500000,
    baseIrrf: 500000, dependentesIrrf: 0, disponibilidade: '2026-09-30',
  };
  const doc = /** @type {any} */ ({ schemaVersion: 2, naturezas: {}, holerites: { '2026-09:mensal': slip }, bancos: {} });
  const payroll = buildScenarioPayroll({ doc, contractsDoc: contracts(), today: '2026-10-01' });
  assert.equal(payroll.taxable, 520000, 'rendimento anual: a saúde volta à base');
  assert.equal(payroll.healthDeducted, 20000);
  assert.equal(pensionPayroll('CONTRIB FUNDO S/ REMUN', 861191).healthDeducted, 0);
});
