'use strict';
// Dados sintéticos para gerar as capturas do README. Persona fictícia — nenhum
// valor aqui vem de dados reais. Valores monetários estão SEMPRE em centavos
// (igual ao Actual Budget), exceto onde explicitado. Datas no formato que cada
// builder espera ('YYYY-MM-DD' para schedules, inteiro YYYYMMDD para transações).

// ─── Persona / contas compartilhadas ────────────────────────────────────────

const onBudgetBalances = [
  { name: 'Conta B',       balance:  423050 },
  { name: 'Conta Digital', balance:  118020 },
  { name: 'Conta Corrente A',          balance:  -85000 },  // cheque especial em uso
];

const creditCardBalances = [
  { name: 'Cartão Ouro', balance: -234000 },
];
// Saldos do resumo Contas/Cartões nos e-mails: mesma forma de `fetchAccountsReport`
// (contas configuradas, cartão marcado por ID).
const accountBalances = [
  ...onBudgetBalances.filter(account => !account.isCreditCard),
  ...creditCardBalances.map(account => ({ ...account, isCreditCard: true })),
];

const loanBalances = [
  { name: 'Financiamento Auto', balance: -1860000 },
];

const overdraftInUse = [
  { name: 'Conta Corrente A', balance: -85000, tier: 'atencao', pct: 0.17, limit: 500000 },
];

// ─── 1. Agenda do dia (morning) ──────────────────────────────────────────────

const morning = {
  date: '2026-06-05',
  closedBillCards: [{ id: 'a4', name: 'Cartão Exemplo', amount: 234000, estimated: true,
    from: '2026-04-28', to: '2026-05-28', due: '2026-06-05', payBy: '2026-06-05' }],
  schedules: [
    { name: 'Salário',            amount:  1200000, paid: true  },
    { name: 'Aluguel',            amount:  -180000, paid: false },
    { name: 'Internet Vivo',      amount:   -12000, paid: false },
    { name: 'Academia SmartFit',  amount:    -9990, paid: true  },
    { name: 'Cartão Ouro',        amount:  -234000, paid: false },
  ],
  overdueSchedules: [
    { name: 'IPVA — parcela 3', amount: -42000, dueDate: '2026-06-02', daysLate: 3 },
  ],
  dailyBudget: { mode: 'tracking', perDay: 12666, daysRemaining: 15, available: 190000,
    until: '2026-06-20', horizonEnd: '2026-06-19', untilSalary: true, salaryOverdue: false },
  // A seção Prioridades não era exercitada por screenshot nenhum: sem alertas e
  // com gasto livre positivo, ela simplesmente não renderizava. Este conjunto
  // mostra os dois tratamentos — bullet próprio para o evitável (`emRitmo`), uma
  // linha de resumo com link para o consumado (`overBudget`) — e inclui um
  // `subOrcado`, que o matinal deve ignorar.
  overBudget: {
    // O resumo conta o conjunto do Plano, SEM os pisos de ruído: inclui o estouro
    // sub-piso de R$ 11,96 que o matinal de 17/09/2026 escondia.
    total: 51062,
    categories: [
      { name: 'Mercado',                 group: 'Alimentação', budgeted: 70000, excess: 31500 },
      { name: 'Energia Elétrica',        group: 'Moradia',     budgeted: 40000, excess: 18366 },
      { name: 'Manutenção Residencial',  group: 'Moradia',     budgeted: 20000, excess: 1196 },
    ],
  },
  predictiveAlerts: [
    { category: 'Restaurantes', groupName: 'Alimentação', kind: 'emRitmo', overrun: 22000,
      spent: 43200, budgeted: 50000, projectedMonthEnd: 72000, projectedOverrun: 22000,
      realizedOverrun: -6800, pctUsed: 0.864, remainingTxCount: 4 },
    { category: 'Transporte', groupName: 'Mobilidade', kind: 'emRitmo', overrun: 12600,
      spent: 28500, budgeted: 35000, projectedMonthEnd: 47600, projectedOverrun: 12600,
      realizedOverrun: -6500, pctUsed: 0.814, remainingTxCount: 2 },
    { category: 'Mercado', groupName: 'Alimentação', kind: 'estourado', overrun: 31500,
      spent: 101500, budgeted: 70000, projectedMonthEnd: 101500, projectedOverrun: 31500,
      realizedOverrun: 31500, pctUsed: 1.45, remainingTxCount: 0 },
    { category: 'Energia Elétrica', groupName: 'Moradia', kind: 'estourado', overrun: 18366,
      spent: 58366, budgeted: 40000, projectedMonthEnd: 58366, projectedOverrun: 18366,
      realizedOverrun: 18366, pctUsed: 1.46, remainingTxCount: 0 },
    { category: 'Apoio Familiar', groupName: 'Família', kind: 'subOrcado', overrun: 106760,
      spent: 20000, budgeted: 100000, projectedMonthEnd: 206760, projectedOverrun: 106760,
      realizedOverrun: -80000, pctUsed: 0.2, remainingTxCount: 7 },
  ],
  onBudgetBalances,
  creditCardBalances,
  accountBalances,
  loanBalances,
  overdraftInUse,
  favoriteBalances: [
    { id: 'fav-nubank', name: 'Conta B',           balance:  423050 },
    { id: 'fav-cef',    name: 'Conta Corrente A',               balance:  -85000 },
    { id: 'fav-xp',     name: 'Investimentos XP',  balance: 1543200 },
  ],
};

// ─── 2. Resumo diário (period — Hoje vs Ontem) ───────────────────────────────

const daily = {
  date: '2026-06-04',
  // 6 transações em 4 categorias: Restaurantes e iFood agregam mais de uma, e
  // é por isso que o card "Onde foi o dinheiro" aparece ao lado da lista. Num
  // dia 1:1 ele some — seria a lista de transações relabelada. O `txCount` tem
  // de bater com as transações reais do fixture, senão o screenshot mostra
  // justamente a duplicação que o gate existe para eliminar.
  total: 18750, prevTotal: 12300, delta: 6450, pct: 52, txCount: 6,
  byGroup: [
    { name: 'Alimentação fora', total: 9800 },
    { name: 'Transporte',       total: 5200 },
    { name: 'Compras',          total: 3750 },
  ],
  byCategory: [
    { categoria: 'Restaurantes', total: 6300 },
    { categoria: 'Combustível',  total: 5200 },
    { categoria: 'iFood',        total: 3500 },
    { categoria: 'Roupas',       total: 3750 },
  ],
  prev: { byName: { 'Restaurantes': 4200, 'Combustível': 3800, 'iFood': 2100, 'Roupas': 0 } },
  topTransactions: [
    { date: 20260604, payee: 'Restaurante Fasano', notes: 'Jantar aniversário', categoria: 'Restaurantes', valor: 4800 },
    { date: 20260604, payee: 'Shell Select',       categoria: 'Combustível',  valor: 5200 },
    { date: 20260604, payee: 'Renner',             categoria: 'Roupas',       valor: 3750 },
    { date: 20260604, payee: 'iFood',              notes: 'Almoço trabalho',  categoria: 'iFood',        valor: 2400 },
    { date: 20260604, payee: 'Padaria Real',       categoria: 'Restaurantes', valor: 1500 },
    { date: 20260604, payee: 'iFood',              notes: 'Jantar',           categoria: 'iFood',        valor: 1100 },
  ],
  big4Snapshot: {
    currentMonth: '2026-06',
    // Forma real do snapshot: alvo em reais nos quatro pilares (`targetAmount`).
    fixed:      { ok: true,  pct: 45, target: 55, amount: 540000, targetAmount: 660000, state: 'ok' },
    guiltFree:  { ok: true,  pct: 19, target: 20, amount: 230000, targetAmount: 240000, state: 'warn' },
    investment: { ok: true,  pct: 11, target: 10, amount: 130000, targetAmount: 120000, targetKind: 'amount', state: 'ok' },
    savings:    { ok: false, pct:  4, target:  5, amount:  48000, targetAmount:  60000, targetKind: 'amount', state: 'bad' },
    projectedIncome: 1200000,
    incomeMtd: 300000,
    incomeReference: { amount: 1200000, source: 'median', months: 6, recurring: true },
  },
  onBudgetBalances,
  creditCardBalances,
  accountBalances,
  loanBalances,
  overdraftInUse,
};

// ─── 3. Resumo semanal (period — Semana vs anterior) ────────────────────────

const weekly = {
  startDate: '2026-05-29', endDate: '2026-06-04',
  total: 132400, prevTotal: 118900, delta: 13500, pct: 11, txCount: 34,
  byGroup: [
    { name: 'Alimentação fora', total: 48000 },
    { name: 'Mercado',          total: 39500 },
    { name: 'Transporte',       total: 24900 },
    { name: 'Lazer',            total: 20000 },
  ],
  // Bucket por grupo, como o fetchWeeklyReportData entrega: sem ele o Destino
  // sai inteiro no slot de de-emphasis e a legenda Fixos/Gasto livre some.
  buckets: {
    'Alimentação fora': 'guiltFree', 'Mercado': 'fixed', 'Transporte': 'fixed', 'Lazer': 'guiltFree',
  },
  byCategory: [
    { categoria: 'Supermercado', total: 39500 },
    { categoria: 'Restaurantes', total: 31000 },
    { categoria: 'Combustível',  total: 18900 },
    { categoria: 'iFood',        total: 17000 },
    { categoria: 'Cinema',       total: 12000 },
    { categoria: 'Uber',         total:  6000 },
    { categoria: 'Streaming',    total:  5500 },
    { categoria: 'Padaria',      total:  17500 },
  ],
  prev: { byName: {
    'Supermercado': 35000, 'Restaurantes': 28000, 'Combustível': 17000, 'iFood': 14000,
    'Cinema': 8000, 'Uber': 7000, 'Streaming': 5500, 'Padaria': 4400,
  } },
  topTransactions: [
    { date: 20260603, payee: 'Pão de Açúcar',      categoria: 'Supermercado', valor: 23400 },
    { date: 20260531, payee: 'Outback',            notes: 'Jantar com amigos', categoria: 'Restaurantes', valor: 18900 },
    { date: 20260602, payee: 'Posto Ipiranga',     categoria: 'Combustível',  valor: 18900 },
    { date: 20260601, payee: 'Supermercado Extra',  categoria: 'Supermercado', valor: 16100 },
    { date: 20260530, payee: 'Cinemark',           notes: 'Ingresso + pipoca', categoria: 'Cinema',       valor: 12000 },
  ],
  // weekly (F3) mantém o grid Big4 completo, diferente de daily (bullets por
  // pilar) — sem este campo o screenshot não mostraria o card que é a
  // diferença visual central deste variant.
  big4Snapshot: {
    currentMonth: '2026-06',
    // Forma real do snapshot: alvo em reais nos quatro pilares (`targetAmount`).
    fixed:      { ok: true,  pct: 46, target: 55, amount: 546000, targetAmount: 660000, state: 'ok' },
    guiltFree:  { ok: true,  pct: 18, target: 20, amount: 213000, targetAmount: 240000, state: 'ok' },
    investment: { ok: true,  pct: 11, target: 10, amount: 130000, targetAmount: 120000, targetKind: 'amount', state: 'ok' },
    savings:    { ok: false, pct:  4, target:  5, amount:  48000, targetAmount:  60000, targetKind: 'amount', state: 'bad' },
    projectedIncome: 1200000,
    incomeMtd: 1150000,
    incomeReference: { amount: 1200000, source: 'median', months: 6, recurring: true },
  },
  onBudgetBalances,
  creditCardBalances,
  accountBalances,
  loanBalances,
  overdraftInUse,
  // Leitura da semana como o LLM a escreveria: só números que a própria fixture
  // imprime (tests/screenshots-fixtures-reading.test.js passa pelo validador real).
  reading: 'Semana de R$ 1.324,00, 11% acima da anterior. A maior alta foi em Padaria, mas o '
    + 'peso está em Supermercado, onde caiu a maior compra: R$ 234,00 em 03/06. Nada disso muda o '
    + 'mês — Gasto livre segue com R$ 270,00 até o teto. O ponto de atenção é o cheque especial, '
    + 'ainda em R$ 850,00, e a Reserva, que pede R$ 120,00 para o alvo.',
};

// ─── 4. Relatório executivo mensal (executive) ───────────────────────────────

