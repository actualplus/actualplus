'use strict';
// @ts-check
// account-inventory.js — classifica cada conta ABERTA do orçamento como
// configurada (já em contas[]) ou pendente de revisão, e deriva `kind` do
// cache de perfis financeiros que o P0 já coleta incondicionalmente para toda
// conta ligada à Pluggy (ver `listPluggyAccounts`, actual/balance-check.js —
// não filtra por contas[]). Nenhuma chamada de rede própria.

/**
 * @param {any} document documento de `financialProfileStore.read()`
 * @param {string} accountId
 * @returns {'bank'|'credit-card'|'unknown'}
 */
function _kindFromProfileDocument(document, accountId) {
  const stored = document?.accounts?.[accountId]?.profile;
  return stored?.kind === 'bank' || stored?.kind === 'credit-card' ? stored.kind : 'unknown';
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {any[]} [contasConfiguradas] `config.actualBudget.contas`
 * @param {any} [profileDocument] `financialProfileStore.read()`
 * @returns {InventoryAccount[]}
 */
function buildAccountInventory(db, contasConfiguradas = [], profileDocument = { accounts: {} }) {
  const linhas = db.prepare(`
    SELECT id, name, closed, account_sync_source AS syncSource, account_id AS pluggyAccountId
    FROM accounts WHERE tombstone = 0
  `).all();
  const byId = new Map(contasConfiguradas.filter(c => c && c.id).map(c => [c.id, c]));
  return linhas.map(row => {
    const pluggyLinked = row.syncSource === 'pluggyai' && !!row.pluggyAccountId;
    return {
      id: row.id,
      name: row.name,
      closed: !!row.closed,
      pluggyLinked,
      pluggyAccountId: pluggyLinked ? row.pluggyAccountId : null,
      configured: byId.get(row.id) || null,
      kind: pluggyLinked ? _kindFromProfileDocument(profileDocument, row.id) : 'unknown',
    };
  });
}

/** @param {InventoryAccount[]} inventory @returns {InventoryAccount[]} */
function pendingAccounts(inventory) {
  return inventory.filter(a => !a.closed && !a.configured);
}

/** @param {'bank'|'credit-card'|'unknown'} kind @returns {'cartao'|'corrente'} */
function suggestedPapel(kind) {
  return kind === 'credit-card' ? 'cartao' : 'corrente';
}

module.exports = { buildAccountInventory, pendingAccounts, suggestedPapel };
