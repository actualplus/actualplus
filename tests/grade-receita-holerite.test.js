'use strict';
// "Realizado mês a mês" fecha com o holerite: o total de cada linha é a soma do
// que ela abre e a receita é a do mês inteiro. Banco e holerites sintéticos.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildAllocationSummary } = require('../actual/insights.js');
const { buildHistoricalGrade } = require('../actual/grade-historica.js');
const modelo = require('../web/plano-model.js');
const { fechoDaFolha } = require('../actual/grade-folha.js');

const { MONTH, rub, slip, doc, mensal, plr, bonus, comCompensacao, report, gradeOf, TABLE,
  comHolerite } = require('./_grade-holerite-fixture.js');

const sum = rows => rows.reduce((total, row) => total + (row.values[0] ?? 0), 0);
const bucket = (grade, key) => grade.buckets.find(b => b.key === key);

/** As quatro contas que a tela precisa fechar. */
function assertCloses(grade, cashChange) {
  const m = grade.months[0];
  assert.equal(sum(grade.incomeSources), m.receita, 'soma das fontes = Receita');
  const despesas = grade.buckets.filter(b => ['fixos', 'guilt', 'outros'].includes(b.key));
  assert.equal(sum(despesas), m.despesa, 'soma dos pilares = Total de despesas');
  for (const b of grade.buckets.filter(x => x.groups.length)) {
    assert.equal(sum(b.groups), b.values[0], `${b.key}: soma dos grupos`);
    for (const g of b.groups) assert.equal(sum(g.cats), g.values[0], `${g.grp}: soma das categorias`);
  }
  assert.equal(m.receita - m.despesa - m.aportes, m.saldo, 'Saldo após aportes');
  assert.equal(m.saldo + m.transferencias, cashChange, 'caixa fecha');
}

test('tabela do mês com holerite: receita completa e cada linha fecha', () => {
  const r = report({ ...TABLE, payslips: comHolerite() });
  const grade = gradeOf(r);
  const m = grade.months[0];
  assert.deepEqual(
    { receita: m.receita, despesa: m.despesa, aportes: m.aportes, saldo: m.saldo, transferencias: m.transferencias },
    { receita: 2_000_000, despesa: 1_100_000, aportes: 190_000, saldo: 710_000, transferencias: -10_000 });
  assertCloses(grade, 700_000);
  assert.equal(r.income.effective, 1_000_000, 'a receita-base dos pilares não muda');
});

test('linhas do holerite saem com origin payroll; as demais, transaction', () => {
  const grade = gradeOf(report({ ...TABLE, payslips: comHolerite() }));
  const salario = grade.incomeSources.find(s => s.labelKey === 'net');
  assert.deepEqual([salario.cat, salario.values], ['Salário líquido de tributos', [1_000_000]]);
  const fixos = bucket(grade, 'fixos');
  const folha = fixos.groups.find(g => g.origin === 'payroll');
  assert.equal(folha.grp, 'Despesas descontadas no holerite');
  assert.deepEqual(folha.cats.map(c => [c.labelKey, c.values[0], c.origin]),
    [['contribuicao', 150_000, 'payroll'], ['saude', 50_000, 'payroll']]);
  assert.equal(fixos.origin, 'transaction');
  assert.equal(bucket(grade, 'inv').origin, 'payroll', 'só há previdência da folha');
  assert.deepEqual(bucket(grade, 'inv').groups, []);
  const outras = [...grade.incomeSources.filter(s => s.origin !== 'payroll'),
    ...grade.buckets.flatMap(b => b.groups).filter(g => g !== folha).flatMap(g => [g, ...g.cats])];
  assert.ok(outras.length && outras.every(row => row.origin === 'transaction'));
});

test('Investimentos abre em descontado na folha e aporte lançado', () => {
  const grade = gradeOf(report({ ...TABLE, contribution: 40_000, payslips: comHolerite() }));
  const cats = bucket(grade, 'inv').groups.flatMap(g => g.cats);
  assert.deepEqual(cats.map(c => [c.labelKey, c.values[0], c.origin]),
    [['invested', 40_000, 'transaction'], ['investedPayroll', 190_000, 'payroll']]);
  assertCloses(grade, 700_000);
});

const CENARIOS = {
  'sem holerite': { credits: [600_000, 1_000_000], rent: 900_000 },
  'folha extraordinária': { credits: [600_000, 300_000], rent: 900_000, payslips: doc(mensal(), plr()) },
  'extraordinária já aportada': { credits: [600_000, 300_000], rent: 900_000, contribution: 30_000,
    payslips: doc(mensal(), plr()) },
  'só extraordinária': { credits: [300_000], rent: 100_000, payslips: doc(plr()) },
  'sem crédito casado': { credits: [123_000], rent: 900_000, payslips: doc(mensal(), plr()) },
  Envelope: { ...TABLE, mode: 'envelope', payslips: comHolerite() },
};
for (const [nome, spec] of Object.entries(CENARIOS)) {
  test(`invariantes do mês: ${nome}`, () => assertCloses(gradeOf(report(spec)), 700_000));
}

