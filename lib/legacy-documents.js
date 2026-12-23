'use strict';
// @ts-check
// JSONs legados dos stores que moraram no banco único nesta migração: os de
// sistema (estado, preferências, push e sugestões do LLM) e os de domínio.
// `createDocumentStore` importa cada um na primeira leitura; o snapshot diário
// precisa da mesma importação mesmo quando nenhuma leitura tocou o documento
// ainda, senão um backup restaurado numa instalação vazia perderia o dado.

const fs = require('node:fs');
const path = require('node:path');
const { createDocumentStore } = require('./document-store.js');
const { createConditionsStore } = require('../actual/condicoes-divida.js');
const { createDebtContractsStore } = require('../actual/contratos-divida.js');
const { createPayslipStore } = require('../actual/holerite.js');
const { createInstallmentsStore } = require('../actual/installments-store.js');
const { createInvestmentsStore } = require('../actual/investments-store.js');
const { createFinancialProfileStore } = require('../actual/financial-profile-store.js');
const { createIdentityStore } = require('../actual/identity-store.js');
const { createConsentHealthStore } = require('../actual/consent-health-store.js');
const reconciliation = require('../actual/import-reconciliation-store.js');
const { createEmittedForecastStore } = require('../actual/projecao-emitida-store.js');
const { createScheduleOccurrencesStore } = require('../actual/schedule-occurrences.js');
const { createFgtsExtratoStore } = require('../actual/fgts-extrato-store.js');
const { createIrpfManualStore } = require('../actual/irpf-manual.js');

/** @typedef {(filePath: string, db: import('better-sqlite3').Database) => boolean} ImportarLegado */

/** @param {(options: {filePath?: string, db?: import('better-sqlite3').Database}) => {importarLegado: () => boolean}} criar
 * @returns {ImportarLegado} */
const doStore = criar => (filePath, db) => criar({ filePath, db }).importarLegado();

/** Spec do documento de sistema, carregada só na hora de importar: alguns
 * módulos importam stores que importam este arquivo. @param {() => object} spec
 * @returns {ImportarLegado} */
const doSistema = spec => (filePath, db) => createDocumentStore(
  /** @type {any} */ ({ ...spec(), db, arquivoLegado: filePath }),
).importarLegado();

/** @type {{arquivo: string, importar: ImportarLegado}[]} */
const LEGADOS = [
  // Stores de sistema (JSON que morava avulso no cache).
  { arquivo: 'state.json', importar: doSistema(() => require('./state.js').STATE_DOCUMENT) },
  { arquivo: 'preferences.json', importar: doSistema(() => require('./preferences.js').PREFERENCES_DOCUMENT) },
  {
    arquivo: 'push-subscriptions.json',
    importar: doSistema(() => require('../integrations/webpush/store.js').SUBSCRIPTIONS_DOCUMENT),
  },
  {
    arquivo: 'llm-sugestoes.json',
    importar: doSistema(() => require('../integrations/llm/suggestion-store.js').SUGGESTION_DOCUMENT),
  },
  // Stores de domínio.
  { arquivo: 'condicoes-divida.json', importar: doStore(createConditionsStore) },
  { arquivo: 'contratos-divida.json', importar: doStore(createDebtContractsStore) },
  { arquivo: 'holerites.json', importar: doStore(createPayslipStore) },
  { arquivo: 'installments.json', importar: doStore(createInstallmentsStore) },
  { arquivo: 'investments.json', importar: doStore(createInvestmentsStore) },
  { arquivo: 'financial-profiles.json', importar: doStore(createFinancialProfileStore) },
  { arquivo: 'identity-candidates.json', importar: doStore(createIdentityStore) },
  { arquivo: 'consent-health.json', importar: doStore(createConsentHealthStore) },
  {
    arquivo: 'import-reconciliation.json',
    importar: (filePath, db) => reconciliation.importarLegado(filePath, db),
  },
  { arquivo: 'projecoes-emitidas.json', importar: doStore(createEmittedForecastStore) },
  { arquivo: 'schedule-occurrences.json', importar: doStore(createScheduleOccurrencesStore) },
  { arquivo: 'fgts-extrato.json', importar: doStore(createFgtsExtratoStore) },
  { arquivo: 'irpf-manual.json', importar: doStore(createIrpfManualStore) },
];

const ARQUIVOS_LEGADOS = LEGADOS.map(({ arquivo }) => arquivo);

/** Nome do documento em `documentos`: igual ao do store, sem o `.json`. @param {string} arquivo */
const nomeDoArquivo = arquivo => path.basename(arquivo, '.json');

/** @param {import('better-sqlite3').Database} db @param {string} arquivo */
function temDocumento(db, arquivo) {
  return Boolean(db.prepare('SELECT 1 FROM documentos WHERE nome = ?').get(nomeDoArquivo(arquivo)));
}

/**
 * Importa, na conexão `db`, cada JSON legado que ainda não tem linha no banco.
 * A importação é a mesma de `createDocumentStore.ler()`: documento já gravado
 * (ou legado inválido) não é tocado. Falha de um arquivo não impede os demais.
 * @typedef {'importado'|'existente'|'invalido'|'falhou'} StatusLegado
 * @param {{cacheDir: string, db: import('better-sqlite3').Database}} options
 * @returns {{arquivo: string, status: StatusLegado}[]} resultado de cada arquivo presente
 */
function importarDocumentosLegados({ cacheDir, db }) {
  /** @type {{arquivo: string, status: StatusLegado}[]} */
  const resultados = [];
  for (const { arquivo, importar } of LEGADOS) {
    const filePath = path.join(cacheDir, arquivo);
    if (!fs.existsSync(filePath)) continue;
    try {
      const importado = importar(filePath, db);
      resultados.push({ arquivo, status: importado ? 'importado' : (temDocumento(db, arquivo) ? 'existente' : 'invalido') });
    } catch {
      resultados.push({ arquivo, status: 'falhou' });
    }
  }
  return resultados;
}

module.exports = { ARQUIVOS_LEGADOS, importarDocumentosLegados };
