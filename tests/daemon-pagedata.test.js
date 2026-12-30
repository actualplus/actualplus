'use strict';
const { writeParameters, baseParameters } = require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const ACTUAL_PATH = require.resolve('../actual');
const { buildAllocationSummary } = require('../actual/insights.js');
// Função pura: o mock usa a real, como faz com buildAllocationSummary — um stub
// aqui esconderia divergência entre o que a página monta e o que o caixa lê.
const { dailyBudgetGoals } = require('../actual/budget.js');
const { computeOneMonthAhead } = require('../actual/insights.js');
const debitSource = require('../actual/debito-sem-captura.js');

/** Compras de um ciclo de cartão a partir do total: uma compra já feita, nenhuma futura.
 * @param {number} total centavos positivos */
const cyclePurchases = total => ({ total, posted: { count: total ? 1 : 0, amount: total },
  future: { count: 0, amount: 0 }, credits: { count: 0, amount: 0 },
  futureCredits: { count: 0, amount: 0 },
  largest: total ? { name: 'Compra sintética', amount: total } : null });

/**
 * Injeta um mock no require cache de '../actual' antes de chamar fn, e
 * restaura o estado original depois (remove o cache, forçando o próximo
 * require a reavaliar o módulo real).
 * @param {Record<string, any>} mockExports
 * @param {(pagedata: any) => any} fn
 */
async function withMockActual(mockExports, fn) {
  // `fn` é async e pagedata.js faz require('../actual') tardio (por chamada,
  // não uma vez no topo) — o cache mockado precisa continuar no lugar até a
  // promise de `fn` resolver. Sem o `await` aqui, o `finally` restaura o
  // cache assim que `fn` bate no primeiro `await` interno, e chamadas
  // posteriores (ex.: um segundo require('../actual') depois de outro await)
  // acabam vendo o módulo real em vez do mock.
  const prev = require.cache[ACTUAL_PATH];
  require.cache[ACTUAL_PATH] = /** @type {any} */ ({ id: ACTUAL_PATH, filename: ACTUAL_PATH, loaded: true, exports: mockExports });
  delete require.cache[require.resolve('../daemon/pagedata.js')];
  try {
    return await fn(require('../daemon/pagedata.js'));
  } finally {
    if (prev) require.cache[ACTUAL_PATH] = prev;
    else delete require.cache[ACTUAL_PATH];
    delete require.cache[require.resolve('../daemon/pagedata.js')];
  }
}

/** Apaga o cache de perfis Open Finance (o documento do singleton
 * `financialProfileStore`) — isola cada teste que injeta/espera ausência de
 * dado automático, já que o store é um singleton compartilhado por todos os
 * testes deste arquivo (mesmo processo `node --test`). */
function _clearFinancialProfiles() {
  esquecerDocumentos('financial-profiles');
}

async function withMockLoadState(state, fn) {
  const utils = require('../lib/utils.js');
  const previous = utils.loadState;
  utils.loadState = () => state;
  try {
    return await fn();
  } finally {
    utils.loadState = previous;
  }
}

function baseMockActual(overrides = {}) {
  return {
    fetchAccountsReport: month => ({
      month,
      accounts: { onBudget: [], offBudget: [] },
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    }),
    fetchMonthlySpendingReport: () => ({
      income: { budgeted: 500000, received: 500000, effective: 500000 },
      fixos: { budgeted: 100000, spent: 100000 },
      guiltFree: { budgeted: 50000, spent: 50000 },
      other: { budgeted: 0, spent: 0 },
      hiddenExpenses: 0,
      unplanned: { uncategorized: { total: 0 } },
      investimento: { budgeted: 0, spent: 0, contribution: 0, netFlow: 0 },
      reserva: { budgeted: 0, spent: 0, contribution: 0, netFlow: 0 },
      accounts: { onBudget: [], offBudget: [] },
    }),
    buildAllocationSummary,
    fetchManualDebtFreshness: () => [],
    fetchDebtSection: () => ({ cards: [], unlinked: [] }),
    // _buildMesData ainda consome o forecast; fixture vazia por padrão.
    fetchBudgetForecastData: () => ({ fcMonths: [], expCats: [], investSavCats: [], catData: {} }),
    fetchAllocSplit: () => null,
    fetchProjecaoCaixa: () => [],
    fetchTodaySchedules: async () => [],
    fetchOverdueSchedules: async () => [],
    fetchPendingMonthSchedules: () => [],
    sumScheduledIncome: schedules => (schedules || []).reduce((s, x) => s + (x.amount > 0 ? x.amount : 0), 0),
    fetchBalancesSplit: async () => ({ onBudget: {}, offBudget: {} }),
    fetchCardCyclePurchases: () => cyclePurchases(0),
    fetchDailyBudgetTracking: () => ({
      mode: 'tracking', perDay: 12345, available: 370000, reserved: 0, daysRemaining: 30,
      until: '2026-07-01', untilSalary: true, salaryOverdue: false, partial: false,
      components: { bankBalance: 400000, commitments: 30000, bills: 0, aportes: 0, essentials: 0, margin: null,
        creditLimit: 0, undatedCards: 0 },
    }),
    computeZoneScheduledDebits: () => ({ fixos: 0, guiltFree: 0, other: 0, investimento: 0, reserva: 0 }),
    dailyBudgetGoals,
    fetchSalaryCategoryIds: () => new Set(['cat-sal']),
    nextSalarySchedule: require('../actual/budget.js').nextSalarySchedule,
    fetchContributionCategoryIds: () => new Set(),
    ...overrides,
  };
}

test('_buildUncategorizedReview usa somente contas configuradas on-budget BRL', async () => {
  const config = require('../config/config.js');
  const previous = config.actualBudget.accounts;
  config.actualBudget.accounts = [
    { id: 'brl', name: 'Conta BRL' },
    { id: 'usd', name: 'Cartão USD' },
    { id: 'off', name: 'Investimentos' },
  ];
  let receivedAccounts;
  try {
    await withMockActual({
      getOnBudgetAccountIds: async () => new Set(['brl', 'usd']),
      filterOnBudgetAccounts: (accounts, ids) => accounts.filter(account => ids.has(account.id)),
      fetchEditLockCodes: ids => new Map(ids.map(id => [id, null])),
      fetchCurrentMonthUncategorized: async accounts => {
        receivedAccounts = accounts;
        return [{
          id: 't1', account: 'Conta BRL', date: '2026-07-29',
          amount: -1500, notes: '', payee: 'Padaria',
        }];
      },
      fetchCategoryCatalog: async () => [],
    }, async ({ _buildUncategorizedReview }) => {
      const result = await _buildUncategorizedReview();
      assert.deepEqual(receivedAccounts.map(account => account.id), ['brl']);
      assert.equal(result.transactions[0].accountName, 'Conta BRL');
      assert.equal(result.transactions[0].currency, 'BRL');
    });
  } finally {
    config.actualBudget.accounts = previous;
  }
});

test('_buildUncategorizedReview consulta os bloqueios de edição em lote, uma vez por revisão', async () => {
  const config = require('../config/config.js');
  const previous = config.actualBudget.accounts;
  config.actualBudget.accounts = [{ id: 'brl', name: 'Conta BRL' }];
  /** @type {string[][]} */
  const calls = [];
  try {
    await withMockActual({
      getOnBudgetAccountIds: async () => new Set(['brl']),
      filterOnBudgetAccounts: (accounts, ids) => accounts.filter(account => ids.has(account.id)),
      fetchEditLockCodes: ids => {
        calls.push(ids);
        return new Map(ids.map(id => [id, id === 'bloqueada' ? 'split' : null]));
      },
      fetchCurrentMonthUncategorized: async () => [{ id: 'livre', account: 'Conta BRL', date: '2026-07-29', amount: -1000 },
        { id: 'bloqueada', account: 'Conta BRL', date: '2026-07-29', amount: -2000 }],
      fetchCategoryCatalog: async () => [],
    }, async ({ _buildUncategorizedReview }) => {
      const result = await _buildUncategorizedReview();
      assert.deepEqual(result.transactions.map(transaction => transaction.id), ['livre']);
    });
    assert.deepEqual(calls, [['livre', 'bloqueada']], 'um lote para todos os candidatos');
  } finally {
    config.actualBudget.accounts = previous;
  }
});

test('_buildPayeeReview usa somente contas configuradas on-budget BRL', async () => {
  const config = require('../config/config.js');
  const previous = config.actualBudget.accounts;
  config.actualBudget.accounts = [
    { id: 'brl', name: 'Conta BRL' },
    { id: 'usd', name: 'Cartão USD' },
    { id: 'off', name: 'Investimentos' },
  ];
  let receivedAccounts;
  try {
    await withMockActual({
      getOnBudgetAccountIds: async () => new Set(['brl', 'usd']),
      filterOnBudgetAccounts: (accounts, ids) => accounts.filter(account => ids.has(account.id)),
      fetchEditLockCodes: ids => new Map(ids.map(id => [id, null])),
      extractPayeeCandidates: accounts => {
        receivedAccounts = accounts;
        return [{
          id: 'p1', account: 'Conta BRL', date: '2026-07-29',
          amount: -2000, notes: 'PADARIA SAO JORGE',
        }];
      },
    }, async ({ _buildPayeeReview }) => {
      const result = await _buildPayeeReview();
      assert.deepEqual(receivedAccounts.map(account => account.id), ['brl']);
      assert.equal(result.transactions[0].accountName, 'Conta BRL');
      assert.equal(result.transactions[0].currency, 'BRL');
    });
  } finally {
    config.actualBudget.accounts = previous;
  }
});

/** Relógio que devolve instantes diferentes a cada `new Date()` sem argumentos. */
function relogioEmSequencia(times) {
  const RealDate = global.Date;
  let leituras = 0;
  /** @type {any} */
  const FakeDate = function (...args) {
    if (!new.target) return RealDate();
    if (args.length === 0) {
      const at = times[Math.min(leituras, times.length - 1)];
      leituras++;
      return Reflect.construct(RealDate, [at.getTime()]);
    }
    return Reflect.construct(RealDate, args);
  };
  FakeDate.now = () => RealDate.now();
  FakeDate.parse = value => RealDate.parse(value);
  FakeDate.UTC = (...args) => Reflect.apply(RealDate.UTC, RealDate, args);
  global.Date = FakeDate;
  return {
    leituras: () => leituras,
    restore: () => { global.Date = RealDate; },
  };
}

test('_buildDashboardData: mês e dia saem da mesma leitura do relógio', async () => {
  const relogio = relogioEmSequencia([
    new Date(2026, 6, 31, 23, 59, 59),
    new Date(2026, 7, 1, 0, 0, 1),
  ]);
  try {
    await withMockActual({
      fetchMonthlyProjection: month => ({
        month,
        forecast: { income: 0, expense: 0, technical: 0, net: 0 },
      }),
      fetchMonthKnownEvents: () => [],
      fetchContributionCategoryIds: () => new Set(),
    }, async ({ _buildDashboardData }) => {
      const result = await _buildDashboardData('2099-01');
      assert.equal(result.currentMonth, '2026-07');
      assert.equal(result.today, '2026-07-31');
      assert.equal(result.today.slice(0, 7), result.currentMonth,
        'o par mês/data precisa ser coerente na virada do mês');
      assert.equal(relogio.leituras(), 1, 'uma única leitura do relógio');
    });
  } finally {
    relogio.restore();
  }
});

test('_buildDashboardData: payload leva só os campos que o Dashboard consome', async () => {
  await withMockActual(baseMockActual(), async ({ _buildDashboardData, _currentMonth }) => {
    const result = await _buildDashboardData(_currentMonth());
    assert.deepEqual(Object.keys(result).sort(), [
      'agendaIncomplete', 'allocation', 'budgetSemantics', 'currentMonth', 'dailyBudget',
      'isCurrentMonth', 'overdueSchedules', 'salary', 'today', 'todaySchedules', 'upcoming',
    ].sort());
  });
});

test('_buildDashboardData: relatório mensal sem contas e sem detalhamento; payload só com alocação', async () => {
  let capturedOptions;
  const base = baseMockActual();
  const mock = baseMockActual({
    fetchMonthlySpendingReport: (month, db, scheduledIncome, options) => {
      capturedOptions = options;
      return base.fetchMonthlySpendingReport();
    },
  });
  await withMockActual(mock, async ({ _buildDashboardData, _currentMonth }) => {
    const result = await _buildDashboardData(_currentMonth());
    assert.equal(capturedOptions.includeTransactions, false, 'desliga o detalhamento de transações');
    assert.equal(capturedOptions.includeAccounts, false, 'desliga o dossiê de contas');
    assert.equal(Object.hasOwn(result, 'spending'), false, 'não devolve o relatório mensal inteiro');
    assert.ok(result.allocation, 'devolve a alocação');
    assert.equal(Object.hasOwn(result, 'budgetSemantics'), true, 'preserva a semântica orçamentária');
  });
});

test('_buildDashboardData: mês corrente inclui dailyBudget com o shape da folga até o salário', async () => {
  await withMockActual(baseMockActual(), async ({ _buildDashboardData, _currentMonth }) => {
    const result = await _buildDashboardData(_currentMonth());
    assert.ok(result.dailyBudget, 'dailyBudget não deveria ser null no mês corrente');
    assert.equal(result.dailyBudget.perDay, 12345);
    assert.equal(result.dailyBudget.daysRemaining, 30);
    assert.ok('components' in result.dailyBudget);
    assert.equal(result.dailyBudget.until, '2026-07-01');
  });
});

test('_buildDashboardData: sem leitura da folga a manchete some — não há regra de reserva', async () => {
  await withMockActual(baseMockActual({
    fetchDailyBudgetTracking: () => { throw new Error('posição boom'); },
  }), async ({ _buildDashboardData, _currentMonth }) => {
    const result = await _buildDashboardData(_currentMonth());
    assert.equal(result.dailyBudget, null);
    assert.ok(result.allocation, 'o resto do payload continua de pé');
  });
});

test('_buildDashboardData: orçamento diário recebe o compromisso agendado e o já aportado', async () => {
  // A meta NÃO vem de config: vem de `investimento.budgeted`/`reserva.budgeted`
  // do relatório do mês, que é o aporte agendado — a mesma fonte do alvo dos
  // pilares no Plano. Os ids de categoria viajam junto para o caixa diário
  // conseguir separar o agendamento de aporte da despesa agendada comum.
  let capturedGoals;
  const spending = {
    income: { budgeted: 500000, received: 500000, effective: 500000 },
    fixos: { budgeted: 0, spent: 0 },
    guiltFree: { budgeted: 0, spent: 0 },
    other: { budgeted: 0, spent: 0 },
    hiddenExpenses: 0,
    unplanned: { uncategorized: { total: 0 } },
    investimento: { budgeted: 50000, spent: 20000, contribution: 20000, netFlow: 20000 },
    reserva: { budgeted: 30000, spent: 10000, contribution: 10000, netFlow: 10000 },
    aporteCategoryIds: { investment: 'cat-inv', savings: 'cat-res' },
    accounts: { onBudget: [], offBudget: [] },
  };
  await withMockActual(baseMockActual({
    fetchMonthlySpendingReport: () => spending,
    fetchDailyBudgetTracking: goals => {
      capturedGoals = goals;
      return { mode: 'tracking', perDay: 1000, available: 10000, reserved: 50000, daysRemaining: 30, components: {} };
    },
  }), async ({ _buildDashboardData, _currentMonth }) => {
    await _buildDashboardData(_currentMonth());
  });
  assert.deepEqual(capturedGoals, {
    investmentGoal: 50000,
    savingsGoal: 30000,
    investmentContributed: 20000,
    savingsContributed: 10000,
    investmentPayroll: 0,
    investmentPayrollForecast: 0,
    aporteCategoryIds: { investment: 'cat-inv', savings: 'cat-res' },
  });
});

test('_buildDashboardData: mês encerrado anexa saldo baseado na receita recebida', async () => {
  const spending = {
    income: { budgeted: 1200000, received: 600000, effective: 1200000 },
    fixos: { budgeted: 500000, spent: 500000 },
    guiltFree: { budgeted: 200000, spent: 200000 },
    other: { budgeted: 0, spent: 0 },
    hiddenExpenses: 0,
    unplanned: { uncategorized: { total: 0 } },
    investimento: { budgeted: 0, spent: 0, contribution: 0, netFlow: 0 },
    reserva: { budgeted: 0, spent: 0, contribution: 0, netFlow: 0 },
    accounts: { onBudget: [], offBudget: [] },
  };
  await withMockActual(baseMockActual({
    fetchMonthlySpendingReport: () => spending,
  }), async ({ _buildDashboardData }) => {
    const result = await _buildDashboardData('2020-01');
    assert.deepEqual(result.allocation, {
      mode: 'closed',
      incomeBasis: 600000,
      extraordinaryIncome: 0,
      expenses: {
        fixos: 500000,
        guiltFree: 200000,
        categorizedOther: 0,
        hidden: 0,
        uncategorized: 0,
        other: 0,
        total: 700000,
      },
      contributions: { investment: 0, savings: 0, total: 0 },
      monthResult: {
        income: 600000, expense: 700000, result: -100000, savings: 0, cash: -100000, aportes: 0, previdenciaExtraordinaria: 0,
        consignadoPrincipal: 0, consignadoSemComposicao: 0, payroll: null, savingsRate: null, savingsRateBase: null,
        payslipInResult: false,
      },
      netFlows: { investment: 0, savings: 0 },
      // Parcelas assinadas: a decomposição que o Plano desenha e o Dashboard
      // imprime. `contributions` zera a retirada porque esta barra não tem eixo
      // de sinal; o valor impresso vem de `parcels`, igual nas duas telas.
      parcels: { fixed: 500000, guiltFree: 200000, other: 0, investment: 0, savings: 0 },
      withdrawals: { investment: 0, savings: 0, total: 0 },
      signedUses: 700000,
      consignadoPrincipal: 0, consignadoSemComposicao: 0,
      unallocated: -100000,
      unallocatedFromIncome: -100000,
      deficit: 100000,
      realizedUses: 700000,
      remainingByZone: { fixos: 0, guiltFree: 0, other: 0, investimento: 0, reserva: 0 },
      remainingUses: 0,
      result: -100000,
      balance: -100000,
    });
    assert.ok(!Object.hasOwn(result, 'allocSplit'), 'payload não deve expor o caminho parcial allocSplit');
  });
});

test('_buildDashboardData: usa 15 dias e não duplica em upcoming um schedule pago mostrado em hoje', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 6, 15, 10, 0, 0) });
  t.after(() => t.mock.timers.reset());
  let capturedDays = null;
  const today = require('../lib/utils.js').todayStr();
  await withMockActual(
    baseMockActual({
      fetchProjecaoCaixa: days => {
        capturedDays = days;
        return [
          { id: 'paid-today', date: '2026-07-20', name: 'Pago hoje', amount: -1000, cumulative: -1000 },
          { id: 'future-only', date: '2026-07-31', name: 'Futuro', amount: -2000, cumulative: -3000 },
          { id: null, date: today, name: 'Fallback hoje', amount: -3000, cumulative: -6000 },
        ];
      },
      fetchTodaySchedules: async () => ([
        { id: 'paid-today', name: 'Pago hoje', date: today, amount: -1000, paid: true },
      ]),
      fetchOverdueSchedules: async () => [],
    }),
    async ({ _buildDashboardData, _currentMonth }) => {
      const result = await _buildDashboardData(_currentMonth());
      assert.equal(capturedDays, 15);
      assert.deepEqual(result.todaySchedules.map(s => [s.name, s.status]), [['Pago hoje', 'paid']]);
      assert.deepEqual(result.upcoming.map(s => s.id), ['future-only']);
    },
  );
});

test('_buildDashboardData: não completa Próximos com o mês seguinte quando a semana vira o mês', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 6, 30, 10, 0, 0) });
  t.after(() => t.mock.timers.reset());
  let readNextMonth = false;
  await withMockActual(
    baseMockActual({
      fetchTodaySchedules: async () => [],
      fetchOverdueSchedules: async () => [],
      fetchPendingMonthSchedules: () => ([
        { id: 'jul', name: 'Luz', date: '2026-07-31', amount: -1000, overdue: false },
        { id: 'dupe', name: 'Duplicado', date: '2026-08-01', amount: -1500, overdue: false },
      ]),
      fetchMonthKnownEvents: () => {
        readNextMonth = true;
        return [
          { id: 'aug-1', kind: 'schedule', name: 'Aluguel', date: '2026-08-01', amount: -2000,
            accountName: 'Conta B', category: '🏠 Aluguel', group: '🏠 Moradia', transfer: false },
        ];
      },
      fetchScheduleCategories: () => ({}),
      fetchScheduleAccounts: () => ({}),
    }),
    async ({ _buildDashboardData }) => {
      const result = await _buildDashboardData('2026-07');
      assert.equal(readNextMonth, false, 'não lê o mês seguinte para o card Agendamentos');
      assert.deepEqual(result.upcoming.map(row => [row.id, row.date]), [
        ['jul', '2026-07-31'],
      ], 'Próximos para no último dia do mês corrente, inclusive');
    },
  );
});

test('_buildDashboardData: não lê o mês seguinte quando a semana termina no mês', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 6, 15, 10, 0, 0) });
  t.after(() => t.mock.timers.reset());
  let readNextMonth = false;
  await withMockActual(
    baseMockActual({
      fetchTodaySchedules: async () => [],
      fetchOverdueSchedules: async () => [],
      fetchPendingMonthSchedules: () => ([
        { id: 'jul', name: 'Luz', date: '2026-07-31', amount: -1000, overdue: false },
      ]),
      fetchMonthKnownEvents: () => { readNextMonth = true; return []; },
      fetchScheduleCategories: () => ({}),
      fetchScheduleAccounts: () => ({}),
    }),
    async ({ _buildDashboardData }) => {
      const result = await _buildDashboardData('2026-07');
      assert.equal(readNextMonth, false);
      assert.deepEqual(result.upcoming.map(row => row.id), ['jul']);
    },
  );
});

test('_buildDashboardData: preserva occurrenceId distinto em atrasados do mesmo schedule', async () => {
  await withMockActual(
    baseMockActual({
      fetchTodaySchedules: async () => [],
      fetchOverdueSchedules: async () => ([
        {
          id: 'sched_recorrente', occurrenceId: 'sched_recorrente@2026-07-15',
          name: 'Plano de Saúde Exemplo - Beneficiário Exemplo', dueDate: '2026-07-15', amount: 60000, daysLate: 37,
        },
        {
          id: 'sched_recorrente', occurrenceId: 'sched_recorrente@2026-08-15',
          name: 'Plano de Saúde Exemplo - Beneficiário Exemplo', dueDate: '2026-08-15', amount: 60000, daysLate: 6,
        },
      ]),
    }),
    async ({ _buildDashboardData, _currentMonth }) => {
      const result = await _buildDashboardData(_currentMonth());
      assert.deepEqual(result.overdueSchedules.map(s => s.occurrenceId), [
        'sched_recorrente@2026-07-15',
        'sched_recorrente@2026-08-15',
      ]);
    },
  );
});

test('_buildDashboardData: hoje/atrasados ganham category do schedule; do grupo Xfers, só o aporte', async () => {
  const today = require('../lib/utils.js').todayStr();
  await withMockActual(
    baseMockActual({
      fetchTodaySchedules: async () => ([
        { id: 'sched_aluguel', name: 'Aluguel', date: today, amount: -180000 },
        { id: 'sched_aporte', name: 'Aporte', date: today, amount: -30000 },
        { id: 'sched_capital', name: 'Parcela', date: today, amount: -50000 },
      ]),
      fetchOverdueSchedules: async () => ([
        { id: 'sched_ipva', occurrenceId: 'sched_ipva@2026-08-01', name: 'IPVA', dueDate: '2026-08-01', amount: -42000, daysLate: 2 },
      ]),
      fetchScheduleCategories: () => ({
        sched_aluguel: { category: '🏠 Aluguel', group: '🏠 Moradia' },
        sched_aporte: { category: '📈 Investimentos', catId: 'c-inv', group: '🔄 Xfers' },
        sched_capital: { category: '📥 Empréstimos', group: '🔄 Xfers' },
        sched_ipva: { category: '🚗 IPVA', group: '🚗 Transporte' },
      }),
      fetchContributionCategoryIds: () => new Set(['c-inv']),
    }),
    async ({ _buildDashboardData, _currentMonth }) => {
      const result = await _buildDashboardData(_currentMonth());
      assert.deepEqual(result.todaySchedules.map(s => [s.id, s.name, s.category]), [
        ['sched_aluguel', 'Aluguel', '🏠 Aluguel'],
        ['sched_aporte', 'Aporte', '📈 Investimentos'],
        ['sched_capital', 'Parcela', null],
      ]);
      assert.deepEqual(result.overdueSchedules.map(s => [s.id, s.category]), [
        ['sched_ipva', '🚗 IPVA'],
      ]);
    },
  );
});

test('_buildDashboardData: agenda carrega accountName/accountType por schedule', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 6, 15, 10, 0, 0) });
  t.after(() => t.mock.timers.reset());
  const today = require('../lib/utils.js').todayStr();
  const config = require('../config/config.js');
  const prevCC = config.actualBudget.creditCardAccounts;
  config.actualBudget.creditCardAccounts = ['Cartão Ouro'];
  try {
    await withMockActual(
      baseMockActual({
        fetchTodaySchedules: async () => ([
          { id: 'sched_aluguel', name: 'Aluguel', date: today, amount: -180000 },
        ]),
        fetchOverdueSchedules: async () => ([
          { id: 'sched_ipva', occurrenceId: 'sched_ipva@2026-07-10', name: 'IPVA', dueDate: '2026-07-10', amount: -42000, daysLate: 5 },
        ]),
        fetchPendingMonthSchedules: () => ([
          { id: 'sched_luz', name: 'Luz', date: '2026-07-20', amount: -12000 },
        ]),
        fetchScheduleCategories: () => ({}),
        fetchScheduleAccounts: () => ({
          sched_aluguel: { name: 'Conta B' },
          sched_ipva:    { name: 'Cartão Ouro' },
          sched_luz:     { name: null },
        }),
      }),
      async ({ _buildDashboardData, _currentMonth }) => {
        const result = await _buildDashboardData(_currentMonth());
        const byId = id => [
          ...result.todaySchedules, ...result.overdueSchedules, ...result.upcoming,
        ].find(s => s.id === id);
        assert.equal(byId('sched_aluguel').accountName, 'Conta B');
        assert.equal(byId('sched_aluguel').accountType, 'checking');
        assert.equal(byId('sched_ipva').accountName, 'Cartão Ouro');
        assert.equal(byId('sched_ipva').accountType, 'creditCard');
        // Conta ausente (schedule apagado do orçamento) vira null, não "Conta".
        assert.equal(byId('sched_luz').accountName, null);
        assert.equal(byId('sched_luz').accountType, null);
      },
    );
  } finally {
    config.actualBudget.creditCardAccounts = prevCC;
  }
});

