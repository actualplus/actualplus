'use strict';
// @ts-check
// Atualizar a conta off-budget `papel: fgts` pelo extrato do FGTS em PDF (cartão da conta
// FGTS, na página Contas). O desenho é o do extrato da dívida (`daemon/divida-extrato.js`):
//
//   previsualizar: PDF → LLM (`integrations/llm/extract-statement.js`) → JSON → validador →
//                  plano (abertura, linhas, depósitos do holerite, saques, pendências). Não grava.
//   recalcular:    recebe o JSON já lido e as escolhas do usuário (abertura, saldo do app,
//                  transferências) e replaneja sem chamar o LLM.
//   aplicar:       recebe o identificador da prévia e usa o documento e as escolhas guardadas.
//                  O daemon e o processo filho conferem o plano antes de gravar.
//
// Aplicar mexe no SDK, que apaga a pasta de dados ao detectar dessincronia. Por isso roda num
// PROCESSO FILHO (`actual/fgts-extrato-worker.js`) com `AB_DATA_DIR` temporário próprio, segura
// o gate do SDK do começo ao fim e recusa (409) se o ciclo de sincronização estiver rodando.
// O PDF vive só em memória: não vai a disco nem a log.

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const core = require('../actual/fgts-extrato.js');
const { fgtsExtratoStore } = require('../actual/fgts-extrato-store.js');
const { debtContractsStore } = require('../actual/contratos-divida.js');
const { createWorkerRunner, readPdfUpload, fail } = require('./divida-extrato.js');
const { tryAcquireSdk } = require('./sdk-gate.js');

const WORKER_FILE = path.join(__dirname, '..', 'actual', 'fgts-extrato-worker.js');
const OPTIONS_KEYS = ['abertura', 'saldoApp', 'transfers'];

/** Razão da conta pelo SQLite do daemon (`id` é o id do lançamento no Actual, usado no ajuste). */
function ledgerFromSqlite(accountId) {
  const { withDb } = require('../actual/db.js');
  return withDb(db => db.prepare(`
    SELECT id, date, amount, financial_id AS importedId, notes FROM transactions
    WHERE acct = ? AND tombstone = 0 AND COALESCE(isParent, 0) = 0`).all(accountId)
    .map((/** @type {any} */ r) => ({ ...r, date: dates.isoDate(dates.parseAbDate(r.date)) })));
}

/** @param {any} error */
function readFailureLog(error) {
  const parts = [`code=${error?.code ?? 'unexpected'}`];
  if (error?.status) parts.push(`http=${error.status}`);
  const detail = String(error?.detail ?? (error?.code ? '' : error?.message ?? '')).slice(0, 300);
  if (detail) parts.push(`causa=${detail}`);
  return `⚠️  FGTS: leitura do extrato em PDF falhou (${parts.join(' ')})`;
}

/** Opções do usuário: data de abertura ISO (ou ausente), saldo do app em centavos (ou ausente)
 * e transferências confirmadas (`{chave: boolean}`). @param {any} input */
function cleanOptions(input) {
  const options = input && typeof input === 'object' ? input : {};
  for (const key of Object.keys(options)) if (!OPTIONS_KEYS.includes(key)) throw new Error(`opção desconhecida: ${key}`);
  const abertura = options.abertura ?? null;
  if (abertura !== null && !(typeof abertura === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(abertura))) {
    throw new Error('abertura deve ser AAAA-MM-DD');
  }
  const saldoApp = options.saldoApp ?? null;
  if (saldoApp !== null && !(Number.isSafeInteger(saldoApp) && saldoApp >= 0)) {
    throw new Error('saldoApp deve ser centavos inteiros ≥ 0');
  }
  const transfers = options.transfers ?? {};
  if (transfers === null || typeof transfers !== 'object' || Array.isArray(transfers)
    || Object.values(transfers).some(v => typeof v !== 'boolean')) {
    throw new Error('transfers deve ser {chave: boolean}');
  }
  return { abertura, saldoApp, transfers };
}

/** @param {any} deps @param {string} contaId */
function resolveConta(deps, contaId) {
  const conta = deps.findConta(contaId);
  if (!conta) return { error: fail(404, 'unknownAccount', {}, { id: contaId }) };
  if (conta.papel !== 'fgts') return { error: fail(400, 'notFgtsAccount') };
  return { conta };
}

/** @param {any} deps */
function todayOf(deps) {
  return typeof deps.today === 'function' ? deps.today() : deps.today;
}

