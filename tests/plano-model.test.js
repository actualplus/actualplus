'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  categoryBudgetView,
  expenseView,
  attentionView,
  pillarViews,
  plannedSections,
  envelopeUnavailable,
  compositionView,
  compositionSegmentTip,
  baseFormationView,
  payrollNotes,
  historyView,
  historyAxisLabels,
  stackedAxis,
  monthProgress,
} = require('../web/plano-model.js');
const screenshotFixtures = require('../tools/screenshots/fixtures.js');

function baseData(overrides = {}) {
  return {
    income: { effective: 1000000, basis: 'received', partial: false },
    fixos: { spent: 400000, budgeted: 450000 },
    guiltFree: { spent: 150000, budgeted: 200000 },
    other: { spent: 50000, budgeted: 60000 },
    hiddenExpenses: 20000,
    expenses: {
      fixed: 400000, guiltFree: 150000, categorizedOther: 50000,
      hidden: 20000, uncategorized: 10000, other: 80000, total: 630000,
    },
    unplanned: { total: 10000, zeroBudget: [], uncategorized: { count: 1, total: 10000 } },
    overBudget: { total: 0, categories: [] },
    classification: {
      enabled: { fixed: true, guiltFree: true },
      configured: { fixed: true, guiltFree: true },
      overlaps: [], unmatched: { fixed: [], guiltFree: [] },
      coverage: { classified: 550000, other: 50000, pct: 92 },
    },
    // Espelha o payload real: desde que o alvo passou a ser resolvido no
    // domínio, `targetAmount` e `targetKind` vêm nos QUATRO pilares. A página
    // não reconstrói mais nada — reconstruir a partir do `%` inteiro dava
    // R$ 13.600,00 onde o teto exato era R$ 13.500,00.
    pillars: {
      fixed: { amount: 400000, pct: 40, target: 70, targetAmount: 700000, targetKind: 'ratio', ok: true, state: 'ok', reason: null, partial: false },
      guiltFree: { amount: 150000, pct: 15, target: 20, targetAmount: 200000, targetKind: 'ratio', ok: true, state: 'ok', reason: null, partial: false },
      investment: { amount: 50000, pct: 5, target: 5, targetAmount: 50000, targetKind: 'amount', ok: true, state: 'ok', reason: null, partial: false },
      savings: { amount: 50000, pct: 5, target: 5, targetAmount: 50000, targetKind: 'amount', ok: true, state: 'ok', reason: null, partial: false },
    },
    investimento: { available: true, contributed: 70000, withdrawn: 20000, netContribution: 50000, otherFlow: 5000 },
    reserva: { available: true, contributed: 50000, withdrawn: 0, netContribution: 50000, otherFlow: 0 },
    ...overrides,
  };
}

/** Receita, um uso operacional e o principal do consignado, no mesmo contrato
 * do `buildAllocationSummary` (parcelas + principal). */
function cashFlowData(expense, principal, income = 100000) {
  return baseData({
    income: { effective: income, basis: 'received', partial: false },
    allocation: {
      incomeBasis: income,
      parcels: { fixed: expense, guiltFree: 0, other: 0, investment: 0, savings: 0 },
      expenses: {
        fixed: expense, guiltFree: 0, categorizedOther: 0,
        hidden: 0, uncategorized: 0, other: 0, total: expense,
      },
      consignadoPrincipal: principal,
      unallocated: income - expense - principal,
    },
  });
}

function compositionTrackBounds(result) {
  return result.segments.reduce((bounds, segment) => ({
    start: Math.min(bounds.start, segment.startPct),
    end: Math.max(bounds.end, segment.startPct + segment.widthPct),
  }), { start: Infinity, end: -Infinity });
}

function assertTrackFilled(result) {
  const bounds = compositionTrackBounds(result);
  assert.ok(Math.abs(bounds.start) < 1e-9, `início da track em ${bounds.start}%`);
  assert.ok(Math.abs(bounds.end - 100) < 1e-9, `fim da track em ${bounds.end}%`);
}

test('compositionView: consignado sem composição é parcela própria, fora da amortização, e fecha a barra', () => {
  const base = cashFlowData(20000, 0);
  const data = { ...base, allocation: { ...Reflect.get(base, 'allocation'), consignadoSemComposicao: 8000 } };
  const result = compositionView(data);
  const segment = result.segments.find(item => item.key === 'unknownLoan');
  assert.equal(segment.amount, 8000);
  assert.equal(segment.kind, 'unknown');
  assert.equal(result.segments.some(item => item.key === 'amortization'), false);
  assert.equal(result.unallocated, 72000);
  assert.equal(result.totalUsed, 20000);
  assertTrackFilled(result);
});

test('categoryBudgetView: Envelope usa capacidade e saldo, não alocação mensal', () => {
  const view = categoryBudgetView({
    allocated: 10000, carriedIn: 50000, capacity: 60000,
    available: 20000, spent: 40000, overspentAmount: 0, state: 'drawdown',
  }, 'envelope');

  assert.equal(view.snapshotAvailable, true);
  assert.equal(view.denominator, 60000);
  assert.equal(view.availableBalance, 20000);
  assert.equal(view.state, 'drawdown');
  assert.equal(view.allocated, 10000);
  assert.equal(view.carriedIn, 50000);
});

test('categoryBudgetView: Snapshot Envelope ausente permanece indisponível', () => {
  const view = categoryBudgetView({ spent: 40000 }, 'envelope');
  assert.equal(view.snapshotAvailable, false);
  assert.equal(view.denominator, null);
  assert.equal(view.availableBalance, null);
  assert.equal(view.state, 'unavailable');
});

test('expenseView: hero fecha todas as despesas, inclusive ocultas e sem categoria', () => {
  assert.deepEqual(expenseView(baseData()), {
    total: 630000,
    paid: 630000,
    budgeted: 710000,
    components: {
      fixed: 400000,
      guiltFree: 150000,
      categorizedOther: 50000,
      hidden: 20000,
      uncategorized: 10000,
      other: 80000,
    },
    hasAttention: true,
  });
});

test('expenseView: o pago pela conta não leva os descontos da folha', () => {
  const data = baseData();
  const view = expenseView({ ...data, fixos: { ...data.fixos, payroll: { total: 100000 } } });
  assert.equal(view.total - view.paid, 100000);
});

test('compositionView: reconcilia pilares, Outros e Não alocado em centavos', () => {
  const result = compositionView(baseData());
  assert.equal(result.available, true);
  assert.equal(result.mode, 'simple');
  assert.deepEqual(result.axis, { min: 0, max: 100 });
  // Mesma ordem de HISTORY_DEFS: as duas visualizações da página desenham as
  // mesmas seis entidades e listavam-nas em ordens diferentes.
  assert.deepEqual(result.segments.map(segment => [segment.key, segment.amount]), [
    ['fixed', 400000],
    ['guiltFree', 150000],
    ['savings', 50000],
    ['investment', 50000],
    ['other', 80000],
    ['unallocated', 270000],
  ]);
  assert.equal(result.segments.reduce((sum, segment) => sum + segment.amount, 0), 1000000);
  assert.equal(result.totalUsed, 730000);
});