const executive = {
  month: 5, year: 2026, retroactive: false,
  workTrips: { allowance: 300000, reimbursement: 40000, grossExpense: 120000, balance: 220000, yearToDate: 243050 },
  // Aportes (1.300 + 400 líquidos) sobre a receita de R$ 11.850,00.
  savingsRate: 14, savingsRateTarget: 15,
  receita: {
    total: 1185000,
    sources: [
      { name: 'Salário',   total: 1100000 },
      { name: 'Freelance', total:   85000 },
    ],
  },
  despesas: {
    operationalTotal: 830000,
    cashDrain: 888000,
    byGroup: [
      { name: 'Moradia',          total: 250000 },
      { name: 'Contas',           total: 180000 },
      { name: 'Transporte',       total: 110000 },
      { name: 'Alimentação fora', total:  95000 },
      { name: 'Lazer',            total:  80000 },
      { name: 'Saúde',            total:  60000 },
      { name: 'Compras',          total:  55000 },
    ],
    byCategory: [
      { categoria: 'Aluguel',      total: 180000 },
      { categoria: 'Luz',          total:  95000 },
      { categoria: 'Condomínio',   total:  70000 },
      { categoria: 'Combustível',  total:  60000 },
      { categoria: 'Restaurantes', total:  60000 },
      { categoria: 'Plano dental', total:  35000 },
      { categoria: 'iFood',        total:  35000 },
      { categoria: 'Roupas',       total:  35000 },
    ],
  },
  prevMonth: {
    total: 790000,
    byName: {
      'Aluguel': 180000, 'Luz': 82000, 'Condomínio': 70000, 'Combustível': 55000,
      'Restaurantes': 50000, 'Plano dental': 35000, 'iFood': 30000, 'Roupas': 0,
    },
  },
  netWorth: { current: 9322070, delta: 312070, pct: null, prevMonth: '2026-04', entrants: true },
  big4: {
    prevMonth: '2026-05',
    // `amount` faltava aqui e o card do Big 4 do executivo saiu "R$ NaN" no
    // primeiro render — valores coerentes com pct × receita de R$ 11.850,00.
    fixed:      { ok: true,  pct: 48, target: 55, amount: 568800, targetAmount: 651750, state: 'ok', detail: 'Custos fixos em 48% da receita (alvo ≤ 55%).' },
    guiltFree:  { ok: true,  pct: 19, target: 20, amount: 225150, targetAmount: 237000, state: 'warn', detail: 'Gasto livre em 19% (alvo ≤ 20%).' },
    investment: { ok: true,  pct: 11, target: 10, amount: 130350, targetAmount: 118500, targetKind: 'amount', state: 'ok', detail: 'Aportes em 11% da receita (alvo ≥ 10%).' },
    savings:    { ok: false, pct:  4, target:  5, amount:  47400, targetAmount:  59250, targetKind: 'amount', state: 'bad', detail: 'Reserva em 4% (alvo ≥ 5%) — abaixo da meta.' },
    income: 1185000,
  },
  investimentos: { grossIn: 130000, grossOut:     0, net:  130000, balance: 4850000 },
  economias:     { grossIn:  70000, grossOut: 30000, net:   40000, balance: 2200000 },
  fixedRatio: { ratio: 0.48, targetPct: 55, fixedMonthly: 540000, incomeMonthly: 1185000 },
  reserveHealth: {
    complete: false, currentMonths: 4.2, targetMonths: 6,
    currentBalance: 2200000, targetAmount: 3138000, pct: 70,
    avgSpending: 523000, name: 'Economias', gapAmount: 938000, gapMonths: 1.8,
  },
  goalProgress:        { name: 'Investimentos', current: 4850000, target: 10000000, pct: 49 },
  savingsGoalProgress: { name: 'Economias',     current: 2200000, target:  3138000, pct: 70 },
  recurring: {
    monthlyTotal: 20550,
    active: [
      { key: 'academiasmartfit', description: 'Academia SmartFit', category: '🏋️ Academia', account: 'Conta B', amount: 9990, since: '2026-01-10', lastDate: '2026-06-10', occurrences: 6, isNew: false, change: { from: 8990, to: 9990, since: '2026-04-10', ratio: 1000 / 8990 } },
      { key: 'netflix', description: 'Netflix', category: '📺 Streaming', account: 'Conta B', amount: 5590, since: '2025-12-05', lastDate: '2026-06-05', occurrences: 7, isNew: false, change: null },
      { key: 'spotify', description: 'Spotify', category: '📺 Streaming', account: 'Conta B', amount: 2190, since: '2026-01-17', lastDate: '2026-06-17', occurrences: 6, isNew: false, change: null },
      { key: 'amazonprime', description: 'Amazon Prime', category: '📺 Streaming', account: 'Conta B', amount: 1490, since: '2026-03-02', lastDate: '2026-06-02', occurrences: 4, isNew: false, change: null },
      { key: 'icloud', description: 'iCloud', category: '☁️ Assinaturas Online', account: 'Conta B', amount: 1290, since: '2026-03-25', lastDate: '2026-05-25', occurrences: 3, isNew: true, change: null },
    ],
    stopped: [],
  },
  achievements: [
    { label: 'Zero estouros de orçamento' },
  ],
  categorizacao: { rate: 94, total: 182, categorized: 171 },
  topTransactions: [
    { date: 20260510, payee: 'Imobiliária Vila',  categoria: 'Aluguel',      valor: 180000 },
    { date: 20260515, payee: 'Enel',              categoria: 'Luz',          valor:  95000 },
    { date: 20260505, payee: 'Condomínio Edif.',  categoria: 'Condomínio',   valor:  70000 },
    { date: 20260520, payee: 'Outback',           notes: 'Aniversário',      categoria: 'Restaurantes', valor:  32000 },
    { date: 20260522, payee: 'Posto Shell',       categoria: 'Combustível',  valor:  30000 },
    { date: 20260512, payee: 'Renner',            categoria: 'Roupas',       valor:  35000 },
    { date: 20260518, payee: 'Clínica Odonto',    notes: 'Canal + limpeza',  categoria: 'Plano dental', valor:  35000 },
    { date: 20260525, payee: 'iFood',             categoria: 'iFood',        valor:  18000 },
  ],
  onBudgetBalances,
  creditCardBalances,
  accountBalances,
  loanBalances,
  overdraftInUse,
  // Leitura do mês como o LLM a escreveria: só números que a própria fixture
  // imprime (tests/screenshots-fixtures-reading.test.js passa pelo validador real).
  reading: 'Maio fechou com R$ 3.550,00 de resultado, e o Patrimônio subiu R$ 3.120,70 no mês. '
    + 'O que pede atenção é o cheque especial, ainda em R$ 850,00: quitar vem antes de qualquer '
    + 'aporte novo. A Reserva, em 4,2/6 meses, foi o único pilar fora do alvo, então o dinheiro '
    + 'extra vai para ela.',
};

// ─── 5. Histórico Big 4 Ramit (big4) ─────────────────────────────────────────

function _pillar(pct, ok, target) { return { pct, ok, target }; }

const big4 = {
  hasGuiltFree: true,
  history: [
    { month: 1, year: 2026, partial: false, income: 1150000, receivedIncome: 1150000,
      fixed: _pillar(52, true, 55), investment: _pillar(10, true, 10), savings: _pillar(6, true, 5), guiltFree: _pillar(18, true, 20) },
    { month: 2, year: 2026, partial: false, income: 1150000, receivedIncome: 1150000,
      fixed: _pillar(56, false, 55), investment: _pillar(9, false, 10), savings: _pillar(5, true, 5), guiltFree: _pillar(22, false, 20) },
    { month: 3, year: 2026, partial: false, income: 1180000, receivedIncome: 1180000,
      fixed: _pillar(50, true, 55), investment: _pillar(12, true, 10), savings: _pillar(7, true, 5), guiltFree: _pillar(17, true, 20) },
    { month: 4, year: 2026, partial: false, income: 1180000, receivedIncome: 1180000,
      fixed: _pillar(48, true, 55), investment: _pillar(11, true, 10), savings: _pillar(6, true, 5), guiltFree: _pillar(19, true, 20) },
    { month: 5, year: 2026, partial: false, income: 1185000, receivedIncome: 1185000,
      fixed: _pillar(48, true, 55), investment: _pillar(11, true, 10), savings: _pillar(4, false, 5), guiltFree: _pillar(19, true, 20) },
    { month: 6, year: 2026, partial: true, income: 1175000, receivedIncome: 1901,
      incomeReference: { amount: 1175000, source: 'median', months: 5, recurring: false },
      fixed: _pillar(44, true, 55), investment: _pillar(12, true, 10), savings: _pillar(8, true, 5), guiltFree: _pillar(16, true, 20) },
  ],
  adherenceScore: 75,
  streak: 3,
  okCount: 18,
  maxOk: 24,
  avgIncome: 1169000,
  avgFixed:      { pct: 50, okRate: 80, target: 55 },
  avgInvestment: { pct: 11, okRate: 80, target: 10 },
  avgSavings:    { pct:  6, okRate: 80, target:  5 },
  avgGuiltFree:  { pct: 19, okRate: 80, target: 20 },
  reserveHealth: {
    complete: false, currentMonths: 4.2, targetMonths: 6,
    currentBalance: 2200000, targetAmount: 3138000, pct: 70,
    avgSpending: 523000, name: 'Economias', gapAmount: 938000, gapMonths: 1.8,
  },
};

// ─── 6. Dashboard web (fetchMonthlySpendingReport) ───────────────────────────

const dashboard = {
  month: '2026-05',
  // Despesa do mês INTEIRA — fixos 540k + livre 230k + outros 87,73k = 857,73k,
  // onde `other` = categorizadas 60k + ocultas 12k + sem categoria 15,73k. É a
  // fonte de "Despesa total" e do hero; somar só fixos+livre deixava os 60k de
  // `other` de fora (em fixture sintético, com as categorias não configuradas, isso zerava a
  // despesa inteira e o e-mail anunciava sobra num mês de déficit).
  //
  // `hiddenExpenses` e `unplanned` abaixo são o MESMO cenário de junho que o
  // fixture `plano` descreve (3 transações sem categoria somando 15.730, que o
  // `uncategorizedReview` lista, mais 12.000 de categorias ocultas). Eram
  // ausentes aqui, e `buildAllocationSummary` os lia como zero: as capturas do
  // Dashboard e do Plano mostravam "Não alocado" R$ 1.700,00 contra R$ 1.422,70
  // para o mesmo mês — a divergência que a v2.118.0 tirou do código, sobrevivendo
  // no fixture.
  expenses: { fixed: 540000, guiltFree: 230000, categorizedOther: 60000, hidden: 12000, uncategorized: 15730, other: 87730, total: 857730 },
  hiddenExpenses: 12000,
  unplanned: {
    total: 50730,
    zeroBudget: [{ name: 'Roupas', spent: 35000 }],
    uncategorized: { total: 15730, count: 3 },
  },
  income: {
    budgeted: 1200000, received: 1185000, effective: 1200000,
    categories: [
      { name: 'Salário',   budgeted: 1100000, received: 1100000 },
      { name: 'Freelance', budgeted:  100000, received:   85000 },
    ],
  },
  fixos: {
    budgeted: 532000, spent: 540000, budgetSpent: 500000, payroll: { total: 40000 },
    groups: [
      { group: 'Moradia', budgeted: 250000, spent: 250000, categories: [
        { name: 'Aluguel',    budgeted: 180000, spent: 180000 },
        { name: 'Condomínio', budgeted:  70000, spent:  70000 },
      ] },
      { group: 'Contas', budgeted: 177000, spent: 180000, categories: [
        { name: 'Luz',       budgeted: 90000, spent: 95000 },
        { name: 'Internet',  budgeted: 12000, spent: 12000 },
        { name: 'Água',      budgeted: 40000, spent: 38000 },
        { name: 'Celular',   budgeted: 35000, spent: 35000 },
      ] },
      { group: 'Transporte', budgeted: 105000, spent: 110000, categories: [
        { name: 'Combustível', budgeted: 55000, spent: 60000 },
        { name: 'Seguro auto', budgeted: 50000, spent: 50000 },
      ] },
    ],
  },
  guiltFree: {
    budgeted: 170500, spent: 230000,
    groups: [
      { group: 'Alimentação fora', budgeted: 70000, spent: 95000, categories: [
        { name: 'Restaurantes', budgeted: 50000, spent: 60000 },
        { name: 'iFood',        budgeted: 20000, spent: 35000 },
      ] },
      { group: 'Lazer', budgeted: 75500, spent: 80000, categories: [
        { name: 'Streaming',       budgeted:  5500, spent:  5500 },
        { name: 'Cinema/Shows',    budgeted: 20000, spent: 24500 },
        { name: 'Viagem (fundo)',  budgeted: 50000, spent: 50000 },
      ] },
      { group: 'Compras', budgeted: 25000, spent: 55000, categories: [
        { name: 'Roupas',    budgeted:     0, spent: 35000 },
        { name: 'Presentes', budgeted: 25000, spent: 20000 },
      ] },
    ],
  },
  other: {
    budgeted: 55000, spent: 60000,
    groups: [
      { group: 'Saúde', budgeted: 55000, spent: 60000, categories: [
        { name: 'Farmácia',     budgeted: 20000, spent: 25000 },
        { name: 'Plano dental', budgeted: 35000, spent: 35000 },
      ] },
    ],
  },
  accounts: {
    onBudget: [
      { id: 'a1', name: 'Conta B',       offbudget: 0, balance:  423050 },
      { id: 'a2', name: 'Conta Digital', offbudget: 0, balance:  118020 },
      { id: 'a3', name: 'Conta Corrente A',          offbudget: 0, balance:  -85000 },
      { id: 'a4', name: 'Cartão Ouro',         offbudget: 0, balance: -234000 },
      { id: 'a5', name: 'Cartão Dólar USD',     offbudget: 0, balance:  125000 },
    ],
    offBudget: [
      { id: 'a6', name: 'Investimentos', offbudget: 1, balance: 4850000 },
      { id: 'a7', name: 'Economias',     offbudget: 1, balance: 2200000 },
    ],
  },
  fixedRatioMax: 0.70,
  guiltFreeRatioMax: 0.20,
  // `budgeted` de Investimentos/Reserva é o APORTE AGENDADO do mês (a fonte do
  // alvo dos pilares), não uma fração da receita.
  investimento: {
    budgeted: 120000, spent: 130000, contribution: 130000,
    netFlow: 130000, withdrawn: 0,
  },
  reserva: {
    budgeted: 60000, spent: 70000, contribution: 70000,
    netFlow: 70000, withdrawn: 0,
  },
};

// Campos top-level de /api/dashboard além de `spending` (mesma forma do
// buildDashboardPayload em daemon/pagedata.js) — alimentam Agendamentos,
// Últimas transações, chips do hero e sparkline de patrimônio. Datas
// relativas ao FIXED_NOW do generate.js (2026-06-12).
const dashboardExtras = {
  upcoming: [
    { date: '2026-06-13', name: 'Internet',  amount:  -12000, category: '📶 Internet', accountName: 'Conta B',      accountType: 'checking' },
    { date: '2026-06-15', name: 'Aluguel',   amount: -180000, category: '🏠 Moradia',  accountName: 'Conta B',      accountType: 'checking' },
    { date: '2026-06-20', name: 'Freelance', amount:  150000, category: '💼 Renda',    accountName: 'Conta B',      accountType: 'checking' },
    { date: '2026-06-20', name: 'Streaming', amount:   -5500, category: '📺 Streaming', accountName: 'Cartão Ouro',       accountType: 'creditCard' },
    { date: '2026-06-22', name: 'Academia',  amount:   -9900, category: '🏋️ Saúde',    accountName: 'Conta Digital', accountType: 'checking' },
  ],
  todaySchedules: [
    { name: 'Seguro auto', date: '2026-06-12', amount: -50000, status: 'paid',   category: '🚗 Carro',   accountName: 'Conta B',      accountType: 'checking' },
    { name: 'Celular',     date: '2026-06-12', amount: -35000, status: 'pending', category: '📱 Celular', accountName: 'Conta Digital', accountType: 'checking' },
  ],
  overdueSchedules: [],
  recentTxns: [
    { date: '2026-06-12', description: 'Padaria Santa Cecília', categoryName: '🍽️ Restaurantes', accountName: 'Conta B',       accountType: 'checking',   amount:   -1850 },
    { date: '2026-06-11', description: 'iFood',                 categoryName: '🛵 iFood',        accountName: 'Conta B',       accountType: 'checking',   amount:   -4290 },
    { date: '2026-06-11', description: 'Posto Ipiranga',        categoryName: '⛽ Combustível',  accountName: 'Conta Digital', accountType: 'checking',   amount:  -18000 },
    { date: '2026-06-10', description: 'Transferência',         accountName: 'Conta B', accountType: 'checking', amount: -130000, transferAccount: 'Investimentos' },
    { date: '2026-06-10', description: 'Farmácia São João',     categoryName: '💊 Farmácia',     accountName: 'Conta B',       accountType: 'checking',   amount:   -2550 },
    { date: '2026-06-09', description: 'Compra online', categoryName: '🛍️ Compras', accountName: 'Cartão Ouro', accountType: 'creditCard', amount: -17500,
      installment: require('./installments-fixture.js').installmentFixture() },
  ],
  // Folga até o salário (`computeDailyBudgetTracking`), coerente com a leitura por
  // conta da Projeção (`forecastAccountCash`): saldo bancário 4.560,70 − aluguel
  // atrasado 1.800,00 − essenciais projetados 600,00 = 2.160,70, por 8 dias
  // (12/06 até a véspera do salário de 20/06). A fatura vence depois, em 22/06.
  dailyBudget: {
    mode: 'tracking',
    perDay: 27008,
    daysRemaining: 8,
    available: 216070,
    reserved: 0,
    remainingGoals: { investment: 0, savings: 0 },
    until: '2026-06-20', horizonEnd: '2026-06-19', untilSalary: true, salaryOverdue: false, partial: false,
    components: {
      bankBalance: 456070, commitments: 180000, bills: 0, aportes: 0,
      essentials: 60000, margin: null, creditLimit: 500000, undatedCards: 0,
    },
  },
  overdraft: [],
  // Espelha o saldo da conta Cartão Ouro (accounts.onBudget acima, -234000) — a
  // fatura em aberto já está descontada do "posso gastar hoje", por isso o
  // sinal negativo nunca é Math.abs'd.
  cardDebt: { total: -234000, prev: -198000, delta: -36000 },
  netWorthHistory: {
    '2025-12': 6295000,
    '2026-01': 6410000,
    '2026-02': 6642000,
    '2026-03': 6801000,
    '2026-04': 6987500,
    '2026-05': 7113000,
  },
};

