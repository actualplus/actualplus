'use strict';
// Dívida ou Reserva sintética, passada pelo núcleo REAL: um cheque especial com
// taxa medida (base do teto de "dívida cara"), um empréstimo com CET do Open Finance abaixo do teto, um consignado e um
// financiamento com taxa do extrato, e a Reserva abaixo de um mês de despesa.
// Os nomes são genéricos e os valores, inventados.
const dates = require('../../lib/dates.js');
const {
  buildDestinationLadder, annualFromMonthly, RESERVE_INCOME_TAX, RATE_WINDOW_MONTHS,
} = require('../../actual/divida-ou-reserva.js');

function buildDebtReserveFixture(now = new Date('2026-06-12T14:00:00')) {
  const window = dates.rollingWindow(now, 1);
  const reserve = { balance: 930000, minimum: 1420000, minimumBasis: /** @type {const} */ ('fixos'),
    month: 1420000, target: 8520000, targetMonths: 6 };
  const emergencyRate = annualFromMonthly(0.08);
  const rateMonths = Array.from({ length: RATE_WINDOW_MONTHS },
    (_, i) => dates.monthKey(dates.monthsAgo(now, RATE_WINDOW_MONTHS - i)));
  const cdiAnnual = 0.149;
  const reserveYield = { cdiAnnual, netAnnual: cdiAnnual * (1 - RESERVE_INCOME_TAX), refDate: dates.addDays(window.asOf, -1) };
  const ladder = buildDestinationLadder({
    overdrafts: [{ id: 'conta-alfa', name: 'Conta Alfa', kind: 'chequeEspecial', amount: 348000,
      annualRate: annualFromMonthly(0.08), rateSource: 'medido', installment: null, rateMonths }],
    revolving: [],
    loans: [
      { id: 'emprestimo', name: 'Empréstimo pessoal', kind: 'emprestimo', amount: 1260000,
        annualRate: 0.642, rateSource: 'pluggy', installment: null, payroll: false },
      { id: 'consignado', name: 'Consignado', kind: 'consignado', amount: 21000000,
        annualRate: 0.185, rateSource: 'extrato', installment: 645000, payroll: true },
      { id: 'financiamento', name: 'Financiamento imobiliário', kind: 'emprestimo', amount: 38000000,
        annualRate: 0.099, rateSource: 'extrato', installment: 580900, payroll: false },
    ],
    reserve, reserveYield, emergencyRate,
  });
  return { ok: true, asOf: window.asOf, nextRefreshAt: window.nextRefreshAt,
    reserve, reserveYield, emergencyRate, incomeTax: RESERVE_INCOME_TAX,
    averageMonths: 3, rateWindowMonths: RATE_WINDOW_MONTHS, ...ladder };
}

module.exports = { buildDebtReserveFixture };
