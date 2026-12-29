'use strict';
// @ts-check
// Atualizar a dívida pelo extrato em PDF, dentro do app (cartão da conta `papel: emprestimo`).
// O outro caminho de entrada é `scripts/divida-extrato.js`; a lógica comum está em
// `actual/divida-extrato.js`.
//
//   previsualizar: PDF → LLM (`integrations/llm/extract-statement.js`) → JSON → validador →
//                  resumo do plano (alvo, razão, lançamento). Não grava nada.
//   aplicar:       recebe o JSON JÁ pré-visualizado, REVALIDA e aplica; não chama o LLM.
//   dividir-pagos: separa juros e principal em pagamentos já feitos (`actual/parcela-divida.js`).
//                  Sem confirmação só lista; com ela, grava o que o usuário viu. Mesmo
//                  processo filho do aplicar.
//
// O LLM só transcreve: o número gravado vem do extrato que passou por
// `validateContract`/`validateAccountRecord`, duas vezes (aqui na pré-visualização e na
// aplicação, que não confia no que o navegador devolveu).
//
// Aplicar mexe no SDK, que apaga a pasta de dados ao detectar dessincronia. Por isso:
//   - roda num PROCESSO FILHO (`actual/divida-extrato-worker.js`) com `AB_DATA_DIR` numa
//     pasta temporária própria, apagada no fim: o SDK e a pasta do daemon não são tocados;
//   - segura o gate do SDK (`daemon/sdk-gate.js`) do começo ao fim, e recusa (409) se o
//     ciclo de sincronização estiver rodando — nunca corre em paralelo com ele;
//   - só depois, ainda com o gate, o daemon relê o orçamento do servidor (mesmo caminho do
//     re-download manual) e recalcula as telas.
//
// O PDF vive só em memória: não vai a disco nem a log.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const config = require('../config/config.js');
const core = require('../actual/divida-extrato.js');
const { debtContractsStore } = require('../actual/contratos-divida.js');
const { tryAcquireSdk } = require('./sdk-gate.js');

const MAX_PDF_BYTES = 5 * 1024 * 1024;
const UPLOAD_TIMEOUT_MS = 30_000;
const WORKER_TIMEOUT_MS = 180_000;
const WORKER_FILE = path.join(__dirname, '..', 'actual', 'divida-extrato-worker.js');

/** @typedef {{status: number, code?: string, params?: Record<string, any>, body: any}} Reply */

/** @param {number} status @param {string} code @param {Record<string, any>} [extra]
 * @param {Record<string, any>} [params] @returns {Reply} */
const fail = (status, code, extra = {}, params) => ({ status, code, ...(params ? { params } : {}), body: { ok: false, code, ...extra } });

/** Processo filho do aplicar: a entrada do worker é o job sem a pasta de dados. `execArgv`/`env`
 * existem para os testes (SDK em memória); `workerFile` troca o worker (depósitos do holerite).
 * @param {{execArgv?: string[], env?: NodeJS.ProcessEnv, workerFile?: string}} [options]
 * @returns {(job: {dataDir: string, [key: string]: any}) => Promise<any>} */
function createWorkerRunner({ execArgv = [], env = process.env, workerFile = WORKER_FILE } = {}) {
  return ({ dataDir, ...input }) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...execArgv, workerFile], {
      env: { ...env, AB_DATA_DIR: dataDir }, stdio: ['pipe', 'pipe', 'ignore'],
    });
    let out = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('aplicar excedeu o tempo limite')); }, WORKER_TIMEOUT_MS);
    child.stdout.on('data', chunk => { out += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', () => {
      clearTimeout(timer);
      try { resolve(JSON.parse(out.trim().split('\n').at(-1) || '')); }
      catch { reject(new Error('o processo de aplicar terminou sem resultado')); }
    });
    // Worker que morre antes de ler a entrada: EPIPE aqui não é erro à parte; o resultado
    // (ou a falta dele) vem do `close`.
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(input));
  });
}