// Os pendentes do mês trazem o atrasado para hoje (a folga precisa dele); a
// Agenda já o mostra em "Atrasados" e não pode repeti-lo em "Próximos".
test('_buildDashboardData: atrasado dos pendentes do mês não se repete em Próximos', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 6, 15, 10, 0, 0) });
  t.after(() => t.mock.timers.reset());
  const today = require('../lib/utils.js').todayStr();
  await withMockActual(
    baseMockActual({
      fetchTodaySchedules: async () => [],
      fetchOverdueSchedules: async () => ([
        { id: 'sched_cond', occurrenceId: 'sched_cond@2026-07-10', name: 'Condomínio', dueDate: '2026-07-10', amount: -88132, daysLate: 5 },
      ]),
      fetchPendingMonthSchedules: () => ([
        { id: 'sched_cond', name: 'Condomínio', date: today, amount: -88132, overdue: true },
        { id: 'sched_luz', name: 'Luz', date: '2026-07-20', amount: -12000, overdue: false },
      ]),
      fetchScheduleCategories: () => ({}),
      fetchScheduleAccounts: () => ({}),
    }),
    async ({ _buildDashboardData, _currentMonth }) => {
      const result = await _buildDashboardData(_currentMonth());
      assert.deepEqual(result.overdueSchedules.map(s => s.id), ['sched_cond']);
      assert.deepEqual(result.upcoming.map(s => s.id), ['sched_luz']);
    },
  );
});

test('_buildDashboardData: falha em fetchScheduleAccounts não derruba a agenda', async () => {
  const today = require('../lib/utils.js').todayStr();
  await withMockActual(
    baseMockActual({
      fetchTodaySchedules: async () => ([
        { id: 'sched_aluguel', name: 'Aluguel', date: today, amount: -180000 },
      ]),
      fetchOverdueSchedules: async () => [],
      fetchScheduleCategories: () => ({}),
      fetchScheduleAccounts: () => { throw new Error('db indisponível'); },
    }),
    async ({ _buildDashboardData, _currentMonth }) => {
      const result = await _buildDashboardData(_currentMonth());
      assert.equal(result.todaySchedules[0].accountName, null);
    },
  );
});

test('_buildDashboardData: falha num bucket da agenda vira estado explícito no payload', async () => {
  await withMockActual(
    baseMockActual({
      fetchTodaySchedules: async () => { throw new Error('agenda indisponível'); },
    }),
    async ({ _buildDashboardData, _currentMonth }) => {
      const result = await _buildDashboardData(_currentMonth());
      assert.equal(result.agendaIncomplete, true,
        'lista vazia não pode se passar por agenda sem compromissos');
      assert.deepEqual(result.todaySchedules, []);
      assert.deepEqual(result.upcoming, []);
    },
  );
});

test('_buildDashboardData: agenda completa não marca indisponibilidade', async () => {
  await withMockActual(
    baseMockActual({
      fetchTodaySchedules: async () => ([
        { id: 'sched_aluguel', name: 'Aluguel', date: require('../lib/utils.js').todayStr(), amount: -180000 },
      ]),
    }),
    async ({ _buildDashboardData, _currentMonth }) => {
      const result = await _buildDashboardData(_currentMonth());
      assert.equal(result.agendaIncomplete, false);
      assert.equal(result.todaySchedules[0].name, 'Aluguel');
    },
  );
});

test('_buildDashboardData: falha em fetchScheduleCategories não derruba a agenda', async () => {
  const today = require('../lib/utils.js').todayStr();
  await withMockActual(
    baseMockActual({
      fetchTodaySchedules: async () => ([
        { id: 'sched_aluguel', name: 'Aluguel', date: today, amount: -180000 },
      ]),
      fetchOverdueSchedules: async () => [],
      fetchScheduleCategories: () => { throw new Error('db indisponível'); },
    }),
    async ({ _buildDashboardData, _currentMonth }) => {
      const result = await _buildDashboardData(_currentMonth());
      assert.deepEqual(result.todaySchedules.map(s => [s.name, s.category]), [['Aluguel', null]]);
    },
  );
});

test('_buildDashboardData: upcoming mostra o aporte e suprime o resto do grupo Xfers', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 6, 15, 10, 0, 0) });
  t.after(() => t.mock.timers.reset());
  await withMockActual(
    baseMockActual({
      fetchProjecaoCaixa: () => ([
        { id: 's1', date: '2026-07-20', name: 'Aluguel', amount: -180000, category: '🏠 Aluguel', group: '🏠 Moradia' },
        { id: 's2', date: '2026-07-31', name: 'Aporte', amount: -30000, catId: 'c-inv', category: '📈 Investimentos', group: '🔄 Xfers' },
        { id: 's3', date: '2026-07-31', name: 'Parcela', amount: -50000, category: '📥 Empréstimos', group: '🔄 Xfers' },
      ]),
      fetchTodaySchedules: async () => [],
      fetchOverdueSchedules: async () => [],
      fetchContributionCategoryIds: () => new Set(['c-inv']),
    }),
    async ({ _buildDashboardData, _currentMonth }) => {
      const result = await _buildDashboardData(_currentMonth());
      assert.deepEqual(result.upcoming.map(r => [r.id, r.category]), [
        ['s1', '🏠 Aluguel'],
        ['s2', '📈 Investimentos'],
        ['s3', null],
      ]);
    },
  );
});

test('_buildDashboardData: dailyBudget inclui scheduledByZone vindo de computeZoneScheduledDebits', async () => {
  const mock = baseMockActual({
    computeZoneScheduledDebits: () => ({ fixos: 999, guiltFree: 0, other: 500, investimento: 0, reserva: 0 }),
  });
  await withMockActual(mock, async ({ _buildDashboardData, _currentMonth }) => {
    const result = await _buildDashboardData(_currentMonth());
    assert.deepEqual(result.dailyBudget.scheduledByZone, { fixos: 999, guiltFree: 0, other: 500, investimento: 0, reserva: 0 });
    assert.equal(result.allocation.remainingByZone.other, 500);
  });
});

test('_buildDashboardData: mês passado não inclui dailyBudget nem salário (null)', async () => {
  await withMockActual(baseMockActual(), async ({ _buildDashboardData }) => {
    const result = await _buildDashboardData('2020-01');
    assert.equal(result.dailyBudget, null);
    assert.equal(result.salary, null);
  });
});

test('_buildDashboardData: mês corrente traz o salário pendente pela categoria configurada', async () => {
  await withMockActual(
    baseMockActual({
      fetchPendingMonthSchedules: () => ([
        { id: 'bonus', name: 'Bônus', date: '2026-07-03', amount: 2000000, categoryId: 'cat-bonus' },
        { id: 'sal', name: 'Salário', date: '2026-07-05', amount: 800000, categoryId: 'cat-sal' },
      ]),
    }),
    async ({ _buildDashboardData, _currentMonth }) => {
      const result = await _buildDashboardData(_currentMonth());
      assert.deepEqual(result.salary, { id: 'sal', name: 'Salário', date: '2026-07-05', overdue: false });
    },
  );
});

test('_buildDashboardData: falha ao ler a categoria de salário não derruba a folga diária', async () => {
  await withMockActual(
    baseMockActual({
      fetchPendingMonthSchedules: () => ([{ id: 'sal', name: 'Salário', date: '2026-07-05', amount: 1, categoryId: 'cat-sal' }]),
      fetchSalaryCategoryIds: () => { throw new Error('banco ilegível'); },
    }),
    async ({ _buildDashboardData, _currentMonth }) => {
      const result = await _buildDashboardData(_currentMonth());
      assert.equal(result.salary, null);
      assert.notEqual(result.dailyBudget, null);
    },
  );
});

test('_buildDashboardData: mês corrente passa scheduledIncome (receita agendada pendente) pro relatório', async () => {
  let capturedScheduledIncome;
  const mock = baseMockActual({
    fetchMonthlySpendingReport: (_month, _db, scheduledIncome) => {
      capturedScheduledIncome = scheduledIncome;
      return {
        income: { effective: 500000 }, fixos: { spent: 0 }, guiltFree: { spent: 0 },
        investimento: { spent: 0 }, reserva: { spent: 0 }, accounts: { onBudget: [], offBudget: [] },
      };
    },
    fetchPendingMonthSchedules: () => [{ amount: 300000 }, { amount: -50000 }],
  });
  await withMockActual(mock, async ({ _buildDashboardData, _currentMonth }) => {
    await _buildDashboardData(_currentMonth());
    assert.equal(capturedScheduledIncome, 300000);
  });
});

test('_buildDashboardData: mês passado passa scheduledIncome=0 (schedules não se aplicam ao passado)', async () => {
  let capturedScheduledIncome;
  const mock = baseMockActual({
    fetchMonthlySpendingReport: (_month, _db, scheduledIncome) => {
      capturedScheduledIncome = scheduledIncome;
      return {
        income: { effective: 500000 }, fixos: { spent: 0 }, guiltFree: { spent: 0 },
        investimento: { spent: 0 }, reserva: { spent: 0 }, accounts: { onBudget: [], offBudget: [] },
      };
    },
    fetchPendingMonthSchedules: () => [{ amount: 300000 }],
  });
  await withMockActual(mock, async ({ _buildDashboardData }) => {
    await _buildDashboardData('2020-01');
    assert.equal(capturedScheduledIncome, 0);
  });
});

test('_buildPlanoData: mês corrente passa scheduledIncome pro relatório', async () => {
  let capturedScheduledIncome;
  const mock = baseMockActual({
    fetchMonthlySpendingReport: (_month, _db, scheduledIncome) => {
      capturedScheduledIncome = scheduledIncome;
      return { income: { effective: 500000 }, fixos: {}, guiltFree: {}, investimento: {}, reserva: {} };
    },
    fetchPendingMonthSchedules: () => [{ amount: 400000 }],
  });
  await withMockActual(mock, async ({ _buildPlanoData, _currentMonth }) => {
    await _buildPlanoData(_currentMonth());
    assert.equal(capturedScheduledIncome, 400000);
  });
});

test('_buildPlanoData: Gasto livre usa a folga do mesmo snapshot do Dashboard e do MCP', async () => {
  const { todayStr } = require('../lib/utils');
  const { snapshot } = require('./_plano-gasto-livre-fixture');
  const { plan } = require('../daemon/mcp-plano');
  const { data, budget, today, month } = snapshot('cheio', todayStr());
  const base = baseMockActual();
  const mock = { ...base, fetchDailyBudgetTracking: () => ({ ...budget }),
    fetchMonthlySpendingReport: () => ({ ...base.fetchMonthlySpendingReport(), ...data }) };

  await withMockActual(mock, async ({ _buildPlanoData, _buildDashboardData }) => {
    assert.equal((await _buildPlanoData(month)).guiltFreeDetails, undefined,
      'a tela não calcula a liquidez');
    const plano = await _buildPlanoData(month, { liquidez: true });
    const dashboard = await _buildDashboardData(month);
    const mcp = await plan({ today: () => today, plano: async () => plano }, { mes: month });
    const { pilar, liquidez } = plano.guiltFreeDetails;
    assert.equal(liquidez.componentes.resultado, dashboard.dailyBudget.available / 100);
    assert.deepEqual(liquidez, mcp.liquidezAteSalario);
    assert.equal(pilar.saldoOrcamentario.valor, -561.60);
    assert.deepEqual(pilar.estados, mcp.memoria.pilares.gastoLivre.estados);
  });
});

test('_buildPlanoData: o MCP monta a ponte de Fixos com uma leitura do relatório', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-06-01T12:00:00') });
  const { fixedReport } = require('./_plano-fixos-fixture');
  const { plan } = require('../daemon/mcp-plano');
  const base = baseMockActual();
  let reads = 0;
  const mock = { ...base, fetchMonthlySpendingReport: () => {
    reads += 1;
    return { ...base.fetchMonthlySpendingReport(), ...fixedReport(), expenses: { fixed: 125_000 } };
  } };
  await withMockActual(mock, async ({ _buildPlanoData }) => {
    const month = '2026-05';
    const data = await _buildPlanoData(month);
    const mcp = await plan({ today: () => '2026-06-01', plano: async () => data }, { mes: month });
    assert.equal(reads, 1);
    assert.equal(data.fixedDetails, undefined, 'a tela não calcula a ponte');
    const ponte = mcp.memoria.pilares.fixos.ponteRealizado;
    assert.equal(ponte.saldoPorCategorias.valor, 100);
    assert.equal(ponte.comparacaoEconomica.valor, -150);
    assert.equal(ponte.cobertura.estado, 'parcial');
  });
});

test('_buildPlanoData: sem relatório, não há fecho dos descontos do holerite', async () => {
  await withMockActual(baseMockActual({ fetchMonthlySpendingReport: () => null }), async ({ _buildPlanoData }) => {
    const data = await _buildPlanoData('2020-01');
    assert.equal(data.payslipClosing, null);
  });
});

test('_buildPlanoData: pede o relatório sem o dossiê de contas, que não entra na resposta', async () => {
  let capturedOptions;
  const mock = baseMockActual({
    fetchMonthlySpendingReport: (_month, _db, _scheduledIncome, options) => {
      capturedOptions = options;
      return {
        income: { effective: 500000 }, fixos: {}, guiltFree: {}, investimento: {}, reserva: {},
        accounts: { onBudget: [{ id: 'nunca-sai' }], offBudget: [] },
      };
    },
  });
  await withMockActual(mock, async ({ _buildPlanoData, _currentMonth }) => {
    const result = await _buildPlanoData(_currentMonth());
    assert.equal(capturedOptions?.includeAccounts, false,
      'o Plano não exibe contas: calcular saldos/transações/parcelas delas é custo descartado');
    assert.equal('accounts' in result, false, 'a resposta do Plano não tem accounts');
  });
});

// Mês futuro: a receita conhecida é a agendada (e a já lançada) NAQUELE mês, e a
// composição não existe — fontes × usos é leitura do que aconteceu.
test('_buildPlanoData: mês futuro passa a receita agendada do mês e não monta composição', async () => {
  let captured;
  const mock = baseMockActual({
    fetchMonthlySpendingReport: (month, _db, scheduledIncome) => {
      captured = { month, scheduledIncome };
      return { regime: 'future', income: { effective: 900000 }, fixos: {}, guiltFree: {}, investimento: {}, reserva: {} };
    },
    fetchPendingMonthSchedules: () => { throw new Error('agenda do mês em andamento não vale para mês futuro'); },
    fetchMonthKnownEvents: () => [{ amount: 900000, isIncome: 1 }, { amount: -50000, isIncome: 0 }],
    buildAllocationSummary: () => { throw new Error('composição não existe em mês futuro'); },
  });
  await withMockActual(mock, async ({ _buildPlanoData }) => {
    const month = monthsAhead(2);
    const result = await _buildPlanoData(month);
    assert.deepEqual(captured, { month, scheduledIncome: 900000 }, 'a soma é a de `sumScheduledIncome`, sobre os eventos do mês pedido');
    assert.equal(result.regime, 'future');
    assert.equal(result.allocation, null);
  });
});

test('_buildPlanoData: mês futuro em Envelope sem snapshot marca a resposta como incompleta', async () => {
  const future = budgetSemantics => baseMockActual({
    fetchMonthlySpendingReport: () => ({
      regime: 'future', income: { effective: 900000 }, fixos: {}, guiltFree: {},
      investimento: {}, reserva: {}, budgetSemantics,
    }),
    fetchMonthKnownEvents: () => [],
  });
  const cases = [
    { nome: 'Envelope indisponível', semantics: { mode: 'envelope', available: false, reason: 'snapshot_required' }, incomplete: true },
    { nome: 'Envelope disponível', semantics: { mode: 'envelope', available: true }, incomplete: false },
    { nome: 'Tracking', semantics: { mode: 'tracking', available: true }, incomplete: false },
  ];
  for (const { nome, semantics, incomplete } of cases) {
    await withMockActual(future(semantics), async ({ _buildPlanoData }) => {
      const result = await _buildPlanoData(monthsAhead(2));
      assert.equal(result.incomplete === true, incomplete, nome);
    });
  }
});

test('_buildPlanoData: Envelope sem snapshot é parcial também no mês corrente e no fechado', async () => {
  const mock = baseMockActual({
    fetchMonthlySpendingReport: () => ({
      income: { effective: 500000 }, fixos: {}, guiltFree: {}, investimento: {}, reserva: {},
      budgetSemantics: { mode: 'envelope', available: false, reason: 'snapshot_required' },
    }),
    fetchPendingMonthSchedules: () => [],
  });
  await withMockActual(mock, async ({ _buildPlanoData, _currentMonth }) => {
    for (const month of [_currentMonth(), monthsAhead(-2)]) {
      assert.equal((await _buildPlanoData(month)).incomplete, true, month);
    }
  });
});

test('_buildPlanoData: mês passado passa scheduledIncome=0', async () => {
  let capturedScheduledIncome;
  const mock = baseMockActual({
    fetchMonthlySpendingReport: (_month, _db, scheduledIncome) => {
      capturedScheduledIncome = scheduledIncome;
      return { income: { effective: 500000 }, fixos: {}, guiltFree: {}, investimento: {}, reserva: {} };
    },
    fetchPendingMonthSchedules: () => [{ amount: 400000 }],
  });
  await withMockActual(mock, async ({ _buildPlanoData }) => {
    await _buildPlanoData('2020-01');
    assert.equal(capturedScheduledIncome, 0);
  });
});

test('_buildPlanoData: inclui o contrato financeiro completo sem omitir ocultas/configuração', async () => {
  const expenses = { fixed: 100000, guiltFree: 50000, categorizedOther: 0, hidden: 12000, uncategorized: 3000, other: 15000, total: 165000 };
  const classification = { overlaps: [{ category: 'Teste' }], unmatched: { fixed: [], guiltFree: [] }, enabled: { fixed: true, guiltFree: true }, configured: { fixed: true, guiltFree: true } };
  const pillars = {
    fixed: { amount: 100000, pct: 20, target: 70, ok: true, state: 'ok' },
    investment: { amount: 25000, pct: 5, target: 5, ok: true, state: 'ok' },
    savings: { amount: 25000, pct: 5, target: 5, ok: true, state: 'ok' },
    guiltFree: { amount: 50000, pct: 10, target: 20, ok: true, state: 'ok' },
  };
  const mock = baseMockActual({
    fetchMonthlySpendingReport: () => ({
      income: { effective: 500000 },
      fixos: { groups: [], spent: 100000, budgeted: 150000 },
      guiltFree: { groups: [], spent: 50000, budgeted: 80000 },
      other: { groups: [], spent: 0 },
      hiddenExpenses: 12000,
      expenses,
      classification,
      pillars,
      unplanned: { total: 0, zeroBudget: [], uncategorized: { total: 0, count: 0 } },
      overBudget: { total: 0, categories: [] },
      investimento: {}, reserva: {},
    }),
  });
  await withMockActual(mock, async ({ _buildPlanoData, _currentMonth }) => {
    const result = await _buildPlanoData(_currentMonth());
    assert.equal(result.fixos.spent, 100000);
    assert.equal(result.guiltFree.budgeted, 80000);
    assert.equal(result.hiddenExpenses, 12000);
    assert.deepEqual(result.expenses, expenses);
    assert.deepEqual(result.classification, classification);
    assert.deepEqual(result.pillars, pillars);
    assert.deepEqual(result.overBudget, { total: 0, categories: [] });
    assert.equal(typeof result.quote.key, 'string');
    assert.equal(result.quote.text, undefined);
    assert.equal(typeof result.quote.author, 'string');
  });
});

test('_buildPlanoData: expõe o monthResult compartilhado do Dashboard', async () => {
  const mock = baseMockActual({
    fetchMonthlySpendingReport: () => ({
      income: { budgeted: 500000, received: 500000, effective: 500000 },
      fixos: { groups: [], spent: 100000, budgeted: 100000 },
      guiltFree: { groups: [], spent: 0, budgeted: 0 },
      other: { groups: [], spent: 0 },
      hiddenExpenses: 0,
      unplanned: { uncategorized: { total: 0, count: 0 } },
      investimento: {}, reserva: {},
    }),
  });
  await withMockActual(mock, async ({ _buildPlanoData, _currentMonth }) => {
    const result = await _buildPlanoData(_currentMonth());
    assert.deepEqual(result.allocation.monthResult, {
      income: 500000, expense: 100000, result: 400000, savings: 0, cash: 400000, aportes: 0, previdenciaExtraordinaria: 0,
      consignadoPrincipal: 0, consignadoSemComposicao: 0, payroll: null, savingsRate: null, savingsRateBase: null,
      payslipInResult: false,
    });
  });
});

test('_buildPlanoData: leva o principal do consignado à composição do payload', async () => {
  const mock = baseMockActual({
    fetchMonthlySpendingReport: () => ({
      income: { budgeted: 500000, received: 500000, effective: 500000 },
      fixos: { groups: [], spent: 100000, budgeted: 100000 },
      guiltFree: { groups: [], spent: 0, budgeted: 0 },
      other: { groups: [], spent: 0 },
      hiddenExpenses: 0,
      unplanned: { uncategorized: { total: 0, count: 0 } },
      investimento: {}, reserva: {},
      payroll: { fixed: { consignado: 2000, consignadoPrincipal: 15000, total: 2000 } },
    }),
  });
  await withMockActual(mock, async ({ _buildPlanoData, _currentMonth }) => {
    const result = await _buildPlanoData(_currentMonth());
    // Sem o campo no payload, o cliente lia zero e a sobra subia de 3.850
    // para 4.000: o principal é saída de caixa e precisa entrar no desconto.
    assert.equal(result.allocation.consignadoPrincipal, 15000);
    assert.equal(result.allocation.unallocated, 385000);
  });
});

test('_buildPlanoData: Envelope chega serializado ao cliente com To Budget e déficit do snapshot', async () => {
  const { compositionView } = require('../web/plano-model.js');
  // Receita 5.000 e gasto 4.200 com To Budget 0: sem `budgetMode`/`toBudget` no
  // payload o cliente recalculava 5.000 − 4.200 e anunciava 800 de sobra que o
  // Envelope não tem. A projeção da rota é o que precisa carregar os campos.
  const envelope = toBudget => ({
    budgetSemantics: {
      mode: 'envelope', available: true, reason: null, referenceKind: 'funding', toBudget,
    },
    income: { budgeted: 500000, received: 500000, effective: 500000 },
    fixos: {
      groups: [], spent: toBudget < 0 ? 500000 : 420000,
      budgeted: toBudget < 0 ? 500000 : 420000, allocated: toBudget < 0 ? 500000 : 420000,
      carriedIn: toBudget < 0 ? 25000 : 0, capacity: 525000, available: 0,
      overspentAmount: toBudget < 0 ? 25000 : 0,
    },
    guiltFree: { groups: [], spent: 0, budgeted: 0 },
    other: { groups: [], spent: 0 },
    hiddenExpenses: 0,
    unplanned: { uncategorized: { total: 0, count: 0 } },
    investimento: { netFlow: 0 }, reserva: { netFlow: 0 },
  });
  // A rota entrega `JSON.stringify({ ok: true, ...data })`; o round-trip aqui
  // reproduz a serialização que descartaria campos `undefined`.
  const routePayload = async ({ _buildPlanoData, _currentMonth }) => JSON.parse(
    JSON.stringify({ ok: true, ...await _buildPlanoData(_currentMonth()) }),
  );

  await withMockActual(baseMockActual({ fetchMonthlySpendingReport: () => envelope(0) }),
    async pagedata => {
      const payload = await routePayload(pagedata);
      const composition = compositionView(payload);
      assert.equal(payload.allocation.budgetMode, 'envelope');
      assert.equal(payload.allocation.toBudget, 0);
      assert.equal(composition.unallocated, 0, 'o resíduo é o To Budget, não receita − usos');
      assert.equal(composition.segments.some(segment => segment.key === 'unallocated'), false,
        'Envelope com To Budget 0 não mostra "não alocados"');
      assert.equal(composition.segments.reduce((sum, segment) => sum + segment.amount, 0), 420000);
    });

  await withMockActual(baseMockActual({ fetchMonthlySpendingReport: () => envelope(-25000) }),
    async pagedata => {
      const payload = await routePayload(pagedata);
      const composition = compositionView(payload);
      assert.equal(payload.allocation.budgetMode, 'envelope');
      assert.equal(payload.allocation.toBudget, -25000);
      assert.equal(composition.deficitAmount, 25000, 'o déficit é o do snapshot, não receita − usos');
      assert.equal(composition.mode, 'reconciled');
      assert.equal(composition.unallocated, -25000);
      assert.equal(composition.segments.some(segment => segment.key === 'unallocated'), false);
    });
});

test('_buildPlanoData: não calcula o bloco anual de renda extraordinária', async () => {
  let capturedOptions;
  const mock = baseMockActual({
    fetchMonthlySpendingReport: (_month, _db, _scheduledIncome, options) => {
      capturedOptions = options;
      return {
        income: { effective: 500000 }, fixos: {}, guiltFree: {}, investimento: {}, reserva: {},
        extraordinary: { months: [], total: { extraordinary: 0 } },
      };
    },
  });
  await withMockActual(mock, async ({ _buildPlanoData, _currentMonth }) => {
    const result = await _buildPlanoData(_currentMonth());
    assert.equal('extraordinaryYear' in (capturedOptions || {}), false,
      'a página não exibe o bloco anual: calcular o ano inteiro é custo descartado');
    assert.equal('extraordinary' in result, false, 'a chave não tem consumidor no payload');
  });
});

test('_buildPlanoData: devolve attention do relatório para os alertas do Envelope', async () => {
  const attention = [
    { type: 'overspent', name: 'iFood', group: 'Alimentação fora', amount: 15000 },
    { type: 'overallocated', amount: 5000 },
    { type: 'drawdown', name: 'Farmácia', group: 'Saúde', amount: 25000 },
  ];
  const mock = baseMockActual({
    fetchMonthlySpendingReport: () => ({
      income: { budgeted: 500000, received: 500000, effective: 500000 },
      fixos: { groups: [], spent: 0, budgeted: 0 },
      guiltFree: { groups: [], spent: 0, budgeted: 0 },
      other: { groups: [], spent: 0 },
      investimento: {}, reserva: {}, attention,
    }),
  });
  await withMockActual(mock, async ({ _buildPlanoData, _currentMonth }) => {
    const result = await _buildPlanoData(_currentMonth());
    assert.deepEqual(result.attention, attention);
  });
});

