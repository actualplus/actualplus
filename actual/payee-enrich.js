'use strict';
// @ts-check
// Camada 3 (LLM) do enriquecimento de favorecido: extrai candidatos —
// transações sem payee, com notes não-vazio, que não são ruído bancário
// (NON_MERCHANT_NOTES_PATTERNS) nem o padrão "PREFIXO*comerciante" que a regra
// determinística do Actual (Camada 1, ver tools/create-card-payee-rule.js) já
// resolve nativamente no import — evita candidato duplicado enquanto a regra
// ainda não rodou/sincronizou. Aplica sugestões aprovadas via SDK (resolvePayee +
// updateTransaction), sem gate de confiança — aprovação manual
// explícita do usuário, mesmo padrão de actual/sdk.js:setTransactionCategories.

const config = require('../config/config.js');
const { errMsg, suppressConsole, restoreConsole } = require('../lib/utils.js');
const dates  = require('../lib/dates.js');
const { withDb, SAFE_TXN, isNonMerchantNotes, _dateStrToInt } = require('./db.js');
const { loadActualAPI, getDryRun, getVerbose, resolvePayee, syncBudget } = require('./sdk.js');

// Prefixo colado ("DL*", "MP*", "MERCADOLIVRE*") que a Camada 1 (regra nativa
// do Actual) já resolve — não duplicar candidato aqui enquanto a regra roda.
const _ACQUIRER_PREFIX = /^[A-Za-z0-9.]+\*/;

/**
 * Transações sem favorecido do DIA CORRENTE, candidatas à sugestão via LLM:
 * `notes` preenchido, sem payee (`description`), sem categoria ainda (já
 * categorizada = já processada — não mexe), fora do padrão de ruído bancário
 * e fora do padrão de prefixo colado que a regra determinística já cobre.
 * Escopo deliberadamente restrito a hoje (mesmo horizonte de
 * `fetchTodayTransactions`/`extractUncategorized` no pipeline diário) — nunca
 * transações passadas, mesmo já sincronizadas há dias.
 * @param {Array<{id:string,name:string}>} [accounts]
 * @returns {Array<{id:string,account:string,date:string,amount:number,notes:string}>}
 */
function extractPayeeCandidates(accounts) {
  const todayInt = _dateStrToInt(dates.isoDate());
  const acctIds  = (accounts || config.actualBudget.accounts).map(a => a.id);
  if (acctIds.length === 0) return [];

  return withDb(db => {
    const placeholders = acctIds.map(() => '?').join(',');
    const rows = db.prepare(`
      SELECT t.id, t.amount, t.date, t.notes, a.name AS account
      FROM   transactions t
      JOIN   accounts a ON a.id = t.acct
      WHERE  ${SAFE_TXN}
        AND  t.acct IN (${placeholders})
        AND  t.date = ?
        AND  (t.description IS NULL OR t.description = '')
        AND  (t.category IS NULL OR t.category = '')
        AND  t.notes IS NOT NULL AND t.notes != ''
    `).all(...acctIds, todayInt);
    return rows
      .filter(r => !isNonMerchantNotes(r.notes) && !_ACQUIRER_PREFIX.test(r.notes))
      .map(r => ({
        id:      r.id,
        account: r.account,
        date:    dates.isoDate(dates.parseAbDate(r.date)),
        amount:  r.amount,
        notes:   r.notes,
      }));
  });
}

/**
 * Grava favorecidos já escolhidos/confirmados (revisão manual no frontend).
 * items = [{ id, payeeName }]. Resolve o destino pela mesma validação da edição individual
 * no SDK, depois updateTransaction(id, { payee }). Sem gate de confiança —
 * aprovação explícita do usuário, mesmo padrão de setTransactionCategories.
 * No-op de escrita em dry-run.
 * @param {Array<{id:string, payeeName:string}>} items
 * @returns {Promise<{applied:Array, skipped:Array, dryRun:boolean, syncPending:boolean}>}
 */
async function applyPayeeSuggestions(items) {
  const dryRun = getDryRun();
  const result = { applied: [], skipped: [], dryRun, syncPending: false };
  if (!Array.isArray(items) || items.length === 0) return result;

  const ab       = await loadActualAPI();
  const catalog = [...await ab.getPayees()];
  const verbose = getVerbose();
  let changed   = false;

  for (const item of items) {
    const name = String(item.payeeName || '').trim();
    if (!item.id || !name) { result.skipped.push({ ...item, reason: 'favorecido vazio' }); continue; }
    try {
      const { payeeId } = await resolvePayee({ payeeName: name }, ab, catalog);
      if (!dryRun) {
        suppressConsole(verbose);
        try { await ab.updateTransaction(item.id, { payee: payeeId }); }
        finally { restoreConsole(); }
        changed = true;
      }
      result.applied.push({ ...item, payeeId });
    } catch (e) {
      result.skipped.push({ ...item, reason: `erro ao gravar: ${errMsg(e)}` });
    }
  }

  if (changed && typeof ab.sync === 'function') result.syncPending = (await syncBudget()).syncPending;
  return result;
}

module.exports = { extractPayeeCandidates, applyPayeeSuggestions };