/** Mesmo caminho do `POST /api/download-budget`: o daemon larga o SDK, esquece o orçamento
 * resolvido, limpa o cache e baixa de novo — agora com o lançamento do servidor. */
async function reloadBudget() {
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
}

/** @param {{findConta: (id: string) => any}} deps @param {string} contaId */
function resolveConta(deps, contaId) {
  const conta = deps.findConta(contaId);
  if (!conta) return { error: fail(404, 'unknownAccount', {}, { id: contaId }) };
  if (conta.papel !== 'emprestimo') return { error: fail(400, 'notDebtAccount') };
  return { conta };
}

/** Resposta 408/413 do upload: `Connection: close` e o socket só cai depois de a resposta
 * sair, sem drenar o corpo restante (sem limite nem prazo).
 * @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse|undefined} res
 * @param {Reply} error @returns {{error: Reply}} */
function closingUploadError(req, res, error) {
  req.pause();
  if (res) {
    res.setHeader('Connection', 'close');
    res.once('finish', () => req.destroy());
    res.once('close', () => req.destroy());
  } else {
    req.destroy();
  }
  return { error };
}

/** Lê o PDF do corpo: `application/pdf`, até 5 MB, em memória. Com `res`, as recusas 408/413
 * pedem `Connection: close` e destroem o socket quando a resposta termina.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse|undefined} [res] @param {number} [timeoutMs]
 * @returns {Promise<{pdf: Buffer, error?: undefined}|{error: Reply, pdf?: undefined}>} */
function readPdfUpload(req, res, timeoutMs = UPLOAD_TIMEOUT_MS) {
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/pdf') return Promise.resolve({ error: fail(415, 'notPdf') });
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > MAX_PDF_BYTES) {
    return Promise.resolve(closingUploadError(req, res, fail(413, 'tooLarge')));
  }
  return new Promise(resolve => {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (/** @type {any} */ value) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
    const timer = setTimeout(() => finish(closingUploadError(req, res, fail(408, 'uploadTimeout'))), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    req.on('data', chunk => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_PDF_BYTES) { finish(closingUploadError(req, res, fail(413, 'tooLarge'))); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const pdf = Buffer.concat(chunks);
      finish(pdf.subarray(0, 5).toString('latin1') === '%PDF-' ? { pdf } : { error: fail(415, 'notPdf') });
    });
    req.on('error', () => finish({ error: fail(400, 'uploadFailed') }));
    req.on('close', () => finish({ error: fail(400, 'uploadFailed') }));
  });
}

/** Roda o worker e, com o lançamento gravado, relê o orçamento do servidor.
 * @param {{runWorker: Function, reload: () => Promise<void>}} deps
 * @param {{dataDir: string, contaId: string, incoming: any}} job @param {() => any} fallbackSummary
 * @returns {Promise<Reply>} */
async function runApply(deps, job, fallbackSummary) {
  let result;
  try { result = await deps.runWorker(job); }
  catch (e) {
    // Timeout ou morte do worker: o lançamento pode ter chegado ao servidor. Relê o
    // orçamento antes de responder o erro; se o reload também falhar, vale o erro original.
    await deps.reload().catch(() => {});
    return fail(500, 'applyFailed', { detail: /** @type {Error} */ (e).message });
  }
  if (!result.ok) {
    // Falha depois de gravar (razão, contrato, encerramento do SDK): o servidor já tem o lançamento.
    if (result.written) await deps.reload().catch(() => {});
    const code = result.code === 'blocked' ? 'blocked' : result.code === 'invalid' || result.code === 'notClosing' ? result.code : 'applyFailed';
    return fail(code === 'applyFailed' ? 500 : 422, code, { detail: result.message });
  }
  const summary = result.summary ?? fallbackSummary();
  // O lançamento já está gravado: falha do reload é aviso, não erro.
  let reloadPending = false;
  if (summary.action === 'post') {
    try { await deps.reload(); } catch { reloadPending = true; }
  }
  return { status: 200, body: { ok: true, plan: summary, ledgerAfter: result.ledgerAfter ?? null, ...(reloadPending ? { reloadPending } : {}) } };
}

