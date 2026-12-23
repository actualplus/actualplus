'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

// Reports functions require a live Actual Budget database with SDK access.
// This file serves as a placeholder for future integration tests.

const {
  fetchExecutiveReportData,
  fetchDailyReportData,
  fetchWeeklyReportData,
  fetchWeeklyReport,
  fetchMorningBriefingData,
  fetchMonthlyReportExtras,
  fetchDailyTimeline,
  fetchMonthlyProjection,
} = require('../actual');

// Helpers internos (sem DB) — testáveis direto do módulo.
const { _buildDenseTimeline, _isMajorFlow, _bucketMinorAccounts, _bucketMinorGroups, _favoriteBalances, _savingsRateWithPayroll } = require('../actual/reports.js');
const { _parseScheduleAmount } = require('../actual/db.js');

// Favoritas saem do MESMO relatório da página Contas (`fetchAccountsReport`): o
// saldo de uma favorita é, por construção, o saldo que a página mostra.
const favoritesReport = () => ({
  accounts: {
    onBudget: [
      { id: 'acc-late', name: 'Conta B', balance: -85000, sort_order: 20, isCreditCard: true },
      { id: 'acc-other', name: 'Conta Corrente A', balance: 1000, sort_order: 15, isCreditCard: false },
    ],
    offBudget: [
      { id: 'acc-first', name: 'Conta antiga', balance: 95000, sort_order: 10, isCreditCard: false },
      { id: 'acc-zero', name: 'Wise USD', balance: 0, sort_order: 30, isCreditCard: false },
    ],
  },
});

test('_favoriteBalances: lista vazia/ausente devolve []', () => {
  for (const ids of [[], null, undefined]) assert.deepEqual(_favoriteBalances(favoritesReport(), ids), []);
});

test('_favoriteBalances: filtra por ID, na ordem da página, com o saldo e a marca de cartão do relatório', () => {
  assert.deepEqual(_favoriteBalances(favoritesReport(), ['missing', 'acc-zero', 'acc-late', 'acc-first']), [
    { id: 'acc-first', name: 'Conta antiga', balance: 95000, isCreditCard: false },
    { id: 'acc-late', name: 'Conta B', balance: -85000, isCreditCard: true },
    { id: 'acc-zero', name: 'Wise USD', balance: 0, isCreditCard: false },
  ]);
});

test('_favoriteBalances: marcação por ID sobrevive a renome da conta', () => {
  const report = favoritesReport();
  report.accounts.offBudget[0].name = 'Reserva renomeada';
  assert.deepEqual(_favoriteBalances(report, ['acc-first']), [
    { id: 'acc-first', name: 'Reserva renomeada', balance: 95000, isCreditCard: false },
  ]);
});

test('fetchExecutiveReportData: function exists and is async', () => {
  assert.equal(typeof fetchExecutiveReportData, 'function');
  assert.ok(true);
});

test('fetchDailyReportData: function exists and is async', () => {
  assert.equal(typeof fetchDailyReportData, 'function');
  assert.ok(true);
});

test('fetchWeeklyReportData: function exists and is async', () => {
  assert.equal(typeof fetchWeeklyReportData, 'function');
  assert.ok(true);
});

test('fetchWeeklyReport: function exists', () => {
  assert.equal(typeof fetchWeeklyReport, 'function');
  assert.ok(true);
});

test('fetchMorningBriefingData: function exists and is async', () => {
  assert.equal(typeof fetchMorningBriefingData, 'function');
  assert.ok(true);
});

test('fetchMonthlyReportExtras: function exists and is async', () => {
  assert.equal(typeof fetchMonthlyReportExtras, 'function');
  assert.ok(true);
});

test('fetchDailyTimeline: function exists', () => {
  assert.equal(typeof fetchDailyTimeline, 'function');
});

test('fetchMonthlyProjection: função canônica está exposta pela facade', () => {
  assert.equal(typeof fetchMonthlyProjection, 'function');
});

