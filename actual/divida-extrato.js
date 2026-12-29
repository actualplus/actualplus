'use strict';
// @ts-check
/**
 * divida-extrato.js — planejar e aplicar o extrato de uma dívida (`papel: emprestimo`).
 *
 * Um extrato é o JSON de `actual/contratos-divida.js` (exemplos em
 * `tests/fixtures/contratos/`). Dois caminhos de entrada usam este módulo, e os dois
 * passam pelo mesmo portão — `validateReceivedStatement`/`validateAccountRecord`; nenhum número
 * gravado vem de outra fonte que não o extrato validado:
 *
 *   1. SCRIPT (`scripts/divida-extrato.js`): o agente transcreve o PDF para JSON e roda
 *      o script no servidor (dry-run, `--apply`, `--anterior`).
 *   2. APP (cartão da dívida, `daemon/divida-extrato.js`): o usuário envia o PDF, o LLM
 *      configurado extrai o JSON (`integrations/llm/extract-statement.js`), o app mostra
 *      a pré-visualização (o mesmo resumo do dry-run) e só grava com a confirmação. O
 *      LLM nunca decide o número gravado: o JSON extraído é revalidado aqui.
 *
 * Passos: validar e fundir com o contrato registrado (campo a campo, `null` não apaga) →
 * calcular o lançamento que leva o razão ao saldo após a última prestação paga →
 * (aplicar) lançar pelo SDK, sincronizar, conferir o saldo e SÓ ENTÃO gravar o contrato.
 *
 * **Aplicar nunca usa a pasta de dados do daemon.** O SDK apaga a pasta de dados quando
 * detecta dessincronia (`clearBudgetCache`); quem aplica roda com `AB_DATA_DIR` próprio
 * (`assertOwnDataDir`). O script cria a sua; o daemon aplica num processo filho
 * (`actual/divida-extrato-worker.js`) com pasta temporária que ele mesmo apaga.
 */

const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const path = require('node:path');
const { withDb } = require('./db.js');
const { formatAmount } = require('../lib/utils.js');
const {
  validateReceivedStatement, validateAccountRecord, mergeContract, mergePrevious, planLedgerAdjustment,
  isOlderStatement, latestPaidInstallment, discardedProjections,
  debtContractsStore,
} = require('./contratos-divida.js');

/** Erro de extrato com código estável para o chamador (script imprime a mensagem; o app
 * traduz o código). `errors`: linhas do validador; `found`/`expected`: números de contrato. */
class StatementError extends Error {
  /** @type {string[]|undefined} */ errors;
  /** @type {string|undefined} */ found;
  /** @type {string|undefined} */ expected;
  /** @type {{code: string, date: string}|undefined} */ issue;

