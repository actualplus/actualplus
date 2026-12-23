'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildAllocationSummary } = require('../actual');

function report(overrides = {}) {
  return {
    income: { budgeted: 1200000, received: 600000, effective: 1200000 },
    fixos: { budgeted: 500000, spent: 500000 },
    guiltFree: { budgeted: 200000, spent: 200000 },
    other: { budgeted: 100000, spent: 0 },
    hiddenExpenses: 0,
    unplanned: { uncategorized: { total: 0 } },
    investimento: { budgeted: 0, spent: 0, netFlow: 0 },
    reserva: { budgeted: 0, spent: 0, netFlow: 0 },
    ...overrides,
  };
}

test('mês encerrado usa receita recebida e mostra o déficit real', () => {
  const summary = buildAllocationSummary(report(), { isCurrentMonth: false });

  assert.equal(summary.incomeBasis, 600000);
  assert.equal(summary.realizedUses, 700000);
  assert.equal(summary.balance, -100000);
});

test('other, ocultas e sem categoria reduzem o saldo sem duplicar zeroBudget', () => {
  const summary = buildAllocationSummary(report({
    income: { budgeted: 1200000, received: 1200000, effective: 1200000 },
    other: { budgeted: 0, spent: 60000 },
    hiddenExpenses: 30000,
    unplanned: {
      total: 80000,
      zeroBudget: [{ spent: 60000 }],
      uncategorized: { total: 20000 },
    },
  }), { isCurrentMonth: false });

  assert.equal(summary.expenses.other, 110000);
  assert.equal(summary.expenses.total, 810000);
  assert.equal(summary.balance, 390000);
});

test('aporte líquido positivo reduz saldo; retirada fica sinalizada sem aumentar saldo', () => {
  const summary = buildAllocationSummary(report({
    investimento: { budgeted: 0, spent: 50000, netFlow: 50000 },
    reserva: { budgeted: 0, spent: 0, netFlow: -30000 },
  }), { isCurrentMonth: false });

  assert.equal(summary.contributions.total, 50000);
  assert.deepEqual(summary.netFlows, { investment: 50000, savings: -30000 });
  assert.equal(summary.balance, -150000);
});

test('parcelas assinadas: resgate mantém o sinal e separa sobra de caixa da sobra da receita', () => {
  // Fixture sintético com retiradas simultâneas e sobra de receita.
  const summary = buildAllocationSummary(report({
    income: { budgeted: 2468000, received: 2468000, effective: 2468000 },
    fixos: { budgeted: 0, spent: 1200000 },
    guiltFree: { budgeted: 0, spent: 400000 },
    other: { budgeted: 0, spent: 700000 },
    investimento: { budgeted: 0, spent: 0, netFlow: -62025 },
    reserva: { budgeted: 0, spent: 0, netFlow: -38993 },
  }), { isCurrentMonth: false });

  assert.equal(summary.parcels.investment, -62025);
  assert.equal(summary.parcels.savings, -38993);
  assert.equal(summary.withdrawals.total, 101018);
  assert.equal(summary.signedUses, 2198982);
  // Caixa que sobrou × sobra da receita: sem separar os dois, um mês em que se
  // tirou da reserva anuncia a retirada como folga.
  assert.equal(summary.unallocated, 269018);
  assert.equal(summary.unallocatedFromIncome, 168000);
  assert.equal(summary.deficit, 0);
});

test('déficit sai do uso líquido, não do saldo com orçamento futuro', () => {
  const summary = buildAllocationSummary(report({
    income: { budgeted: 1000000, received: 1000000, effective: 1000000 },
    fixos: { budgeted: 0, spent: 900000 },
    guiltFree: { budgeted: 0, spent: 300000 },
    other: { budgeted: 0, spent: 0 },
  }), { isCurrentMonth: false });

  assert.equal(summary.deficit, 200000);
  assert.equal(summary.unallocated, -200000);
});