test('compositionView: percentual usa receita-base e não normaliza as parcelas', () => {
  const result = compositionView(baseData());
  assert.deepEqual(result.segments.map(segment => segment.rawPct), [40, 15, 5, 5, 8, 27]);
  assert.deepEqual(result.segments.map(segment => segment.startPct), [0, 40, 55, 60, 65, 73]);
  assert.deepEqual(result.segments.map(segment => segment.widthPct), [40, 15, 5, 5, 8, 27]);
});

test('compositionView: principal do consignado é segmento próprio e fecha a receita', () => {
  // Caso do achado: receita R$ 1.000, despesa R$ 20, principal R$ 80. O
  // principal saía do caixa (Não alocado caía para R$ 900) mas não entrava na
  // barra, e os segmentos somavam R$ 920 (92%) de uma receita de R$ 1.000.
  const result = compositionView(cashFlowData(2000, 8000));
  const amortization = result.segments.find(segment => segment.key === 'amortization');
  assert.ok(amortization, 'o principal precisa de segmento próprio na composição');
  assert.equal(amortization.amount, 8000);
  assert.equal(amortization.label, 'Amortização do consignado');
  assert.equal(amortization.kind, 'amortization');
  assert.equal(amortization.rawPct, 8);
  assert.equal(result.totalUsed, 2000, 'principal não entra no uso operacional');
  assert.equal(result.unallocated, 90000);
  assert.equal(result.deficitAmount, 0);
  assert.equal(result.segments.reduce((sum, segment) => sum + segment.amount, 0), 100000);
  assert.equal(result.segments.reduce((sum, segment) => sum + segment.rawPct, 0), 100);
});

test('compositionView: principal do consignado não esconde o estouro de caixa', () => {
  // Receita R$ 1.000, despesa R$ 950, principal R$ 80: o caixa estoura R$ 30,
  // mas a barra desenhava só 95% de uso e o marco da receita em 100%.
  const result = compositionView(cashFlowData(95000, 8000));
  const amortization = result.segments.find(segment => segment.key === 'amortization');
  assert.equal(result.deficitAmount, 3000);
  assert.equal(result.unallocated, -3000);
  assert.equal(result.segments.some(segment => segment.key === 'unallocated'), false);
  assert.equal(amortization.amount, 8000);
  assert.equal(amortization.rawPct, 8);
  assert.equal(result.segments.reduce((sum, segment) => sum + segment.amount, 0), 103000);
  assert.equal(result.segments.reduce((sum, segment) => sum + segment.rawPct, 0), 103);
  assert.deepEqual(result.axis, { min: 0, max: 103 });
  assert.ok(result.incomeMarkerPct < 100, 'marco de 100% fica antes do estouro');
  assertTrackFilled(result);
});

test('compositionSegmentTip: a amortização diminui a dívida e não é despesa', () => {
  const result = compositionView(cashFlowData(2000, 8000), 'Jul/26');
  const amortization = result.segments.find(segment => segment.key === 'amortization');
  assert.match(compositionSegmentTip(amortization), /diminui a dívida\. Não é despesa/);
});

test('compositionView: mantém percentual bruto para geometria e arredonda só o texto', () => {
  const data = baseData({ income: { effective: 300000, basis: 'received', partial: false } });
  const fixed = compositionView(data).segments.find(segment => segment.key === 'fixed');
  assert.equal(fixed.rawPct, 400000 * 100 / 300000);
  assert.equal(fixed.pctText, '133%');
});

test('attentionView: count positivo alerta mesmo com total financeiro zero', () => {
  const data = baseData({
    unplanned: { total: 0, zeroBudget: [], uncategorized: { count: 2, total: 0 } },
    overBudget: { total: 0, categories: [] },
    classification: {
      enabled: { fixed: true, guiltFree: true }, configured: { fixed: true, guiltFree: true },
      overlaps: [], unmatched: { fixed: [], guiltFree: [] }, coverage: { other: 0 },
    },
  });
  const result = attentionView(data);
  assert.equal(result.hasUnplanned, true);
  assert.equal(result.hasAny, true);
});

test('attentionView: Envelope classifica overspent, overallocated e drawdown', () => {
  const result = attentionView(baseData({
    budgetSemantics: { mode: 'envelope', available: true },
    attention: [
      { type: 'overspent', name: 'iFood', group: 'Alimentação fora', amount: 15000 },
      { type: 'overallocated', amount: 5000 },
      { type: 'drawdown', name: 'Farmácia', group: 'Saúde', amount: 25000 },
    ],
  }));
  assert.equal(result.hasExceeded, true);
  assert.equal(result.hasAny, true);
  assert.deepEqual(result.overspent.map(item => item.name), ['iFood']);
  assert.deepEqual(result.overallocated.map(item => item.amount), [5000]);
  assert.deepEqual(result.drawdown.map(item => item.name), ['Farmácia']);
});

test('attentionView: Envelope não trata sobrealocação como categoria estourada', () => {
  const result = attentionView(baseData({
    budgetSemantics: { mode: 'envelope', available: true },
    attention: [{ type: 'overallocated', amount: 5000 }],
  }));
  assert.equal(result.hasExceeded, false);
  assert.equal(result.hasAny, true);
  assert.equal(result.overspent.length, 0);
  assert.deepEqual(result.overallocated.map(item => item.amount), [5000]);
});

test('attentionView: Envelope indisponível é configuração, não excedido vazio', () => {
  const result = attentionView(baseData({
    budgetSemantics: { mode: 'envelope', available: false },
    attention: [],
  }));
  assert.equal(result.hasExceeded, false);
  assert.equal(result.hasConfiguration, true);
  assert.equal(result.hasAny, true);
  assert.deepEqual(result.drawdown, []);
});

test('attentionView: overlap, nome ausente e gasto fora dos pilares aparecem como configuração', () => {
  const result = attentionView(baseData({
    classification: {
      enabled: { fixed: true, guiltFree: true }, configured: { fixed: true, guiltFree: true },
      overlaps: [{ category: 'Aluguel', group: 'Casa' }],
      unmatched: { fixed: ['Fantasma'], guiltFree: [] },
      coverage: { other: 50000, pct: 92 },
    },
  }));
  assert.equal(result.hasConfiguration, true);
  assert.equal(result.overlapCount, 1);
  assert.deepEqual(result.unmatched, ['Fantasma']);
  assert.equal(result.otherSpend, 50000);
});

