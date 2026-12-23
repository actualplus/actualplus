'use strict';
require('./_setup');

const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const Database = require('better-sqlite3');

const {
  countOccurrences,
  computeIncomeTarget,
  computeDailyBudgetTracking,
  nextIncomeSchedule,
  detectCashFlowPivots,
  detectAchievements,
  computeSavingsRate,
  computeSavingsRateTarget,
  flattenTransactions,
  clearBudgetCache,
  computeEffectiveIncome,
  computeReserveHealth,
  sumScheduledIncome,
  dailyBudgetGoals,
  fetchIncomeBreakdown,
} = require('../actual');
const config = require('../config/config.js');
const _dates = require('../lib/dates.js');

// ─── countOccurrences ────────────────────────────────────────────────────────

test('countOccurrences: mesma data → 1', () => {
  assert.equal(countOccurrences('2026-01-15', '2026-01-15', 'monthly'), 1);
});

test('countOccurrences: fim antes do início → 0', () => {
  assert.equal(countOccurrences('2026-02-01', '2026-01-01', 'monthly'), 0);
});

test('countOccurrences: monthly 1 mês de distância → 2', () => {
  assert.equal(countOccurrences('2026-01-01', '2026-02-01', 'monthly'), 2);
});

test('countOccurrences: monthly 6 meses → 7', () => {
  assert.equal(countOccurrences('2026-01-01', '2026-07-01', 'monthly'), 7);
});

test('countOccurrences: monthly bimestral (interval=2), 6 meses → 4', () => {
  // Jan, Mar, Mai, Jul = 4 ocorrências
  assert.equal(countOccurrences('2026-01-01', '2026-07-01', 'monthly', 2), 4);
});

test('countOccurrences: weekly 7 dias → 2', () => {
  assert.equal(countOccurrences('2026-01-01', '2026-01-08', 'weekly'), 2);
});

test('countOccurrences: daily 3 dias → 4', () => {
  assert.equal(countOccurrences('2026-01-01', '2026-01-04', 'daily'), 4);
});

test('countOccurrences: yearly, 2 anos → 3', () => {
  assert.equal(countOccurrences('2024-01-01', '2026-01-01', 'yearly'), 3);
});

// ─── computeIncomeTarget ─────────────────────────────────────────────────────

test('computeIncomeTarget: inputs zerados → null', () => {
  assert.equal(computeIncomeTarget(0, 0.5, 1000000), null);
  assert.equal(computeIncomeTarget(null, 0.5, 1000000), null);
  assert.equal(computeIncomeTarget(500000, 0, 1000000), null);
});

test('computeIncomeTarget: target = fixedMensal / ratio', () => {
  const r = computeIncomeTarget(500000, 0.5, 1000000);
  assert.ok(r !== null);
  assert.equal(r.target, 1000000); // 500000 / 0.5
});

test('computeIncomeTarget: gap positivo quando realizado > alvo', () => {
  const r = computeIncomeTarget(500000, 0.5, 1200000);
  assert.ok(r.gap > 0);
});

test('computeIncomeTarget: gap negativo quando realizado < alvo', () => {
  // alvo = 700000 / 0.5 = 1400000; realizado = 1000000; gap = -400000
  const r = computeIncomeTarget(700000, 0.5, 1000000);
  assert.ok(r.gap < 0);
});

test('computeIncomeTarget: usa max(realizado, esperado)', () => {
  // reference = max(800000, 1000000) = 1000000 = alvo → gap = 0
  const r = computeIncomeTarget(500000, 0.5, 800000, 1000000);
  assert.equal(r.gap, 0);
});

// ─── Folga até o salário (computeDailyBudgetTracking) ────────────────────────
// Conservadora: parte do saldo bancário e tira o que já tem destino até o
// salário. Receita ainda não recebida e cheque especial não entram.

const FOLGA_NOW = new Date(2026, 9, 12, 12);
/** Leitura por conta sintética: uma conta bancária e um cartão, hoje 12/10/2026. */
function cashOf({ balance = 100000, limite = null, events = [], cardBills = [], salary = '2026-10-22',
  salaryOverdue = false, undatedCards = [] } = {}) {
  return {
    asOf: '2026-10-12', end: '2026-12-11',
    accounts: [{ id: 'banco', name: 'Conta', tipo: 'caixa', balance, limite },
      { id: 'cartao', name: 'Cartão', tipo: 'cartao', balance: 0, limite: null }],
    events: events.map((event, i) => ({ id: `e${i}`, kind: 'schedule', account: 'banco', ...event })),
    cardBills, undatedCards,
    salary: salary ? { id: 'sal', date: salaryOverdue ? '2026-10-12' : salary, overdue: salaryOverdue } : null,
  };
}
const folgaDe = (cash, extra = {}) => computeDailyBudgetTracking({ cash, essentials: { amount: 0, categories: 0 }, ...extra }, FOLGA_NOW);

test('folga: caso base — saldo bancário dividido pelos dias até a véspera do salário', () => {
  const r = folgaDe(cashOf());
  assert.equal(r.mode, 'tracking');
  assert.equal(r.available, 100000);
  assert.equal(r.daysRemaining, 10, '12/10 até 21/10, a véspera');
  assert.equal(r.perDay, 10000);
  assert.deepEqual([r.until, r.horizonEnd, r.untilSalary, r.salaryOverdue, r.partial],
    ['2026-10-22', '2026-10-21', true, false, false]);
  assert.deepEqual(r.components, { bankBalance: 100000, commitments: 0, bills: 0, aportes: 0, aportesOnPayday: 0, aportesPayroll: 0, aportesPayrollForecast: 0,
    forecastIncomeTotal: 0, forecastIncomeItems: [], paydayIncome: null, paydayOutflows: 0, essentials: 0,
    margin: null, creditLimit: 0, undatedCards: 0 });
});

test('folga: salário previsto pelo holerite leva a fonte; sem holerite a fonte é null', () => {
  const cash = cashOf();
  assert.equal(folgaDe(cash).salarySource, null);
  const withSource = { ...cash, salary: { ...cash.salary, source: 'holerite', sourceMonth: '2026-09' } };
  assert.deepEqual(folgaDe(withSource).salarySource, { source: 'holerite', month: '2026-09' });
});

test('folga: R$ 1.000 hoje, débito de R$ 1.200 amanhã e salário depois — falta R$ 200, sem teto diário', () => {
  // A projeção termina positiva (o salário entra), mas a folga não gasta o
  // que ainda não chegou.
  const r = folgaDe(cashOf({ events: [{ date: '2026-10-13', amount: -120000 },
    { date: '2026-10-22', amount: 300000, categoryId: 'c-sal' }] }));
  assert.equal(r.available, -20000);
  assert.equal(r.perDay, null);
  assert.equal(r.components.commitments, 120000);
});

test('folga: receita a receber, reembolso e abatimento agendados não ampliam a folga', () => {
  const r = folgaDe(cashOf({ events: [
    { date: '2026-10-15', amount: 50000, isIncome: 1 },
    { date: '2026-10-16', amount: 60000, isIncome: 0 },
    { date: '2026-10-17', amount: -30000 },
  ] }));
  assert.equal(r.available, 70000, 'só a saída mexe: 1.000 − 300');
});

test('folga: a véspera entra e o dia do salário fica fora, inclusive o crédito e as saídas dele', () => {
  const r = folgaDe(cashOf({ events: [
    { date: '2026-10-21', amount: -40000 }, { date: '2026-10-22', amount: -10000 },
    { date: '2026-10-22', amount: 300000 }, { date: '2026-10-23', amount: -90000 },
  ] }));
  assert.equal(r.components.commitments, 40000);
  assert.equal(r.available, 60000);
});

test('folga: compra fica no cartão; a fatura sai, com ou sem conta pagadora', () => {
  const fatura = { cardId: 'cartao', name: 'Cartão', date: '2026-10-20', amount: 30000, estimated: false, cycle: 'closed' };
  const compra = { date: '2026-10-14', amount: -99999, account: 'cartao' };
  const semPagador = folgaDe(cashOf({ events: [compra], cardBills: [fatura] }));
  assert.deepEqual([semPagador.components.bills, semPagador.components.commitments, semPagador.available], [30000, 0, 70000]);
  // Com o pagamento agendado, a fatura não soma a ele: sai uma vez, como agendamento.
  const comPagador = folgaDe(cashOf({ cardBills: [fatura],
    events: [{ date: '2026-10-20', amount: -30000, transferAccount: 'cartao' }] }));
  assert.deepEqual([comPagador.components.bills, comPagador.components.commitments, comPagador.available], [0, 30000, 70000]);
  // Fatura que vence depois do salário não é deste horizonte.
  assert.equal(folgaDe(cashOf({ cardBills: [{ ...fatura, date: '2026-10-26' }] })).available, 100000);
  // Fatura que vence no dia do salário também fica fora.
  assert.equal(folgaDe(cashOf({ cardBills: [{ ...fatura, date: '2026-10-22' }] })).available, 100000);
});

test('folga: desconta só a parte da meta de aporte que falta, uma vez', () => {
  const goals = { investmentGoal: 50000, savingsGoal: 30000, investmentContributed: 20000, savingsContributed: 30000,
    aporteCategoryIds: { investment: 'cat-inv', savings: 'cat-res' } };
  // O agendamento de aporte DESTE mês é a própria meta: não sai de novo como compromisso.
  const r = folgaDe(cashOf({ salary: '2026-11-05', events: [{ date: '2026-10-15', amount: -30000, categoryId: 'cat-inv' },
    { date: '2026-10-16', amount: -10000 }] }), { goals });
  assert.deepEqual(r.remainingGoals, { investment: 30000, savings: 0 });
  assert.equal(r.reserved, 30000);
  assert.equal(r.components.commitments, 10000);
  assert.equal(r.available, 100000 - 10000 - 30000);
  // Aporte já feito à mão (sem vínculo com o agendamento) não é reservado de novo.
  const feito = folgaDe(cashOf({ salary: '2026-11-05', events: [{ date: '2026-10-15', amount: -30000, categoryId: 'cat-inv' }] }),
    { goals: { ...goals, investmentContributed: 50000 } });
  assert.equal(feito.available, 100000);
  // Sem categorias de aporte resolvidas nada é particionado: o agendamento é compromisso.
  assert.equal(folgaDe(cashOf({ events: [{ date: '2026-10-15', amount: -30000, categoryId: 'cat-inv' }] })).available, 70000);
});