test('buildAllocationSummary e a composição do Plano imprimem o mesmo número para cada parcela', () => {
  // Guardião da lei "um assunto, um número": as duas leituras de
  // `buildAllocationSummary` (composição do Plano e, até a fase 3, a barra de
  // Alocação do Dashboard — removida do PLAN.md, fundida em "Para onde foi o
  // dinheiro") precisam concordar nas MESMAS seis entidades. Divergiam em
  // Investimentos/Reserva (`max(0, netFlow)` vs. o líquido) e em "Não alocado"
  // (descontando `remainingUses`). O Dashboard não desenha mais a barra, mas
  // `summary.balance`/`.mode` seguem alimentando o cabeçalho — a mesma fonte,
  // por isso o teste continua guardando `buildAllocationSummary`.
  const { compositionView } = require('../web/plano-model.js');
  const spending = report({
    income: { budgeted: 2468000, received: 2468000, effective: 2468000 },
    fixos: { budgeted: 0, spent: 1200000 },
    guiltFree: { budgeted: 0, spent: 400000 },
    other: { budgeted: 0, spent: 700000 },
    investimento: { budgeted: 0, spent: 0, netFlow: -62025 },
    reserva: { budgeted: 0, spent: 0, netFlow: -38993 },
  });
  const summary = buildAllocationSummary(spending, { isCurrentMonth: false });
  const composition = compositionView({
    allocation: summary,
    classification: { enabled: { guiltFree: true } },
  });
  const amountOf = key => composition.segments.find(segment => segment.key === key)?.amount;

  assert.equal(amountOf('fixed'), summary.parcels.fixed);
  assert.equal(amountOf('guiltFree'), summary.parcels.guiltFree);
  assert.equal(amountOf('other'), summary.parcels.other);
  assert.equal(amountOf('investment'), summary.netFlows.investment);
  assert.equal(amountOf('savings'), summary.netFlows.savings);
  assert.equal(amountOf('unallocated'), summary.unallocated);
  assert.equal(composition.income, summary.incomeBasis);
  assert.equal(composition.withdrawn, summary.withdrawals.total);
  assert.equal(composition.leftoverFromIncome, summary.unallocatedFromIncome);
});

test('mês atual usa receita projetada e inclui o maior restante por zona', () => {
  const summary = buildAllocationSummary(report({
    income: { budgeted: 1200000, received: 600000, effective: 1300000 },
  }), {
    isCurrentMonth: true,
    scheduledByZone: {
      fixos: 20000,
      guiltFree: 50000,
      other: 150000,
      investimento: 0,
      reserva: 0,
    },
  });

  assert.equal(summary.incomeBasis, 1300000);
  assert.deepEqual(summary.remainingByZone, {
    fixos: 20000,
    guiltFree: 50000,
    other: 150000,
    investimento: 0,
    reserva: 0,
  });
  assert.equal(summary.balance, 380000);
});

test('Envelope expõe financiamento, saldo e To Budget sem compor sobra pela receita', () => {
  const summary = buildAllocationSummary({
    budgetSemantics: {
      mode: 'envelope',
      available: true,
      reason: null,
      referenceKind: 'funding',
      toBudget: 25000,
    },
    income: { received: 1000000, effective: 1500000 },
    fixos: {
      spent: 400000, allocated: 100000, carriedIn: 500000,
      capacity: 600000, available: 200000, overspentAmount: 0,
    },
    guiltFree: {
      spent: 150000, allocated: 0, carriedIn: 200000,
      capacity: 200000, available: 50000, overspentAmount: 0,
    },
    other: {
      spent: 50000, allocated: 100000, carriedIn: 0,
      capacity: 100000, available: 50000, overspentAmount: 0,
    },
    hiddenExpenses: 0,
    unplanned: { uncategorized: { total: 0 } },
    investimento: { netFlow: 0 },
    reserva: { netFlow: 0 },
  }, { isCurrentMonth: true });

  assert.equal(summary.budgetMode, 'envelope');
  assert.equal(summary.incomeBasis, 1000000);
  assert.equal(summary.toBudget, 25000);
  assert.equal(summary.funding.capacity, 900000);
  assert.equal(summary.funding.carriedIn, 700000);
  assert.equal(summary.funding.available, 300000);
  assert.equal(summary.funding.spent, 600000);
  assert.equal(summary.unallocated, null);
  assert.equal(summary.remainingUses, null);
  assert.equal(summary.deficit, 0);
});

