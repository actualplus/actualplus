'use strict';
// @ts-check

// Último resultado COMPARÁVEL da guarda de saldo (`balanceCheck`), para as
// pendências do Dashboard e para a conciliação entre fontes: o alerta avisa na
// hora, e sem isto nenhuma página dizia depois qual conta divergia. Só o tick
// completo escreve, e só com a coleta inteira — API fora ou resposta parcial
// deixam o documento como está. Não há estado de "resolvido": quando a guarda
// volta a bater, a lista esvazia.
//
// `streak` conta checagens seguidas com a MESMA divergência (id da conta +
// centavos). É a regra dos dois ticks do alerta, guardada aqui para não
// depender dos gates de notificação, que `--no-notify` não avança.
//
// A versão 2 acrescenta `rows`: a fotografia de TODAS as contas comparadas,
// inclusive as que bateram. `drifts` continua sendo só o que alerta. O formato
// antigo (v1) é lido e migrado na leitura, sem migration de banco.

const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore } = require('../lib/document-store.js');

const SCHEMA_VERSION = 2;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'balance-check.json');

/**
 * @typedef {{id: string, name: string, kind: 'BANK'|'CREDIT', ledger: number, bank: number, diff: number}} StoredDrift
 * @typedef {{id: string, name: string, pluggyId: string, kind: 'BANK'|'CREDIT',
 *   ledger: number, bank: number, diff: number, currency: string|null,
 *   externalAsOf: string|null, deferred: boolean}} StoredRow
 * @typedef {{schemaVersion: 2, checkedAt: string, compared: number, fingerprint: string|null,
 *   streak: number, drifts: StoredDrift[], rows: StoredRow[]}} BalanceCheckDocument
 */

/** @param {unknown} value @returns {value is StoredDrift} */
function isDrift(value) {
  const d = /** @type {any} */ (value);
  return d !== null && typeof d === 'object' && typeof d.id === 'string' && typeof d.name === 'string'
    && (d.kind === 'BANK' || d.kind === 'CREDIT')
    && [d.ledger, d.bank, d.diff].every(n => Number.isSafeInteger(n));
}

/** @param {unknown} value @returns {value is StoredRow} */
function isRow(value) {
  const d = /** @type {any} */ (value);
  return d !== null && typeof d === 'object' && typeof d.id === 'string' && typeof d.name === 'string'
    && typeof d.pluggyId === 'string' && (d.kind === 'BANK' || d.kind === 'CREDIT')
    && [d.ledger, d.bank, d.diff].every(n => Number.isSafeInteger(n))
    && (d.currency === null || typeof d.currency === 'string')
    && (d.externalAsOf === null || typeof d.externalAsOf === 'string')
    && typeof d.deferred === 'boolean';
}

/** @param {unknown} value @returns {value is BalanceCheckDocument} */
function isDocument(value) {
  const d = /** @type {any} */ (value);
  return d !== null && typeof d === 'object' && d.schemaVersion === SCHEMA_VERSION
    && typeof d.checkedAt === 'string' && Number.isFinite(Date.parse(d.checkedAt))
    && Number.isSafeInteger(d.compared) && Number.isSafeInteger(d.streak)
    && (d.fingerprint === null || typeof d.fingerprint === 'string')
    && Array.isArray(d.drifts) && d.drifts.every(isDrift)
    && Array.isArray(d.rows) && d.rows.every(isRow);
}

/** Formato v1, sem a fotografia por conta. @param {unknown} value */
function isDocumentV1(value) {
  const d = /** @type {any} */ (value);
  return d !== null && typeof d === 'object' && d.schemaVersion === 1
    && typeof d.checkedAt === 'string' && Number.isFinite(Date.parse(d.checkedAt))
    && Number.isSafeInteger(d.compared) && Number.isSafeInteger(d.streak)
    && (d.fingerprint === null || typeof d.fingerprint === 'string')
    && Array.isArray(d.drifts) && d.drifts.every(isDrift);
}

