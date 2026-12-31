'use strict';
// Receita extraordinária (13º, PLR, abono, férias) creditada no mês entra como
// fonte própria da composição do Plano. A receita-base dos pilares não muda.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fetchMonthlySpendingReport, buildAllocationSummary, computeSavingsRate } = require('../actual/insights.js');
const { _monthResultFromReport } = require('../actual/big4.js');
const { createLocaleContext } = require('../lib/i18n');
const modelo = require('../web/plano-model.js');
const {
  MONTH, budget, doc, mensal, plr, mensalComPrevidencia, plrComPrevidencia, decimoComPrevidencia, report, PLAN,
} = require('./_folha-extraordinaria.js');

test('receita extraordinária creditada entra como fonte sem mudar a receita-base dos pilares', () => {
  const { report: r, allocation } = report();
  assert.equal(r.income.received, 800_000, 'a base dos pilares continua sem o PLR');
  assert.equal(r.income.pillarBase, 800_000);
  assert.equal(r.income.payroll.extraordinaryCreditedNet, 300_000);
  assert.equal(allocation.incomeBasis, 800_000);
  assert.equal(allocation.extraordinaryIncome, 300_000);
  assert.equal(allocation.signedUses, 1_000_000);
  assert.equal(allocation.unallocated, 800_000 + 300_000 - 1_000_000);
  assert.equal(allocation.deficit, 0);
  assert.equal(allocation.monthResult.income, 1_100_000, 'o Resultado já usa resultReceived com o extraordinário');
});

test('mês sem extraordinário mantém exatamente a composição anterior', () => {
  const { allocation } = report({ extraCredit: false });
  assert.equal(allocation.extraordinaryIncome, 0);
  assert.equal(allocation.incomeBasis, 800_000);
  assert.equal(allocation.unallocated, -200_000);
  assert.equal(allocation.deficit, 200_000);
});

test('extraordinário sem crédito no mês não entra como fonte', () => {
  const { report: r, allocation } = report({ extraCredit: false, payslips: doc(mensal(), plr()) });
  assert.equal(r.income.receivedRaw, 800_000);
  assert.equal(r.income.payroll.extraordinaryCreditedNet, 0);
  assert.equal(allocation.extraordinaryIncome, 0);
  assert.equal(allocation.unallocated, -200_000);
  assert.equal(allocation.deficit, 200_000);
});

test('previdência da folha extraordinária fica fora do pilar e dos dois lados da composição', () => {
  const { report: r, allocation } = report({
    salaryCredit: 750_000, extraCreditAmount: 270_000, rent: -900_000,
    payslips: doc(mensalComPrevidencia(), plrComPrevidencia()),
  });
  assert.equal(r.income.received, 800_000, 'a receita-base continua sem o extraordinário');
  assert.equal(r.income.payroll.extraordinaryCreditedNet, 270_000);
  assert.equal(r.payroll.extraordinaryInvestment, 30_000);
  assert.equal(r.investimento.payrollExtraordinary, 30_000);
  assert.equal(r.investimento.payroll, 50_000, 'o pilar mede só a folha regular');
  assert.equal(r.pillars.investment.amount, 50_000);
  assert.equal(computeSavingsRate(r), 6, 'a taxa usa o mesmo recorte do pilar: só a folha regular');
  assert.equal(allocation.extraordinaryIncome, 270_000, 'só o líquido creditado');
  assert.equal(allocation.parcels.investment, 50_000);
  assert.equal(allocation.unallocated, 800_000 + 270_000 - 900_000 - 50_000);
  assert.equal(allocation.deficit, 0);
});

test('previdência de folha extraordinária não casada com crédito não entra na fonte', () => {
  const { report: r, allocation } = report({
    salaryCredit: 750_000, extraCreditAmount: 270_000, rent: -900_000,
    payslips: doc(mensalComPrevidencia(), plrComPrevidencia(), decimoComPrevidencia()),
  });
  assert.equal(r.income.payroll.extraordinaryCreditedNet, 270_000, 'só a PLR casou com crédito');
  assert.equal(r.investimento.payrollExtraordinary, 50_000, 'informativo: PLR + 13º');
  assert.equal(allocation.extraordinaryIncome, 270_000);
  assert.equal(allocation.unallocated, 800_000 + 270_000 - 900_000 - 50_000);
  assert.equal(allocation.deficit, 0);
});