test('pillarViews: renda zero e conta ausente são neutros, não 0% saudável', () => {
  const data = baseData({
    income: { effective: 0, basis: 'received', partial: false },
    pillars: {
      fixed: { amount: 540000, pct: null, target: 70, ok: null, state: 'unavailable', reason: 'no_income', partial: false },
      guiltFree: null,
      investment: { amount: 0, pct: null, target: 5, ok: null, state: 'unavailable', reason: 'account_missing', partial: false },
      savings: { amount: 0, pct: null, target: 5, ok: null, state: 'unavailable', reason: 'no_income', partial: false },
    },
    classification: { enabled: { fixed: true, guiltFree: false } },
  });
  const views = pillarViews(data, false);
  assert.deepEqual(views.map(view => [view.key, view.pctText, view.statusText]), [
    ['fixed', '—', 'Sem receita-base'],
    ['savings', '—', 'Sem receita-base'],
    ['investment', '—', 'Conta não encontrada'],
  ]);
  assert.equal(views.every(view => view.targetAmount === null), true);
});

test('pillarViews: Situação é valor + direção, com margem e tom preservados', () => {
  // A página usa a forma concisa: a coluna Teto/alvo nomeia a regra e o badge
  // do mês carrega a temporalidade. O sinal e o valor continuam os do modelo.
  const fechado = pillarViews(baseData(), false);
  assert.match(fechado.find(v => v.key === 'fixed').statusText, /^R\$\s*3\.000,00 abaixo$/);
  assert.equal(fechado.find(v => v.key === 'investment').statusText, 'Alvo atingido');

  const corrente = pillarViews(baseData(), true);
  assert.match(corrente.find(v => v.key === 'fixed').statusText, /^R\$\s*3\.000,00 abaixo$/);
  assert.equal(corrente.find(v => v.key === 'investment').statusText, 'Alvo atingido');
});

// Fixture sintético: R$ 300 de compromisso sobre R$ 20.000 de receita-base são
// 1,5%, que a exibição arredonda para 2%. Reconstruir o alvo a partir desse
// inteiro devolve R$ 400 — a tela cobraria R$ 100 a mais do que o agendamento
// pede, e a margem sairia negativa num mês em que o combinado foi cumprido.
test('pillarViews: alvo absoluto vem do backend, sem round-trip pelo percentual', () => {
  const data = baseData();
  data.income.effective = 2000000;
  data.pillars.investment = {
    amount: 30000, pct: 2, target: 2, targetAmount: 30000, targetKind: 'amount',
    ok: true, state: 'ok', reason: null, partial: false,
  };
  // Receita dobrou: o teto proporcional acompanha, e quem manda o valor é o
  // backend.
  data.pillars.fixed = { ...data.pillars.fixed, targetAmount: 1400000 };
  const investment = pillarViews(data, false).find(view => view.key === 'investment');
  assert.equal(investment.targetAmount, 30000);
  assert.equal(investment.statusText, 'Alvo atingido');
  assert.match(investment.targetRule, /^≥ R\$/);
  assert.equal(investment.targetRuleMoney, true);
  assert.equal(investment.targetSub, '2% da receita-base');

  // Teto proporcional segue derivando o valor da receita, com o % na frente.
  const fixed = pillarViews(data, false).find(view => view.key === 'fixed');
  assert.equal(fixed.targetRule, '≤ 70%');
  assert.equal(fixed.targetRuleMoney, false);
  assert.equal(fixed.targetAmount, 1400000);
  // D3: a célula nomeia o tipo da regra — teto de gasto × alvo de aporte.
  assert.equal(fixed.targetKindLabel, 'teto');
  assert.equal(investment.targetKindLabel, 'alvo');
});

test('pillarViews: violação vira "acima"/"faltam" com o valor exato da margem', () => {
  const data = baseData();
  data.pillars.fixed = { amount: 750000, pct: 75, target: 70, targetAmount: 700000, targetKind: 'ratio', ok: false, state: 'fail', reason: null, partial: false };
  data.pillars.investment = { amount: 30000, pct: 3, target: 5, targetAmount: 50000, targetKind: 'amount', ok: false, state: 'fail', reason: null, partial: false };
  const fechado = pillarViews(data, false);
  assert.match(fechado.find(view => view.key === 'fixed').statusText, /^R\$\s*500,00 acima$/);
  assert.match(fechado.find(view => view.key === 'investment').statusText, /^Faltam R\$\s*200,00$/);

  const corrente = pillarViews(data, true);
  assert.match(corrente.find(view => view.key === 'fixed').statusText, /^R\$\s*500,00 acima$/);
  assert.match(corrente.find(view => view.key === 'investment').statusText, /^Faltam R\$\s*200,00$/);
});

test('pillarViews: violação de um centavo nunca vira "Alvo atingido"', () => {
  const data = baseData({ income: { effective: 100000, basis: 'received', partial: false } });
  data.pillars.fixed = { amount: 70001, pct: 70, target: 70, targetAmount: 70000, targetKind: 'ratio', ok: false, state: 'fail', reason: null, partial: false };
  data.pillars.investment = { amount: 4999, pct: 5, target: 5, targetAmount: 5000, targetKind: 'amount', ok: false, state: 'fail', reason: null, partial: false };
  const fixed = pillarViews(data, false).find(view => view.key === 'fixed');
  const investment = pillarViews(data, false).find(view => view.key === 'investment');
  assert.deepEqual([fixed.ok, fixed.state], [false, 'fail']);
  assert.deepEqual([investment.ok, investment.state], [false, 'fail']);
  assert.match(fixed.statusText, /^R\$\s*0,01 acima$/);
  assert.match(investment.statusText, /^Faltam R\$\s*0,01$/);
  assert.match(pillarViews(data, true).find(view => view.key === 'investment').statusText,
    /^Faltam R\$\s*0,01$/);
});

test('compositionView: Big 3 não cria Gasto livre fictício', () => {
  const data = baseData();
  data.classification.enabled.guiltFree = false;
  delete data.pillars.guiltFree;
  data.expenses.guiltFree = 0;
  const result = compositionView(data);
  assert.equal(result.segments.some(segment => segment.key === 'guiltFree'), false);
  assert.equal(result.segments.reduce((sum, segment) => sum + segment.amount, 0), result.income);
});

test('compositionView: renda zero mantém valores mas não inventa percentuais', () => {
  const data = baseData({ income: { effective: 0, basis: 'received', partial: false } });
  const result = compositionView(data);
  assert.equal(result.available, false);
  assert.equal(result.mode, 'unavailable');
  assert.equal(result.segments.every(segment => segment.rawPct === null), true);
  assert.equal(result.segments.every(segment => segment.widthPct === 0), true);
});

test('compositionView: resgate fica à esquerda de zero com largura não negativa', () => {
  const data = baseData();
  data.pillars.investment = { amount: -100000, pct: -10, target: 5, targetAmount: 50000, targetKind: 'amount', ok: false, state: 'fail', reason: null, partial: false };
  const result = compositionView(data);
  const investment = result.segments.find(segment => segment.key === 'investment');
  assert.equal(result.mode, 'reconciled');
  assert.equal(result.hasWithdrawal, true);
  assert.equal(result.withdrawn, 100000);
  // Resgate é FONTE, não uso negativo: é `kind`, e não o sinal, que o renderer
  // lê para hachurar e para escolher de que lado do zero desenhar.
  assert.equal(investment.kind, 'source');
  assert.equal(investment.rawPct, -10);
  assert.equal(investment.negative, true);
  assert.ok(investment.widthPct > 0);
  assert.ok(investment.startPct < result.zeroPct);
  assert.deepEqual(result.axis, { min: -10, max: 110 });
  assertTrackFilled(result);
});