test('Envelope com toBudget 0 não inventa "não alocados" na composição do Plano', () => {
  const { compositionView } = require('../web/plano-model.js');
  // Receita 5.000, gasto 4.200 e To Budget 0: a composição antiga recalculava
  // 5.000 − 4.200 e anunciava R$ 800 de sobra que o Envelope não tem.
  const summary = buildAllocationSummary({
    budgetSemantics: {
      mode: 'envelope', available: true, reason: null, referenceKind: 'funding', toBudget: 0,
    },
    income: { received: 500000 },
    fixos: {
      spent: 420000, allocated: 420000, carriedIn: 0,
      capacity: 420000, available: 0, overspentAmount: 0,
    },
    guiltFree: {
      spent: 0, allocated: 0, carriedIn: 0,
      capacity: 0, available: 0, overspentAmount: 0,
    },
    other: {
      spent: 0, allocated: 0, carriedIn: 0,
      capacity: 0, available: 0, overspentAmount: 0,
    },
    hiddenExpenses: 0,
    unplanned: { uncategorized: { total: 0 } },
    investimento: { netFlow: 0 },
    reserva: { netFlow: 0 },
  }, { isCurrentMonth: false });
  const composition = compositionView({
    allocation: summary,
    classification: { enabled: { guiltFree: true } },
  });

  assert.equal(summary.toBudget, 0);
  assert.equal(composition.unallocated, 0, 'o resíduo vem do To Budget, não da receita');
  assert.equal(composition.segments.some(segment => segment.key === 'unallocated'), false,
    'sem sobra positiva não existe segmento de não alocados');
  assert.equal(composition.deficitAmount, 0);
  assert.equal(composition.segments.reduce((sum, segment) => sum + segment.amount, 0), 420000,
    'a barra fecha nos usos reais do Envelope');
});

test('Envelope usa o déficit do snapshot e não desenha resíduo sem To Budget', () => {
  const { compositionView } = require('../web/plano-model.js');
  const summary = buildAllocationSummary({
    budgetSemantics: {
      mode: 'envelope', available: true, reason: null, referenceKind: 'funding', toBudget: -25000,
    },
    income: { received: 500000 },
    fixos: {
      spent: 500000, allocated: 500000, carriedIn: 25000,
      capacity: 525000, available: 0, overspentAmount: 25000,
    },
    guiltFree: { spent: 0, allocated: 0, carriedIn: 0, capacity: 0, available: 0, overspentAmount: 0 },
    other: { spent: 0, allocated: 0, carriedIn: 0, capacity: 0, available: 0, overspentAmount: 0 },
    hiddenExpenses: 0,
    unplanned: { uncategorized: { total: 0 } },
    investimento: { netFlow: 0 },
    reserva: { netFlow: 0 },
  }, { isCurrentMonth: false });
  const composition = compositionView({ allocation: summary });

  assert.equal(composition.deficitAmount, summary.deficit);
  assert.equal(composition.deficitAmount, 25000);
  assert.equal(composition.unallocated, -25000);
  assert.equal(composition.segments.some(segment => segment.key === 'unallocated'), false,
    'déficit é a cauda além de 100%, não um segmento à esquerda');

  const withoutSnapshot = compositionView({
    allocation: { ...summary, toBudget: null, deficit: null },
  });
  assert.equal(withoutSnapshot.unallocated, null, 'sem To Budget disponível o resíduo é desconhecido');
  assert.equal(withoutSnapshot.leftoverFromIncome, null);
  assert.equal(withoutSnapshot.segments.some(segment => segment.key === 'unallocated'), false);
});

test('Envelope: A orçar negativo com gasto abaixo da receita é falta de alocação', () => {
  const { compositionView } = require('../web/plano-model.js');
  // Receita 5.000, gasto 4.200 e A orçar −250: o gasto está 800 abaixo da
  // receita, então o snapshot expressa sobrealocação, não uso acima da receita.
  const summary = buildAllocationSummary({
    budgetSemantics: {
      mode: 'envelope', available: true, reason: null, referenceKind: 'funding', toBudget: -25000,
    },
    income: { received: 500000 },
    fixos: {
      spent: 420000, allocated: 525000, carriedIn: 0,
      capacity: 525000, available: 105000, overspentAmount: 0,
    },
    guiltFree: { spent: 0, allocated: 0, carriedIn: 0, capacity: 0, available: 0, overspentAmount: 0 },
    other: { spent: 0, allocated: 0, carriedIn: 0, capacity: 0, available: 0, overspentAmount: 0 },
    hiddenExpenses: 0,
    unplanned: { uncategorized: { total: 0 } },
    investimento: { netFlow: 0 },
    reserva: { netFlow: 0 },
  }, { isCurrentMonth: false });
  const composition = compositionView({ allocation: summary });

  assert.equal(summary.deficit, 25000);
  assert.equal(composition.deficitAmount, 25000);
  assert.equal(composition.deficitKind, 'allocation');
  assert.equal(composition.showShortfallMarker, true);
  assert.equal(composition.showIncomeMarker, false);
  assert.equal(composition.mode, 'reconciled');
  assert.equal(composition.axis.max, 100, 'a falta de alocação não estica o eixo como gasto');
});