/** O portão: o mesmo para o que o LLM leu e para o que o navegador devolveu. @param {any} deps @param {string} contaId @param {any} doc @param {any} options @param {boolean} [suggestTransfers] */
function assess(deps, contaId, doc, options, suggestTransfers = false) {
  try {
    const ledger = deps.readLedger(contaId);
    const recordedEmission = deps.statementEmission(contaId);
    const inputs = {
      doc, contaId, ledger, today: todayOf(deps),
      openingDate: options.abertura, appBalance: options.saldoApp,
      contas: deps.contas(), contracts: deps.contracts(), transfers: options.transfers,
      recordedEmission,
    };
    let plan = core.planStatement(inputs);
    if (suggestTransfers && plan.summary.transfers.length) {
      const transfers = Object.fromEntries(plan.summary.transfers.map(/** @param {any} item */ item => [item.key, true]));
      options = { ...options, transfers };
      plan = core.planStatement({ ...inputs, transfers });
    }
    return { plan, options, recordedEmission, revision: core.previewRevision(ledger, plan) };
  } catch (e) {
    if (!(e instanceof core.FgtsStatementError)) throw e;
    const extra = { statement: doc, errors: e.errors };
    return { error: fail(422, e.code === 'invalid' ? 'invalid' : 'ledgerMismatch', extra) };
  }
}

/** @param {any} ctx @param {string} contaId @param {any} doc @param {any} options @param {boolean} [suggestTransfers] */
function savePreview(ctx, contaId, doc, options, suggestTransfers = false) {
  ctx.previews.delete(contaId);
  const checked = assess(ctx.deps, contaId, doc, options, suggestTransfers);
  if (checked.error) return checked.error;
  const { plan, revision, recordedEmission } = checked;
  const previewId = randomUUID();
  ctx.previews.set(contaId, { previewId, doc, options: checked.options, revision, recordedEmission });
  return { status: 200, body: { ok: true, statement: doc, plan: plan.summary, canApply: plan.canApply, previewId } };
}

/** @param {{ deps: any, previewing: boolean, previews: Map<string, any> }} ctx @param {string} contaId @param {Buffer} pdf @returns {Promise<any>} */
async function previewExtrato(ctx, contaId, pdf) {
  const { deps } = ctx;
  const found = resolveConta(deps, contaId);
  if (found.error) return found.error;
  if (ctx.previewing) return fail(409, 'busy');
  ctx.previews.delete(contaId);
  ctx.previewing = true;
  try {
    let doc;
    try { doc = await deps.extract(pdf); }
    catch (e) {
      const error = /** @type {any} */ (e);
      if (error.code === 'pdfUnsupported') return fail(422, 'pdfUnsupported', {}, { provider: error.provider });
      deps.log(readFailureLog(error));
      return fail(502, 'readFailed');
    }
    return savePreview(ctx, contaId, doc, cleanOptions({}), true);
  } finally {
    ctx.previewing = false;
  }
}

/** @param {any} ctx @param {string} contaId @param {any} doc @param {any} [rawOptions] */
async function recalculateExtrato(ctx, contaId, doc, rawOptions = {}) {
  const found = resolveConta(ctx.deps, contaId);
  if (found.error) return found.error;
  let options;
  try { options = cleanOptions(rawOptions); } catch { return fail(400, 'badOptions'); }
  return savePreview(ctx, contaId, doc, options);
}

