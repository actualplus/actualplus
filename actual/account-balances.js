'use strict';
// @ts-check
// Saldo compensado × pendente e data do último lançamento por conta. O relatório da
// tela Contas (`fetchAccountsReport`) não carrega esse corte; aqui a leitura é só a
// coluna `cleared` do mesmo livro, no mesmo corte de saldo da tela: conta dentro do
// orçamento até amanhã (exclusivo), conta fora do orçamento até o fim do mês.

const { withDb } = require('./db.js');
const dates = require('../lib/dates.js');
const { todayISO } = require('../lib/format-shared.js');

/**
 * Saldos do razão no corte da tela Contas, base do histórico de saldo.
 * Saldo nulo indica ausência de lançamentos no corte. O razão completo inclui parcelas futuras.
 * @param {any} db @param {number} balanceCut AAAAMMDD exclusivo
 * @param {number} [endDate] corte das contas off-budget, exclusivo
 * @param {boolean} [includeClosed]
 * @returns {{id: string, name: string, offbudget: number, balance: number|null, ledgerBalance: number}[]}
 */
function readLedgerAccountBalances(db, balanceCut, endDate = balanceCut, includeClosed = false) {
  return db.prepare(`
    SELECT a.id, a.name, a.offbudget,
           (SELECT SUM(t.amount) FROM transactions t
             WHERE t.acct = a.id AND t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
               AND t.date < CASE WHEN a.offbudget = 0 THEN ? ELSE ? END) AS balance,
           COALESCE((SELECT SUM(t.amount) FROM transactions t
             WHERE t.acct = a.id AND t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)), 0) AS ledgerBalance
    FROM accounts a
    WHERE a.tombstone = 0 AND (? OR a.closed = 0)
    ORDER BY a.sort_order
  `).all(balanceCut, endDate, Number(includeClosed));
}

/** @param {any} handle @param {number} cutoff AAAAMMDD exclusivo */
function aggregate(handle, cutoff) {
  return handle.prepare(`
    SELECT acct AS id,
           COALESCE(SUM(CASE WHEN cleared = 1 THEN amount ELSE 0 END), 0) AS clearedBalance,
           COALESCE(SUM(CASE WHEN cleared IS NULL OR cleared = 0 THEN amount ELSE 0 END), 0) AS unclearedBalance
    FROM transactions
    WHERE tombstone = 0 AND (isParent IS NULL OR isParent = 0) AND date < ?
    GROUP BY acct
  `).all(cutoff);
}

/** @param {any} handle @returns {Map<string, string>} */
function lastDates(handle) {
  const rows = handle.prepare(`
    SELECT acct AS id, MAX(date) AS lastDate
    FROM transactions
    WHERE tombstone = 0 AND (isParent IS NULL OR isParent = 0)
    GROUP BY acct
  `).all();
  return new Map(rows.map((/** @type {any} */ row) => [row.id, dates.isoDate(dates.parseAbDate(row.lastDate))]));
}

/**
 * Detalhes do livro por conta. Lançamento compensado é `cleared`; pendente é o resto
 * (inclusive `cleared` nulo). `lastTransactionDate` é o último lançamento da conta no
 * livro inteiro, não só no corte. O corte acompanha o saldo da tela: conta fora do
 * orçamento soma o mês inteiro; a de dentro, só até hoje.
 * @param {{ today?: string, offBudgetIds?: Set<string> }} [options] `today` em `YYYY-MM-DD`
 * @param {any} [db] banco já aberto (testes)
 * @returns {Map<string, {clearedBalance: number, unclearedBalance: number, lastTransactionDate: string|null}>}
 */
function fetchAccountFlowDetails({ today = todayISO(), offBudgetIds = new Set() } = {}, db) {
  const day = dates.parseIso(today);
  const dayCutoff = dates.abDateInt(dates.parseIso(dates.addDays(today, 1)));
  const monthEndCutoff = dates.abDateInt(new Date(day.getFullYear(), day.getMonth() + 1, 1));
  const read = (/** @type {any} */ handle) => {
    /** @type {Map<string, {clearedBalance: number, unclearedBalance: number, lastTransactionDate: string|null}>} */
    const details = new Map();
    const add = (/** @type {any} */ row, lastById) => details.set(row.id, {
      clearedBalance: row.clearedBalance, unclearedBalance: row.unclearedBalance,
      lastTransactionDate: lastById.get(row.id) ?? null,
    });
    const lastById = lastDates(handle);
    for (const row of aggregate(handle, dayCutoff)) add(row, lastById);
    if (offBudgetIds.size) {
      for (const id of offBudgetIds) details.delete(id);
      for (const row of aggregate(handle, monthEndCutoff)) if (offBudgetIds.has(row.id)) add(row, lastById);
    }
    // Conta sem lançamento no corte ainda pode ter lançamento futuro no livro.
    for (const [id, lastDate] of lastById) {
      if (!details.has(id)) details.set(id, { clearedBalance: 0, unclearedBalance: 0, lastTransactionDate: lastDate });
    }
    return details;
  };
  return db ? read(db) : withDb(read);
}

/**
 * Contas encerradas com o saldo do livro, no mesmo corte de `fetchAccountFlowDetails`.
 * A tela Contas não as traz; conta sem lançamento tem saldo 0.
 * @param {{ today?: string }} [options] `today` em `YYYY-MM-DD`
 * @param {any} [db] banco já aberto (testes)
 */
function fetchClosedAccounts({ today = todayISO() } = {}, db) {
  const read = (/** @type {any} */ handle) => {
    const accounts = handle.prepare(`SELECT id, name, offbudget FROM accounts
      WHERE tombstone = 0 AND closed = 1 ORDER BY name, id`).all();
    const offBudgetIds = new Set(accounts.filter((/** @type {any} */ row) => row.offbudget)
      .map((/** @type {any} */ row) => row.id));
    const details = fetchAccountFlowDetails({ today, offBudgetIds }, handle);
    return accounts.map((/** @type {any} */ account) => {
      const found = details.get(account.id);
      const clearedBalance = found?.clearedBalance ?? 0;
      const unclearedBalance = found?.unclearedBalance ?? 0;
      return { id: account.id, name: account.name, offBudget: !!account.offbudget,
        balance: clearedBalance + unclearedBalance, clearedBalance, unclearedBalance,
        lastTransactionDate: found?.lastTransactionDate ?? null };
    });
  };
  return db ? read(db) : withDb(read);
}

module.exports = { readLedgerAccountBalances, fetchAccountFlowDetails, fetchClosedAccounts };
