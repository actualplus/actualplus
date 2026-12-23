'use strict';
// @ts-check
const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore } = require('../lib/document-store.js');

// v2: `unresolved` saiu junto com a classificação `missing`. Bump de schema, e
// não campo ignorado, porque o documento v1 em fixture sintético carrega 2085 entradas mortas —
// a leitura recusa a versão antiga e o estado recomeça limpo.
const SCHEMA_VERSION = 2;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'import-reconciliation.json');
function emptyState() {
  return { schemaVersion: SCHEMA_VERSION, lastCompleteAt: null, lastDailyObservation: null, lastEscalatedFingerprint: null };
}

/** `outcome.reason` conta o que a leitura fez com o documento.
 * @param {string} filePath JSON legado @param {{reason: string|null, unreadable: boolean}} outcome
 * @param {import('better-sqlite3').Database} [db] */
function documentsFor(filePath, outcome, db) {
  return createDocumentStore({
    nome: 'import-reconciliation', versao: SCHEMA_VERSION, padrao: emptyState, arquivoLegado: filePath,
    db, onWarning: message => { outcome.unreadable = true; require('../lib/utils.js').warn(message); },
    // Versão ANTIGA migra recomeçando do zero; versão NOVA é indisponível.
    // A assimetria é o ponto: este estado é inteiramente derivado (watermark +
    // última observação), então não há nada a preservar de um schema velho — e
    // tratá-lo como indisponível trava a camada para sempre, porque o caminho
    // de `unavailable` retorna ANTES de gravar e o documento nunca é substituído.
    // Já um schema mais NOVO que o nosso pode ser de um binário à frente; aí
    // recusar é a atitude certa, para não sobrescrever o que não entendemos.
    migrar: value => {
      const version = Number(value?.schemaVersion);
      if (!Number.isFinite(version) || version > SCHEMA_VERSION) {
        outcome.reason = 'schema-version';
        throw new TypeError('schema de reconciliação desconhecido');
      }
      if (version === SCHEMA_VERSION) return { ...emptyState(), ...value };
      outcome.reason = 'schema-migrated';
      return emptyState();
    },
  });
}

function assertState(state) {
  if (state?.schemaVersion !== SCHEMA_VERSION) throw new Error('schema de reconciliação inválido');
  return state;
}

function read(filePath = DEFAULT_FILE) {
  const outcome = { reason: null, unreadable: false };
  const state = documentsFor(filePath, outcome).ler();
  if (outcome.unreadable) return { state, available: false, reason: outcome.reason ?? 'unreadable' };
  return { state, available: true, reason: outcome.reason };
}

function write(state, filePath = DEFAULT_FILE) {
  documentsFor(filePath, { reason: null, unreadable: false }).gravar(assertState(state));
}

/** Leitura, `change` e gravação numa transação só.
 * @param {(state: any) => any} change @param {string} [filePath] */
function update(change, filePath = DEFAULT_FILE) {
  return documentsFor(filePath, { reason: null, unreadable: false })
    .atualizar(state => assertState(change(state)));
}

/** Importa o JSON legado uma vez, como a primeira leitura faria.
 * @param {string} [filePath] @param {import('better-sqlite3').Database} [db] */
function importarLegado(filePath = DEFAULT_FILE, db) {
  return documentsFor(filePath, { reason: null, unreadable: false }, db).importarLegado();
}

module.exports = { SCHEMA_VERSION, emptyState, read, write, update, importarLegado };