test('folga: aporte agendado para o mês seguinte não tem meta que o cubra — entra como compromisso', () => {
  const goals = { investmentGoal: 50000, investmentContributed: 50000, aporteCategoryIds: { investment: 'cat-inv' } };
  const r = folgaDe(cashOf({ salary: '2026-11-25',
    events: [{ date: '2026-11-05', amount: -50000, categoryId: 'cat-inv' }] }), { goals });
  assert.equal(r.components.commitments, 50000);
  assert.equal(r.available, 50000);
});

test('folga: salário futuro no mês — meta de aporte não é reservada e fica para o dia do salário', () => {
  const goals = { investmentGoal: 50000, aporteCategoryIds: { investment: 'cat-inv' } };
  const r = folgaDe(cashOf({ salary: '2026-10-22' }), { goals });
  assert.equal(r.reserved, 0);
  assert.equal(r.available, 100000);
  assert.equal(r.components.aportes, 0);
  assert.equal(r.components.aportesOnPayday, 50000);
});

test('folga: salário do ciclo já recebido — reserva o restante da meta', () => {
  const goals = { investmentGoal: 50000, investmentContributed: 10000 };
  const r = folgaDe(cashOf({ salary: '2026-11-05' }), { goals });
  assert.equal(r.reserved, 40000);
  assert.equal(r.available, 60000);
  assert.equal(r.components.aportesOnPayday, 0);
});

test('folga: contribuição prevista em folha abate a meta e nunca entra na folga', () => {
  const goals = { investmentGoal: 50000, investmentPayroll: 30000 };
  const recebido = folgaDe(cashOf({ salary: '2026-11-05' }), { goals });
  assert.deepEqual([recebido.reserved, recebido.components.aportesPayroll, recebido.available], [20000, 30000, 80000]);
  const pendente = folgaDe(cashOf({ salary: '2026-10-22' }), { goals });
  assert.deepEqual([pendente.reserved, pendente.components.aportesPayroll, pendente.components.aportesOnPayday], [0, 30000, 20000]);
  // A folha maior que a meta não gera aporte negativo.
  assert.equal(folgaDe(cashOf({ salary: '2026-11-05' }), { goals: { investmentGoal: 10000, investmentPayroll: 30000 } }).reserved, 0);
});

test('folga: previdência prevista abate só o alvo de Investimentos e é marcada como previsão', () => {
  const base = { investmentGoal: 100000, savingsGoal: 50000, investmentPayroll: 60000 };
  const prevista = folgaDe(cashOf({ salary: '2026-10-22' }),
    { goals: { ...base, investmentPayrollForecast: 60000 } });
  assert.deepEqual([prevista.components.aportesPayroll, prevista.components.aportesPayrollForecast,
    prevista.components.aportesOnPayday], [60000, 60000, 90000], 'dia do salário: 40000 + 50000');
  const realizada = folgaDe(cashOf({ salary: '2026-10-22' }), { goals: base });
  assert.equal(realizada.components.aportesPayrollForecast, 0);
  // Folha maior que o alvo de Investimentos não abate a Reserva.
  const maior = folgaDe(cashOf({ salary: '2026-10-22' }),
    { goals: { investmentGoal: 10000, savingsGoal: 50000, investmentPayroll: 30000, investmentPayrollForecast: 30000 } });
  assert.deepEqual([maior.components.aportesPayroll, maior.components.aportesPayrollForecast,
    maior.components.aportesOnPayday], [10000, 10000, 50000]);
});

test('folga: resgate abate a folha na meta e não some ao separar a conta', () => {
  // Folha R$ 300, resgate R$ 200: contribuição líquida R$ 100, meta R$ 500 ⇒ faltam R$ 400.
  const spending = { investimento: { budgeted: 50000, payroll: 30000, budgetNet: -20000,
    contribution: 10000, netFlow: 10000, spent: 10000 } };
  const goals = dailyBudgetGoals(spending);
  assert.deepEqual([goals.investmentPayroll, goals.investmentContributed], [30000, -20000]);
  const recebido = folgaDe(cashOf({ salary: '2026-11-05' }), { goals });
  assert.equal(recebido.reserved, 40000, 'meta − contribuição líquida total');
  assert.equal(recebido.available, 60000);
  const pendente = folgaDe(cashOf({ salary: '2026-10-22' }), { goals });
  assert.equal(pendente.reserved, 0, 'a folha segue fora da reserva com o salário pendente');
  assert.equal(pendente.components.aportesOnPayday, 40000);
});

test('folga: resgate maior que a folha aumenta a reserva', () => {
  // Folha R$ 300, resgate R$ 500: contribuição líquida −R$ 200, meta R$ 500 ⇒ faltam R$ 700.
  const spending = { investimento: { budgeted: 50000, payroll: 30000, budgetNet: -50000,
    contribution: 0, netFlow: -20000, spent: -20000 } };
  const goals = dailyBudgetGoals(spending);
  assert.equal(goals.investmentContributed, -50000, 'o resgate além da folha reduz a contribuição');
  const r = folgaDe(cashOf({ salary: '2026-11-05' }), { goals });
  assert.equal(r.reserved, 70000);
  assert.equal(r.available, 30000);
});

test('folga: aporte agendado antes do salário pendente entra como compromisso uma vez só', () => {
  const goals = { investmentGoal: 50000, aporteCategoryIds: { investment: 'cat-inv' } };
  const r = folgaDe(cashOf({ salary: '2026-10-22',
    events: [{ date: '2026-10-15', amount: -30000, categoryId: 'cat-inv' }] }), { goals });
  assert.equal(r.components.commitments, 30000);
  assert.equal(r.reserved, 0);
  assert.equal(r.available, 70000);
  assert.equal(r.components.aportesOnPayday, 20000, 'só o que falta além do agendado');
});

test('folga: dia do salário expõe entrada, saídas agendadas e aporte restante', () => {
  const goals = { investmentGoal: 50000, aporteCategoryIds: { investment: 'cat-inv' } };
  const r = folgaDe(cashOf({ salary: '2026-10-22', events: [
    { id: 'sal', date: '2026-10-22', amount: 400000 },
    { date: '2026-10-22', amount: -12000 },
    { date: '2026-10-22', amount: -50000, categoryId: 'cat-inv' }] }), { goals });
  assert.deepEqual(r.payday, '2026-10-22');
  assert.equal(r.components.paydayIncome, 400000);
  assert.equal(r.components.paydayOutflows, 12000, 'o aporte do dia está em aportesOnPayday, não aqui');
  assert.equal(r.components.aportesOnPayday, 50000);
  assert.equal(r.available, 100000, 'o dia do salário segue fora da folga');
});

test('folga: aporte agendado no dia do salário acima da meta restante prevalece na linha do dia', () => {
  // Meta R$ 500, R$ 300 já aportados: faltam R$ 200, mas há R$ 500 agendados no dia.
  const goals = { investmentGoal: 50000, investmentContributed: 30000, aporteCategoryIds: { investment: 'cat-inv' } };
  const r = folgaDe(cashOf({ salary: '2026-10-22', events: [
    { id: 'sal', date: '2026-10-22', amount: 400000 },
    { date: '2026-10-22', amount: -50000, categoryId: 'cat-inv' }] }), { goals });
  assert.equal(r.components.aportesOnPayday, 50000, 'o agendado inteiro, não só a meta restante');
  assert.equal(r.components.paydayOutflows, 0);
  assert.equal(r.available, 100000, 'a folga até a véspera não muda');
});

test('folga: aporte agendado no dia do salário menor que a meta restante mostra a meta', () => {
  const goals = { investmentGoal: 50000, investmentContributed: 10000, aporteCategoryIds: { investment: 'cat-inv' } };
  const r = folgaDe(cashOf({ salary: '2026-10-22', events: [
    { id: 'sal', date: '2026-10-22', amount: 400000 },
    { date: '2026-10-22', amount: -15000, categoryId: 'cat-inv' }] }), { goals });
  assert.equal(r.components.aportesOnPayday, 40000);
  assert.equal(r.components.paydayOutflows, 0);
});

test('folga: essenciais projetados e margem saem do saldo; sem estimativa a folga é parcial, não menor', () => {
  const r = folgaDe(cashOf(), { essentials: { amount: 20000, categories: 2 }, margin: 15000 });
  assert.equal(r.available, 65000);
  assert.deepEqual([r.components.essentials, r.components.margin, r.partial], [20000, 15000, false]);
  const semEstimativa = computeDailyBudgetTracking({ cash: cashOf(), essentials: null }, FOLGA_NOW);
  assert.deepEqual([semEstimativa.available, semEstimativa.components.essentials, semEstimativa.partial], [100000, null, true]);
  // Margem zero escolhida é diferente de margem não definida.
  assert.equal(folgaDe(cashOf(), { margin: 0 }).components.margin, 0);
  assert.equal(folgaDe(cashOf()).components.margin, null);
});