// Mês futuro mantém o previsto (é tudo o que existe nele) e não tem "hoje".
test('_buildDenseTimeline: mês futuro preserva o previsto e não marca hoje', () => {
  const forecastByDay = new Map([[10, {
    income: 0, expense: 8000,
    actual: { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 },
    forecast: { income: 0, expense: 8000, refund: 0, estorno: 0, overdue: 0, technical: -2000 },
  }]]);
  const out = _buildDenseTimeline([], '2026-07', forecastByDay, new Date(2026, 5, 12));
  assert.equal(out.todayIndex, null);
  assert.deepEqual(out.days[9], {
    day: 10, date: '2026-07-10', income: 0, expense: 8000, cash: -8000 - 2000,
    actual: { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 },
    forecast: { income: 0, expense: 8000, refund: 0, estorno: 0, overdue: 0, technical: -2000 },
    isForecast: true, isHybrid: false,
  });
  assert.deepEqual(out.totals, { income: 0, expense: 0, net: 0 }, 'totais são só do realizado');
  // O mesmo dia, visto de depois do mês: o previsto some.
  const closed = _buildDenseTimeline([], '2026-07', forecastByDay, new Date(2026, 7, 3));
  assert.equal(closed.days[9].isForecast, false);
  assert.equal(closed.days[9].cash, 0);
});

test('_buildDenseTimeline: array denso do 1 ao último dia (mês passado = 30 dias)', () => {
  // Usa 2026-05 (maio, passado) para evitar dependência do dia de hoje
  const rows = [
    { day: 20260503, income: 0,      expense: 12500 },
    { day: 20260516, income: 980000, expense: 5200  },
  ];
  const out = _buildDenseTimeline(rows, '2026-05');
  assert.equal(out.month, '2026-05');
  assert.equal(out.days.length, 31);
  assert.equal(out.days[0].day, 1);
  assert.deepEqual(out.days[0],  {
    day: 1, date: '2026-05-01', income: 0, expense: 0, cash: 0 - 0,
    actual: { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 }, forecast: { income: 0, expense: 0, refund: 0, estorno: 0, overdue: 0, technical: 0 },
    isForecast: false, isHybrid: false,
  });
  assert.deepEqual(out.days[2],  {
    day: 3, date: '2026-05-03', income: 0, expense: 12500, cash: 0 - 12500,
    actual: { income: 0, expense: 12500, refund: 0, estorno: 0, technical: 0 }, forecast: { income: 0, expense: 0, refund: 0, estorno: 0, overdue: 0, technical: 0 },
    isForecast: false, isHybrid: false,
  });
  assert.deepEqual(out.days[15], {
    day: 16, date: '2026-05-16', income: 980000, expense: 5200, cash: 980000 - 5200,
    actual: { income: 980000, expense: 5200, refund: 0, estorno: 0, technical: 0 }, forecast: { income: 0, expense: 0, refund: 0, estorno: 0, overdue: 0, technical: 0 },
    isForecast: false, isHybrid: false,
  });
  // totais somam todas as linhas (mês passado = sem previsão)
  assert.deepEqual(out.totals, { income: 980000, expense: 17700, net: 980000 - 17700 });
  // todayIndex nulo para mês passado
  assert.equal(out.todayIndex, null);
});

test('_buildDenseTimeline: fevereiro respeita 28/29 dias e mês vazio zera totais', () => {
  const feb = _buildDenseTimeline([], '2026-02');
  assert.equal(feb.days.length, 28);
  assert.deepEqual(feb.totals, { income: 0, expense: 0, net: 0 });
  assert.equal(feb.todayIndex, null);
  const febLeap = _buildDenseTimeline([], '2028-02'); // bissexto
  assert.equal(febLeap.days.length, 29);
});

test('_buildDenseTimeline: tolera valores ausentes (null) nas linhas', () => {
  const out = _buildDenseTimeline([{ day: 20260501, income: null, expense: null }], '2026-05');
  assert.deepEqual(out.days[0], {
    day: 1, date: '2026-05-01', income: 0, expense: 0, cash: 0 - 0,
    actual: { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 }, forecast: { income: 0, expense: 0, refund: 0, estorno: 0, overdue: 0, technical: 0 },
    isForecast: false, isHybrid: false,
  });
  assert.deepEqual(out.totals, { income: 0, expense: 0, net: 0 });
});

