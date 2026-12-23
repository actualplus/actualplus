'use strict';
// Custo do dinheiro sintético, com: juros de cheque especial mensais na conta corrente, IOF no
// mesmo dia, juros de parcela em split e os encargos da CREDORA pelo extrato. Um financiamento pago sem juros registrados fica fora do total,
// só no aviso de cobertura.
const dates = require('../../lib/dates.js');
const { COMPONENTS } = require('../../actual/custo-dinheiro.js');

function buildMoneyCostFixture(now = new Date('2026-06-12T14:00:00')) {
  const window = dates.rollingWindow(now, 365);
  const month = offset => dates.addDays(window.asOf, -offset);
  const transactions = [
    { id: 'j1', date: month(11), description: 'COBRANCA DE JUROS', account: 'Conta Corrente A', component: 'jurosConta', amount: 82000 },
    { id: 'i1', date: month(11), description: 'DEBITO DE IOF', account: 'Conta Corrente A', component: 'iof', amount: 9800 },
    { id: 'e1', date: month(15), description: 'Juros', account: 'Conta Digital', component: 'jurosEmprestimo', amount: 110000 },
    { id: 'j2', date: month(41), description: 'COBRANCA DE JUROS', account: 'Conta Corrente A', component: 'jurosConta', amount: 80000 },
    { id: 'i2', date: month(41), description: 'DEBITO DE IOF', account: 'Conta Corrente A', component: 'iof', amount: 11000 },
    { id: 'e2', date: month(75), description: 'Juros', account: 'Conta Digital', component: 'jurosEmprestimo', amount: 70000 },
    { id: 'm1', date: month(190), description: 'DEB JUROS DE MORA', account: 'Conta Corrente A', component: 'jurosConta', amount: 4200 },
    { id: 't1', date: month(220), description: 'TARIFA PACOTE DE SERVICOS', account: 'Conta Corrente A', component: 'tarifas', amount: 2995 },
    { id: 'f1', date: month(18), description: 'Prestação 08/2026 · extrato', competencia: '2026-08', origem: 'extrato',
      account: 'Empréstimo B', component: 'jurosEmprestimo', amount: 1600000 },
    { id: 'f2', date: month(18), description: 'Prestação 08/2026 · extrato', competencia: '2026-08', origem: 'extrato',
      account: 'Empréstimo B', component: 'correcao', amount: 900000 },
    { id: 'f3', date: month(18), description: 'Prestação 08/2026 · extrato', competencia: '2026-08', origem: 'extrato',
      account: 'Empréstimo B', component: 'iof', amount: 300000 },
    { id: 'f4', date: month(18), description: 'Prestação 08/2026 · extrato', competencia: '2026-08', origem: 'extrato',
      account: 'Empréstimo B', component: 'seguros', amount: 150000 },
  ];
  transactions.sort((a, b) => b.date.localeCompare(a.date));
  const total = transactions.reduce((sum, row) => sum + row.amount, 0);
  return {
    ok: true, asOf: window.asOf, windowStart: window.start, nextRefreshAt: window.nextRefreshAt, total,
    components: COMPONENTS.map(component => ({ ...component,
      total: transactions.filter(row => row.component === component.id).reduce((sum, row) => sum + row.amount, 0) })),
    transactions,
    loansWithoutSplit: [],
    installmentsWithoutCost: ['Prestação 01/2026 · extrato · Dívida Imóvel'],
    installmentsWithoutCostDetails: [{ competencia: '2026-01', origem: 'extrato', account: 'Dívida Imóvel' }],
  };
}

module.exports = { buildMoneyCostFixture };