// `plano.safetyMargin` é campo `money`: o arquivo de configuração já guarda centavos.
test('folga até o salário: a margem configurada chega em centavos, sem conversão', async () => {
  const config = require('../config/config.js');
  const { fetchDailyBudgetTracking } = require('../actual/budget.js');
  const facade = require.resolve('../actual/index.js');
  const previous = { entry: require.cache[facade], margin: config.actualBudget.safetyMargin };
  require.cache[facade] = /** @type {any} */ ({ id: facade, filename: facade, loaded: true, exports: {
    fetchFinancialPosition: () => ({}),
    fetchAccountCash: () => cashOf(),
    fetchEssentialResidual: () => ({ amount: 0, categories: 0 }),
  } });
  try {
    // R$ 150,00 de margem sobre R$ 1.000,00 de saldo bancário.
    config.actualBudget.safetyMargin = 15000;
    const comMargem = fetchDailyBudgetTracking({}, FOLGA_NOW);
    assert.equal(comMargem.components.margin, 15000);
    config.actualBudget.safetyMargin = null;
    const semMargem = fetchDailyBudgetTracking({}, FOLGA_NOW);
    assert.equal(semMargem.components.margin, null);
    assert.equal(semMargem.available - comMargem.available, 15000, 'a margem tira R$ 150, não R$ 15.000');
  } finally {
    config.actualBudget.safetyMargin = previous.margin;
    if (previous.entry) require.cache[facade] = previous.entry;
    else delete require.cache[facade];
  }
});

for (const mode of ['manual', 'agendado', 'media']) {
  for (const failure of [false, true]) {
    test(`folga: margem ${mode}, falha automática=${failure}`, t => {
      const actual = require('../actual/index.js');
      const { fetchDailyBudgetTracking } = require('../actual/budget.js');
      const previous = { ...config.actualBudget };
      t.after(() => Object.assign(config.actualBudget, previous));
      config.actualBudget.safetyMarginModo = mode;
      config.actualBudget.safetyMargin = 15000;
      t.mock.method(actual, 'fetchFinancialPosition', () => ({}));
      t.mock.method(actual, 'fetchAccountCash', () => cashOf());
      t.mock.method(actual, 'fetchEssentialResidual', () => ({ amount: 0, categories: 0 }));
      const automatic = () => { if (failure) throw new Error('indisponível'); return 30000; };
      t.mock.method(require('../actual/agendamentos.js'), 'fetchSchedulesPage', () => ({ monthlyCost: automatic() }));
      t.mock.method(actual, 'fetchAvgMonthlySpending', months => {
        assert.equal(months, 3);
        return automatic();
      });
      const result = fetchDailyBudgetTracking({}, FOLGA_NOW);
      const missing = failure && mode !== 'manual';
      const margin = missing ? null : mode === 'manual' ? 15000 : 30000;
      assert.equal(result.components.margin, margin);
      assert.equal(result.components.marginSource, mode);
      assert.equal(result.available, 100000 - (margin || 0));
      assert.equal(result.partial, missing);
    });
  }
}

test('folga: limite de cheque especial não é dinheiro; saldo já negativo não tem folga', () => {
  const comLimite = folgaDe(cashOf({ balance: 5000, limite: 900000 }));
  assert.equal(comLimite.available, 5000);
  assert.equal(comLimite.components.creditLimit, 900000);
  const negativo = folgaDe(cashOf({ balance: -150000, limite: 900000, events: [{ date: '2026-10-15', amount: -10000 }] }));
  assert.deepEqual([negativo.available, negativo.perDay], [-160000, null]);
});

test('folga: o salário pode estar no mês seguinte; sem salário vale a janela; atrasado não é horizonte nem dinheiro', () => {
  const proximoMes = folgaDe(cashOf({ salary: '2026-11-05', events: [{ date: '2026-11-03', amount: -20000 }] }));
  assert.deepEqual([proximoMes.until, proximoMes.horizonEnd, proximoMes.daysRemaining, proximoMes.available],
    ['2026-11-05', '2026-11-04', 24, 80000]);
  const semSalario = folgaDe(cashOf({ salary: null, events: [{ date: '2026-12-10', amount: -20000 }] }));
  assert.deepEqual([semSalario.until, semSalario.horizonEnd, semSalario.untilSalary, semSalario.daysRemaining, semSalario.available],
    ['2026-12-11', '2026-12-11', false, 60, 80000]);
  const atrasado = folgaDe(cashOf({ salaryOverdue: true,
    events: [{ id: 'sal', date: '2026-10-12', amount: 300000, overdue: true }, { date: '2026-11-20', amount: -20000 }] }));
  assert.deepEqual([atrasado.until, atrasado.horizonEnd, atrasado.untilSalary, atrasado.salaryOverdue, atrasado.available],
    ['2026-12-11', '2026-12-11', false, true, 80000]);
});

test('folga: salário hoje ainda é um dia, mas os débitos de hoje não entram; cartão sem data deixa parcial', () => {
  const cash = { ...cashOf({ salary: '2026-10-14', events: [{ date: '2026-10-14', amount: -40000 }] }),
    asOf: '2026-10-14', end: '2026-12-13' };
  const hoje = computeDailyBudgetTracking({ cash, essentials: { amount: 0, categories: 0 } },
    new Date(2026, 9, 14, 12));
  assert.deepEqual([hoje.until, hoje.horizonEnd, hoje.daysRemaining, hoje.available],
    ['2026-10-14', '2026-10-13', 1, 100000]);
  assert.ok(hoje.until >= '2026-10-14', 'a data exibida não volta no tempo');
  const parcial = folgaDe(cashOf({ undatedCards: [{ id: 'c9', name: 'Cartão Sem Fatura' }] }));
  assert.deepEqual([parcial.partial, parcial.components.undatedCards], [true, 1]);
});

test('folga: salário amanhã reserva só o que vence hoje', () => {
  const r = folgaDe(cashOf({ salary: '2026-10-13', events: [
    { date: '2026-10-12', amount: -40000 }, { date: '2026-10-13', amount: -10000 }] }));
  assert.deepEqual([r.until, r.horizonEnd, r.daysRemaining, r.available],
    ['2026-10-13', '2026-10-12', 1, 60000]);
});

test('folga: salário de segunda depois do fim de semana corta no domingo', () => {
  const r = folgaDe(cashOf({ salary: '2026-10-26', events: [
    { date: '2026-10-25', amount: -20000 }, { date: '2026-10-26', amount: -30000 }] }));
  assert.deepEqual([r.until, r.horizonEnd, r.daysRemaining, r.components.commitments],
    ['2026-10-26', '2026-10-25', 14, 20000]);
  assert.equal(r.available, 80000);
});

test('folga: a véspera atravessa a virada do ano', () => {
  const cash = { ...cashOf({ salary: '2027-01-05', events: [
    { date: '2027-01-04', amount: -20000 }, { date: '2027-01-05', amount: -30000 }] }),
  asOf: '2026-12-31', end: '2027-03-01' };
  const r = computeDailyBudgetTracking({ cash, essentials: { amount: 0, categories: 0 } },
    new Date(2026, 11, 31, 12));
  assert.deepEqual([r.until, r.horizonEnd, r.daysRemaining, r.available],
    ['2027-01-05', '2027-01-04', 5, 80000]);
  assert.equal(r.components.commitments, 20000);
});

/** Folga em dezembro de 2026 com o salário na data da agenda e os eventos dados. */
function folgaDezembro({ salary, today = '2026-12-01', events = [], goals = {}, extra = {} }) {
  const [y, m, d] = today.split('-').map(Number);
  const cash = { ...cashOf({ salary, events }), asOf: today, end: '2027-01-30' };
  return computeDailyBudgetTracking({ cash, goals, essentials: { amount: 0, categories: 0 }, ...extra },
    new Date(y, m - 1, d, 12));
}

test('folga: salário em feriado de sexta é antecipado para quinta, não adiado', () => {
  // 25/12/2026 é feriado: o crédito vem em 24/12. Contas de 25 a 27/12 ficam fora.
  const r = folgaDezembro({ salary: '2026-12-25', events: [
    { id: 'sal', date: '2026-12-25', amount: 500000 },
    { date: '2026-12-23', amount: -10000 },
    { date: '2026-12-24', amount: -20000 },
    { date: '2026-12-26', amount: -30000 },
    { date: '2026-12-28', amount: -40000 }] });
  assert.deepEqual([r.until, r.salaryDate, r.horizonEnd, r.components.commitments],
    ['2026-12-24', '2026-12-25', '2026-12-23', 10000]);
  assert.equal(r.components.paydayIncome, 500000, 'o evento ainda tem a data da agenda');
  assert.equal(r.components.paydayOutflows, 20000, 'só as saídas do dia efetivo');
});

test('folga: salário de sábado e de domingo é antecipado para a sexta', () => {
  const sabado = folgaDezembro({ salary: '2026-12-26', events: [{ date: '2026-12-26', amount: -30000 }] });
  assert.deepEqual([sabado.until, sabado.horizonEnd, sabado.components.commitments],
    ['2026-12-24', '2026-12-23', 0]);
  const domingo = folgaDezembro({ salary: '2026-12-27', today: '2026-12-10' });
  assert.equal(domingo.until, '2026-12-24');
  const outubro = computeDailyBudgetTracking({ cash: cashOf({ salary: '2026-10-25' }),
    essentials: { amount: 0, categories: 0 } }, FOLGA_NOW);
  assert.deepEqual([outubro.until, outubro.horizonEnd], ['2026-10-23', '2026-10-22']);
});

test('folga: salário em dia útil não muda de dia', () => {
  const r = folgaDezembro({ salary: '2026-12-22', events: [{ date: '2026-12-22', amount: -10000 }] });
  assert.deepEqual([r.until, r.horizonEnd, r.components.commitments], ['2026-12-22', '2026-12-21', 0]);
});

test('folga: dia antecipado que já passou com o salário pendente vale hoje', () => {
  // Hoje é sábado 26/12 e o salário (domingo 27/12) ainda não caiu: antecipar para
  // sexta 25/12 colocaria o horizonte no passado.
  const r = folgaDezembro({ salary: '2026-12-27', today: '2026-12-26' });
  assert.deepEqual([r.until, r.horizonEnd, r.daysRemaining], ['2026-12-26', '2026-12-25', 1]);
  assert.ok(r.until >= '2026-12-26');
});

