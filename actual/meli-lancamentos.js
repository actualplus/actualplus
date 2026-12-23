// @ts-check
'use strict';
// Lançamentos do orçamento para a conciliação do Mercado Livre: lista débitos e grava só beneficiário e nota,
// pelo mesmo caminho do SDK que o restante do sistema usa (`updateTransaction` + `sync`).

const { isUSDAccount } = require('../lib/format-shared');
const { parsePayload, purchaseInstallmentOf } = require('../pluggy/payload.js');

const PAYEE_NAME = 'Mercado Livre';
const SPLIT_ERROR = 'MELI_SPLIT_UNSUPPORTED';
const CHANGED_REASON = 'lançamento mudou desde a proposta';

/** @param {string} value */
function payeeKey(value) { return value.trim().toLowerCase(); }

/** Lançamentos para a conciliação de uma fonte de compras: `payeeName` e `splitError` identificam a fonte
 * (padrão: Mercado Livre).
 * @param {{loadApi: () => Promise<any>, accounts: () => Array<{id: string, name?: string}>,
 * fetchTransactions: (accountId: string, from: string, to: string) => Promise<any[]>, isDryRun: () => boolean,
 * payeeName?: string, splitError?: string}} deps */
function createMeliLancamentos({ loadApi, accounts, fetchTransactions, isDryRun, payeeName = PAYEE_NAME, splitError = SPLIT_ERROR }) {
  return {
    /** Débitos reais nas contas em reais do orçamento (contas em dólar ficam de fora); transferência e lançamento dividido (pai ou filho) ficam de fora.
     * @param {string} from @param {string} to */
    async listDebits(from, to) {
      return listBySign({ loadApi, accounts, fetchTransactions }, from, to, -1);
    },

    /** Créditos reais nas contas em reais do orçamento (reembolsos); mesmas exclusões de `listDebits`.
     * @param {string} from @param {string} to */
    async listCredits(from, to) {
      return listBySign({ loadApi, accounts, fetchTransactions }, from, to, 1);
    },

    /** Beneficiário da fonte (reusa ou cria) e nota substituída pela descrição breve. Cada lançamento é relido antes:
     * transferência, valor/sinal ou conta diferentes do que a proposta guardou não são gravados (ficam em `skipped`).
     * @param {Array<{id: string, description: string, expectedAmount: number, accountId: string}>} items */
    async applyDescriptions(items) {
      const result = { applied: /** @type {string[]} */ ([]), skipped: /** @type {Array<{id: string, reason: string}>} */ ([]),
        dryRun: isDryRun() };
      if (result.dryRun || !items.length) return result;
      const api = await loadApi();
      const current = await readCurrent(api, items.map(item => item.id), splitError);
      let payeeId = findPayee(await api.getPayees(), payeeName);
      for (const item of items) {
        if (!matchesProposal(current.get(item.id), item)) {
          result.skipped.push({ id: item.id, reason: CHANGED_REASON });
          continue;
        }
        try {
          payeeId ||= await api.createPayee({ name: payeeName });
          await api.updateTransaction(item.id, { payee: payeeId, notes: item.description });
          result.applied.push(item.id);
        } catch { result.skipped.push({ id: item.id, reason: 'erro ao gravar' }); }
      }
      if (result.applied.length && typeof api.sync === 'function') {
        try { await api.sync(); }
        catch { return { ...result, syncPending: true }; }
      }
      return result;
    },
  };
}

/** Lançamentos reais com o sinal pedido (-1 débito, 1 crédito), nas contas em reais do orçamento.
 * @param {{loadApi: () => Promise<any>, accounts: () => Array<{id: string, name?: string}>,
 * fetchTransactions: (accountId: string, from: string, to: string) => Promise<any[]>}} deps
 * @param {string} from @param {string} to @param {-1 | 1} sign */
