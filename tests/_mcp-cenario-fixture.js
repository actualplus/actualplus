'use strict';
// Payload sintético de `/api/forecast` para a simulação de cenários: quatro meses, uma
// categoria estimada, uma guiada por agenda, um aporte, uma receita, um banco, um cartão
// e duas dívidas (uma com contrato PRICE, outra consignada). Orçado difere do Projetado.

const evento = (id, name, date, amount, catId, extra = {}) => ({ id, kind: 'schedule', scheduleId: id,
  name, date, originalDueDate: date, amount, catId, category: name, overdue: false, ...extra });

const ALUGUEL = evento('s-alu', 'Aluguel', '2026-10-20', -200000, 'alu');
const SALARIO = evento('s-sal', 'Salário', '2026-10-25', 800000, 'sal');
const PRESTACAO = evento('s-emp', 'Prestação', '2026-11-10', -34002, 'emp-cat');

const categoria = (id, cat, values, extra = {}) => ({ id, cat, values,
  valuesBgt: [null, null, null, null], driven: false, floor: [0, 0, 0, 0], ...extra });

function payload() {
  const events = [ALUGUEL, SALARIO, PRESTACAO];
  let run = 100000;
  return {
    asOf: '2026-10-12', projecaoFim: '2026-12-11', currentMo: 202610,
    kpis: { saldoHoje: 100000, saldoBase: 50000 },
    budgetCoverage: [true, true, false, false],
    months: [202610, 202611, 202612, 202701].map((ym, i) => ({ ym, label: ['Out', 'Nov', 'Dez', 'Jan'][i],
      receita: 800000, receitaOrcada: i < 2 ? 700000 : null, transferencias: 0 })),
    buckets: [
      { key: 'fixos', groups: [{ grp: 'Casa', cats: [
        categoria('alu', 'Aluguel', [200000, 200000, 200000, 200000],
          { driven: true, valuesBgt: [200000, 200000, null, null] }),
        categoria('emp-cat', 'Prestação', [34002, 34002, 34002, 34002], { driven: true })] }] },
      { key: 'guilt', groups: [{ grp: 'Lazer', cats: [categoria('rest', 'Restaurante',
        [60000, 60000, 60000, 60000], { valuesBgt: [30000, 30000, null, null] })] }] },
      { key: 'inv', groups: [{ grp: 'Aportes', cats: [
        categoria('apo', 'Investimentos', [50000, 50000, 50000, 50000])] }] },
    ],
    aporteCatIds: ['apo'],
    incomeSources: [{ id: 'sal', cat: 'Salário', grp: 'Receitas',
      values: [800000, 800000, 800000, 800000], valuesBgt: [700000, 700000, null, null] }],
    oneoffs: [], divergences: [],
    projecao: events.map(event => { run += event.amount; return { ...event, cumulative: run }; }),
    debts: [
      { id: 'emp', name: 'Empréstimo Sintético', balance: 1000000, system: 'PRICE', monthlyRate: 0.01,
        installment: 34002, remaining: 35, indexed: false, payroll: false, offBudget: true, scheduleId: 's-emp' },
      { id: 'consig', name: 'Consignado Sintético', balance: 500000, system: null, monthlyRate: null,
        installment: null, remaining: null, indexed: false, payroll: true, offBudget: true, scheduleId: null },
    ],
    accountCash: {
      asOf: '2026-10-12', end: '2026-12-11', undatedCards: [], salary: null,
      accounts: [
        { id: 'banco', name: 'Banco Sintético', tipo: 'caixa', balance: 100000, limite: 50000 },
        { id: 'cartao', name: 'Cartão Sintético', tipo: 'cartao', balance: 0, limite: null },
      ],
      events: events.map(event => ({ ...event, account: 'banco', transferAccount: null, peerId: null })),
      cardBills: [],
      cardCycles: [
        { cardId: 'cartao', from: '2026-09-28', to: '2026-10-28', start: '2026-09-29', date: '2026-11-05' },
        { cardId: 'cartao', from: '2026-10-28', to: '2026-11-28', start: '2026-10-29', date: '2026-12-04' },
      ],
    },
  };
}

module.exports = { payload };