test('compositionView: resgate separa a sobra da receita da sobra em caixa', () => {
  // Caso de produção: o resgate inflava "Não alocado" e a barra anunciava
  // dinheiro tirado da reserva como sobra da receita.
  const data = baseData({ income: { effective: 2468000, basis: 'projected', partial: true } });
  data.pillars.fixed.amount = 1200000;
  data.pillars.guiltFree.amount = 400000;
  data.pillars.investment.amount = -62025;
  data.pillars.savings.amount = -38993;
  data.expenses = {
    fixed: 1200000, guiltFree: 400000, categorizedOther: 700000,
    hidden: 0, uncategorized: 0, other: 700000, total: 2300000,
  };
  const result = compositionView(data);
  assert.equal(result.withdrawn, 101018);
  assert.equal(result.unallocated, 269018);
  assert.equal(result.leftoverFromIncome, 168000);
  assert.equal(result.deficitAmount, 0);
});

test('compositionView: déficit é a cauda além de 100%, nunca um bloco à esquerda', () => {
  const data = baseData();
  data.pillars.fixed.amount = 800000;
  data.pillars.fixed.pct = 80;
  data.pillars.investment.amount = 500000;
  data.pillars.investment.pct = 50;
  const result = compositionView(data);
  assert.equal(result.mode, 'reconciled');
  assert.equal(result.deficitAmount, 580000);
  // O rombo já É a parte da pilha que passa do marco de 100%. Desenhá-lo também
  // à esquerda do zero pintava o mesmo valor duas vezes, e do lado que na mesma
  // barra significa resgate.
  assert.equal(result.segments.some(segment => segment.key === 'unallocated'), false);
  assert.equal(result.segments.some(segment => segment.rawPct < 0), false);
  assert.deepEqual(result.segments.map(segment => segment.rawPct), [80, 15, 5, 50, 8]);
  assert.deepEqual(result.axis, { min: 0, max: 158 });
  assert.ok(result.incomeMarkerPct < 100, 'marco de 100% fica antes do fim da track');
  assertTrackFilled(result);
});

test('compositionView: usa os limites reais do mês sem headroom artificial', () => {
  const data = baseData({ income: { effective: 2468000, basis: 'projected', partial: true } });
  data.pillars.fixed.amount = 888397;
  data.pillars.investment.amount = -62025;
  data.pillars.savings.amount = -38993;
  data.pillars.guiltFree.amount = 874742;
  data.expenses.categorizedOther = 97191;
  data.expenses.hidden = 0;
  data.expenses.uncategorized = 0;
  data.expenses.other = 97191;
  const result = compositionView(data);
  assert.ok(Math.abs(result.axis.min - (-4.093111831442464)) < 1e-12);
  assert.ok(Math.abs(result.axis.max - 104.09311183144246) < 1e-12);
  assertTrackFilled(result);
});

test('pillarViews: pilar habilitado não some quando o payload está incompleto', () => {
  const data = baseData();
  delete data.pillars.guiltFree;
  const guiltFree = pillarViews(data, false).find(view => view.key === 'guiltFree');
  assert.equal(guiltFree?.state, 'unavailable');
  assert.equal(guiltFree?.statusText, 'Não configurado');
});

test('pillarViews: mês parcial mantém a Situação concisa e a retirada conserva o sinal', () => {
  const data = baseData();
  data.pillars.fixed.partial = true;
  data.pillars.investment = { amount: -100000, pct: -10, target: 5, targetAmount: 50000, targetKind: 'amount', ok: false, state: 'fail', reason: null, partial: true };
  data.investimento = { available: true, contributed: 0, withdrawn: 100000, netContribution: -100000, otherFlow: 2000 };
  const views = pillarViews(data, true);
  assert.match(views.find(view => view.key === 'fixed').statusText, /^R\$\s*3\.000,00 abaixo$/);
  const investment = views.find(view => view.key === 'investment');
  // Menos tipográfico (U+2212), o mesmo de `fmtSigned` na coluna de valor ao
  // lado: `${-10}%` saía com hífen ASCII e a linha imprimia os dois sinais.
  assert.equal(investment.pctText, '−10%');
  assert.equal(investment.amount, -100000);
});

test('pillarViews: alvo de aporte zero é neutro, não alvo atingido', () => {
  const data = baseData();
  data.pillars.investment = {
    amount: 0, pct: 0, target: 0, targetAmount: 0, targetKind: 'amount',
    ok: true, state: 'ok', reason: null, partial: true,
  };
  const investment = pillarViews(data, true).find(view => view.key === 'investment');
  assert.equal(investment.statusText, 'Sem aporte agendado');
  assert.equal(investment.targetRule, '—', 'a frase fica só na Situação');
  assert.equal(investment.targetSub, '');
  assert.equal(investment.noCommitment, true);
  assert.equal(investment.targetKindLabel, '', 'sem compromisso não tem alvo a nomear');
});

test('pillarViews: Situação concisa mantém os mesmos montantes no corrente e no fechado', () => {
  const comCompromisso = {
    amount: 50000, pct: 5, target: 5, targetAmount: 50000, targetKind: 'amount',
    ok: true, state: 'ok', reason: null,
  };
  const build = (partial) => {
    const data = baseData();
    for (const pillar of Object.values(data.pillars)) if (pillar) pillar.partial = partial;
    data.pillars.investment = { ...comCompromisso, partial };
    data.pillars.savings    = { ...comCompromisso, partial };
    return pillarViews(data, partial);
  };
  const money = require('../lib/format-shared.js').fmtBRL;

  const emAndamento = build(true);
  const noFechamento = build(false);
  const esperado = [
    `fixed: ${money(300000)} abaixo`,
    `guiltFree: ${money(50000)} abaixo`,
    'savings: Alvo atingido',
    'investment: Alvo atingido',
  ];
  assert.deepEqual(emAndamento.map(view => `${view.key}: ${view.statusText}`), esperado);
  assert.deepEqual(noFechamento.map(view => `${view.key}: ${view.statusText}`), esperado);
  // O que distingue os regimes são os dados (parcial/tone/margem), não uma
  // cauda temporal repetida em cada linha.
  assert.ok(emAndamento.every(view => view.partial === true));
  assert.ok(noFechamento.every(view => view.partial === false));
  assert.ok(emAndamento.every(view => !/até agora|até o teto|teto do pilar/.test(view.statusText)));
});

