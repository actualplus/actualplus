'use strict';
// @ts-check
// Importar o holerite em PDF dentro do app (cartão "Holerite" da tela Contas). Mesmo padrão do
// extrato da dívida (`daemon/divida-extrato.js`, de onde vem o upload): PDF só em memória, o LLM
// só transcreve, a prévia não grava e o aplicar REVALIDA o JSON e não chama o LLM.
// Diferente do extrato, aplicar não mexe no SDK nem no Actual: grava só o documento
// `holerites` (`actual/holerite.js`), então não precisa de processo filho nem do gate do SDK.

const config = require('../config/config.js');
const core = require('../actual/holerite.js');
const { debtContractsStore } = require('../actual/contratos-divida.js');
const { readPdfUpload, readFailureLog, fail, UPLOAD_TIMEOUT_MS } = require('./divida-extrato.js');

/** @param {any} [overrides] */
function createHolerite(overrides = {}) {
  const deps = {
    extract: (/** @type {Buffer} */ pdf) => require('../integrations/llm').extractPayslip(pdf),
    loans: () => core.eligibleLoans(config.actualBudget.contas || [], debtContractsStore.read()),
    balanceOf: (/** @type {string} */ accountId, /** @type {string} */ date) =>
      require('../actual/divida-extrato.js').ledgerFromSqlite(accountId, date).ledgerAtDate,
    store: core.payslipStore,
    dataChanged: () => require('./http.js').dataChanged(),
    uploadTimeoutMs: UPLOAD_TIMEOUT_MS,
    log: (/** @type {string} */ msg) => require('../lib/utils.js').warn(msg),
    ...overrides,
  };
  let previewing = false;

  /** @param {any} error @param {any} doc */
  function invalid(error, doc) {
    if (!(error instanceof core.PayslipError)) throw error;
    if (error.code === 'needsConfirmation') return fail(422, 'needsConfirmation', { codes: error.codes });
    return fail(422, 'invalid', { payslip: doc, errors: error.errors });
  }

  /** Prévia a partir do JSON já validado e das escolhas atuais; não chama o LLM nem grava.
   * @param {any} doc @param {Record<string, any>} choices */
  function previewOf(doc, choices) {
    try {
      const view = core.previewPayslip({ doc, store: deps.store, loans: deps.loans(), balanceOf: deps.balanceOf, choices });
      const { record, ...rest } = view;
      return { status: 200, body: { ok: true, payslip: doc, preview: { ...rest, competencia: record.competencia, tipo: record.tipo, parcela: record.parcela,
        totalVencimentos: record.totalVencimentos, totalDescontos: record.totalDescontos, liquido: record.liquido,
        fgtsRecolher: record.fgtsRecolher, saldoFgts: record.saldoFgts, disponibilidade: record.disponibilidade,
        periodoAquisitivo: record.periodoAquisitivo, periodoFruicao: record.periodoFruicao, dataRetorno: record.dataRetorno } } };
    } catch (e) { return invalid(e, doc); }
  }

  /** @param {Buffer} pdf */
  async function preview(pdf) {
    if (previewing) return fail(409, 'busy');
    previewing = true;
    try {
      let doc;
      try { doc = await deps.extract(pdf); }
      catch (e) {
        const error = /** @type {any} */ (e);
        if (error.code === 'pdfUnsupported') return fail(422, 'pdfUnsupported', {}, { provider: error.provider });
        deps.log(readFailureLog(error, 'holerite'));
        return fail(502, 'readFailed');
      }
      return previewOf(doc, {});
    } finally { previewing = false; }
  }

  /** @param {any} doc @param {Record<string, any>} choices */
  async function apply(doc, choices) {
    try {
      const record = core.applyPayslip({ doc, choices, store: deps.store, loans: deps.loans() });
      Promise.resolve(deps.dataChanged()).catch(() => {});
      return { status: 200, body: { ok: true, competencia: record.competencia, savings: core.payrollSavings(record) } };
    } catch (e) { return invalid(e, doc); }
  }

  /** @param {any} error */
  function rejected(error) {
    if (!(error instanceof core.PayslipError)) throw error;
    return fail(422, 'invalid', { errors: error.errors });
  }

  /** Troca a natureza do código e a reaplica aos holerites gravados; grava só os holerites, sem LLM.
   * @param {{codigo: string, natureza: string, conta?: string|null}} input */
  function changeNature({ codigo, natureza, conta }) {
    try {
      const result = core.updateNature({ store: deps.store, codigo, natureza, conta, loans: deps.loans() });
      Promise.resolve(deps.dataChanged()).catch(() => {});
      return { status: 200, body: { ok: true, codigo, ...result } };
    } catch (e) { return rejected(e); }
  }

  /** Conta do Actual que recebe o crédito de um banco; `conta` vazia remove. @param {{banco: string, conta?: string|null}} input */
  function setBank({ banco, conta }) {
    try {
      core.setBankAccount({ store: deps.store, banco, conta: conta || null });
      Promise.resolve(deps.dataChanged()).catch(() => {});
      return { status: 200, body: { ok: true, banco } };
    } catch (e) { return rejected(e); }
  }

  return { preview, recalculate: previewOf, apply, changeNature, setBank, readPdfUpload: (/** @type {any} */ req, /** @type {any} */ res) => readPdfUpload(req, res, deps.uploadTimeoutMs) };
}

module.exports = { createHolerite };