test('folga: salário de 1º de janeiro antecipa para 31/12 e o ciclo é o do mês corrente', () => {
  const r = folgaDezembro({ salary: '2027-01-01', today: '2026-12-10', events: [
    { id: 'sal', date: '2027-01-01', amount: 500000 },
    { date: '2026-12-31', amount: -10000 },
    { date: '2027-01-02', amount: -20000 }],
  goals: { investmentGoal: 100000, aporteCategoryIds: {} } });
  assert.deepEqual([r.until, r.horizonEnd, r.salaryCredited, r.components.paydayIncome],
    ['2026-12-31', '2026-12-30', false, 500000]);
  assert.equal(r.components.aportesOnPayday, 100000, 'o aporte do mês cai no salário que chega neste mês');
});

test('folga: receitas previstas até a véspera do salário somam à parte e não entram na folga', () => {
  const cash = cashOf({ salary: '2026-10-22', events: [
    { id: 'sal', date: '2026-10-22', amount: 500000, name: 'Salário' },
    { id: 'dec', date: '2026-10-15', amount: 300000, name: '13º' },
    { id: 'reemb', date: '2026-10-13', amount: 20000, name: 'Reembolso', categoryId: 'c-despesa' },
    { id: 'hoje', date: '2026-10-12', amount: 10000, name: 'Aluguel recebido' },
    { id: 'depois', date: '2026-10-22', amount: 70000, name: 'No dia do salário' },
    { id: 'atrasada', date: '2026-10-12', amount: 40000, name: 'Atrasada', overdue: true },
    { id: 'transf', date: '2026-10-14', amount: 90000, name: 'Aporte', transfer: true, transferAccount: 'outra' },
    { id: 'fora', date: '2026-10-14', amount: 80000, name: 'Conta fora', account: 'inexistente' },
    { id: 'saida', date: '2026-10-14', amount: -5000, name: 'Luz' }] });
  const r = folgaDe(cash);
  assert.equal(r.available, 100000 - 5000, 'a manchete só desconta as saídas');
  assert.equal(r.components.forecastIncomeTotal, 330000);
  assert.deepEqual(r.components.forecastIncomeItems, [
    { date: '2026-10-12', name: 'Aluguel recebido', amount: 10000 },
    { date: '2026-10-13', name: 'Reembolso', amount: 20000 },
    { date: '2026-10-15', name: '13º', amount: 300000 }]);
});

test('folga: sem receita prevista no período o total é zero e não há linhas', () => {
  const r = folgaDe(cashOf({ salary: '2026-10-22', events: [
    { id: 'sal', date: '2026-10-22', amount: 500000, name: 'Salário' },
    { id: 'luz', date: '2026-10-14', amount: -5000, name: 'Luz' }] }));
  assert.deepEqual([r.components.forecastIncomeTotal, r.components.forecastIncomeItems], [0, []]);
});

test('folga: receita na data da agenda após o dia efetivo do salário fica de fora', () => {
  // Salário 25/12 (feriado) entra em 24/12; receita de 25/12 não é "antes do salário".
  const r = folgaDezembro({ salary: '2026-12-25', events: [
    { id: 'sal', date: '2026-12-25', amount: 500000, name: 'Salário' },
    { id: 'a', date: '2026-12-23', amount: 11000, name: 'Antes' },
    { id: 'b', date: '2026-12-25', amount: 22000, name: 'Depois' }] });
  assert.deepEqual(r.components.forecastIncomeItems.map(item => item.name), ['Antes']);
});

test('folga: os essenciais projetados cortam na mesma véspera dos compromissos', () => {
  const { fetchDailyBudgetTracking } = require('../actual/budget.js');
  const facade = require.resolve('../actual/index.js');
  const previous = require.cache[facade];
  /** @type {Array<{asOf: string, until: string}>} */
  const horizons = [];
  require.cache[facade] = /** @type {any} */ ({ id: facade, filename: facade, loaded: true, exports: {
    fetchFinancialPosition: () => ({}),
    fetchAccountCash: () => cashOf(),
    fetchEssentialResidual: (/** @type {any} */ horizon) => { horizons.push(horizon);
      return { amount: 0, categories: 0 }; },
  } });
  try {
    const r = fetchDailyBudgetTracking({}, FOLGA_NOW);
    assert.deepEqual(horizons, [{ asOf: '2026-10-12', until: '2026-10-21' }]);
    assert.equal(r.horizonEnd, '2026-10-21');
  } finally {
    if (previous) require.cache[facade] = previous;
    else delete require.cache[facade];
  }
});

test('folga: gastar o teto todos os dias nunca cruza o que ficou separado', () => {
  const cash = cashOf({ balance: 500000, events: [{ date: '2026-10-14', amount: -120000 },
    { date: '2026-10-20', amount: -80000 }, { date: '2026-10-22', amount: -50000 }] });
  const r = folgaDe(cash, { essentials: { amount: 40000, categories: 1 }, margin: 30000 });
  // Simulação independente: dia a dia, gasta o teto e paga o que vence até a véspera.
  let saldo = 500000;
  for (let dia = 12; dia <= 21; dia++) {
    const iso = `2026-10-${dia}`;
    for (const event of cash.events) if (event.date === iso) saldo += event.amount;
    saldo -= r.perDay;
    assert.ok(saldo >= 40000 + 30000, `dia ${dia}: saldo ${saldo} cruzou essenciais + margem`);
  }
});

test('folga: sem saldo legível lança — não existe folga de reserva', () => {
  const cash = cashOf();
  cash.accounts[0].balance = null;
  assert.throws(() => folgaDe(cash), /saldo bancário ilegível/);
});


// ─── nextIncomeSchedule ───────────────────────────────────────────────────────

test('nextIncomeSchedule: lista vazia ou null → null', () => {
  assert.equal(nextIncomeSchedule([]), null);
  assert.equal(nextIncomeSchedule(null), null);
});

test('nextIncomeSchedule: só despesas → null', () => {
  const schedules = [
    { name: 'Aluguel', date: '2026-07-10', amount: -150000 },
    { name: 'Cartão',  date: '2026-07-15', amount: -80000 },
  ];
  assert.equal(nextIncomeSchedule(schedules), null);
});

test('nextIncomeSchedule: maior receita vence, mesmo vindo depois de entradas miúdas', () => {
  // Cenário de regressão: plano de saúde reembolsa R$ 600 dia 15, salário só dia 24 —
  // o chip deve apontar o salário (alívio de caixa relevante).
  const schedules = [
    { name: 'Plano — reembolso', date: '2026-07-15', amount: 60000, isIncome: 1 },
    { name: 'Salário',           date: '2026-07-24', amount: 2000000, isIncome: 1 },
    { name: 'Aluguel',           date: '2026-07-10', amount: -150000 },
  ];
  const r = nextIncomeSchedule(schedules);
  assert.equal(r.name, 'Salário');
  assert.equal(r.date, '2026-07-24');
});

test('nextIncomeSchedule: receita atrasada não é a próxima', () => {
  const r = nextIncomeSchedule([
    { name: 'Reembolso', date: '2026-09-16', amount: 900000, isIncome: 1, overdue: true },
    { name: 'Salário', date: '2026-09-25', amount: 200000, isIncome: 1 },
  ]);
  assert.equal(r.name, 'Salário');
});

test('nextIncomeSchedule: entrada sem categoria ou em categoria de despesa não é o próximo salário', () => {
  const schedules = [
    { name: 'Reembolso sem categoria', date: '2026-07-05', amount: 900000, isIncome: null },
    { name: 'Abatimento', date: '2026-07-06', amount: 800000, isIncome: 0 },
    { name: 'Transferência', date: '2026-07-07', amount: 700000, isIncome: 1, transfer: true },
    { name: 'Salário', date: '2026-07-24', amount: 200000, isIncome: 1 },
  ];
  assert.equal(nextIncomeSchedule(schedules).name, 'Salário');
  assert.equal(nextIncomeSchedule(schedules.slice(0, 3)), null);
  assert.equal(nextIncomeSchedule([{ name: 'Bônus', date: '2026-07-24', amount: 1, isIncome: true }]).name, 'Bônus');
});

test('nextIncomeSchedule: empate de valor → a mais próxima vence', () => {
  const schedules = [
    { name: 'Salário B', date: '2026-07-20', amount: 800000, isIncome: 1 },
    { name: 'Salário A', date: '2026-07-05', amount: 800000, isIncome: 1 },
  ];
  const r = nextIncomeSchedule(schedules);
  assert.equal(r.name, 'Salário A');
  assert.equal(r.date, '2026-07-05');
});

// ─── nextSalarySchedule / resolveSalaryCategoryIds ──────────────────────────
// Linha "Até o salário" da Agenda: o salário é a categoria configurada, não a
// maior receita.

const { nextSalarySchedule, resolveSalaryCategoryIds } = require('../actual/budget.js');

test('nextSalarySchedule: receita maior fora da categoria de salário não vira salário', () => {
  const r = nextSalarySchedule([
    { id: 'bonus', name: 'Bônus', date: '2026-10-08', amount: 2000000, categoryId: 'cat-bonus' },
    { id: 'sal', name: 'Salário', date: '2026-10-20', amount: 900000, categoryId: 'cat-sal' },
  ], new Set(['cat-sal']));
  assert.deepEqual(r, { id: 'sal', name: 'Salário', date: '2026-10-20', overdue: false });
});

test('nextSalarySchedule: dois salários no mês, vale o mais próximo; atrasado conta', () => {
  const ids = new Set(['cat-sal']);
  const schedules = [
    { id: 'sal', name: 'Salário', date: '2026-10-20', amount: 900000, categoryId: 'cat-sal' },
    { id: 'adi', name: 'Adiantamento', date: '2026-10-06', amount: 300000, categoryId: 'cat-sal', overdue: true },
  ];
  assert.deepEqual(nextSalarySchedule(schedules, ids),
    { id: 'adi', name: 'Adiantamento', date: '2026-10-06', overdue: true });
});

