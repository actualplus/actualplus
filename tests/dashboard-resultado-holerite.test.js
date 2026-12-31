'use strict';
// O Resultado do topo diz quando inclui o holerite; sem ele, é o mesmo número
// de Transações e do Plano. Banco e holerites sintéticos.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { classifyTransaction } = require('../actual/fluxo.js');
const { buildAllocationSummary } = require('../actual/insights.js');
const { monthResultView, moneyFlowView } = require('../web/dashboard-model.js');
const { compositionView } = require('../web/plano-model.js');
const { aggregate } = require('../web/transacoes-model.js');
const { doc, mensal, report } = require('./_grade-holerite-fixture.js');
const { loadMes } = require('./_mes-harness.js');
const { semNbsp } = require('./_web-harness.js');

const CREDIT = 600_000;
const RENT = 900_000;

const summaryOf = payslips => {
  const spending = report({ credits: [CREDIT], rent: RENT, payslips });
  return { spending, allocation: buildAllocationSummary(spending, { isCurrentMonth: false }) };
};

const row = (amount, isIncome) => ({
  amount, date: '2026-08-15',
  flowKind: classifyTransaction({ offBudget: false, accountClosed: false, accountName: 'Conta',
    counterparty: null, groupName: isIncome ? 'Receitas' : 'Moradia', isIncome }),
});

test('sem holerite, o Resultado é o mesmo de Transações e do Plano', () => {
  const { spending, allocation } = summaryOf(null);
  const { result, payslipInResult } = allocation.monthResult;

  assert.equal(payslipInResult, false);
  assert.equal(result, CREDIT - RENT);
  assert.equal(aggregate([row(CREDIT, true), row(-RENT, false)]).net, result);
  assert.equal(compositionView({ allocation, income: spending.income }).deficitAmount, -result);
  assert.equal(monthResultView(allocation.monthResult).label, 'Déficit do mês');
});

test('com holerite, o rótulo do Resultado diz que o inclui', () => {
  const { allocation } = summaryOf(doc(mensal()));
  const summary = allocation.monthResult;

  assert.equal(summary.payslipInResult, true);
  assert.match(monthResultView(summary).label, /^(Resultado|Superávit|Déficit) com o holerite$/);
  assert.equal(monthResultView(summary, { partial: true }).label,
    'Resultado com o holerite até agora');
});

test('com holerite, Receita e Despesa dizem o mesmo e fecham o Resultado exibido', () => {
  const { spending, allocation } = summaryOf(doc(mensal()));
  const { income, expense, result } = allocation.monthResult;
  const { api } = loadMes();
  const flow = { totals: { income: spending.income.receivedRaw, expense: RENT } };
  const html = semNbsp(api._renderDestinoHeader(flow, allocation.monthResult));

  assert.match(html, />Receita com o holerite</);
  assert.match(html, />Despesa com o holerite</);
  assert.match(html, /com o holerite<\/span><span class="destino-hd-lbl-short">/);
  assert.equal(income - expense, result);
});

test('mês em andamento sem holerite: o Resultado é o mesmo de Transações', () => {
  const spending = report({ credits: [CREDIT], rent: RENT, payslips: null });
  const { monthResult } = buildAllocationSummary(spending, { isCurrentMonth: true });

  assert.equal(monthResult.payslipInResult, false);
  assert.equal(monthResult.result, aggregate([row(CREDIT, true), row(-RENT, false)]).net);
  assert.equal(monthResultView(monthResult, { partial: true }).label, 'Resultado até agora');
});

test('fluxo do Dashboard retira da despesa o principal de consignado lançado em categoria de gasto', () => {
  const summary = { income: 850_000, expense: 82_000, consignadoPrincipal: 30_000, payroll: {},
    expenseOffsets: [{ groupId: 'g-fix', amount: 30_000 }] };
  const flow = { spending: [{ group: 'Moradia', groupId: 'g-fix', value: 100_000 }] };
  const view = moneyFlowView(flow, { monthResult: summary });
  assert.equal(view.groups.reduce((sum, g) => sum + g.value, 0), summary.expense);
  assert.equal(view.groups.find(g => g.label === 'Moradia').value, 70_000);
});
