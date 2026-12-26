'use strict';
// @ts-check
// Ferramenta `patrimonio`: o mesmo patrimônio líquido do cabeçalho da tela Contas (BRL somado
// como sempre, contas em USD convertidas pela PTAX), a quebra por tipo de conta e o histórico
// mensal guardado em `netWorthHistory`. Somente leitura; nada é recalculado fora de reais.

const C = require('./ferramentas/comum.js');
const { ACCOUNT_TYPES, accountType } = require('../actual/account-type.js');
const { accountCurrency } = require('../lib/utils.js');
const { netWorthParts } = require('../lib/format-shared.js');
const { SERIES } = require('../integrations/bcb/series.js');

/** Variação contra o snapshot de um mês: `value` é o patrimônio do mês e `change`, a diferença para hoje. */
const CHANGE = { type: 'object', properties: { month: { type: 'string' }, value: C.money, change: C.money } };

const DEFINITION = {
  name: 'patrimonio',
  title: 'Patrimônio líquido',
  description: 'Patrimônio líquido de hoje como no cabeçalho da tela Contas: assets (saldos positivos), liabilities (saldos negativos, em valor '
    + 'positivo) e netWorth (ativos − passivos), somando contas dentro e fora do orçamento, inclusive imóvel e financiamento. A quebra por tipo '
    + 'de conta vem em byType (checking, creditCard, loan, investment, savings, asset). Contas em USD entram convertidas pela PTAX da tela Contas; '
    + 'sem cotação, ficam fora do total e usd.convertedBrl, usd.rate, usd.rateDate e usd.rateSource são null, com o total nativo preservado. '
    + 'history traz até 24 meses de netWorthHistory (mês sem snapshot é null, nunca 0); changePreviousMonth e change12Months comparam o patrimônio '
    + 'de hoje com o snapshot do mês anterior e do mesmo mês do ano passado. Se algum saldo não foi lido, balancesAvailable=false e accountsWithoutBalance lista essas contas (id e name); netWorth, assets, '
    + 'liabilities, os change e os valores do tipo afetado em byType ficam null, nunca somados como 0 (conta em USD sem saldo também anula usd.total '
    + 'e usd.convertedBrl; sem cotação ela já está fora do total e não o anula). '
    + 'Se a leitura da tela Contas falhar, unavailable=true com o motivo — nunca um patrimônio zerado.',
  inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  outputSchema: C.objectOut({
    unavailable: { type: 'boolean' }, reason: { type: 'string' },
    month: { type: 'string' }, asOf: { type: ['string', 'null'] },
    netWorth: C.money, assets: C.money, liabilities: C.money, balancesAvailable: { type: 'boolean' },
    accountsWithoutBalance: { type: 'array', items: { type: 'object' } },
    usd: { type: ['object', 'null'] },
    byType: { type: 'array', items: { type: 'object' } },
    history: { type: 'array', items: { type: 'object', properties: { month: { type: 'string' }, value: C.money } } },
    changePreviousMonth: CHANGE,
    change12Months: CHANGE,
  }),
};

/** `AAAA-MM` deslocado `delta` meses (negativo para trás). @param {string} month @param {number} delta */
function shiftMonth(month, delta) {
  const [year, index] = month.split('-').map(Number);
  const total = year * 12 + index - 1 + delta;
  const y = Math.floor(total / 12);
  return `${y}-${String(total - y * 12 + 1).padStart(2, '0')}`;
}

/** Contas da tela Contas (dentro e fora do orçamento), só as que têm nome. @param {any} data */
function accountsOf(data) {
  return [...(data?.accounts?.onBudget || []), ...(data?.accounts?.offBudget || [])]
    .filter((/** @type {any} */ account) => account && typeof account.name === 'string');
}

/**
 * Centavos em BRL por conta USD, na ordem das contas, com arredondamento acumulado: a soma
 * das partes é exatamente `round(total × cotação)`, o mesmo número de `liveNetWorth`. Sem
 * cotação, nenhuma conta USD entra (mapa vazio), como na tela.
 * @param {any[]} accounts @param {number|null} rate @returns {Map<string, number>}
 */
function usdAllocations(accounts, rate) {
  /** @type {Map<string, number>} */
  const out = new Map();
  if (!rate) return out;
  let cumulative = 0;
  let convertedSoFar = 0;
  for (const account of accounts.filter(item => accountCurrency(item.name) === 'USD')) {
    cumulative += Number.isFinite(account.balance) ? account.balance : 0;
    const converted = Math.round(cumulative * rate);
    out.set(account.id, converted - convertedSoFar);
    convertedSoFar = converted;
  }
  return out;
}

/**
 * Totais e quebra por tipo em centavos. Conta USD vale o valor convertido; sem cotação, zero
 * (fora do total, como a tela). Quem publica anula o que depende de saldo ausente.
 * @param {any[]} accounts @param {number|null} rate
 */