/** Linha da fotografia a partir de uma divergência antiga. @param {StoredDrift} drift */
function rowFromDrift(drift) {
  return { ...drift, pluggyId: `desconhecido:${drift.id}`, currency: null,
    externalAsOf: null, deferred: false };
}

/** Normaliza uma linha vinda da checagem (campos opcionais viram null/false). @param {any} row */
function normalizeRow(row) {
  return {
    id: String(row.id), name: String(row.name), pluggyId: String(row.pluggyId ?? `desconhecido:${row.id}`),
    kind: row.kind, ledger: row.ledger, bank: row.bank, diff: row.diff,
    currency: typeof row.currency === 'string' ? row.currency : null,
    externalAsOf: typeof row.externalAsOf === 'string' ? row.externalAsOf : null,
    deferred: row.deferred === true,
  };
}

/** @param {unknown} value @param {number} versaoAntiga */
function migrar(value, versaoAntiga) {
  if (isDocument(value)) return value;
  if (isDocumentV1(value)) {
    return { .../** @type {any} */ (value), schemaVersion: SCHEMA_VERSION,
      rows: /** @type {StoredDrift[]} */ (/** @type {any} */ (value).drifts).map(rowFromDrift) };
  }
  throw new TypeError(`invalid cache document (v${versaoAntiga})`);
}

/** @param {{filePath?: string, db?: import('better-sqlite3').Database,
 *   onWarning?: (message: string) => void}} [options] `filePath` é o JSON legado */
function createBalanceCheckStore({ filePath = DEFAULT_FILE, db, onWarning } = {}) {
  const documents = createDocumentStore({
    nome: 'balance-check', versao: SCHEMA_VERSION, padrao: () => null, arquivoLegado: filePath, db, onWarning,
    migrar,
  });

  /** @returns {BalanceCheckDocument|null} `null` enquanto a guarda nunca concluiu */
  function read() { return documents.ler(); }

  /**
   * @param {{available: boolean, compared: number, fingerprint: string|null,
   *   drifts?: Array<{id: string, name: string, kind: 'BANK'|'CREDIT', ledger: number,
   *     bank: number, diff: number, pluggyId?: string, currency?: string|null,
   *     externalAsOf?: string|null, deferred?: boolean}>,
   *   deferred?: Array<{id: string, name: string, kind: 'BANK'|'CREDIT', ledger: number,
   *     bank: number, diff: number, pluggyId?: string, currency?: string|null,
   *     externalAsOf?: string|null}>,
   *   rows?: Array<{id: string, name: string, pluggyId?: string, kind: 'BANK'|'CREDIT',
   *     ledger: number, bank: number, diff: number, currency?: string|null,
   *     externalAsOf?: string|null, deferred?: boolean}>}} check
   *   saída de `checkBalanceDrift` @param {Date} now
   */
  function record(check, now) {
    if (!check.available) throw new TypeError('only a complete check is recorded');
    documents.atualizar(/** @param {BalanceCheckDocument|null} previous */ previous => {
      const same = check.fingerprint !== null && previous?.fingerprint === check.fingerprint;
      const drifts = (check.drifts ?? []).map(d => ({ id: d.id, name: d.name, kind: d.kind,
        ledger: d.ledger, bank: d.bank, diff: d.diff }));
      const rows = (check.rows ?? [
        ...(check.drifts ?? []).map(d => ({ ...d, deferred: false })),
        ...(check.deferred ?? []).map(d => ({ ...d, deferred: true })),
      ]).map(normalizeRow);
      /** @type {BalanceCheckDocument} */
      const document = {
        schemaVersion: SCHEMA_VERSION,
        checkedAt: now.toISOString(),
        compared: check.compared,
        fingerprint: check.fingerprint,
        streak: drifts.length === 0 ? 0 : same ? /** @type {BalanceCheckDocument} */ (previous).streak + 1 : 1,
        drifts,
        rows,
      };
      if (!isDocument(document)) throw new TypeError('balance check is invalid');
      return document;
    });
  }

  return { filePath, read, record };
}

const balanceCheckStore = createBalanceCheckStore();

module.exports = { createBalanceCheckStore, balanceCheckStore };