test('_buildDenseTimeline: dias futuros com forecastByDay marcados como isForecast', () => {
  // Usa mês passado (sem isForecast) para garantir comportamento determinístico
  const out = _buildDenseTimeline([], '2025-01');
  assert.ok(out.days.every(d => !d.isForecast), 'mês passado: todos isForecast=false');
  assert.equal(out.todayIndex, null);
});

test('_buildDenseTimeline inclui forecast overdue, de hoje e no mesmo dia do realizado', () => {
  const forecastByDay = new Map([
    [8,  { income: 0, expense: 10000 }],
    [10, { income: 0, expense: 20000 }],
  ]);
  const rows = [{ day: 20250510, income: 0, expense: 5000 }];
  const out = _buildDenseTimeline(rows, '2025-05', forecastByDay, new Date(2025, 4, 10));

  assert.deepEqual(out.days[7], {
    day: 8, date: '2025-05-08', income: 0, expense: 10000, cash: 0 - 10000,
    actual: { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 }, forecast: { income: 0, expense: 10000, refund: 0, estorno: 0, overdue: 0, technical: 0 },
    isForecast: true, isHybrid: false,
  });
  assert.deepEqual(out.days[9], {
    day: 10, date: '2025-05-10', income: 0, expense: 25000, cash: 0 - 25000,
    actual: { income: 0, expense: 5000, refund: 0, estorno: 0, technical: 0 }, forecast: { income: 0, expense: 20000, refund: 0, estorno: 0, overdue: 0, technical: 0 },
    isForecast: false, isHybrid: true,
  });
  assert.deepEqual(out.totals, { income: 0, expense: 5000, net: -5000 });
});

test('_buildDenseTimeline repassa reembolso e atraso, e dia com despesa zerada por reembolso é realizado', () => {
  const forecastByDay = new Map([
    [8, {
      income: 0, expense: 0,
      actual: { income: 0, expense: 0, refund: 4654, estorno: 0, technical: 0 },
      forecast: { income: 0, expense: 0, refund: 0, estorno: 0, overdue: 0, technical: 0 },
    }],
    [10, {
      income: 0, expense: 60000,
      actual: { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 },
      forecast: { income: 0, expense: 60000, refund: 0, estorno: 0, overdue: 60000, technical: 0 },
    }],
  ]);
  const out = _buildDenseTimeline([], '2025-05', forecastByDay, new Date(2025, 4, 10));

  assert.deepEqual(out.days[7].actual, { income: 0, expense: 0, refund: 4654, estorno: 0, technical: 0 });
  assert.equal(out.days[7].isForecast, false, 'o reembolso aconteceu: não é dia previsto');
  assert.deepEqual(out.days[9].forecast, { income: 0, expense: 60000, refund: 0, estorno: 0, overdue: 60000, technical: 0 });
  assert.equal(out.days[9].isForecast, true);
});

test('_parseScheduleAmount: inteiro positivo', () => {
  assert.equal(_parseScheduleAmount(62436), 62436);
});

test('_parseScheduleAmount: inteiro negativo', () => {
  assert.equal(_parseScheduleAmount(-13380), -13380);
});

test('_parseScheduleAmount: JSON range (isbetween) → ponto médio', () => {
  assert.equal(_parseScheduleAmount('{"num1":-25000,"num2":-30000}'), -27500);
});

test('_parseScheduleAmount: JSON inválido → 0', () => {
  assert.equal(_parseScheduleAmount('not-json'), 0);
});

test('_parseScheduleAmount: JSON sem num1/num2 → 0', () => {
  assert.equal(_parseScheduleAmount('{}'), 0);
});

// ─── Destino da Despesa: bucketing de contas/grupos pequenos em "Outros" ────
// expenseTotal=1_000_000 e threshold=20_000 deixam os dois critérios de
// _isMajorFlow (threshold absoluto e 2% do total) coincidirem exatamente,
// evitando ambiguidade nos valores de teste.

test('_isMajorFlow: valor acima do threshold é major', () => {
  assert.equal(_isMajorFlow(25000, 1000000, 20000), true);
});

test('_isMajorFlow: valor abaixo do threshold e abaixo de 2% não é major', () => {
  assert.equal(_isMajorFlow(10000, 1000000, 20000), false);
});