/** Confirmação do usuário: os pagamentos vistos e os juros de cada um.
 * @param {unknown} confirm */
const _isConfirmation = confirm => Array.isArray(confirm) && confirm.length > 0
  && confirm.every(c => typeof c?.transactionId === 'string' && Number.isSafeInteger(c.interest) && c.interest > 0);

/** Roda a divisão retroativa no processo filho, com o gate do SDK e uma pasta própria.
 * @param {{isTickInProgress: () => boolean, runWorker: Function, reload: () => Promise<void>,
 *   dataChanged: () => unknown, log: (msg: string) => void}} deps
 * @param {{contaId: string, retro: {confirm: any[]|null}}} job @returns {Promise<Reply>} */
async function runRetro(deps, job) {
  if (deps.isTickInProgress()) return fail(409, 'syncBusy');
  const release = tryAcquireSdk();
  if (!release) return fail(409, 'syncBusy');
  const apply = job.retro.confirm !== null;
  let dataDir;
  try {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'divida-extrato-app-'));
    const result = await deps.runWorker({ dataDir, ...job });
    if (!result.ok) {
      deps.log(`⚠️  Dívida: divisão de pagamentos falhou (${result.message})`);
      if (result.written) await deps.reload().catch(() => {});
      return fail(500, 'splitFailed', { detail: result.message });
    }
    let reloadPending = false;
    if (apply && result.splits.length) {
      try { await deps.reload(); } catch { reloadPending = true; }
    }
    const { splits, warnings } = result;
    return { status: 200, body: { ok: true, splits, warnings, ...(reloadPending ? { reloadPending } : {}) } };
  } catch (e) {
    // Timeout ou morte do filho ao gravar: parte pode ter chegado ao servidor.
    deps.log(`⚠️  Dívida: divisão de pagamentos falhou (${/** @type {Error} */ (e).message})`);
    if (apply) await deps.reload().catch(() => {});
    return fail(500, 'splitFailed', { detail: /** @type {Error} */ (e).message });
  } finally {
    try { if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* pasta temporária */ }
    release();
    if (apply) Promise.resolve(deps.dataChanged()).catch(() => {});
  }
}

/** Linha de log da falha de leitura: código, HTTP e mensagem do provider (truncada). Nunca o
 * PDF nem o texto extraído. @param {any} error @param {string} [what] */
function readFailureLog(error, what = 'extrato') {
  const parts = [`code=${error?.code ?? 'unexpected'}`];
  if (error?.status) parts.push(`http=${error.status}`);
  const detail = String(error?.detail ?? (error?.code ? '' : error?.message ?? '')).slice(0, 300);
  if (detail) parts.push(`causa=${detail}`);
  return `⚠️  Dívida: leitura do ${what} em PDF falhou (${parts.join(' ')})`;
}

