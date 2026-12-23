'use strict';
// @ts-check
// Depósitos do holerite nas contas off-budget `fgts` e `previdencia`, dentro do app (página Holerite).
// O planejamento é puro (`actual/holerite-depositos.js`); aqui ficam a prévia e a gravação.
//
//   previsualizar: planeja a competência com o razão atual (SQLite do daemon). Não grava nada.
//   aplicar:       REPLANEJA no servidor (nunca confia no que o navegador viu) e grava só o que falta,
//                  pelo mesmo caminho do extrato da dívida (`daemon/divida-extrato.js`): processo filho
//                  com pasta de dados própria, gate do SDK segurado do começo ao fim e recusa (409)
//                  com o ciclo de sincronização rodando; depois relê o orçamento do servidor.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const core = require('../actual/holerite-depositos.js');
const { payslipStore } = require('../actual/holerite.js');
const { createWorkerRunner, reloadBudget, fail } = require('./divida-extrato.js');
const { tryAcquireSdk } = require('./sdk-gate.js');

const WORKER_FILE = path.join(__dirname, '..', 'actual', 'holerite-depositos-worker.js');
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Razão da conta pelo SQLite do daemon: data, valor e marca (`financial_id`) de cada lançamento.
 * @param {string} accountId @returns {core.LedgerRow[]} */
function ledgerFromSqlite(accountId) {
  const { withDb } = require('../actual/db.js');
  return withDb(db => db.prepare(`
    SELECT date, amount, financial_id AS importedId, notes FROM transactions
    WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0`).all(accountId)
    .map((/** @type {any} */ r) => ({ date: dates.isoDate(dates.parseAbDate(r.date)), amount: r.amount, importedId: r.importedId, notes: r.notes })));
}

/** @param {any} [overrides] */
function createHoleriteDepositos(overrides = {}) {
  const deps = {
    contas: () => config.actualBudget.contas || [],
    store: payslipStore,
    ledgerOf: ledgerFromSqlite,
    isTickInProgress: () => require('./daemon.js')._tickInProgress(),
    runWorker: createWorkerRunner({ workerFile: WORKER_FILE }),
    reload: reloadBudget,
    dataChanged: () => require('./http.js').dataChanged(),
    ...overrides,
  };

  /** @param {string} month @param {Record<string, string>} links */
  function planOf(month, links) {
    return core.planDeposits({ doc: deps.store.read(), month, contas: deps.contas(), links, ledgerOf: deps.ledgerOf });
  }
  /** @param {any} links */
  const cleanLinks = links => Object.fromEntries(Object.entries(links && typeof links === 'object' ? links : {})
    .filter(([codigo, id]) => typeof id === 'string' && id && typeof codigo === 'string'));

  /** @param {string} month @param {Record<string, string>} [links] */
  async function preview(month, links = {}) {
    if (!MONTH_RE.test(month)) return fail(400, 'badMonth');
    const plan = planOf(month, cleanLinks(links));
    const todo = plan.items.filter(i => i.action !== 'skip');
    return { status: 200, body: { ok: true, plan, canApply: todo.length > 0 && plan.pending.length === 0 } };
  }

  /** @param {string} month @param {Record<string, string>} [links] */
  async function apply(month, links = {}) {
    if (!MONTH_RE.test(month)) return fail(400, 'badMonth');
    const chosen = cleanLinks(links);
    const plan = planOf(month, chosen);
    if (plan.pending.length) return fail(422, 'needsAccount', { codes: plan.pending.map(p => p.codigo) });
    const todo = plan.items.filter(i => i.action !== 'skip');
    if (!todo.length) return { status: 200, body: { ok: true, written: 0 } };
    if (deps.isTickInProgress()) return fail(409, 'syncBusy');
    const release = tryAcquireSdk();
    if (!release) return fail(409, 'syncBusy');
    let dataDir;
    try { dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'holerite-depositos-')); }
    catch (e) { release(); return fail(500, 'applyFailed', { detail: /** @type {Error} */ (e).message }); }
    try {
      let result;
      try {
        result = await deps.runWorker({ dataDir, items: todo.map(i => ({ accountId: i.accountId, date: i.date, amount: i.delta,
          notes: i.notes, txImportedId: i.txImportedId })) });
      } catch (e) {
        // timeout ou morte do worker: o lançamento pode ter chegado ao servidor
        await Promise.resolve(deps.reload()).catch(() => {});
        return fail(500, 'applyFailed', { detail: /** @type {Error} */ (e).message });
      }
      if (!result.ok) {
        if (result.written) await Promise.resolve(deps.reload()).catch(() => {});
        return fail(500, 'applyFailed', { detail: result.message });
      }
      // o vínculo rubrica → conta só é salvo depois de gravar; o lançamento já está no servidor
      const toSave = Object.fromEntries(Object.entries(chosen).filter(([codigo, id]) =>
        plan.items.some(i => i.codigo === codigo) && plan.pensions.some(c => c.id === id)));
      if (Object.keys(toSave).length) deps.store.saveLinks(toSave);
      let reloadPending = false;
      try { await deps.reload(); } catch { reloadPending = true; }
      return { status: 200, body: { ok: true, written: result.written ?? todo.length, ...(reloadPending ? { reloadPending } : {}) } };
    } finally {
      try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* pasta temporária */ }
      release();
      Promise.resolve(deps.dataChanged()).catch(() => {});
    }
  }

  return { preview, apply };
}

module.exports = { createHoleriteDepositos, ledgerFromSqlite };
