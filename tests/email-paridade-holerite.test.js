'use strict';
// Executivo, Orçado vs Realizado, pilares e `_monthResultSummary` no mesmo mês, com e sem
// holerite. Banco, contas e holerites sintéticos.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-paridade-holerite-'));
const dbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.directDbPath = dbPath;

const { budget, doc, mensal, slip, rub, PLAN, MONTH } = require('./_grade-holerite-fixture.js');
Object.assign(config.actualBudget, PLAN);

const { payslipStore } = require('../actual/holerite.js');
const { debtContractsStore } = require('../actual/contratos-divida.js');
const { fetchExecutiveReportData, _savingsRateWithPayroll } = require('../actual/reports.js');
const { fetchMonthlySpendingReport, buildAllocationSummary, computeSavingsRate } =
  require('../actual/insights.js');
const { buildExecutiveEmailDocument } = require('../email/executive.js');
const { buildMonthlySpendingDocument } = require('../email/monthly-spending.js');
const { getTheme, fmt, fmtPlain, destinoTextLines } = require('../email/theme.js');

test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

// Salário 6.000 líquido, aluguel 9.000 (orçado 7.000), aporte 500 na conta, sem categoria 100.
const CREDIT = 600_000;
const RENT = 900_000;
const RENT_BUDGET = 700_000;
const CONTRIBUTION = 50_000;
const UNCATEGORIZED = 10_000;
// 13º: líquido 3.000 creditado, 300 de previdência.
const DECIMO = 300_000;
const decimo = () => slip('13_salario', '2026-08-15', [
  rub('1', 'vencimento', 400_000, 'provento'), rub('2', 'desconto', 70_000, 'imposto'),
  rub('5', 'desconto', 30_000, 'previdencia'),
]);

function writeFixture() {
  const mem = budget({ credits: [CREDIT, DECIMO], rent: RENT, contribution: CONTRIBUTION });
  mem.prepare('INSERT INTO reflect_budgets (id, category, month, amount) VALUES (?,?,?,?)')
    .run('b1', 'c-fix', 202608, RENT_BUDGET);
  mem.prepare(`INSERT INTO transactions (id, amount, date, category, isParent, transferred_id, acct)
    VALUES ('solto', ?, 20260818, NULL, 0, NULL, 'a1')`).run(-UNCATEGORIZED);
  fs.rmSync(dbPath, { force: true });
  fs.writeFileSync(dbPath, mem.serialize());
  mem.close();
}

/** Os dois e-mails e o resumo do Dashboard do mesmo mês. */
function read(t, payslips) {
  writeFixture();
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 9, 15, 12) });
  t.mock.method(payslipStore, 'read', () => payslips);
  t.mock.method(debtContractsStore, 'read', () => CONTRATOS);
  const report = fetchMonthlySpendingReport(MONTH, undefined, 0, { includeAccounts: false });
  const summary = buildAllocationSummary(report, { isCurrentMonth: false }).monthResult;
  const executive = fetchExecutiveReportData(2026, 8, {
    investmentAccountName: 'Investimentos', savingsAccountName: 'Economias',
  });
  return {
    report, summary, executive,
    executiveDoc: buildExecutiveEmailDocument(executive, getTheme()),
    spendingDoc: buildMonthlySpendingDocument(report),
  };
}

const texto = value => String(value).replace(/ | /g, ' ');
const has = (haystack, needle) => assert.ok(texto(haystack).includes(texto(needle)),
  `faltou "${needle}" em:\n${haystack}`);

/** Mensal com o consignado ligado à conta do contrato: juros 30, principal 70. */
const comConsignado = () => {
  const base = mensal();
  return { ...base, rubricas: base.rubricas.map(r => (r.natureza === 'consignado'
    ? { ...r, conta: 'loan' } : r)) };
};
const CONTRATOS = { contas: { loan: { contrato: { numero: '1' }, prestacoes: [
  { numero: 1, vencimento: '2026-08-30', pagamento: '2026-08-30', valor: 10_000,
    principal: 7_000, juros: 3_000, situacao: 'paga', saldoAnterior: 100_000, saldoApos: 93_000 },
] } } };
const COM_HOLERITE = () => doc(comConsignado(), decimo());

for (const [name, payslips] of /** @type {Array<[string, () => any]>} */ (
  [['com holerite', COM_HOLERITE], ['sem holerite', () => doc()]])) {
  test(`receita, despesa, resultado e aporte têm um valor só — ${name}`, t => {
    const { report, summary, executive, executiveDoc, spendingDoc } = read(t, payslips());
    const payroll = report.fixos.payroll.total;
    assert.equal(executive.receita.total, summary.income);
    assert.equal(executive.despesas.operationalTotal, summary.expense);
    assert.equal(report.expenses.total, summary.expense);
    assert.equal(summary.income - summary.expense, summary.result);
    assert.equal(executive.investimentos.net + executive.economias.net, summary.aportes);
    assert.equal(executive.investimentos.net, report.investimento.netContribution);
    assert.equal(executive.economias.net, report.reserva.netContribution);

    // Destino fecha com a despesa do topo.
    const destino = executive.despesas.byGroup.reduce((sum, g) => sum + g.total, 0);
    assert.equal(destino + executive.holerite.despesa, summary.expense);

    has(executiveDoc.text, `Receita: ${fmtPlain(summary.income)}.`);
    has(executiveDoc.text, `Despesas: ${fmtPlain(summary.expense)}.`);

    // A manchete compara só o que tem orçamento, e a soma dos pilares fecha com ela.
    const comparable = summary.expense - payroll;
    has(spendingDoc.text, `Acima do orçado: ${fmt(comparable - RENT_BUDGET)}.`);
    const rows = [report.fixos.spent - payroll - report.fixos.budgeted,
      report.guiltFree.spent - report.guiltFree.budgeted,
      report.expenses.other - report.other.budgeted];
    assert.equal(rows.reduce((sum, value) => sum + value, 0), comparable - RENT_BUDGET);
    has(spendingDoc.text, `Outros: orçado ${fmt(0)}; realizado ${fmtPlain(report.expenses.other)}`);
    has(spendingDoc.text, `Sem categoria: realizado ${fmtPlain(UNCATEGORIZED)}`);
  });
}