/** @param {any} [overrides] */
function createDividaExtrato(overrides = {}) {
  const deps = {
    findConta: (/** @type {string} */ id) => (config.actualBudget.contas || []).find(c => c.id === id) ?? null,
    extract: (/** @type {Buffer} */ pdf) => require('../integrations/llm').extractDebtStatement(pdf),
    readLedger: (/** @type {string} */ accountId, /** @type {string} */ date) => core.ledgerFromSqlite(accountId, date),
    store: debtContractsStore,
    isTickInProgress: () => require('./daemon.js')._tickInProgress(),
    runWorker: createWorkerRunner(),
    reload: reloadBudget,
    dataChanged: () => require('./http.js').dataChanged(),
    uploadTimeoutMs: UPLOAD_TIMEOUT_MS,
    log: (/** @type {string} */ msg) => require('../lib/utils.js').warn(msg),
    ...overrides,
  };
  let previewing = false;

  /** O portão: o mesmo para o que o LLM leu e para o que o navegador devolveu.
   * @param {string} contaId @param {any} doc */
  function assess(contaId, doc) {
    try {
      const { merged, plan, discarded } = core.previewStatement({
        contaId, incoming: doc, store: deps.store, readLedger: date => deps.readLedger(contaId, date),
      });
      return { merged, plan, discarded };
    } catch (e) {
      if (!(e instanceof core.StatementError)) throw e;
      const error = e;
      if (error.issue) return { error: fail(422, error.issue.code, { statement: doc }, { date: error.issue.date }) };
      const extra = { statement: doc, errors: error.errors ?? [] };
      if (error.code === 'otherContract') {
        return { error: fail(422, 'otherContract', extra, { found: error.found, expected: error.expected }) };
      }
      return { error: fail(422, error.code === 'notClosing' ? 'notClosing' : 'invalid', extra) };
    }
  }

  /** @param {string} contaId @param {Buffer} pdf @returns {Promise<Reply>} */
  async function preview(contaId, pdf) {
    const found = resolveConta(deps, contaId);
    if (found.error) return found.error;
    if (previewing) return fail(409, 'busy');
    previewing = true;
    try {
      let doc;
      try { doc = await deps.extract(pdf); }
      catch (e) {
        const error = /** @type {any} */ (e);
        if (error.code === 'pdfUnsupported') return fail(422, 'pdfUnsupported', {}, { provider: error.provider });
        deps.log(readFailureLog(error));
        return fail(502, 'readFailed');
      }
      const checked = assess(contaId, doc);
      if (checked.error) return checked.error;
      const plan = core.summarizePlan(checked.merged, checked.plan, checked.discarded);
      return { status: 200, body: { ok: true, statement: doc, plan, canApply: plan.action !== 'blocked' } };
    } finally {
      previewing = false;
    }
  }

  /** @param {string} contaId @param {any} doc @returns {Promise<Reply>} */
  async function apply(contaId, doc) {
    const found = resolveConta(deps, contaId);
    if (found.error) return found.error;
    const checked = assess(contaId, doc);
    if (checked.error) return checked.error;
    if (checked.plan.action === 'blocked') return fail(422, 'blocked', { statement: doc }, { date: checked.plan.date });
    if (deps.isTickInProgress()) return fail(409, 'syncBusy');
    const release = tryAcquireSdk();
    if (!release) return fail(409, 'syncBusy');
    let dataDir;
    try { dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'divida-extrato-app-')); }
    catch (e) {
      release();
      return fail(500, 'applyFailed', { detail: /** @type {Error} */ (e).message });
    }
    try {
      return await runApply(deps, { dataDir, contaId, incoming: doc }, () => core.summarizePlan(checked.merged, checked.plan, checked.discarded));
    } catch (e) {
      return fail(500, 'applyFailed', { detail: /** @type {Error} */ (e).message });
    } finally {
      // Limpeza best-effort: o que não pode falhar é liberar o gate do SDK. Se o disco
      // recusar a remoção, a pasta temporária fica para o sistema e o app segue vivo.
      try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* pasta temporária */ }
      release();
      Promise.resolve(deps.dataChanged()).catch(() => {});
    }
  }

  /** @param {string} contaId @param {unknown} [confirm] ausente = só listar @returns {Promise<Reply>} */
  async function splitPaid(contaId, confirm) {
    const found = resolveConta(deps, contaId);
    if (found.error) return found.error;
    if (!deps.store.read().contas[contaId]) return fail(409, 'noStatement');
    if (confirm !== undefined && !_isConfirmation(confirm)) return fail(400, 'badConfirm');
    return runRetro(deps, { contaId, retro: { confirm: /** @type {any[]} */ (confirm) ?? null } });
  }

  return { preview, apply, splitPaid, readPdfUpload: (/** @type {any} */ req, /** @type {any} */ res) => readPdfUpload(req, res, deps.uploadTimeoutMs) };
}

module.exports = { createDividaExtrato, createWorkerRunner, reloadBudget, readPdfUpload, readFailureLog, fail, MAX_PDF_BYTES, UPLOAD_TIMEOUT_MS };
