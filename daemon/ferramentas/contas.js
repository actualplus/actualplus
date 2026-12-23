'use strict';
// @ts-check
// `listar_contas` é a mesma ferramenta nos dois canais: id, nome, moeda da conta, saldo
// atual e a classificação que a tela Contas usa. A leitura do saldo é a da tela Contas;
// falha ou conta ausente deixa o saldo indisponível (null), nunca zero.

const { accountCurrency } = require('../../lib/format-shared.js');
const { accountType, accountClass } = require('../../actual/account-type.js');
const { SERIES } = require('../../integrations/bcb/series.js');
const { catalogMatches, loadCatalogs, loadClosedAccounts } = require('./catalogos.js');
const { reais } = require('./comum.js');

/** @param {any} sources */
async function readBalances(sources) {
  try { return new Map((await sources.accountBalances()).map((/** @type {any} */ row) => [row.id, row])); } catch { return null; }
}

/** Cotação da tela Contas (PTAX do mês corrente); falha ou ausência viram null. @param {any} sources */
async function readPtax(sources) {
  if (typeof sources.ptax !== 'function') return null;
  try {
    const quote = await sources.ptax();
    return quote && Number.isFinite(quote.value) && quote.value > 0 ? quote : null;
  } catch { return null; }
}

/** Ativos (positivos), passivos (negativos, em valor positivo) e líquido, em centavos. */
function brlSplit(items, balanceOf) {
  let assets = 0;
  let liabilities = 0;
  for (const item of items) {
    const balance = balanceOf(item.id)?.balance;
    if (!Number.isFinite(balance)) return null;
    if (balance > 0) assets += balance; else liabilities -= balance;
  }
  return { assets, liabilities, net: assets - liabilities };
}

/** Bloco USD: total nativo, conversão pela PTAX da tela e a cotação declarada. */
async function usdTotals(items, balanceOf, sources) {
  const usdItems = items.filter(item => accountCurrency(item.name) === 'USD');
  if (!usdItems.length) return null;
  let cents = 0;
  let complete = true;
  for (const item of usdItems) {
    const balance = balanceOf(item.id)?.balance;
    if (Number.isFinite(balance)) cents += balance; else complete = false;
  }
  const quote = await readPtax(sources);
  const converted = complete && quote ? Math.round(cents * quote.value) : null;
  return { currency: 'USD', accounts: usdItems.length,
    total: complete ? reais(cents) : null, convertedBrl: converted == null ? null : reais(converted),
    rate: quote ? quote.value : null, rateDate: quote ? quote.refDate ?? null : null,
    rateSource: quote ? SERIES.dolar.fonte : null };
}

/**
 * Contas abertas que casam com a busca, com tipo, classe e o saldo da tela Contas na moeda
 * de cada conta. O total em reais soma só contas em real (como a tela) e fica null apenas
 * se a leitura dos saldos falha ou alguma conta em reais não tem saldo. Com
 * `incluirEncerradas`, as encerradas entram nas linhas (saldo do livro), nunca nos totais.
 * @param {any} sources @param {{busca?: string, incluirEncerradas?: boolean}} [args]
 */
async function contasComSaldo(sources, args = {}) {
  const catalogs = await loadCatalogs(sources);
  const matched = catalogMatches(catalogs.accounts, args.busca);
  const balances = await readBalances(sources);
  // Só o empréstimo quitado, que a fonte entrega com saldo 0, vale 0; conta ausente do
  // mapa (ex.: investimento não configurado) e leitura que falha ficam indisponíveis.
  const balanceOf = (/** @type {string} */ id) => balances?.get(id);
  const closed = args.incluirEncerradas
    ? catalogMatches(await loadClosedAccounts(sources), args.busca) : [];
  const mark = (/** @type {boolean} */ value) => (args.incluirEncerradas ? { closed: value } : {});
  const row = (/** @type {any} */ item, /** @type {any} */ found) => {
    const type = accountType(item.name, item.id);
    return { id: item.id, name: item.name, currency: accountCurrency(item.name), type,
      class: accountClass(type, found?.balance), balance: reais(found?.balance ?? NaN),
      clearedBalance: reais(found?.clearedBalance ?? NaN), unclearedBalance: reais(found?.unclearedBalance ?? NaN),
      lastTransactionDate: found?.lastTransactionDate ?? null, offBudget: found?.offBudget ?? null };
  };
  const rows = [...matched.map(item => ({ ...row(item, balanceOf(item.id)), ...mark(false) })),
    ...closed.map(item => ({ ...row(item, item), ...mark(true) }))];
  const reaisAccounts = matched.filter(item => accountCurrency(item.name) === 'BRL');
  const split = balances && reaisAccounts.every(item => Number.isFinite(balanceOf(item.id)?.balance))
    ? brlSplit(reaisAccounts, balanceOf) : null;
  const totals = split
    ? { assets: reais(split.assets), liabilities: reais(split.liabilities), net: reais(split.net) }
    : { assets: null, liabilities: null, net: null };
  return { total: rows.length, rows, balanceTotalBrl: totals.net, balancesAvailable: split !== null,
    totalsBrl: totals, usd: await usdTotals(matched, balanceOf, sources) };
}

module.exports = { contasComSaldo, readBalances, readPtax };