test('pillarViews: cor do pilar vem da def, não da posição da linha', () => {
  // A cor do dot morava em `.pl-score-row:nth-child(2..5)` no CSS: posicional,
  // e portanto silenciosamente errada se uma linha mudasse de lugar.
  const colors = pillarViews(baseData(), false).map(view => view.colorKey);
  assert.deepEqual(colors, ['--seg-fixos', '--seg-guilt', '--seg-res', '--seg-inv']);
});

test('pillarViews: ordem é Fixos, Gasto livre, Reserva, Investimentos', () => {
  assert.deepEqual(pillarViews(baseData(), false).map(view => view.label),
    ['Fixos', 'Gasto livre', 'Reserva', 'Investimentos']);
});

test('pillarViews: Reserva sem aporte nem alvo não tem detalhe nem seta', () => {
  const data = baseData();
  data.pillars.savings = { amount: 0, pct: 0, target: 0, targetAmount: 0, targetKind: 'amount',
    ok: true, state: 'ok', reason: null, partial: true };
  const savings = pillarViews(data, true).find(view => view.key === 'savings');
  assert.equal(savings.parts, null);
  assert.equal(savings.noCommitment, true);
});

test('historyView: usa outros e não alocado reais, com eixo abaixo de 0 e acima de 100', () => {
  const result = historyView({ history: [{
    monthKey: '2026-06', income: 1000000, partial: false,
    fixed: { pct: 80, amount: 800000, ok: false, target: 70 },
    guiltFree: { pct: 30, amount: 300000, ok: false, target: 20 },
    investment: { pct: -20, amount: -200000, ok: false, target: 5, withdrawn: 200000 },
    savings: { pct: 5, amount: 50000, ok: true, target: 5 },
    other: { pct: 15, amount: 150000 },
    unallocated: { pct: -10, amount: -100000 },
  }] });
  assert.deepEqual(result.series.map(series => [series.key, series.values[0]]), [
    ['fixed', 80], ['guiltFree', 30], ['savings', 5],
    ['investment', -20], ['other', 15], ['unallocated', -10],
  ]);
  assert.equal(result.axis.min, -40);
  assert.equal(result.axis.max, 140);
  assert.equal(result.rows[0].unallocated.amount, -100000);
});

test('historyView: desenha a janela que o payload traz, sem recortar nem preencher', () => {
  // A janela (6 fechados + o corrente) é do servidor (`PLANO_HISTORY_CLOSED_MONTHS`).
  // Um recorte aqui seria uma segunda definição dela.
  const mes = monthKey => ({
    monthKey, income: 1000000, partial: false,
    fixed: { pct: 40, amount: 400000, ok: true, target: 70 },
    guiltFree: { pct: 15, amount: 150000, ok: true, target: 20 },
    investment: { pct: 5, amount: 50000, ok: true, target: 5 },
    savings: { pct: 5, amount: 50000, ok: true, target: 5 },
    other: { pct: 5, amount: 50000 },
    unallocated: { pct: 30, amount: 300000 },
  });
  const history = ['2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09'].map(mes);
  const result = historyView({ history });
  assert.deepEqual(result.rows.map(row => row.monthKey), history.map(row => row.monthKey));
  assert.equal(result.series[0].values.length, 7, 'a série acompanha a janela');
  assert.equal(historyView({ history: history.slice(0, 3) }).rows.length, 3,
    'histórico mais curto não ganha colunas vazias');
});

// stackedAxis é o eixo dinâmico extraído de historyView — reaproveitado por
// outras páginas com barra 100% empilhada (ex.: Big-4 projetado da Projeção),
// pra não cortar silenciosamente uma barra que passa de 100% da receita.
test('stackedAxis: sempre inclui [0,100] mesmo com valores pequenos', () => {
  assert.deepEqual(stackedAxis([[10, 20, 5]]), { min: 0, max: 100 });
});

test('stackedAxis: soma positiva acima de 100 estica o max pro múltiplo de 20 acima', () => {
  assert.deepEqual(stackedAxis([[50, 40, 45]]), { min: 0, max: 140 }); // soma 135 → ceil(135/20)*20=140
});

test('stackedAxis: soma negativa estica o min pro múltiplo de 20 abaixo', () => {
  assert.deepEqual(stackedAxis([[80, -30]]), { min: -40, max: 100 }); // -30 → floor(-30/20)*20=-40
});

test('stackedAxis: considera o pior mês entre vários', () => {
  assert.deepEqual(stackedAxis([[50, 10], [90, 60]]), { min: 0, max: 160 });
});

test('fixture visual acompanha o contrato canônico da página', () => {
  const expenses = expenseView(screenshotFixtures.plano);
  const pillars = pillarViews(screenshotFixtures.plano, true);
  const composition = compositionView(screenshotFixtures.plano);
  const history = historyView(screenshotFixtures.horizonte.big4);
  assert.equal(expenses.total, 857730);
  assert.deepEqual(composition.segments.map(segment => [segment.key, segment.amount]), [
    ['fixed', 540000],
    ['guiltFree', 230000],
    ['savings', 70000],
    ['investment', 130000],
    ['other', 87730],
    ['unallocated', 142270],
  ]);
  assert.equal(composition.mode, 'simple');
  assert.equal(composition.segments.reduce((sum, segment) => sum + segment.amount, 0), 1200000);
  assert.equal(pillars.every(pillar => pillar.ok != null), true);
  const money = require('../lib/format-shared.js').fmtBRL;
  assert.deepEqual(pillars.map(pillar => [pillar.key, pillar.statusText]), [
    ['fixed', `${money(300000)} abaixo`],
    ['guiltFree', `${money(10000)} abaixo`],
    ['savings', 'Alvo atingido'],
    ['investment', 'Alvo atingido'],
  ]);
  assert.equal(history.series.find(series => series.key === 'other').values.length, 6);
  assert.equal(history.series.find(series => series.key === 'unallocated').values[5], 12);
});

test('eixo da Evolução: largo "Mês/aa"; estreito só o mês, com o ano onde ele começa', () => {
  // Sem o rótulo curto o Chart.js girava "Jan/26" em 45° no telefone. O ano
  // não pode sumir: a janela atravessa a virada e "Jan" sozinho seria ambíguo.
  const labels = historyAxisLabels([
    { monthKey: '2025-11' },
    { monthKey: '2025-12' },
    { monthKey: '2026-01' },
    { monthKey: '2026-02', partial: true },
  ]);
  assert.deepEqual(labels.wide, ['Nov/25', 'Dez/25', 'Jan/26', 'Fev/26*']);
  assert.deepEqual(labels.narrow, [['Nov', '2025'], 'Dez', ['Jan', '2026'], 'Fev*']);
});

test('eixo da Evolução: histórico vazio não inventa rótulo', () => {
  assert.deepEqual(historyAxisLabels([]), { wide: [], narrow: [] });
});

// ─── Mês futuro ──────────────────────────────────────────────────────────────
// O payload de um mês que não começou traz os pilares avaliando o orçado, e a
// página lista o orçado por categoria. A fixture é a do servidor falso.

const futurePlano = screenshotFixtures.futureMonths['2026-07'].plano;

