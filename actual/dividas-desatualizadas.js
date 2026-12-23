'use strict';
// @ts-check
//
// Dívida desatualizada — conta `papel: emprestimo` que só anda por lançamento
// manual e ficou sem ele.
//
// Dívida sem Pluggy: o saldo devedor muda quando alguém lança a prestação a
// partir do extrato. Uma prestação não lançada fica fora do razão sem aviso, e o
// saldo entra no patrimônio. O `staleCheck` não cobria: olha só contas no
// orçamento e reclama com 5 dias, o que seria ruído para lançamento mensal.
//
// Regras:
// - só conta configurada (`contas[]`, por ID), aberta, cujo `account_sync_source`
//   não é `pluggyai` — conta sincronizada tem outro vigia (`balanceCheck`);
// - último lançamento = maior `date <= hoje` com `isParent = 0` e não apagado.
//   Lançamento futuro não prova que o razão está em dia;
// - conta com condições "sem correção" cadastradas (`condicoes-divida`) nunca muda de saldo
//   sozinha: não é marcada desatualizada;
// - mais de STALE_AFTER_DAYS sem lançamento, ou nenhum lançamento, é desatualizada.
//   35 = um ciclo mensal + vencimento em fim de semana + extrato que sai dias depois.

const dates = require('../lib/dates.js');
const { withDb } = require('./db.js');

const STALE_AFTER_DAYS = 35;

/**
 * @typedef {{id: string, rotulo: string, lastEntryDate: string|null, daysSince: number|null, stale: boolean}} DebtFreshness
 */

/** @param {number|null} n YYYYMMDD @returns {string|null} */
function _isoFromInt(n) {
  return n == null ? null : dates.isoDate(dates.parseAbDate(n));
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {Array<{id: string, rotulo: string, papel?: string}>} contas
 * @param {string} today YYYY-MM-DD
 * @param {Set<string>} [uncorrected] contas com condições "sem correção": nunca ficam desatualizadas
 * @returns {DebtFreshness[]}
 */
function readManualDebtFreshness(db, contas, today, uncorrected = new Set()) {
  const todayInt = Number(today.replace(/-/g, ''));
  const accountStmt = db.prepare(`
    SELECT id FROM accounts
    WHERE id = ? AND tombstone = 0 AND closed = 0
      AND COALESCE(account_sync_source, '') <> 'pluggyai'
  `);
  const lastStmt = db.prepare(`
    SELECT MAX(date) AS last FROM transactions
    WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0 AND date <= ?
  `);

  /** @type {DebtFreshness[]} */
  const result = [];
  for (const conta of contas || []) {
    if (conta.papel !== 'emprestimo' || !accountStmt.get(conta.id)) continue;
    const row = /** @type {{last: number|null}} */ (lastStmt.get(conta.id, todayInt));
    const lastEntryDate = _isoFromInt(row.last);
    const daysSince = lastEntryDate ? dates.daysBetween(lastEntryDate, today) : null;
    result.push({
      id: conta.id,
      rotulo: conta.rotulo,
      lastEntryDate,
      daysSince,
      stale: !uncorrected.has(conta.id) && (daysSince == null || daysSince > STALE_AFTER_DAYS),
    });
  }
  return result;
}

/**
 * @param {Array<{id: string, rotulo: string, papel?: string}>} contas
 * @param {string} [today] YYYY-MM-DD
 * @returns {DebtFreshness[]}
 */
function fetchManualDebtFreshness(contas, today = dates.isoDate()) {
  const { conditionsStore } = require('./condicoes-divida.js');
  const uncorrected = new Set(Object.entries(conditionsStore.read().contas)
    .filter(([, record]) => record.condicoes.tipo === 'sem-correcao').map(([id]) => id));
  return withDb(db => readManualDebtFreshness(db, contas, today, uncorrected));
}

module.exports = { readManualDebtFreshness, fetchManualDebtFreshness };