test('folha extraordinária creditada: a receita leva só o líquido creditado', () => {
  const grade = gradeOf(report(CENARIOS['folha extraordinária']));
  assert.equal(grade.months[0].receita, 600_000 + 300_000 + 400_000);
});

test('mês sem holerite: sem linha nem grupo de folha', () => {
  const grade = gradeOf(report(CENARIOS['sem holerite']));
  assert.equal(grade.months[0].receita, 1_600_000);
  assert.deepEqual(grade.incomeSources.map(s => s.cat), ['Salario']);
  assert.ok(grade.buckets.flatMap(b => b.groups).every(g => g.origin === 'transaction'));
});

test('payload sem resultReceived cai na receita antiga, sem linha da folha', () => {
  const grade = buildHistoricalGrade([{ month: MONTH, label: 'ago/26', report: {
    income: { effective: 500_000, categories: [{ name: 'Salario', received: 500_000 }] },
    expenses: { total: 0 },
  } }]);
  assert.equal(grade.months[0].receita, 500_000);
  assert.deepEqual(grade.incomeSources.map(s => s.cat), ['Salario']);
});

test('paridade: Saldo após aportes menos o consignado = Não alocado do Plano', () => {
  for (const nome of ['folha extraordinária', 'sem holerite']) {
    const r = report(CENARIOS[nome]);
    const allocation = buildAllocationSummary(r, { isCurrentMonth: false });
    const view = modelo.compositionView({ ...r, allocation }, 'Ago/26');
    const loan = allocation.consignadoPrincipal + allocation.consignadoSemComposicao;
    assert.equal(gradeOf(r).months[0].saldo - loan, view.unallocated, nome);
  }
});

// Folha cujo único evento é um adiantamento classificado como compensação.
const soAdiantamento = () => slip('mensal', '2026-08-30', [
  rub('8', 'vencimento', 200_000, 'compensacao'),
]);
const linhasDaFolha = grade => grade.incomeSources.filter(s => s.origin === 'payroll')
  .map(s => [s.labelKey, s.values[0]]);

test('compensação de adiantamento entra no salário líquido, sem linha própria', () => {
  const grade = gradeOf(report({ credits: [400_000], rent: 100_000, payslips: doc(comCompensacao()) }),
    300_000);
  assert.deepEqual(linhasDaFolha(grade), [['net', 1_000_000]]);
  assert.equal(grade.months[0].receita, 1_000_000);
  assertCloses(grade, 300_000);
});

test('só adiantamento: a compensação anula o salário e não vira desconto em folha', () => {
  const grade = gradeOf(report({ credits: [200_000], rent: 100_000, payslips: doc(soAdiantamento()) }),
    100_000);
  // Crédito de 2.000 menos 2.000 pagos adiantado: a linha zera e não aparece.
  assert.deepEqual(linhasDaFolha(grade), []);
  assert.equal(grade.months[0].receita, 0);
  assertCloses(grade, 100_000);
});

const termos = r => fechoDaFolha(r).terms.map(t => [t.key, t.amount]);

test('fecho: previdência já lançada como aporte sai com nome próprio', () => {
  const r = report({ ...TABLE, contribution: 190_000, payslips: comHolerite(),
    contas: [{ id: 'inv', rotulo: 'Previdência', papel: 'previdencia' }] });
  assert.equal(r.investimento.payroll, 0);
  assert.deepEqual(termos(r),
    [['fixed', 200_000], ['unknownLoan', 10_000], ['pensionRecorded', 190_000]]);
});

test('fecho: consignado já lançado por categoria sai com nome próprio', () => {
  const comConta = slip('mensal', '2026-08-30', mensal().rubricas
    .map(r => r.natureza === 'consignado' ? { ...r, conta: 'loan' } : r));
  const r = report({ ...TABLE, loans: { loan: [-10_000] }, payslips: doc(comConta, bonus()) });
  assert.deepEqual(termos(r),
    [['fixed', 200_000], ['investment', 190_000], ['loanRecorded', 10_000]]);
});