test('pillarViews: mês futuro fala do plano, com dois tons e sem verbo do realizado', () => {
  const views = pillarViews(futurePlano, false);
  assert.deepEqual(views.map(view => view.key), ['fixed', 'guiltFree', 'savings', 'investment']);
  const fixed = views[0];
  assert.equal(fixed.amount, futurePlano.fixos.budgeted, 'o valor da linha é o orçado');
  assert.match(fixed.statusText, /^Cabe no teto, folga de R\$\s3\.080,00$/);
  assert.equal(fixed.state, 'ok');
  assert.equal(views[2].statusText, 'Agendado cobre o alvo');
  for (const view of views) {
    assert.doesNotMatch(view.statusText, /Excedeu|até agora|Alvo atingido|Faltam/);
  }
  // Perto do teto é âmbar no mês em andamento; no plano é só "cabe".
  const near = { ...futurePlano, pillars: { ...futurePlano.pillars,
    fixed: { ...futurePlano.pillars.fixed, amount: 800000, pct: 67, state: 'warn' } } };
  assert.equal(pillarViews(near, false)[0].state, 'ok');
  const over = { ...futurePlano, pillars: { ...futurePlano.pillars,
    fixed: { ...futurePlano.pillars.fixed, amount: 900000, pct: 75, ok: false, state: 'fail' } } };
  const overView = pillarViews(over, false)[0];
  assert.equal(overView.state, 'fail');
  assert.match(overView.statusText, /^Orçado R\$\s600,00 acima do teto$/);
});

test('plannedSections: orçado por categoria, e seção e grupo somam o que listam', () => {
  const sections = plannedSections(futurePlano);
  assert.deepEqual(sections.map(section => section.title), ['Fixos', 'Gasto livre', 'Outros']);
  for (const section of sections) {
    assert.equal(section.planned, section.groups.reduce((sum, group) => sum + group.planned, 0));
    for (const group of section.groups) {
      assert.equal(group.planned, group.categories.reduce((sum, category) => sum + category.planned, 0));
      assert.ok(group.categories.every(category => category.planned > 0), 'categoria sem orçado não entra');
    }
  }
  assert.equal(sections[0].planned, futurePlano.fixos.budgeted, 'a seção fecha com o pilar');
  assert.equal(sections[1].planned, futurePlano.guiltFree.budgeted);
  // Ordem: maior orçado primeiro, no grupo e na categoria.
  const amounts = sections[0].groups.map(group => group.planned);
  assert.deepEqual(amounts, amounts.slice().sort((a, b) => b - a));
});

test('plannedSections: sem orçado não há seção; Envelope lê a alocação do mês', () => {
  assert.deepEqual(plannedSections({ fixos: { groups: [{ group: 'Casa', categories: [{ name: 'Aluguel', budgeted: 0 }] }] } }), []);
  assert.deepEqual(plannedSections(null), []);
  const envelope = {
    budgetSemantics: { mode: 'envelope' },
    fixos: { groups: [{ group: 'Casa', categories: [
      { name: 'Aluguel', allocated: 180000, carriedIn: 5000, capacity: 185000, available: 185000 },
      { name: 'Reparos', allocated: 0, carriedIn: 9000, capacity: 9000, available: 9000 },
    ] }] },
  };
  assert.deepEqual(plannedSections(envelope), [{ key: 'fixed', title: 'Fixos', planned: 180000, groups: [
    { group: 'Casa', planned: 180000, categories: [{ name: 'Aluguel', planned: 180000 }] },
  ] }], 'saldo trazido não é orçado do mês');
});

test('baseFormationView: mês futuro compara orçado e agendado, sem somar as linhas', () => {
  const view = baseFormationView(futurePlano);
  assert.equal(view.method, 'future');
  assert.equal(view.additive, false, 'a base é o maior dos dois lados, não a soma');
  assert.deepEqual(view.rows.map(row => row.key), ['budgeted', 'scheduled']);
  assert.equal(view.rows[0].amount, futurePlano.income.budgeted);
  assert.equal(view.rows[1].amount, futurePlano.income.scheduled);
  assert.equal(view.total, Math.max(futurePlano.income.budgeted, futurePlano.income.scheduled));
  assert.equal(view.note, '');
});

// ─── FORMAÇÃO DA RECEITA-BASE ────────────────────────────────────────────────
// O cabeçalho mostra a base; o controle "Como a base é formada" abre as parcelas
// canônicas. A soma das parcelas de composição tem que fechar no total exibido —
// inclusive quando o salário é ajustado pela folha e há outras receitas.

test('baseFormationView: salário líquido + descontos da base + outras receitas fecham no total', () => {
  const data = baseData({
    income: {
      effective: 10_000_000, pillarBase: 10_000_000, pillarBaseKind: 'received',
      received: 10_000_000, receivedRaw: 9_800_000, source: 'received-only',
      payroll: { state: 'regular', regularNet: 6_000_000, baseAdjustment: 200_000, regularBasis: 6_200_000 },
    },
  });
  const view = baseFormationView(data);
  assert.equal(view.method, 'regular');
  assert.equal(view.total, 10_000_000);
  assert.deepEqual(view.components.map(row => row.key), ['salaryNet', 'adjustment', 'other']);
  assert.equal(/** @type {any[]} */ (view.components).reduce((sum, row) => sum + row.amount, 0), view.total);
  assert.equal(view.components[0].amount, 6_000_000);
  assert.equal(view.components[1].amount, 200_000);
  // 10.000.000 − 6.200.000: o que NÃO veio da folha, e não o líquido bruto.
  assert.equal(view.components[2].amount, 3_800_000);
  assert.equal(view.note, '', 'sem nota de método');
  assert.match(view.components[1].label, /descontos/i);
});

test('baseFormationView: folha forecast mostra o ajuste e o subtotal quando a projeção vence', () => {
  const data = baseData({
    income: {
      effective: 8_300_000, pillarBase: 8_300_000, pillarBaseKind: 'projected',
      budgeted: 7_000_000, received: 100_000, scheduled: 7_000_000,
      source: 'received-plus-schedules',
      payroll: { state: 'forecast', forecastDelta: 1_200_000 },
    },
  });
  const view = baseFormationView(data);
  assert.equal(view.method, 'forecast');
  assert.deepEqual(view.rows.map(row => row.key),
    ['budgeted', 'received', 'scheduled', 'forecastDelta', 'sideSubtotal']);
  const delta = view.rows.find(row => row.key === 'forecastDelta');
  assert.equal(delta.amount, 1_200_000);
  assert.match(delta.text, /^\+/);
  const subtotal = view.rows.find(row => row.key === 'sideSubtotal');
  assert.equal(subtotal.kind, 'subtotal');
  assert.equal(subtotal.amount, 100_000 + 7_000_000 + 1_200_000);
  assert.equal(subtotal.amount, view.total);
  assert.equal(view.note, '');
});