function composition(accounts, rate) {
  const usd = usdAllocations(accounts, rate);
  /** @type {Map<string, {type: string, accounts: number, assets: number, liabilities: number}>} */
  const byType = new Map();
  let assets = 0;
  let liabilities = 0;
  for (const account of accounts) {
    const type = accountType(account.name, account.id);
    const native = Number.isFinite(account.balance) ? account.balance : 0;
    const cents = accountCurrency(account.name) === 'USD' ? (usd.get(account.id) ?? 0) : native;
    const asset = cents > 0 ? cents : 0;
    const liability = cents < 0 ? -cents : 0;
    assets += asset;
    liabilities += liability;
    const entry = byType.get(type) ?? { type, accounts: 0, assets: 0, liabilities: 0 };
    entry.accounts += 1;
    entry.assets += asset;
    entry.liabilities += liability;
    byType.set(type, entry);
  }
  return { assets, liabilities, byType };
}

/** Histórico na janela de 24 meses terminando em `endMonth`, em centavos; buraco é null. */
function historyWindow(raw, endMonth) {
  const months = Array.from({ length: 24 }, (_value, index) => shiftMonth(endMonth, index - 23));
  return months.map(month => ({ month, value: Number.isFinite(raw?.[month]) ? C.reais(raw[month]) : null }));
}

/** Variação do patrimônio de hoje contra o snapshot de um mês. @param {any} raw @param {string} month @param {number|null} now */
function changeFrom(raw, month, now) {
  const value = raw?.[month];
  const finite = Number.isFinite(value);
  return { month, value: finite ? C.reais(value) : null, change: finite && now !== null ? C.reais(now - value) : null };
}

/** Quebra por tipo em reais; tipo com saldo desconhecido entre os somados não tem valor.
 * @param {ReturnType<typeof composition>['byType']} totals @param {Set<string>} incomplete */
function typeRows(totals, incomplete) {
  return ACCOUNT_TYPES.filter(type => totals.has(type)).map(type => {
    const entry = totals.get(type);
    const value = cents => (incomplete.has(type) ? null : C.reais(cents));
    return { type, accounts: entry.accounts, assets: value(entry.assets), liabilities: value(entry.liabilities),
      net: value(entry.assets - entry.liabilities) };
  });
}

/** Bloco USD da resposta; saldo desconhecido em dólar anula o total nativo e o convertido. */
function usdBlock(parts, data, rate, known) {
  if (!parts.usdCount) return null;
  return { currency: 'USD', accounts: parts.usdCount, total: known ? C.reais(parts.usd) : null,
    convertedBrl: !known || parts.usdBRL == null ? null : C.reais(parts.usdBRL), rate,
    rateDate: rate ? data.ptax.refDate ?? null : null, rateSource: rate ? SERIES.dolar.fonte : null };
}

/** @param {any} sources */
async function run(sources) {
  let data;
  try { data = await sources.contas(); } catch { data = null; }
  if (!data?.accounts) return { unavailable: true, reason: 'dados da tela Contas indisponíveis' };
  const accounts = accountsOf(data);
  const rate = data.ptax && Number.isFinite(data.ptax.value) && data.ptax.value > 0 ? data.ptax.value : null;
  const parts = netWorthParts(data.accounts, rate);
  const totals = composition(accounts, rate);
  const unknown = accounts.filter(account => !Number.isFinite(account.balance));
  // Conta em USD sem cotação já fica fora dos totais: o saldo dela não os torna desconhecidos.
  const summed = unknown.filter(account => rate || accountCurrency(account.name) !== 'USD');
  const total = summed.length ? null : parts.total;
  const sum = cents => (summed.length ? null : C.reais(cents));
  const endMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(data.month)) ? data.month : (sources.today?.() || '').slice(0, 7);
  const raw = data.netWorthHistory && typeof data.netWorthHistory === 'object' ? data.netWorthHistory : {};
  return {
    month: endMonth, asOf: sources.today?.() ?? null,
    netWorth: sum(parts.total), assets: sum(totals.assets), liabilities: sum(totals.liabilities),
    balancesAvailable: !unknown.length,
    ...(unknown.length ? { accountsWithoutBalance: unknown.map(account => ({ id: account.id, name: account.name })) } : {}),
    usd: usdBlock(parts, data, rate, !unknown.some(account => accountCurrency(account.name) === 'USD')),
    byType: typeRows(totals.byType, new Set(summed.map(account => accountType(account.name, account.id)))),
    history: historyWindow(raw, endMonth),
    changePreviousMonth: changeFrom(raw, shiftMonth(endMonth, -1), total),
    change12Months: changeFrom(raw, shiftMonth(endMonth, -12), total),
  };
}

module.exports = { DEFINITION, run, accountsOf, usdAllocations };