test('_buildHorizonteData: encaminha receita agendada ao mês parcial do histórico', async () => {
  /** @type {any} */ let capturedOptions;
  /** @type {any} */ let capturedMonths;
  /** @type {any} */ let contextMonths;
  await withMockActual(baseMockActualHorizonte({
    loadBudgetContext: async months => { contextMonths = months; return null; },
    fetchPendingMonthSchedules: () => [
      { amount: 350000 },
      { amount: -120000 },
    ],
    sumScheduledIncome: schedules => schedules.filter(row => row.amount > 0).reduce((sum, row) => sum + row.amount, 0),
    fetchBig4History: async (months, _cfg, options) => {
      capturedMonths = months;
      capturedOptions = options;
      return { history: [], adherenceScore: 0, streak: 0 };
    },
  }), async ({ _buildHorizonteData }) => {
    await _buildHorizonteData();
  });
  assert.equal(capturedOptions?.includeCurrentMonth, true);
  assert.equal(capturedOptions?.scheduledIncome, 350000);
  // A busca é a janela do gráfico "Evolução do plano": 6 fechados + o corrente.
  // Eram 12 para a Constância, que saiu da página; o gráfico recortava 7 e o
  // daemon lia seis relatórios mensais que ninguém exibia.
  assert.equal(capturedMonths, 6);
  assert.equal(contextMonths.length, 7, 'o contexto de orçamento cobre a mesma janela');
  assert.equal(contextMonths.at(-1), require('../lib/dates.js').monthKey(new Date()),
    'termina no mês corrente');
});

test('_buildDashboardData: a maior receita pendente não viaja mais — o cabeçalho usa o salário', async () => {
  await withMockActual(
    baseMockActual({
      fetchPendingMonthSchedules: () => ([
        { name: 'Salário', date: '2026-07-05', amount: 800000 },
        { name: 'Aluguel', date: '2026-07-10', amount: -150000 },
      ]),
    }),
    async ({ _buildDashboardData, _currentMonth }) => {
      const result = await _buildDashboardData(_currentMonth());
      assert.equal(Object.hasOwn(result, 'nextIncome'), false);
    },
  );
});

// ─── financialProfile por conta (Open Finance) ──────────────────────────────
// Payload sanitizado (publicFinancialProfile): nunca o UUID cru da Pluggy.

test('_buildContasData entrega cartão e cheque especial no perfil por conta', async () => {
  _clearFinancialProfiles();
  const now = new Date().toISOString();
  const { financialProfileStore } = require('../actual/financial-profile-store.js');
  financialProfileStore.recordBatch({
    attemptedAt: now,
    successes: new Map([
      ['cef', { schemaVersion: 1, actualAccountId: 'cef', pluggyAccountId: 'p-cef',
        collectedAt: now, sourceUpdatedAt: now, source: 'pluggy', kind: 'bank', currency: 'BRL',
        overdraft: { contracted: 1000000, used: 500000, unarranged: 0 }, creditCard: null }],
      ['visa', { schemaVersion: 1, actualAccountId: 'visa', pluggyAccountId: 'p-visa',
        collectedAt: now, sourceUpdatedAt: now, source: 'pluggy', kind: 'credit-card', currency: 'BRL',
        overdraft: null, creditCard: { totalLimit: 1000000, availableLimit: 200000,
          usedLimit: 800000, flexible: false, customizedLimit: null, lines: [] } }],
    ]), failures: new Map(),
  });
  const config = require('../config/config.js');
  const previousContas = config.actualBudget.contas;
  config.actualBudget.contas = [
    { id: 'cef', rotulo: 'Conta Corrente A', papel: 'corrente' },
    { id: 'visa', rotulo: 'Visa', papel: 'cartao' },
  ];
  const mock = baseMockActual({
    fetchAccountsReport: month => ({
      month, accounts: {
        onBudget: [
          { id: 'cef', name: 'Conta Corrente A', balance: -500000, transactions: [], transactionCount: 0 },
          { id: 'visa', name: 'Visa', balance: -80000, transactions: [], transactionCount: 0 },
        ], offBudget: [],
      },
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    }),
  });
  try {
    await withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
      const payload = _buildContasData(_currentMonth());
      const [cef, visa] = payload.accounts.onBudget;
      assert.equal(cef.financialProfile.kind, 'bank');
      assert.equal(visa.financialProfile.kind, 'credit-card');
      assert.equal(JSON.stringify(payload).includes('p-cef'), false);
      assert.equal(JSON.stringify(payload).includes('p-visa'), false);
    });
  } finally {
    config.actualBudget.contas = previousContas;
    _clearFinancialProfiles();
  }
});

test('_buildContasData nunca vaza UUID Pluggy ou PII, mesmo com cache fora do schema normal', async () => {
  // Diferente dos testes acima (que semeiam via `recordBatch`), aqui
  // substituímos `financialProfileStore.read()` diretamente. `recordBatch`
  // já reconstrói o candidato salvo campo a campo (`storedProfile` em
  // `financial-profile-store.js`) e descartaria `owner`/`taxNumber`/
  // `cardNumber`/`pluggyAccountId` antes mesmo de chegar ao disco — provando
  // só que a ESCRITA normal já filtra. Substituir `read()` simula o cenário
  // adversarial de verdade (documento chegou ao disco por fora da escrita
  // normal — edição manual, schema futuro), onde a única defesa que resta é
  // a allowlist de `publicFinancialProfile`. É essa allowlist que este teste
  // prova no payload de Contas, espelhando o mesmo ataque já provado no nível
  // HTTP (`tests/daemon-http.test.js`) para `/api/config`.
  const { financialProfileStore } = require('../actual/financial-profile-store.js');
  const originalRead = financialProfileStore.read;
  const now = new Date().toISOString();
  financialProfileStore.read = () => ({
    schemaVersion: 1,
    accounts: {
      cef: {
        profile: {
          schemaVersion: 1, actualAccountId: 'cef', pluggyAccountId: 'pluggy-secret-uuid',
          collectedAt: now, sourceUpdatedAt: now, source: 'pluggy', kind: 'bank', currency: 'BRL',
          owner: 'Nome Completo do Titular', taxNumber: '00000000000', cardNumber: '4111111111111111',
          overdraft: { contracted: 1000000, used: 500000, unarranged: 0 }, creditCard: null,
        },
        lastAttemptAt: now, lastAttemptState: 'success',
      },
    },
  });
  const config = require('../config/config.js');
  const previousContas = config.actualBudget.contas;
  config.actualBudget.contas = [{ id: 'cef', rotulo: 'Conta Corrente A', papel: 'corrente' }];
  const mock = baseMockActual({
    fetchAccountsReport: month => ({
      month,
      accounts: {
        onBudget: [{ id: 'cef', name: 'Conta Corrente A', balance: -500000, transactions: [], transactionCount: 0 }],
        offBudget: [],
      },
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    }),
  });
  try {
    await withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
      const contas = _buildContasData(_currentMonth());
      const json = JSON.stringify(contas);
      assert.equal(json.includes('pluggy-secret-uuid'), false);
      assert.equal(json.includes('00000000000'), false);
      assert.equal(json.includes('4111111111111111'), false);
      // Não-vacuidade: o perfil sanitizado precisa ter chegado de fato ao
      // payload — senão os asserts acima passariam só por ausência.
      assert.equal(contas.accounts.onBudget[0].financialProfile.overdraft.contracted, 1000000);
    });
  } finally {
    financialProfileStore.read = originalRead;
    config.actualBudget.contas = previousContas;
  }
});

// Dívida sem Pluggy: a linha da conta carrega o frescor do razão só no mês em
// andamento — mês fechado não tem "desatualizado".
test('_buildMercadoData traz só as séries oficiais, sem carregar carteira', async () => {
  const mock = baseMockActual({
    fetchDebtSection: () => ({ cards: [
      { accountId: 'caixa', name: 'Financiamento Exemplo', contract: { indexador: 'TR', juros: { taxa: 0.047, periodo: 'anual' } } },
    ], unlinked: [] }),
  });
  await withMockActual(mock, async ({ _buildMercadoData }) => {
    const out = _buildMercadoData();
    assert.ok(out.series && typeof out.series === 'object');
    assert.equal('carteira' in out, false);
  });
});

test('_buildMercadoData reutiliza a leitura enquanto os indicadores e o dia não mudam', () => {
  const { indicadoresStore } = require('../actual/indicadores-store.js');
  const before = indicadoresStore.read();
  const originalRead = indicadoresStore.read;
  let reads = 0;
  indicadoresStore.read = () => { reads++; return originalRead(); };
  delete require.cache[require.resolve('../daemon/pagedata.js')];
  const { _buildMercadoData } = require('../daemon/pagedata.js');
  try {
    const a = _buildMercadoData('2099-01-01');
    const b = _buildMercadoData('2099-01-01');
    assert.deepEqual(b, a);
    assert.equal(reads, 1, 'mesmo dia e mesma gravação: não relê');
    const outroDia = _buildMercadoData('2099-01-02');
    assert.equal(reads, 2, 'o dia de referência entra no payload');
    assert.equal(outroDia.today, '2099-01-02');
    indicadoresStore.write({ ...before, updatedAt: new Date().toISOString() });
    _buildMercadoData('2099-01-02');
    assert.equal(reads, 3, 'houve gravação nova');
  } finally {
    indicadoresStore.read = originalRead;
    indicadoresStore.write(before);
  }
});

test('_buildContasData: frescor da dívida por ID no mês em andamento, null no histórico', async () => {
  const credora = { id: 'credora', rotulo: 'Empréstimo B', lastEntryDate: '2026-07-25', daysSince: 53, stale: true };
  const mock = baseMockActual({
    fetchAccountsReport: month => ({
      month,
      accounts: {
        onBudget: [],
        offBudget: [{ id: 'credora', name: 'CREDORA renomeada', balance: -180350000, transactions: [], transactionCount: 0 }],
      },
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    }),
    fetchManualDebtFreshness: () => [credora],
  });
  await withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
    const current = _buildContasData(_currentMonth());
    assert.deepEqual(current.accounts.offBudget[0].debtFreshness, credora);
    const past = _buildContasData('2025-01');
    assert.equal(past.accounts.offBudget[0].debtFreshness, null);
  });
});

test('_buildContasData: artefato de fatura do cartão por ID, só os campos da tela, vazio no histórico', async (t) => {
  const achado = { type: 'payment-copy', label: 'cópia do pagamento da fatura', accountId: 'visa', accountName: 'Visa', transactionId: 'tx-1',
    externalId: 'pluggy-id', localDate: '20260820', externalDate: null, localAmount: 8000,
    description: 'Pagamento recebido', reimportDeleted: true };
  const mock = baseMockActual({
    fetchAccountsReport: month => ({
      month,
      accounts: {
        onBudget: [{ id: 'visa', name: 'Visa', balance: -8000, transactions: [], transactionCount: 0 },
          { id: 'cef', name: 'Conta Corrente A', balance: 1000, transactions: [], transactionCount: 0 }],
        offBudget: [],
      },
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    }),
  });
  const reconciliation = require('../actual/import-reconciliation.js');
  const original = reconciliation.inspectCardArtifacts;
  reconciliation.inspectCardArtifacts = () => [achado];
  t.after(() => { reconciliation.inspectCardArtifacts = original; });
  await withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
    const current = _buildContasData(_currentMonth());
    const [visa, cef] = current.accounts.onBudget;
    assert.deepEqual(visa.importArtifacts, [{ type: 'payment-copy',
      date: '2026-08-20', amount: 8000,
      description: 'Pagamento recebido', reimportDeleted: true }]);
    assert.deepEqual(cef.importArtifacts, []);
    assert.equal(JSON.stringify(current).includes('pluggy-id'), false);
    const past = _buildContasData('2025-01');
    assert.deepEqual(past.accounts.onBudget[0].importArtifacts, []);
  });
});

test('_buildContasData: financialProfile estima o uso do cheque especial pelo saldo real (sem perfil automático)', async () => {
  // Regressão: _resolvedPublicProfiles montava ledgerBalances como
  // {id: {name, balance}} em vez de {id: number} — ledgerOverdraftUsed exige
  // typeof === 'number' e falha em silêncio (tier vira 'unknown' mesmo com
  // limite legado configurado, no lugar de refletir o saldo real).
  _clearFinancialProfiles();
  const config = require('../config/config.js');
  const previousContas = config.actualBudget.contas;
  config.actualBudget.contas = [{ id: 'cef', rotulo: 'Conta Corrente A', papel: 'corrente', chequeEspecial: 1000000 }];
  const mock = baseMockActual({
    fetchAccountsReport: month => ({
      month, accounts: { onBudget: [{ id: 'cef', name: 'Conta Corrente A', balance: -200000,
        transactions: [], transactionCount: 0 }], offBudget: [] },
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    }),
  });
  try {
    await withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
      const result = _buildContasData(_currentMonth()).accounts.onBudget[0].financialProfile;
      assert.notEqual(result.overdraft.tier, 'unknown');
      assert.equal(result.overdraft.tier, 'ok');
      assert.equal(result.overdraft.used, 200000);
      assert.ok(result.overdraft.pct > 0);
    });
  } finally {
    config.actualBudget.contas = previousContas;
  }
});

test('_buildContasData anexa perfil atual por ID e nunca em mês histórico', async () => {
  _clearFinancialProfiles();
  const { financialProfileStore } = require('../actual/financial-profile-store.js');
  financialProfileStore.recordBatch({
    attemptedAt: new Date().toISOString(),
    successes: new Map([['cef', {
      schemaVersion: 1, actualAccountId: 'cef', pluggyAccountId: 'pluggy-cef-uuid',
      collectedAt: new Date().toISOString(), sourceUpdatedAt: new Date().toISOString(),
      source: 'pluggy', kind: 'bank', currency: 'BRL',
      overdraft: { contracted: 1000000, used: 500000, unarranged: 0 }, creditCard: null,
    }]]), failures: new Map(),
  });
  const config = require('../config/config.js');
  const previousContas = config.actualBudget.contas;
  config.actualBudget.contas = [{ id: 'cef', rotulo: 'Conta Corrente A', papel: 'corrente' }];
  const mock = baseMockActual({
    fetchAccountsReport: month => ({
      month, accounts: { onBudget: [{ id: 'cef', name: 'Conta Corrente A', balance: -500000,
        transactions: [], transactionCount: 0 }], offBudget: [] },
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    }),
  });
  try {
    await withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
      const current = _buildContasData(_currentMonth());
      assert.equal(current.accounts.onBudget[0].financialProfile.overdraft.contracted, 1000000);
      assert.equal(JSON.stringify(current).includes('pluggy-cef-uuid'), false);
      const historical = _buildContasData('2026-06');
      assert.equal(historical.accounts.onBudget[0].financialProfile, null);
    });
  } finally {
    config.actualBudget.contas = previousContas;
  }
});

test('_buildContasData anexa a fatura mais recente por conta, sem duplicar uso de limite', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-12T12:00:00') });
  const { billsStore } = require('../actual');
  billsStore.recordBatch({
    attemptedAt: new Date().toISOString(),
    successes: new Map([['visa', [
      { id: 'b-1', dueDate: '2026-08-25', closingDate: '2026-08-10', totalAmount: 20678,
        minimumPaymentAmount: 4000, totalInstallments: 1, payments: [], paidAmount: 0, remainingAmount: 20678 },
    ]]]), failures: new Map(),
  });
  const mock = baseMockActual({
    fetchCardCyclePurchases: () => cyclePurchases(333300),
    fetchClosedBillTotals: () => ({ purchases: 0, purchaseCount: 0, payments: 0 }),
    fetchAccountsReport: month => ({
      month, accounts: { onBudget: [{ id: 'visa', name: 'Visa', balance: -20678, transactions: [], transactionCount: 0 }], offBudget: [] },
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    }),
  });
  await withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
    const current = _buildContasData(_currentMonth());
    assert.equal(current.accounts.onBudget[0].bills.latest.id, 'b-1');
    assert.equal(current.accounts.onBudget[0].bills.latest.remainingAmount, 20678);
    // Fatura em aberto = ciclo do razão + saldo da fatura fechada mais recente.
    // Vencida há mais que a carência ⇒ o saldo é rotativo, não "a pagar".
    const open = current.accounts.onBudget[0].bills.openEstimate;
    assert.equal(open.cycle, 333300);
    assert.equal(open.revolving, 20678);
    assert.equal(open.toPay, 0);
    assert.equal(open.total, 353978);
    assert.equal('unpaid' in open, false, 'o "não pago" somado de todas as faturas saiu');
  });
});

test('_buildContasData: o ciclo aberto recebe o mês do vencimento como billForecastDate', async () => {
  const { billsStore } = require('../actual');
  const { openBillWindow } = require('../actual/bills.js');
  const bill = { id: 'b-1', dueDate: '2026-10-05', closingDate: '2026-09-29', totalAmount: 20678,
    minimumPaymentAmount: 4000, totalInstallments: 1, payments: [], paidAmount: 0, remainingAmount: 20678 };
  billsStore.recordBatch({ attemptedAt: new Date().toISOString(),
    successes: new Map([['visa', [bill]]]), failures: new Map() });
  /** @type {any[][]} */
  const cycles = [];
  const mock = baseMockActual({
    fetchCardCyclePurchases: (...args) => { cycles.push(args); return cyclePurchases(333300); },
    fetchClosedBillTotals: () => ({ purchases: 0, purchaseCount: 0, payments: 0 }),
    fetchAccountsReport: month => ({
      month, accounts: { onBudget: [{ id: 'visa', name: 'Visa', balance: -20678, transactions: [], transactionCount: 0 }], offBudget: [] },
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    }),
  });
  await withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
    _buildContasData(_currentMonth());
  });
  // Mesmo mês que a fatura fechada estimada usa: o vencimento do ciclo aberto.
  assert.deepEqual(cycles.map(args => args[5]),
    [openBillWindow(bill, new Date()).due.slice(0, 7)]);
});

test('_buildContasData preserva accounts.illiquid e payrollReference do relatório', async () => {
  const illiquid = [{ id: 'fgts', name: 'FGTS', balance: 500000, role: 'fgts' }];
  const payrollReference = { fgts: { balance: 500000 } };
  const mock = baseMockActual({
    fetchAccountsReport: month => ({
      month, accounts: { onBudget: [], offBudget: [], illiquid }, payrollReference,
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    }),
  });
  await withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
    const data = _buildContasData(_currentMonth());
    assert.deepEqual(data.accounts.illiquid, illiquid);
    assert.deepEqual(data.payrollReference, payrollReference);
  });
});

test('_buildContasData lê bills.json uma única vez por payload', async () => {
  const { billsStore } = require('../actual');
  const accounts = ['visa', 'master', 'elo'].map(id => ({ id, name: id, balance: -100, transactions: [], transactionCount: 0 }));
  const mock = baseMockActual({
    fetchAccountsReport: month => ({
      month, accounts: { onBudget: accounts, offBudget: [] },
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    }),
  });
  const originalRead = billsStore.read;
  let reads = 0;
  billsStore.read = () => { reads++; return originalRead(); };
  try {
    await withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
      _buildContasData(_currentMonth());
    });
  } finally {
    billsStore.read = originalRead;
  }
  assert.equal(reads, 1);
});

// Somar o restante de TODAS as faturas guardadas inclui faturas antigas que a
// integração devolve sem pagamento. Só a fatura mais recente conta.
test('_buildContasData: fatura antiga sem pagamento não vira saldo em aberto', async () => {
  const { billsStore } = require('../actual');
  billsStore.recordBatch({
    attemptedAt: new Date().toISOString(),
    successes: new Map([['visa', [
      { id: 'velha', dueDate: '2025-07-25', closingDate: null, totalAmount: 9280,
        minimumPaymentAmount: 2100, totalInstallments: null, payments: [], paidAmount: 0, remainingAmount: 9280 },
      { id: 'paga', dueDate: '2026-08-25', closingDate: '2026-08-14', totalAmount: 10339,
        minimumPaymentAmount: 2187, totalInstallments: null,
        payments: [{ amount: 10339, date: '2026-08-20' }], paidAmount: 10339, remainingAmount: 0 },
    ]]]), failures: new Map(),
  });
  const mock = baseMockActual({
    fetchCardCyclePurchases: () => cyclePurchases(10000),
    fetchClosedBillTotals: () => ({ purchases: 0, purchaseCount: 0, payments: 0 }),
    fetchAccountsReport: month => ({
      month, accounts: { onBudget: [{ id: 'visa', name: 'Visa', balance: -10000, transactions: [], transactionCount: 0 }], offBudget: [] },
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    }),
  });
  await withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
    const open = _buildContasData(_currentMonth()).accounts.onBudget[0].bills.openEstimate;
    assert.equal(open.revolving, 0);
    assert.equal(open.toPay, 0);
    assert.equal(open.total, 10000);
  });
});

test('_buildContasData: rotativo só do cartão com rotativo, e só no mês corrente', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-12T12:00:00') });
  const { billsStore } = require('../actual');
  billsStore.recordBatch({
    attemptedAt: new Date().toISOString(),
    successes: new Map([
      ['visa', [{ id: 'set', dueDate: '2026-09-04', closingDate: '2026-08-29', totalAmount: 999900,
        minimumPaymentAmount: 111100, totalInstallments: null,
        payments: [{ amount: 222200, date: '2026-09-04' }], paidAmount: 222200, remainingAmount: 777700 }]],
      ['caixa', [{ id: 'ago', dueDate: '2026-08-25', closingDate: '2026-08-14', totalAmount: 10339,
        minimumPaymentAmount: 2187, totalInstallments: null,
        payments: [{ amount: 10339, date: '2026-08-20' }], paidAmount: 10339, remainingAmount: 0 }]],
    ]), failures: new Map(),
  });
  const contas = [{ id: 'visa', name: 'Cartão Visa A', balance: -1620625, transactions: [], transactionCount: 0 },
    { id: 'caixa', name: 'Cartão MC B', balance: 0, transactions: [], transactionCount: 0 }];
  const mock = baseMockActual({
    fetchAccountsReport: month => ({ month, accounts: { onBudget: contas, offBudget: [] },
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] } }),
  });
  await withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
    assert.deepEqual(_buildContasData(_currentMonth()).revolving,
      { visa: { amount: 777700, dueDate: '2026-09-04' } });
    assert.deepEqual(_buildContasData('2026-06').revolving, {});
  });
});

test('_buildContasData: Dívidas recebe as contas e o frescor do mês em andamento; histórico vem vazio', async () => {
  const calls = [];
  const section = { cards: [{ accountId: 'credora' }], unlinked: [] };
  const credora = { id: 'credora', name: 'Empréstimo B', balance: -180350000, transactions: [], transactionCount: 0 };
  const fresh = { id: 'credora', rotulo: 'Empréstimo B', lastEntryDate: '2026-08-25', daysSince: 22, stale: false };
  const mock = baseMockActual({
    fetchAccountsReport: month => ({
      month, accounts: { onBudget: [], offBudget: [credora] },
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    }),
    fetchManualDebtFreshness: () => [fresh],
    fetchDebtSection: input => { calls.push(input); return section; },
  });
  await withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
    const current = _buildContasData(_currentMonth());
    assert.deepEqual(current.debts, section);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].accounts.map(a => a.id), ['credora']);
    assert.deepEqual(calls[0].freshnessById, { credora: fresh });

    const historical = _buildContasData('2020-01');
    assert.deepEqual(historical.debts, { cards: [], unlinked: [] });
    assert.equal(calls.length, 1, 'mês histórico não consulta a seção');
  });
});

test('_buildContasData: investments vem de buildInvestmentsViewLive, vazio fora do mês corrente', async () => {
  const { investmentsStore } = require('../actual/investments-store.js');
  investmentsStore.recordBatch({
    attemptedAt: new Date().toISOString(),
    successes: new Map([['item-1', [{
      id: 'POS-1', itemId: 'item-1', type: 'FIXED_INCOME', subtype: 'CDB',
      netValue: 500000, amountWithdrawal: 500000, dueDate: null, gracePeriodEnd: null,
      rate: 1.02, quantity: 1, updatedAt: '2026-08-20',
    }]]]),
    failures: new Map(),
  });
  // A conta 'inv001' (papel investimento) já existe no fixture de baseParameters();
  // aqui só adicionamos o vínculo que Task 8 normalmente escreveria via API.
  writeParameters({
    contas: baseParameters().contas.map(c => (c.id === 'inv001' ? { ...c, investimentoItemIds: ['item-1'] } : c)),
  });
  try {
    const mock = baseMockActual();
    await withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
      const current = _buildContasData(_currentMonth());
      // Sem banco de orçamento real no ambiente de teste, buildInvestmentsViewLive
      // degrada para ledger-unavailable — o que este teste prova é que o payload
      // TRAZ a conta vinculada (Task 4 já cobre a reconciliação em si com um db
      // injetado). A conta 'eco001' (reserva) também aparece, sem vínculo.
      const investimento = current.investments.find(v => v.accountId === 'inv001');
      assert.ok(investimento);
      assert.equal(investimento.state, 'ledger-unavailable');
      assert.equal(investimento.subtotalCents, 500000);

      const historical = _buildContasData('2020-01');
      assert.deepEqual(historical.investments, []);
    });
  } finally {
    esquecerDocumentos('investments');
    writeParameters();
  }
});

test('_buildContasData: apelido do principal do grupo aparece no espelho já vinculado', async () => {
  const utils = require('../lib/utils.js');
  const CAIXA = '00000000-0000-4000-8000-000000000001';
  const NOVA = '00000000-0000-4000-8000-000000000003';
  const contas = [
    { id: 'cx-1', bank: 'Caixa Econômica Federal' },
    { id: 'cx-2', bank: 'Caixa Econômica Federal' },
  ];
  const anterior = utils.loadState().pluggyConexoes;
  writeParameters({
    contas: baseParameters().contas.map(c => (c.id === 'inv001' ? { ...c, investimentoItemIds: [NOVA] } : c)),
    pluggy: { clientId: '', clientSecret: '', itemIds: [CAIXA] },
  });
  utils.saveState({ pluggyConexoes: {
    [CAIXA]: { institutionName: 'Caixa', alias: 'Corretora do apelido',
      accounts: contas, connectorId: 619, updatedAt: '2026-12-01T00:00:00.000Z' },
    [NOVA]: { institutionName: 'MeuPluggy',
      accounts: contas.slice(0, 1), connectorId: 200, updatedAt: '2026-12-01T00:00:00.000Z' },
  } });
  try {
    await withMockActual(baseMockActual(), async ({ _buildContasData, _currentMonth }) => {
      const current = _buildContasData(_currentMonth());
      const investimento = current.investments.find(v => v.accountId === 'inv001');
      assert.deepEqual(investimento.linkedItems, [{ id: NOVA, institutionName: 'Corretora do apelido' }]);
    });
  } finally {
    utils.saveState({ pluggyConexoes: anterior ?? {} });
    writeParameters();
  }
});