// /api/horizonte — reserva, mês à frente e histórico Big-4 (card Segurança do
// dashboard e o histórico Big-4 da página Plano Consciente). Mesmos
// meses do fixture `big4` do email, no shape web (monthKey em vez de month/year).
const horizonte = {
  ok: true,
  reserve: {
    complete: false, currentBalance: 2200000, currentMonths: 4.2, targetAmount: 3138000,
    pct: 70, targetMonths: 6, gapAmount: 938000, avgSpending: 523000,
  },
  // Dívida na renda (actual/comprometimento.js): parcelas e juros de hoje ÷
  // mediana da receita dos 3 meses fechados. Valores ilustrativos.
  debtService: {
    ratio: 355500 / 1185000, debtMonthly: 355500, incomeMonthly: 1185000,
    incomeMonths: [{ month: '2026-04', received: 1150000 }, { month: '2026-05', received: 1185000 },
      { month: '2026-06', received: 1210000 }],
    items: [], notMonthly: [], reference: { ratio: 0.2885, month: '2026-06', series: 29034 },
  },
  oneMonthAhead: {
    coveragePct: 1.14, openingBalance: 2000000, projectedExpenses: 1750000, shortfall: 0,
    achieved: true, hasData: true,
    currentMonthLabel: 'junho de 2026',
  },
  big4: {
    hasGuiltFree: true,
    adherenceScore: 75,
    streak: 3,
    okCount: 18,
    maxOk: 24,
    history: [
      { monthKey: '2026-01', partial: false, income: 1150000,
        fixed: _pillar(52, true, 55), investment: _pillar(10, true, 10), savings: _pillar(6, true, 5), guiltFree: _pillar(18, true, 20), other: _pillar(5, null, null), unallocated: _pillar(9, null, null) },
      { monthKey: '2026-02', partial: false, income: 1150000,
        fixed: _pillar(56, false, 55), investment: _pillar(9, false, 10), savings: _pillar(5, true, 5), guiltFree: _pillar(22, false, 20), other: _pillar(6, null, null), unallocated: _pillar(2, null, null) },
      { monthKey: '2026-03', partial: false, income: 1180000,
        fixed: _pillar(50, true, 55), investment: _pillar(12, true, 10), savings: _pillar(7, true, 5), guiltFree: _pillar(17, true, 20), other: _pillar(5, null, null), unallocated: _pillar(9, null, null) },
      { monthKey: '2026-04', partial: false, income: 1180000,
        fixed: _pillar(48, true, 55), investment: _pillar(11, true, 10), savings: _pillar(6, true, 5), guiltFree: _pillar(19, true, 20), other: _pillar(7, null, null), unallocated: _pillar(9, null, null) },
      { monthKey: '2026-05', partial: false, income: 1185000,
        fixed: _pillar(48, true, 55), investment: _pillar(11, true, 10), savings: _pillar(4, false, 5), guiltFree: _pillar(19, true, 20), other: _pillar(6, null, null), unallocated: _pillar(12, null, null) },
      { monthKey: '2026-06', partial: true, income: 1200000,
        fixed: _pillar(44, true, 55), investment: _pillar(12, true, 10), savings: _pillar(8, true, 5), guiltFree: _pillar(16, true, 20), other: _pillar(8, null, null), unallocated: _pillar(12, null, null) },
    ],
  },
};

// ─── /api/plano (Plano Consciente) — fusão Categorias + Plano de Gastos/CSP ──
// Pilares com receita-base projetada R$ 12.000: fixos 45% (ok), invest. líquido
// 11% (ok), reserva 6% (ok), gasto livre 19% de teto 20% (warn).
// Coerente com o fixture `dashboard`: Roupas gasta sem orçamento (35,00),
// excessos vêm das categorias em que spent > budgeted lá em cima.
const plano = {
  income: {
    ...dashboard.income, scheduled: 15000, basis: 'projected', partial: true, available: true,
    pillarBase: 1200000, pillarBaseKind: 'projected', receivedRaw: 1185000,
    payroll: {
      state: 'regular', regularNet: 600000, baseAdjustment: 100000,
      regularBasis: 700000, creditedNet: 600000, extraordinaryNet: 0,
    },
  },
  fixos: dashboard.fixos,
  guiltFree: dashboard.guiltFree,
  other: dashboard.other,
  hiddenExpenses: 12000,
  expenses: {
    fixed: 540000, guiltFree: 230000, categorizedOther: 60000,
    hidden: 12000, uncategorized: 15730, other: 87730, total: 857730,
  },
  // Mesmo cálculo que alimenta a barra de Alocação do Dashboard
  // (`buildAllocationSummary`): a composição do Plano lê daqui, não remonta as
  // parcelas a partir de `pillars`.
  allocation: {
    incomeBasis: 1200000,
    parcels: {
      fixed: 540000, guiltFree: 230000, other: 87730,
      investment: 130000, savings: 70000,
    },
    withdrawals: { investment: 0, savings: 0, total: 0 },
    expenses: {
      fixed: 540000, guiltFree: 230000, categorizedOther: 60000,
      hidden: 12000, uncategorized: 15730, other: 87730, total: 857730,
    },
    signedUses: 1057730,
    unallocated: 142270,
    unallocatedFromIncome: 142270,
    deficit: 0,
  },
  classification: {
    enabled: { fixed: true, guiltFree: true },
    configured: { fixed: true, guiltFree: true },
    overlaps: [{ category: 'Streaming', group: 'Lazer' }],
    unmatched: { fixed: ['Seguro residencial antigo'], guiltFree: [] },
    coverage: { classified: 770000, other: 60000, pct: 93 },
  },
  fixedRatioMax: 0.70,
  guiltFreeRatioMax: 0.20,
  investimento: {
    available: true, contributed: 150000, withdrawn: 20000,
    netContribution: 130000, budgetNet: 80000, payroll: 50000,
    otherFlow: 5000, spent: 130000,
    // netFlow == netContribution: é o que `flowZone` faz em produção
    // (`actual/insights.js`). 135000 aqui era um valor impossível, e fazia o
    // Dashboard imprimir R$ 1.350,00 onde o Plano imprime R$ 1.300,00.
    contribution: 150000, netFlow: 130000, budgeted: 60000,
  },
  reserva: {
    available: true, contributed: 70000, withdrawn: 0,
    netContribution: 70000, otherFlow: 0, spent: 70000,
    contribution: 70000, netFlow: 70000, budgeted: 60000,
  },
  pillars: {
    // `targetAmount`/`targetKind` nos QUATRO, como o payload real: sobre uma
    // receita-base de R$ 12.000, 70% são R$ 8.400 e 20% são R$ 2.400. A página
    // não deriva mais esses valores do percentual arredondado.
    fixed: { amount: 540000, pct: 45, target: 70, targetAmount: 840000, targetKind: 'ratio', ok: true, state: 'ok', reason: null, partial: true },
    investment: { amount: 130000, pct: 11, target: 5, targetAmount: 60000, targetKind: 'amount', ok: true, state: 'ok', reason: null, partial: true },
    savings: { amount: 70000, pct: 6, target: 5, targetAmount: 60000, targetKind: 'amount', ok: true, state: 'ok', reason: null, partial: true },
    guiltFree: { amount: 230000, pct: 19, target: 20, targetAmount: 240000, targetKind: 'ratio', ok: true, state: 'warn', reason: null, partial: true },
  },
  quote: {
    text: 'A habilidade financeira mais difícil é fazer a trave parar de se mover depois que o suficiente já foi alcançado.',
    author: 'Morgan Housel',
    ref: 'https://www.morganhousel.com/',
  },
  unplanned: {
    total: 50730,
    zeroBudget: [{ name: 'Roupas', spent: 35000 }],
    uncategorized: { total: 15730, count: 3 },
  },
  overBudget: {
    total: 44500,
    categories: [
      { name: 'iFood',        budgeted: 20000, excess: 15000 },
      { name: 'Restaurantes', budgeted: 50000, excess: 10000 },
      { name: 'Luz',          budgeted: 90000, excess:  5000 },
      { name: 'Combustível',  budgeted: 55000, excess:  5000 },
      { name: 'Farmácia',     budgeted: 20000, excess:  5000 },
      { name: 'Cinema/Shows', budgeted: 20000, excess:  4500 },
    ],
  },
  payroll: {
    state: 'regular', employer: 80000,
    employerParts: { patrocinadora: 20000, fgts: 60000 },
    fixed: { consignado: 30000, contribuicao: 5000, saude: 3000, outro: 2000, total: 40000 },
    investment: 50000, skippedLoanAccounts: [],
  },
  extraordinary: {
    months: [
      { month: '2026-03', items: [{ tipo: 'plr', liquido: 300000 }], amount: 300000, excess: 40000, consumed: 40000, remaining: 260000 },
      { month: '2026-05', items: [{ tipo: 'ferias', liquido: 150000 }], amount: 150000, excess: 0, consumed: 0, remaining: 150000 },
    ],
    total: { extraordinary: 450000, consumed: 40000, remaining: 410000 },
    split: { reserve: 205000, investment: 123000, guiltFree: 82000 },
    shares: { reserve: 0.5, investment: 0.3, guiltFree: 0.2 },
    destination: 'reserve',
  },
};

// ─── /api/uncategorized-suggestions — card "Revisar sem categoria" ───────────
// 3 transações somando 15.730 (== categorias.unplanned.uncategorized.total),
// com sugestão do LLM pré-selecionada no <select>.
const uncategorizedReview = {
  transactions: [
    { id: 'u1', accountName: 'Conta B', date: '2026-06-11', amount: -8730, currency: 'BRL', description: 'PIX QR PADARIA SAO JORGE' },
    { id: 'u2', accountName: 'Conta B', date: '2026-06-10', amount: -4500, currency: 'BRL', description: 'PAG*CINEMARK' },
    { id: 'u3', accountName: 'Cartão Ouro', date: '2026-06-09', amount: -17500, currency: 'BRL', description: 'AMZN MKTP BR*2X4F91' },
  ],
  categories: [
    { id: 'c1',  name: 'Aluguel',       group: 'Moradia' },
    { id: 'c2',  name: 'Condomínio',    group: 'Moradia' },
    { id: 'c3',  name: 'Luz',           group: 'Contas' },
    { id: 'c4',  name: 'Internet',      group: 'Contas' },
    { id: 'c5',  name: 'Água',          group: 'Contas' },
    { id: 'c6',  name: 'Combustível',   group: 'Transporte' },
    { id: 'c7',  name: 'Restaurantes',  group: 'Alimentação fora' },
    { id: 'c8',  name: 'iFood',         group: 'Alimentação fora' },
    { id: 'c9',  name: 'Streaming',     group: 'Lazer' },
    { id: 'c10', name: 'Cinema/Shows',  group: 'Lazer' },
    { id: 'c11', name: 'Roupas',        group: 'Compras' },
    { id: 'c12', name: 'Presentes',     group: 'Compras' },
    { id: 'c13', name: 'Farmácia',      group: 'Saúde' },
  ],
  suggestions: {
    u1: { categoryName: 'Restaurantes', confidence: 'alta' },
    u2: { categoryName: 'Cinema/Shows', confidence: 'alta' },
    u3: { categoryName: 'Presentes',    confidence: 'media' },
  },
};

// ─── 7. Relatórios (relatorios desktop + mobile) ─────────────────────────────

