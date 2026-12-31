// @ts-check
'use strict';
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const { getTheme } = require('../email/theme.js');
const { createLocaleContext } = require('../lib/i18n.js');
const period = require('../email/period.js');
const executive = require('../email/executive.js');
const big4 = require('../email/big4.js');
const spending = require('../email/monthly-spending.js');
const forecast = require('../email/budget-forecast.js');
const charts = require('../email/charts.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

const theme = () => getTheme();
const en = () => createLocaleContext('en');
const pt = () => createLocaleContext('pt-BR');

const weeklyData = () => ({
  total: 80000, prevTotal: 100000, delta: -20000, pct: -20,
  startDate: '2026-05-31', endDate: '2026-06-06',
  byGroup: [{ name: 'Mercado', total: 50000 }, { name: 'Lazer', total: 30000 }],
  byCategory: [
    { grupo: 'Mercado', categoria: 'Supermercado', total: 50000 },
    { grupo: 'Lazer', categoria: 'Cinema', total: 30000 },
  ],
  buckets: { Mercado: 'fixed', Lazer: 'guiltFree' },
  topTransactions: [{ date: '20260605', payee: 'Mercado X', notes: '', categoria: 'Supermercado', valor: 20000 }],
  prev: { byName: { Supermercado: 40000, Cinema: 35000 } },
  accountBalances: [{ name: 'Conta Corrente', balance: 150000 }, { name: 'Conta B', balance: -30000, isCreditCard: true }],
  big4Snapshot: {
    currentMonth: '2026-06',
    guiltFree: { pct: 40, target: 30, amount: 40000, ok: false },
    fixed: { pct: 25, target: 30, amount: 25000, ok: true },
    investment: { pct: 10, target: 10, amount: 10000, ok: true },
    savings: { pct: 5, target: 10, amount: 5000, ok: false },
    projectedIncome: 1000000, incomeMtd: 900000,
  },
});

const dailyData = () => ({
  date: '2026-06-06', total: 15000, prevTotal: 10000, delta: 5000, pct: 50,
  byGroup: [{ name: 'Mercado', total: 15000 }],
  byCategory: [{ grupo: 'Mercado', categoria: 'Supermercado', total: 10000 }, { grupo: 'Lazer', categoria: 'Cinema', total: 5000 }],
  buckets: { Mercado: 'fixed', Lazer: 'guiltFree' },
  topTransactions: [{ date: '20260606', payee: 'Mercado X', notes: '', categoria: 'Supermercado', valor: 10000 }],
  prev: { byName: { Supermercado: 3000, Cinema: 7000 } },
  accountBalances: [{ name: 'Conta Corrente', balance: 150000 }],
  big4Snapshot: null,
});

const executiveData = () => ({
  month: 6, year: 2026, savingsRate: 17,
  despesas: {
    operationalTotal: 450000, cashDrain: 450000,
    byGroup: [{ name: 'Moradia', total: 300000 }, { name: 'Lazer', total: 150000 }],
    byCategory: [], buckets: { Moradia: 'fixed', Lazer: 'guiltFree' },
  },
  receita: { total: 600000, sources: [{ name: 'Salário', total: 600000 }] },
  investimentos: { balance: 500000, grossIn: 150000, grossOut: 0, net: 150000 },
  economias: { balance: 600000, grossIn: 200000, grossOut: 0, net: 200000 },
  categorizacao: { total: 50, categorized: 48, rate: 96 },
  big4: {
    fixed: { ok: true, pct: 45, amount: 450000, target: 55, targetAmount: 550000 },
    investment: { ok: true, pct: 15, amount: 150000, target: 10, targetAmount: 100000, targetKind: 'amount' },
    savings: { ok: true, pct: 20, amount: 200000, target: 10, targetAmount: 100000, targetKind: 'amount' },
    guiltFree: { ok: true, pct: 20, amount: 200000, target: 25, targetAmount: 250000 },
    income: 1000000, prevMonth: '2026-05',
  },
  reserveHealth: { currentBalance: 600000, currentMonths: 6, targetMonths: 6, targetAmount: 600000, gapAmount: 0, gapMonths: 0, pct: 100, complete: true },
  fixedRatio: { ratio: 0.45, pct: 45, targetPct: 55 },
  goalProgress: { name: 'Viagem', current: 500000, target: 1000000, pct: 50 },
  savingsGoalProgress: { name: 'Tesouro', current: 600000, target: 600000, pct: 100 },
  recurring: { monthlyTotal: 0, active: [], stopped: [] },
  achievements: [{ type: 'big4_all_ok', label: 'Big 4 Completos' }], reading: 'Everything on track.',
  netWorth: { current: 1200000, delta: 150000, pct: 14.3, prev: 1050000, prevMonth: 'Maio 2026' },
  accountBalances: [{ name: 'Conta Corrente', balance: 150000 }, { name: 'Conta B', balance: -30000, isCreditCard: true }],
});

const big4Data = () => ({
  history: [
    { month: 5, year: 2026, income: 600000, receivedIncome: 600000,
      fixed: { ok: true, pct: 45, amount: -450000, target: 55 },
      investment: { ok: true, pct: 15, amount: -150000, target: 10 },
      savings: { ok: true, pct: 20, amount: -200000, target: 10 },
      guiltFree: { ok: true, pct: 20, amount: -200000, target: 25 } },
    { month: 6, year: 2026, partial: true, income: 600000, receivedIncome: 600000,
      fixed: { ok: true, pct: 40, amount: -400000, target: 55 },
      investment: { ok: true, pct: 12, amount: -120000, target: 10 },
      savings: { ok: true, pct: 18, amount: -180000, target: 10 },
      guiltFree: { ok: false, pct: 30, amount: -300000, target: 25 } },
  ],
  hasGuiltFree: true, adherenceScore: 85, okCount: 4, maxOk: 5, avgIncome: 600000,
  avgFixed: { pct: 45, target: 55, okRate: 100 },
  avgGuiltFree: { pct: 25, target: 25, okRate: 100 },
  avgSavings: { pct: 19, target: 10, okRate: 100 },
  avgInvestment: { pct: 13, target: 10, okRate: 100 },
  reserveHealth: { currentBalance: 600000, currentMonths: 6, targetMonths: 6, targetAmount: 600000, gapAmount: 0, gapMonths: 0, pct: 100, complete: true, name: 'Tesouro' },
});

const spendingData = () => ({
  month: '2026-05',
  income: { budgeted: 1000000, received: 1000000, effective: 1000000, categories: [] },
  fixos: { budgeted: 500000, spent: 500000, groups: [] },
  guiltFree: { budgeted: 200000, spent: 200000, groups: [] },
  other: { budgeted: 0, spent: 0, groups: [] },
  expenses: { fixed: 500000, guiltFree: 200000, categorizedOther: 0, hidden: 0, uncategorized: 0, other: 0, total: 700000 },
  accounts: { onBudget: [{ name: 'Conta', balance: 100000 }], offBudget: [] },
  fixedRatioMax: 0.55, guiltFreeRatioMax: 0.20,
  investimento: { spent: 150000, budgeted: 100000 },
  reserva: { spent: 20000, budgeted: 50000 },
});

const forecastData = () => ({
  nMonths: 2, histMonths: [202605, 202606], fcMonths: [202607, 202608],
  histLabel: 'Mai–Jun/26', fcLabel: 'Jul–Ago/26',
  MONTH_ABR: { 1: 'Jan', 2: 'Fev', 3: 'Mar', 4: 'Abr', 5: 'Mai', 6: 'Jun', 7: 'Jul', 8: 'Ago', 9: 'Set', 10: 'Out', 11: 'Nov', 12: 'Dez' },
  avgInc: 500000, medInc: 500000, avgIncBgt: 480000,
  totalAvgExp: 400000, totalMedExp: 400000, totalAvgBgtExp: 420000,
  expGrps: [{ grp: 'Moradia' }], expCats: [{ id: 'c1', cat: 'Aluguel', grp: 'Moradia' }],
  catData: { c1: { med: 200000, avgBgt: 210000, isDriven: false } },
  grpHistActual: { Moradia: { 202605: 200000, 202606: 200000 } },
  grpHistBgt: { Moradia: { 202605: 210000, 202606: 210000 } },
  grpFcBgt: { Moradia: { 202607: 210000, 202608: 210000 } },
  grpFcSched: { Moradia: { 202607: 0, 202608: 0 } },
  incFcHybrid: { 202607: 500000, 202608: 500000 }, incFcBgt: { 202607: 480000, 202608: 480000 },
  incFcSched: { 202607: 0, 202608: 0 },
  totExpFcHybrid: { 202607: 400000, 202608: 450000 },
  budgeted: {}, schedAmt: {}, investSavCats: [], catById: { c1: { cat: 'Aluguel', grp: 'Moradia' } },
  divergences: [{ cat: 'Aluguel', grp: 'Moradia', fcTotal: 400000, bgtTotal: 420000, delta: -20000, isDriven: false }],
  divMonths: [202607, 202608],
  divergLabel: 'Jul–Ago/26', divTotals: { fcExp: 800000, bgtExp: 840000, fcInc: 1000000, bgtInc: 960000 },
  fcCrossesYear: false, oneoffs: [],
});

const docs = () => ({
  weekly: period.buildPeriodEmailDocument({ data: weeklyData(), theme: theme(), variant: 'weekly', context: en(), publicUrl: 'https://ex.test' }),
  daily: period.buildPeriodEmailDocument({ data: dailyData(), theme: theme(), variant: 'daily', context: en(), publicUrl: 'https://ex.test' }),
  executive: executive.buildExecutiveEmailDocument(executiveData(), theme(), { context: en(), publicUrl: 'https://ex.test' }),
  big4: big4.buildBig4ReportDocument(big4Data(), null, theme(), { context: en(), publicUrl: 'https://ex.test' }),
  spending: spending.buildMonthlySpendingDocument(spendingData(), theme(), { context: en(), publicUrl: 'https://ex.test' }),
  forecast: forecast.buildBudgetForecastDocument(forecastData(), theme(), { context: en(), publicUrl: 'https://ex.test' }),
});

const LEGACY_PT = [
  'Resumo semanal', 'Resumo diário', 'Semana', 'Ontem', 'Gasto da semana', 'Gasto de hoje',
  'Saldos', 'Abrir Relatórios', 'Ver transações da semana', 'Ver transações de hoje',
  'Leitura da semana', 'Destino da despesa', 'Maiores transações',
  'Receita', 'Despesa', 'Patrimônio', 'Reserva', 'Investimentos', 'Metas',
  'Prioridades', 'Conquistas', 'Cheque especial', 'Fatura', 'Contas', 'Cartões',
  'orçado', 'mês', 'semana', 'Maiores', 'Indicadores', 'Recorrentes',
];

test('os seis e-mails restantes estão em inglês com os mesmos valores', () => {
  const all = docs();
  assert.equal(all.weekly.subject, 'Weekly summary — May 31–Jun 5');
  assert.equal(all.daily.subject, 'Daily summary — Jun 6');
  assert.equal(all.executive.subject, 'Monthly executive — June/2026');
  assert.equal(all.big4.subject, 'Conscious Plan — June/2026');
  assert.equal(all.spending.subject, 'Budgeted vs Actual — May/2026');
  assert.match(all.forecast.subject, /^Budget and projection — /);
  for (const [name, doc] of Object.entries(all)) {
    assert.match(doc.html, /^<!DOCTYPE html>\n<html lang="en">/, name);
    assert.doesNotMatch(doc.html, /\{\{/, name);
    assert.doesNotMatch(doc.text, /\{\{/, name);
    assert.match(doc.html, /Generated by Actual\+/i, name);
    for (const key of LEGACY_PT) {
      assert.ok(!doc.html.includes(key), `${name}: texto pt-BR em inglês (${key})`);
      assert.ok(!doc.text.includes(key), `${name}: texto pt-BR em inglês (${key})`);
    }
  }
  assert.match(all.weekly.html, /R\$\u00A0800\.00/);
  assert.match(all.daily.html, /R\$\u00A0150\.00/);
  assert.match(all.executive.html, /R\$\u00A01,500\.00/);
  assert.match(all.big4.html, /R\$\u00A06,000\.00/);
  assert.match(all.spending.html, /R\$\u00A07,000\.00/);
  assert.match(all.forecast.html, /R\$\u00A01,000\.00/);
});

const RAISE = { month: '2026-06', from: 1000000, to: 1050000, ratio: 0.05, diff: 50000, previousMonth: '2026-05' };

test('selo de aumento usa o idioma do e-mail', () => {
  const weekly = (context) => period.buildPeriodEmailHtml({
    data: { ...weeklyData(), raise: RAISE }, title: '31/05/2026 → 06/06/2026',
    labelCurr: 'Semana', labelPrev: 'Sem. anterior', theme: theme(), variant: 'weekly', context,
  });
  const english = weekly(en());
  assert.match(english, /Raise!/);
  assert.match(english, /Base salary: R\$\u00A010,000\.00 → R\$\u00A010,500\.00 \(\+5\.0%, \+R\$\u00A0500\.00\)/);
  assert.doesNotMatch(english, /Aumento!/);
  const portuguese = weekly(pt());
  assert.match(portuguese, /Aumento!/);
  assert.match(portuguese, /Salário base: R\$\u00A010\.000,00 → R\$\u00A010\.500,00 \(\+5,0%, \+R\$\u00A0500,00\)/);
});

test('texto alternativo em inglês usa links e seções do idioma', () => {  const weekly = docs().weekly;
  assert.match(weekly.text, /^Weekly summary — /);
  assert.match(weekly.text, /^Result$/m);
  assert.match(weekly.text, /^Conscious Plan$/m);
  assert.match(weekly.text, /^Links$/m);
  assert.match(weekly.text, /Open Reports: https:\/\/ex\.test\/relatorios/);
  assert.match(weekly.text, /See this week’s transactions: https:\/\/ex\.test\/transacoes/);
  const executive = docs().executive;
  assert.match(executive.text, /^Monthly reading$/m);
  assert.match(executive.text, /^Net worth and emergency fund$/m);
});

test('pt-BR explícito mantém a saída histórica e os mesmos valores', () => {
  const legacyWeekly = period.buildPeriodEmailDocument({ data: weeklyData(), theme: theme(), variant: 'weekly' });
  const explicitWeekly = period.buildPeriodEmailDocument({ data: weeklyData(), theme: theme(), variant: 'weekly', context: pt() });
  assert.equal(explicitWeekly.subject, legacyWeekly.subject);
  assert.match(explicitWeekly.html, /Resumo semanal/);
  assert.match(explicitWeekly.html, /R\$\u00A0800,00/);
  assert.match(explicitWeekly.text, /Gasto da semana/);
  assert.match(explicitWeekly.text, /Nenhum link configurado\./);
  const legacySpending = spending.buildMonthlySpendingDocument(spendingData());
  const explicitSpending = spending.buildMonthlySpendingDocument(spendingData(), theme(), { context: pt() });
  assert.equal(explicitSpending.subject, legacySpending.subject);
  assert.match(explicitSpending.html, /Orçado vs Realizado/);
});

test('citações vêm do catálogo do idioma, nunca de uma frase pt-BR', () => {
  const enQuotes = Object.values(require('../locales/en/quotes.json'));
  const ptQuotes = Object.values(require('../locales/pt-BR/quotes.json'));
  const doc = docs().big4;
  assert.ok(enQuotes.some(quote => doc.html.includes(quote)), 'citação inglesa do catálogo');
  assert.ok(!ptQuotes.some(quote => doc.html.includes(quote)), 'nenhuma citação pt-BR no relatório inglês');
});

test('gráficos do Plano Consciente usam rótulos e meses do idioma', () => {
  const data = big4Data();
  const htmlEn = charts.buildBig4ChartsHtml(data, theme(), en());
  assert.match(htmlEn, /Fixed costs/);
  assert.match(htmlEn, /Emergency fund/);
  assert.match(htmlEn, /"Jun\*"/);
  assert.doesNotMatch(htmlEn, /Fixos/);
  const htmlPt = charts.buildBig4ChartsHtml(data, theme(), pt());
  assert.match(htmlPt, /Fixos/);
  assert.match(htmlPt, /Reserva/);
});

test('alertas operacionais têm chaves en/pt-BR e nenhum placeholder cru', () => {
  const values = {
    from: '1', to: '2', error: 'x', api: '1', server: '2', lines: 'linha', details: 'detalhe',
    count: 2, ts: '10:00', months: 'maio', names: 'Banco', restarts: 3, duration: '6h', since: '28/11',
  };
  const enCtx = en(); const ptCtx = pt();
  const keys = [
    'autoRepairFailed', 'sdkAligned', 'versionMismatch', 'selfTransfer', 'accountConfig',
    'investmentDrift', 'balanceDrift', 'importIntegrity', 'pluggyEscalated', 'pluggyRecovered',
    'pluggyAuth', 'internal', 'pluggyCriticalFatal', 'sdkInitFailed',
  ];
  for (const key of keys) {
    for (const field of ['title', 'body']) {
      const value = key + '.' + field;
      const enText = enCtx.t('notifications:errors.' + value, values);
      const ptText = ptCtx.t('notifications:errors.' + value, values);
      assert.ok(enText && ptText, value);
      if (field === 'title') assert.notEqual(enText, ptText, value);
    }
  }
  for (const value of ['bankSync.title', 'pluggyOutage.title', 'missedReports.title']) {
    assert.match(enCtx.t('notifications:errors.' + value, values), /2/);
    assert.match(ptCtx.t('notifications:errors.' + value, values), /2/);
  }
  assert.match(enCtx.t('notifications:errors.missedReports.body', values), /🕐 10:00/);
  assert.doesNotMatch(enCtx.t('notifications:errors.balanceDrift.body', values), /\{\{/);
  assert.doesNotMatch(ptCtx.t('notifications:errors.balanceDrift.body', values), /\{\{/);
});

test('fatos da Leitura usam o formato monetário do idioma, inclusive no cheque especial', () => {
  const cef = [{ name: 'Conta Corrente A', balance: -85000, tier: 'atencao', pct: 0, limit: 100000 }];
  const data = { ...weeklyData(), overdraftInUse: cef, overdraftAtStart: [] };
  const english = period.weeklyReadingFacts(data, en());
  assert.match(english, /Overdraft came into use in Conta Corrente A — balance −R\$\s850\.00/);
  assert.doesNotMatch(english, /R\$\s850,00/);
  assert.match(period.weeklyReadingFacts(data), /saldo −R\$\s850,00/);
});

test('fatos do Executivo usam o percentual do idioma nos recorrentes', () => {
  const data = {
    ...executiveData(),
    recurring: {
      monthlyTotal: 9990,
      active: [{ description: 'Academia', amount: 9990, since: '2026-01-15', change: { from: 8990, to: 9990, ratio: 0.111 } }],
      stopped: [],
    },
  };
  assert.match(executive.executiveReadingFacts(data, theme(), en()), /\+11\.1%/);
  assert.match(executive.executiveReadingFacts(data, theme(), pt()), /\+11,1%/);
});

test('conquistas do Executivo usam o idioma e o dinheiro do contexto', () => {
  const data = {
    ...executiveData(),
    achievements: [
      { type: 'reserve_complete', label: 'Reserva 6m pronta', params: { months: 6 } },
      { type: 'record_aporte', label: 'recorde de aporte: R$ 1.234,56', params: { amount: 123456 } },
      { type: 'big4_all_ok', label: 'Big 4 Completos' },
    ],
  };
  const english = executive.buildExecutiveEmailDocument(data, theme(), { context: en(), publicUrl: '' });
  assert.match(english.html, /Emergency fund complete — 6 months/);
  assert.match(english.html, /contribution record: R\$\s1,234\.56/);
  assert.match(english.html, /Big 4 Completos/, 'payload antigo mantém o rótulo');
  assert.doesNotMatch(english.html, /Reserva 6m pronta|recorde de aporte/);
  const portuguese = executive.buildExecutiveEmailDocument(data, theme(), { context: pt(), publicUrl: '' });
  assert.match(portuguese.html, /Reserva 6m pronta/);
});

test('mês de início dos recorrentes usa o idioma', () => {
  const data = {
    ...executiveData(),
    recurring: { monthlyTotal: 9990, active: [{ description: 'Academia', amount: 9990, since: '2026-12-15', change: null }], stopped: [] },
  };
  const english = executive.buildExecutiveEmailDocument(data, theme(), { context: en(), publicUrl: '' });
  assert.match(english.html, /Dec\/26/);
  assert.doesNotMatch(english.html, /Dez\/26/);
});

test('mês do patrimônio no Executivo segue o idioma e não vaza a chave YYYY-MM', () => {
  const data = { ...executiveData(), netWorth: { ...executiveData().netWorth, prevMonth: '2026-05' } };
  const english = executive.buildExecutiveEmailDocument(data, theme(), { context: en(), publicUrl: '' });
  assert.match(english.html, /vs May\/26/);
  assert.doesNotMatch(english.html, /2026-05/);
  assert.match(executive.executiveReadingFacts(data, theme(), en()), /vs May\/26/);
});

test('fatos do semanal localizam o motivo de pilar indisponível', () => {
  const data = {
    ...weeklyData(),
    big4Snapshot: {
      ...weeklyData().big4Snapshot,
      fixed: { ok: null, unavailableReason: 'categories_not_configured', detail: 'Fixos indisponíveis' },
    },
  };
  const facts = period.weeklyReadingFacts(data, en());
  assert.match(facts, /Fixed costs: Categories not found/);
  assert.doesNotMatch(facts, /Fixos indisponíveis|Categorias/);
});

test('Maiores transações em inglês mostram a data inteira no HTML e no texto', () => {
  const cases = [
    { variant: 'daily', date: 20260606, en: 'Jun 6', pt: '06/06' },
    { variant: 'weekly', date: 20260605, en: 'Jun 5', pt: '05/06' },
  ];
  for (const { variant, date, en: enDate, pt: ptDate } of cases) {
    const base = variant === 'daily' ? dailyData() : weeklyData();
    const data = { ...base, topTransactions: [{ ...base.topTransactions[0], date }] };
    const english = period.buildPeriodEmailDocument({ data, theme: theme(), variant, context: en() });
    assert.match(english.html, new RegExp(`>${enDate}<`), `${variant}: data no HTML inglês`);
    assert.match(english.text, new RegExp(`^${enDate} — `, 'm'), `${variant}: data no texto inglês`);
    assert.doesNotMatch(english.html, />--</, `${variant}: HTML inglês sem data vazia`);
    const portuguese = period.buildPeriodEmailDocument({ data, theme: theme(), variant, context: pt() });
    assert.match(portuguese.html, new RegExp(`>${ptDate}<`), `${variant}: saída pt-BR preservada no HTML`);
    assert.match(portuguese.text, new RegExp(`^${ptDate} — `, 'm'), `${variant}: saída pt-BR preservada no texto`);
  }
});

test('período das divergências é localizado no inglês sem mudar o português', () => {
  const tracking = {
    ...forecastData(),
    divMonths: [202607, 202608, 202609, 202610, 202611, 202612],
    divergLabel: 'Jul/26–Dez/26',
  };
  const english = forecast.buildBudgetForecastDocument(tracking, theme(), { context: en() });
  assert.match(english.html, /Jul\/26–Dec\/26/);
  assert.doesNotMatch(english.html, /Dez\/26/);
  const portuguese = forecast.buildBudgetForecastDocument(tracking, theme(), { context: pt() });
  assert.match(portuguese.html, /Jul\/26–Dez\/26/);

  const envelope = {
    ...forecastData(),
    budgetMode: 'envelope',
    fundingReferenceMonth: 202608,
    fundingDivergences: [{ cat: 'Aluguel', grp: 'Moradia', forecastTotal: 400000, fundingTotal: 300000, gap: 100000, isDriven: false }],
    fundingDivMonths: [202608],
    fundingDivergLabel: 'Ago/26',
    fundedExpenses: { 202607: 300000, 202608: 300000 },
    fundingGap: { 202607: 100000, 202608: 100000 },
    fundingReason: { 202607: null, 202608: null },
    toBudget: { 202607: 50000, 202608: 50000 },
    fundingAvailable: { 202607: true, 202608: true },
  };
  const envelopeEn = forecast.buildBudgetForecastDocument(envelope, theme(), { context: en() });
  assert.match(envelopeEn.html, /Aug\/26/);
  assert.doesNotMatch(envelopeEn.html, /Ago\/26/);
  const envelopePt = forecast.buildBudgetForecastDocument(envelope, theme(), { context: pt() });
  assert.match(envelopePt.html, /Ago\/26/);
});

test('linha de orçado dos pilares sai em inglês e preserva o português', () => {
  const plain = html => html.replace(/&nbsp;/g, ' ').replace(/\u00a0/g, ' ');
  const english = spending.buildMonthlySpendingDocument(spendingData(), theme(), { context: en() });
  const englishHtml = plain(english.html);
  assert.match(englishHtml, /R\$ 5,000\.00 of R\$ 5,000\.00 budgeted/);
  assert.match(englishHtml, /R\$ 2,000\.00 of R\$ 2,000\.00 budgeted/);
  assert.doesNotMatch(englishHtml, /R\$ [\d,.]+ de R\$ /);

  const portuguese = spending.buildMonthlySpendingDocument(spendingData(), theme(), { context: pt() });
  const portugueseHtml = plain(portuguese.html);
  assert.match(portugueseHtml, /R\$ 5\.000,00 de R\$ 5\.000,00 orçado/);
  assert.match(portugueseHtml, /R\$ 2\.000,00 de R\$ 2\.000,00 orçado/);
});

test('título da Reserva no Executivo em inglês não presume títulos públicos', () => {
  const english = docs().executive;
  assert.match(english.html, />Emergency fund</);
  assert.doesNotMatch(english.html, /government bonds/i);
});