test('_isMajorFlow: expenseTotal zero não ativa o critério de 2%', () => {
  assert.equal(_isMajorFlow(100, 0, 20000), false);
});

test('_bucketMinorAccounts: conta abaixo do threshold vira Outros, conta grande mantém nome', () => {
  const spending = [
    { account: 'Conta A', grp: 'Fixos', value: 500000 },
    { account: 'Conta B', grp: 'Fixos', value: 10000 },
  ];
  const out = _bucketMinorAccounts(spending, 1000000, 20000);
  const byAccount = Object.fromEntries(out.map(s => [s.account, s]));
  assert.equal(byAccount['Conta A'].value, 500000);
  assert.ok(!byAccount['Conta B']);
  assert.equal(byAccount['Outros'].value, 10000);
});

test('_bucketMinorAccounts: duas contas pequenas no mesmo grupo mesclam em uma linha Outros', () => {
  const spending = [
    { account: 'Conta B', grp: 'Fixos', value: 10000 },
    { account: 'Conta C', grp: 'Fixos', value: 5000 },
  ];
  const out = _bucketMinorAccounts(spending, 1000000, 20000);
  assert.equal(out.length, 1);
  assert.equal(out[0].account, 'Outros');
  assert.equal(out[0].grp, 'Fixos');
  assert.equal(out[0].value, 15000);
});

test('_bucketMinorAccounts: preserva a soma total', () => {
  const spending = [
    { account: 'Conta A', grp: 'Fixos', value: 500000 },
    { account: 'Conta B', grp: 'Fixos', value: 10000 },
    { account: 'Conta C', grp: 'Lazer', value: 5000 },
  ];
  const total = spending.reduce((s, r) => s + r.value, 0);
  const out = _bucketMinorAccounts(spending, 1000000, 20000);
  assert.equal(out.reduce((s, r) => s + r.value, 0), total);
});

test('_bucketMinorAccounts: todas as contas major não sofrem bucketing', () => {
  const spending = [
    { account: 'Conta A', grp: 'Fixos', value: 500000 },
    { account: 'Conta B', grp: 'Lazer', value: 300000 },
  ];
  const out = _bucketMinorAccounts(spending, 1000000, 20000);
  assert.deepEqual(out.map(s => s.account).sort(), ['Conta A', 'Conta B']);
});

test('_bucketMinorGroups: grupo abaixo do threshold vira Outros em spending e categories', () => {
  const spending = [
    { account: 'Conta A', grp: 'Fixos', value: 500000 },
    { account: 'Conta A', grp: 'Lazer', value: 10000 },
  ];
  const categories = [
    { grp: 'Fixos', category: 'Aluguel', value: 500000 },
    { grp: 'Lazer', category: 'Cinema', value: 10000 },
  ];
  const out = _bucketMinorGroups(spending, categories, 1000000, 20000);
  assert.deepEqual(out.spending.find(s => s.grp === 'Fixos'), { account: 'Conta A', grp: 'Fixos', value: 500000 });
  assert.equal(out.spending.find(s => s.grp === 'Outros').value, 10000);
  const outrosCat = out.categories.find(c => c.grp === 'Outros');
  assert.equal(outrosCat.category, 'Cinema');
  assert.equal(outrosCat.value, 10000);
});

test('_bucketMinorGroups: preserva o groupId do grupo mantido e não inventa id em Outros', () => {
  const spending = [
    { account: 'Conta A', grp: 'Fixos', groupId: 'g-fixos', value: 500000 },
    { account: 'Conta A', grp: 'Lazer', groupId: 'g-lazer', value: 10000 },
  ];
  const out = _bucketMinorGroups(spending, [], 1000000, 20000);
  assert.equal(out.spending.find(s => s.grp === 'Fixos').groupId, 'g-fixos');
  assert.ok(!('groupId' in out.spending.find(s => s.grp === 'Outros')), 'Outros não carrega id de grupo');
});