test('_buildContasData nunca vaza nome de produto nem campo estranho de investimento, mesmo com cache fora do schema', async () => {
  // Mesmo ataque do teste de `financialProfileStore` acima, aplicado ao sexto
  // store. Semear por `recordBatch` provaria só que a ESCRITA filtra
  // (`isInvestmentPosition` recusa chave extra antes do disco). Substituir
  // `read()` simula o documento que chegou ao disco por fora — edição manual,
  // schema futuro, `.read()` trocado — e aí a única defesa que resta é a
  // allowlist de `publicInvestmentAccountView`. O que ela precisa reter: nome
  // do produto e subtipo (que o domínio lê para diagnóstico e a spec proíbe em
  // resposta HTTP) e qualquer campo que um schema futuro acrescente.
  const { investmentsStore } = require('../actual/investments-store.js');
  const originalRead = investmentsStore.read;
  investmentsStore.read = () => /** @type {any} */ ({
    schemaVersion: 1,
    items: {
      'item-1': {
        positions: [{
          id: 'POS-1', itemId: 'item-1', type: 'FIXED_INCOME', subtype: 'CDB-SEGREDO',
          name: 'CDB Banco Secreto 120% CDI', issuer: 'CNPJ-DO-EMISSOR',
          netValue: 500000, amountWithdrawal: 500000, dueDate: null, gracePeriodEnd: null,
          rate: 1.02, quantity: 1, updatedAt: '2026-08-20',
          pluggyAccountUuid: 'uuid-de-conta-pluggy',
        }],
        lastAttemptAt: new Date().toISOString(), lastAttemptState: 'success',
        lastSuccessAt: new Date().toISOString(),
      },
    },
  });
  writeParameters({
    contas: baseParameters().contas.map(c => (c.id === 'inv001' ? { ...c, investimentoItemIds: ['item-1'] } : c)),
  });
  try {
    await withMockActual(baseMockActual(), async ({ _buildContasData, _currentMonth }) => {
      const contas = _buildContasData(_currentMonth());
      const json = JSON.stringify(contas);
      for (const segredo of ['CDB-SEGREDO', 'CDB Banco Secreto', 'CNPJ-DO-EMISSOR', 'uuid-de-conta-pluggy', 'POS-1']) {
        assert.equal(json.includes(segredo), false, `vazou "${segredo}"`);
      }
      // Não-vacuidade: o agregado sanitizado precisa ter chegado de fato ao
      // payload — senão os asserts acima passariam só por ausência de dado.
      const investimento = contas.investments.find(v => v.accountId === 'inv001');
      assert.ok(investimento);
      assert.equal(investimento.subtotalCents, 500000);
      assert.equal(investimento.positionCount, 1);
      assert.deepEqual(investimento.linkedItems, [{ id: 'item-1', institutionName: 'Item item-1' }]);
    });
  } finally {
    investmentsStore.read = originalRead;
    writeParameters();
  }
});

test('_buildDashboardData não expõe mais o array overdraft legado', async () => {
  const mock = baseMockActual();
  await withMockActual(mock, async ({ _buildDashboardData, _currentMonth }) => {
    const payload = await _buildDashboardData(_currentMonth());
    assert.equal('overdraft' in payload, false);
  });
});

test('_buildContasData mantém overdraftAsOf mesmo sem o array overdraft', async () => {
  const mock = baseMockActual({
    fetchAccountsReport: month => ({
      month, accounts: { onBudget: [{ id: 'cef', name: 'Conta Corrente A', balance: -50000, transactions: [], transactionCount: 0 }], offBudget: [] },
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    }),
  });
  await withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
    const current = _buildContasData(_currentMonth());
    assert.equal('overdraft' in current, false);
    assert.equal(current.overdraftAsOf, 'current');
  });
});

test('_buildContasData: usa relatório dedicado e preserva escopo das contas', async () => {
  let contasCalls = 0;
  let spendingCalls = 0;
  const mock = baseMockActual({
    fetchAccountsReport: month => {
      contasCalls += 1;
      return {
        month,
        accounts: {
          onBudget: [{ name: 'Conta teste', balance: 12500 }],
          offBudget: [],
        },
        scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: ['Conta fora do escopo'] },
      };
    },
    fetchMonthlySpendingReport: () => {
      spendingCalls += 1;
      throw new Error('relatório mensal não deve abastecer CONTAS');
    },
  });

  await withMockActual(mock, async ({ _buildContasData }) => {
    const result = _buildContasData('2026-06');
    assert.equal(contasCalls, 1);
    assert.equal(spendingCalls, 0);
    assert.equal(result.month, '2026-06');
    assert.deepEqual(result.scope, {
      source: 'AB_ACCOUNTS',
      omittedOpenAccounts: ['Conta fora do escopo'],
    });
    assert.equal(result.accounts.onBudget[0].name, 'Conta teste');
  });
});

test('_buildContasData: não apresenta limite atual como se fosse histórico', async () => {
  _clearFinancialProfiles();
  const config = require('../config/config.js');
  const prevContas = config.actualBudget.contas;
  config.actualBudget.contas = [{ id: 'cef', rotulo: 'Conta Corrente A', papel: 'corrente', chequeEspecial: 1000000 }];
  try {
    const mock = baseMockActual({
      fetchAccountsReport: month => ({
        month,
        accounts: { onBudget: [{ id: 'cef', name: 'Conta Corrente A', balance: 0 }], offBudget: [] },
        scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
      }),
    });
    await withMockActual(mock, async ({ _buildContasData }) => {
      const result = _buildContasData('2020-01');
      assert.equal(result.isCurrentMonth, false);
      assert.equal(result.overdraftAsOf, 'unavailable-historical');
      assert.equal(result.accounts.onBudget[0].financialProfile, null);
    });
  } finally {
    config.actualBudget.contas = prevContas;
  }
});

test('_buildContasData: pluggySync só true para conta configurada+ligada no mês corrente', async () => {
  _clearFinancialProfiles();
  const config = require('../config/config.js');
  const prevContas = config.actualBudget.contas;
  config.actualBudget.contas = [
    { id: 'cef', rotulo: 'Conta Corrente A', papel: 'corrente', pluggy: true },   // configurada + ligada
    { id: 'nub', rotulo: 'Conta B', papel: 'corrente', pluggy: true }, // configurada, NÃO ligada
    { id: 'car', rotulo: 'Carteira', papel: 'corrente' },             // não configurada
  ];
  const mock = baseMockActual({
    fetchAccountsReport: month => ({
      month,
      accounts: {
        onBudget: [
          { id: 'cef', name: 'Conta Corrente A', balance: 0, transactions: [], transactionCount: 0 },
          { id: 'nub', name: 'Conta B', balance: 0, transactions: [], transactionCount: 0 },
          { id: 'car', name: 'Carteira', balance: 0, transactions: [], transactionCount: 0 },
        ],
        offBudget: [],
      },
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] },
    }),
    listPluggyAccounts: () => [{ id: 'cef', name: 'Conta Corrente A', pluggyId: 'p-cef' }],
  });
  try {
    await withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
      const cur = _buildContasData(_currentMonth());
      const byId = Object.fromEntries(cur.accounts.onBudget.map(a => [a.id, a.pluggySync]));
      assert.equal(byId.cef, true, 'configurada e ligada → true');
      assert.equal(byId.nub, false, 'configurada mas não ligada → false');
      assert.equal(byId.car, false, 'não configurada → false');

      const hist = _buildContasData('2020-01');
      assert.equal(hist.accounts.onBudget.every(a => a.pluggySync === false), true,
        'mês histórico nunca oferece sync');
    });
  } finally {
    config.actualBudget.contas = prevContas;
  }
});

test('_resolveNetWorthHistory: formatos mistos → números (total, incluindo não-líquidas, sem USD)', () => {
  const { _resolveNetWorthHistory } = require('../daemon/pagedata.js');
  const raw = {
    '2026-05': 500000, // legado: número puro (já era o total)
    '2026-06': { balances: { 'Conta B': 100000, 'Imóvel': 900000, 'Conta em Dólar (USD)': 999999 } },
  };
  assert.deepEqual(_resolveNetWorthHistory(raw), { '2026-05': 500000, '2026-06': 1000000 });
});

test('_resolveNetWorthHistory: histórico ausente → {}', () => {
  const { _resolveNetWorthHistory } = require('../daemon/pagedata.js');
  assert.deepEqual(_resolveNetWorthHistory(undefined), {});
  assert.deepEqual(_resolveNetWorthHistory(null), {});
});

test('_buildDashboardData: erro ao computar dailyBudget degrada para null (não lança)', async () => {
  await withMockActual(
    // Os agendamentos do mês (salário da Agenda, zonas) são lidos no mesmo bloco.
    baseMockActual({ fetchPendingMonthSchedules: () => { throw new Error('boom'); } }),
    async ({ _buildDashboardData, _currentMonth }) => {
      const result = await _buildDashboardData(_currentMonth());
      assert.equal(result.dailyBudget, null);
    },
  );
});

test('_buildDashboardData: dailyBudget negativo preserva o sinal (sem Math.abs)', async () => {
  await withMockActual(
    baseMockActual({
      fetchDailyBudgetTracking: () => ({
        mode: 'tracking', perDay: null, available: -150000, daysRemaining: 30,
        components: { bankBalance: 0, commitments: 150000, bills: 0, aportes: 0, essentials: 0, margin: null },
      }),
    }),
    async ({ _buildDashboardData, _currentMonth }) => {
      const result = await _buildDashboardData(_currentMonth());
      assert.equal(result.dailyBudget.available, -150000);
      assert.equal(result.dailyBudget.perDay, null, 'sem folga não há teto diário');
    },
  );
});

// ─── _buildHorizonteData (Fase C) ─────────────────────────────────────────

function baseMockActualHorizonte(overrides = {}) {
  return {
    fetchScheduleOccurrences: () => [],
    fetchBig4History: async () => ({
      history: [
        { year: 2026, month: 5, monthKey: '2026-05', income: 800000, receivedIncome: 800000, partial: false,
          fixed: { amount: 300000, pct: 38, ok: true, target: 50 },
          investment: { amount: 40000, pct: 5, ok: true, target: 5 },
          savings: { amount: 40000, pct: 5, ok: true, target: 5 },
          guiltFree: { amount: 150000, pct: 19, ok: true, target: 30 } },
        { year: 2026, month: 6, monthKey: '2026-06', income: 800000, receivedIncome: 800000, partial: true,
          fixed: { amount: 150000, pct: 19, ok: true, target: 50 },
          investment: { amount: 20000, pct: 3, ok: false, target: 5 },
          savings: { amount: 20000, pct: 3, ok: false, target: 5 },
          guiltFree: { amount: 70000, pct: 9, ok: true, target: 30 } },
      ],
      avgIncome: 800000,
      avgFixed: { pct: 28, amount: 225000, okRate: 100, target: 50 },
      avgInvestment: { pct: 4, amount: 30000, okRate: 50, target: 5 },
      avgSavings: { pct: 4, amount: 30000, okRate: 50, target: 5 },
      avgGuiltFree: { pct: 14, amount: 110000, okRate: 100, target: 30 },
      adherenceScore: 87, streak: 2, okCount: 7, maxOk: 8, hasGuiltFree: true,
    }),
    fetchAvgMonthlySpending: () => 490000,
    fetchPendingMonthSchedules: () => [],
    fetchCashOpeningBalance: () => 2000000,
    fetchMonthlyProjection: () => ({
      total: { income: 0, expense: 1750000, net: 0 },
    }),
    computeOneMonthAhead,
    fetchDebtService: () => ({
      ratio: 0.8, debtMonthly: 496000, incomeMonthly: 620000,
      incomeMonths: [{ month: '2026-06', received: 980000 }], items: [], notMonthly: [],
      reference: { ratio: 0.2885, month: '2026-06', series: 29034 },
    }),
    computeReserveHealth: async () => ({
      name: 'Economias', currentBalance: 2000000, currentMonths: 4.08, targetMonths: 6,
      targetAmount: 2940000, pct: 68, complete: false, gapAmount: 940000, gapMonths: 1.92, avgSpending: 490000,
    }),
    ...overrides,
  };
}

test('_buildHorizonteData: retorna big4/reserve/oneMonthAhead com os shapes esperados', async () => {
  await withMockActual(baseMockActualHorizonte(), async ({ _buildHorizonteData }) => {
    const result = await _buildHorizonteData();
    assert.equal(result.big4.history.length, 2);
    assert.equal(result.big4.adherenceScore, 87);
    assert.equal(result.reserve.pct, 68);
  });
});

// O Fôlego, o veredito de sobrevivência e o "Suficiente" saíram em v2.197.0:
// os três liam patrimônio líquido, que desconta empréstimo e parcela futura de
// cartão, e ficavam presos em zero por anos. Nada do payload pode ressuscitá-los.
test('_buildHorizonteData: payload não carrega runway, survival nem enough', async () => {
  await withMockActual(baseMockActualHorizonte(), async ({ _buildHorizonteData }) => {
    const result = await _buildHorizonteData();
    // `creditEnd` não é o Fôlego de volta: é a data em que caixa + cheque
    // especial acabam com os eventos de 60 dias, a mesma do cabeçalho da Projeção.
    // `cashOutlook` é o resumo do saldo bancário até o salário (card Agendamentos);
    // `pendencias`, a lista do bloco de mesmo nome.
    assert.deepEqual(Object.keys(result).sort(),
      ['big4', 'cashOutlook', 'creditEnd', 'debtService', 'oneMonthAhead', 'pendencias', 'reserve']);
  });
});

// Caixa de hoje −R$ 20 (dívida de cartão incluída) e R$ 30 de folga até o piso.
const LIVE_POSITION = {
  saldoTotal: -2000, caixa: -1000, limiteTotal: 4000, limiteUsado: 1000, limiteLivre: 3000,
  liquidezDisponivel: 3000, contas: [],
};
test('_buildHorizonteData: a posição viva corta no dia seguinte, inclusive na virada de mês e de ano', async t => {
  for (const [now, cutoff] of [
    ['2026-08-31T12:00:00', 20260901],
    ['2026-12-31T12:00:00', 20270101],
  ]) {
    t.mock.timers.enable({ apis: ['Date'], now: new Date(now) });
    let lido = null;
    await withMockActual(baseMockActualHorizonte({
      fetchFinancialPosition: asOf => { lido = asOf; return LIVE_POSITION; },
      fetchProjecaoCaixa: () => [],
    }), async ({ _buildHorizonteData }) => { await _buildHorizonteData(); });
    t.mock.timers.reset();
    assert.equal(lido, cutoff, `agora ${now}`);
  }
});

// Saldo bancário por conta (T2): contas da posição viva, eventos antes do filtro
// de perímetro, faturas do cartão e o próximo salário. Em 12/10/2026 a fatura
// fechada em 28/09 vence em 15/10; o ciclo aberto fecha em 28/10 e vence em
// 15/11 (domingo e feriado), pago até 16/11.
const CASH_NOW = '2026-10-12T12:00:00';
const CASH_POSITION = { ...LIVE_POSITION, contas: [
  { id: 'banco-t2', name: 'Conta Sintética', balance: 100000, tipo: 'caixa', limite: 20000 },
  { id: 'cartao-t2', name: 'Cartão Sintético', balance: -62000, tipo: 'cartao', limite: null },
  { id: 'cartao-sem-fatura', name: 'Cartão Sem Fatura', balance: -9000, tipo: 'cartao', limite: null },
] };
const CASH_EVENTS = [
  { id: 'rent', kind: 'schedule', name: 'Aluguel', date: '2026-10-20', originalDueDate: '2026-10-20',
    amount: -80000, account: 'banco-t2', categoryId: 'c_casa', overdue: false },
  { id: 'sal', kind: 'schedule', name: 'Salário', date: '2026-10-25', originalDueDate: '2026-10-25',
    amount: 300000, account: 'banco-t2', categoryId: 'c_sal', overdue: false },
  { id: 'assinatura', kind: 'schedule', name: 'Assinatura', date: '2026-10-22', originalDueDate: '2026-10-22',
    amount: -3000, account: 'cartao-t2', categoryId: 'c_lazer', overdue: false },
];
function cashMock(overrides = {}) {
  const { nextSalarySchedule } = require('../actual/budget.js');
  const { billsStore, normalizeBill } = require('../actual');
  billsStore.recordBatch({ attemptedAt: new Date(CASH_NOW).toISOString(), failures: new Map(),
    successes: new Map([['cartao-t2', [normalizeBill({ id: 'b-t2', closingDate: '2026-09-28',
      dueDate: '2026-10-15', totalAmount: 500, payments: [] })]]]) });
  return {
    fetchFinancialPosition: () => CASH_POSITION,
    fetchProjecaoCaixa: () => [],
    fetchAccountCashEvents: () => CASH_EVENTS,
    fetchSalaryCategoryIds: () => new Set(['c_sal']),
    nextSalarySchedule,
    fetchCardCyclePurchases: (_id, fromInt, toInt) => cyclePurchases(fromInt === 20260928 && toInt === 20261028 ? 12000 : 0),
    fetchClosedBillTotals: () => ({ purchases: 0, purchaseCount: 0, payments: 0 }),
    balanceCheckStore: { read: () => ({ checkedAt: new Date(CASH_NOW).toISOString(), streak: 2,
      drifts: [{ id: 'banco-t2', name: 'Conta Sintética', diff: -1500 }] }) },
    fetchManualDebtFreshness: () => [
      { id: 'divida-t2', rotulo: 'Empréstimo Sintético', lastEntryDate: '2026-08-20', daysSince: 53, stale: true }],
    ...overrides,
  };
}

test('_buildHorizonteData: pendências compõem os produtores, uma vez cada, e a fonte que falha não some', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(CASH_NOW) });
  const debit = t.mock.method(debitSource, 'listUncapturedDebits', () => [
    { id: 'compra', accountId: 'banco-t2', accountName: 'Conta Sintética', date: '2026-10-11', amount: -1250 },
  ]);
  await withMockActual(baseMockActualHorizonte(cashMock()), async ({ _buildHorizonteData }) => {
    const { pendencias } = await _buildHorizonteData();
    assert.deepEqual(pendencias.unchecked, []);
    assert.deepEqual(pendencias.items, [
      { source: 'saldo', id: 'saldo:banco-t2', accountId: 'banco-t2', name: 'Conta Sintética', amount: -1500, date: '2026-10-12' },
      { source: 'divida', id: 'divida:divida-t2', accountId: 'divida-t2', name: 'Empréstimo Sintético',
        date: '2026-08-20', days: 53 },
      { source: 'fatura', id: 'fatura:cartao-t2:2026-10-15', accountId: 'cartao-t2', name: 'Cartão Sintético',
        amount: 50000, date: '2026-10-15', estimated: false },
      { source: 'projecao', id: 'projecao:cartao-sem-fatura', accountId: 'cartao-sem-fatura', name: 'Cartão Sem Fatura' },
      { source: 'debito-sem-captura', id: 'debito:compra', accountId: 'banco-t2', name: 'Conta Sintética',
        date: '2026-10-11', amount: -1250 },
    ]);
    assert.equal(debit.mock.callCount(), 1);
    assert.deepEqual(debit.mock.calls[0].arguments, ['2026-10-12']);
  });
  debit.mock.mockImplementation(() => { throw new Error('capturas boom'); });
  await withMockActual(baseMockActualHorizonte(cashMock({
    balanceCheckStore: { read: () => { throw new Error('store boom'); } },
    fetchAccountCashEvents: () => { throw new Error('eventos boom'); },
  })), async ({ _buildHorizonteData }) => {
    const { pendencias } = await _buildHorizonteData();
    assert.deepEqual(pendencias.unchecked, ['saldo', 'projecao', 'debito-sem-captura']);
    assert.deepEqual(pendencias.items.map(item => item.source), ['divida']);
  });
});

test('_buildHorizonteData: agendamento sem categoria nos próximos 12 meses vira pendência; falha é não conferida', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(CASH_NOW) });
  t.mock.method(debitSource, 'listUncapturedDebits', () => []);
  const event = (name, amount, isIncome, transfer = false) => (
    { id: name, name, date: '2027-09-01', amount, isIncome, transfer });
  const scheduleOccurrences = t.mock.fn((/** @type {string} */ _to) => [event('Aluguel', -150000, null), event('Salário', 900000, 1),
    event('Resgate', 50000, null, true)]);
  await withMockActual(baseMockActualHorizonte(cashMock({ fetchScheduleOccurrences: scheduleOccurrences })),
    async ({ _buildHorizonteData }) => {
      const { pendencias } = await _buildHorizonteData();
      assert.deepEqual(pendencias.items.filter(item => item.source === 'agendamento-sem-categoria'),
        [{ source: 'agendamento-sem-categoria', id: 'agendamento-sem-categoria', count: 1,
          entries: [{ id: 'Aluguel', name: 'Aluguel', amount: -150000, date: '2027-09-01' }] }]);
    });
  assert.equal(scheduleOccurrences.mock.calls[0].arguments[0], '2027-10-12');
  await withMockActual(baseMockActualHorizonte(cashMock({
    fetchScheduleOccurrences: () => { throw new Error('agendamentos boom'); },
  })), async ({ _buildHorizonteData }) => {
    const { pendencias } = await _buildHorizonteData();
    assert.deepEqual(pendencias.unchecked, ['agendamento-sem-categoria']);
  });
});

// Sino da topbar: o mesmo retrato que o Dashboard montava no cliente, agora
// pronto no servidor — crédito (fim e atenção), pendências e "sem categoria".
test('_buildAlertasData: fatos de crédito, pendências e sem categoria, de hoje, sem o /api/dashboard', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(CASH_NOW) });
  t.mock.method(debitSource, 'listUncapturedDebits', () => []);
  await withMockActual(baseMockActualHorizonte(cashMock({
    fetchMonthlySpendingReport: () => ({
      accounts: { onBudget: [{ id: 'banco-t2', name: 'Conta Sintética', balance: 100000 },
        { id: 'cartao-t2', name: 'Cartão Sintético', balance: -62000, transactions: [{ id: 'x' }] }], offBudget: [] },
      unplanned: { uncategorized: { count: 2, total: 1500 } },
    }),
  })), async ({ _buildAlertasData }) => {
    const result = await _buildAlertasData();
    assert.deepEqual(result.creditEnd, { date: '2026-10-20', exhausted: false, disponivel: 120000 });
    assert.deepEqual(result.uncategorized, { count: 2, total: 1500 });
    assert.equal(result.month, '2026-10', 'o link do alerta reabre o mês da contagem');
    assert.deepEqual(result.pendencias.items.map(item => item.source), ['saldo', 'divida', 'fatura', 'projecao']);
    assert.deepEqual(result.pendencias.unchecked, []);
    assert.ok(result.credit === null || typeof result.credit.count === 'number');
    assert.equal(result.generatedAt, new Date(CASH_NOW).toISOString());
    assert.equal(JSON.stringify(result).includes('transactions'), false, 'só fatos: nada de lançamentos da conta');
  });
});

test('_buildAlertasData: automação, configuração, sincronização e plano também viram fatos do sino', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(CASH_NOW) });
  const spending = {
    accounts: { onBudget: [{ id: 'banco-t2', name: 'Conta Sintética', balance: 100000 }], offBudget: [] },
    unplanned: { total: 5000, zeroBudget: [{ name: 'Mercado', spent: 2000 }], uncategorized: { count: 2, total: 3000 } },
    overBudget: { total: 1200, categories: [{ name: 'Lazer', excess: 1200, budgeted: 5000 }] },
    classification: {
      enabled: { fixed: true, guiltFree: true }, configured: { fixed: true, guiltFree: true },
      unmatched: { fixed: ['Cinema'], guiltFree: [] }, overlaps: [], coverage: { pct: 100 },
    },
    budgetSemantics: { mode: 'tracking', available: true },
  };
  await withMockActual(baseMockActualHorizonte(cashMock({ fetchMonthlySpendingReport: () => spending })),
    async ({ _buildAlertasData }) => {
      const result = await _buildAlertasData({
        readImportRulesStatus: () => ({
          proposalCounts: { new: 3, conflict: 2 },
          proposalCountsByConfidence: { new: { high: 3, medium: 0, low: 0 }, conflict: { high: 2, medium: 0, low: 0 } },
        }),
        inspectLocalImports: () => ({ status: 'divergent', anomalies: [] }),
        state: { lastPluggyImport: '2026-10-10T10:00:00Z', pluggyLastError: 'timeout',
          pluggyLastErrorAt: '2026-10-11T10:00:00Z', lastBudgetDownload: '2026-10-12T10:00:00Z',
          budgetDownloadLastError: 'boom', budgetDownloadLastErrorAt: '2026-10-09T10:00:00Z' },
      });
      assert.deepEqual(result.automation, { newProposals: 3, conflicts: 2, integrity: true });
      assert.deepEqual(result.configuration, { blocked: 0 });
      assert.equal(result.sync.pluggy, '2026-10-11T10:00:00Z');
      assert.equal(result.sync.budget, null, 'erro anterior ao último sucesso não vira alerta');
      assert.deepEqual(result.plan, {
        failed: false,
        exceeded: { count: 1, amount: 1200 },
        unplanned: { count: 1, amount: 2000 },
        overallocated: { count: 0, amount: 0 },
        drawdown: { count: 0, amount: 0 },
        configuration: true,
      }, 'só categorias sem orçamento; transações sem categoria ficam em Pendências');
      assert.equal(result.uncategorized.count, 2);
    });

  await withMockActual(baseMockActualHorizonte(cashMock({ fetchMonthlySpendingReport: () => spending })),
    async ({ _buildAlertasData }) => {
      const result = await _buildAlertasData({
        readImportRulesStatus: () => { throw new Error('status boom'); },
        inspectLocalImports: () => { throw new Error('integridade boom'); },
        state: {},
      });
      assert.deepEqual(result.automation, { newProposals: null, conflicts: null, integrity: null });
      assert.equal(result.sync.pluggy, null);
    });

  await withMockActual(baseMockActualHorizonte(cashMock({
    fetchMonthlySpendingReport: () => { throw new Error('relatório boom'); },
  })), async ({ _buildAlertasData }) => {
    const result = await _buildAlertasData({
      readImportRulesStatus: () => ({ proposalCounts: {} }),
      inspectLocalImports: () => ({ status: 'ok', anomalies: [] }),
      state: {},
    });
    assert.deepEqual(result.plan, { failed: true }, 'o Plano que não pôde ser lido não some');
    assert.equal(result.uncategorized, null);
    assert.equal(result.automation.newProposals, 0);
    assert.equal(result.automation.integrity, false);
  });
});

test('_buildAlertasData: agendamentos atrasados são de HOJE (quantidade e soma) e a falha vira não conferido', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(CASH_NOW) });
  const spending = { accounts: { onBudget: [], offBudget: [] }, unplanned: null };
  const deps = { readImportRulesStatus: () => ({ proposalCounts: {} }),
    inspectLocalImports: () => ({ status: 'ok', anomalies: [] }), state: {} };
  const atrasados = [{ id: 'a', amount: -12000, dueDate: '2026-09-28' }, { id: 'b', amount: -3050, dueDate: '2026-10-01' }];
  await withMockActual(baseMockActualHorizonte(cashMock({
    fetchMonthlySpendingReport: () => spending, fetchOverdueSchedules: () => atrasados,
  })), async ({ _buildAlertasData }) => {
    const result = await _buildAlertasData(deps);
    assert.deepEqual(result.overdue, { count: 2, amount: -15050, failed: false });
  });
  await withMockActual(baseMockActualHorizonte(cashMock({
    fetchMonthlySpendingReport: () => spending, fetchOverdueSchedules: () => { throw new Error('agenda boom'); },
  })), async ({ _buildAlertasData }) => {
    const result = await _buildAlertasData(deps);
    assert.deepEqual(result.overdue, { count: 0, amount: 0, failed: true });
  });
});