const relatorios = {
  ok: true,
  // Fluxo diário de junho/26 — [dia, receita, despesa] em centavos; dia 12 é
  // "hoje" (FIXED_NOW), 13+ é forecast. Realizado soma 830.000 (= fixos 540k +
  // livre 230k + outros 60k) e o líquido do mês fecha em +230.000 (= hero).
  timeline: {
    month: '2026-06',
    days: [
      [1, 0, 292000], [2, 0, 18500], [3, 0, 9800], [4, 0, 156000], [5, 1100000, 39000],
      [6, 0, 32000], [7, 0, 12400], [8, 0, 27000], [9, 0, 21900], [10, 85000, 148550],
      [11, 0, 17500], [12, 0, 55350],
      [13, 0, 12000], [14, 0, 4000], [15, 0, 180000], [16, 0, 4500], [17, 0, 5000],
      [18, 0, 6000], [19, 0, 5500], [20, 150000, 5500], [21, 0, 4500], [22, 0, 9900],
      [23, 0, 5000], [24, 0, 4600], [25, 0, 5500], [26, 0, 4500], [27, 0, 5000],
      [28, 0, 4500], [29, 0, 4500], [30, 0, 4500],
    ].map(([day, income, expense], i) => ({
      day, date: `2026-06-${String(day).padStart(2, '0')}`,
      income, expense, cash: income - expense, isForecast: i >= 12,
      // Feriado da lista oficial (ANBIMA), como `_buildMesData` o põe no dia.
      holiday: day === 4 ? 'Corpus Christi' : null,
    })),
    todayIndex: 11,
    // Âncora da série: saldo on-budget BRL no INÍCIO do mês.
    // Derivado, não inventado: saldo de hoje (soma de onBudgetBalances,
    // R$ 4.560,70) menos o realizado do dia 1 até hoje (R$ 3.550,00). Assim a
    // linha cruza o dia de hoje exatamente no saldo que as outras telas do
    // fixture mostram — um assunto, um número, inclusive na captura.
    saldoInicial: 101070,
  },
  // Hero (taxa de poupança) + glassrow — mesmo shape de fetchMonthSummary.
  resumo: {
    month: '2026-06', label: 'Jun/26',
    savingsRate: 17, savingsRateTarget: 15,
    investSpent: 130000, reservaSpent: 70000,
    incomeEffective: 1200000, fixedSpent: 540000, fixedBudgeted: 532000,
    guiltFreeSpent: 230000, guiltFreeBudgeted: 170500,
    otherSpent: 60000,
    totalOperational: 830000,
    fixedRatioPct: 45, fixedRatioMax: 0.70,
  },
  // Destino da Despesa — grupos somam 830.000; buckets pintam a barra.
  expenseFlow: {
    income: [
      { group: 'Receitas', category: 'Salário',   value: 1100000 },
      { group: 'Receitas', category: 'Freelance', value:   85000 },
    ],
    spending: [
      { group: '🏠 Moradia',          value: 250000 },
      { group: '🧾 Contas',           value: 180000 },
      { group: '🚗 Transporte',       value: 110000 },
      { group: '🍽️ Alimentação fora', value:  95000 },
      { group: '🎮 Lazer',            value:  80000 },
      { group: '❤️ Saúde',            value:  60000 },
      { group: '🛍️ Compras',          value:  55000 },
    ],
    category: [
      { group: '🏠 Moradia',          category: 'Aluguel',       value: 180000 },
      { group: '🏠 Moradia',          category: 'Condomínio',    value:  70000 },
      { group: '🧾 Contas',           category: 'Luz',           value:  95000 },
      { group: '🧾 Contas',           category: 'Água',          value:  38000 },
      { group: '🧾 Contas',           category: 'Celular',       value:  35000 },
      { group: '🧾 Contas',           category: 'Internet',      value:  12000 },
      { group: '🚗 Transporte',       category: 'Combustível',   value:  60000 },
      { group: '🚗 Transporte',       category: 'Seguro auto',   value:  50000 },
      { group: '🍽️ Alimentação fora', category: 'Restaurantes',  value:  60000 },
      { group: '🍽️ Alimentação fora', category: 'iFood',         value:  35000 },
      { group: '🎮 Lazer',            category: 'Viagem (fundo)', value: 50000 },
      { group: '🎮 Lazer',            category: 'Cinema/Shows',  value:  24500 },
      { group: '🎮 Lazer',            category: 'Streaming',     value:   5500 },
      { group: '❤️ Saúde',            category: 'Plano dental',  value:  35000 },
      { group: '❤️ Saúde',            category: 'Farmácia',      value:  25000 },
      { group: '🛍️ Compras',          category: 'Roupas',        value:  35000 },
      { group: '🛍️ Compras',          category: 'Presentes',     value:  20000 },
    ],
    totals: { income: 1185000, expense: 830000 },
    buckets: {
      '🏠 Moradia': 'fixed', '🧾 Contas': 'fixed', '🚗 Transporte': 'fixed',
      '🍽️ Alimentação fora': 'guiltFree', '🎮 Lazer': 'guiltFree', '🛍️ Compras': 'guiltFree',
      '❤️ Saúde': 'other',
    },
    // Corte "Por pilar": os mesmos 830.000, por categoria; abaixo de 2% soma por grupo.
    pillars: {
      fixed: { total: 540000, categories: [
        { category: 'Aluguel', value: 180000 }, { category: 'Luz', value: 95000 },
        { category: 'Condomínio', value: 70000 }, { category: 'Combustível', value: 60000 },
        { category: 'Seguro auto', value: 50000 }, { category: 'Água', value: 38000 },
        { category: 'Celular', value: 35000 }, { category: '🧾 Contas · outras', value: 12000 },
      ] },
      guiltFree: { total: 230000, categories: [
        { category: 'Restaurantes', value: 60000 }, { category: 'Viagem (fundo)', value: 50000 },
        { category: 'iFood', value: 35000 }, { category: 'Roupas', value: 35000 },
        { category: 'Cinema/Shows', value: 24500 }, { category: 'Presentes', value: 20000 },
        { category: '🎮 Lazer · outras', value: 5500 },
      ] },
      other: { total: 60000, categories: [
        { category: 'Plano dental', value: 35000 }, { category: 'Farmácia', value: 25000 },
      ] },
    },
  },
};

const relatoriosHistorico = {
  ok: true,
  // A base simulada começa em jan/26: 12 é o teto consultado pelo servidor,
  // mas o payload e o rótulo carregam somente as 5 competências disponíveis.
  windowMonths: 5,
  // A Agenda nunca teve fixture: a captura de Relatórios sempre saiu com "Não
  // foi possível carregar a agenda agora" — um estado de erro publicado no
  // README e no site como se o app estivesse quebrado. Passou despercebido
  // enquanto ela era o card de baixo; virou metade da tela quando ganhou a
  // coluna direita.
  //
  // Nomes REAIS de agendamento e categoria: os curtos cabem em qualquer largura
  // e esconderiam justamente o aperto de coluna que a captura deve revelar.
  agenda: {
    atrasados: [
      { date: '2026-06-05', name: 'Aluguel + condomínio', category: 'Moradia',
        amount: -285000, status: 'overdue', daysLate: 7 },
    ],
    hoje: [
      { date: '2026-06-12', name: 'Faculdade — mensalidade', category: 'Educação',
        amount: -234000, status: 'pending' },
      { date: '2026-06-12', name: 'Internet óptica 700MB', category: 'Contas',
        amount: -14990, status: 'paid' },
    ],
    restanteMes: [
      { date: '2026-06-15', name: 'Salário', category: 'Receitas recorrentes',
        amount: 1185000, status: 'pending' },
      { date: '2026-06-18', name: 'Plano de saúde familiar', category: 'Saúde',
        amount: -180000, status: 'pending' },
      { date: '2026-06-20', name: 'Cartão Roxo — fatura', category: 'Cartão de crédito',
        amount: -320000, status: 'pending' },
      { date: '2026-06-25', name: 'Doméstica — diarista', category: 'Serviços',
        amount: -260000, status: 'pending' },
      { date: '2026-06-28', name: 'Academia + personal', category: 'Saúde',
        amount: -32900, status: 'pending' },
    ],
  },
  // 5 meses fechados (shape de _summarizeMonth), começando dinamicamente na
  // primeira competência disponível. Mesmos percentuais do histórico Big-4
  // (savingsRate = invest+reserva; fixedRatioPct = pilar fixos).
  // investSpent/reservaSpent consistentes com savingsRate: (inv+res)/receita.
  // `totalExpenses` é maior que fixos+livre+outros de propósito: a diferença é o
  // gasto oculto e não-categorizado, que só o gráfico "Receita × Despesa" mostra.
  meses: [
    { month: '2026-01', label: 'Jan/26', hasData: true, incomeEffective: 1150000, fixedSpent: 598000, fixedBudgeted: 600000, guiltFreeSpent: 207000, guiltFreeBudgeted: 210000,
      otherSpent: 15000, totalOperational: 820000, investSpent: 120000, reservaSpent: 64000, savingsRate: 16, fixedRatioPct: 52,
      totalExpenses: 838000, incomeRecurring: 1050000, incomeVariable: 100000 },
    { month: '2026-02', label: 'Fev/26', hasData: true, incomeEffective: 1150000, fixedSpent: 644000, fixedBudgeted: 600000, guiltFreeSpent: 253000, guiltFreeBudgeted: 210000,
      otherSpent: 22000, totalOperational: 919000, investSpent: 105000, reservaSpent: 56000, savingsRate: 14, fixedRatioPct: 56,
      totalExpenses: 940000, incomeRecurring: 1050000, incomeVariable: 100000 },
    { month: '2026-03', label: 'Mar/26', hasData: true, incomeEffective: 1180000, fixedSpent: 590000, fixedBudgeted: 610000, guiltFreeSpent: 201000, guiltFreeBudgeted: 210000,
      otherSpent: 12000, totalOperational: 803000, investSpent: 150000, reservaSpent: 74200, savingsRate: 19, fixedRatioPct: 50,
      totalExpenses: 819000, incomeRecurring: 1050000, incomeVariable: 130000 },
    { month: '2026-04', label: 'Abr/26', hasData: true, incomeEffective: 1180000, fixedSpent: 566000, fixedBudgeted: 610000, guiltFreeSpent: 224000, guiltFreeBudgeted: 210000,
      otherSpent: 18000, totalOperational: 808000, investSpent: 130000, reservaSpent: 70600, savingsRate: 17, fixedRatioPct: 48,
      totalExpenses: 832000, incomeRecurring: 1050000, incomeVariable: 130000 },
    { month: '2026-05', label: 'Mai/26', hasData: true, incomeEffective: 1185000, fixedSpent: 569000, fixedBudgeted: 610000, guiltFreeSpent: 225000, guiltFreeBudgeted: 210000,
      otherSpent: 60000, totalOperational: 854000, investSpent: 120000, reservaSpent: 57750, savingsRate: 15, fixedRatioPct: 48,
      totalExpenses: 873000, incomeRecurring: 1055000, incomeVariable: 130000 },
  ],
  // Saldo REAL de fechamento — não a soma corrida das barras acima. Fecha com a
  // grade: Caixa(m) = Caixa(m−1) + Não alocado + Outras transferências, e a
  // amortização de R$ 2.500 em Mar/26 é a única transferência fora dos aportes.
  saldos: [
    { month: '2026-01', label: 'Jan/26', saldo: 612400 },
    { month: '2026-02', label: 'Fev/26', saldo: 661400 },
    { month: '2026-03', label: 'Mar/26', saldo: 548200 },
    { month: '2026-04', label: 'Abr/26', saldo: 695600 },
    { month: '2026-05', label: 'Mai/26', saldo: 829850 },
  ],
  // Grade “Realizado mês a mês” — mesmo shape de buildHistoricalGrade. O bucket
  // `outros` é a diferença até `totalExpenses`, não o `otherSpent` resumido
  // acima: a grade precisa fechar com o gráfico Receita × Despesa ao lado.
  grade: {
    label: 'Jan/26–Mai/26',
    months: [
      { month: '2026-01', label: 'Jan/26', receita: 1150000, despesa: 838000, aportes: 184000, destinado: 1022000, saldo: 128000, saldoOrcado: null, transferencias: 0 },
      { month: '2026-02', label: 'Fev/26', receita: 1150000, despesa: 940000, aportes: 161000, destinado: 1101000, saldo: 49000, saldoOrcado: null, transferencias: 0 },
      { month: '2026-03', label: 'Mar/26', receita: 1180000, despesa: 819000, aportes: 224200, destinado: 1043200, saldo: 136800, saldoOrcado: null, transferencias: -250000 },
      { month: '2026-04', label: 'Abr/26', receita: 1180000, despesa: 832000, aportes: 200600, destinado: 1032600, saldo: 147400, saldoOrcado: null, transferencias: 0 },
      { month: '2026-05', label: 'Mai/26', receita: 1185000, despesa: 873000, aportes: 177750, destinado: 1050750, saldo: 134250, saldoOrcado: null, transferencias: 0 },
    ],
    incomeSources: [
      { cat: 'Salário', values: [1050000, 1050000, 1050000, 1050000, 1055000] },
      { cat: 'Freelance', values: [100000, 100000, 130000, 130000, 130000] },
    ],
    buckets: [
      {
        key: 'fixos',
        values: [598000, 644000, 590000, 566000, 569000],
        groups: [{
          grp: 'Moradia e Contas',
          values: [598000, 644000, 590000, 566000, 569000],
          cats: [{ cat: 'Custos fixos', values: [598000, 644000, 590000, 566000, 569000] }],
        }],
      },
      {
        key: 'guilt',
        values: [207000, 253000, 201000, 224000, 225000],
        groups: [{
          grp: 'Lazer e Alimentação',
          values: [207000, 253000, 201000, 224000, 225000],
          cats: [{ cat: 'Gasto livre', values: [207000, 253000, 201000, 224000, 225000] }],
        }],
      },
      {
        key: 'inv',
        values: [120000, 105000, 150000, 130000, 120000],
        groups: [],
      },
      {
        key: 'res',
        values: [64000, 56000, 74200, 70600, 57750],
        groups: [],
      },
      {
        key: 'outros',
        values: [33000, 43000, 28000, 42000, 79000],
        groups: [{
          grp: 'Não classificado',
          values: [33000, 43000, 28000, 42000, 79000],
          cats: [
            { cat: 'Gasto oculto', values: [19800, 25800, 16800, 25200, 47400] },
            { cat: 'Sem categoria', values: [13200, 17200, 11200, 16800, 31600] },
          ],
        }],
      },
    ],
  },
  // Saldo REAL da conta Reserva no fechamento de cada mês.
  reservaSaldos: [
    { month: '2026-01', label: 'Jan/26', saldo: 1350000 },
    { month: '2026-02', label: 'Fev/26', saldo: 1406000 },
    { month: '2026-03', label: 'Mar/26', saldo: 1480200 },
    { month: '2026-04', label: 'Abr/26', saldo: 1550800 },
    { month: '2026-05', label: 'Mai/26', saldo: 1608550 },
  ],
  savingsRateTarget: 15,
  fixedRatioMax: 0.70,
  // Card Transferências — cada categoria em dois sentidos, lado da conta
  // corrente: `credit` entrou (ex.: empréstimo), `debit` saiu (aporte a
  // Investimentos/Reserva, amortização). Consistente em ordem de grandeza com
  // investSpent/reservaSpent acima (métrica diferente: fluxo por categoria no
  // lado on-budget, não saldo líquido da conta de destino). Em Mar/26 um
  // empréstimo novo quita outro: líquido −R$ 2.500,00, com os dois sentidos.
  xfers: [
    { month: '2026-01', label: 'Jan/26', byCategory: {
      '📈 Investimentos': { credit: 0, debit: 120000 }, '🐷 Reserva': { credit: 0, debit: 64000 } } },
    { month: '2026-02', label: 'Fev/26', byCategory: {
      '📈 Investimentos': { credit: 0, debit: 105000 }, '🐷 Reserva': { credit: 0, debit: 56000 } } },
    { month: '2026-03', label: 'Mar/26', byCategory: {
      '📈 Investimentos': { credit: 0, debit: 150000 }, '🐷 Reserva': { credit: 0, debit: 74200 },
      '🔁 Empréstimos': { credit: 1000000, debit: 1250000 } } },
    { month: '2026-04', label: 'Abr/26', byCategory: {
      '📈 Investimentos': { credit: 0, debit: 130000 }, '🐷 Reserva': { credit: 0, debit: 70600 } } },
    { month: '2026-05', label: 'Mai/26', byCategory: {
      '📈 Investimentos': { credit: 0, debit: 120000 }, '🐷 Reserva': { credit: 0, debit: 57750 } } },
  ],
  // Concentração de gastos (card "Concentração de gastos") — cauda longa dos 5
  // meses fechados: 10 maiores = 31% do gasto, metade em 34 de 486 transações.
  // `largest` alimenta o expansor recolhido do card; soma ≈ 31% de totalCents.
  concentracao: {
    windowMonths: 5, totalTxns: 486, totalCents: 4830000,
    n50: 34, n50Share: 34 / 486, top10Share: 0.31,
    largest: [
      { date: '2026-05-12', description: 'Concessionária', amount: -320000 },
      { date: '2026-04-28', description: 'Reforma do apartamento', amount: -280000 },
      { date: '2026-03-15', description: 'Viagem — passagens', amount: -220000 },
      { date: '2026-05-05', description: 'Seguro do carro', amount: -180000 },
      { date: '2026-02-20', description: 'Plano de saúde', amount: -140000 },
      { date: '2026-04-09', description: 'Curso de inglês', amount: -110000 },
      { date: '2026-01-30', description: 'IPTU — cota única', amount: -90000 },
      { date: '2026-03-02', description: 'Supermercado', amount: -70000 },
      { date: '2026-05-21', description: 'Dentista', amount: -50000 },
      { date: '2026-02-11', description: 'Manutenção do carro', amount: -27300 },
    ],
  },
  // Tendência de gasto (linha extra na legenda do card Rigidez): fixos +9% em
  // 18 meses de razão — lifestyle creep visível.
  tendencia: {
    monthsUsed: 18,
    fixed: { slopePerMonth: 21000, pctVsFirst: 0.09 },
    operational: { slopePerMonth: 34000, pctVsFirst: 0.06 },
  },
  // Mesma série do sparkline do dashboard (centavos).
  // Inclui o off-budget inteiro (imóvel − financiamento − empréstimos), como
  // NET_WORTH_SCOPE promete e como `liveNetWorth` calcula. A deriva mensal do
  // financiamento (~R$ 1.500,00 de amortização) é o que faz a série subir além
  // dos aportes.
  // O servidor recorta `netWorthHistory` à janela [primeiro, último mês de
  // `meses`]; meses pré-orçamento não têm entrada (o estado começa quando o
  // orçamento nasce), e 2026-06 fica fora por ser o mês corrente.
  netWorthHistory: {
    '2026-01': 87556390,
    '2026-02': 87888640,
    '2026-03': 88147890,
    '2026-04': 88434390,
    '2026-05': 88659890,
  },
  projecao: [],
};

