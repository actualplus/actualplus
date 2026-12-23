'use strict';
// @ts-check
// Cenários sintéticos e determinísticos do Dashboard (nenhum dado pessoal):
// mês no começo (nada/poucos lançamentos), no meio (alguns) e no fim (muitos),
// mais mês encerrado. Cada cenário devolve o payload de /api/mes e a lista de
// /api/transacoes; o de /api/dashboard sai das fixtures públicas do produto.

const GROUPS = [
  '🏠 Moradia', '🍽️ Alimentação', '🚗 Transporte', '❤️ Saúde', '🎮 Lazer', '🛍️ Compras',
  '🧾 Contas', '📚 Educação', '🐶 Pets', '🎁 Presentes', '🧳 Viagens',
];

/** @param {number} seed */
function rng(seed) {
  let x = seed >>> 0;
  return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
}

/**
 * @param {number} count 0, 3 ou 11 grupos com despesa
 * @param {{refund?: boolean}} [opts] `refund` acrescenta um grupo líquido negativo (reembolso)
 */
function buildExpenseFlow(count, opts = {}) {
  const groups = GROUPS.slice(0, count);
  const spending = groups.map((group, i) => ({ group, value: (count - i + 1) * 31000 + i * 700 }));
  if (opts.refund && count) spending.push({ group: '🩺 Reembolso', value: -12000 });
  const category = [];
  for (const row of spending) {
    const half = Math.round(row.value / 2);
    category.push({ group: row.group, category: row.group.slice(3) + ' A', value: row.value - half });
    category.push({ group: row.group, category: row.group.slice(3) + ' B', value: half });
  }
  const expense = spending.reduce((sum, row) => sum + row.value, 0);
  return {
    income: count ? [{ group: 'Receitas', category: 'Salário', value: 900000 }] : [],
    spending, category, buckets: {}, totals: { income: count ? 900000 : 0, expense },
  };
}

/**
 * Fluxo diário: realizado até `today`, agendado depois. O dia `today` é HÍBRIDO
 * (realizado + agendado) quando `hybrid`.
 * @param {{month: string, days: number, today: number|null, events: 'none'|'few'|'some'|'many',
 *   hybrid?: boolean, initial?: number, forecast?: boolean}} o
 */
function buildTimeline(o) {
  const next = rng(o.days * 7 + (o.today || 0));
  const days = [];
  const density = { none: 0, few: 0.25, some: 0.55, many: 0.9 }[o.events];
  for (let day = 1; day <= o.days; day++) {
    const past = o.today === null ? !o.forecast : day <= o.today;
    const actual = { income: 0, expense: 0, refund: 0, estorno: 0, technical: 0 };
    const forecast = { income: 0, expense: 0, refund: 0, estorno: 0, overdue: 0, technical: 0 };
    const spend = Math.round((next() * 9000 + 800) / 100) * 100;
    if (past && o.today !== null && next() < density) actual.expense = spend;
    if (past && o.today === null && next() < Math.max(density, 0.6)) actual.expense = spend;
    if (day === 5 && (o.events === 'many' || o.events === 'some' || o.today === null) && past) actual.income = 600000;
    if (!past && next() < 0.3) forecast.expense = spend;
    if (!past && day === 20) forecast.income = 700000;
    if (o.today !== null && day === o.today) {
      actual.expense = o.events === 'none' ? 0 : 5000;
      if (o.hybrid) forecast.expense = 20000;
    }
    const income = actual.income + forecast.income;
    const expense = actual.expense + forecast.expense;
    const hasActual = actual.income !== 0 || actual.expense !== 0;
    const hasForecast = forecast.income !== 0 || forecast.expense !== 0;
    days.push({
      day, date: `${o.month}-${String(day).padStart(2, '0')}`, income, expense,
      cash: income - expense, actual, forecast,
      isForecast: !hasActual && hasForecast, isHybrid: hasActual && hasForecast,
      holiday: day === 15 ? 'Independência do Brasil' : null,
    });
  }
  return {
    month: o.month, days, todayIndex: o.today === null ? null : o.today - 1,
    saldoInicial: o.initial ?? 350000,
    totals: { income: 0, expense: 0, net: 0 },
  };
}

const ACCOUNTS = [
  { accountName: 'Conta Corrente A', accountType: 'checking' },
  { accountName: 'Cartão Visa Exemplo', accountType: 'creditCard' },
  { accountName: 'Conta Sem Marca', accountType: 'checking' },
  { accountName: 'USD Exemplo', accountType: 'checking', currency: 'USD' },
  { accountName: '', accountType: '' },
];

/** @param {string} month @param {number} count @param {{todayOnly?: string}} [opts] */
function buildTransactions(month, count, opts = {}) {
  const next = rng(count + month.length);
  return Array.from({ length: count }, (_, i) => {
    const account = ACCOUNTS[i % ACCOUNTS.length];
    const day = opts.todayOnly ? opts.todayOnly : `${month}-${String(1 + (i % 27)).padStart(2, '0')}`;
    return {
      id: `tx-${month}-${i}`, date: day, description: `Lançamento sintético ${i + 1}`,
      accountName: account.accountName || undefined, accountType: account.accountType || undefined,
      currency: account.currency || 'BRL',
      groupName: GROUPS[i % 4], categoryName: GROUPS[i % 4].slice(0, 2) + ' Categoria ' + (i % 3),
      amount: -Math.round((next() * 20000 + 500) / 100) * 100 * (i % 7 === 0 ? -1 : 1),
    };
  });
}

module.exports = { GROUPS, buildExpenseFlow, buildTimeline, buildTransactions };