test('_buildAlertasData: automação conta só propostas e conflitos de alta confiança', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(CASH_NOW) });
  const readImportRulesStatus = () => ({
    proposalCounts: { new: 6, conflict: 4 },
    proposalCountsByConfidence: {
      new: { high: 2, medium: 3, low: 1 },
      conflict: { high: 1, medium: 2, low: 1 },
    },
  });
  await withMockActual(baseMockActualHorizonte(cashMock({ fetchMonthlySpendingReport: () => ({}) })),
    async ({ _buildAlertasData }) => {
      const result = await _buildAlertasData({ readImportRulesStatus, inspectLocalImports: () => ({ status: 'ok' }), state: {} });
      assert.equal(result.automation.newProposals, 2, 'média e baixa não entram no sino');
      assert.equal(result.automation.conflicts, 1, 'conflitos também contam só alta');
    });

  await withMockActual(baseMockActualHorizonte(cashMock({ fetchMonthlySpendingReport: () => ({}) })),
    async ({ _buildAlertasData }) => {
      const result = await _buildAlertasData({
        readImportRulesStatus: () => ({
          proposalCounts: { new: 5, conflict: 3 },
          proposalCountsByConfidence: {
            new: { high: 0, medium: 3, low: 2 },
            conflict: { high: 0, medium: 2, low: 1 },
          },
        }),
        inspectLocalImports: () => ({ status: 'ok' }), state: {},
      });
      assert.equal(result.automation.newProposals, 0);
      assert.equal(result.automation.conflicts, 0);
    });
});

test('_buildHorizonteData: creditEnd é a soma das contas bancárias, com a fatura, passando do limite', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(CASH_NOW) });
  const { creditEnd, accountCash } = require('../web/liquidez-model.js');
  await withMockActual(baseMockActualHorizonte(cashMock()), async ({ _buildHorizonteData, _liveLiquidity }) => {
    const result = await _buildHorizonteData();
    // 1.000 + 200 de limite; −500 (fatura, 15/10) − 800 (aluguel, 20/10) = −300, além do limite.
    // Sem a fatura o aluguel deixaria +200: é ela que traz a data.
    assert.deepEqual(result.creditEnd, { date: '2026-10-20', exhausted: false, disponivel: 120000,
      creditoEsgotadoHoje: false, creditoEsgotaNaJanela: true, primeiraDataEsgotamento: '2026-10-20',
      limiteConsiderado: 20000, motivo: null, cobertura: 'completa' });
    // A mesma regra que a Projeção aplica ao payload dela (`accountCash` vem de `_liveLiquidity`).
    assert.deepEqual(result.creditEnd, creditEnd(accountCash(_liveLiquidity(new Date()).accountCash).bank));
  });
});

test('_buildHorizonteData: creditEnd sem folga hoje é esgotado; sem leitura por conta é null', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(CASH_NOW) });
  const semFolga = { ...CASH_POSITION, contas: CASH_POSITION.contas.map(conta =>
    (conta.tipo === 'caixa' ? { ...conta, balance: -20000 } : conta)) };
  await withMockActual(baseMockActualHorizonte(cashMock({ fetchFinancialPosition: () => semFolga })),
    async ({ _buildHorizonteData }) => {
      assert.deepEqual((await _buildHorizonteData()).creditEnd, { date: null, exhausted: true, disponivel: 0,
        creditoEsgotadoHoje: true, creditoEsgotaNaJanela: false, primeiraDataEsgotamento: null,
        limiteConsiderado: 20000, motivo: null, cobertura: 'completa' });
    });
  for (const broken of [
    { fetchFinancialPosition: () => { throw new Error('posição boom'); } },
    { fetchAccountCashEvents: () => { throw new Error('eventos boom'); } },
  ]) {
    await withMockActual(baseMockActualHorizonte(cashMock(broken)), async ({ _buildHorizonteData }) => {
      assert.equal((await _buildHorizonteData()).creditEnd, null, 'sem trajetória não há data a afirmar');
    });
  }
});

test('_buildHorizonteData: cashOutlook leva a fatura sem pagador ao saldo bancário até o salário', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(CASH_NOW) });
  await withMockActual(baseMockActualHorizonte(cashMock()), async ({ _buildHorizonteData }) => {
    // 1.000 − 500 (fatura, 15/10) − 800 (aluguel, 20/10) = −300, antes do salário de 25/10.
    assert.deepEqual((await _buildHorizonteData()).cashOutlook, {
      until: '2026-10-25', untilSalary: true, salaryOverdue: false, minimum: -30000,
      minimumDate: '2026-10-20', negativeNow: false, firstDeficit: '2026-10-20', account: null,
      partial: true,
    });
  });
});

test('_buildHorizonteData: cashOutlook sem posição ou sem eventos é null, não saldo zero', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(CASH_NOW) });
  for (const broken of [
    { fetchFinancialPosition: () => { throw new Error('posição boom'); } },
    { fetchAccountCashEvents: () => { throw new Error('eventos boom'); } },
  ]) {
    await withMockActual(baseMockActualHorizonte(cashMock(broken)), async ({ _buildHorizonteData }) => {
      assert.equal((await _buildHorizonteData()).cashOutlook, null);
    });
  }
});

test('_buildForecastData: accountCash traz contas, faturas datadas, cartão sem data e o salário', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(CASH_NOW) });
  await withMockActual(baseMockActualForecast(cashMock()), async ({ _buildForecastData }) => {
    const { accountCash } = await _buildForecastData();
    assert.equal(accountCash.asOf, '2026-10-12');
    assert.equal(accountCash.end, '2026-12-11');
    assert.deepEqual(accountCash.accounts, CASH_POSITION.contas);
    // Allowlist: o navegador recebe só o que a visão por conta lê.
    assert.deepEqual(accountCash.events[0], {
      id: 'rent', kind: 'schedule', name: 'Aluguel', date: '2026-10-20', amount: -80000,
      originalDueDate: '2026-10-20', account: 'banco-t2',
      transferAccount: null, peerId: null, sourceOffbudget: false, sourceClosed: false, sourceMissing: false,
      catId: null, category: null, scheduleId: null, overdue: false,
    });
    assert.deepEqual(accountCash.events.map(event => event.id), ['rent', 'sal', 'assinatura']);
    // O ciclo aberto soma o que já está no razão (120) e o agendamento no cartão (30).
    assert.deepEqual(accountCash.cardBills, [
      { cardId: 'cartao-t2', name: 'Cartão Sintético', date: '2026-10-15', amount: 50000, estimated: false,
        cycle: 'closed', detail: null },
      { cardId: 'cartao-t2', name: 'Cartão Sintético', date: '2026-11-16', amount: 15000, estimated: true, cycle: 'open',
        detail: { state: 'open', start: '2026-09-29', end: '2026-10-28', posted: { count: 1, amount: 12000 },
          future: { count: 0, amount: 0 }, credits: { count: 0, amount: 0 },
          futureCredits: { count: 0, amount: 0 },
          scheduled: { count: 1, amount: 3000 },
          largest: { name: 'Compra sintética', amount: 12000 } } },
    ]);
    // Calendário do ciclo aberto, para a compra hipotética do cenário.
    assert.deepEqual(accountCash.cardCycles.map(cycle => [cycle.cardId, cycle.date]), [['cartao-t2', '2026-11-16']]);
    assert.deepEqual(accountCash.undatedCards, [{ id: 'cartao-sem-fatura', name: 'Cartão Sem Fatura' }]);
    assert.deepEqual(accountCash.salary,
      { id: 'sal', name: 'Salário', date: '2026-10-25', overdue: false, originalDueDate: '2026-10-25', payday: '2026-10-23' });
  });
  await withMockActual(baseMockActualForecast(cashMock({
    fetchAccountCashEvents: () => { throw new Error('eventos boom'); },
  })), async ({ _buildForecastData }) => {
    assert.equal((await _buildForecastData()).accountCash, null);
  });
});

test('_buildForecastData: scheduleId da prestação futura sobrevive à allowlist do caixa por conta', async t => {
  // O cenário acha as ocorrências do agendamento pelo `scheduleId`. Lançamento
  // futuro da prestação tem o id da transação: sem o `scheduleId`, a simulação
  // de dívida interna não enxerga as parcelas anteriores à amortização e erra
  // saldo, prazo e valor da parcela.
  t.mock.timers.enable({ apis: ['Date'], now: new Date(CASH_NOW) });
  const parcela = {
    id: 't-fin-1', kind: 'future-transaction', name: 'Dívida Imóvel', date: '2026-11-05',
    originalDueDate: '2026-11-05', amount: -90000, account: 'banco-t2',
    categoryId: 'casa', catId: 'casa', category: 'Casa', scheduleId: 's-fin', overdue: false,
  };
  await withMockActual(baseMockActualForecast(cashMock({
    fetchAccountCashEvents: () => CASH_EVENTS.concat([parcela]),
  })), async ({ _buildForecastData }) => {
    const { accountCash } = await _buildForecastData();
    const futura = accountCash.events.find(event => event.id === 't-fin-1');
    assert.ok(futura, 'a prestação futura chega à visão por conta');
    assert.equal(futura.scheduleId, 's-fin', 'a ocorrência continua ligada ao agendamento');
  });
});

test('_buildHorizonteData: cada bloco degrada para null independentemente em caso de erro', async () => {
  await withMockActual(
    baseMockActualHorizonte({
      fetchBig4History: async () => { throw new Error('big4 boom'); },
      computeReserveHealth: async () => { throw new Error('reserve boom'); },
    }),
    async ({ _buildHorizonteData }) => {
      const result = await _buildHorizonteData();
      assert.equal(result.big4, null);
      assert.ok(result.oneMonthAhead, 'oneMonthAhead não deveria ser afetado pelo erro em big4/reserve');
      assert.equal(result.reserve, null);
    },
  );
});

test('_buildHorizonteData: falha de reserve, oneMonthAhead ou debtService marca incomplete', async () => {
  await withMockActual(
    baseMockActualHorizonte({
      computeReserveHealth: async () => { throw new Error('reserve boom'); },
      fetchMonthlyProjection: () => { throw new Error('projeção boom'); },
      fetchDebtService: () => { throw new Error('divida boom'); },
    }),
    async ({ _buildHorizonteData }) => {
      const result = await _buildHorizonteData();
      assert.equal(result.incomplete, true);
      assert.deepEqual([...result.incompleteBlocks].sort(),
        ['debtService', 'oneMonthAhead', 'reserve']);
    },
  );
});

test('_buildSegurancaData: só reserva e mês à frente, sem big4, dívida ou liquidez', async () => {
  let big4 = false;
  let debt = false;
  let liquidity = false;
  const dates = require('../lib/dates.js');
  await withMockActual(baseMockActualHorizonte({
    fetchBig4History: async () => { big4 = true; throw new Error('não deveria'); },
    fetchDebtService: () => { debt = true; throw new Error('não deveria'); },
    fetchFinancialPosition: () => { liquidity = true; throw new Error('não deveria'); },
    fetchProjecaoCaixa: () => { liquidity = true; return []; },
  }), async ({ _buildSegurancaData }) => {
    const result = await _buildSegurancaData();
    assert.deepEqual(Object.keys(result).sort(), ['currentMonth', 'oneMonthAhead', 'reserve']);
    assert.equal(result.currentMonth, dates.monthKey(new Date()));
    assert.ok(result.reserve);
    assert.ok(result.oneMonthAhead);
    assert.equal(big4, false, 'não calcula histórico Big-4');
    assert.equal(debt, false, 'não calcula dívida na renda');
    assert.equal(liquidity, false, 'não calcula liquidez viva');
  });
});

test('_buildSegurancaData: mês do recorte e do mês à frente saem da mesma leitura do relógio', async () => {
  const relogio = relogioEmSequencia([
    new Date(2026, 6, 31, 23, 59, 59),
    new Date(2026, 7, 1, 0, 0, 1),
  ]);
  try {
    await withMockActual(baseMockActualHorizonte({
      loadBudgetContext: async () => ({ mode: 'tracking', snapshots: new Map() }),
    }), async ({ _buildSegurancaData }) => {
      const result = await _buildSegurancaData();
      assert.equal(result.currentMonth, '2026-07');
      assert.equal(result.oneMonthAhead.currentMonth, '2026-07',
        'o cálculo do mês à frente usa o mesmo mês do recorte');
      assert.equal(relogio.leituras(), 1, 'uma única leitura do relógio');
    });
  } finally {
    relogio.restore();
  }
});

test('_buildSegurancaData: bloco que falha marca incomplete sem derrubar o outro', async () => {
  await withMockActual(baseMockActualHorizonte({
    computeReserveHealth: async () => { throw new Error('reserva boom'); },
    fetchCashOpeningBalance: () => { throw new Error('caixa boom'); },
  }), async ({ _buildSegurancaData }) => {
    const result = await _buildSegurancaData();
    assert.equal(result.incomplete, true);
    assert.deepEqual([...result.incompleteBlocks].sort(), ['oneMonthAhead', 'reserve']);
    assert.equal(result.reserve, null);
    assert.equal(result.oneMonthAhead, null);
  });
});

test('_buildHorizonteData: oneMonthAhead computa a cobertura com o caixa inicial', async () => {
  const dates = require('../lib/dates.js');
  const currentMonth = new Date();
  const currentMonthStr = `${currentMonth.getFullYear()}-${String(currentMonth.getMonth() + 1).padStart(2, '0')}`;
  const [year, monthNumber] = currentMonthStr.split('-').map(Number);
  const expectedFirstDayInt = dates.abDateInt(new Date(year, monthNumber - 1, 1));
  let openingCallArgs = null;
  await withMockActual(
    baseMockActualHorizonte({
      loadBudgetContext: async () => ({ mode: 'envelope', snapshots: new Map() }),
      fetchCashOpeningBalance: (...args) => {
        openingCallArgs = args;
        return 2000000;
      },
    }),
    async ({ _buildHorizonteData }) => {
      const result = await _buildHorizonteData();
      assert.ok(result.oneMonthAhead, 'oneMonthAhead ausente do payload');
      assert.equal(result.oneMonthAhead.achieved, true);
      assert.equal(result.oneMonthAhead.coveragePct, 2000000 / 1750000);
      assert.equal(result.oneMonthAhead.openingBalance, 2000000);
      assert.equal(result.oneMonthAhead.projectedExpenses, 1750000);
      assert.equal(result.oneMonthAhead.currentMonth, currentMonthStr);
      assert.equal(result.oneMonthAhead.currentMonthLabel, undefined, 'cache financeiro não recebe nomes localizados de mês');
      assert.equal(result.oneMonthAhead.hasPrevIncome, undefined);
      assert.equal(result.oneMonthAhead.budgetMode, 'envelope');
      assert.equal(openingCallArgs[1], expectedFirstDayInt,
        'o corte do caixa inicial é o 1º dia do mês corrente');
    },
  );
});

test('_buildHorizonteData: debtService vem do módulo e degrada para null sozinho', async () => {
  await withMockActual(baseMockActualHorizonte(), async ({ _buildHorizonteData }) => {
    const result = await _buildHorizonteData();
    assert.equal(result.debtService.ratio, 0.8);
  });
  await withMockActual(
    baseMockActualHorizonte({ fetchDebtService: () => { throw new Error('divida boom'); } }),
    async ({ _buildHorizonteData }) => {
      const result = await _buildHorizonteData();
      assert.equal(result.debtService, null);
      assert.ok(result.reserve, 'reserve não deveria ser afetado');
    },
  );
});

test('_buildHorizonteData: oneMonthAhead degrada para null sem derrubar os demais', async () => {
  await withMockActual(
    baseMockActualHorizonte({
      fetchCashOpeningBalance: () => { throw new Error('opening boom'); },
    }),
    async ({ _buildHorizonteData }) => {
      const result = await _buildHorizonteData();
      assert.equal(result.oneMonthAhead, null);
      assert.ok(result.reserve, 'reserve não deveria ser afetado');
      assert.ok(result.big4, 'big4 não deveria ser afetado');
    },
  );
});

// ─── _buildMesData (Fase D: campo expenseFlow) ────────────────────────

function baseMockActualRelatorios(overrides = {}) {
  const projection = {
    actual: { income: 100000, expense: 30000, net: 70000 },
    forecast: { income: 50000, expense: 20000, net: 30000 },
    total: { income: 150000, expense: 50000, net: 100000 },
    byDay: new Map([[8, {
      income: 0, expense: 20000,
      actual: { income: 0, expense: 0 },
      forecast: { income: 0, expense: 20000 },
    }]]),
    entradas: 150000, saidas: 50000, liquido: 100000,
  };
  return {
    fetchDailyTimeline: () => ({ days: [], projection }),
    fetchProjecaoMes: () => ({ entradas: 0, saidas: 0, liquido: 0 }),
    fetchExpenseFlowForMonth: () => ({
      income: [{ source: 'Salário', account: 'CC', value: 500000 }],
      spending: [{ account: 'CC', group: 'Moradia', value: 150000 }],
      category: [{ group: 'Moradia', category: 'Aluguel', value: 150000 }],
      totals: { income: 500000, expense: 150000 },
      buckets: { Moradia: 'fixed' },
    }),
    fetchMonthSummary: () => ({
      month: '2020-01',
      label: 'Jan/20',
      savingsRate: null,
      fixedRatioPct: null,
      incomeEffective: 0,
      investSpent: 0,
      reservaSpent: 0,
    }),
    computeSavingsRateTarget: cfg => Math.round(((cfg?.investmentRatioMin ?? 0.05) + (cfg?.savingsRatioMin ?? 0.05)) * 100),
    ...overrides,
  };
}

test('_buildMesData não envia a projeção nem budgetSemantics, e não lê o contexto de orçamento', async () => {
  let legacyCalls = 0;
  await withMockActual(
    baseMockActualRelatorios({
      fetchProjecaoMes: () => { legacyCalls++; return { entradas: -1, saidas: -1, liquido: -1 }; },
      loadBudgetContext: () => { throw new Error('/api/mes não lê o contexto de orçamento'); },
    }),
    async ({ _buildMesData, _currentMonth }) => {
      const result = await _buildMesData(_currentMonth());
      assert.equal('projecaoMes' in result, false);
      assert.equal('budgetSemantics' in result, false);
      assert.equal('projection' in result.timeline, false, 'a projeção não vai duplicada na timeline');
      assert.equal('incomplete' in result, false, 'resposta completa não carrega a marca');
      assert.equal(legacyCalls, 0);
    },
  );
});

test('_buildMesData: falha da timeline é registrada e marca a resposta como parcial', async t => {
  const written = [];
  t.mock.method(process.stderr, 'write', chunk => { written.push(String(chunk)); return true; });
  await withMockActual(
    baseMockActualRelatorios({ fetchDailyTimeline: () => { throw new Error('timeline quebrou'); } }),
    async ({ _buildMesData, _currentMonth }) => {
      const result = await _buildMesData(_currentMonth());
      assert.equal(result.timeline, null);
      assert.equal(result.incomplete, true);
      assert.ok(result.expenseFlow, 'o outro bloco segue na resposta');
    },
  );
  assert.ok(written.some(line => line.includes('timeline quebrou')), 'a causa vai para o log');
});

test('_buildMesData: falha do "Para onde foi" marca a resposta como parcial', async t => {
  t.mock.method(process.stderr, 'write', () => true);
  await withMockActual(
    baseMockActualRelatorios({ fetchExpenseFlowForMonth: () => { throw new Error('fluxo quebrou'); } }),
    async ({ _buildMesData, _currentMonth }) => {
      const result = await _buildMesData(_currentMonth());
      assert.equal(result.expenseFlow, null);
      assert.equal(result.incomplete, true);
      assert.ok(result.timeline, 'o outro bloco segue na resposta');
    },
  );
});

test('_buildMesData marca o feriado no dia, com o nome da lista oficial', async () => {
  const { feriadosStore } = require('../lib/feriados.js');
  const before = feriadosStore.read();
  feriadosStore.write({ schemaVersion: 2, years: { 2026: { fetchedAt: '2026-10-05T12:00:00.000Z', dates: [
    { date: '2026-10-12', name: 'Nossa Sr.ª Aparecida - Padroeira do Brasil' },
  ] } } });
  try {
    await withMockActual(
      baseMockActualRelatorios({
        fetchDailyTimeline: () => ({ month: '2026-10', days: [
          { day: 11, date: '2026-10-11' }, { day: 12, date: '2026-10-12' },
        ] }),
      }),
      async ({ _buildMesData }) => {
        const { timeline } = await _buildMesData('2026-10');
        assert.deepEqual(timeline.days.map(d => [d.date, d.holiday]), [
          ['2026-10-11', null],
          ['2026-10-12', 'Nossa Sr.ª Aparecida - Padroeira do Brasil'],
        ]);
      },
    );
    await withMockActual(
      baseMockActualRelatorios({
        fetchDailyTimeline: () => ({ month: '2031-11', days: [{ day: 20, date: '2031-11-20' }] }),
      }),
      async ({ _buildMesData }) => {
        const { timeline } = await _buildMesData('2031-11');
        assert.equal(timeline.days[0].holiday, null, 'sem lista oficial do ano, nenhuma marca inventada');
      },
    );
  } finally {
    feriadosStore.write(before);
  }
});

test('_buildMesData não emite projeção em mês passado', async () => {
  await withMockActual(baseMockActualRelatorios(), async ({ _buildMesData }) => {
    const result = await _buildMesData('2020-01');
    assert.equal('projection' in result.timeline, false);
  });
});

test('_buildMesData: pede o fluxo recortado (sem category, pillars e buckets) e marca partial', async () => {
  const calls = [];
  const slimFlow = {
    income: [{ source: 'Salário', account: 'CC', value: 500000 }],
    spending: [{ account: 'CC', group: 'Moradia', value: 150000 }],
    totals: { income: 500000, expense: 150000 },
  };
  await withMockActual(
    baseMockActualRelatorios({ fetchExpenseFlowForMonth: (month, options) => { calls.push(options); return slimFlow; } }),
    async ({ _buildMesData }) => {
      const result = await _buildMesData('2020-01');
      assert.deepEqual(calls, [{ neutral: true, slim: true }]);
      assert.deepEqual(result.expenseFlow, { ...slimFlow, partial: false });
      for (const key of ['category', 'pillars', 'buckets']) assert.equal(key in result.expenseFlow, false);
    },
  );
});

test('_buildMesData: propaga fixedRatioMax do config (fonte única da meta de fixos)', async () => {
  await withMockActual(baseMockActualRelatorios(), async ({ _buildMesData }) => {
    const result = await _buildMesData('2020-01');
    assert.equal(result.fixedRatioMax, require('../config/config.js').actualBudget.fixedRatioMax);
  });
});

// A meta da taxa de poupança é POR MÊS (o aporte agendado daquele mês sobre a
// receita-base dele), então ela viaja dentro de `resumo`/`meses` e não como uma
// chave de topo — uma constante da página afirmaria a mesma meta para os seis
// meses da série.
test('_buildMesData: não publica savingsRateTarget de topo (a meta é por mês)', async () => {
  await withMockActual(baseMockActualRelatorios(), async ({ _buildMesData }) => {
    const result = await _buildMesData('2020-01');
    assert.equal('savingsRateTarget' in result, false);
    assert.equal('investmentRatioMin' in result, false);
    assert.equal('savingsRatioMin' in result, false);
  });
});

test('_buildMesData: expenseFlow degrada para null sem lançar em caso de erro', async () => {
  await withMockActual(
    baseMockActualRelatorios({ fetchExpenseFlowForMonth: () => { throw new Error('boom'); } }),
    async ({ _buildMesData }) => {
      const result = await _buildMesData('2020-01');
      assert.equal(result.expenseFlow, null);
    },
  );
});

test('_buildMesData: não calcula o resumo que nenhum consumidor lê', async () => {
  let summaryCalls = 0;
  await withMockActual(
    baseMockActualRelatorios({
      fetchMonthSummary: () => {
        summaryCalls++;
        throw new Error('não deveria ser chamado');
      },
    }),
    async ({ _buildMesData }) => {
      const result = await _buildMesData('2020-01');
      assert.equal(summaryCalls, 0, 'fetchMonthSummary é trabalho perdido em cada cache miss');
      assert.equal('resumo' in result, false);
    },
  );
});

// ─── _buildForecastData (projeção 60 dias) ─────────────────────────────────────

function baseMockActualForecast(overrides = {}) {
  return {
    fetchFutureInstallments: () => ({ amount: 0, count: 0, months: [] }),
    fetchBudgetForecastData: () => ({ /* opaco — shapeForecastForWeb cuida do resto */ }),
    shapeForecastForWeb: (_data, _cfg, saldoBase, saldoHoje) => ({
      kpis: { saldoBase, saldoHoje }, months: [], cumulative: [], groups: [], oneoffs: [], divergences: [],
    }),
    fetchProjecaoCaixa: () => ([
      { date: '2026-07-10', name: 'Cartão', amount: -200000, cumulative: -200000 },
    ]),
    computeNetWorthProjection: () => null,
    fetchOffBudgetProjectionInputs: () => ({ anchor: 0, drift: 0, accounts: [] }),
    fetchCashOpeningBalance: () => 0,
    fetchFinancialPosition: asOfExclusive => ({
      asOfExclusive, saldoTotal: 0, caixa: 0,
      limiteTotal: 0, limiteUsado: 0, limiteLivre: 0, liquidezDisponivel: 0,
      contas: [],
    }),
    fetchAccountBalanceByRole: () => null,
    // Painel do cenário: sem dívida nem evento é leitura completa, não falha.
    fetchScenarioDebts: () => [],
    fetchSalaryCategoryIds: () => new Set(),
    fetchAccountCashEvents: () => [],
    nextSalarySchedule: require('../actual/budget.js').nextSalarySchedule,
    ...overrides,
  };
}

async function withFrozenDate(date, fn) {
  const RealDate = global.Date;
  const frozen = new RealDate(date.getTime());
  global.Date = new Proxy(RealDate, {
    construct(target, args) {
      return Reflect.construct(target, args.length ? args : [frozen.getTime()]);
    },
  });
  try { return await fn(); }
  finally { global.Date = RealDate; }
}

test('_buildForecastData: sem a lista de meses, o ano civil fica ausente', async () => {
  await withMockActual(baseMockActualForecast({}), async ({ _buildForecastData }) => {
    assert.equal((await _buildForecastData()).anoCivil, null);
  });
});

test('_buildForecastData: inclui projecao (60 dias)', async () => {
  await withMockActual(baseMockActualForecast(), async ({ _buildForecastData }) => {
    const result = await _buildForecastData();
    assert.equal(result.projecao.length, 1);
    assert.equal(result.projecao[0].name, 'Cartão');
  });
});