test('holerite: o desconto aparece em linha própria e fora da comparação', t => {
  const { report, summary, executive, executiveDoc, spendingDoc } = read(t, COM_HOLERITE());
  const payroll = report.fixos.payroll.total;
  assert.ok(payroll > 0);
  // Juros entram na despesa; o principal é transferência e fica fora do resultado.
  assert.equal(report.payroll.fixed.consignadoPrincipal, 7_000);
  assert.equal(report.payroll.fixed.consignado, 3_000);
  assert.equal(executive.holerite.despesa, payroll);
  assert.equal(executive.holerite.receita, summary.income - CREDIT - DECIMO);
  has(executiveDoc.text, `Do holerite: ${fmtPlain(executive.holerite.receita)} na receita e `
    + `${fmtPlain(payroll)} na despesa.`);
  has(executiveDoc.text, `Descontos do holerite: ${fmt(payroll)}`);
  has(executiveDoc.html, 'Descontos do holerite');
  has(spendingDoc.text, `Descontos do holerite, fora da comparação: ${fmtPlain(payroll)}. `
    + `Despesa do mês: ${fmtPlain(summary.expense)}.`);
  has(spendingDoc.text, `Receita do mês com o holerite: ${fmtPlain(summary.income)}.`);
});

test('13º: a taxa mede o mesmo recorte dos pilares e o aporte extraordinário sai à parte', t => {
  const { report, executive, executiveDoc } = read(t, COM_HOLERITE());
  const aportes = report.investimento.netContribution + report.reserva.netContribution;
  assert.equal(report.investimento.payrollExtraordinary, 30_000);
  assert.equal(computeSavingsRate(report), Math.round(aportes / report.income.effective * 100));
  assert.equal(executive.savingsRate, computeSavingsRate(report));
  assert.equal(executive.investimentos.payroll, report.investimento.payroll);
  assert.ok(executive.investimentos.payroll > 0);
  assert.equal(executive.investimentos.extraordinary, 30_000);
  has(executiveDoc.text, `${executive.savingsRate}% da receita-base`);
  has(executiveDoc.text, `${fmtPlain(30_000)} de previdência do 13º, férias ou PLR`);
  has(executiveDoc.text, `${fmtPlain(executive.investimentos.payroll)} pelo holerite`);
  // A variante com o holerite segue contando o extraordinário dos dois lados.
  assert.ok(_savingsRateWithPayroll(report, MONTH).extraordinaria > 0);
});

test('sem holerite, o Executivo não fala em holerite', t => {
  const { executiveDoc, spendingDoc } = read(t, doc());
  assert.doesNotMatch(executiveDoc.text + executiveDoc.html, /holerite/i);
  assert.doesNotMatch(spendingDoc.text + spendingDoc.html, /holerite/i);
});

test('receita por fonte: maior diferença, depois maior valor, e o resto somado', () => {
  writeFixture();
  const report = fetchMonthlySpendingReport(MONTH, undefined, 0,
    { includeAccounts: false, payslipDoc: null, referenceDate: new Date(2026, 9, 15) });
  const fonte = (name, received, budgeted) => ({ name, received, budgeted });
  const income = { ...report.income, categories: [fonte('Reembolso', 3, 0),
    fonte('Aluguel recebido', 90_000, 90_000), fonte('Salário', 600_000, 600_000),
    fonte('Freela', 40_000, 100_000), fonte('Juros', 5_000, 0)] };
  const { text, html } = buildMonthlySpendingDocument({ ...report, income });
  const order = ['Freela:', 'Juros:', 'Reembolso:', '+2 outras fontes:'];
  const at = order.map(label => text.indexOf(label));
  assert.deepEqual([...at].sort((a, b) => a - b), at, text);
  assert.ok(at.every(index => index >= 0), text);
  has(text, `+2 outras fontes: ${fmtPlain(690_000)}`);
  has(html, `+2 outras fontes: ${fmtPlain(690_000)}`);
});

test('Destino: os descontos do holerite não caem em "outros grupos"', () => {
  const groups = Array.from({ length: 9 }, (_, i) => ({ name: `Grupo ${i}`, total: 100_000 - i }));
  const lines = destinoTextLines([...groups, { name: 'Descontos do holerite', total: 1, own: true }],
    'no mês');
  assert.ok(lines.some(line => line.startsWith('Descontos do holerite:')), lines.join('\n'));
});