test('nextSalarySchedule: lançamento futuro vinculado preserva o id do agendamento', () => {
  const r = nextSalarySchedule([
    { id: 'tx1', kind: 'future-transaction', scheduleId: 'sal', name: 'Salário', date: '2026-10-20',
      amount: 900000, categoryId: 'cat-sal' },
  ], new Set(['cat-sal']));
  assert.equal(r.id, 'tx1');
  assert.equal(r.scheduleId, 'sal');
});

test('nextSalarySchedule: sem salário pendente, débito na categoria ou sem categoria → null', () => {
  const ids = new Set(['cat-sal']);
  assert.equal(nextSalarySchedule([], ids), null);
  assert.equal(nextSalarySchedule(null, ids), null);
  assert.equal(nextSalarySchedule([
    { id: 'estorno', name: 'Estorno', date: '2026-10-10', amount: -1000, categoryId: 'cat-sal' },
    { id: 'pix', name: 'Pix', date: '2026-10-11', amount: 5000, categoryId: null },
  ], ids), null);
  assert.equal(nextSalarySchedule([
    { id: 'sal', name: 'Salário', date: '2026-10-20', amount: 900000, categoryId: 'cat-sal' },
  ], new Set()), null, 'sem categoria configurada não há salário');
});

test('resolveSalaryCategoryIds: casa pelo ID depois de renomear e ignora referência órfã', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE categories (id TEXT, name TEXT, tombstone INTEGER);
      CREATE TABLE category_groups (id TEXT, name TEXT, tombstone INTEGER);
      INSERT INTO categories VALUES ('cat-sal', 'Salário Líquido (renomeada)', 0),
        ('cat-old', 'Salário Antigo', 1), ('cat-bonus', 'Bônus', 0);
    `);
    const ids = resolveSalaryCategoryIds(db, {
      recurringIncomeCategories: [
        { id: 'cat-sal', rotulo: 'Salário Líquido', tipo: 'categoria' },
        { id: 'cat-old', rotulo: 'Salário Antigo', tipo: 'categoria' },
      ],
    });
    assert.deepEqual([...ids], ['cat-sal']);
    assert.deepEqual([...resolveSalaryCategoryIds(db, { recurringIncomeCategories: ['Bônus'] })], ['cat-bonus']);
    assert.equal(resolveSalaryCategoryIds(db, { recurringIncomeCategories: [] }).size, 0);
  } finally {
    db.close();
  }
});

// ─── detectCashFlowPivots ────────────────────────────────────────────────────

test('detectCashFlowPivots: dívida acima do threshold dentro do horizonte', () => {
  const debt = { monthlyAmount: 200000, monthsUntilEnd: 6 };
  assert.equal(detectCashFlowPivots([debt], 100000, 12).length, 1);
});

test('detectCashFlowPivots: dívida além do horizonte → excluída', () => {
  const debt = { monthlyAmount: 200000, monthsUntilEnd: 13 };
  assert.equal(detectCashFlowPivots([debt], 100000, 12).length, 0);
});

test('detectCashFlowPivots: dívida abaixo do threshold → excluída', () => {
  const debt = { monthlyAmount: 50000, monthsUntilEnd: 6 };
  assert.equal(detectCashFlowPivots([debt], 100000, 12).length, 0);
});

test('detectCashFlowPivots: monthsUntilEnd=0 incluído (terminando agora)', () => {
  const debt = { monthlyAmount: 200000, monthsUntilEnd: 0 };
  assert.equal(detectCashFlowPivots([debt], 100000, 12).length, 1);
});

test('detectCashFlowPivots: monthsUntilEnd negativo → excluído', () => {
  const debt = { monthlyAmount: 200000, monthsUntilEnd: -1 };
  assert.equal(detectCashFlowPivots([debt], 100000, 12).length, 0);
});

test('detectCashFlowPivots: lista vazia → lista vazia', () => {
  assert.deepEqual(detectCashFlowPivots([], 100000, 12), []);
});

// ─── detectAchievements ──────────────────────────────────────────────────────

function makeBig4(overrides = {}) {
  return {
    fixed:       { ok: true, pct: 65, amount: 0, target: 70 },
    investment:  { ok: true, pct: 5,  amount: 0, target: 5  },
    savings:     { ok: true, pct: 5,  amount: 0, target: 5, rate: 20 },
    guiltFree:   { ok: true, pct: 18, amount: 0, target: 20 },
    overrunCount: 0,
    prevMonth:   '2026-04',
    ...overrides,
  };
}

test('detectAchievements: null → array vazio', () => {
  assert.deepEqual(detectAchievements(null), []);
});

// Veredito de pilar e taxa de poupança já saem no Executivo (linha de pilares,
// Poupança no topo): conquista que os repete é o mesmo fato duas vezes.
test('detectAchievements: pilares em dia e poupança alta não viram conquista', () => {
  const a = detectAchievements(makeBig4({ savings: { ok: true, pct: 5, amount: 0, target: 5, rate: 30 } }));
  assert.deepEqual(a.map(x => x.type), ['no_overrun']);
  const partial = detectAchievements(makeBig4({ fixed: { ok: false, pct: 80, amount: 0, target: 70 } }));
  assert.ok(!partial.some(x => x.type === 'goal_hit'));
});

test('detectAchievements: overrunCount=0 → no_overrun', () => {
  const a = detectAchievements(makeBig4({ overrunCount: 0 }));
  assert.ok(a.some(x => x.type === 'no_overrun'));
});

test('detectAchievements: overrunCount>0 → sem no_overrun', () => {
  const a = detectAchievements(makeBig4({ overrunCount: 3 }));
  assert.ok(!a.some(x => x.type === 'no_overrun'));
});

test('detectAchievements: reserveHealth.complete → reserve_complete', () => {
  const a = detectAchievements(makeBig4(), { complete: true, targetMonths: 6 });
  assert.ok(a.some(x => x.type === 'reserve_complete'));
});

test('detectAchievements: reserveHealth incompleta → sem reserve_complete', () => {
  const a = detectAchievements(makeBig4(), { complete: false, targetMonths: 6 });
  assert.ok(!a.some(x => x.type === 'reserve_complete'));
});

test('detectAchievements: aporte acima do máximo dos 12m → record_aporte', () => {
  const a = detectAchievements(makeBig4(), null, { current: 250000, prev: 180000, max: 200000 });
  assert.ok(a.some(x => x.type === 'record_aporte'));
  assert.ok(!a.some(x => x.type === 'aporte_up'), 'recorde engole aporte_up');
});

test('detectAchievements: aporte acima do anterior sem recorde → aporte_up', () => {
  const a = detectAchievements(makeBig4(), null, { current: 190000, prev: 180000, max: 200000 });
  assert.ok(a.some(x => x.type === 'aporte_up'));
  assert.ok(!a.some(x => x.type === 'record_aporte'));
});

test('detectAchievements: aporte abaixo do anterior → sem marcos de aporte', () => {
  const a = detectAchievements(makeBig4(), null, { current: 150000, prev: 180000, max: 200000 });
  assert.ok(!a.some(x => x.type === 'record_aporte' || x.type === 'aporte_up'));
});

test('detectAchievements: aporte líquido negativo (resgate) → sem marcos de aporte', () => {
  const a = detectAchievements(makeBig4(), null, { current: -50000, prev: 180000, max: 200000 });
  assert.ok(!a.some(x => x.type === 'record_aporte' || x.type === 'aporte_up'));
});

test('detectAchievements: sem série de aportes (retroativo) → sem marcos de aporte', () => {
  const a = detectAchievements(makeBig4(), null, null);
  assert.ok(!a.some(x => x.type === 'record_aporte' || x.type === 'aporte_up'));
});

test('detectAchievements: primeiro mês da série (prev/max null) → sem marcos de aporte', () => {
  const a = detectAchievements(makeBig4(), null, { current: 190000, prev: null, max: null });
  assert.ok(!a.some(x => x.type === 'record_aporte' || x.type === 'aporte_up'));
});

// ─── computeSavingsRate ──────────────────────────────────────────────────────
// Definição alinhada ao dashboard: aportes (Investimentos + Economias) / receita
// efetiva. Recebe o objeto de fetchMonthlySpendingReport().

test('computeSavingsRate: null → null', () => {
  assert.equal(computeSavingsRate(null), null);
});

test('computeSavingsRate: receita efetiva zero → null', () => {
  assert.equal(computeSavingsRate({
    income: { effective: 0 },
    investimento: { spent: 0 },
    reserva: { spent: 0 },
  }), null);
});

test('computeSavingsRate: caso base — aportes / receita efetiva', () => {
  // aportes = 100000 (invest) + 40000 (reserva) = 140000; receita efetiva 1000000 → 14%
  const report = {
    income: { effective: 1000000 },
    investimento: { spent: 100000 },
    reserva: { spent: 40000 },
  };
  assert.equal(computeSavingsRate(report), 14);
});

test('computeSavingsRate: sem aportes → 0%', () => {
  const report = {
    income: { effective: 1000000 },
    investimento: { spent: 0 },
    reserva: { spent: 0 },
  };
  assert.equal(computeSavingsRate(report), 0);
});

test('computeSavingsRate: só reserva contribui', () => {
  const report = {
    income: { effective: 500000 },
    investimento: { spent: 0 },
    reserva: { spent: 125000 },
  };
  assert.equal(computeSavingsRate(report), 25);
});

test('computeSavingsRate: campos ausentes tratados como zero', () => {
  // sem investimento/reserva, mas com receita → 0%
  assert.equal(computeSavingsRate({ income: { effective: 800000 } }), 0);
});

// ─── computeSavingsRateTarget ────────────────────────────────────────────────
// Meta = (aporte agendado de Investimentos + o da Reserva) / receita-base do
// mês. Fonte única — antes a fórmula estava escrita em actual/historico.js e
// (duas vezes) em daemon/pagedata.js, com risco de divergir entre Dashboard,
// Relatórios e o alvo do gráfico "Taxa de Poupança".

test('computeSavingsRateTarget: soma os dois compromissos agendados, em % da receita-base', () => {
  assert.equal(computeSavingsRateTarget({
    income: { effective: 2000000 },
    investimento: { budgeted: 30000 },
    reserva: { budgeted: 60000 },
  }), 5);
});

test('computeSavingsRateTarget: mês sem agendamento devolve 0, não um piso inventado', () => {
  assert.equal(computeSavingsRateTarget({
    income: { effective: 2000000 },
    investimento: { budgeted: 0 },
    reserva: { budgeted: 0 },
  }), 0);
});

test('computeSavingsRateTarget: sem receita-base não há % a afirmar', () => {
  assert.equal(computeSavingsRateTarget({ income: { effective: 0 }, investimento: { budgeted: 30000 } }), null);
  assert.equal(computeSavingsRateTarget(null), null);
});

// ─── flattenTransactions ─────────────────────────────────────────────────────

test('flattenTransactions: transações simples passam sem alteração', () => {
  const txns = [
    { id: '1', is_parent: false, amount: -100 },
    { id: '2', is_parent: false, amount: -200 },
  ];
  const result = flattenTransactions(txns);
  assert.equal(result.length, 2);
  assert.equal(result[0].id, '1');
});

test('flattenTransactions: parent substituído pelos filhos', () => {
  const txns = [{
    id: 'parent', is_parent: true, amount: -300,
    subtransactions: [
      { id: 'filho1', amount: -100 },
      { id: 'filho2', amount: -200 },
    ],
  }];
  const result = flattenTransactions(txns);
  assert.equal(result.length, 2);
  assert.ok(!result.some(t => t.id === 'parent'));
  assert.ok(result.some(t => t.id === 'filho1'));
  assert.ok(result.some(t => t.id === 'filho2'));
});

test('flattenTransactions: mix de parent e simples', () => {
  const txns = [
    { id: 'simples', is_parent: false, amount: -50 },
    { id: 'p', is_parent: true, amount: -200,
      subtransactions: [{ id: 'filho', amount: -200 }] },
  ];
  const result = flattenTransactions(txns);
  assert.equal(result.length, 2); // 'simples' + 'filho'
});

test('flattenTransactions: injeta accountName quando fornecido', () => {
  const txns = [{ id: '1', is_parent: false }];
  const result = flattenTransactions(txns, 'Conta B');
  assert.equal(result[0].accountName, 'Conta B');
});

test('flattenTransactions: filhos também recebem accountName', () => {
  const txns = [{
    id: 'p', is_parent: true,
    subtransactions: [{ id: 'c', amount: -100 }],
  }];
  const result = flattenTransactions(txns, 'Conta Corrente A');
  assert.equal(result[0].accountName, 'Conta Corrente A');
});

test('flattenTransactions: parent sem subtransactions → sem filhos', () => {
  const txns = [{ id: 'p', is_parent: true, subtransactions: [] }];
  const result = flattenTransactions(txns);
  assert.equal(result.length, 0);
});

// ─── clearBudgetCache ────────────────────────────────────────────────────────

test('clearBudgetCache: remove conteúdo e recria diretório vazio', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-test-'));
  const subDir = path.join(tmpDir, 'Budget-Example-abc');
  fs.mkdirSync(subDir);
  fs.writeFileSync(path.join(subDir, 'db.sqlite'), 'data');

  const origDataDir = config.actualBudget.dataDir;
  config.actualBudget.dataDir = tmpDir;
  try {
    clearBudgetCache();
    // diretório deve existir (recriado), mas vazio
    assert.ok(fs.existsSync(tmpDir), 'dataDir deve ser recriado');
    assert.equal(fs.readdirSync(tmpDir).length, 0, 'dataDir deve estar vazio após limpeza');
  } finally {
    config.actualBudget.dataDir = origDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('clearBudgetCache: seguro quando diretório não existe', () => {
  const tmpDir = path.join(os.tmpdir(), `actualplus-nonexistent-${Date.now()}`);
  const origDataDir = config.actualBudget.dataDir;
  config.actualBudget.dataDir = tmpDir;
  try {
    assert.doesNotThrow(() => clearBudgetCache());
    assert.ok(fs.existsSync(tmpDir), 'dataDir deve ser criado do zero');
    assert.equal(fs.readdirSync(tmpDir).length, 0);
  } finally {
    config.actualBudget.dataDir = origDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('clearBudgetCache: seguro de chamar duas vezes seguidas', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-test-'));
  const origDataDir = config.actualBudget.dataDir;
  config.actualBudget.dataDir = tmpDir;
  try {
    assert.doesNotThrow(() => { clearBudgetCache(); clearBudgetCache(); });
    assert.ok(fs.existsSync(tmpDir));
    assert.equal(fs.readdirSync(tmpDir).length, 0);
  } finally {
    config.actualBudget.dataDir = origDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ─── computeEffectiveIncome ───────────────────────────────────────────────────

test('computeEffectiveIncome: salário não creditado → usa orçado', () => {
  assert.equal(computeEffectiveIncome(1000000, 1), 1000000);
});

test('computeEffectiveIncome: recebeu mais que o orçado (bônus) → usa recebido', () => {
  assert.equal(computeEffectiveIncome(1000000, 1200000), 1200000);
});

test('computeEffectiveIncome: recebido igual ao orçado', () => {
  assert.equal(computeEffectiveIncome(1000000, 1000000), 1000000);
});

test('computeEffectiveIncome: sem orçamento, mas recebeu → usa recebido', () => {
  assert.equal(computeEffectiveIncome(0, 500000), 500000);
});

test('computeEffectiveIncome: sem orçamento e sem receita → zero', () => {
  assert.equal(computeEffectiveIncome(0, 0), 0);
});

test('computeEffectiveIncome: recebido já supera orçado mas ainda há receita agendada pendente → soma', () => {
  // bônus de 1.200.000 já recebido (> orçado 1.000.000) + 300.000 ainda agendado
  assert.equal(computeEffectiveIncome(1000000, 1200000, 300000), 1500000);
});

test('computeEffectiveIncome: agendado pendente não duplica o orçado (salário ainda não caiu)', () => {
  // recebido=0, mas o próprio salário aparece como agendado pendente == orçado
  assert.equal(computeEffectiveIncome(1000000, 0, 1000000), 1000000);
});

test('computeEffectiveIncome: scheduledIncome omitido é equivalente a zero (compat)', () => {
  assert.equal(computeEffectiveIncome(1000000, 1200000), 1200000);
});

// ─── sumScheduledIncome ───────────────────────────────────────────────────────

test('sumScheduledIncome: soma só os valores positivos (receita), ignora débitos', () => {
  const schedules = [{ amount: 500000, isIncome: 1 }, { amount: -30000, isIncome: 1 }, { amount: 250000, isIncome: 1 }];
  assert.equal(sumScheduledIncome(schedules), 750000);
});

test('sumScheduledIncome: crédito em categoria de DESPESA é reembolso, não receita', () => {
  // 🩺 Plano de Saúde Exemplo +R$ 600 em set/2026: crédito na categoria de despesa,
  // par do débito de R$ 1.800. Não pode entrar na receita agendada.
  const schedules = [
    { amount: 2000000, isIncome: 1 },   // Salário
    { amount: -180000, isIncome: 0 },   // Plano de saúde
    { amount: 60000, isIncome: 0 },     // reembolso do plano
  ];
  assert.equal(sumScheduledIncome(schedules), 2000000);
});

test('sumScheduledIncome: entrada sem categoria abate a despesa, não é receita agendada', () => {
  // Mesma regra de `classifyEntry` (Calendário e Fluxo): só categoria de receita
  // (isIncome 1/true) é receita; nulo, ausente ou 0 abate.
  const schedules = [
    { amount: 2000000, isIncome: 1 },
    { amount: 60000, isIncome: null },
    { amount: 70000 },
    { amount: 80000, isIncome: 0 },
    { amount: 90000, isIncome: true },
  ];
  assert.equal(sumScheduledIncome(schedules), 2090000);
});

test('sumScheduledIncome: transferência agendada nunca vira receita, mesmo com isIncome desconhecido', () => {
  // Resgate ou entrada de empréstimo na conta do orçamento: é caixa, não receita.
  // Sem o sinalizador, `isIncome: null` inflava a receita esperada e a base da
  // taxa de poupança.
  const schedules = [
    { amount: 900000, isIncome: 1 },
    { amount: 500000, isIncome: null, transfer: true },
    { amount: 250000, isIncome: 1 },
  ];
  assert.equal(sumScheduledIncome(schedules), 1150000);
});

test('sumScheduledIncome: lista vazia ou null → zero', () => {
  assert.equal(sumScheduledIncome([]), 0);
  assert.equal(sumScheduledIncome(null), 0);
});

// ─── DB fixture helpers ──────────────────────────────────────────────────────

function setupBudgetDb(extraSchema = '') {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-budget-test-'));
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  fs.mkdirSync(budgetDir);
  const dbPath = path.join(budgetDir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE transactions (
      id TEXT, amount INTEGER, date INTEGER, category TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER, transferred_id TEXT, acct TEXT,
      description TEXT
    );
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE categories (
      id TEXT, name TEXT, cat_group TEXT,
      tombstone INTEGER DEFAULT 0, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0
    );
    CREATE TABLE category_groups (
      id TEXT, name TEXT, is_income INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0
    );
    CREATE TABLE accounts (
      id TEXT, name TEXT, offbudget INTEGER DEFAULT 0,
      closed INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0
    );
    ${extraSchema}
  `);
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?)').run('acc1', 'Checking', 0, 0, 0);
  db.close();
  return { tmpDir, dbPath };
}