test('_buildForecastData: parcelas futuras vêm do razão, sem alterar os cálculos da projeção', async () => {
  const summary = { amount: 40000, count: 2, months: [{ month: '2026-12', amount: 40000, count: 2 }] };
  let accountIds;
  await withMockActual(baseMockActualForecast({
    fetchFutureInstallments: ids => { accountIds = ids; return summary; },
  }), async ({ _buildForecastData }) => {
    const result = await _buildForecastData();
    assert.deepEqual(result.futureInstallments, summary);
    assert.deepEqual(accountIds, require('../config/config.js').actualBudget.accounts.map(account => account.id));
    assert.equal(result.projecao[0].amount, -200000);
  });
});

test('_buildForecastData: falha das parcelas permanece null, distinta de zero, e preserva o resto', async () => {
  await withMockActual(baseMockActualForecast({
    fetchFutureInstallments: () => { throw new Error('indisponível'); },
  }), async ({ _buildForecastData }) => {
    const result = await _buildForecastData();
    assert.equal(result.futureInstallments, null);
    assert.equal(result.projecao.length, 1);
  });
});

test('_buildForecastData: pede o mês em curso mais 12 meses, com 12 meses de histórico', async () => {
  let captured = null;
  await withMockActual(
    baseMockActualForecast({
      fetchBudgetForecastData: (opts) => { captured = opts; return {}; },
    }),
    async ({ _buildForecastData }) => {
      await _buildForecastData();
      assert.ok(captured, 'fetchBudgetForecastData deve ser chamado com opts');
      assert.equal(captured.horizonMonths, 13);
      assert.equal(captured.nMonths, 12);
    },
  );
});

test('_buildForecastData: carrega snapshots pelo teto pedido, não só pela janela já recortada', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2025-05-31T23:59:59') });
  let loadedMonths = null;
  let calls = 0;
  const requested = [202509, 202510, 202511, 202512, 202601, 202602, 202603, 202604, 202605];
  await withMockActual(
    baseMockActualForecast({
      fetchBudgetForecastData: opts => {
        calls++;
        if (calls === 2) assert.equal(opts.budgetMode, 'envelope');
        return {
          histMonths: [202601, 202602, 202603, 202604],
          fcMonths: [202606],
          budgetContextMonths: [...requested, 202606],
        };
      },
      loadBudgetContext: async months => {
        loadedMonths = months;
        return { mode: 'envelope', snapshots: new Map() };
      },
    }),
    async ({ _buildForecastData }) => {
      await _buildForecastData();
      assert.deepEqual(loadedMonths, [
        '2025-09', '2025-10', '2025-11', '2025-12',
        '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06',
      ]);
      assert.equal(calls, 2, 'o snapshot recompõe a resposta canônica em uma segunda passagem');
    },
  );
});

test('_buildForecastData: projecao degrada graciosamente em caso de erro', async () => {
  await withMockActual(
    baseMockActualForecast({
      fetchProjecaoCaixa: () => { throw new Error('projecao boom'); },
    }),
    async ({ _buildForecastData }) => {
      const result = await _buildForecastData();
      assert.deepEqual(result.projecao, []);
      assert.equal(result.projecaoIndisponivel, true,
        'erro de leitura não pode parecer uma lista legitimamente vazia');
      assert.ok(result.kpis, 'o resto do payload de forecast não deve ser afetado');
      assert.equal(result.incomplete, true,
        'sem a marca, a resposta degradada ficaria guardada até o cache vencer');
    },
  );
});

test('_buildForecastData: falha da posição viva marca incomplete — não guardar o saldo degradado', async () => {
  await withMockActual(
    baseMockActualForecast({
      fetchFinancialPosition: () => { throw new Error('posição boom'); },
    }),
    async ({ _buildForecastData }) => {
      const result = await _buildForecastData();
      assert.equal(result.kpis.saldoIndisponivel, true);
      assert.equal(result.incomplete, true,
        'o aviso de indisponível não pode ser reaproveitado pelo cache da rota');
    },
  );
});

test('_buildForecastData: leituras completas não marcam incomplete', async () => {
  await withMockActual(baseMockActualForecast(), async ({ _buildForecastData }) => {
    const result = await _buildForecastData();
    assert.equal(result.incomplete, undefined,
      'marcar a resposta boa faria a rota recalcular sem necessidade');
  });
});

test('_buildForecastData: lista diária vazia é um estado legítimo, não erro', async () => {
  await withMockActual(
    baseMockActualForecast({ fetchProjecaoCaixa: () => [] }),
    async ({ _buildForecastData }) => {
      const result = await _buildForecastData();
      assert.deepEqual(result.projecao, []);
      assert.equal(result.projecaoIndisponivel, false);
    },
  );
});

test('_buildForecastData: usa uma posição viva datada e não publica nomes de contas', async () => {
  // As duas âncoras são diferentes de propósito: months[0] é o mês corrente
  // inteiro, então ancorar no saldo vivo contaria o realizado do mês duas vezes.
  let capturado = null;
  const positionCutoffs = [];
  const openingCutoffs = [];
  const livePosition = {
    asOfExclusive: 20260809,
    saldoTotal: 500000,
    caixa: 420000,
    limiteTotal: 100000,
    limiteUsado: 20000,
    limiteLivre: 80000,
    liquidezDisponivel: 520000,
    contas: [{ name: 'Conta privada', balance: 420000, tipo: 'caixa' }],
  };
  await withFrozenDate(new Date(2026, 7, 8, 12), async () => {
    await withMockActual(
      baseMockActualForecast({
        fetchCashOpeningBalance: (_db, asOfInt) => {
          openingCutoffs.push(asOfInt);
          return 480000;
        },
        fetchFinancialPosition: asOfExclusive => {
          positionCutoffs.push(asOfExclusive);
          return livePosition;
        },
        shapeForecastForWeb: (_data, _cfg, saldoBase, saldoHoje) => {
          capturado = { saldoBase, saldoHoje };
          return { kpis: { saldoBase, saldoHoje }, months: [], cumulative: [], groups: [], oneoffs: [], divergences: [] };
        },
      }),
      async ({ _buildForecastData }) => {
        const payload = await _buildForecastData();
        assert.deepEqual(positionCutoffs, [20260809],
          'uma única posição viva fecha amanhã, de forma calendar-safe');
        assert.deepEqual(openingCutoffs, [20260801], 'a âncora mensal usa somente corte explícito');
        assert.equal(capturado.saldoBase, 480000, 'série parte do fechamento do mês anterior');
        assert.equal(capturado.saldoHoje, livePosition.saldoTotal);
        assert.equal(payload.kpis.saldoHoje, livePosition.saldoTotal);
        assert.equal(payload.liquidez.liquidezDisponivel, livePosition.liquidezDisponivel);
        assert.equal(payload.liquidez.disponivel, livePosition.liquidezDisponivel,
          'alias de cache continua publicado');
        assert.equal(payload.liquidez.folgaCredito, livePosition.limiteLivre,
          'alias de cache continua publicado');
        assert.deepEqual(Object.keys(payload.liquidez).sort(), [
          'caixa', 'disponivel', 'folgaCredito', 'limiteLivre', 'limiteTotal',
          'limiteUsado', 'liquidezDisponivel',
        ]);
        assert.equal('contas' in payload.liquidez, false, 'nomes de contas são privados');
        assert.equal(payload.asOf, '2026-08-08');
        assert.equal(payload.projecaoFim, '2026-10-07');
      },
    );
  });
});

test('_buildForecastData: publica o saldo atual da conta Reserva no mesmo corte da posição viva', async () => {
  const cortes = [];
  await withFrozenDate(new Date(2026, 7, 8, 12), async () => {
    await withMockActual(
      baseMockActualForecast({
        fetchAccountBalanceByRole: (papel, asOfExclusive) => {
          cortes.push([papel, asOfExclusive]);
          return 2200000;
        },
      }),
      async ({ _buildForecastData }) => {
        const payload = await _buildForecastData();
        assert.deepEqual(cortes, [['reserva', 20260809]]);
        assert.equal(payload.kpis.reservaHoje, 2200000);
        assert.equal('contas' in payload, false, 'a lista de contas continua privada');
      },
    );
  });
});

test('_buildForecastData: saldo indisponível da Reserva permanece null', async () => {
  await withMockActual(
    baseMockActualForecast({ fetchAccountBalanceByRole: () => null }),
    async ({ _buildForecastData }) => {
      const payload = await _buildForecastData();
      assert.equal(payload.kpis.reservaHoje, null);
    },
  );
});

test('_buildForecastData: falha da posição viva mantém o mensal e não tenta saldo sem corte', async () => {
  let capturado = null;
  await withMockActual(
    baseMockActualForecast({
      fetchCashOpeningBalance: (_db, asOfInt) => {
        assert.equal(typeof asOfInt, 'number', 'não existe fallback sem corte');
        return 480000;
      },
      fetchFinancialPosition: () => { throw new Error('posição boom'); },
      shapeForecastForWeb: (_data, _cfg, saldoBase, saldoHoje) => {
        capturado = { saldoBase, saldoHoje };
        return {
          kpis: { saldoBase, saldoHoje },
          months: [{ ym: 202608, label: 'Ago', acumulado: 490000 }],
          cumulative: [490000], groups: [], oneoffs: [], divergences: [],
        };
      },
    }),
    async ({ _buildForecastData }) => {
      const result = await _buildForecastData();
      assert.deepEqual(capturado, { saldoBase: 480000, saldoHoje: null });
      assert.equal(result.kpis.saldoHoje, null);
      assert.equal(result.liquidez, null);
      assert.equal(result.months.length, 1, 'payload mensal continua disponível');
      assert.equal(result.kpis.saldoIndisponivel, true,
        'sem a flag a página rotularia "resultado do período" como "saldo projetado"');
    },
  );
});

test('_buildForecastData: falha da âncora mensal não transforma zero em saldoBase real', async () => {
  const livePosition = {
    asOfExclusive: 20260809,
    saldoTotal: 500000,
    caixa: 420000,
    limiteTotal: 100000,
    limiteUsado: 20000,
    limiteLivre: 80000,
    liquidezDisponivel: 520000,
    contas: [],
  };
  await withMockActual(
    baseMockActualForecast({
      fetchCashOpeningBalance: () => { throw new Error('âncora boom'); },
      fetchFinancialPosition: () => livePosition,
    }),
    async ({ _buildForecastData }) => {
      const result = await _buildForecastData();
      assert.equal(result.kpis.saldoBase, null,
        'zero seria uma âncora financeira inventada para os fechamentos mensais');
      assert.equal(result.kpis.saldoHoje, livePosition.saldoTotal,
        'a posição viva independente continua disponível');
      assert.equal(result.liquidez.liquidezDisponivel, livePosition.liquidezDisponivel);
      assert.equal(result.kpis.saldoIndisponivel, true);
    },
  );
});

test('_buildForecastData: inclui netWorthProjection vindo de computeNetWorthProjection', async () => {
  const sentinel = {
    labels: ['Jul/26', 'Ago/26'], values: [80000000, 80150000],
    parts: { anchorCash: 0, anchorOffBudget: 80000000, drift: 150000,
      aporteCatIds: [], budgetCoverage: [true] },
  };
  await withMockActual(
    baseMockActualForecast({ computeNetWorthProjection: () => sentinel }),
    async ({ _buildForecastData }) => {
      const result = await _buildForecastData();
      assert.deepEqual(result.netWorthProjection, sentinel);
    },
  );
});

// A âncora off-budget tem que usar o MESMO corte do saldoBase (1º dia do mês
// corrente). Ancorar em datas diferentes soma um caixa de ontem com um imóvel de
// hoje e chama o resultado de patrimônio.
test('_buildForecastData: âncora off-budget usa o mesmo corte do saldoBase', async () => {
  const cortes = [];
  await withMockActual(
    baseMockActualForecast({
      fetchCashOpeningBalance: (_db, asOf) => { cortes.push(['caixa', asOf]); return 0; },
      fetchOffBudgetProjectionInputs: (asOf) => {
        cortes.push(['offbudget', asOf]);
        return { anchor: 0, drift: 0, accounts: [] };
      },
    }),
    async ({ _buildForecastData }) => {
      await _buildForecastData();
      const caixa = cortes.find(c => c[0] === 'caixa');
      const off = cortes.find(c => c[0] === 'offbudget');
      assert.ok(caixa && off, 'as duas âncoras foram lidas');
      assert.equal(off[1], caixa[1]);
    },
  );
});

test('_buildForecastData: netWorthProjection degrada para null em caso de erro, sem afetar o resto do payload', async () => {
  await withMockActual(
    baseMockActualForecast({
      computeNetWorthProjection: () => { throw new Error('net worth boom'); },
    }),
    async ({ _buildForecastData }) => {
      const result = await _buildForecastData();
      assert.equal(result.netWorthProjection, null);
      assert.ok(result.kpis, 'o resto do payload de forecast não deve ser afetado');
    },
  );
});

// ─── netWorthHistory na janela do histórico ──────────────────────────────────

const pagedata = require('../daemon/pagedata.js');
const { esquecerDocumentos } = require('./_documentos.js');

test('históricos de patrimônio e poupança ficam dentro da janela inclusiva', () => {
  const raw = {
    '2026-02': { balances: { Investimentos: 1000000, Economias: 2000000 } },
    '2026-03': { balances: { Investimentos: 1100000, Economias: 2000000 } },
    '2026-04': { balances: { Investimentos: 1200000, Economias: 2000000 } },
    '2026-05': { balances: { Investimentos: 1300000, Economias: 2000000 } },
    '2026-06': { balances: { Investimentos: 1400000, Economias: 2000000 } },
    '2026-07': { balances: { Investimentos: 1500000, Economias: 2000000 } },
    '2026-08': { balances: { Investimentos: 1600000, Economias: 2000000 } },
    '2026-09': { balances: { Investimentos: 1000000, Economias: 2000000 } },
  };
  const expected = {
    '2026-03': 3100000,
    '2026-04': 3200000,
    '2026-05': 3300000,
    '2026-06': 3400000,
    '2026-07': 3500000,
    '2026-08': 3600000,
  };
  assert.deepEqual(pagedata._resolveNetWorthHistory(raw, '2026-03', '2026-08'), expected);
});


// ─── _buildHistoricoData (agenda do mês) ─────────────────────────────────────

function baseMockActualHistorico(overrides = {}) {
  return {
    fetchHistoricoCompleto: () => ({
      meses: [], grade: { label: '', months: [], incomeSources: [], buckets: [] },
    }),
    fetchXfersFlowHistory: () => ([]),
    fetchCashBalanceHistory: () => ([]),
    fetchReservaBalanceHistory: () => ([]),
    fetchTodaySchedules: async () => ([
      { id: 's1', name: 'Netflix', amount: -3990, date: '2026-07-02' },
    ]),
    // Shape real de fetchOverdueSchedules (projeção da timeline): dueDate/daysLate
    // já prontos, SEM date — não confundir com o shape de fetchTodaySchedules.
    fetchOverdueSchedules: async () => ([
      { id: 's2', name: 'Aluguel', amount: -150000, dueDate: '2026-06-28', daysLate: 18 },
    ]),
    fetchPendingMonthSchedules: () => ([
      { name: 'Cartão', date: '2026-07-10', amount: -200000 },
    ]),
    computeSavingsRateTarget: () => 10,
    fetchContributionCategoryIds: () => new Set(),
    computeSpendConcentration: () => null,
    computeSpendTrend: () => null,
    ...overrides,
  };
}

test('_buildHistoricoData ancora meses e fluxos técnicos no mês solicitado', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-15T12:00:00') });
  const calls = [];
  await withMockActual(
    baseMockActualHistorico({
      fetchHistoricoCompleto: (...args) => {
        calls.push(['historico', ...args]);
        return { meses: [], grade: { label: '', months: [], incomeSources: [], buckets: [] } };
      },
      fetchXfersFlowHistory: (...args) => { calls.push(['xfers', ...args]); return []; },
      fetchCashBalanceHistory: (...args) => { calls.push(['saldos', ...args]); return []; },
      fetchReservaBalanceHistory: (...args) => { calls.push(['reserva', ...args]); return []; },
    }),
    async ({ _buildHistoricoData }) => {
      await _buildHistoricoData('2026-04');
      // A âncora tem de ser a MESMA nas quatro: o card "Saldo acumulado", a
      // grade e os outros cards da seção precisam falar do mesmo período.
      assert.deepEqual(calls, [
        ['historico', 12, '2026-04'],
        ['xfers', 12, '2026-04'],
        ['saldos', 12, '2026-04', undefined, { closings: undefined }],
        ['reserva', 12, '2026-04'],
      ]);
    },
  );
});

// A projeção de 10 anos mantém o ALVO de aporte do mês corrente — o mesmo
// `budgeted` que o Plano julga e a folga diária reserva, não uma leitura própria
// da agenda (que ignoraria o piso percentual).
test('_buildHistoricoData: horizonte longo usa o alvo de aporte do mês corrente', async () => {
  const pedidos = [];
  let recebido = null;
  await withMockActual(
    baseMockActualHistorico({
      fetchMonthlySpendingReport: (month, _db, scheduledIncome) => {
        pedidos.push([month, scheduledIncome]);
        return { investimento: { budgeted: 50000 }, reserva: { budgeted: 80000 } };
      },
      sumScheduledIncome: () => 0,
      computeLongHorizon: (opts) => { recebido = opts; return null; },
    }),
    async ({ _buildHistoricoData }) => {
      await _buildHistoricoData('2026-04');
      assert.equal(pedidos.length, 1);
      assert.equal(pedidos[0][0], require('../lib/dates.js').monthKey(new Date()), 'o alvo é do mês corrente');
      assert.equal(recebido.monthlyAporteCents, 130000);
    },
  );
});

test('_buildHistoricoData: saldos vai no payload e degrada sozinho, sem zerar os outros cards', async () => {
  await withMockActual(
    baseMockActualHistorico({
      fetchHistoricoCompleto: () => ({
        meses: [{ month: '2026-04', label: 'Abr/26' }],
        grade: { label: '', months: [], incomeSources: [], buckets: [] },
      }),
      fetchCashBalanceHistory: () => ([{ month: '2026-04', label: 'Abr/26', saldo: 250000 }]),
    }),
    async ({ _buildHistoricoData }) => {
      const result = await _buildHistoricoData('2026-04');
      assert.deepEqual(result.saldos, [{ month: '2026-04', label: 'Abr/26', saldo: 250000 }]);
    },
  );

  await withMockActual(
    baseMockActualHistorico({
      fetchHistoricoCompleto: () => ({
        meses: [{ month: '2026-04', label: 'Abr/26' }],
        grade: { label: '', months: [], incomeSources: [], buckets: [] },
      }),
      fetchCashBalanceHistory: () => { throw new Error('sqlite ilegível'); },
    }),
    async ({ _buildHistoricoData }) => {
      const result = await _buildHistoricoData('2026-04');
      assert.deepEqual(result.saldos, [], 'falha no saldo vira card vazio, não erro de página');
      assert.equal(result.meses.length, 1, 'os outros cards continuam de pé');
    },
  );
});

test('_buildHistoricoData marca série que falhou e não a vende como vazio legítimo', async () => {
  const fails = {
    fetchXfersFlowHistory: () => { throw new Error('xfers ilegível'); },
    fetchCashBalanceHistory: () => { throw new Error('saldos ilegível'); },
    fetchReservaBalanceHistory: () => { throw new Error('reserva ilegível'); },
    computeSpendConcentration: () => { throw new Error('concentração ilegível'); },
  };
  await withMockActual(
    baseMockActualHistorico({
      fetchHistoricoCompleto: () => ({
        meses: [{ month: '2026-04', label: 'Abr/26', hasData: true }],
        grade: { label: '', months: [], incomeSources: [], buckets: [] },
      }),
      ...fails,
    }),
    async ({ _buildHistoricoData }) => {
      const result = await _buildHistoricoData('2026-04');
      assert.deepEqual(result.unavailableBlocks, ['transferencias', 'saldos', 'reservaSaldos', 'concentracao']);
      assert.deepEqual(result.xfers, []);
      assert.deepEqual(result.saldos, []);
      assert.deepEqual(result.reservaSaldos, []);
      assert.equal(result.concentracao, null);
      assert.equal(result.meses.length, 1, 'os outros blocos continuam de pé');
    },
  );

  await withMockActual(
    baseMockActualHistorico({
      fetchHistoricoCompleto: () => ({
        meses: [{ month: '2026-04', label: 'Abr/26', hasData: true }],
        grade: { label: '', months: [], incomeSources: [], buckets: [] },
      }),
    }),
    async ({ _buildHistoricoData }) => {
      const result = await _buildHistoricoData('2026-04');
      assert.deepEqual(result.unavailableBlocks, [], 'série vazia legítima não é indisponível');
    },
  );
});

test('_buildHistoricoData limita snapshots aos mesmos doze meses inclusivos de meses', async () => {
  const months = [
    '2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02',
    '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08',
  ];
  const netWorthHistory = Object.fromEntries(
    ['2025-08', ...months, '2026-09'].map((month, index) => [
      month,
      { balances: { Investimentos: 1000000 + index * 100000, Economias: 2000000 } },
    ]),
  );
  await withMockLoadState({ netWorthHistory }, () => withMockActual(
    baseMockActualHistorico({
      fetchHistoricoCompleto: () => ({
        meses: months.map(month => ({ month, label: month })),
        grade: { label: '', months: [], incomeSources: [], buckets: [] },
      }),
    }),
    async ({ _buildHistoricoData }) => {
      const result = await _buildHistoricoData('2026-08');
      assert.deepEqual(Object.keys(result.netWorthHistory), months);
      assert.equal(Object.keys(result.netWorthHistory).length, 12);
    },
  ));
});

test('_buildHistoricoData alinha séries auxiliares à janela efetivamente disponível', async () => {
  const availableMonths = ['2026-01', '2026-02', '2026-03', '2026-04'];
  const queriedMonths = ['2025-12', ...availableMonths];
  let concentrationOptions = null;
  await withMockActual(
    baseMockActualHistorico({
      fetchHistoricoCompleto: () => ({
        meses: availableMonths.map(month => ({ month, label: month, hasData: true })),
        grade: {
          label: 'Jan/26–Abr/26',
          months: availableMonths.map(month => ({ month, label: month })),
          incomeSources: [],
          buckets: [],
        },
      }),
      fetchXfersFlowHistory: () => queriedMonths.map(month => ({ month, label: month, byCategory: {} })),
      fetchCashBalanceHistory: () => queriedMonths.map(month => ({ month, label: month, saldo: 1 })),
      fetchReservaBalanceHistory: () => queriedMonths.map(month => ({ month, label: month, saldo: 2 })),
      computeSpendConcentration: options => {
        concentrationOptions = options;
        return { windowMonths: options.months };
      },
    }),
    async ({ _buildHistoricoData }) => {
      const result = await _buildHistoricoData('2026-04');
      assert.equal(result.windowMonths, 4);
      assert.deepEqual(result.xfers.map(item => item.month), availableMonths);
      assert.deepEqual(result.saldos.map(item => item.month), availableMonths);
      assert.deepEqual(result.reservaSaldos.map(item => item.month), availableMonths);
      assert.equal(result.concentracao.windowMonths, 4);
      assert.equal(concentrationOptions.months, 4);
    },
  );
});

test('_buildHistoricoData: Concentração e Tendência incluem o mês fechado selecionado', async () => {
  // referenceDate é limite exclusivo (`date < início do mês dele`): com a grade
  // terminando em set/2025 inclusive, o limite é 1º/out/2025.
  const months = [
    '2024-10', '2024-11', '2024-12', '2025-01', '2025-02', '2025-03',
    '2025-04', '2025-05', '2025-06', '2025-07', '2025-08', '2025-09',
  ];
  let conc = null;
  let trend = null;
  await withMockActual(
    baseMockActualHistorico({
      fetchHistoricoCompleto: () => ({
        meses: months.map(month => ({ month, label: month, hasData: true })),
        grade: { label: '', months: [], incomeSources: [], buckets: [] },
      }),
      computeSpendConcentration: options => { conc = options; return null; },
      computeSpendTrend: options => { trend = options; return null; },
    }),
    async ({ _buildHistoricoData }) => {
      await _buildHistoricoData('2025-09');
      for (const options of [conc, trend]) {
        assert.equal(options.referenceDate.getFullYear(), 2025);
        assert.equal(options.referenceDate.getMonth(), 9, 'limite exclusivo = 1º de outubro');
        assert.equal(options.referenceDate.getDate(), 1);
      }
      assert.equal(conc.months, 12);
    },
  );
});

test('_buildHistoricoData: mês corrente mantém o limite no 1º dia do mês corrente', async () => {
  let conc = null;
  await withMockActual(
    baseMockActualHistorico({
      fetchHistoricoCompleto: () => ({
        meses: [{ month: '2026-01', label: 'x', hasData: true }],
        grade: { label: '', months: [], incomeSources: [], buckets: [] },
      }),
      computeSpendConcentration: options => { conc = options; return null; },
      computeSpendTrend: () => null,
    }),
    async ({ _buildHistoricoData }) => {
      await _buildHistoricoData();
      const now = new Date();
      assert.equal(conc.referenceDate.getFullYear(), now.getFullYear());
      assert.equal(conc.referenceDate.getMonth(), now.getMonth());
      assert.equal(conc.referenceDate.getDate(), 1);
    },
  );
});

// ─── _buildAgenda (serve o Dashboard desde que "mês corrente" migrou p/ lá) ──

test('_buildAgenda: hoje/atrasados/restanteMes', async () => {
  await withMockActual(baseMockActualHistorico(), async ({ _buildAgenda }) => {
    const agenda = await _buildAgenda();
    assert.equal(agenda.hoje.length, 1);
    assert.equal(agenda.hoje[0].name, 'Netflix');
    assert.equal(agenda.atrasados.length, 1);
    assert.equal(agenda.atrasados[0].daysLate, 18);
    assert.equal(agenda.restanteMes.length, 1);
    assert.equal(agenda.incomplete, false);
  });
});

test('_buildAgenda: atrasados usa dueDate (não next_date) como date — regressão do TypeError em _schedRow', async () => {
  await withMockActual(baseMockActualHistorico(), async ({ _buildAgenda }) => {
    const agenda = await _buildAgenda();
    const [atrasado] = agenda.atrasados;
    assert.equal(atrasado.date, '2026-06-28', 'date deve vir de dueDate, não de next_date (inexistente nesse shape)');
    assert.notEqual(atrasado.date, undefined);
  });
});

test('_buildAgenda: só a vencida que um pagamento deixou pendente é pagável', async () => {
  const { scheduleOccurrencesStore } = require('../actual/schedule-occurrences.js');
  const overdue = ['deixada', 'outra'].map(id => (
    { id, name: id, dueDate: '2026-06-28', amount: -100, daysLate: 4, divergence: true }));
  scheduleOccurrencesStore.record(
    { scheduleId: 'deixada', date: '2026-06-28', status: 'pendente', source: 'inferida' });
  await withMockActual(
    baseMockActualHistorico({ fetchOverdueSchedules: async () => overdue }),
    async ({ _buildAgenda }) => {
      const { atrasados } = await _buildAgenda();
      assert.deepEqual(atrasados.map(row => row.payable === true), [true, false]);
    },
  );
});