/** @param {any} ctx @param {string} contaId @param {string} previewId */
async function applyExtrato(ctx, contaId, previewId) {
  const { deps, previews } = ctx;
  const found = resolveConta(deps, contaId);
  if (found.error) return found.error;
  const preview = previews.get(contaId);
  if (!preview || preview.previewId !== previewId) return fail(409, 'previewChanged');
  const { doc, options, revision, recordedEmission } = preview;
  const checked = assess(deps, contaId, doc, options);
  if (checked.revision !== revision || checked.recordedEmission !== recordedEmission) {
    previews.delete(contaId);
    return fail(409, 'previewChanged');
  }
  const emission = doc.extratoEm;
  const plan = checked.plan;
  // A prévia já marca `canApply: false`, mas aplicar é o portão: sem saldo do app não há
  // ajuste explícito para uma diferença conciliada, então nada é gravado (nem a emissão).
  try { core.assertReconciled(plan); }
  catch (e) { return fail(422, 'ledgerMismatch', { detail: /** @type {Error} */ (e).message }); }
  if (!plan.canApply) return fail(409, 'previewChanged');
  const hasWrites = Boolean(plan.opening || plan.entries.length || plan.adjustments.length || plan.appAdjustment);
  if (deps.isTickInProgress()) return fail(409, 'syncBusy');
  const release = tryAcquireSdk();
  if (!release) return fail(409, 'syncBusy');
  if (!hasWrites) {
    previews.delete(contaId);
    try { deps.recordStatement(contaId, emission); }
    catch (e) { return fail(500, 'applyFailed', { detail: /** @type {Error} */ (e).message }); }
    finally { release(); }
    Promise.resolve(deps.dataChanged()).catch(() => {});
    return { status: 200, body: { ok: true, plan: plan.summary, written: 0, ledgerAfter: plan.balances.current } };
  }
  let dataDir;
  try { dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fgts-extrato-app-')); }
  catch (e) { release(); return fail(500, 'applyFailed', { detail: /** @type {Error} */ (e).message }); }
  previews.delete(contaId);
  try {
    let result;
    try {
      result = await deps.runWorker({ dataDir, contaId, doc, today: todayOf(deps), abertura: options.abertura, saldoApp: options.saldoApp, transfers: options.transfers, revision, recordedEmission });
    } catch (e) {
      await Promise.resolve(deps.reload()).catch(() => {});
      return fail(500, 'applyFailed', { detail: /** @type {Error} */ (e).message });
    }
    if (!result.ok) {
      if (result.written) await Promise.resolve(deps.reload()).catch(() => {});
      if (result.code === 'previewChanged') return fail(409, 'previewChanged');
      const code = result.code === 'invalid' || result.code === 'ledgerMismatch' ? result.code : 'applyFailed';
      return fail(code === 'applyFailed' ? 500 : 422, code, { detail: result.message });
    }
    const summary = result.summary ?? plan.summary;
    let reloadPending = false;
    if ((result.written ?? result.summary?.written ?? 0) > 0) {
      try { await deps.reload(); } catch { reloadPending = true; }
    }
    try { deps.recordStatement(contaId, emission); }
    catch (e) { deps.log(`⚠️  FGTS: emissão do extrato não registrada (${/** @type {Error} */ (e).message})`); }
    return { status: 200, body: { ok: true, plan: summary, ledgerAfter: result.ledgerAfter ?? null, ...(reloadPending ? { reloadPending } : {}) } };
  } finally {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* pasta temporária */ }
    release();
    Promise.resolve(deps.dataChanged()).catch(() => {});
  }
}

/** @param {any} [overrides] */
function createFgtsExtrato(overrides = {}) {
  const deps = {
    findConta: (/** @type {string} */ id) => (config.actualBudget.contas || []).find(c => c.id === id) ?? null,
    extract: (/** @type {Buffer} */ pdf) => require('../integrations/llm').extractFgtsStatement(pdf),
    readLedger: ledgerFromSqlite,
    contas: () => config.actualBudget.contas || [],
    contracts: () => debtContractsStore.read(),
    today: () => dates.isoDate(),
    statementEmission: (/** @type {string} */ id) => fgtsExtratoStore.emissionOf(id),
    recordStatement: (/** @type {string} */ id, /** @type {string} */ emission) => fgtsExtratoStore.record(id, emission),
    isTickInProgress: () => require('./daemon.js')._tickInProgress(),
    runWorker: createWorkerRunner({ workerFile: WORKER_FILE }),
    reload: async () => {
      const ab = require('../actual');
      const gates = require('../lib/gates.js');
      try {
        await ab.shutdown();
        ab.forgetResolvedBudget();
        ab.clearBudgetCache();
        await ab.loadActualAPI();
        gates.markBudgetDownloadRun();
      } catch (e) {
        gates.markBudgetDownloadFailure(e instanceof Error ? e.message : String(e));
        throw e;
      }
    },
    dataChanged: () => require('./http.js').dataChanged(),
    log: (/** @type {string} */ msg) => require('../lib/utils.js').warn(msg),
    uploadTimeoutMs: 30_000,
    ...overrides,
  };
  const ctx = { deps, previewing: false, previews: new Map() };

  return {
    preview: (/** @type {string} */ contaId, /** @type {Buffer} */ pdf) => previewExtrato(ctx, contaId, pdf),
    recalculate: (/** @type {string} */ contaId, /** @type {any} */ doc, /** @type {any} */ rawOptions) =>
      recalculateExtrato(ctx, contaId, doc, rawOptions),
    apply: (/** @type {string} */ contaId, /** @type {string} */ previewId) =>
      applyExtrato(ctx, contaId, previewId),
    readPdfUpload: (/** @type {any} */ req, /** @type {any} */ res) => readPdfUpload(req, res, deps.uploadTimeoutMs),
  };
}

module.exports = { createFgtsExtrato, ledgerFromSqlite, readFailureLog, cleanOptions };