// ─── 8. Contas (web) ──────────────────────────────────────────────────────────

const ACCOUNT_TYPES = {
  'Conta B': 'checking', 'Conta Digital': 'checking', 'Conta Corrente A': 'checking',
  'Cartão Ouro': 'creditCard', 'Cartão Dólar USD': 'creditCard',
  Investimentos: 'investment', Economias: 'savings',
  // O imóvel e as duas dívidas existem para a fixture bater com
  // `forecastOffBudget.anchor` (imóvel − financiamento − empréstimos). Sem eles
  // a página Contas e a Projeção partiam de valores muito diferentes, e os dois screenshots publicados se contradiziam.
  'Imóvel': 'asset', 'Financiamento Exemplo': 'loan', 'Empréstimo Digital': 'loan',
};

function _acctTxns(accountName, entries) {
  return entries.map(([date, description, amount, categoryName, transferAccount]) => ({
    id: `${accountName}-${date}`, date, description, amount,
    categoryName: categoryName ?? null, accountName, transferAccount: transferAccount ?? null,
  }));
}

const contas = {
  month: '2026-06',
  isCurrentMonth: true,
  accounts: {
    onBudget: [
      { id: 'a1', name: 'Conta B', offbudget: 0, balance: 423050, accountType: ACCOUNT_TYPES['Conta B'],
        transactionCount: 2,
        transactions: _acctTxns('Conta B', [
          ['2026-06-03', 'Restaurante Fasano', -6300, 'Restaurantes'],
          ['2026-06-01', 'Aporte Economias', -50000, null, 'Economias'],
        ]) },
      { id: 'a2', name: 'Conta Digital', offbudget: 0, balance: 118020, accountType: ACCOUNT_TYPES['Conta Digital'],
        transactionCount: 1,
        transactions: _acctTxns('Conta Digital', [
          ['2026-06-04', 'iFood', -3500, 'iFood'],
        ]) },
      { id: 'a3', name: 'Conta Corrente A', offbudget: 0, balance: -85000, accountType: ACCOUNT_TYPES['Conta Corrente A'],
        transactionCount: 2,
        transactions: _acctTxns('Conta Corrente A', [
          ['2026-06-05', 'Aluguel', -180000, 'Aluguel'],
          ['2026-06-05', 'Salário', 1100000, 'Salário'],
        ]) },
      { id: 'a4', name: 'Cartão Ouro', offbudget: 0, balance: -234000, accountType: ACCOUNT_TYPES['Cartão Ouro'],
        bills: { latest: null, reconciled: null, openEstimate: { cycle: 0, toPay: 234000,
          revolving: 0, total: 234000, from: '2026-05-28', to: '2026-06-28', due: '2026-07-05',
          toPayEstimated: true, toPayDue: '2026-06-05' } },
        transactionCount: 1,
        transactions: _acctTxns('Cartão Ouro', [
          ['2026-06-02', 'Fatura Cartão Ouro', -234000, null],
        ]) },
      { id: 'a5', name: 'Cartão Dólar USD', offbudget: 0, balance: 125000, accountType: ACCOUNT_TYPES['Cartão Dólar USD'],
        transactionCount: 1,
        transactions: _acctTxns('Cartão Dólar USD', [
          ['2026-06-10', 'Netflix', -5590, 'Streaming'],
        ]) },
    ],
    offBudget: [
      { id: 'a6', name: 'Investimentos', offbudget: 1, balance: 4850000, accountType: ACCOUNT_TYPES.Investimentos,
        transactionCount: 1,
        transactions: _acctTxns('Investimentos', [
          ['2026-06-01', 'Aporte mensal', 130000, null, 'Conta B'],
        ]) },
      { id: 'a7', name: 'Economias', offbudget: 1, balance: 2200000, accountType: ACCOUNT_TYPES.Economias,
        transactionCount: 1,
        transactions: _acctTxns('Economias', [
          ['2026-06-01', 'Aporte Economias', 50000, null, 'Conta B'],
        ]) },
      // `a8`/`a9` já eram referenciados pelos contratos de dívida
      // (`loans[].account.id`) sem existir na lista de contas. O imóvel fecha a
      // conta: 1.320.162,44 − 486.350,00 − 12.480,00 = 821.332,44, que é
      // exatamente `forecastOffBudget.anchor`.
      { id: 'a10', name: 'Imóvel', offbudget: 1, balance: 65000000, accountType: ACCOUNT_TYPES['Imóvel'],
        transactionCount: 0, transactions: [] },
      { id: 'a8', name: 'Financiamento Exemplo', offbudget: 1, balance: -48635000,
        accountType: ACCOUNT_TYPES['Financiamento Exemplo'], transactionCount: 0, transactions: [] },
      { id: 'a9', name: 'Empréstimo Digital', offbudget: 1, balance: -1248000,
        accountType: ACCOUNT_TYPES['Empréstimo Digital'], transactionCount: 0, transactions: [] },
    ],
  },
  scope: { source: 'AB_ACCOUNTS', omittedOpenAccounts: ['Conta arquivo antigo'] },
  overdraft: [{ name: 'Conta Corrente A', limit: 100000, currency: 'BRL' }],
  overdraftAsOf: 'current',
  // Duas favoritas: é o estado que a página passou a ter por padrão, e é o que
  // o screenshot precisa mostrar. Com três ou menos, o extrato já vem aberto.
  favorites: ['a3', 'a2'],
  netWorthHistory: {
    '2026-01': 6820000, '2026-02': 6910000, '2026-03': 7050000,
    '2026-04': 7180000, '2026-05': 7290000, '2026-06': 7397070,
  },
  // Dívidas e investimentos são sempre do estado ATUAL — pagedata.js manda vazio
  // para mês histórico (ver contasHistorico abaixo). Um cartão por conta de dívida
  // (extrato e Open Finance) + um contrato sem conta: a grade que o screenshot mostra.
  // `contract.numero` fica de FORA de propósito: o screenshot é público e o
  // identificador do contrato nunca sai do store 0600 para fixture/documentação.
  debts: {
    cards: [
      {
        accountId: 'a11', name: 'Empréstimo B', balance: -180350000, source: 'extrato', institution: 'Credora Exemplo',
        freshness: { lastEntryDate: '2026-05-25', daysSince: 18, stale: false },
        contract: { amortizacao: 'percentual-fixo', indexador: 'INPC',
          juros: { taxa: 0.0091, periodo: 'mensal' }, prestacao: 2600000, prazoRemanescente: null,
          desconto: 'folha', extratoEm: '2026-06-05' },
        reconciliation: { date: '2026-05-25', statement: -180350000, ledger: -180350000, difference: 0 },
        installments: [{
          dueDate: '2026-05-25', paidDate: '2026-05-25', amount: 2600000,
          charges: 2950000, amortization: -350000,
          breakdown: {
            balanceBefore: 180000000, balanceAfter: 180350000,
            interest: 1600000, correction: 900000, iof: 300000, insurance: null,
            fees: 150000, lateFees: null, charges: 2950000, amortization: -350000,
            interestRate: 1600000 / 180000000, correctionRate: 900000 / 180000000,
            costRate: 2950000 / 180000000,
          },
        }],
        effectiveAnnualCost: null, bank: null,
      },
      {
        accountId: 'a8', name: 'Financiamento Exemplo', balance: -48635000, source: 'extrato', institution: 'Banco Exemplo',
        freshness: { lastEntryDate: '2026-06-01', daysSince: 11, stale: false },
        contract: { amortizacao: 'SAC', indexador: 'TR',
          juros: { taxa: 0.047, periodo: 'anual' }, prestacao: 2285500, prazoRemanescente: 312,
          desconto: 'conta', extratoEm: '2026-06-10' },
        reconciliation: { date: '2026-06-01', statement: -48635000, ledger: -48635000, difference: 0 },
        installments: [
          { dueDate: '2026-06-01', paidDate: '2026-06-01', amount: 2294500, charges: null, amortization: null,
            breakdown: { balanceBefore: 48908013, balanceAfter: 48635000,
              interest: null, correction: null, iof: null, insurance: 10360,
              fees: 970, lateFees: null, charges: null, amortization: 1100000,
              interestRate: null, correctionRate: null, costRate: null } },
        ],
        effectiveAnnualCost: null,
        bank: { cet: 0.112, installmentsPaid: 48, termMonths: 360, installmentsOverdue: 0, outstandingBalance: 49010000 },
      },
      {
        accountId: 'a9', name: 'Empréstimo Digital', balance: -1248000, source: 'pluggy', institution: 'Nubank',
        freshness: null, contract: null, reconciliation: null, installments: [], effectiveAnnualCost: null,
        bank: { cet: 0.294, installmentsPaid: 3, termMonths: 12, installmentsOverdue: 0, outstandingBalance: 1262000 },
      },
    ],
    unlinked: [
      {
        loan: {
          id: 'loan-bb', itemId: 'item-bb', institutionName: 'Banco do Brasil', type: 'PERSONAL',
          originalAmount: 800000, outstandingBalance: 540000, cet: 0.3811, interestRate: 0.3012,
          termMonths: 24, installmentsPaid: 9, installmentsRemaining: 15, installmentsOverdue: 0,
          contractDate: '2025-09-10', dueDate: '2026-07-10',
        },
        state: 'unmatched', account: null, freeAccounts: [],
      },
    ],
  },
  investments: [
    {
      accountId: 'a6', rotulo: 'Investimentos', papel: 'investimento',
      linkedItems: [{ id: 'item-1', institutionName: 'Toro Investimentos' }],
      state: 'reconciled', subtotalCents: 4850000, ledgerCents: 4850000, diffCents: 0,
      availableTodayCents: 4200000, lockedCents: 650000, lockedUntil: null,
      unknownLiquidityCents: 0, positionCount: 4, updatedAt: '2026-06-10', candidateItems: [],
    },
    {
      accountId: 'a7', rotulo: 'Economias', papel: 'reserva',
      linkedItems: [{ id: 'item-2', institutionName: 'Tesouro Direto' }],
      state: 'reconciled', subtotalCents: 2200000, ledgerCents: 2200000, diffCents: 0,
      availableTodayCents: 2200000, lockedCents: 0, lockedUntil: null,
      unknownLiquidityCents: 0, positionCount: 2, updatedAt: '2026-06-08', candidateItems: [],
    },
  ],
  // Chips de índice ao vivo (decisão de 19/09/2026): o TR da Caixa, o INPC da
  // CREDORA (quando houver contrato) e o CDI da Reserva. Datas no relógio das
  // capturas (12/06/2026) — nada "atualizado" no futuro.
  indicadores: {
    updatedAt: '2026-06-11T10:24:00-03:00',
    series: {
      tr: { value: 0.1687, refDate: '2026-06-01', available: true, prevValue: 0.166, prevRefDate: '2026-05-01', source: 'BCB SGS 226' },
      inpc: { value: 0.26, refDate: '2026-05-01', available: true, prevValue: 0.21, prevRefDate: '2026-04-01', source: 'IBGE via BCB SGS 188' },
      inpc12: { value: 3.98, refDate: '2026-05-01', available: true, prevValue: 3.72, prevRefDate: '2026-04-01', source: 'IBGE via BCB SGS 188' },
      cdi: { value: 13.65, refDate: '2026-06-11', available: true, prevValue: 13.63, prevRefDate: '2026-06-10', source: 'BCB SGS 4389' },
    },
  },
};