function openTestDb(tmpDir) {
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  return new Database(path.join(budgetDir, 'db.sqlite'));
}

function withBudgetTest(fn) {
  const { tmpDir } = setupBudgetDb();
  const origDataDir = config.actualBudget.dataDir;
  config.actualBudget.dataDir = tmpDir;

  delete require.cache[require.resolve('../actual/db.js')];
  delete require.cache[require.resolve('../actual/insights.js')];
  delete require.cache[require.resolve('../actual/index.js')];
  delete require.cache[require.resolve('../actual/budget.js')];

  const freshActual = require('../actual');

  try {
    return fn(freshActual, tmpDir);
  } finally {
    config.actualBudget.dataDir = origDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete require.cache[require.resolve('../actual/db.js')];
    delete require.cache[require.resolve('../actual/insights.js')];
    delete require.cache[require.resolve('../actual/index.js')];
    delete require.cache[require.resolve('../actual/budget.js')];
  }
}

// ─── computeFixedRatio ───────────────────────────────────────────────────────

test('computeFixedRatio: computes ratio from total fixed / effective income', () => {
  withBudgetTest(({ computeFixedRatio }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_income', 'Receitas', 1, 0, 0);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_fixed', 'Moradia', 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_salary', 'Salario', 'g_income', 0, 1, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_rent', 'Aluguel', 'g_fixed', 0, 0, 0);
    // 3 months: income 1M/month, fixed 450k/month
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_i1', 1000000, 20260315, 'c_salary', 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_f1', -450000, 20260310, 'c_rent', 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_i2', 1000000, 20260415, 'c_salary', 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_f2', -450000, 20260410, 'c_rent', 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_i3', 1000000, 20260515, 'c_salary', 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_f3', -450000, 20260510, 'c_rent', 0, null, null, 'acc1');
    db.close();

    config.actualBudget.fixedCategories = ['Moradia'];
    const result = computeFixedRatio(['Moradia'], 3, new Date(2026, 5, 1), 0.55);
    assert.ok(result !== null, 'should return a result');
    assert.equal(result.fixedMonthly, 450000);
    assert.equal(result.incomeMonthly, 1000000);
    assert.ok(result.ratio > 0.40 && result.ratio < 0.50);
    assert.equal(result.targetPct, 55);
  });
});