  /** @param {'invalid'|'otherContract'|'notClosing'|'blocked'|'ledgerMismatch'} code @param {string} message
   * @param {{errors?: string[], found?: string, expected?: string, issue?: {code: string, date: string}}} [extra] */
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

/** Valida o JSON recebido; lança `invalid` com as linhas do validador.
 * @param {any} doc @param {boolean} [previous] */
function checkStatement(doc, previous = false) {
  const { errors, issue } = validateReceivedStatement(doc, previous);
  if (errors.length) throw new StatementError('invalid', `extrato inválido:\n    ${errors.join('\n    ')}`, { errors, issue });
  return doc;
}

/** Funde o extrato ao contrato gravado e recusa o que não fecha — antes de qualquer escrita.
 * @param {{contaId: string, incoming: any, previous?: boolean, store?: typeof debtContractsStore}} input */
function mergeWithStored({ contaId, incoming, previous = false, store = debtContractsStore }) {
  const stored = store.read().contas[contaId];
  if (!previous && stored && stored.contrato.numero !== incoming.contrato.numero) {
    throw new StatementError('otherContract',
      `contrato ${incoming.contrato.numero} ≠ registrado ${stored.contrato.numero}; contrato encerrado vai com --anterior`,
      { found: incoming.contrato.numero, expected: stored.contrato.numero });
  }
  const contract = { contrato: incoming.contrato, prestacoes: incoming.prestacoes };
  const historical = !previous && isOlderStatement(stored, contract);
  if (!previous && stored && !historical) checkStoredBalance(stored, incoming);
  const merged = (previous ? mergePrevious : mergeContract)(stored, contract);
  const errors = validateAccountRecord(merged);
  if (errors.length) {
    throw new StatementError('notClosing', `extrato não fecha com o anterior:\n    ${errors.join('\n    ')}`, { errors });
  }
  const discarded = historical ? discardedProjections(stored, contract) : [];
  return { merged, balanceSource: historical ? stored : contract, discarded };
}

/** @param {import('./contratos-divida.js').DebtContract} stored
 * @param {any} incoming */
function checkStoredBalance(stored, incoming) {
  const recorded = latestPaidInstallment(stored);
  if (!recorded) return;
  const paid = latestPaidInstallment(incoming);
  if (paid && paid.vencimento >= recorded.vencimento) return;
  const date = recorded.vencimento;
  throw new StatementError('invalid', `o extrato não atualiza o saldo da prestação já registrada de ${date}`, {
    issue: { code: 'staleBalance', date },
  });
}

/** Razão pelo SQLite do daemon: soma até a data e quantos lançamentos há depois.
 * @param {string} accountId @param {string} date */
function ledgerFromSqlite(accountId, date) {
  const dateInt = Number(date.replace(/-/g, ''));
  return withDb(db => {
    const row = db.prepare(`
      SELECT COALESCE(SUM(CASE WHEN date <= ? THEN amount END), 0) AS atDate,
             COUNT(CASE WHEN date > ? THEN 1 END) AS after
      FROM transactions
      WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0`).get(dateInt, dateInt, accountId);
    return { ledgerAtDate: row.atDate, entriesAfter: row.after };
  });
}

/** Razão pelo SDK (fonte que vale para gravar).
 * @param {any} api @param {string} accountId @param {string} date */
async function ledgerFromSdk(api, accountId, date) {
  const sum = list => list.reduce((s, t) => s + (t.subtransactions?.length
    ? t.subtransactions.reduce((x, c) => x + c.amount, 0) : t.amount), 0);
  const upTo = await api.getTransactions(accountId, '1900-01-01', date);
  const after = await api.getTransactions(accountId, dates.addDays(date, 1), '9999-12-31');
  return { ledgerAtDate: sum(upTo), entriesAfter: after.length };
}

/** Valida, funde e planeja sem gravar nada. `readLedger(date)` devolve o razão (SQLite
 * no dry-run e na pré-visualização). Com `previous`, só o registro muda (`plan: null`).
 * @param {{contaId: string, incoming: any, previous?: boolean, store?: typeof debtContractsStore,
 *   readLedger: (date: string) => {ledgerAtDate: number, entriesAfter: number}}} input */
function previewStatement({ contaId, incoming, previous = false, store = debtContractsStore, readLedger }) {
  checkStatement(incoming, previous);
  const { merged, balanceSource, discarded } = mergeWithStored({ contaId, incoming, previous, store });
  if (previous) return { merged, plan: null, discarded };
  const probe = planLedgerAdjustment(balanceSource, { ledgerAtDate: 0, entriesAfter: 0 });
  const plan = probe.date ? planLedgerAdjustment(balanceSource, readLedger(probe.date)) : probe;
  return { merged, plan, discarded };
}

/** Aplica: lança pelo SDK, sincroniza, confere o saldo e só então grava o contrato.
 * `onPlan` roda antes de qualquer escrita (o script imprime o plano ali).
 * @param {{contaId: string, incoming: any, api: any, store?: typeof debtContractsStore,
 *   onPlan?: (merged: any, plan: any, discarded: string[]) => void}} input
 * @returns {Promise<{merged: any, plan: any, discarded: string[], ledgerAfter: number|null}>} */
async function applyStatement({ contaId, incoming, api, store = debtContractsStore, onPlan }) {
  checkStatement(incoming);
  const { merged, balanceSource, discarded } = mergeWithStored({ contaId, incoming, store });
  const probe = planLedgerAdjustment(balanceSource, { ledgerAtDate: 0, entriesAfter: 0 });
  const plan = probe.date
    ? planLedgerAdjustment(balanceSource, await ledgerFromSdk(api, contaId, probe.date))
    : probe;
  if (onPlan) onPlan(merged, plan, discarded);
  if (plan.action === 'blocked') {
    throw new StatementError('blocked', `o razão tem lançamento depois de ${plan.date} — lance à mão ou use um extrato mais novo`);
  }
  let ledgerAfter = null;
  if (plan.action === 'post') {
    await api.addTransactions(contaId, [{ date: plan.date, amount: plan.amount, notes: plan.notes }]);
    try {
      await api.sync();
      const check = await ledgerFromSdk(api, contaId, /** @type {string} */ (plan.date));
      if (check.ledgerAtDate !== plan.target) {
        throw new StatementError('ledgerMismatch',
          `razão ficou em ${formatAmount(check.ledgerAtDate)}, esperado ${formatAmount(plan.target)} — contrato NÃO gravado`);
      }
      ledgerAfter = check.ledgerAtDate;
      store.upsert(contaId, incoming);
    } catch (e) {
      // O lançamento já foi pedido ao servidor: quem chama precisa saber para reler o orçamento.
      /** @type {any} */ (e).written = true;
      throw e;
    }
    return { merged, plan, discarded, ledgerAfter };
  }
  store.upsert(contaId, incoming);
  return { merged, plan, discarded, ledgerAfter };
}

/** O SDK apaga a pasta de dados em dessincronia: aplicar nela destruiria o cache do daemon.
 * @param {{CACHE_DIR: string, actualBudget: {dataDir: string}}} cfg */
function assertOwnDataDir(cfg = config) {
  const daemonDir = path.join(cfg.CACHE_DIR, 'actual-budget');
  if (path.resolve(cfg.actualBudget.dataDir) === path.resolve(daemonDir)) {
    throw new Error('AB_DATA_DIR aponta para a pasta do daemon — omita a variável e o script usa uma pasta própria');
  }
}

/** @param {any} merged */
function previousLines(merged) {
  return (merged.anteriores ?? []).map(c => `  Anteriores : ${c.contrato.numero} (${c.prestacoes.length} prestações)`);
}

/** Linhas do resumo (dry-run/--apply) do script.
 * @param {{rotulo: string, id: string}} conta @param {any} merged @param {any} plan
 * @param {{apply: boolean, source: string, discarded?: string[]}} opts @returns {string[]} */
function planLines(conta, merged, plan, { apply, source, discarded = [] }) {
  const c = merged.contrato;
  const lines = [
    '',
    `  ${apply ? 'APLICAR' : 'DRY-RUN (nada será gravado)'} · razão lido do ${source}`,
    '',
    `  Conta      : ${conta.rotulo} (${conta.id})`,
    `  Contrato   : ${c.instituicao} ${c.numero} · ${c.amortizacao ?? '—'} · ${c.indexador ?? '—'}`
      + ` · ${c.desconto === 'folha' ? 'descontado do salário' : 'desconto em conta'} · extrato de ${c.extratoEm}`,
    `  Prestações : ${merged.prestacoes.length} registradas`
      + ` (${merged.prestacoes.filter(p => p.pagamento).length} pagas)`,
    ...previousLines(merged),
    ...(discarded.length ? [`  Projeção descartada : ${discarded.join(', ')} (contradiz o registro)`] : []),
  ];
  if (plan.action === 'no-target') return [...lines, '  Razão      : extrato sem prestação paga com saldo — nada a lançar'];
  lines.push(`  Alvo       : ${formatAmount(plan.target)} em ${plan.date}`);
  lines.push(`  Razão      : ${formatAmount(plan.target - plan.amount)} até ${plan.date}`);
  if (plan.action === 'post') lines.push(`  Lançamento : ${formatAmount(plan.amount)} em ${plan.date} — "${plan.notes}"`);
  if (plan.action === 'none') lines.push('  Lançamento : nenhum, o razão já bate com o extrato');
  return lines;
}

/** Linhas do `--anterior`. @param {{rotulo: string, id: string}} conta @param {any} merged
 * @param {any} incoming @param {boolean} apply */
function previousStatementLines(conta, merged, incoming, apply) {
  const c = incoming.contrato;
  return [
    '',
    `  CONTRATO ANTERIOR · ${apply ? 'APLICAR' : 'DRY-RUN (nada será gravado)'}`,
    '',
    `  Conta      : ${conta.rotulo} (${conta.id}) · atual ${merged.contrato.numero}`,
    `  Contrato   : ${c.instituicao} ${c.numero} · extrato de ${c.extratoEm}`,
    `  Prestações : ${incoming.prestacoes.length} no extrato`
      + ` (${incoming.prestacoes.filter(p => p.pagamento).length} pagas)`,
    ...previousLines(merged),
    '  Razão      : não muda — o lançamento segue o contrato atual',
  ];
}

/** Resumo para o app (JSON): o que o dry-run mostra, em campos.
 * @param {any} merged @param {any} plan @param {string[]} [discarded] */
function summarizePlan(merged, plan, discarded = []) {
  const c = merged.contrato;
  return {
    contract: { institution: c.instituicao, number: c.numero, statementDate: c.extratoEm },
    installments: { total: merged.prestacoes.length, paid: merged.prestacoes.filter(p => p.pagamento).length },
    action: plan.action,
    date: plan.date,
    target: plan.target,
    ledger: plan.target === null ? null : plan.target - plan.amount,
    amount: plan.amount,
    notes: plan.notes,
    ...(discarded.length ? { discarded } : {}),
  };
}

module.exports = {
  StatementError, checkStatement, mergeWithStored, previewStatement, applyStatement,
  ledgerFromSqlite, ledgerFromSdk, assertOwnDataDir, planLines, previousStatementLines, summarizePlan,
};