const contasHistorico = {
  ...contas,
  month: '2026-05',
  isCurrentMonth: false,
  accounts: {
    onBudget: contas.accounts.onBudget.map(account => ({
      ...account,
      balance: ({
        'Conta B': 476350,
        'Conta Digital': 121520,
        'Conta Corrente A': -42000,
        'Cartão Ouro': -198000,
        'Cartão Dólar USD': 128500,
      })[account.name],
      transactionCount: 0,
      transactions: [],
    })),
    offBudget: contas.accounts.offBudget.map(account => ({
      ...account,
      balance: account.name === 'Investimentos' ? 4590000 : 2050000,
      transactionCount: 0,
      transactions: [],
    })),
  },
  overdraft: [],
  overdraftAsOf: 'unavailable-historical',
  // Mês histórico não tem dívidas/investimentos — pagedata.js manda [] (estado
  // ATUAL não projeta para trás).
  debts: { cards: [], unlinked: [] },
  investments: [],
};

// ─── 9. Transações (web) ──────────────────────────────────────────────────────

const _INCOME_CATEGORIES = new Set(['Salário', 'Freelance']);

/** Mesma regra de `classifyTransaction` (actual/fluxo.js), para a fixture. */
function _flowKind({ accountName, categoryName, transferAccount, offBudget }) {
  if (offBudget || /( USD|\(USD\))$/i.test(accountName)) return 'fora';
  if (transferAccount) return 'transferencia';
  return _INCOME_CATEGORIES.has(categoryName) ? 'receita' : 'despesa';
}

/** ID do catálogo da revisão (o que `/api/categories` serve no fake server); a
 * categoria que o catálogo não tem ganha um ID próprio, nunca `null`. */
function _categoryIdOf(categoryName) {
  if (!categoryName) return null;
  const known = uncategorizedReview.categories.find(category => category.name === categoryName);
  return known ? known.id : `cat-${categoryName}`;
}

// Favorecido do Actual por descrição. Como no orçamento real, a descrição é a
// nota (o texto do banco) e parte das transações não tem favorecido — a coluna
// Favorecido de Transações mostra o traço nelas.
const _PAYEES = new Map([
  ['Aluguel', 'Imobiliária Vila'],
  ['iFood', 'iFood'],
  ['Restaurante Fasano', 'Restaurante Fasano'],
  ['Fatura Cartão Ouro', 'Cartão Ouro'],
  ['Pão de Açúcar', 'Pão de Açúcar'],
  ['Outback', 'Outback'],
  ['Cinemark', 'Cinemark'],
  ['Farmácia São Paulo', 'Farmácia São Paulo'],
  ['Condomínio Edifício', 'Condomínio Edifício'],
  ['Spotify', 'Spotify'],
  ['Amazon', 'Amazon'],
]);

function _txn(date, description, amount, accountName, categoryName, transferAccount, offBudget = false, id) {
  return {
    id: id || `${accountName}-${date}-${amount}`,
    date,
    amount,
    description,
    notes: description,
    payeeName: _PAYEES.get(description) ?? '',
    importedDescription: '',
    accountName,
    categoryId: _categoryIdOf(categoryName),
    categoryName: categoryName ?? null,
    // Mesma regra de `fetchEditLock` (actual/insights.js): a fixture não tem split.
    editable: !offBudget && !transferAccount,
    transferAccount: transferAccount ?? null,
    currency: /( USD|\(USD\))$/i.test(accountName) ? 'USD' : 'BRL',
    offBudget,
    flowKind: _flowKind({ accountName, categoryName, transferAccount, offBudget }),
  };
}

const _transacoes = [
    _txn('2026-06-05', 'Salário', 1100000, 'Conta Corrente A', 'Salário'),
    _txn('2026-06-05', 'Aluguel', -180000, 'Conta Corrente A', 'Aluguel'),
    _txn('2026-06-04', 'iFood', -3500, 'Conta Digital', 'iFood'),
    _txn('2026-06-03', 'Restaurante Fasano', -6300, 'Conta B', 'Restaurantes'),
    _txn('2026-06-03', 'Posto Ipiranga', -5200, 'Conta B', 'Combustível'),
    _txn('2026-06-02', 'Fatura Cartão Ouro', -234000, 'Cartão Ouro', 'Cartão'),
    _txn('2026-06-01', 'Aporte Economias', -50000, 'Conta B', null, 'Economias'),
    _txn('2026-06-01', 'Aporte Economias', 50000, 'Economias', null, 'Conta B'),
    _txn('2026-06-01', 'Aporte mensal', -130000, 'Conta B', null, 'Investimentos'),
    _txn('2026-06-01', 'Aporte mensal', 130000, 'Investimentos', null, 'Conta B'),
    _txn('2026-06-11', 'PIX QR PADARIA SAO JORGE', -8730, 'Conta B', null, null, false, 'u1'),
    _txn('2026-06-10', 'PAG*CINEMARK', -4500, 'Conta B', null, null, false, 'u2'),
    _txn('2026-06-09', 'AMZN MKTP BR*2X4F91', -17500, 'Cartão Ouro', null, null, false, 'u3'),
    _txn('2026-05-31', 'Pão de Açúcar', -23400, 'Conta B', 'Supermercado'),
    _txn('2026-05-30', 'Outback', -18900, 'Conta B', 'Restaurantes'),
    _txn('2026-05-29', 'Cinemark', -12000, 'Conta Digital', 'Cinema/Shows'),
    _txn('2026-05-28', 'Uber', -1800, 'Conta B', 'Transporte'),
    _txn('2026-05-27', 'Farmácia São Paulo', -4200, 'Conta B', 'Farmácia'),
    _txn('2026-05-26', 'Renner', -12000, 'Conta B', null),
    _txn('2026-05-25', 'Amazon', -8900, 'Cartão Ouro', null),
    _txn('2026-05-24', 'Freelance — projeto X', 85000, 'Conta Corrente A', 'Freelance'),
    _txn('2026-05-22', 'Condomínio Edifício', -70000, 'Conta Corrente A', 'Condomínio'),
    _txn('2026-05-20', 'Spotify', -2190, 'Conta Digital', 'Streaming'),
];
_transacoes.find(transaction => transaction.id === 'u3').installment = require('./installments-fixture.js').installmentFixture();
for (const number of [2, 3]) {
  const transaction = _txn(`2026-0${number + 5}-09`, 'Compra online', -17500, 'Cartão Ouro', null, null, false, 'installment-' + number);
  transaction.installment = require('./installments-fixture.js').installmentFixture(number);
  _transacoes.push(transaction);
}

/**
 * Payload de /api/transacoes. As revisões só existem no mês em andamento
 * (junho, o `FIXED_NOW` das capturas); as contagens são as das listas
 * `uncategorizedReview` e `payeeReview`, declaradas abaixo — por isso é função.
 * @param {string} month
 */
function _transactionsPayload(month) {
  const transactions = _transacoes.filter(transaction => transaction.date.startsWith(month));
  const reviewCounts = month === '2026-06'
    ? { category: uncategorizedReview.transactions.length, payee: payeeReview.transactions.length }
    : null;
  return { transactions, reviewCounts };
}

const payeeReview = {
  transactions: [
    {
      ..._txn('2026-06-12', 'Pagamento identificado', -1290, 'Conta B', null, null, false, 'p1'),
      payeeName: '',
      notes: 'COMPRA CARTAO CAFE CENTRO',
    },
  ],
  suggestions: {
    p1: { payeeName: 'Café do Centro', confidence: 'alta' },
  },
};

// ─── Mês futuro (julho e agosto/26) ──────────────────────────────────────────
// O que /api/dashboard e /api/mes devolvem para um mês que ainda não começou:
// só o agendado e o lançamento futuro. UMA lista de eventos por mês alimenta a
// manchete (`scheduled`), o Fluxo e o Calendário (`timeline.days`) e a lista
// (`upcoming`) — os três fecham por construção, como no servidor, onde saem dos
// mesmos eventos. A parcela "Compra online" é a mesma de `transacoesByMonth`,
// com o mesmo id e o mesmo parcelamento (2/3 em julho, 3/3 em agosto).
// O saldo inicial de julho é o fechamento de junho da fixture `relatorios`.
const _FUTURE_RECURRING = [
  { day: 5,  name: 'Salário',   amount: 1100000, category: '💰 Salário',   accountName: 'Conta B', accountType: 'checking' },
  { day: 10, name: 'Internet',  amount:  -12000, category: '📶 Internet',  accountName: 'Conta B', accountType: 'checking' },
  { day: 15, name: 'Aluguel',   amount: -180000, category: '🏠 Moradia',   accountName: 'Conta B', accountType: 'checking' },
  { day: 20, name: 'Streaming', amount:   -5500, category: '📺 Streaming', accountName: 'Cartão Ouro',   accountType: 'creditCard' },
  { day: 22, name: 'Academia',  amount:   -9900, category: '🏋️ Saúde',     accountName: 'Conta Digital', accountType: 'checking' },
];

/** @param {string} month YYYY-MM @param {number} opening centavos no início do mês */
function _futureMonthFixture(month, opening) {
  /** @type {Array<Record<string, any>>} */
  const events = _FUTURE_RECURRING.map(event => ({ id: `sched-${event.name}`, kind: 'schedule', ...event }));
  const installmentNumber = Number(month.slice(5, 7)) - 5;
  events.push({
    id: `installment-${installmentNumber}`, kind: 'future-transaction', day: 9,
    name: 'Compra online', amount: -17500, category: '🛍️ Compras', accountName: 'Cartão Ouro',
    accountType: 'creditCard',
    installment: require('./installments-fixture.js').installmentFixture(installmentNumber),
  });
  events.sort((a, b) => a.day - b.day || b.amount - a.amount);
  const lastDay = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  const days = Array.from({ length: lastDay }, (_, index) => {
    const ofDay = events.filter(event => event.day === index + 1);
    const income = ofDay.filter(event => event.amount > 0).reduce((sum, event) => sum + event.amount, 0);
    const expense = -ofDay.filter(event => event.amount < 0).reduce((sum, event) => sum + event.amount, 0);
    const empty = { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 };
    return {
      day: index + 1,
      date: `${month}-${String(index + 1).padStart(2, '0')}`,
      income, expense, cash: income - expense,
      actual: empty,
      forecast: { ...empty, income, expense, overdue: 0 },
      isForecast: ofDay.length > 0, isHybrid: false, holiday: null,
    };
  });
  const income = days.reduce((sum, day) => sum + day.income, 0);
  const expense = days.reduce((sum, day) => sum + day.expense, 0);
  const scheduled = { income, expense, net: income - expense };
  return {
    closing: opening + scheduled.net,
    dashboard: {
      ok: true,
      regime: 'future',
      scheduled,
      upcoming: events.map(({ day, ...event }) => ({
        ...event, date: `${month}-${String(day).padStart(2, '0')}`,
      })),
    },
    mes: {
      ok: true,
      timeline: {
        month, days,
        totals: { income: 0, expense: 0, net: 0 },
        todayIndex: null,
        saldoInicial: opening,
        projection: null,
      },
      expenseFlow: null,
      resumo: null,
      budgetSemantics: null,
      fixedRatioMax: 0.70,
    },
  };
}

// /api/plano de um mês futuro: o MESMO orçamento da fixture `plano`, sem nada
// realizado. Os pilares avaliam o orçado (Fixos, Gasto livre) e o aporte
// agendado (Reserva, Investimentos) contra a receita-base orçada, como o
// servidor faz nesse regime.
function _futurePlanoFixture() {
  const base = plano.income.budgeted;
  const unspent = zone => ({
    ...zone,
    spent: 0,
    groups: (zone.groups || []).map(group => ({
      ...group,
      spent: 0,
      categories: group.categories.map(category => ({ name: category.name, budgeted: category.budgeted, spent: 0 })),
    })),
  });
  const evaluation = (amount, targetAmount, targetKind) => ({
    amount,
    pct: Math.round(amount / base * 100),
    target: Math.round(targetAmount / base * 100),
    targetAmount, targetKind,
    ok: true, state: 'ok', reason: null, partial: true,
  });
  const aporte = zone => ({
    available: true, contributed: 0, withdrawn: 0, netContribution: 0, otherFlow: 0,
    spent: 0, contribution: 0, netFlow: 0, scheduled: zone.budgeted, budgeted: zone.budgeted,
  });
  return {
    ok: true,
    regime: 'future',
    allocation: null,
    income: {
      ...plano.income,
      received: 0,
      scheduled: 1100000,
      effective: base,
      pillarBase: base,
      pillarBaseKind: 'projected',
      categories: plano.income.categories.map(category => ({ ...category, received: 0 })),
    },
    fixos: unspent(plano.fixos),
    guiltFree: unspent(plano.guiltFree),
    other: unspent(plano.other),
    hiddenExpenses: 0,
    expenses: { fixed: 0, guiltFree: 0, categorizedOther: 0, hidden: 0, uncategorized: 0, other: 0, total: 0 },
    classification: plano.classification,
    fixedRatioMax: plano.fixedRatioMax,
    guiltFreeRatioMax: plano.guiltFreeRatioMax,
    investimento: aporte(plano.investimento),
    reserva: aporte(plano.reserva),
    pillars: {
      fixed: evaluation(plano.fixos.budgeted, Math.round(base * plano.fixedRatioMax), 'ratio'),
      guiltFree: evaluation(plano.guiltFree.budgeted, Math.round(base * plano.guiltFreeRatioMax), 'ratio'),
      savings: evaluation(plano.reserva.budgeted, plano.reserva.budgeted, 'amount'),
      investment: evaluation(plano.investimento.budgeted, plano.investimento.budgeted, 'amount'),
    },
    quote: plano.quote,
    unplanned: { total: 0, zeroBudget: [], uncategorized: { total: 0, count: 0 } },
    overBudget: { total: 0, categories: [] },
  };
}

const _juneClosing = relatorios.timeline.saldoInicial
  + relatorios.timeline.days.reduce((sum, day) => sum + day.cash, 0);
const _july = _futureMonthFixture('2026-07', _juneClosing);
const _futurePlano = _futurePlanoFixture();
const futureMonths = {
  '2026-07': { ..._july, plano: _futurePlano },
  '2026-08': { ..._futureMonthFixture('2026-08', _july.closing), plano: _futurePlano },
};