test('computeFixedRatio: warning when ratio exceeds target', () => {
  withBudgetTest(({ computeFixedRatio }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_income', 'Receitas', 1, 0, 0);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_fixed', 'Moradia', 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_salary', 'Salario', 'g_income', 0, 1, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_rent', 'Aluguel', 'g_fixed', 0, 0, 0);
    // fixed=560k, income=1M → ratio=0.56, target=0.50 → exceeds target
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_i', 1000000, 20260515, 'c_salary', 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_f', -560000, 20260510, 'c_rent', 0, null, null, 'acc1');
    db.close();

    config.actualBudget.fixedCategories = ['Moradia'];
    const result = computeFixedRatio(['Moradia'], 1, new Date(2026, 5, 1), 0.50);
    assert.ok(result.ratio > 0.50);
  });
});

test('computeFixedRatio: returns null when no fixed categories', () => {
  withBudgetTest(({ computeFixedRatio }) => {
    assert.equal(computeFixedRatio(null, 3, new Date(), 0.55), null);
    assert.equal(computeFixedRatio([], 3, new Date(), 0.55), null);
  });
});

test('computeFixedRatio: referência por ID não soma homônimo de outro grupo', () => {
  withBudgetTest(({ computeFixedRatio }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_income', 'Receitas', 1, 0, 0);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_fixos', 'Fixos', 0, 0, 0);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_outros', 'Outros', 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_salary', 'Salario', 'g_income', 0, 1, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_seg_fixos', 'Seguro', 'g_fixos', 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_seg_outros', 'Seguro', 'g_outros', 0, 0, 0);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_i', 1000000, 20260515, 'c_salary', 0, null, null, 'acc1');
    // O homônimo em Fixos custa 900 mil; o selecionado, 100 mil.
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_f_fixos', -900000, 20260510, 'c_seg_fixos', 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_f_outros', -100000, 20260511, 'c_seg_outros', 0, null, null, 'acc1');
    db.close();

    const result = computeFixedRatio(
      [{ id: 'c_seg_outros', tipo: 'categoria', name: 'Seguro' }],
      1, new Date(2026, 5, 1), 0.55,
    );
    assert.ok(result !== null);
    assert.equal(result.fixedMonthly, 100000, 'só a categoria selecionada entra na razão');
  });
});

test('computeFixedRatio: texto continua casando por nome, inclusive grupo', () => {
  withBudgetTest(({ computeFixedRatio }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_income', 'Receitas', 1, 0, 0);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_fixos', 'Fixos', 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_salary', 'Salario', 'g_income', 0, 1, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_rent', 'Aluguel', 'g_fixos', 0, 0, 0);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_i', 1000000, 20260515, 'c_salary', 0, null, null, 'acc1');
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_f', -450000, 20260510, 'c_rent', 0, null, null, 'acc1');
    db.close();

    assert.equal(computeFixedRatio(['Fixos'], 1, new Date(2026, 5, 1), 0.55).fixedMonthly, 450000);
  });
});

test('computeFixedRatio: returns null when income is zero', () => {
  withBudgetTest(({ computeFixedRatio }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_fixed', 'Moradia', 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_rent', 'Aluguel', 'g_fixed', 0, 0, 0);
    db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_f', -450000, 20260510, 'c_rent', 0, null, null, 'acc1');
    db.close();

    config.actualBudget.fixedCategories = ['Moradia'];
    assert.equal(computeFixedRatio(['Moradia'], 1, new Date(2026, 5, 1), 0.55), null);
  });
});

// ─── computeReserveHealth ────────────────────────────────────────────────────

test('computeReserveHealth: function exists and is async', () => {
  assert.equal(typeof computeReserveHealth, 'function');
  // Requires the SDK — can't test runtime without mocking
  assert.ok(true);
});

// ─── computeZoneScheduledDebits ──────────────────────────────────────────────

test('computeZoneScheduledDebits: bucketiza todos os débitos pendentes por zona', () => {
  withBudgetTest(({ computeZoneScheduledDebits }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_dividas', '💳 Dívidas', 0, 0, 0);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_lazer', '🎮 Lazer', 0, 0, 0);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_outro', '🔧 Outro', 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_divida', 'Renegociação', 'g_dividas', 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_lazer', 'Streaming', 'g_lazer', 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_outro', 'Sem zona', 'g_outro', 0, 0, 0);
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?)').run('acc_invest', 'Investimentos', 0, 0, 0);
    db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?)').run('acc_savings', 'Economias', 0, 0, 0);
    db.close();

    config.actualBudget.fixedCategories = ['💳 Dívidas'];
    config.actualBudget.guiltFreeCategories = ['🎮 Lazer'];
    config.actualBudget.investmentAccountName = 'Investimentos';
    config.actualBudget.savingsAccountName = 'Economias';

    const schedules = [
      { name: 'Reneg',            amount: -100000, categoryId: 'c_divida', account: null },
      { name: 'Netflix',          amount: -3000,    categoryId: 'c_lazer',  account: null },
      { name: 'Aporte Invest',    amount: -50000,   categoryId: 'c_outro',  account: 'acc_invest' },
      { name: 'Aporte Economias', amount: -20000,   categoryId: 'c_outro',  account: 'acc_savings' },
      { name: 'Sem zona',         amount: -1000,    categoryId: 'c_outro',  account: null },
      { name: 'Receita',          amount: 200000,   categoryId: 'c_divida', account: null },
    ];
    const totals = computeZoneScheduledDebits(schedules);
    assert.equal(totals.fixos, 100000);
    assert.equal(totals.guiltFree, 3000);
    assert.equal(totals.other, 1000);
    assert.equal(totals.investimento, 50000);
    assert.equal(totals.reserva, 20000);
  });
});

// As categorias de aporte vivem no grupo técnico Xfers e não estão em
// FIXED_CATEGORIES/GUILT_FREE_CATEGORIES, então o `_bucketizeRow` as joga em
// `other`: o agendamento de aporte apareceria como despesa operacional agendada.
test('computeZoneScheduledDebits: categoria de aporte manda sobre o balde padrão', () => {
  withBudgetTest(({ computeZoneScheduledDebits }, tmpDir) => {
    const db = openTestDb(tmpDir);
    db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_xfers', '🔄 Xfers', 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_inv', '📈 Investimentos', 'g_xfers', 0, 0, 0);
    db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_res', '🐷 Reserva', 'g_xfers', 0, 0, 0);
    db.close();

    config.actualBudget.fixedCategories = [];
    config.actualBudget.guiltFreeCategories = [];
    config.actualBudget.investmentCategoryName = '📈 Investimentos';
    config.actualBudget.savingsCategoryName = '🐷 Reserva';

    const totals = computeZoneScheduledDebits([
      { name: 'Investimento', amount: -30000, categoryId: 'c_inv', account: null },
      { name: 'Reserva',      amount: -60000, categoryId: 'c_res', account: null },
    ]);
    assert.equal(totals.investimento, 30000);
    assert.equal(totals.reserva, 60000);
    assert.equal(totals.other, 0, 'aporte não é despesa operacional agendada');
  });
});

test('computeZoneScheduledDebits: lista vazia → zeros', () => {
  withBudgetTest(({ computeZoneScheduledDebits }) => {
    const totals = computeZoneScheduledDebits([]);
    assert.deepEqual(totals, { fixos: 0, guiltFree: 0, other: 0, investimento: 0, reserva: 0 });
  });
});




// ─── detectAchievements expanded ─────────────────────────────────────────────

test('detectAchievements: all pillars ok + reserve complete', () => {
  const a = detectAchievements(makeBig4(), { complete: true, targetMonths: 6 });
  assert.ok(a.some(x => x.type === 'reserve_complete'));
  assert.ok(a.some(x => x.type === 'no_overrun'));
});

test('detectAchievements: reserva incompleta não vira conquista', () => {
  const a = detectAchievements(makeBig4(), { complete: false, targetMonths: 6 });
  assert.ok(!a.some(x => x.type === 'reserve_complete'));
});