test('baseFormationView: folha forecast com orçado maior mantém a linha do orçado igual ao total', () => {
  const data = baseData({
    income: {
      effective: 9_000_000, pillarBase: 9_000_000, pillarBaseKind: 'projected',
      budgeted: 9_000_000, received: 100_000, scheduled: 7_000_000,
      source: 'tracking-budget',
      payroll: { state: 'forecast', forecastDelta: 1_200_000 },
    },
  });
  const view = baseFormationView(data);
  assert.equal(view.rows.find(row => row.key === 'budgeted').amount, view.total);
  const subtotal = view.rows.find(row => row.key === 'sideSubtotal');
  assert.ok(subtotal.amount < view.total);
});

test('baseFormationView: forecast sem delta não inventa linha de ajuste', () => {
  const data = baseData({
    income: {
      effective: 7_000_000, pillarBase: 7_000_000, pillarBaseKind: 'projected',
      budgeted: 7_000_000, received: 100_000, scheduled: 200_000,
      source: 'received-plus-schedules',
      payroll: { state: 'forecast', forecastDelta: 0 },
    },
  });
  const keys = baseFormationView(data).rows.map(row => row.key);
  assert.ok(!keys.includes('forecastDelta'));
});

test('baseFormationView: projeção sem folha mostra o subtotal recebido + agendado', () => {
  const data = baseData({
    income: {
      effective: 5_000_000, pillarBase: 5_000_000, pillarBaseKind: 'projected',
      budgeted: 4_000_000, received: 1_000_000, scheduled: 4_000_000,
      source: 'received-plus-schedules', payroll: {},
    },
  });
  const view = baseFormationView(data);
  const subtotal = view.rows.find(row => row.key === 'sideSubtotal');
  assert.equal(subtotal.amount, view.total);
});

test('baseFormationView: crédito parcial usa folha após impostos − líquido creditado, não baseAdjustment agregado', () => {
  // Números sintéticos com a mesma aritmética do caso real: o ajuste agregado
  // NÃO fecha o líquido creditado com a folha após impostos; a diferença da
  // folha regular é que fecha. O líquido é só a parcela creditada, não a folha
  // inteira.
  const data = baseData({
    income: {
      effective: 7_400_000, pillarBase: 7_400_000, pillarBaseKind: 'projected',
      received: 7_000_000, receivedRaw: 6_600_000, source: 'received-only',
      scheduled: 0, remaining: 0,
      payroll: { state: 'regular', regularNet: 6_000_000, baseAdjustment: 40_000,
        regularBasis: 7_200_000, regularGap: 1_200_000, extraordinaryNet: 1_000_000 },
    },
  });
  const view = baseFormationView(data);
  assert.equal(view.method, 'regular');
  assert.equal(view.total, 7_400_000);
  assert.deepEqual(view.components.map(row => row.key), ['salaryNet', 'adjustment', 'other']);
  assert.equal(view.components[1].amount, 1_200_000,
    'a ponte desde o líquido é a folha após impostos menos o líquido, não o ajuste agregado');
  // A renda extraordinária (1.000.000) NÃO entra na base: "demais receitas" é
  // só o que sobra depois da folha após impostos.
  assert.equal(view.components[2].amount, 200_000);
  assert.equal(/** @type {any[]} */ (view.components).reduce((sum, row) => sum + row.amount, 0), view.total);
  assert.match(view.components[0].label, /creditad/i);
  assert.doesNotMatch(view.components[2].label, /projeção/i);
});

test('baseFormationView: holerite regular sem crédito não infla o líquido nem vira outras receitas negativas', () => {
  // Caso do P2: mensal conciliado (líquido 6.000, base 8.000) + adiantamento
  // sem crédito em receita (líquido 2.000, base 2.000). A base correta é
  // 8.000; o total de todos os holerites regulares (regularNet 8.000,
  // regularBasis 10.000) não pode ser usado para explicá-la.
  const data = baseData({
    income: {
      effective: 800_000, pillarBase: 800_000, pillarBaseKind: 'received',
      received: 800_000, receivedRaw: 600_000, source: 'received-only',
      payroll: {
        state: 'regular', regularNet: 800_000, regularBasis: 1_000_000,
        matchedRegularNet: 600_000, matchedRegularBasis: 800_000,
        baseAdjustment: 200_000,
      },
    },
  });
  const view = baseFormationView(data);
  assert.equal(view.method, 'regular');
  assert.equal(view.total, 800_000);
  assert.deepEqual(view.components.map(row => [row.key, row.amount]), [
    ['salaryNet', 600_000], ['adjustment', 200_000], ['other', 0],
  ]);
  assert.equal(/** @type {any[]} */ (view.components).reduce((sum, row) => sum + row.amount, 0), view.total);
  assert.ok(view.components.every(row => row.amount >= 0),
    'a explicação não inventa saldo negativo em outras receitas');
  // O total de todos os holerites segue no payload para os demais leitores.
  assert.equal(data.income.payroll.regularNet, 800_000);
  assert.equal(data.income.payroll.regularBasis, 1_000_000);
});

test('baseFormationView: mensal + extraordinário mantém a composição de um mês', () => {
  // Números fictícios: líquido 20.000,00 + descontos 12.000,00 + demais
  // 4.000,00 = base 36.000,00. O extraordinário saiu da base e não vira parcela.
  const data = baseData({
    income: {
      effective: 3_600_000, pillarBase: 3_600_000, pillarBaseKind: 'projected',
      received: 3_600_000, receivedRaw: 3_200_000, source: 'received-only',
      payroll: {
        state: 'regular', regularNet: 2_000_000, regularBasis: 3_200_000,
        matchedRegularNet: 2_000_000, matchedRegularBasis: 3_200_000,
        baseAdjustment: 400_000, regularGap: 1_200_000, extraordinaryNet: 800_000,
      },
    },
  });
  const view = baseFormationView(data);
  assert.deepEqual(view.components.map(row => [row.key, row.amount]), [
    ['salaryNet', 2_000_000], ['adjustment', 1_200_000], ['other', 400_000],
  ]);
  assert.equal(view.components[0].amount + view.components[1].amount, 3_200_000);
  assert.equal(/** @type {any[]} */ (view.components).reduce((sum, row) => sum + row.amount, 0), 3_600_000);
});

test('baseFormationView: sem holerite não inventa parcelas, só a base recebida', () => {
  const data = baseData({
    income: {
      effective: 1_000_000, pillarBase: 1_000_000, pillarBaseKind: 'received',
      received: 1_000_000, payroll: { state: 'none' },
    },
  });
  const view = baseFormationView(data);
  assert.equal(view.method, 'none');
  assert.equal(view.noSlip, true);
  assert.deepEqual(view.components.map(row => row.key), ['received']);
  assert.equal(view.components[0].amount, 1_000_000);
  assert.equal(view.note, '');
});