const transacoesByMonth = {
  '2026-08': _transactionsPayload('2026-08'),
  '2026-07': _transactionsPayload('2026-07'),
  '2026-06': _transactionsPayload('2026-06'),
  '2026-05': _transactionsPayload('2026-05'),
};

// ─── 10. Forecast (email + web) ───────────────────────────────────────────────
// Raw shape of fetchBudgetForecastData(): consumed directly by
// buildBudgetForecastHtml() and shaped for the web page via shapeForecastForWeb()
// (actual/forecast.js). Kept small: 3 groups × 2-3 categorias, 6 meses de
// histórico + 6 de forecast (não cruza o ano — mantém o fixture simples).

const MONTH_ABR = ['', 'Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const FC_HIST_MONTHS = [202601, 202602, 202603, 202604, 202605, 202606];
const FC_MONTHS      = [202607, 202608, 202609, 202610, 202611, 202612];

function _fcMap(months, vals) {
  return Object.fromEntries(months.map((m, i) => [m, vals[i]]));
}

const FC_CATS = [
  { id: 'aluguel',     cat: 'Aluguel',      grp: 'Moradia',     med: 180000, avgBgt: 180000, isDriven: true,
    fc: [180000, 180000, 180000, 180000, 180000, 180000], bgt: [180000, 180000, 180000, 180000, 180000, 180000] },
  { id: 'condominio',  cat: 'Condomínio',   grp: 'Moradia',     med:  70000, avgBgt:  70000, isDriven: false,
    fc: [70000, 70000, 72000, 72000, 72000, 72000], bgt: [70000, 70000, 70000, 70000, 70000, 70000] },
  { id: 'combustivel', cat: 'Combustível',  grp: 'Transporte',  med:  58000, avgBgt:  55000, isDriven: false,
    fc: [58000, 60000, 58000, 61000, 59000, 60000], bgt: [55000, 55000, 55000, 55000, 55000, 55000] },
  { id: 'seguro-auto', cat: 'Seguro auto',  grp: 'Transporte',  med:  50000, avgBgt:  50000, isDriven: true,
    fc: [0, 0, 0, 0, 0, 50000], bgt: [0, 0, 0, 0, 0, 50000] },
  { id: 'streaming',   cat: 'Streaming',    grp: 'Lazer',       med:   5500, avgBgt:   5500, isDriven: true,
    fc: [5500, 5500, 5500, 5500, 5500, 5500], bgt: [5500, 5500, 5500, 5500, 5500, 5500] },
  { id: 'cinema',      cat: 'Cinema/Shows', grp: 'Lazer',       med:  22000, avgBgt:  20000, isDriven: false,
    fc: [22000, 24000, 22000, 26000, 22000, 24000], bgt: [20000, 20000, 20000, 20000, 20000, 20000] },
  // Fora dos 4 pilares Ramit de propósito — cai no bucket "Outros" (mostra o
  // fix real: antes virava "Livre" e escondia o estouro). Padrão comum no
  // fim de ano: presentes de Natal muito acima do orçado o ano inteiro.
  { id: 'presentes',   cat: 'Presentes',    grp: 'Pessoal',     med:  14000, avgBgt:  10000, isDriven: false,
    fc: [15000, 12000, 18000, 14000, 16000, 85000], bgt: [10000, 10000, 10000, 10000, 10000, 10000] },
];

const FC_GROUPS = ['Moradia', 'Transporte', 'Lazer', 'Pessoal'];

// Investimentos/Economias vivem no grupo Xfers e ficam fora de expCats/expGrps
// (mesma separação de _compute em actual/forecast.js) — entram só via
// investSavCats, alimentando o Big-4 projetado e os buckets inv/res da grade.
// Nomes casam com forecastBig4Cfg. ~11% e ~5% da receita (alvos ≥10% / ≥5%).
const FC_INVSAV_CATS = [
  { id: 'investimentos', cat: 'Investimentos', grp: 'Xfers', med: 130000, avgBgt: 130000, isDriven: true,
    fc: [130000, 130000, 130000, 130000, 130000, 130000], bgt: [130000, 130000, 130000, 130000, 130000, 130000] },
  { id: 'economias',     cat: 'Economias',     grp: 'Xfers', med:  60000, avgBgt:  60000, isDriven: true,
    fc: [60000, 60000, 60000, 60000, 60000, 60000], bgt: [60000, 60000, 60000, 60000, 60000, 60000] },
];

const FC_INCOME_CATS = [
  { id: 'salario', cat: 'Salário', grp: 'Receitas', is_income: 1,
    fc: [1050000, 1050000, 1050000, 1050000, 1050000, 1050000],
    bgt: [1080000, 1080000, 1080000, 1080000, 1080000, 1080000] },
  { id: 'renda-extra', cat: 'Renda extra', grp: 'Receitas', is_income: 1,
    fc: [135000, 135000, 135000, 135000, 135000, 150000],
    bgt: [120000, 120000, 120000, 120000, 120000, 120000] },
];

const FC_ALL_CATS = [...FC_CATS, ...FC_INVSAV_CATS, ...FC_INCOME_CATS];

const catData = Object.fromEntries(FC_ALL_CATS.map(c => [c.id, {
  id: c.id, cat: c.cat, grp: c.grp, is_income: c.is_income || 0,
  med: c.med, avg: c.med, avgBgt: c.avgBgt, isDriven: c.isDriven,
  fc: _fcMap(FC_MONTHS, c.fc),
}]));
const catById = Object.fromEntries(FC_ALL_CATS.map(c => [c.id, {
  id: c.id, cat: c.cat, grp: c.grp, is_income: c.is_income || 0,
}]));
const expCats = FC_CATS.map(c => ({ id: c.id, cat: c.cat, grp: c.grp, is_income: 0 }));
const incCats = FC_INCOME_CATS.map(c => ({ id: c.id, cat: c.cat, grp: c.grp, is_income: 1 }));
const expGrps = FC_GROUPS.map(grp => ({ grp }));
const investSavCats = FC_INVSAV_CATS.map(c => ({ id: c.id, cat: c.cat, grp: c.grp, is_income: 0 }));
const FC_BUDGETED_MONTHS = FC_MONTHS.slice(0, 3);
const budgetedFull = Object.fromEntries(FC_ALL_CATS.map(c => [c.id, _fcMap(FC_MONTHS, c.bgt)]));
const budgeted = Object.fromEntries(FC_ALL_CATS.map(c => [c.id, _fcMap(
  FC_BUDGETED_MONTHS,
  c.bgt.slice(0, FC_BUDGETED_MONTHS.length),
)]));

function _groupMap(months, catField, coveredMonths = months) {
  const covered = new Set(coveredMonths);
  return Object.fromEntries(FC_GROUPS.map(grp => [grp, _fcMap(months,
    months.map((month, i) => covered.has(month)
      ? FC_CATS.filter(c => c.grp === grp).reduce((s, c) => s + c[catField][i], 0)
      : 0))]));
}

const grpFcHybrid = _groupMap(FC_MONTHS, 'fc');
const grpFcBgtFull = _groupMap(FC_MONTHS, 'bgt');
const grpFcBgt    = _groupMap(FC_MONTHS, 'bgt', FC_BUDGETED_MONTHS);
const grpFcSched  = grpFcHybrid;
const grpHistActual = _groupMap(FC_HIST_MONTHS, 'fc');   // histórico reaproveita os mesmos padrões
const grpHistBgt    = _groupMap(FC_HIST_MONTHS, 'bgt');

const incFcHybrid = _fcMap(FC_MONTHS, [1185000, 1185000, 1185000, 1185000, 1185000, 1200000]);
const incFcBgtFull = _fcMap(FC_MONTHS, [1200000, 1200000, 1200000, 1200000, 1200000, 1200000]);
const incFcBgt    = _fcMap(FC_MONTHS, [1200000, 1200000, 1200000, 0, 0, 0]);
const incFcSched  = incFcHybrid;
const totExpFcHybrid = _fcMap(FC_MONTHS, FC_MONTHS.map((_, i) =>
  FC_CATS.reduce((s, c) => s + c.fc[i], 0)));
const totExpFcBgtFull = _fcMap(FC_MONTHS, FC_MONTHS.map((_, i) =>
  FC_CATS.reduce((s, c) => s + c.bgt[i], 0)));
const totExpFcBgt = _fcMap(FC_MONTHS, FC_MONTHS.map((month, i) =>
  FC_BUDGETED_MONTHS.includes(month)
    ? FC_CATS.reduce((s, c) => s + c.bgt[i], 0)
    : 0));

const oneoffs = [
  { name: 'Seguro auto — renovação', occ: [202612], amt: -50000, catId: 'seguro-auto' },
];

function _forecastTotals(months) {
  const indexes = months.map(month => FC_MONTHS.indexOf(month));
  const divergences = FC_CATS.map(c => {
    const fcTotal = indexes.reduce((sum, index) => sum + c.fc[index], 0);
    const bgtTotal = indexes.reduce((sum, index) => sum + c.bgt[index], 0);
    return { id: c.id, cat: c.cat, grp: c.grp, fcTotal, bgtTotal, delta: fcTotal - bgtTotal, isDriven: c.isDriven };
  }).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  return {
    divergences,
    totExp: indexes.reduce((sum, index) => sum + FC_CATS.reduce((catSum, c) => catSum + c.fc[index], 0), 0),
    totBgt: indexes.reduce((sum, index) => sum + FC_CATS.reduce((catSum, c) => catSum + c.bgt[index], 0), 0),
    inc: indexes.reduce((sum, index) => sum + Object.values(incFcHybrid)[index], 0),
    incBgt: indexes.reduce((sum, index) => sum + Object.values(incFcBgtFull)[index], 0),
  };
}

// Insumos off-budget da projeção de patrimônio. São os DOIS números que
// `fetchOffBudgetProjectionInputs` mede em produção — âncora e deriva mensal
// mediana —, e a série sai de `computeNetWorthProjection` sobre o payload já
// moldado (tools/screenshots/generate.js). Fixar a série pronta aqui deixaria o
// screenshot mostrar uma aritmética que o app não roda.
const forecastOffBudget = {
  anchor: 60000000,   // imóvel − financiamento − empréstimos, em centavos
  drift: 150000,      // amortização mensal mediana do financiamento
};

const fullCoverage = FC_MONTHS.map(() => true);
const partialCoverage = FC_MONTHS.map(month => FC_BUDGETED_MONTHS.includes(month));
const fullTotals = _forecastTotals(FC_MONTHS);
const partialTotals = _forecastTotals(FC_BUDGETED_MONTHS);
const totExpSum = fullTotals.totExp;
const totBgtSum = partialTotals.totBgt;
const incSum    = fullTotals.inc;
const incBgtSum = partialTotals.incBgt;

// As três grandezas são intencionalmente distintas, como no payload real:
// saldoBase fecha o mês anterior, saldoHoje inclui todas as contas da posição
// viva e caixa exclui cartões/empréstimos da leitura de liquidez.
const forecastSaldoBase = -1500000;
const forecastReservaHoje = 2200000;
const forecastCaixa = onBudgetBalances.reduce((sum, account) => sum + account.balance, 0);
const forecastSaldoHoje = [onBudgetBalances, creditCardBalances, loanBalances]
  .flat()
  .reduce((sum, account) => sum + account.balance, 0);
const forecastLiquidity = {
  caixa: forecastCaixa,
  limiteTotal: 500000,
  limiteUsado: 85000,
  limiteLivre: 415000,
  folgaCredito: 415000,
  liquidezDisponivel: 956070,
  disponivel: 956070,
};
const forecastEvents = [
  { id: 'rent-overdue', kind: 'schedule', date: '2026-06-12', originalDueDate: '2026-06-10', amount: -180000,
    catId: 'aluguel', category: 'Aluguel', group: 'Moradia', scheduleId: 'rent', overdue: true,
    name: 'Aluguel', cumulative: forecastSaldoHoje - 180000 },
  { id: 'cinema-known', kind: 'future-transaction', date: '2026-06-15', originalDueDate: null, amount: -22000,
    catId: 'cinema', category: 'Cinema/Shows', group: 'Lazer', scheduleId: null, overdue: false,
    name: 'Cinema/Shows', cumulative: forecastSaldoHoje - 180000 - 22000 },
  { id: 'salary-known', kind: 'schedule', date: '2026-06-20', originalDueDate: '2026-06-20', amount: 1185000,
    catId: null, category: 'Salário', group: 'Receitas', scheduleId: 'salary', overdue: false,
    name: 'Salário', cumulative: forecastSaldoHoje - 180000 - 22000 + 1185000 },
  { id: 'card-known', kind: 'future-transaction', date: '2026-07-05', originalDueDate: null, amount: -420000,
    catId: null, category: null, group: null, scheduleId: null, overdue: false,
    name: 'Cartão de crédito', cumulative: forecastSaldoHoje - 180000 - 22000 + 1185000 - 420000 },
  { id: 'installment-2', kind: 'future-transaction', date: '2026-07-09', originalDueDate: null, amount: -17500,
    catId: null, category: null, group: null, scheduleId: null, overdue: false,
    name: 'AMZN MKTP BR*2X4F91', installment: require('./installments-fixture.js').installmentFixture(2),
    cumulative: forecastSaldoHoje - 180000 - 22000 + 1185000 - 420000 - 17500 },
];

// Saldo bancário por conta: as mesmas contas (`onBudgetBalances`,
// `creditCardBalances`) e os mesmos eventos, cada um na conta de origem. Compra
// e parcela ficam no cartão; o banco só vê a fatura, no prazo de pagamento. O
// ciclo aberto soma o que está lançado nele (220 + 4.200 + 175).
const FORECAST_EVENT_ACCOUNT = {
  'rent-overdue': 'a1', 'salary-known': 'a1',
  'cinema-known': 'a4', 'card-known': 'a4', 'installment-2': 'a4',
};
const forecastAccountCash = {
  asOf: '2026-06-12', end: '2026-08-11',
  accounts: [
    { id: 'a1', name: 'Conta B', tipo: 'caixa', balance: 423050, limite: null },
    { id: 'a2', name: 'Conta Digital', tipo: 'caixa', balance: 118020, limite: null },
    { id: 'a3', name: 'Conta Corrente A', tipo: 'caixa', balance: -85000, limite: 500000 },
    { id: 'a4', name: 'Cartão Ouro', tipo: 'cartao', balance: -234000, limite: null },
  ],
  events: forecastEvents.map(({ cumulative: _cumulative, ...event }) => ({
    ...event, account: FORECAST_EVENT_ACCOUNT[event.id],
    transferAccount: null, peerId: null, sourceOffbudget: false, sourceClosed: false, sourceMissing: false,
  })),
  cardBills: [
    { cardId: 'a4', name: 'Cartão Ouro', date: '2026-06-22', amount: 234000, estimated: false, cycle: 'closed', detail: null },
    // As três compras do ciclo já estão lançadas com data adiante; nada agendado no cartão.
    { cardId: 'a4', name: 'Cartão Ouro', date: '2026-07-22', amount: 459500, estimated: true, cycle: 'open',
      detail: { state: 'open', start: '2026-06-13', end: '2026-07-12', posted: { count: 0, amount: 0 },
        future: { count: 3, amount: 459500 }, scheduled: { count: 0, amount: 0 },
        largest: { name: 'Cartão de crédito', amount: 420000 } } },
  ],
  // Calendário do ciclo aberto, para a compra hipotética do cenário da Projeção.
  cardCycles: [{ cardId: 'a4', from: '2026-06-12', to: '2026-07-12', start: '2026-06-13', date: '2026-07-22' }],
  undatedCards: [],
  salary: { id: 'salary-known', name: 'Salário', date: '2026-06-20', overdue: false, originalDueDate: '2026-06-20' },
};
// Pendências do Dashboard (`actual/pendencias.js`): a fatura fechada é a mesma
// de `forecastAccountCash.cardBills`.
horizonte.pendencias = {
  items: [
    { source: 'consentimento', id: 'consentimento:item-demo', name: 'Conta Corrente A', state: 'consent-expiring', date: '2026-06-20' },
    { source: 'fatura', id: 'fatura:a4:2026-06-22', accountId: 'a4', name: 'Cartão Ouro', amount: 234000,
      date: '2026-06-22', estimated: false },
  ],
  unchecked: [],
};
// O resumo do card Agendamentos sai da mesma leitura, pela regra do app.
horizonte.cashOutlook = require('../../web/liquidez-model.js').cashOutlook(forecastAccountCash);

const forecast = {
  futureInstallments: require('./installments-fixture.js').futureInstallments,
  nMonths: 6, histMonths: FC_HIST_MONTHS, fcMonths: FC_MONTHS,
  histLabel: 'Jan/26–Jun/26', fcLabel: 'Jul/26–Dez/26', MONTH_ABR,
  avgInc: 1190000, medInc: 1185000, avgIncBgt: 1200000,
  totalAvgExp: Math.round(totExpSum / 6), totalMedExp: Math.round(totExpSum / 6), totalAvgBgtExp: Math.round(fullTotals.totBgt / 6),
  incFcHybrid, incFcBgt, incFcSched,
  incFcH2: incSum, incBgtH2: incBgtSum,
  totExpFcHybrid, totExpFcBgt, totExpFcSched: totExpFcHybrid,
  totFcH2: totExpSum, totBgtH2: totBgtSum,
  expGrps, expCats, incCats, investSavCats,
  grpHistActual, grpHistBgt, grpFcHybrid, grpFcBgt, grpFcSched,
  catData, catById, budgeted,
  budgetCoverage: partialCoverage,
  divergences: partialTotals.divergences, divergLabel: 'Jul/26–Set/26',
  divTotals: { fcExp: partialTotals.totExp, bgtExp: totBgtSum, fcInc: partialTotals.inc, bgtInc: incBgtSum },
  fcCrossesYear: false,
  oneoffs,
  saldoBase: forecastSaldoBase,
  saldoHoje: forecastSaldoHoje,
  reservaHoje: forecastReservaHoje,
  liquidez: forecastLiquidity,
  asOf: '2026-06-12',
  projecaoFim: '2026-08-11',
  projecao: forecastEvents,
  accountCash: forecastAccountCash,
};

const forecastFullCoverage = {
  ...forecast,
  budgeted: budgetedFull,
  budgetCoverage: fullCoverage,
  incFcBgt: incFcBgtFull,
  incBgtH2: fullTotals.incBgt,
  grpFcBgt: grpFcBgtFull,
  totExpFcBgt: totExpFcBgtFull,
  totBgtH2: fullTotals.totBgt,
  divergences: fullTotals.divergences,
  divergLabel: 'Jul/26–Dez/26',
  divTotals: { fcExp: fullTotals.totExp, bgtExp: fullTotals.totBgt, fcInc: fullTotals.inc, bgtInc: fullTotals.incBgt },
};

// Variante pública do mesmo forecast para o guardião visual dual-mode. O
// forecast comportamental continua idêntico; somente a referência financeira
// muda de meta mensal para capacidade registrada no Envelope.
const forecastEnvelope = {
  ...forecast,
  budgetMode: 'envelope',
  fundingReferenceMonth: FC_MONTHS[0],
  fundedExpenses: Object.fromEntries(FC_MONTHS.map((month, i) => [month, i === 0 ? 300000 : null])),
  projectedExpenses: Object.fromEntries(FC_MONTHS.map(month => [month, totExpFcHybrid[month]])),
  fundingGap: Object.fromEntries(FC_MONTHS.map((month, i) => [month, i === 0 ? 100000 : null])),
  fundingCoveragePct: Object.fromEntries(FC_MONTHS.map((month, i) => [month, i === 0 ? 75 : null])),
  toBudget: Object.fromEntries(FC_MONTHS.map((month, i) => [month, i === 0 ? 50000 : null])),
  fundingAvailable: Object.fromEntries(FC_MONTHS.map((month, i) => [month, i === 0])),
  fundingReason: Object.fromEntries(FC_MONTHS.map((month, i) => [
    month, i === 0 ? null : 'future_funding_not_defined',
  ])),
  fundingByCategory: Object.fromEntries(
    expCats.concat(investSavCats).map(category => [
      category.id,
      Object.fromEntries(FC_MONTHS.map((month, i) => [month, i === 0 ? 30000 : null])),
    ]),
  ),
  fundingCarriedInByCategory: Object.fromEntries(
    expCats.concat(investSavCats).map(category => [
      category.id,
      Object.fromEntries(FC_MONTHS.map((month, i) => [month, i === 0 ? 20000 : null])),
    ]),
  ),
  fundingAllocatedByCategory: Object.fromEntries(
    expCats.concat(investSavCats).map(category => [
      category.id,
      Object.fromEntries(FC_MONTHS.map((month, i) => [month, i === 0 ? 10000 : null])),
    ]),
  ),
  fundingDivergences: [
    { id: 'aluguel', cat: 'Aluguel', grp: 'Moradia', forecastTotal: 180000, fundingTotal: 150000, gap: 30000, isDriven: false },
    { id: 'cinema', cat: 'Cinema/Shows', grp: 'Lazer', forecastTotal: 22000, fundingTotal: 30000, gap: -8000, isDriven: false },
  ],
  fundingDivMonths: [FC_MONTHS[0]],
  fundingDivergLabel: 'Jul/26',
  fundingDivTotals: { forecast: 400000, funded: 300000, gap: 100000 },
  inactiveTrackingPlan: {
    preserved: true,
    firstMonth: '2027-01',
    lastMonth: '2027-08',
    months: 8,
    rows: 64,
    reason: 'tracking_plan_inactive_in_envelope',
  },
};

// big4Cfg sintético — nomes de categoria/grupo casam com este fixture, não com
// o .env real do desenvolvedor (screenshots devem ser 100% determinísticos).
const forecastBig4Cfg = {
  fixedCategories: ['Moradia', 'Transporte'],
  guiltFreeCategories: ['Lazer'],
  investmentCategoryName: 'Investimentos',
  savingsCategoryName: 'Economias',
  fixedRatioMax: 0.55, guiltFreeRatioMax: 0.20,
};

// /api/mercado — indicadores do Brasil (shape de buildMercadoData). Valores
// ilustrativos, no ponto percentual em que as séries do BCB chegam (13,75 = 13,75%).
// O histórico termina no mês da leitura e volta um mês por ponto — antes ia de
// jan/2026 a jan/2027, datas no futuro do relógio das capturas (12/06/2026).
const _histMonth = (refDate, back) => {
  const d = new Date(Number(refDate.slice(0, 4)), Number(refDate.slice(5, 7)) - 1 - back, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
};
const _serie = (value, prevValue, refDate, prevRefDate, history, since = null) => ({
  value, prevValue, refDate, prevRefDate, since,
  history: history.map((v, i) => ({ refDate: _histMonth(refDate, history.length - 1 - i), value: v })),
  available: true,
});
// IPCA e INPC de maio saem como lidos no dia das capturas: a página mostra a
// variação da competência nesse dia, e só nele. O Resumo diário das capturas é
// de outro dia e imprime o travessão.
const MERCADO_TODAY = '2026-06-12';
const _lidaHoje = serie => ({ ...serie, firstSeen: MERCADO_TODAY });
const _cripto = (value, prevValue, history) => ({
  ..._serie(value, prevValue, MERCADO_TODAY, '2026-06-11', history),
  readAt: '2026-06-12T13:05:00-03:00', historyAt: MERCADO_TODAY,
});
const mercado = {
  ok: true,
  updatedAt: '2026-06-11T10:24:00-03:00',
  businessDay: true,
  // O dia das capturas: é contra ele que a série mensal diz se a competência
  // foi lida hoje (`firstSeen`).
  today: MERCADO_TODAY,
  // Catálogo de apresentação, o mesmo que `buildMercadoData` envia.
  catalog: require('../../integrations/bcb/series.js').catalog(),
  series: {
    dolar:    _serie(5.16, 5.14, '2026-06-11', '2026-06-10', [5.0, 5.05, 5.02, 5.08, 5.11, 5.14, 5.16, 5.12, 5.09, 5.13, 5.15, 5.16, 5.14]),
    euro:     _serie(5.58, 5.61, '2026-06-11', '2026-06-10', [5.9, 5.85, 5.8, 5.84, 5.79, 5.72, 5.7, 5.66, 5.69, 5.63, 5.6, 5.61, 5.58]),
    // Guarani e peso chegam em reais por UMA unidade; o catálogo cota por mil.
    guarani:  _serie(0.000879, 0.000875, '2026-06-11', '2026-06-10', [0.00077, 0.00078, 0.00079, 0.0008, 0.00081, 0.00082, 0.00083, 0.00084, 0.00085, 0.00086, 0.00087, 0.000875, 0.000879]),
    pesoArgentino: _serie(0.003292, 0.003299, '2026-06-11', '2026-06-10', [0.0052, 0.005, 0.0048, 0.0046, 0.0044, 0.0042, 0.004, 0.0038, 0.0036, 0.0035, 0.0034, 0.0033, 0.003292]),
    // Selic e CDI só mudam na decisão do Copom: comparam com a última leitura
    // DIFERENTE e dizem desde quando valem (`since`).
    selic:    _serie(13.75, 14.25, '2026-06-11', '2026-05-06', [10.5, 10.5, 10.75, 11, 11.25, 11.75, 12.25, 12.75, 13.25, 14, 14.25, 13.75, 13.75], '2026-05-07'),
    cdi:      _serie(13.65, 13.90, '2026-06-11', '2026-05-06', [10.4, 10.4, 10.65, 10.9, 11.15, 11.65, 12.15, 12.65, 13.15, 13.9, 14.15, 13.9, 13.65], '2026-05-07'),
    juros:    _serie(28.85, 28.49, '2026-06-01', '2026-05-01', [34.1, 33.6, 33.0, 32.5, 31.9, 31.2, 30.5, 29.8, 29.3, 28.9, 28.5, 28.49, 28.85]),
    rotativo: _serie(15.31, 15.12, '2026-04-01', '2026-03-01', [14.6, 14.8, 14.7, 15.0, 15.2, 15.1, 14.9, 15.0, 15.3, 15.2, 15.0, 15.12, 15.31]),
    poupanca: _serie(0.67, 0.68, '2026-06-01', '2026-05-01', [0.61, 0.61, 0.62, 0.63, 0.64, 0.65, 0.66, 0.67, 0.68, 0.68, 0.67, 0.68, 0.67]),
    ipca:     _lidaHoje(_serie(0.24, 0.26, '2026-05-01', '2026-04-01', [0.44, 0.39, 0.28, 0.31, 0.26, 0.22, 0.36, 0.41, 0.32, 0.29, 0.26, 0.24])),
    ipca12:   _lidaHoje(_serie(4.22, 4.44, '2026-05-01', '2026-04-01', [4.8, 4.7, 4.6, 4.5, 4.4, 4.3, 4.35, 4.4, 4.5, 4.44, 4.3, 4.44, 4.22])),
    inpc:     _lidaHoje(_serie(0.26, 0.21, '2026-05-01', '2026-04-01', [0.32, 0.21, 0.33, 0.48, 0.27, 0.17, 0.18, 0.38, 0.46, 0.28, 0.12, 0.26])),
    inpc12:   _lidaHoje(_serie(3.98, 4.10, '2026-05-01', '2026-04-01', [4.5, 4.4, 4.3, 4.2, 4.1, 4.0, 4.05, 4.1, 4.2, 4.1, 4.0, 4.1, 3.98])),
    // Criptomoedas: preço de mercado em reais, com o horário da cotação.
    btc:      _cripto(416944, 412260, [352000, 361500, 349800, 372400, 388900, 401200, 395600, 383100, 398700, 409300, 421800, 411500, 416944]),
    eth:      _cripto(12550.48, 12607.6, [13900, 13450, 12980, 13320, 12870, 12410, 12690, 12230, 12050, 12380, 12710, 12490, 12550.48]),
    xmr:      _cripto(2649.96, 2653.7, [1705, 1690, 1820, 1975, 2110, 2060, 2240, 2380, 2310, 2450, 2590, 2610, 2649.96]),
    xrp:      _cripto(6.84, 6.86, [7.9, 7.6, 7.4, 7.7, 7.3, 7.1, 6.9, 7.0, 6.7, 6.6, 6.9, 6.8, 6.84]),
    tr:       _serie(0.1687, 0.1660, '2026-06-11', '2026-06-10', [0.14, 0.14, 0.15, 0.15, 0.16, 0.16, 0.16, 0.17, 0.17, 0.17, 0.166, 0.166, 0.1687]),
  },
};

// O Resumo diário carrega o bloco de indicadores (o semanal não). `daily` é
// declarado antes do `mercado`, então a ligação vem depois dos dois.
daily.mercado = mercado;

module.exports = {
  morning, daily, weekly, executive, big4, dashboard,
  dashboardExtras, horizonte, plano, uncategorizedReview,
  relatorios, relatoriosHistorico, contas, contasHistorico, transacoesByMonth, futureMonths, payeeReview,
  forecast, forecastFullCoverage, forecastEnvelope, forecastBig4Cfg, forecastOffBudget,
  onBudgetBalances, mercado,
};