test('detectAchievements: savings rate < 15% omits savings_high', () => {
  const a = detectAchievements(
    makeBig4({ savings: { ok: true, pct: 5, amount: 0, target: 5, rate: 10 } }),
    null
  );
  assert.ok(!a.some(x => x.type === 'savings_high'));
});

test('detectAchievements: overrunCount > 0 omits no_overrun', () => {
  const a = detectAchievements(makeBig4({ overrunCount: 1 }), null);
  assert.ok(!a.some(x => x.type === 'no_overrun'));
});

test('detectAchievements: reserveHealth null → no reserve_complete', () => {
  const a = detectAchievements(makeBig4(), null);
  assert.ok(!a.some(x => x.type === 'reserve_complete'));
});



// ─── fetchScheduleAccounts ────────────────────────────────────────────────────
// Nome vivo da conta de cada schedule ativo, chaveado pelo id. É o que a coluna
// Conta da agenda consome; a conta pode ser QUALQUER conta do orçamento, então o
// nome sai da tabela e a conta apagada resolve para null (não some a chave).

test('fetchScheduleAccounts: nome vivo; conta apagada e schedule tombstoned', () => {
  const { tmpDir, dbPath } = setupBudgetDb();
  const db = openTestDb(tmpDir);
  db.exec(`CREATE TABLE v_schedules (
    id TEXT, name TEXT, _amount INTEGER, completed INTEGER DEFAULT 0,
    next_date INTEGER, _date TEXT, _account TEXT, _payee TEXT,
    tombstone INTEGER DEFAULT 0, _actions TEXT,
      posts_transaction INTEGER DEFAULT 0, _conditions TEXT
  );`);
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?)').run('acc2', 'Cartão', 0, 0, 0);
  const ins = db.prepare('INSERT INTO v_schedules (id,name,_account,tombstone) VALUES (?,?,?,?)');
  ins.run('s1', 'Aluguel', 'acc1', 0);
  ins.run('s2', 'IPVA', 'acc2', 0);
  ins.run('s3', 'Órfão', 'gone', 0);       // conta apagada
  ins.run('s4', 'Morto', 'acc1', 1);       // tombstone: fora do mapa
  db.close();

  const origDirect = config.actualBudget.directDbPath;
  config.actualBudget.directDbPath = dbPath;
  const flush = () => {
    for (const m of ['../actual/db.js', '../actual/historico.js']) {
      delete require.cache[require.resolve(m)];
    }
  };
  flush();
  const { fetchScheduleAccounts } = require('../actual/historico.js');
  try {
    assert.deepEqual(fetchScheduleAccounts(), {
      s1: { name: 'Checking' },
      s2: { name: 'Cartão' },
      s3: { name: null },
    });
  } finally {
    config.actualBudget.directDbPath = origDirect;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    flush();
  }
});

test('folga: o payload leva o dia de hoje (asOf) para enquadrar a manchete no mês', () => {
  assert.equal(folgaDe(cashOf()).asOf, '2026-10-12');
});

test('folga: salário antecipado para a sexta chega deslocado da agenda e não é empurrado para segunda', () => {
  const { _occurrencesInWindow } = require('../actual/cash-events.js');
  // 25/07/2026 é sábado; a agenda com "antes do fim de semana" resolve 24/07.
  const row = { id: 'sal', next_date: 20260725,
    _date: JSON.stringify({ frequency: 'monthly', interval: 1, start: '2026-06-25', skipWeekend: true,
      weekendSolveMode: 'before', endMode: 'never' }) };
  const [occurrence] = _occurrencesInWindow(row, 20260710, 20260731);
  assert.equal(occurrence.next_date, 20260724);
  const cash = { ...cashOf({ salary: '2026-07-24' }), asOf: '2026-07-10', end: '2026-09-08' };
  const r = computeDailyBudgetTracking({ cash, essentials: { amount: 0, categories: 0 } }, new Date(2026, 6, 10, 12));
  assert.deepEqual([r.until, r.horizonEnd, r.salaryDate], ['2026-07-24', '2026-07-23', '2026-07-24']);
});

test('folga: resgate líquido da reserva não vira aporte zero', () => {
  // Meta R$ 500, resgate líquido R$ 500: faltam R$ 1.000 para a meta.
  const goals = dailyBudgetGoals({ reserva: { budgeted: 50000, budgetNet: -50000,
    contribution: 0, netFlow: -50000, spent: -50000 } });
  assert.equal(goals.savingsContributed, -50000);
  const r = folgaDe(cashOf({ salary: '2026-11-05' }), { goals });
  assert.equal(r.reserved, 100000);
});

// ─── Empréstimo em grupo técnico (Xfers): caixa, nunca receita ───────────────

test('computeFixedRatio: crédito em grupo técnico marcado como receita não infla o denominador', () => {
  withBudgetTest(({ computeFixedRatio }, tmpDir) => {
    const origPatterns = config.actualBudget.transferGroupPatterns;
    config.actualBudget.transferGroupPatterns = ['xfer'];
    try {
      const db = openTestDb(tmpDir);
      db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_income', 'Receitas', 1, 0, 0);
      db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_fixed', 'Moradia', 0, 0, 0);
      // Configuração inconsistente de propósito: Xfers marcado como receita.
      db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_xfer', '🔄 Xfers', 1, 0, 0);
      db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_salary', 'Salario', 'g_income', 0, 1, 0);
      db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_rent', 'Aluguel', 'g_fixed', 0, 0, 0);
      db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_loan', 'Empréstimo', 'g_xfer', 0, 1, 0);
      db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_salary', 1000000, 20260515, 'c_salary', 0, null, null, 'acc1');
      db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_rent', -450000, 20260510, 'c_rent', 0, null, null, 'acc1');
      // Empréstimo sem vínculo nativo: só o grupo técnico o identifica.
      db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_loan', 15000000, 20260511, 'c_loan', 0, null, null, 'acc1');
      db.close();

      const result = computeFixedRatio(['Moradia'], 1, new Date(2026, 5, 1), 0.55);
      assert.ok(result !== null);
      assert.equal(result.incomeMonthly, 1000000, 'só o salário é receita');
    } finally {
      config.actualBudget.transferGroupPatterns = origPatterns;
    }
  });
});

test('fetchIncomeBreakdown (SQL legado): grupo técnico com is_income=1 não aparece como receita', () => {
  withBudgetTest(({ fetchIncomeBreakdown }, tmpDir) => {
    const origPatterns = config.actualBudget.transferGroupPatterns;
    config.actualBudget.transferGroupPatterns = ['xfer'];
    try {
      const db = openTestDb(tmpDir);
      db.exec(`
        CREATE TABLE preferences (id TEXT, value TEXT);
        CREATE TABLE zero_budgets (category TEXT, month INTEGER, amount INTEGER);
        INSERT INTO preferences VALUES ('budgetType', 'envelope');
      `);
      db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_income', 'Receitas', 1, 0, 0);
      db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_xfer', '🔄 Xfers', 1, 0, 0);
      db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_salary', 'Salario', 'g_income', 0, 1, 0);
      db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_loan', 'Empréstimo', 'g_xfer', 0, 1, 0);
      db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_salary', 1000000, 20260815, 'c_salary', 0, null, null, 'acc1');
      db.prepare('INSERT INTO transactions (id, amount, date, category, tombstone, isParent, transferred_id, acct) VALUES (?,?,?,?,?,?,?,?)').run('tx_loan', 15000000, 20260816, 'c_loan', 0, null, null, 'acc1');
      db.close();

      const rows = fetchIncomeBreakdown('2026-08');
      assert.deepEqual(rows.map(r => r.name), ['Salario']);
      assert.equal(rows[0].received, 1000000);
    } finally {
      config.actualBudget.transferGroupPatterns = origPatterns;
    }
  });
});

test('fetchIncomeBreakdown (snapshot): grupo técnico marcado como receita fica fora', () => {
  const rows = fetchIncomeBreakdown('2026-08', {
    snapshot: {
      mode: 'tracking',
      available: true,
      groups: [
        { name: '🔄 Xfers', isIncome: true, categories: [{ name: 'Empréstimo', allocated: 0, received: 1500000 }] },
        { name: 'Receitas', isIncome: true, categories: [{ name: 'Salário', allocated: 1000000, received: 1000000 }] },
      ],
    },
  });
  assert.deepEqual(rows.map(r => r.name), ['Salário']);
});

test('buildDaySummary: categoria mesclada no grupo técnico não entra como entrada', () => {
  withBudgetTest(({ buildDaySummary }, tmpDir) => {
    const origPatterns = config.actualBudget.transferGroupPatterns;
    config.actualBudget.transferGroupPatterns = ['xfer'];
    try {
      const db = openTestDb(tmpDir);
      db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_income', 'Receitas', 1, 0, 0);
      db.prepare('INSERT INTO category_groups VALUES (?,?,?,?,?)').run('g_xfer', '🔄 Xfers', 0, 0, 0);
      db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_salary', 'Salario', 'g_income', 0, 1, 0);
      db.prepare('INSERT INTO categories VALUES (?,?,?,?,?,?)').run('c_loan', 'Empréstimo', 'g_xfer', 0, 0, 0);
      // Categoria antiga mesclada: o SDK entrega `old-loan`, a viva é `c_loan`.
      db.prepare('INSERT INTO category_mapping VALUES (?,?)').run('old-loan', 'c_loan');
      db.close();

      const summary = buildDaySummary([
        { amount: 1000000, category: 'c_salary', transfer_id: null },
        { amount: 1500000, category: 'old-loan', transfer_id: null },
        { amount: -50000, category: 'old-loan', transfer_id: null },
        { amount: 1500000, category: 'old-loan', transfer_id: 'tx-other' },
      ]);
      assert.equal(summary.totalIncome, 1000000, 'empréstimo é transferência, não entrada');
      assert.equal(summary.totalSpent, 0, 'devolução de empréstimo também não é despesa operacional');
      assert.equal(summary.txnCount, 1);
    } finally {
      config.actualBudget.transferGroupPatterns = origPatterns;
    }
  });
});