test('Envelope: eixo cobre gasto financiado por saldo trazido mesmo com déficit 0', () => {
  const { compositionView } = require('../web/plano-model.js');
  // Receita R$ 5.000, fixos R$ 5.000 e outros R$ 1.000 pagos com saldo
  // trazido. O snapshot fecha em To Budget 0 (déficit 0), mas a pilha vai a
  // 120%: prender o eixo em 100% esconderia Outros no overflow da trilha.
  const summary = buildAllocationSummary({
    budgetSemantics: {
      mode: 'envelope', available: true, reason: null, referenceKind: 'funding', toBudget: 0,
    },
    income: { received: 500000 },
    fixos: {
      spent: 500000, allocated: 500000, carriedIn: 500000,
      capacity: 500000, available: 0, overspentAmount: 0,
    },
    guiltFree: { spent: 0, allocated: 0, carriedIn: 0, capacity: 0, available: 0, overspentAmount: 0 },
    other: {
      spent: 100000, allocated: 100000, carriedIn: 100000,
      capacity: 100000, available: 0, overspentAmount: 0,
    },
    hiddenExpenses: 0,
    unplanned: { uncategorized: { total: 0 } },
    investimento: { netFlow: 0 },
    reserva: { netFlow: 0 },
  }, { isCurrentMonth: false });
  const composition = compositionView({ allocation: summary });

  assert.equal(summary.deficit, 0);
  assert.equal(composition.deficitAmount, 0, 'o déficit exibido continua o do snapshot');
  assert.equal(composition.mode, 'simple');
  assert.deepEqual(composition.axis, { min: 0, max: 120 });
  const other = composition.segments.find(segment => segment.key === 'other');
  assert.ok(other, 'o gasto financiado por saldo trazido precisa de segmento');
  assert.ok(other.startPct > 0 && other.widthPct > 0);
  assert.ok(other.startPct + other.widthPct <= 100 + 1e-9,
    `Outros termina em ${other.startPct + other.widthPct}%, além do eixo`);
});

test('Envelope: eixo também cabe "A orçar" positivo acima da receita', () => {
  const { compositionView } = require('../web/plano-model.js');
  // Fixos já consomem 100% da receita e o snapshot ainda tem R$ 1.000 de To
  // Budget positivo: a parcela "A orçar" precisa começar em 100% e terminar
  // dentro da trilha, não no overflow.
  const summary = buildAllocationSummary({
    budgetSemantics: {
      mode: 'envelope', available: true, reason: null, referenceKind: 'funding', toBudget: 100000,
    },
    income: { received: 500000 },
    fixos: { spent: 500000, allocated: 500000, carriedIn: 0, capacity: 500000, available: 0, overspentAmount: 0 },
    guiltFree: { spent: 0, allocated: 0, carriedIn: 0, capacity: 0, available: 0, overspentAmount: 0 },
    other: { spent: 0, allocated: 0, carriedIn: 0, capacity: 0, available: 0, overspentAmount: 0 },
    hiddenExpenses: 0,
    unplanned: { uncategorized: { total: 0 } },
    investimento: { netFlow: 0 },
    reserva: { netFlow: 0 },
  }, { isCurrentMonth: false });
  const composition = compositionView({ allocation: summary });

  assert.equal(composition.deficitAmount, 0);
  assert.deepEqual(composition.axis, { min: 0, max: 120 });
  const toBudget = composition.segments.find(segment => segment.key === 'unallocated');
  assert.equal(toBudget.amount, 100000);
  assert.ok(toBudget.startPct > 0 && toBudget.widthPct > 0);
  assert.ok(toBudget.startPct + toBudget.widthPct <= 100 + 1e-9,
    `A orçar termina em ${toBudget.startPct + toBudget.widthPct}%, além do eixo`);
});