async function listBySign({ loadApi, accounts, fetchTransactions }, from, to, sign) {
  const api = await loadApi();
  const names = new Map((await api.getPayees()).map((/** @type {any} */ p) => [p.id, p.name || '']));
  const rows = [];
  for (const account of accounts()) {
    if (isUSDAccount(account.name ?? '')) continue;
    for (const txn of await fetchTransactions(account.id, from, to)) {
      if (!(sign < 0 ? txn.amount < 0 : txn.amount > 0) || txn.transfer_id || isSplit(txn)) continue;
      const text = [names.get(txn.payee ?? txn.payeeId), txn.imported_payee, txn.notes].filter(Boolean).join(' ');
      rows.push({ id: txn.id, accountId: account.id, accountName: account.name ?? '', date: txn.date, amount: txn.amount, text,
        ...bankInstallment(txn.raw_synced_data) });
    }
  }
  return rows;
}

/** Parcela e final do cartão que o banco informou no payload da importação; sem eles, nada é acrescentado.
 * @param {unknown} raw @returns {{installment?: {number: number, total: number}, card?: string}} */
function bankInstallment(raw) {
  const payload = parsePayload(raw);
  if (!payload) return {};
  const parsed = purchaseInstallmentOf(payload);
  const digits = String(payload['creditCardMetadata.cardNumber'] ?? payload.creditCardMetadata?.cardNumber ?? '').replace(/\D/g, '');
  return { ...(parsed?.number && parsed.total ? { installment: { number: parsed.number, total: parsed.total } } : {}),
    ...(digits.length >= 4 ? { card: digits.slice(-4) } : {}) };
}

/** Pai ou filho de divisão, nos dois modos de leitura (SDK: `is_parent`/`subtransactions`; banco: `is_child`/`parent_id`).
 * @param {any} txn */
function isSplit(txn) {
  return Boolean(txn.is_parent || txn.is_child || txn.parent_id || txn.subtransactions?.length);
}

/** Relê os lançamentos antes de qualquer escrita e recusa, com o código da fonte, pai ou filho de divisão (o patch
 * parcial corrompe o valor).
 * @param {any} api @param {string[]} ids @param {string} code
 * @returns {Promise<Map<string, {amount: number, account: string, transfer_id: string|null}>>} */
async function readCurrent(api, ids, code) {
  const { data } = await api.aqlQuery(api.q('transactions').filter({ id: { $oneof: ids } })
    .select(['id', 'amount', 'account', 'transfer_id', 'is_parent', 'is_child']));
  if (data.some((/** @type {any} */ row) => row.is_parent || row.is_child)) throw new Error(code);
  return new Map(data.map((/** @type {any} */ row) => [row.id, row]));
}

/** O lançamento relido ainda é o que a proposta guardou: mesmo valor e sinal, mesma conta (linha antiga, sem conta guardada, não confere), e não é transferência.
 * @param {any} row @param {{expectedAmount: number, accountId: string}} item */
function matchesProposal(row, item) {
  return Boolean(row) && !row.transfer_id && row.amount === item.expectedAmount
    && (!item.accountId || row.account === item.accountId);
}

/** @param {Array<{id: string, name?: string}>} payees @param {string} name */
function findPayee(payees, name) {
  const wanted = payeeKey(name);
  return payees.find(payee => payee.name && payeeKey(payee.name) === wanted)?.id ?? null;
}

/** Ligação de produção: SDK do orçamento e contas configuradas.
 * @param {{payeeName?: string, splitError?: string}} [source] */
function createDefaultLancamentos(source = {}) {
  const sdk = require('./sdk.js');
  const config = require('../config/config.js');
  return createMeliLancamentos({ loadApi: sdk.loadActualAPI, accounts: () => config.actualBudget.accounts,
    fetchTransactions: sdk.fetchTransactions, isDryRun: sdk.getDryRun, ...source });
}

module.exports = { createMeliLancamentos, createDefaultLancamentos };