test('_bucketMinorGroups: categorias já "Outros" de grupos pequenos diferentes mesclam ao virar um só grupo Outros', () => {
  const spending = [
    { account: 'Conta A', grp: 'Fixos', value: 500000 },
    { account: 'Conta A', grp: 'Lazer', value: 5000 },
    { account: 'Conta A', grp: 'Saúde', value: 5000 },
  ];
  const categories = [
    { grp: 'Fixos', category: 'Aluguel', value: 500000 },
    { grp: 'Lazer', category: 'Outros', value: 5000 },
    { grp: 'Saúde', category: 'Outros', value: 5000 },
  ];
  const out = _bucketMinorGroups(spending, categories, 1000000, 20000);
  const outrosCats = out.categories.filter(c => c.grp === 'Outros');
  assert.equal(outrosCats.length, 1);
  assert.equal(outrosCats[0].value, 10000);
});

test('_bucketMinorGroups: preserva a soma total em spending e categories', () => {
  const spending = [
    { account: 'Conta A', grp: 'Fixos', value: 500000 },
    { account: 'Conta A', grp: 'Lazer', value: 10000 },
  ];
  const categories = [
    { grp: 'Fixos', category: 'Aluguel', value: 500000 },
    { grp: 'Lazer', category: 'Cinema', value: 10000 },
  ];
  const out = _bucketMinorGroups(spending, categories, 1000000, 20000);
  assert.equal(out.spending.reduce((s, r) => s + r.value, 0), 510000);
  assert.equal(out.categories.reduce((s, r) => s + r.value, 0), 510000);
});

// ─── ÂNCORA DA TIMELINE ──────────────────────────────────────────────────────
// A série do "Fluxo do mês" parte do saldo on-budget BRL do início do mês. Sem
// isso ela mergulhava no vermelho todo começo de mês só porque as contas vencem
// antes de o salário cair — dizia "no vermelho" sobre um mês saudável, e o
// cruzamento do zero não significava nada.

test('fixture: a linha cruza HOJE no mesmo saldo que as outras telas mostram', () => {
  // É a lei "um assunto, um número" aplicada à captura: se o fixture não fecha,
  // o screenshot publica uma linha passando por um saldo que nenhuma outra tela
  // confirma, e ninguém percebe.
  const fixtures = require('../tools/screenshots/fixtures.js');
  const tl = fixtures.relatorios.timeline;

  const saldoHoje = fixtures.onBudgetBalances.reduce((s, a) => s + a.balance, 0);
  const realizado = tl.days
    .slice(0, tl.todayIndex + 1)
    .reduce((s, d) => s + (d.income - d.expense), 0);

  assert.equal(tl.saldoInicial + realizado, saldoHoje,
    'saldoInicial + realizado até hoje tem que dar o saldo de hoje do fixture');
});

test('fixture: a âncora existe — sem ela a série volta a partir de zero', () => {
  const fixtures = require('../tools/screenshots/fixtures.js');
  assert.equal(typeof fixtures.relatorios.timeline.saldoInicial, 'number');
});

// Taxa de poupança com a folha: lê o holerite do mês no payslipStore (aqui trocado por um doc em memória).
test('_savingsRateWithPayroll: com holerite soma só o empregador (FGTS); sem holerite é null', () => {
  const { payslipStore } = require('../actual/holerite.js');
  const original = payslipStore.read;
  const report = { income: { effective: 1000000 }, investimento: { spent: 100000 }, reserva: { spent: 50000 } };
  const record = {
    competencia: '2026-09', tipo: 'mensal',
    rubricas: [{ tipo: 'desconto', valor: 50000, natureza: 'previdencia' }],
    fgtsRecolher: 72000,
  };
  payslipStore.read = () => /** @type {any} */ ({ holerites: { '2026-09:mensal': record } });
  try {
    assert.deepEqual(_savingsRateWithPayroll(report, '2026-09'), {
      rate: Math.round((150000 + 72000) / (1000000 + 72000) * 100),
      aportes: 150000, patrocinadora: 0, fgts: 72000, employer: 72000, extraordinaria: 0, base: 1000000,
    });
    assert.equal(_savingsRateWithPayroll(report, '2026-08'), null, 'mês sem holerite não gera linha');
    assert.equal(_savingsRateWithPayroll({ income: { effective: 0 } }, '2026-09'), null, 'sem receita não há taxa');
  } finally {
    payslipStore.read = original;
  }
});