/** Folha mensal com o consignado em `parcelas` ([conta, valor]) e o relatório com `loans` lançados. */
function comConsignado(parcelas, loans) {
  const rubricas = [...mensal().rubricas.filter(r => r.natureza !== 'consignado'),
    ...parcelas.map(([conta, valor], i) => ({ ...rub(`6${i}`, 'desconto', valor, 'consignado'), conta }))];
  const folha = slip('mensal', '2026-08-30', rubricas);
  return report({ credits: [folha.liquido, 1_000_000], rent: 900_000, loans,
    payslips: doc(folha, bonus()) });
}
const PILARES = [['fixed', 200_000], ['investment', 190_000]];

const LANCADOS = [
  { nome: 'menor que a prestação', lancados: [[-5_000, 20260830, 'c-xfer', 'Parte da parcela']],
    resto: [['unknownLoan', 115_000], ['loanRecorded', 5_000]] },
  { nome: 'igual à prestação', lancados: [-120_000], resto: [['loanRecorded', 120_000]] },
  { nome: 'maior que a prestação', lancados: [-150_000], resto: [['unknownLoan', 120_000]] },
  { nome: 'com crédito de renovação', lancados: [-120_000, 50_000],
    resto: [['loanRecorded', 120_000]] },
  { nome: 'com crédito maior que o pago', lancados: [[-10_000, 20260830, 'c-xfer', 'Parte da parcela'], 30_000],
    resto: [['unknownLoan', 110_000], ['loanRecorded', 10_000]] },
];
for (const { nome, lancados, resto } of LANCADOS) {
  test(`fecho: consignado lançado ${nome}`, () => {
    const r = comConsignado([['loan', 120_000]], { loan: lancados });
    assert.deepEqual(termos(r), [...PILARES, ...resto]);
    assert.equal(r.fixos.payrollCoverage.skippedCount, Number(resto.some(([name]) => name === 'loanRecorded')));
  });
}

test('fecho: a prestação em duas rubricas conta uma vez contra o lançado', () => {
  const r = comConsignado([['loan', 60_000], ['loan', 60_000]], { loan: [-60_000] });
  assert.deepEqual(termos(r), [...PILARES, ['unknownLoan', 60_000], ['loanRecorded', 60_000]]);
});

test('fecho: sobra de uma conta de consignado não cobre a falta de outra', () => {
  const r = comConsignado([['loan', 100_000], ['loan2', 80_000]],
    { loan: [-150_000], loan2: [[-30_000, 20260830, 'c-xfer', 'Parte da parcela']] });
  assert.deepEqual(termos(r), [...PILARES, ['unknownLoan', 150_000], ['loanRecorded', 30_000]]);
});

test('fecho: uma conta de consignado lançada e outra não', () => {
  const r = comConsignado([['loan', 100_000], ['loan2', 80_000]], { loan: [-100_000] });
  assert.deepEqual(termos(r),
    [...PILARES, ['unknownLoan', 80_000], ['loanRecorded', 100_000]]);
});

test('fecho: previdência de folha extraordinária sem crédito não vira diferença', () => {
  const r = report({ credits: [600_000], rent: 900_000, payslips: doc(mensal(), plr()) });
  assert.deepEqual(termos(r), [['fixed', 200_000], ['investment', 190_000],
    ['unknownLoan', 10_000]]);
});

// Adiantamento creditado; a folha mensal, com os descontos, ainda não.
const adiantamento = () => slip('adiantamento', '2026-08-15',
  [rub('1', 'vencimento', 400_000, 'provento')]);

test('folha casada só em parte: sem abertura de transferências nem fecho no mês', () => {
  const r = report({ credits: [400_000], rent: 900_000, payslips: doc(mensal(), adiantamento()) });
  assert.equal(r.income.payroll.state, 'regular');
  assert.equal(fechoDaFolha(r), null);
  assert.equal(gradeOf(r).transfers, undefined);
});

for (const mode of ['tracking', 'envelope']) {
  test(`fecho com o consignado da folha no modo ${mode}`, () => {
    const r = report({ ...TABLE, mode, payslips: comHolerite() });
    assert.deepEqual(termos(r),
      [['fixed', 200_000], ['investment', 190_000], ['unknownLoan', 10_000]]);
  });
}

test('previdência extraordinária e compensação: os mesmos descontos nas duas páginas', () => {
  const r = report({ credits: [400_000, 300_000], rent: 100_000,
    payslips: doc(comCompensacao(), plr()) });
  const grade = gradeOf(r);
  assert.deepEqual(linhasDaFolha(grade), [['net', 1_000_000],
    ['netProfitSharing', 300_000]]);
  assert.equal(sum(grade.incomeSources), grade.months[0].receita);
  const calc = modelo.baseFormationView({ ...r, regime: 'closed' })
    .rows.find(row => row.key === 'withheld');
  assert.equal(calc.amount, 400_000);
  assert.equal(fechoDaFolha(r).retained, 400_000);
});
