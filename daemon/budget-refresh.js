'use strict';
// Ação única "Dados do orçamento" da topbar: bank sync do Actual Budget nas
// contas Pluggy vinculadas, gravação no servidor e só então o download
// protegido da cópia atualizada. Não pede coleta ao banco.

/**
 * @typedef {{id: string, name: string}} LinkedAccount
 * @typedef {object} RefreshDeps
 * @property {() => LinkedAccount[]} listPluggyAccounts contas ligadas à Pluggy no orçamento
 * @property {(id: string) => Promise<{failed: any[], newTransactions?: any[]}>} syncAccount bank sync de uma conta por id
 * @property {(newTransactions: any[]) => void} recordImport auditoria da importação (já existente no caminho manual)
 * @property {() => Promise<{syncPending: boolean}>} syncToServer grava as alterações locais no servidor
 * @property {() => Promise<unknown>} redownload download protegido (staging, validação, promoção)
 */

/**
 * @param {RefreshDeps} deps
 * @returns {Promise<{status: 'ok'|'partial'|'syncPending', imported: boolean,
 *   downloaded: boolean, failedAccounts: LinkedAccount[], importedCount: number}>}
 */
async function refreshBudgetData(deps) {
  const accounts = deps.listPluggyAccounts();
  if (accounts.length === 0) {
    await deps.redownload();
    return { status: 'ok', imported: false, downloaded: true, failedAccounts: [], importedCount: 0 };
  }

  /** @type {LinkedAccount[]} */
  const failedAccounts = [];
  /** @type {any[]} */
  const newTransactions = [];
  for (const account of accounts) {
    try {
      const { failed, newTransactions: imported = [] } = await deps.syncAccount(account.id);
      newTransactions.push(...imported);
      if (failed.length > 0) failedAccounts.push({ id: account.id, name: account.name });
    } catch {
      failedAccounts.push({ id: account.id, name: account.name });
    }
  }

  // Auditoria uma única vez, das transações realmente importadas (inclusive em êxito parcial),
  // antes de gravar/baixar: o que entrou no orçamento local fica registrado mesmo se o resto falhar.
  if (newTransactions.length > 0) deps.recordImport(newTransactions);

  const { syncPending } = await deps.syncToServer();
  if (syncPending) return { status: 'syncPending', imported: true, downloaded: false, failedAccounts,
    importedCount: newTransactions.length };

  try {
    await deps.redownload();
  } catch (e) {
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { imported: true });
  }
  return {
    status: failedAccounts.length > 0 ? 'partial' : 'ok',
    imported: true, downloaded: true, failedAccounts, importedCount: newTransactions.length,
  };
}

module.exports = { refreshBudgetData };
