'use strict';
// @ts-check
//
// Lança a correção (juros + índice) de empréstimo sem extrato no razão da dívida, uma por
// período (data-base), no tick do daemon. Idempotente por duas camadas:
//
// - o último período lançado fica em `condicoes-divida`: lançamento apagado pelo usuário NÃO
//   é recriado;
// - o lançamento leva `imported_id` próprio; se o processo caiu entre gravar no orçamento e
//   gravar o controle, o próximo tick acha o lançamento e só avança o controle.
//
// Índice não divulgado ⇒ o período espera e sai depois, com a DATA da data-base.

const dates = require('../lib/dates.js');
const { correctPeriod } = require('./correcao-divida.js');
const { pendingPeriods, segmentsOf, markPosted, isEligible } = require('./condicoes-divida.js');

const CATEGORY_NAME = 'juros e encargos de crédito';
const IMPORTED_PREFIX = 'correcao';

/** Nome sem emoji, pontuação inicial e caixa. @param {string} name */
function _plain(name) {
  return name.replace(/^[^\p{L}\p{N}]+/u, '').trim().toLowerCase();
}

/** @param {{id: string, name: string}[]} categories @returns {string|null} */
function findCategoryId(categories) {
  return categories.find(c => _plain(c.name) === CATEGORY_NAME)?.id ?? null;
}

/** @param {string} accountId @param {string} base */
const importedId = (accountId, base) => `${IMPORTED_PREFIX}:${accountId}:${base}`;

/** Valor da transação (pai soma as partes). @param {any} t */
const _amount = t => (t.subtransactions?.length ? t.subtransactions.reduce((s, c) => s + c.amount, 0) : t.amount);

/** Razão pelo SDK: saldo até `from` (inclusive) e movimentos em (from, to].
 * @param {any} api @param {string} accountId @param {string} from @param {string} to */
async function readLedger(api, accountId, from, to) {
  const upTo = await api.getTransactions(accountId, '1900-01-01', from);
  const within = await api.getTransactions(accountId, dates.addDays(from, 1), to);
  return {
    opening: upTo.reduce((sum, t) => sum + _amount(t), 0),
    movements: within.map((/** @type {any} */ t) => ({ date: t.date, amount: _amount(t) })),
    existing: within.some((/** @type {any} */ t) => t.imported_id === importedId(accountId, to)),
  };
}

/** @param {any} api @param {string} name @returns {Promise<string>} */
async function payeeId(api, name) {
  const found = (await api.getPayees()).find((/** @type {any} */ p) => p.name === name && !p.transfer_acct);
  return found ? found.id : api.createPayee({ name });
}

/**
 * @typedef {{accountId: string, name: string, amount: number, from: string, to: string,
 *   owed: number, terms: any, index: {key: string, value: number}|null}} Posting
 * @typedef {{posted: Posting[], waiting: Array<{accountId: string, to: string, missing: string}>,
 *   warnings: string[]}} RunResult
 */

/** Um período de uma conta: calcula e, se há valor, lança. Devolve `null` se o índice não saiu.
 * @param {any} ctx @param {any} account @param {{from: string, to: string, nominal: any}} period */
async function _settlePeriod(ctx, account, period) {
  const { api, record, indicesFor, dryRun, categoryId, payee, note, today } = ctx;
  const ledger = await readLedger(api, account.id, period.from, period.to);
  const keys = segmentsOf(record).map(s => s.condicoes.indice?.chave).filter(Boolean);
  const result = correctPeriod({
    segments: segmentsOf(record), openingBalance: ledger.opening, movements: ledger.movements,
    period, nominal: period.nominal, today,
    indices: await indicesFor(keys, period),
  });
  if (result.status === 'pending') return { pending: result.missing };
  const posting = { accountId: account.id, name: account.rotulo, amount: result.amount, from: period.from,
    to: period.to, owed: result.owed, terms: result.terms, index: result.index };
  if (dryRun) return { posting, written: false };
  if (result.amount !== 0 && !ledger.existing) {
    await api.addTransactions(account.id, [{
      date: period.to, amount: -result.amount, payee: await payee(), category: categoryId,
      notes: note(posting), imported_id: importedId(account.id, period.to),
    }]);
    await api.sync();
  }
  return { posting: result.amount !== 0 && !ledger.existing ? posting : null, written: true };
}

/**
 * @param {{today: string, dryRun?: boolean, contas: any[], contractsDoc: any, loanLinked: (conta: any) => boolean,
 *   store: {read: () => any, update: (change: (doc: any) => any) => any}, api: any,
 *   indicesFor: (keys: string[], period: {from: string, to: string}) => Promise<any>,
 *   note: (posting: Posting) => string, refresh?: () => Promise<unknown>}} input
 * `refresh` recarrega o orçamento antes do primeiro saldo lido (o lançamento é definitivo);
 * se falhar, nada é lançado neste tick e o aviso fica no resultado.
 * @returns {Promise<RunResult>}
 */
async function runCorrections(input) {
  const { today, dryRun = false, contas, contractsDoc, loanLinked, store, api, note, indicesFor, refresh } = input;
  let refreshed = !refresh;
  /** @type {RunResult} */
  const result = { posted: [], waiting: [], warnings: [] };
  const doc = store.read();
  /** @type {string|null|undefined} */
  let categoryId;
  for (const [accountId, original] of Object.entries(doc.contas)) {
    const account = contas.find(c => c.id === accountId);
    if (!isEligible({ conta: account, contract: contractsDoc.contas[accountId], loanLinked: !!account && loanLinked(account) })) continue;
    let record = original;
    const due = pendingPeriods(record, today);
    if (due.length === 0) continue;
    if (!refreshed) {
      try { await refresh?.(); refreshed = true; }
      catch (e) {
        result.warnings.push(`orçamento não recarregado, correção adiada: ${e instanceof Error ? e.message : String(e)}`);
        return result;
      }
    }
    categoryId ??= findCategoryId(await api.getCategories());
    if (!categoryId) {
      result.warnings.push(`categoria "💸 Juros e encargos de crédito" não encontrada; correção de ${account.rotulo} não lançada`);
      continue;
    }
    for (const period of due) {
      const step = await _settlePeriod({ api, record, today, indicesFor, dryRun, categoryId, note,
        payee: () => payeeId(api, account.rotulo) }, account, period);
      if ('pending' in step) { result.waiting.push({ accountId, to: period.to, missing: step.pending }); break; }
      if (step.posting) result.posted.push(step.posting);
      if (!step.written) break;
      record = store.update((/** @type {any} */ current) => ({
        ...current,
        contas: { ...current.contas, [accountId]: markPosted(current.contas[accountId], period.to) },
      })).contas[accountId];
    }
  }
  return result;
}

module.exports = { runCorrections, findCategoryId, importedId, readLedger, IMPORTED_PREFIX };