test('duas folhas extraordinárias casadas somam só o líquido das duas', () => {
  const { report: r, allocation } = report({
    extraCredits: [270_000, 100_000], salaryCredit: 750_000, rent: -900_000,
    payslips: doc(mensalComPrevidencia(), plrComPrevidencia(), decimoComPrevidencia()),
  });
  assert.equal(r.income.payroll.extraordinaryCreditedNet, 370_000);
  assert.equal(r.investimento.payrollExtraordinary, 50_000);
  assert.equal(allocation.extraordinaryIncome, 370_000);
  assert.equal(allocation.unallocated, 800_000 + 370_000 - 900_000 - 50_000);
  assert.equal(allocation.deficit, 0);
});

test('sem previdência extraordinária a fonte extraordinária fica igual ao líquido creditado', () => {
  const { report: r, allocation } = report({
    salaryCredit: 750_000, extraCreditAmount: 300_000, rent: -900_000,
    payslips: doc(mensalComPrevidencia(), plrComPrevidencia({ previdencia: 0 })),
  });
  assert.equal(r.investimento.payrollExtraordinary, 0);
  assert.equal(r.investimento.payroll, 50_000);
  assert.equal(allocation.extraordinaryIncome, 300_000);
  assert.equal(allocation.unallocated, 800_000 + 300_000 - 900_000 - 50_000);
  assert.equal(allocation.deficit, 0);
});

test('previdência extraordinária já lançada como aporte não entra duas vezes na fonte', () => {
  const { report: r, allocation } = report({
    salaryCredit: 750_000, extraCreditAmount: 270_000, rent: -900_000,
    contribution: 30_000, plan: { contas: [{ id: 'inv', papel: 'previdencia' }] },
    payslips: doc(mensalComPrevidencia(), plrComPrevidencia()),
  });
  assert.equal(r.investimento.budgetNet, 30_000, 'o lançamento já está no fluxo');
  assert.equal(r.investimento.payrollExtraordinary, 0, 'a previdência extraordinária foi descontada');
  assert.equal(r.investimento.payroll, 50_000, 'só a previdência regular ficou sem lançamento');
  assert.equal(r.pillars.investment.amount, 80_000);
  assert.equal(allocation.extraordinaryIncome, 270_000, 'só o líquido entra na fonte');
  assert.equal(allocation.parcels.investment, 80_000);
  assert.equal(allocation.unallocated, 800_000 + 270_000 - 900_000 - 80_000);
  assert.equal(allocation.deficit, 0);
});

test('folha extraordinária não creditada no mês não entra na fonte nem no pilar', () => {
  const { report: r, allocation } = report({
    extraCredit: false, salaryCredit: 750_000, rent: -900_000,
    payslips: doc(mensalComPrevidencia(), plrComPrevidencia({ disponibilidade: '2026-09-15' })),
  });
  assert.equal(r.income.payroll.extraordinaryCreditedNet, 0);
  assert.equal(r.investimento.payrollExtraordinary, 0);
  assert.equal(r.investimento.payroll, 50_000);
  assert.equal(allocation.extraordinaryIncome, 0);
  assert.equal(allocation.unallocated, 800_000 - 900_000 - 50_000);
  assert.equal(allocation.deficit, 150_000);
});

test('impostos e compensação da folha extraordinária nunca entram na fonte', () => {
  const { report: r, allocation } = report({
    salaryCredit: 750_000, extraCreditAmount: 245_000, rent: -900_000,
    payslips: doc(mensalComPrevidencia(), plrComPrevidencia({ compensacao: 25_000 })),
  });
  assert.equal(r.income.payroll.extraordinaryCreditedNet, 245_000, 'líquido já descontada a compensação');
  assert.equal(r.investimento.payrollExtraordinary, 30_000);
  assert.equal(allocation.extraordinaryIncome, 245_000);
  assert.notEqual(allocation.extraordinaryIncome, 400_000);
  assert.notEqual(allocation.extraordinaryIncome, 300_000, 'imposto não é fonte');
});