test('caixa e sobra da alocação descontam o principal do consignado, fora do resultado', () => {
  // Receita líquida de impostos R$ 1.000, consignado R$ 100 (R$ 20 de encargos
  // + R$ 80 de principal). O encargo é despesa e fecha o Resultado em R$ 980;
  // o principal é transferência e só sai do caixa: sobram R$ 900 no banco.
  const summary = buildAllocationSummary(report({
    income: { budgeted: 0, received: 100000, effective: 100000 },
    fixos: { budgeted: 0, spent: 2000 },
    guiltFree: { budgeted: 0, spent: 0 },
    other: { budgeted: 0, spent: 0 },
    payroll: {
      fixed: { consignado: 2000, consignadoService: 10000, consignadoPrincipal: 8000, total: 2000 },
    },
  }), { isCurrentMonth: false });

  assert.equal(summary.monthResult.result, 98000, 'só os encargos entram no Resultado');
  assert.equal(summary.monthResult.cash, 90000, 'o principal do consignado sai do caixa');
  assert.equal(summary.unallocated, 90000, 'a sobra da alocação é o caixa que sobrou');
  assert.equal(summary.unallocatedFromIncome, 90000);

  const { compositionView } = require('../web/plano-model.js');
  const composition = compositionView({ allocation: summary, classification: { enabled: { guiltFree: true } } });
  assert.equal(composition.segments.find(segment => segment.key === 'unallocated').amount, 90000,
    'a barra do Plano fecha com a mesma sobra');
});

test('resultado do mês é receita menos despesa operacional; aporte muda só o caixa', () => {
  // Achado D1: receita 1.000, despesa 400 e aporte 100. O resultado é 600 —
  // o aporte é transferência e não reduz o resultado. O caixa que sobra, sim.
  const summary = buildAllocationSummary(report({
    income: { budgeted: 0, received: 100000, effective: 100000 },
    fixos: { budgeted: 0, spent: 40000 },
    guiltFree: { budgeted: 0, spent: 0 },
    other: { budgeted: 0, spent: 0 },
    investimento: { budgeted: 0, spent: 10000, netFlow: 10000 },
  }), { isCurrentMonth: false });

  assert.equal(summary.result, 60000, 'resultado = receita 1.000 − despesa 400');
  assert.equal(summary.balance, 50000, 'caixa = resultado − aporte 100');
});

test('Envelope calcula o resultado pelas transações, sem depender do saldo do pool', () => {
  const summary = buildAllocationSummary({
    budgetSemantics: { mode: 'envelope', available: true, reason: null, referenceKind: 'funding', toBudget: 0 },
    income: { received: 100000 },
    fixos: { spent: 40000 },
    guiltFree: { spent: 0 },
    other: { spent: 0 },
    hiddenExpenses: 0,
    unplanned: { uncategorized: { total: 0 } },
    investimento: { netFlow: 10000 },
    reserva: { netFlow: 0 },
  });

  assert.equal(summary.balance, null, 'Envelope não tem sobra de caixa derivada da receita');
  assert.equal(summary.result, 60000, 'resultado = receita − despesa, sem aporte');
});

test('Envelope sem receita legível mantém o resultado indisponível, nunca zero', () => {
  const summary = buildAllocationSummary({
    budgetSemantics: { mode: 'envelope', available: false, reason: 'snapshot_required', referenceKind: 'funding' },
    fixos: { spent: 40000 },
    guiltFree: { spent: 0 },
    other: { spent: 0 },
  });

  assert.equal(summary.result, null);
  assert.equal(summary.balance, null);
});

test('Envelope indisponível não fabrica capacidade ou saldo zero', () => {
  const summary = buildAllocationSummary({
    budgetSemantics: {
      mode: 'envelope', available: false,
      reason: 'snapshot_required', referenceKind: 'funding',
    },
    income: { received: 100000 },
    fixos: { spent: 50000 },
    guiltFree: { spent: 0 },
    other: { spent: 0 },
    investimento: { netFlow: 0 },
    reserva: { netFlow: 0 },
  });

  assert.equal(summary.budgetAvailable, false);
  assert.equal(summary.funding, null);
  assert.equal(summary.toBudget, null);
  assert.equal(summary.deficit, null);
});

test('mês parcial usa a receita-base do Plano mesmo quando o orçado foi atingido', () => {
  // Recebido = orçado (5000), fonte `received-only`, sem mediana e sem folha.
  // A base dos pilares é 5000; o saldo do Dashboard não pode partir de zero.
  const summary = buildAllocationSummary(report({
    income: {
      budgeted: 500000, received: 500000, effective: 500000,
      pillarBase: 500000, pillarBaseKind: 'projected', source: 'received-only',
    },
  }), { isCurrentMonth: true });

  assert.equal(summary.incomeBasis, 500000);
});