test('baseFormationView: mediana e receita conhecida aparecem lado a lado, sem decompor salário', () => {
  const data = baseData({
    income: {
      effective: 9_000_000, pillarBase: 12_000_000, pillarBaseKind: 'median',
      referenceBase: 12_000_000, referenceMonths: 6,
      payroll: { state: 'none' },
    },
  });
  const view = baseFormationView(data);
  assert.equal(view.method, 'median');
  assert.deepEqual(view.components.map(row => [row.key, row.amount]), [
    ['median', 12_000_000], ['known', 9_000_000],
  ]);
  assert.equal(view.total, 12_000_000);
  assert.equal(view.note, '');
  assert.equal(view.rows.some(row => row.key === 'salaryNet'), false);
});

test('baseFormationView: recebido sem orçado nem folha não compete com a mediana e fica explicado fora da base', () => {
  const data = baseData({
    income: {
      effective: 1_200_000, pillarBase: 1_000_000, pillarBaseKind: 'median',
      referenceBase: 1_000_000, referenceMonths: 6,
      received: 1_200_000, source: 'received-only',
      payroll: { state: 'none' },
    },
  });
  const view = baseFormationView(data);
  assert.equal(view.method, 'median');
  assert.equal(view.total, 1_000_000);
  assert.deepEqual(view.components.map(row => [row.key, row.amount]), [
    ['median', 1_000_000],
  ]);
  const note = view.note.replace(/\u00a0/g, ' ');
  assert.doesNotMatch(note, /maior entre/i,
    'não há receita elegível para concorrer com a mediana');
  assert.match(note, /R\$ 12\.000,00/,
    'a receita recebida continua visível na explicação');
  assert.match(note, /fora da comparação|não entra como receita conhecida/i);
  const warning = payrollNotes(data).noSlip;
  assert.match(warning, /^Sem holerite disponível neste mês\.$/,
    'o aviso é neutro: só informa a ausência do holerite');
  assert.doesNotMatch(warning, /vale o que caiu/i,
    'o aviso não pode prometer que a base é a receita recebida (R$ 12.000,00)');
});

test('baseFormationView: folha regular conciliada mantém a receita conhecida na comparação da mediana', () => {
  const data = baseData({
    income: {
      effective: 9_000_000, pillarBase: 12_000_000, pillarBaseKind: 'median',
      referenceBase: 12_000_000, referenceMonths: 6,
      source: 'received-only',
      payroll: { state: 'regular', regularNet: 6_000_000, regularBasis: 8_000_000 },
    },
  });
  const view = baseFormationView(data);
  assert.equal(view.method, 'median');
  assert.deepEqual(view.components.map(row => [row.key, row.amount]), [
    ['median', 12_000_000], ['known', 9_000_000],
  ]);
  assert.equal(view.total, 12_000_000);
  assert.equal(view.note, '');
});

test('% do mês decorrido: dia de hoje nos dias do mês, 100% no mês fechado', () => {
  const dia13 = new Date(2026, 10, 13, 12);
  const atual = monthProgress('2026-11', dia13);
  assert.deepEqual(atual, { closed: false, future: false, percent: 43, day: 13, days: 30 });

  const fechado = monthProgress('2026-10', dia13);
  assert.deepEqual(fechado, { closed: true, future: false, percent: 100, day: 31, days: 31 });

  assert.equal(monthProgress('2026-12', dia13), null, 'mês futuro não tem tempo decorrido');
  assert.equal(monthProgress('2026-11', new Date(2026, 10, 1, 12)).percent, 3);
  assert.equal(monthProgress('2026-11', new Date(2026, 10, 30, 12)).percent, 100);
  assert.equal(monthProgress('2026-02', new Date(2026, 1, 14, 12)).days, 28);
});

test('envelopeUnavailable: Envelope com snapshot indisponível em qualquer regime', () => {
  const semantics = (mode, available) => ({ mode, available });
  for (const regime of ['future', 'current', 'closed']) {
    assert.equal(envelopeUnavailable({ regime, budgetSemantics: semantics('envelope', false) }), true, regime);
    assert.equal(envelopeUnavailable({ regime, budgetSemantics: semantics('envelope', true) }), false, regime);
    assert.equal(envelopeUnavailable({ regime, budgetSemantics: semantics('tracking', false) }), false, regime);
  }
  assert.equal(envelopeUnavailable({ regime: 'future' }), false);
  assert.equal(envelopeUnavailable(null), false);
});

test('expenseView: sem snapshot a capacidade é desconhecida, não zero', () => {
  const view = expenseView({ budgetSemantics: { mode: 'envelope', available: false },
    fixos: { spent: 5000, capacity: 0 } });
  assert.equal(view.funded, null);
  assert.equal(view.total, 5000);
});

test('pillarViews: mês futuro sem snapshot não julga o orçado e preserva o aporte agendado', () => {
  const pillar = amount => ({ amount, pct: 0, target: 70, targetAmount: 700, ok: true,
    state: 'ok', partial: false });
  const views = pillarViews({ regime: 'future', income: { effective: 1000, pillarBase: 1000 },
    budgetSemantics: { mode: 'envelope', available: false },
    classification: { enabled: { guiltFree: true } },
    pillars: { fixed: pillar(0), guiltFree: pillar(0), savings: pillar(300), investment: pillar(400) },
  }, false);
  const byKey = Object.fromEntries(views.map(view => [view.key, view]));
  for (const key of ['fixed', 'guiltFree']) {
    assert.equal(byKey[key].amount, null, key);
    assert.equal(byKey[key].state, 'unavailable', key);
    assert.equal(byKey[key].ok, null, key);
    assert.equal(byKey[key].pctText, '—', key);
  }
  assert.equal(byKey.savings.amount, 300);
  assert.equal(byKey.investment.amount, 400);
});

test('plannedSections: alocação negativa entra com o sinal nas linhas e nos totais', () => {
  const category = (name, allocated) => ({ name, allocated, carriedIn: 0, capacity: allocated,
    available: allocated, spent: 0 });
  const [section] = plannedSections({ budgetSemantics: { mode: 'envelope', available: true },
    fixos: { groups: [{ group: 'Casa', categories: [
      category('Aluguel', 10000), category('Obra', -4000), category('Zerada', 0)] }] } });
  assert.equal(section.planned, 6000);
  assert.equal(section.groups[0].planned, 6000);
  assert.deepEqual(section.groups[0].categories, [
    { name: 'Aluguel', planned: 10000 }, { name: 'Obra', planned: -4000 }]);
});

test('payrollNotes diz quais holerites somam a contribuição do empregador quando são vários', () => {
  const data = { payroll: { employer: 80000, employerParts: { fgts: 80000, patrocinadora: 0 },
    employerTypes: ['mensal', 'decimoTerceiro'] } };
  assert.match(payrollNotes(data).employerDetail, /\(mensal \+ 13º\)/);
});

test('payrollNotes de um holerite só não acrescenta os tipos', () => {
  const data = { payroll: { employer: 80000, employerParts: { fgts: 80000, patrocinadora: 0 },
    employerTypes: ['mensal'] } };
  assert.doesNotMatch(payrollNotes(data).employerDetail, /mensal|\(/);
});
