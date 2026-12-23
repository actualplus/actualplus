'use strict';
// @ts-check
//
// Condições do contrato de empréstimo SEM extrato e SEM Loan da Pluggy (fonte `razao`):
// taxa e/ou índice, cadastrados à mão, e o controle da correção automática. Documento próprio
// (`condicoes-divida`), por conta:
//
// - `condicoes` valem de `desde` em diante; `ativadaEm` é a data da primeira gravação (nada
//   é corrigido antes dela: sem retroatividade);
// - `anteriores` são os trechos com condições antigas, fechados na data da mudança, que ainda
//   fazem parte de um período não lançado;
// - `ultimoPeriodo` é a última data-base lançada. Fica aqui, não no razão: lançamento apagado
//   pelo usuário não é recriado;
// - `separarJuros` é a escolha do usuário sobre separar juros e principal nos pagamentos (ausente:
//   o padrão do tipo), `separarDesde` a data a partir da qual vale e `separados` os pagamentos já
//   avaliados (`actual/parcela-divida.js`).
//
// `extratos`, também por conta, guarda os mesmos três campos das contas com extrato de contrato,
// onde os juros vêm das prestações do extrato e o padrão é ligado quando ele os informa.

const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore } = require('../lib/document-store.js');
const dates = require('../lib/dates.js');
const { nextBaseDate, nominalPeriod } = require('./correcao-divida.js');
const { hasInstallmentInterest } = require('./parcela-extrato.js');

const SCHEMA_VERSION = 1;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'condicoes-divida.json');
const FAR_FUTURE = '9999-12-31';
const TYPES = new Set(['sem-correcao', 'prefixado', 'indice', 'indice-taxa']);
const INDEX_KEYS = new Set(['ipca', 'inpc', 'cdi', 'tr', 'poupanca', 'selic']);
const RATE_PERIODS = new Set(['mensal', 'anual']);
const MAX_RATE = { mensal: 1, anual: 5 };
const MAX_CDI_PERCENT = 1000;

/**
 * @typedef {import('./correcao-divida.js').Terms} Terms
 * @typedef {{condicoes: Terms, de: string, ate: string}} PastSegment
 * @typedef {{condicoes: Terms, desde: string, ativadaEm: string, ultimoPeriodo: string|null,
 *   anteriores: PastSegment[], separarJuros?: boolean, separarDesde?: string,
 *   separados?: string[]}} AccountConditions
 * @typedef {{separarJuros?: boolean, separarDesde?: string, separados?: string[]}} SplitFields
 * @typedef {{schemaVersion: number, contas: Record<string, AccountConditions>,
 *   extratos?: Record<string, SplitFields>}} ConditionsDocument
 */

/** @param {unknown} v @returns {v is Record<string, any>} */
const isRecord = v => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v */
const isIso = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** @param {any} taxa @param {string[]} errors @returns {import('./correcao-divida.js').Rate|null} */
function _rate(taxa, errors) {
  if (!isRecord(taxa) || !RATE_PERIODS.has(taxa.periodo)
    || typeof taxa.valor !== 'number' || !Number.isFinite(taxa.valor)
    || taxa.valor < 0 || taxa.valor >= MAX_RATE[/** @type {'mensal'|'anual'} */ (taxa.periodo)]) {
    errors.push('taxa precisa ser {valor: razão ≥ 0, periodo: mensal|anual}');
    return null;
  }
  return { valor: taxa.valor, periodo: taxa.periodo };
}

/** @param {any} indice @param {string[]} errors @returns {import('./correcao-divida.js').IndexRef|null} */
function _index(indice, errors) {
  if (!isRecord(indice) || !INDEX_KEYS.has(indice.chave)) {
    errors.push('índice precisa ser ipca, inpc, cdi, tr, poupanca ou selic');
    return null;
  }
  if (indice.chave !== 'cdi') return { chave: indice.chave, percentualCdi: null };
  const percent = indice.percentualCdi ?? 100;
  if (typeof percent !== 'number' || !(percent > 0) || percent > MAX_CDI_PERCENT) {
    errors.push(`percentualCdi precisa estar entre 0 e ${MAX_CDI_PERCENT}`);
    return null;
  }
  return { chave: 'cdi', percentualCdi: percent };
}

/**
 * Allowlist de campos: o que o tipo não usa é descartado.
 * @param {any} input @returns {{terms: Terms|null, errors: string[]}}
 */
function validateTerms(input) {
  /** @type {string[]} */
  const errors = [];
  if (!isRecord(input)) return { terms: null, errors: ['condições precisam ser um objeto'] };
  if (!TYPES.has(input.tipo)) errors.push('tipo precisa ser sem-correcao, prefixado, indice ou indice-taxa');
  if (!Number.isInteger(input.diaBase) || input.diaBase < 1 || input.diaBase > 31) errors.push('diaBase precisa ser inteiro de 1 a 31');
  const deflacao = input.deflacao ?? false;
  if (typeof deflacao !== 'boolean') errors.push('deflacao precisa ser booleano');
  const usesRate = input.tipo === 'prefixado' || input.tipo === 'indice-taxa';
  const usesIndex = input.tipo === 'indice' || input.tipo === 'indice-taxa';
  const taxa = usesRate ? _rate(input.taxa, errors) : null;
  const indice = usesIndex ? _index(input.indice, errors) : null;
  if (errors.length) return { terms: null, errors };
  return { terms: { tipo: input.tipo, taxa, indice, diaBase: input.diaBase, deflacao }, errors };
}

