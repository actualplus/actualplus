'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildAllocationSummary } = require('../actual');
const { buildHistoricalGrade } = require('../actual/grade-historica.js');

// A linha da grade de Relatórios (receita − despesa − aportes) e o Não alocado do Plano
// (receita-base − pilares − Outros − aportes líquidos − amortização do consignado) são dois
// números. O mesmo rótulo para os dois foi o achado P1 da auditoria de vocabulário.

function report(over = {}) {
  return {
    income: { effective: 1000000, received: 900000, budgeted: 1000000 },
    fixos: { budgeted: 300000, spent: 300000, groups: [] },
    guiltFree: { budgeted: 100000, spent: 100000, groups: [] },
    other: { budgeted: 0, spent: 0, groups: [] },
    hiddenExpenses: 0,
    unplanned: { uncategorized: { total: 0, count: 0 } },
    expenses: { total: 400000 },
    investimento: { budgeted: 100000, spent: 100000, netFlow: 100000 },
    reserva: { budgeted: 0, spent: 50000, netFlow: -20000 },
    ...over,
  };
}

function gradeSaldo(rep) {
  return buildHistoricalGrade([{ month: '2026-07', label: 'jul/26', report: rep }]).months[0].saldo;
}

test('mês com resgate, receita recebida abaixo da efetiva e consignado: os dois números diferem', () => {
  const rep = report();
  const plano = buildAllocationSummary(rep, { isCurrentMonth: false });
  const planoConsignado = buildAllocationSummary(
    { ...rep, payroll: { fixed: { consignadoPrincipal: 30000 } } },
    { isCurrentMonth: false },
  );
  const grade = gradeSaldo(rep);

  assert.equal(grade, 1000000 - 400000 - 150000, 'grade: receita efetiva − despesa − aportes gastos');
  assert.notEqual(plano.unallocated, grade, 'Plano usa receita recebida e aporte líquido');
  assert.notEqual(planoConsignado.unallocated, plano.unallocated, 'a amortização só entra no Plano');
});

test('o rótulo da grade de Relatórios não é "Não alocado" (PT e EN)', () => {
  for (const [lang, esperado] of [['pt-BR', 'Saldo após aportes'], ['en', 'Balance after contributions']]) {
    const file = path.join(__dirname, '..', 'locales', lang, 'relatorios.json');
    const dict = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(dict['grade.notAllocated'], esperado, `${lang}: grade.notAllocated`);
  }
});