test('sem folha regular conciliada a base já inclui o crédito e o extraordinário não soma de novo', () => {
  const summary = buildAllocationSummary({
    income: { received: 300_000, payroll: { state: 'none', extraordinaryCreditedNet: 300_000 } },
    fixos: { spent: 100_000 }, guiltFree: { spent: 0 }, other: { spent: 0 },
    hiddenExpenses: 0, unplanned: { uncategorized: { total: 0 } },
    investimento: { netFlow: 0 }, reserva: { netFlow: 0 },
  }, { isCurrentMonth: false });
  assert.equal(summary.extraordinaryIncome, 0);
  assert.equal(summary.incomeBasis, 300_000);
  assert.equal(summary.unallocated, 200_000);
});

test('compositionView usa a receita extraordinária e separa a sobra da receita e do extraordinário', () => {
  const { allocation } = report();
  const data = { allocation, classification: { enabled: { guiltFree: true } } };
  const view = modelo.compositionView(data, 'Ago/26');
  const extra = view.segments.find(segment => segment.key === 'extraordinaryIncome');
  assert.ok(extra, 'segmento de receita extraordinária');
  assert.equal(extra.amount, 300_000);
  assert.equal(extra.kind, 'source');
  assert.equal(extra.label, 'Receita extraordinária');
  assert.notEqual(extra.colorKey, '--seg-free', 'não usa a cor de transferência');
  assert.ok(extra.rawPct < 0, 'desenha do lado das fontes');
  assert.equal(view.extraordinaryIncome, 300_000);
  assert.equal(view.unallocated, 100_000);
  assert.equal(view.deficitAmount, 0);
  assert.equal(view.leftoverFromIncome, 0, 'a base regular não sobrou');
  assert.equal(view.leftoverFromExtraordinary, 100_000);
  assert.match(modelo.compositionSegmentTip(extra), /13º, férias e PLR/);

  const en = modelo.createForLocale(createLocaleContext('en'));
  const enView = en.compositionView(data, 'Aug/26');
  const enExtra = enView.segments.find(segment => segment.key === 'extraordinaryIncome');
  assert.equal(enExtra.label, 'Extraordinary income');
  assert.match(en.compositionSegmentTip(enExtra), /13th salary/);
});

test('compositionView separa a sobra quando a receita-base também sobra', () => {
  const data = {
    allocation: {
      incomeBasis: 1_000_000,
      extraordinaryIncome: 300_000,
      parcels: { fixed: 800_000, guiltFree: 0, other: 0, investment: 0, savings: 0 },
      consignadoPrincipal: 0,
      unallocated: 500_000,
    },
    classification: { enabled: { guiltFree: true } },
  };
  const view = modelo.compositionView(data, 'Ago/26');
  assert.equal(view.unallocated, 500_000);
  assert.equal(view.leftoverFromIncome, 200_000);
  assert.equal(view.leftoverFromExtraordinary, 300_000);
});

test('compositionView: com extraordinário ainda em déficit, o rombo é a cauda e o extra é fonte', () => {
  const data = {
    allocation: {
      incomeBasis: 1_000_000,
      extraordinaryIncome: 300_000,
      parcels: { fixed: 1_500_000, guiltFree: 0, other: 0, investment: 0, savings: 0 },
      consignadoPrincipal: 0,
      unallocated: -200_000,
      deficit: 200_000,
    },
    classification: { enabled: { guiltFree: true } },
  };
  const view = modelo.compositionView(data, 'Ago/26');
  const extra = view.segments.find(segment => segment.key === 'extraordinaryIncome');
  assert.ok(extra);
  assert.equal(view.unallocated, -200_000);
  assert.equal(view.deficitAmount, 200_000);
  assert.equal(view.deficitKind, 'income');
  assert.equal(view.segments.some(segment => segment.key === 'unallocated'), false);
  assert.equal(view.mode, 'reconciled');
  assert.match(modelo.compositionSegmentTip(extra), /não aumenta os tetos/);
  assert.equal(modelo.deficitKey(view), 'composition.deficitExtraordinary');
});