/** @param {any} record @returns {boolean} */
function _validRecord(record) {
  return isRecord(record) && validateTerms(record.condicoes).errors.length === 0
    && isIso(record.desde) && isIso(record.ativadaEm)
    && (record.ultimoPeriodo === null || isIso(record.ultimoPeriodo))
    && Array.isArray(record.anteriores)
    && record.anteriores.every((/** @type {any} */ s) => isRecord(s) && isIso(s.de) && isIso(s.ate)
      && s.de < s.ate && validateTerms(s.condicoes).errors.length === 0)
    && _validSplitFields(record);
}

/** @param {Record<string, any>} record */
function _validSplitFields({ separarJuros, separarDesde, separados }) {
  return (separarJuros === undefined || typeof separarJuros === 'boolean')
    && (separarDesde === undefined || isIso(separarDesde))
    && (separados === undefined || (Array.isArray(separados) && separados.every(id => typeof id === 'string')));
}

/** @param {any} doc @returns {doc is ConditionsDocument} */
function isDocument(doc) {
  return isRecord(doc) && doc.schemaVersion === SCHEMA_VERSION && isRecord(doc.contas)
    && Object.entries(doc.contas).every(([id, record]) => id !== '' && _validRecord(record))
    && (doc.extratos === undefined || (isRecord(doc.extratos)
      && Object.entries(doc.extratos).every(([id, record]) => id !== '' && isRecord(record) && _validSplitFields(record))));
}

/** @param {Terms} a @param {Terms} b */
const sameTerms = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Grava condições novas SEM retroatividade: a primeira vez ativa hoje; uma mudança fecha o
 * trecho corrente com as condições antigas até hoje.
 * @param {ConditionsDocument} doc @param {string} accountId @param {Terms} terms @param {string} today
 * @returns {ConditionsDocument}
 */
function applyTerms(doc, accountId, terms, today) {
  const current = doc.contas[accountId];
  /** @type {AccountConditions} */
  let next;
  if (!current) {
    next = { condicoes: terms, desde: today, ativadaEm: today, ultimoPeriodo: null, anteriores: [] };
  } else if (sameTerms(current.condicoes, terms)) {
    return doc;
  } else if (current.desde >= today) {
    next = { ...current, condicoes: terms };
  } else {
    next = {
      ...current, condicoes: terms, desde: today,
      anteriores: [...current.anteriores, { condicoes: current.condicoes, de: current.desde, ate: today }],
    };
  }
  return { ...doc, contas: { ...doc.contas, [accountId]: next } };
}

/** Sem escolha do usuário, só o prefixado (parcela Price) separa juros e principal.
 * @param {AccountConditions} record */
function splitEnabled(record) {
  return record.separarJuros ?? record.condicoes.tipo === 'prefixado';
}

/**
 * Aplica a escolha (`undefined` mantém) e a data de partida: ligar vale de hoje em diante, e
 * desligar esquece a data, para religar não alcançar pagamentos passados.
 * @param {ConditionsDocument} doc @param {string} accountId @param {boolean|undefined} choice
 * @param {string} today @returns {ConditionsDocument}
 */
function applySplitOption(doc, accountId, choice, today) {
  const current = doc.contas[accountId];
  const next = { ...current, ...(choice === undefined ? {} : { separarJuros: choice }) };
  if (splitEnabled(next)) next.separarDesde ??= today;
  else delete next.separarDesde;
  if (JSON.stringify(next) === JSON.stringify(current)) return doc;
  return { ...doc, contas: { ...doc.contas, [accountId]: next } };
}

/** Campos da divisão efetivos da conta; o que foi decidido nas condições, antes de o extrato
 * chegar, continua valendo.
 * @param {ConditionsDocument} doc @param {string} accountId @returns {SplitFields} */
function extractSplitFields(doc, accountId) {
  const { separarJuros, separarDesde, separados } = doc.extratos?.[accountId] ?? doc.contas[accountId] ?? {};
  return {
    ...(separarJuros === undefined ? {} : { separarJuros }),
    ...(separarDesde === undefined ? {} : { separarDesde }),
    ...(separados === undefined ? {} : { separados }),
  };
}

/** @param {ConditionsDocument} doc @param {string} accountId
 * @param {import('./contratos-divida.js').DebtContract} contract */
function extractSplitOption(doc, accountId, contract) {
  const fields = extractSplitFields(doc, accountId);
  return {
    enabled: fields.separarJuros ?? hasInstallmentInterest(contract),
    choice: fields.separarJuros,
    since: fields.separarDesde,
    done: fields.separados ?? [],
  };
}