test('_buildAgenda: a pendente de sábado, em Próximos no domingo, é pagável', async () => {
  const { scheduleOccurrencesStore } = require('../actual/schedule-occurrences.js');
  const upcoming = ['deixada-sabado', 'outra-sabado'].map(id => ({ id, name: id,
    date: '2026-06-29', originalDueDate: '2026-06-27', amount: -100, overdue: false,
    divergence: true }));
  scheduleOccurrencesStore.record({ scheduleId: 'deixada-sabado', date: '2026-06-27',
    status: 'pendente', source: 'inferida' });
  await withMockActual(
    baseMockActualHistorico({ fetchPendingMonthSchedules: () => upcoming }),
    async ({ _buildAgenda }) => {
      const { restanteMes } = await _buildAgenda(undefined, '2026-06-28');
      assert.deepEqual(restanteMes.map(row => row.payable === true), [true, false]);
    },
  );
});

test('_buildAgenda: do grupo Xfers, só o aporte configurado leva categoria na linha', async () => {
  await withMockActual(
    baseMockActualHistorico({
      fetchTodaySchedules: async () => ([
        { id: 'apt', name: 'Aporte Investimentos', amount: -90000, date: '2026-07-02' },
        { id: 'cap', name: 'Parcela', amount: -50000, date: '2026-07-02' },
      ]),
      fetchOverdueSchedules: async () => [],
      fetchPendingMonthSchedules: () => [],
      fetchScheduleCategories: () => ({
        apt: { category: 'Investimentos', catId: 'c-inv', group: '🔄 Xfers' },
        cap: { category: 'Empréstimos', group: '🔄 Xfers' },
      }),
      fetchContributionCategoryIds: () => new Set(['c-inv']),
    }),
    async ({ _buildAgenda }) => {
      const agenda = await _buildAgenda();
      const byId = Object.fromEntries(agenda.hoje.map(row => [row.id, row]));
      assert.equal(byId.apt.category, 'Investimentos', 'aporte configurado mostra a categoria');
      assert.equal(byId.apt.group, '🔄 Xfers');
      assert.equal(byId.cap.category, null, 'o resto do grupo técnico não aparece');
    },
  );
});

test('_buildAgenda: preserva duas ocorrências do mesmo schedule — caso Beneficiário Exemplo', async () => {
  await withMockActual(
    baseMockActualHistorico({
      fetchOverdueSchedules: async () => ([
        {
          id: 'sched_recorrente', occurrenceId: 'sched_recorrente@2026-07-15',
          name: 'Plano de Saúde Exemplo - Beneficiário Exemplo', amount: 60000,
          dueDate: '2026-07-15', daysLate: 36,
        },
        {
          id: 'sched_recorrente', occurrenceId: 'sched_recorrente@2026-08-15',
          name: 'Plano de Saúde Exemplo - Beneficiário Exemplo', amount: 60000,
          dueDate: '2026-08-15', daysLate: 5,
        },
      ]),
    }),
    async ({ _buildAgenda }) => {
      const agenda = await _buildAgenda();
      const recorrentes = agenda.atrasados.filter(s => s.id === 'sched_recorrente');
      assert.deepEqual(recorrentes.map(s => ({
        occurrenceId: s.occurrenceId, date: s.date, amount: s.amount,
      })), [
        { occurrenceId: 'sched_recorrente@2026-07-15', date: '2026-07-15', amount: 60000 },
        { occurrenceId: 'sched_recorrente@2026-08-15', date: '2026-08-15', amount: 60000 },
      ]);
      assert.equal(recorrentes.reduce((sum, s) => sum + s.amount, 0), 120000,
        'Agenda deve somar R$ 1.200,00');
    },
  );
});

test('_buildAgenda: restanteMes não duplica schedule já presente em hoje', async (t) => {
  t.mock.timers.enable({
    apis: ['Date'],
    now: new Date('2026-07-27T12:00:00'),
  });
  const { todayStr } = require('../lib/utils.js');
  const today = todayStr();
  await withMockActual(
    baseMockActualHistorico({
      fetchTodaySchedules: async () => ([
        { id: 's1', name: 'iCloud', amount: -990, date: today },
      ]),
      fetchPendingMonthSchedules: () => ([
        { name: 'iCloud', date: today, amount: -990 },
        { name: 'Cartão', date: '2026-07-28', amount: -200000 },
      ]),
    }),
    async ({ _buildAgenda }) => {
      const agenda = await _buildAgenda();
      assert.equal(agenda.hoje.length, 1);
      assert.equal(agenda.hoje[0].name, 'iCloud');
      assert.equal(agenda.restanteMes.length, 1);
      assert.equal(agenda.restanteMes[0].name, 'Cartão');
    },
  );
});

test('_buildAgenda: bucket degrada para lista vazia em caso de erro, sem zerar os outros', async () => {
  await withMockActual(
    baseMockActualHistorico({
      fetchTodaySchedules: async () => { throw new Error('agenda boom'); },
    }),
    async ({ _buildAgenda }) => {
      const agenda = await _buildAgenda();
      assert.deepEqual(agenda.hoje, []);
      assert.equal(agenda.atrasados.length, 1, 'atrasados segue populado');
      assert.equal(agenda.restanteMes.length, 1, 'restanteMes segue populado');
      assert.equal(agenda.incomplete, true, 'falha parcial não pode passar por agenda vazia');
    },
  );
});

// ─── _buildTransacoesData ──────────────────────────────────────────────────

function baseMockActualTransacoes(overrides = {}) {
  return {
    fetchMonthTransactions: (_month) => [
      {
        id: 't1', date: '2026-06-30', amount: -15000, description: 'Supermercado',
        categoryName: 'Comida', accountName: 'Test Account', currency: 'BRL',
        offBudget: false, transferAccount: null,
      },
      {
        id: 't2', date: '2026-06-28', amount: -20000, description: 'Transferência',
        categoryName: null, accountName: 'Conta', currency: 'BRL',
        offBudget: false, transferAccount: 'Poupança',
      },
      {
        id: 't3', date: '2026-06-25', amount: -5000, description: 'Conta desconhecida',
        categoryName: null, accountName: 'Test Account', currency: 'BRL',
        offBudget: false, transferAccount: null,
      },
      {
        id: 't4', date: '2026-06-24', amount: -3000, description: 'Fora do escopo',
        categoryName: null, accountName: 'Conta não configurada', currency: 'BRL',
        offBudget: false, transferAccount: null,
      },
    ],
    ...overrides,
  };
}

test('_buildTransacoesData: devolve o mês corrente do servidor', async () => {
  await withMockActual(baseMockActualTransacoes(), async ({ _buildTransacoesData, _currentMonth }) => {
    const result = await _buildTransacoesData('2026-06');
    assert.equal(result.currentMonth, _currentMonth());
  });
});

test('_buildTransacoesData: fora do mês em andamento não há revisão — reviewCounts null', async () => {
  await withMockActual(baseMockActualTransacoes(), async ({ _buildTransacoesData }) => {
    const result = await _buildTransacoesData('2026-06');
    assert.equal(result.transactions.length, 4);
    assert.equal(result.reviewCounts, null);
    assert.equal('uncategorizedCount' in result, false, 'o campo morto saiu');
  });
});

test('_buildTransacoesData: no mês em andamento conta as pendências das duas revisões', async () => {
  const config = require('../config/config.js');
  const previous = config.actualBudget.accounts;
  config.actualBudget.accounts = [{ id: 'brl', name: 'Conta BRL' }, { id: 'off', name: 'Investimentos' }];
  /** @type {string[][]} */
  const contasPedidas = [];
  try {
    await withMockActual(baseMockActualTransacoes({
      getOnBudgetAccountIds: async () => new Set(['brl']),
      filterOnBudgetAccounts: (accounts, ids) => accounts.filter(account => ids.has(account.id)),
      fetchEditLockCodes: ids => new Map(ids.map(id => [id, null])),
      fetchCurrentMonthUncategorized: async accounts => {
        contasPedidas.push(accounts.map(account => account.id));
        return [{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }];
      },
      extractPayeeCandidates: accounts => {
        contasPedidas.push(accounts.map(account => account.id));
        return [{ id: 'p1' }];
      },
    }), async ({ _buildTransacoesData, _currentMonth }) => {
      const result = await _buildTransacoesData(_currentMonth());
      assert.deepEqual(result.reviewCounts, { category: 3, payee: 1 });
      assert.deepEqual(contasPedidas, [['brl'], ['brl']], 'mesmas contas que a revisão usa');
    });
  } finally {
    config.actualBudget.accounts = previous;
  }
});

test('_buildTransacoesData: contagem que falha vira null e não derruba a lista', async () => {
  await withMockActual(baseMockActualTransacoes({
    getOnBudgetAccountIds: async () => { throw new Error('banco ilegível'); },
  }), async ({ _buildTransacoesData, _currentMonth }) => {
    const result = await _buildTransacoesData(_currentMonth());
    assert.equal(result.transactions.length, 4);
    assert.equal(result.reviewCounts, null);
  });
});

test('_buildTransacoesData: recorte recente traz todas as de hoje e completa até cinco, sem revisões', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T12:00:00Z') });
  const row = (id, date) => ({
    id, date, amount: -1000, description: id, categoryName: null,
    accountName: 'Conta', currency: 'BRL', offBudget: false, transferAccount: null,
  });
  await withMockActual(baseMockActualTransacoes({
    fetchMonthTransactions: () => [
      row('today-1', '2026-06-15'), row('today-2', '2026-06-15'), row('today-3', '2026-06-15'),
      row('yesterday', '2026-06-14'), row('older', '2026-06-13'), row('too-old', '2026-06-12'),
      row('future', '2026-06-16'),
    ],
    getOnBudgetAccountIds: async () => { throw new Error('não deveria contar revisões'); },
  }), async ({ _buildTransacoesData }) => {
    const result = await _buildTransacoesData('2026-06', true);
    assert.deepEqual(result.transactions.map(transaction => transaction.id),
      ['today-1', 'today-2', 'today-3', 'yesterday', 'older']);
    assert.equal(result.today, '2026-06-15',
      'a data do recorte vai na resposta para o cliente não filtrar pelo relógio dele');
    assert.equal('reviewCounts' in result, false, 'o Dashboard ignora as revisões');
  });
});

test('_buildTransacoesData: mês e dia do recorte saem da mesma leitura do relógio', async () => {
  const relogio = relogioEmSequencia([
    new Date(2026, 6, 31, 23, 59, 59),
    new Date(2026, 7, 1, 0, 0, 1),
  ]);
  try {
    await withMockActual(baseMockActualTransacoes(), async ({ _buildTransacoesData }) => {
      const result = await _buildTransacoesData('2026-07', true);
      assert.equal(result.currentMonth, '2026-07');
      assert.equal(result.today, '2026-07-31');
      assert.equal(result.today.slice(0, 7), result.currentMonth);
      assert.equal(relogio.leituras(), 1, 'uma única leitura do relógio');
    });
  } finally {
    relogio.restore();
  }
});

test('_buildTransacoesData: recorte recente não corta um dia cheio de transações', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T12:00:00Z') });
  const row = id => ({
    id, date: '2026-06-15', amount: -1000, description: id, categoryName: null,
    accountName: 'Conta', currency: 'BRL', offBudget: false, transferAccount: null,
  });
  const today = Array.from({ length: 7 }, (_, index) => row('today-' + index));
  await withMockActual(baseMockActualTransacoes({
    fetchMonthTransactions: () => [...today, { ...row('yesterday'), date: '2026-06-14' }],
  }), async ({ _buildTransacoesData }) => {
    const result = await _buildTransacoesData('2026-06', true);
    assert.deepEqual(result.transactions.map(transaction => transaction.id),
      today.map(transaction => transaction.id));
  });
});

test('_buildTransacoesData: mês sem transações retorna lista vazia', async () => {
  await withMockActual(
    baseMockActualTransacoes({ fetchMonthTransactions: (_month) => [] }),
    async ({ _buildTransacoesData }) => {
      const result = await _buildTransacoesData('2020-01');
      assert.deepEqual(result.transactions, []);
      assert.equal(result.reviewCounts, null);
    },
  );
});

// ─── _buildMonthRangeData ────────────────────────────────────────────────────

/** Mês `n` meses depois do mês em andamento. @param {number} n */
function monthsAhead(n) {
  const { nextMonth } = require('../lib/format-shared.js');
  let month = require('../lib/dates.js').monthKey(new Date());
  for (let step = 0; step < n; step++) month = nextMonth(month);
  return month;
}

test('_buildMonthRangeData: min vem de fetchEarliestTxnMonth, max é o mês corrente', async () => {
  await withMockActual(
    { fetchEarliestTxnMonth: () => '2024-03', fetchLatestTxnMonth: () => '2024-03', readLatestBudgetMonth: () => '2024-03' },
    async ({ _buildMonthRangeData, _currentMonth }) => {
      const result = _buildMonthRangeData();
      assert.deepEqual(result, {
        min: '2024-03', max: _currentMonth(),
        maxByPage: { transacoes: _currentMonth(), dashboard: _currentMonth(), plano: _currentMonth() },
      });
    },
  );
});

test('_buildMonthRangeData: base vazia (null) usa o mês corrente como min também', async () => {
  await withMockActual(
    { fetchEarliestTxnMonth: () => null, fetchLatestTxnMonth: () => null, readLatestBudgetMonth: () => null },
    async ({ _buildMonthRangeData, _currentMonth }) => {
      const result = _buildMonthRangeData();
      assert.deepEqual(result, {
        min: _currentMonth(), max: _currentMonth(),
        maxByPage: { transacoes: _currentMonth(), dashboard: _currentMonth(), plano: _currentMonth() },
      });
    },
  );
});

// `max` continua sendo o mês em andamento, que é onde param as páginas sem mês
// futuro. Transações vai até o último lançamento; o Plano até o último mês
// orçado; o Dashboard, que mostra agendamentos, até o maior dos dois.
test('_buildMonthRangeData: teto de Transações pelo lançamento, do Plano pelo orçado, do Dashboard pelo maior', async () => {
  await withMockActual(
    {
      fetchEarliestTxnMonth: () => '2024-03',
      fetchLatestTxnMonth: () => monthsAhead(2),
      readLatestBudgetMonth: () => monthsAhead(5),
    },
    async ({ _buildMonthRangeData, _currentMonth }) => {
      const result = _buildMonthRangeData();
      assert.equal(result.max, _currentMonth());
      assert.deepEqual(result.maxByPage,
        { transacoes: monthsAhead(2), dashboard: monthsAhead(5), plano: monthsAhead(5) });
    },
  );
  await withMockActual(
    {
      fetchEarliestTxnMonth: () => '2024-03',
      fetchLatestTxnMonth: () => monthsAhead(4),
      readLatestBudgetMonth: () => null,
    },
    async ({ _buildMonthRangeData }) => {
      assert.deepEqual(_buildMonthRangeData().maxByPage,
        { transacoes: monthsAhead(4), dashboard: monthsAhead(4), plano: monthsAhead(0) },
        'sem orçado, o Dashboard vale o lançamento e o Plano fica no mês em andamento');
    },
  );
});

// Agendamento se repete sem fim e o orçado pode ir longe: Dashboard e Plano
// param em 12 meses à frente. Transações não tem limite — lista o que existe.
test('_buildMonthRangeData: teto do Dashboard e do Plano limitado a 12 meses à frente', async () => {
  await withMockActual(
    {
      fetchEarliestTxnMonth: () => '2024-03',
      fetchLatestTxnMonth: () => monthsAhead(20),
      readLatestBudgetMonth: () => monthsAhead(30),
    },
    async ({ _buildMonthRangeData }) => {
      assert.deepEqual(_buildMonthRangeData().maxByPage,
        { transacoes: monthsAhead(20), dashboard: monthsAhead(12), plano: monthsAhead(12) });
    },
  );
});

// ─── Mês futuro no Dashboard e em /api/mes ───────────────────────────────────

test('_buildDashboardData: mês futuro leva só o agendado — sem relatório de gasto, saldo ou agenda de hoje', async () => {
  const forbidden = name => () => { throw new Error(`${name} não pode ser lido em mês futuro`); };
  await withMockActual(
    {
      fetchMonthlySpendingReport: forbidden('fetchMonthlySpendingReport'),
      fetchPendingMonthSchedules: forbidden('fetchPendingMonthSchedules'),
      fetchMonthlyProjection: month => ({
        month,
        actual: { income: 0, expense: 0, net: 0 },
        // `net` é receita − despesa: o aporte de 88132 e o empréstimo de 50000
        // ficam no técnico, sem entrar no resultado.
        forecast: { income: 900000, expense: 17500, technical: -138132, net: 882500 },
        total: { income: 900000, expense: 17500, technical: -138132, net: 882500 },
        scheduledBefore: 0,
      }),
      fetchMonthKnownEvents: () => [
        { id: 's1', kind: 'schedule', name: 'Salário', date: '2099-01-05', amount: 900000,
          accountName: 'Conta Corrente A', category: 'Salário', group: 'Receitas', isIncome: 1, transfer: false },
        { id: 't1', kind: 'future-transaction', name: 'Parcela', date: '2099-01-09', amount: -17500,
          accountName: null, category: null, group: null, isIncome: null, transfer: false },
        { id: 's2', kind: 'schedule', name: 'Aporte', date: '2099-01-20', amount: -88132,
          accountName: 'Conta Corrente A', categoryId: 'c-inv', category: 'Investimentos', group: '🔄 Xfers', isIncome: 0, transfer: true },
        { id: 's3', kind: 'schedule', name: 'Capital', date: '2099-01-25', amount: -50000,
          accountName: 'Conta Corrente A', category: 'Empréstimos', group: '🔄 Xfers', isIncome: 0, transfer: true },
      ],
      fetchContributionCategoryIds: () => new Set(['c-inv']),
      loadBudgetContext: async () => null,
      fetchForecastBalance: ({ month, events, net, transfers }) => {
        assert.equal(month, monthsAhead(1));
        assert.equal(events.length, 4, 'o cálculo recebe os mesmos fatos da lista');
        return { available: true, unscheduled: 0, budgetedIncome: 0, balance: net + transfers };
      },
    },
    async ({ _buildDashboardData }) => {
      const result = await _buildDashboardData(monthsAhead(1));
      assert.equal(result.regime, 'future');
      assert.deepEqual(result.forecastBalance,
        { available: true, unscheduled: 0, budgetedIncome: 0, balance: 744368 });
      assert.deepEqual(result.scheduled,
        { income: 900000, expense: 17500, technical: -138132, net: 882500 });
      assert.equal(result.scheduled.net,
        result.scheduled.income - result.scheduled.expense,
        'o resultado agendado fecha com receita − despesa, sem dupla contagem');
      assert.deepEqual(Object.keys(result).sort(),
        ['currentMonth', 'forecastBalance', 'regime', 'scheduled', 'today', 'upcoming']);
      assert.deepEqual(result.upcoming.map(row => [row.name, row.kind, row.category, row.accountName]), [
        ['Salário', 'schedule', 'Salário', 'Conta Corrente A'],
        ['Parcela', 'future-transaction', null, null],
        ['Aporte', 'schedule', 'Investimentos', 'Conta Corrente A'],
        ['Capital', 'schedule', null, 'Conta Corrente A'],
      ], 'do grupo técnico de transferência, só o aporte configurado leva categoria');
      assert.equal(result.upcoming[1].accountType, null, 'sem conta, a célula fica vazia');
    },
  );
});

test('_buildDashboardData: mês futuro com leitura do orçado falhando fica indisponível e sem cache', async () => {
  await withMockActual(
    {
      fetchMonthlyProjection: month => ({ month, forecast: { income: 0, expense: 0, net: 0 } }),
      fetchMonthKnownEvents: () => [],
      loadBudgetContext: async () => null,
      fetchForecastBalance: () => { throw new Error('banco ocupado'); },
    },
    async ({ _buildDashboardData }) => {
      const result = await _buildDashboardData(monthsAhead(1));
      assert.deepEqual(result.forecastBalance, { available: false });
      assert.equal(result.incomplete, true);
    },
  );
});

/** Mês futuro em que o cálculo não acha saldo; só o retrato do orçado varia.
 * @param {string} mode @param {string|null} reason retrato indisponível; `null` é mês sem retrato */
async function futuroSemSaldo(mode, reason) {
  const month = monthsAhead(1);
  const snapshots = new Map(reason
    ? [[month, { mode, month, available: false, unavailableReason: reason }]] : []);
  return withMockActual(
    {
      fetchMonthlyProjection: () => ({ month, forecast: { income: 0, expense: 0, net: 0 } }),
      fetchMonthKnownEvents: () => [],
      loadBudgetContext: async () => ({ mode, snapshots }),
      fetchForecastBalance: () => ({ available: false }),
    },
    async ({ _buildDashboardData }) => _buildDashboardData(month),
  );
}

for (const reason of ['snapshot_api_error', 'snapshot_invalid']) {
  test(`_buildDashboardData: mês futuro em Envelope com ${reason} sai incompleto`, async () => {
    const result = await futuroSemSaldo('envelope', reason);
    assert.deepEqual(result.forecastBalance, { available: false });
    assert.equal(result.incomplete, true);
  });
}

test('_buildDashboardData: mês futuro sem orçamento não sai incompleto', async () => {
  assert.equal('incomplete' in await futuroSemSaldo('envelope', null), false);
  assert.equal('incomplete' in await futuroSemSaldo('tracking', null), false);
  // Tracking lê o orçado do banco: a falha do retrato não muda o bloco.
  assert.equal('incomplete' in await futuroSemSaldo('tracking', 'snapshot_api_error'), false);
});

test('_buildDashboardData: mês futuro repassa o parcelamento da parcela já lançada, e só dela', async () => {
  const installment = { number: 2, total: 3, linkState: 'complete', linkedCount: 3, transactions: [] };
  await withMockActual(
    {
      fetchMonthlyProjection: month => ({ month, forecast: { income: 0, expense: 22500, net: -22500 } }),
      loadBudgetContext: async () => null,
      fetchForecastBalance: () => ({ available: false }),
      fetchMonthKnownEvents: () => [
        { id: 't1', kind: 'future-transaction', name: 'Parcela', date: '2099-01-09', amount: -17500,
          accountName: null, category: null, group: null, isIncome: null, transfer: false, installment },
        { id: 't2', kind: 'future-transaction', name: 'Sem parcelamento', date: '2099-01-15', amount: -5000,
          accountName: null, category: null, group: null, isIncome: null, transfer: false },
      ],
    },
    async ({ _buildDashboardData }) => {
      const { upcoming } = await _buildDashboardData(monthsAhead(1));
      assert.deepEqual(upcoming[0].installment, installment);
      assert.equal('installment' in upcoming[1], false, 'sem parcelamento conhecido a chave não existe');
    },
  );
});

test('_buildMesData: mês futuro entrega a timeline e não lê "Para onde foi"', async () => {
  let realizedReads = 0;
  await withMockActual(
    baseMockActualRelatorios({
      fetchExpenseFlowForMonth: () => { realizedReads++; return null; },
    }),
    async ({ _buildMesData }) => {
      const result = await _buildMesData(monthsAhead(1));
      assert.equal(realizedReads, 0, 'realizado de mês que não começou não existe');
      assert.equal(result.expenseFlow, null);
      assert.ok(result.timeline, 'a timeline do mês futuro segue no payload');
    },
  );
});

 test('_buildContasData usa o mesmo restante estimado da fonte de alertas', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-02T12:00:00') });
  const { billsStore, normalizeBill, closedBillCards } = require('../actual');
  const bills = [normalizeBill({ id: 'prior', closingDate: '2026-08-28', dueDate: '2026-09-04',
    totalAmount: 100, payments: [{ paymentDate: '2026-09-04', amount: 100 }] })];
  billsStore.recordBatch({ attemptedAt: new Date().toISOString(), successes: new Map([['visa', bills]]), failures: new Map() });
  const totals = () => ({ purchases: 234500, purchaseCount: 3, payments: 5000 });
  const mock = baseMockActual({
    fetchCardCyclePurchases: () => cyclePurchases(10000), fetchClosedBillTotals: totals,
    fetchAccountsReport: month => ({ month, accounts: { onBudget: [{ id: 'visa', name: 'Visa',
      balance: -239500, transactions: [], transactionCount: 0 }], offBudget: [] },
      scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] } }),
  });
  await withMockActual(mock, async ({ _buildContasData }) => {
    const open = _buildContasData('2026-10').accounts.onBudget[0].bills.openEstimate;
    const pending = closedBillCards(new Map([['visa', bills]]), [{ id: 'visa', rotulo: 'Visa' }], totals)[0];
    assert.equal(open.toPay, pending.amount);
    assert.equal(open.toPay, 229500);
    assert.equal(open.toPayEstimated, true);
    assert.equal(open.toPayDue, pending.payBy);
    assert.equal(open.toPayClosing, pending.to);
    assert.equal(open.toPayDueDate, pending.due);
    assert.equal(open.total, 239500);
    assert.equal(open.revolving, 0);
    assert.equal(_buildContasData('2026-09').accounts.onBudget[0].bills, null);
  });
});

test('_buildHoleriteData: último importado e histórico completo, sem mês na rota', () => {
  const H = require('../actual/holerite.js');
  const previous = H.payslipStore.read;
  const record = (month, liquido, fgts) => /** @type {any} */ ({
    competencia: month, tipo: 'mensal', parcela: null, liquido, fgtsRecolher: fgts, saldoFgts: fgts * 50,
    rubricas: [{ codigo: '2001', descricao: 'PREV COMPL', referencia: null, tipo: 'desconto',
      valor: 50000, natureza: 'previdencia', saldoDevedor: null }],
  });
  H.payslipStore.read = () => ({ schemaVersion: 2, naturezas: {}, bancos: {},
    holerites: { '2026-08:mensal': record('2026-08', 460000, 70000), '2026-09:mensal': record('2026-09', 480000, 72000) } });
  try {
    const { _buildHoleriteData } = require('../daemon/pagedata.js');
    const data = _buildHoleriteData();
    assert.deepEqual(data.latest, { month: '2026-09', savings: { previdencia: 50000, patrocinadora: 0, fgts: 72000, extraordinaryInvestment: 0, total: 122000 },
      fgtsBalance: { month: '2026-09', valor: 3600000 } });
    assert.deepEqual(data.history.map(h => `${h.month}:${h.type}`), ['2026-09:mensal', '2026-08:mensal']);
    assert.equal(data.history[0].net, 480000);
    assert.deepEqual(data.history[0].savings, { previdencia: 50000, patrocinadora: 0, fgts: 72000, total: 122000 });
  } finally {
    H.payslipStore.read = previous;
  }
});