test('compositionView: contorno do déficit começa onde acabam as fontes (base + extraordinária)', () => {
  const viewFor = ({ income, extraordinary, used }) => modelo.compositionView({
    allocation: {
      incomeBasis: income,
      extraordinaryIncome: extraordinary,
      parcels: { fixed: used, guiltFree: 0, other: 0, investment: 0, savings: 0 },
      consignadoPrincipal: 0,
      unallocated: income + extraordinary - used,
      deficit: Math.max(0, used - income - extraordinary),
    },
    classification: { enabled: { guiltFree: true } },
  }, 'Ago/26');

  // Exemplo do achado: R$ 10.000 de base, R$ 3.000 extraordinários e
  // R$ 15.000 de usos. O déficit é R$ 2.000, não os R$ 5.000 acima da base.
  const parcial = viewFor({ income: 1_000_000, extraordinary: 300_000, used: 1_500_000 });
  assert.equal(parcial.deficitAmount, 200_000);
  assert.equal(parcial.deficitKind, 'income');
  // O eixo vai de -3.000 a +15.000 (span de 18.000); a base fica em 13.000 e
  // as fontes terminam em 16.000. O contorno cobre os 2.000 finais.
  assert.ok(Math.abs(parcial.incomeMarkerPct - (13_000 / 18_000) * 100) < 1e-9,
    'o marco da receita-base permanece separado');
  assert.ok(Math.abs(parcial.deficitStartPct - (16_000 / 18_000) * 100) < 1e-9);
  const overflowWidthPct = 100 - parcial.deficitStartPct;
  assert.ok(Math.abs(overflowWidthPct - (2_000 / 18_000) * 100) < 1e-9,
    `contorno cobre ${overflowWidthPct}% da faixa, não os 5.000/18.000 acima da base`);

  // A extraordinária cobre todo o excedente: não há déficit nem contorno.
  const coberto = viewFor({ income: 1_000_000, extraordinary: 500_000, used: 1_500_000 });
  assert.equal(coberto.deficitAmount, 0);
  assert.equal(coberto.deficitKind, null);

  // Sem extraordinária, o contorno continua começando no marco da receita-base.
  const semExtra = viewFor({ income: 1_000_000, extraordinary: 0, used: 1_500_000 });
  assert.equal(semExtra.deficitAmount, 500_000);
  assert.equal(semExtra.deficitStartPct, semExtra.incomeMarkerPct);
  assert.ok(Math.abs((100 - semExtra.deficitStartPct) - (5_000 / 15_000) * 100) < 1e-9);
});

const CAPS = Object.freeze({ fixedRatioMax: 0.6, guiltFreeRatioMax: 0.2, investmentRatioMin: 0.1,
  savingsRatioMin: 0.05 });

test('déficit não muda por tirar a previdência extraordinária dos dois lados', () => {
  const { allocation } = report({
    salaryCredit: 750_000, extraCreditAmount: 270_000, rent: -1_200_000,
    payslips: doc(mensalComPrevidencia(), plrComPrevidencia()),
  });
  assert.equal(allocation.deficit, 1_200_000 + 80_000 - 800_000 - 300_000);
});

const comConsignado = r => ({ ...r, payroll: { ...r.payroll,
  fixed: { ...r.payroll?.fixed, consignadoPrincipal: 40_000, consignadoSemComposicao: 5_000 } } });

/** @type {Array<[string, Record<string, any>, (r: any) => any]>} */
const UNALLOCATED_CASES = [
  ['com extraordinária', {}, r => r],
  ['com amortização do consignado', {}, comConsignado],
  ['com resgate', { contribution: -70_000 }, r => r],
  ['sem folha', { payslips: null }, r => r],
];
for (const [name, options, adjust] of UNALLOCATED_CASES) {
  test(`não alocado é o mesmo na barra e no histórico: ${name}`, () => {
    const r = adjust(report(options).report);
    const bar = buildAllocationSummary(r, { isCurrentMonth: false });
    const history = _monthResultFromReport(r, CAPS);
    assert.equal(history.unallocated.amount, bar.unallocated);
    assert.equal(history.unallocated.pct, Math.round(bar.unallocated / history.income * 100));
  });
}

test('mês em andamento: o histórico usa o não alocado da barra', () => {
  const db = budget();
  const r = fetchMonthlySpendingReport(MONTH, db, 0, { planConfig: { ...PLAN },
    referenceDate: new Date(2026, 7, 31), payslipDoc: doc(mensal(), plr()), contractsDoc: null,
    includeAccounts: false });
  db.close();
  assert.equal(r.income.partial, true);
  const bar = buildAllocationSummary(r, { isCurrentMonth: true });
  assert.equal(_monthResultFromReport(r, CAPS).unallocated.amount, bar.unallocated);
});