/** `applySplitOption` para conta com extrato.
 * @param {ConditionsDocument} doc @param {string} accountId
 * @param {import('./contratos-divida.js').DebtContract} contract @param {boolean|undefined} choice
 * @param {string} today @returns {ConditionsDocument} */
function applyExtractSplitOption(doc, accountId, contract, choice, today) {
  const next = { ...extractSplitFields(doc, accountId), ...(choice === undefined ? {} : { separarJuros: choice }) };
  if (next.separarJuros ?? hasInstallmentInterest(contract)) next.separarDesde ??= today;
  else delete next.separarDesde;
  const current = doc.extratos?.[accountId];
  if (JSON.stringify(next) === JSON.stringify(current ?? {})) return doc;
  return { ...doc, extratos: { ...doc.extratos, [accountId]: next } };
}

/** Trechos de condições da conta, do mais antigo ao vigente (aberto).
 * @param {AccountConditions} record @returns {import('./correcao-divida.js').Segment[]} */
function segmentsOf(record) {
  return [...record.anteriores, { condicoes: record.condicoes, de: record.desde, ate: FAR_FUTURE }];
}

/**
 * Data-base que fecha o período aberto em `from`. Cada trecho de condições vale o calendário do
 * seu `diaBase` só dentro de si: se a data-base antiga cairia depois da mudança, o período segue
 * para o trecho seguinte, cujo dia vale a partir da mudança (primeira data-base nova).
 * @param {AccountConditions} record @param {string} from
 */
function _periodFrom(record, from) {
  const segments = segmentsOf(record).filter(s => s.ate > from);
  for (const [i, s] of segments.entries()) {
    const day = s.condicoes.diaBase;
    const to = nextBaseDate(day, s.de > from ? dates.addDays(s.de, -1) : from);
    if (to <= s.ate || i === segments.length - 1) return { from, to, nominal: nominalPeriod(day, to) };
  }
  throw new RangeError('conta sem trecho de condições');
}

/** Próxima data-base a lançar, mesmo futura. @param {AccountConditions} record */
function nextPeriod(record) { return _periodFrom(record, record.ultimoPeriodo ?? record.ativadaEm); }

/**
 * Períodos já vencidos e não lançados, em ordem (um por data-base).
 * @param {AccountConditions} record @param {string} today
 */
function pendingPeriods(record, today) {
  const periods = [];
  let period = nextPeriod(record);
  while (period.to <= today) {
    periods.push(period);
    period = _periodFrom(record, period.to);
  }
  return periods;
}

/** @param {AccountConditions} record @param {string} base @returns {AccountConditions} */
function markPosted(record, base) {
  return { ...record, ultimoPeriodo: base, anteriores: record.anteriores.filter(s => s.ate > base) };
}

/**
 * Só empréstimo sem extrato registrado e sem Loan da Pluggy vinculado.
 * @param {{conta?: {papel?: string}|null, contract: unknown, loanLinked: boolean}} input
 */
function isEligible({ conta, contract, loanLinked }) {
  return !!conta && conta.papel === 'emprestimo' && !contract && !loanLinked;
}

/** @returns {ConditionsDocument} */
function emptyDocument() { return { schemaVersion: SCHEMA_VERSION, contas: {} }; }

/** @param {any} doc @returns {ConditionsDocument} */
function _checked(doc) {
  if (!isDocument(doc)) throw new TypeError('condições de dívida inválidas: documento fora do esquema');
  return doc;
}

/** @param {{filePath?: string, db?: import('better-sqlite3').Database,
 *   onWarning?: (message: string) => void}} [options] `filePath` é o JSON legado */
function createConditionsStore({ filePath = DEFAULT_FILE, db, onWarning } = {}) {
  const documents = createDocumentStore({
    nome: 'condicoes-divida', versao: SCHEMA_VERSION, padrao: emptyDocument, arquivoLegado: filePath,
    db, onWarning, migrar: _checked,
  });

  /** @returns {ConditionsDocument} */
  function read() { return documents.ler(); }

  /** @param {ConditionsDocument} doc */
  function write(doc) { documents.gravar(_checked(doc)); }

  /** Leitura, `change` e gravação numa transação só.
   * @param {(doc: ConditionsDocument) => ConditionsDocument} change @returns {ConditionsDocument} */
  function update(change) { return documents.atualizar(doc => _checked(change(doc))); }

  return { filePath, read, write, update, importarLegado: documents.importarLegado };
}

const conditionsStore = createConditionsStore();

module.exports = {
  validateTerms, applyTerms, segmentsOf, nextPeriod, pendingPeriods, markPosted, isEligible,
  createConditionsStore, conditionsStore, splitEnabled, applySplitOption, extractSplitOption,
  applyExtractSplitOption, extractSplitFields, SCHEMA_VERSION, INDEX_KEYS,
};