test('_buildHoleriteData: raio-x por mês, naturezas por código e bancos; extrato indisponível não derruba a página', () => {
  const H = require('../actual/holerite.js');
  const previous = H.payslipStore.read;
  const rubricas = [
    { codigo: '0001', descricao: 'SALARIO', referencia: null, tipo: 'vencimento', valor: 900000, natureza: 'provento', saldoDevedor: null },
    { codigo: '1001', descricao: 'INSS', referencia: null, tipo: 'desconto', valor: 100000, natureza: 'imposto', saldoDevedor: null },
  ];
  const record = (month, bancoCredito) => /** @type {any} */ ({
    competencia: month, tipo: 'mensal', parcela: null, liquido: 800000, totalVencimentos: 900000, totalDescontos: 100000,
    fgtsRecolher: null, saldoFgts: null, disponibilidade: `${month}-28`, bancoCredito, rubricas,
  });
  H.payslipStore.read = () => ({ schemaVersion: 2, bancos: { '033': { conta: 'acc-a' } },
    naturezas: { '0001': { natureza: 'provento' }, '1001': { natureza: 'imposto' } },
    holerites: { '2026-08:mensal': record('2026-08', '033'), '2026-09:mensal': record('2026-09', '104') } });
  try {
    const { _buildHoleriteData } = require('../daemon/pagedata.js');
    const data = _buildHoleriteData();
    assert.deepEqual(data.months, ['2026-09', '2026-08']);
    assert.deepEqual(Object.keys(data.xray), ['2026-09', '2026-08']);
    assert.equal(data.xray['2026-09'].sections[0].blocks[0].value, 100000);
    assert.deepEqual(data.natures.map(n => [n.codigo, n.natureza, n.holerites]), [['0001', 'provento', 2], ['1001', 'imposto', 2]]);
    assert.deepEqual(data.banks, [{ banco: '033', conta: 'acc-a' }, { banco: '104', conta: null }]);
    assert.ok(Array.isArray(data.loans));
    assert.ok(data.conference === null || Array.isArray(data.conference.items), 'sem extrato legível: null, nunca erro');
    assert.ok(Array.isArray(data.accounts));
  } finally {
    H.payslipStore.read = previous;
  }
});

test('_buildContasData: ptax do mês fechado vem do retrato persistido; mês corrente converte pela cotação atual', async () => {
  const { dolarPtax } = require('../actual/indicadores.js');
  const { historicalTotalNetWorth } = require('../lib/utils.js');
  const history = {
    '2026-09': { balances: { 'Conta B': 100000 }, usd: { balance: 20000, ptax: 5.1 } },
    '2026-10': { balances: { 'Conta B': 100000 } },
  };
  await withMockLoadState({ netWorthHistory: history }, () => withMockActual(baseMockActual(), async ({ _buildContasData, _currentMonth }) => {
    // Fechado com `usd`: a cotação do retrato.
    assert.equal(_buildContasData('2026-09').ptax?.value, 5.1);
    // Fechado sem `usd`: BRL-only, igual a Relatórios (nada de PTAX do mês).
    assert.equal(_buildContasData('2026-10').ptax, null);
    assert.equal(historicalTotalNetWorth(history['2026-10']), 100000);
    // Fechado sem retrato nenhum: também sem cotação.
    assert.equal(_buildContasData('2026-08').ptax, null);
    // Mês corrente: cotação atual (a mesma fonte, independente do retrato).
    assert.deepEqual(_buildContasData(_currentMonth()).ptax, dolarPtax({ month: _currentMonth() }));
  }));
});

test('_buildContasData: mês fechado com `usd` no retrato vale o saldo do retrato, igual a historicalTotalNetWorth', async () => {
  const { historicalTotalNetWorth } = require('../lib/utils.js');
  const Fmt = require('../lib/format-shared.js');
  const entry = { balances: { 'Conta B': 100000 }, usd: { balance: 20000, ptax: 5, byId: { usd: 20000 } } };
  const history = { '2026-09': entry, '2026-10': { balances: { 'Conta B': 100000 } } };
  const ledger = () => ({
    onBudget: [{ id: 'brl', name: 'Conta B', balance: 100000 }],
    offBudget: [{ id: 'usd', name: 'Conta USD', balance: 10000 }],
  });
  const mock = baseMockActual({
    fetchAccountsReport: month => ({ month, accounts: ledger(), scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] } }),
  });
  await withMockLoadState({ netWorthHistory: history }, () => withMockActual(mock, async ({ _buildContasData, _currentMonth }) => {
    const closed = _buildContasData('2026-09');
    const usd = closed.accounts.offBudget[0];
    assert.equal(usd.balance, 20000, 'linha "No exterior" mostra o saldo USD do retrato');
    assert.equal(usd.balanceSource, 'fechamento');
    const parts = Fmt.netWorthParts(closed.accounts, closed.ptax?.value);
    assert.equal(parts.usdBRL, 100000, 'US$ 200 a PTAX 5 = R$ 1.000');
    assert.equal(parts.total, historicalTotalNetWorth(entry));
    // Fechado sem `usd` e mês corrente: saldo do livro, sem mudança.
    assert.equal(_buildContasData('2026-10').accounts.offBudget[0].balance, 10000);
    assert.equal(_buildContasData(_currentMonth()).accounts.offBudget[0].balance, 10000);
  }));
});

test('_buildContasData: retrato com saldo USD por conta devolve cada conta ao seu saldo de fechamento', async () => {
  const Fmt = require('../lib/format-shared.js');
  const history = { '2026-09': { balances: {}, usd: { balance: 15000, ptax: 5, byId: { u1: 10000, u2: 5000 } } } };
  const mock = baseMockActual({
    fetchAccountsReport: month => ({ month, scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] }, accounts: {
      onBudget: [], offBudget: [
        { id: 'u1', name: 'Wise USD', balance: 1 }, { id: 'u2', name: 'Conta USD', balance: 2 }],
    } }),
  });
  await withMockLoadState({ netWorthHistory: history }, () => withMockActual(mock, async ({ _buildContasData }) => {
    const closed = _buildContasData('2026-09');
    assert.deepEqual(closed.accounts.offBudget.map(a => a.balance), [10000, 5000]);
    assert.equal(Fmt.netWorthParts(closed.accounts, closed.ptax?.value).usd, 15000);
  }));
});

test('_buildContasData: retrato antigo só com o agregado USD vale no total e não vai para nenhuma conta', async () => {
  const Fmt = require('../lib/format-shared.js');
  const history = { '2026-09': { balances: {}, usd: { balance: 15000, ptax: 5 } } };
  const mock = baseMockActual({
    fetchAccountsReport: month => ({ month, scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] }, accounts: {
      onBudget: [], offBudget: [
        { id: 'u1', name: 'Wise USD', balance: 1 }, { id: 'u2', name: 'Conta USD', balance: 2 }],
    } }),
  });
  await withMockLoadState({ netWorthHistory: history }, () => withMockActual(mock, async ({ _buildContasData }) => {
    const closed = _buildContasData('2026-09');
    assert.deepEqual(closed.accounts.offBudget.map(a => a.balance), [1, 2], 'linhas ficam no livro');
    const parts = Fmt.netWorthParts(closed.accounts, closed.ptax?.value);
    assert.equal(parts.usd, 15000, 'total usa o agregado do retrato');
    assert.equal(parts.usdBRL, 75000);
  }));
});

test('_buildContasData: retrato com conta USD encerrada depois do fechamento preserva o agregado no total', async () => {
  const Fmt = require('../lib/format-shared.js');
  const history = { '2026-09': { balances: {}, usd: { balance: 15000, ptax: 5, byId: { u1: 10000, u2: 5000 } } } };
  const mock = baseMockActual({
    fetchAccountsReport: month => ({ month, scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] }, accounts: {
      onBudget: [], offBudget: [{ id: 'u1', name: 'Wise USD', balance: 1 }] } }),
  });
  await withMockLoadState({ netWorthHistory: history }, () => withMockActual(mock, async ({ _buildContasData }) => {
    const closed = _buildContasData('2026-09');
    assert.deepEqual(closed.accounts.offBudget.map(a => a.balance), [10000]);
    assert.equal(Fmt.netWorthParts(closed.accounts, closed.ptax?.value).usd, 15000);
  }));
});

test('_buildContasData: devolve os IDs dos empréstimos quitados filtrados da apresentação', async () => {
  const mock = baseMockActual({
    fetchAccountsReport: month => ({ month, scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: [] }, accounts: {
      onBudget: [], offBudget: [{ id: 'paid-loan', name: 'Dívida Imóvel', balance: 0 }, { id: 'inv', name: 'Corretora', balance: 500 }] } }),
  });
  const ab = require('../config/config.js').actualBudget;
  const previous = ab.contas;
  ab.contas = [{ id: 'paid-loan', rotulo: 'Dívida Imóvel', papel: 'emprestimo' }];
  try {
    await withMockLoadState({ netWorthHistory: {} }, () => withMockActual(mock, async ({ _buildContasData }) => {
      const data = _buildContasData(new Date().toISOString().slice(0, 7));
      assert.deepEqual(data.accounts.offBudget.map(a => a.id), ['inv']);
      assert.deepEqual(data.paidOffLoans.map(a => a.id), ['paid-loan']);
    }));
  } finally { ab.contas = previous; }
});

test('_getAccountType: papel vem do ID configurado; renomear a conta não perde o papel', () => {
  const ab = require('../config/config.js').actualBudget;
  const previous = ab.contas;
  ab.contas = [{ id: 'emp1', rotulo: 'Nome Antigo', papel: 'patrimonio' }, { id: 'emp2', rotulo: 'Banco', papel: 'emprestimo' }];
  try {
    assert.equal(pagedata._getAccountType('Nome Novo', 'emp1'), 'asset');
    assert.equal(pagedata._getAccountType('Nome Antigo'), 'asset', 'sem ID, cai no nome');
    assert.equal(pagedata._getAccountType('Nome Novo', 'outro'), 'checking');
    assert.equal(pagedata._getAccountType('Banco Renomeado', 'emp2'), 'loan', 'empréstimo renomeado segue empréstimo');
  } finally { ab.contas = previous; }
});

// ─── Dashboard: Hoje com vencimento original, Próximos, mês corrente, alertas ─

test('_buildAgenda: Hoje leva o vencimento original e a marca de transferência', async () => {
  await withMockActual(baseMockActualHistorico({
    fetchTodaySchedules: async () => ([
      { id: 'cond', name: 'Condomínio', amount: -88132, date: '2026-09-14',
        originalDueDate: '2026-09-12', transfer: false },
      { id: 'apt', name: 'Aporte', amount: -50000, date: '2026-09-14',
        originalDueDate: '2026-09-14', transfer: true },
    ]),
    fetchOverdueSchedules: async () => ([
      { id: 'res', occurrenceId: 'res@2026-09-10', name: 'Resgate', amount: 10000,
        dueDate: '2026-09-10', daysLate: 4, transfer: true },
    ]),
  }), async ({ _buildAgenda }) => {
    const { hoje, atrasados } = await _buildAgenda();
    assert.deepEqual(hoje.map(r => [r.originalDueDate, r.transfer]),
      [['2026-09-12', false], ['2026-09-14', true]]);
    assert.equal(atrasados[0].transfer, true);
  });
});

test('_dashboardAgenda: lançamento futuro entra em Próximos mesmo com agendamento pendente', async () => {
  await withMockActual(baseMockActualHistorico({
    fetchProjecaoCaixa: () => ([
      { kind: 'schedule', id: 'sch', name: 'Cartão', date: '2026-07-10', amount: -200000 },
      { kind: 'future-transaction', id: 'ft1', name: 'Compra no débito', date: '2026-07-08', amount: -4500 },
    ]),
  }), async ({ _dashboardAgenda }) => {
    const { upcoming } = await _dashboardAgenda('2026-07');
    assert.deepEqual(upcoming.map(r => [r.kind ?? 'schedule', r.name]),
      [['future-transaction', 'Compra no débito'], ['schedule', 'Cartão']],
      'o agendamento da projeção não duplica o pendente do mês');
  });
});

test('_dashboardAgenda: lançamento futuro de Próximos leva conta e tipo, com agendamento pendente', async () => {
  await withMockActual(baseMockActualHistorico({
    fetchProjecaoCaixa: () => ([
      { kind: 'future-transaction', id: 'ft1', name: 'Parcela', date: '2026-07-08', amount: -4500,
        accountName: 'Cartão Ouro' },
      { kind: 'future-transaction', id: 'ft2', name: 'Sem conta', date: '2026-07-09', amount: -100,
        accountName: null },
    ]),
  }), async ({ _dashboardAgenda }) => {
    const config = require('../config/config.js');
    const prevCC = config.actualBudget.creditCardAccounts;
    config.actualBudget.creditCardAccounts = ['Cartão Ouro'];
    try {
      const { upcoming } = await _dashboardAgenda('2026-07');
      assert.deepEqual(
        upcoming.filter(r => r.kind === 'future-transaction')
          .map(r => [r.id, r.accountName, r.accountType]),
        [['ft1', 'Cartão Ouro', 'creditCard'], ['ft2', null, null]],
      );
    } finally {
      config.actualBudget.creditCardAccounts = prevCC;
    }
  });
});

test('_dashboardAgenda: projeção inteira (sem pendentes) leva conta e tipo nas linhas', async () => {
  await withMockActual(baseMockActualHistorico({
    fetchPendingMonthSchedules: () => [],
    fetchProjecaoCaixa: () => ([
      { kind: 'future-transaction', id: 'ft1', name: 'Parcela', date: '2026-07-08', amount: -4500,
        accountName: 'Conta Sintética' },
      { kind: 'schedule', id: 'sch', name: 'Aluguel', date: '2026-07-10', amount: -150000,
        accountName: 'Conta Sintética' },
    ]),
  }), async ({ _dashboardAgenda }) => {
    const { upcoming } = await _dashboardAgenda('2026-07');
    assert.deepEqual(upcoming.map(r => [r.id, r.accountName, r.accountType]),
      [['ft1', 'Conta Sintética', 'checking'], ['sch', 'Conta Sintética', 'checking']]);
  });
});

test('_buildDashboardData: o servidor diz se o mês aberto é o corrente', async () => {
  await withMockActual(baseMockActual(), async ({ _buildDashboardData, _currentMonth }) => {
    assert.equal((await _buildDashboardData(_currentMonth())).isCurrentMonth, true);
    assert.equal((await _buildDashboardData('2020-01')).isCurrentMonth, false);
  });
});

test('_buildAlertasData: leitura de atrasados que falhou marca a resposta como incompleta', async () => {
  const failing = baseMockActualHorizonte(cashMock({}));
  await withMockActual(failing, async ({ _buildAlertasData }) => {
    const ok = await _buildAlertasData({ fetchOverdueSchedules: () => [] });
    assert.equal(ok.incomplete, undefined, 'leitura boa pode ser guardada');
    const broken = await _buildAlertasData({
      fetchOverdueSchedules: () => { throw new Error('atrasados boom'); },
    });
    assert.equal(broken.incomplete, true, 'a rota não guarda leitura parcial');
  });
});

test('_payrollSalary: repassa o id do agendamento, não o da transação futura', () => {
  const live = { accountCash: { salary: { id: 'tx1', scheduleId: 'sal' }, events: [
    { id: 'sal', kind: 'schedule', catId: 'c-sal' }, { id: 'tx1', scheduleId: 'sal', catId: 'c-sal' }] } };
  assert.deepEqual(pagedata._payrollSalary(live, { projecao: [] }), { id: 'sal', catId: 'c-sal' });
});

test('_buildDashboardData: lê os agendamentos pendentes do mês uma única vez por requisição', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 6, 15, 10, 0, 0) });
  t.after(() => t.mock.timers.reset());
  let reads = 0;
  const pending = [
    { id: 'luz', name: 'Luz', date: '2026-07-20', amount: -1000, overdue: false },
    { id: 'atrasado', name: 'Água', date: '2026-07-15', originalDueDate: '2026-07-10', amount: -500, overdue: true },
    { id: 'salario', name: 'Salário', date: '2026-07-28', amount: 500000, categoryId: 'cat-sal', overdue: false },
  ];
  const overdueArgs = [];
  await withMockActual(
    baseMockActual({
      fetchPendingMonthSchedules: () => { reads += 1; return pending; },
      fetchOverdueSchedules: (_db, _now, rows) => { overdueArgs.push(rows); return []; },
      fetchScheduleCategories: () => ({}),
      fetchScheduleAccounts: () => ({}),
    }),
    async ({ _buildDashboardData }) => {
      const result = await _buildDashboardData('2026-07');
      assert.equal(reads, 1, 'renda agendada, agenda e folga reaproveitam a mesma leitura');
      assert.deepEqual(overdueArgs, [pending], 'os atrasados saem da mesma leitura, sem montar a linha do tempo de novo');
      assert.equal(result.salary.id, 'salario');
      assert.deepEqual(result.upcoming.map(row => row.id), ['luz', 'salario']);
    },
  );
});

test('_buildDashboardData: erro na leitura dos pendentes degrada cada consumidor, sem nova leitura', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 6, 15, 10, 0, 0) });
  t.after(() => t.mock.timers.reset());
  let reads = 0;
  await withMockActual(
    baseMockActual({
      fetchPendingMonthSchedules: () => { reads += 1; throw new Error('leitura falhou'); },
      fetchScheduleCategories: () => ({}),
      fetchScheduleAccounts: () => ({}),
    }),
    async ({ _buildDashboardData }) => {
      const result = await _buildDashboardData('2026-07');
      assert.equal(reads, 1);
      assert.equal(result.agendaIncomplete, true, 'a agenda sinaliza indisponibilidade');
      assert.equal(result.dailyBudget, null);
    },
  );
});

test('_buildTransacoesData: repassa o parcelamento da parcela e não inventa para lançamento comum', async () => {
  const installment = { number: 2, total: 3, linkState: 'complete', linkedCount: 3, transactions: [] };
  await withMockActual(baseMockActualTransacoes({
    fetchMonthTransactions: () => [
      { id: 'parcela-2', date: '2026-06-09', amount: -17500, description: 'Compra online',
        accountName: 'Cartão Ouro', currency: 'BRL', installment },
      { id: 'comum', date: '2026-06-08', amount: -1200, description: 'Café',
        accountName: 'Conta B', currency: 'BRL' },
    ],
  }), async ({ _buildTransacoesData }) => {
    const { transactions } = await _buildTransacoesData('2026-06');
    assert.deepEqual(transactions[0].installment, installment);
    assert.equal('installment' in transactions[1], false, 'lançamento comum não ganha a chave');
  });
});

test('_buildDashboardData: Próximos do mês corrente repassa o parcelamento do lançamento futuro, e só dele', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 6, 15, 10, 0, 0) });
  t.after(() => t.mock.timers.reset());
  const installment = { number: 2, total: 3, linkState: 'complete', linkedCount: 3, transactions: [] };
  await withMockActual(baseMockActual({
    fetchPendingMonthSchedules: () => [],
    fetchProjecaoCaixa: () => [
      { id: 'parcela', kind: 'future-transaction', name: 'Compra online', date: '2026-07-16',
        amount: -17500, installment },
      { id: 'comum', kind: 'future-transaction', name: 'Farmácia', date: '2026-07-17',
        amount: -2500 },
    ],
  }), async ({ _buildDashboardData, _currentMonth }) => {
    const { upcoming } = await _buildDashboardData(_currentMonth());
    assert.deepEqual(upcoming[0].installment, installment);
    assert.equal('installment' in upcoming[1], false, 'lançamento sem parcelamento não ganha a chave');
  });
});

test('_buildPlanoData: repassa o orçamento explícito do relatório', async () => {
  const explicitBudget = { fixed: { cents: 100 } };
  const mock = baseMockActual({
    fetchMonthlySpendingReport: () => ({ income: {}, fixos: {}, guiltFree: {}, investimento: {}, reserva: {}, explicitBudget }),
  });
  await withMockActual(mock, async ({ _buildPlanoData, _currentMonth }) => {
    assert.deepEqual((await _buildPlanoData(_currentMonth())).explicitBudget, explicitBudget);
  });
});

test('_buildContasData distingue Dívidas indisponíveis de um resultado vazio', async () => {
  let unavailable = true;
  const mock = baseMockActual({
    fetchDebtSection: () => {
      if (unavailable) throw new Error('Falha sintética');
      return { cards: [], unlinked: [] };
    },
  });
  await withMockLoadState({ netWorthHistory: {} }, () => withMockActual(mock, async ({ _buildContasData }) => {
    const month = require('../lib/dates.js').monthKey(new Date());
    const failed = _buildContasData(month);
    assert.equal(failed.debts, null);
    assert.deepEqual(failed.unavailableBlocks, ['debts']);
    unavailable = false;
    const empty = _buildContasData(month);
    assert.deepEqual(empty.debts, { cards: [], unlinked: [] });
    assert.equal(empty.unavailableBlocks, undefined);
  }));
});

/** Holerite sintético de junho/2026 no armazenamento, só durante `fn`. */
async function withPayslips(read, fn) {
  const { payslipStore } = require('../actual/holerite.js');
  const previous = payslipStore.read;
  payslipStore.read = read;
  try {
    return await fn();
  } finally {
    payslipStore.read = previous;
  }
}
const payslipDoc = () => ({ holerites: { '2026-06:mensal': { competencia: '2026-06',
  tipo: 'mensal', disponibilidade: '2026-06-05', rubricas: [
    { codigo: '1', descricao: 'PLANO SAUDE', tipo: 'desconto', natureza: 'saude', valor: 4000 }] } } });
const payslipReport = () => ({
  payroll: { fixed: { consignado: 0, total: 4000, consignadoPrincipal: 0,
    consignadoSemComposicao: 0 } },
  payrollRubrics: { destinations: { contribuicao: [], outro: [], investment: [],
    saude: [{ codigo: '1', descricao: 'PLANO SAUDE', data: '2026-06-05', valor: 4000 }] } },
});

test('_buildTransacoesData: as linhas do holerite vão à parte, no mês do pagamento', async () => {
  const mock = baseMockActualTransacoes({ fetchMonthlySpendingReport: payslipReport });
  await withPayslips(payslipDoc, () => withMockActual(mock, async ({ _buildTransacoesData }) => {
    const result = await _buildTransacoesData('2026-06');
    assert.equal(result.transactions.length, 4, 'os lançamentos do Actual não mudam');
    assert.deepEqual(result.payslipLines.map(l => [l.date, l.amount, l.rubric]),
      [['2026-06-05', -4000, 'PLANO SAUDE']]);
  }));
});

test('_buildTransacoesData: mês sem holerite e recorte recente ficam como antes', async () => {
  let reports = 0;
  const mock = baseMockActualTransacoes({
    fetchMonthlySpendingReport: () => { reports += 1; return payslipReport(); },
  });
  await withPayslips(payslipDoc, () => withMockActual(mock, async ({ _buildTransacoesData }) => {
    assert.equal('payslipLines' in await _buildTransacoesData('2026-05'), false);
    const recent = await _buildTransacoesData('2026-06', true, new Date(2026, 5, 20));
    assert.equal('payslipLines' in recent, false);
    assert.equal(reports, 0);
    assert.equal('incomplete' in await _buildTransacoesData('2026-05'), false);
  }));
});

test('_buildTransacoesData: falha ao ler o holerite não derruba a página', async () => {
  const boom = () => { throw new Error('arquivo ilegível'); };
  await withPayslips(boom, () => withMockActual(baseMockActualTransacoes(),
    async ({ _buildTransacoesData }) => {
      const result = await _buildTransacoesData('2026-06');
      assert.equal(result.transactions.length, 4);
      assert.equal('payslipLines' in result, false);
      assert.equal(result.incomplete, true, 'a rota não guarda a resposta sem as linhas');
    }));
});

test('_buildEvolucaoData: só o histórico do Plano, sem reserva, dívida ou liquidez', async () => {
  const boom = () => { throw new Error('a Evolução não usa este bloco'); };
  const mock = baseMockActualHorizonte({ computeReserveHealth: boom, fetchDebtService: boom,
    fetchMonthlyProjection: boom, fetchCashOpeningBalance: boom });
  await withMockActual(mock, async ({ _buildEvolucaoData, _buildHorizonteData }) => {
    const evolucao = await _buildEvolucaoData();
    assert.deepEqual(Object.keys(evolucao), ['big4']);
    assert.deepEqual(evolucao.big4, (await _buildHorizonteData()).big4);
  });
});

test('_buildEvolucaoData: falha do histórico marca a resposta como parcial', async () => {
  const mock = baseMockActualHorizonte({ fetchBig4History: async () => { throw new Error('x'); } });
  await withMockActual(mock, async ({ _buildEvolucaoData }) => {
    assert.deepEqual(await _buildEvolucaoData(),
      { big4: null, incomplete: true, incompleteBlocks: ['big4'] });
  });
});

test('_buildPlanoData: a frase é a mesma ao longo do dia, para a ETag não mudar à toa', async () => {
  const mock = baseMockActual({
    fetchMonthlySpendingReport: () => ({ income: {}, fixos: {}, guiltFree: {}, investimento: {}, reserva: {} }),
    fetchPendingMonthSchedules: () => [],
  });
  await withMockActual(mock, async ({ _buildPlanoData, _currentMonth }) => {
    const quotes = new Set();
    for (let i = 0; i < 12; i++) quotes.add((await _buildPlanoData(_currentMonth())).quote.key);
    assert.equal(quotes.size, 1);
  });
});

test('_buildAgenda: atrasado antecipado por feriado mostra o dia útil e age pelo vencimento', async () => {
  const overdue = [{ id: 'feriado', name: 'feriado', dueDate: '2026-12-25', adjustedDate: '2026-12-24',
    amount: -100, daysLate: 2, divergence: false }];
  await withMockActual(
    baseMockActualHistorico({ fetchOverdueSchedules: async () => overdue }),
    async ({ _buildAgenda }) => {
      const [row] = (await _buildAgenda()).atrasados;
      assert.equal(row.date, '2026-12-24');
      assert.equal(row.originalDueDate, '2026-12-25');
    },
  );
});

test('_buildForecastData: falha de cada bloco marca incomplete; ausência legítima não', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(CASH_NOW) });
  const boom = () => { throw new Error('boom'); };
  const incomplete = async overrides => {
    /** @type {any} */
    let result;
    await withMockActual(baseMockActualForecast(cashMock(overrides)),
      async ({ _buildForecastData }) => { result = await _buildForecastData(); });
    return result.incomplete;
  };
  assert.equal(await incomplete({}), undefined, 'sem dívida, holerite nem parcela é completa');
  for (const name of ['fetchFutureInstallments', 'fetchScenarioDebts', 'fetchAccountCashEvents',
    'fetchAccountBalanceByRole', 'fetchOffBudgetProjectionInputs']) {
    assert.equal(await incomplete({ [name]: boom }), true, name);
  }
  const { payslipStore } = require('../actual/holerite.js');
  t.mock.method(payslipStore, 'read', boom);
  assert.equal(await incomplete({}), true, 'holerite');
});
