// @ts-check
'use strict';
// Stores de propostas por fonte, cada um no banco único com o seu prefixo. Um lançamento aplicado em uma fonte
// nunca vira proposta na outra, então cada reconciliador enxerga o store da outra.
const { createProposalStore } = require('./mercado-livre-proposals');
const { createCoverageStore } = require('./amazon-coverage');
const { evaluateClaims } = require('./proposal-claims');

/** @type {{meli?: any, amazon?: any, coverage?: any}} */
const stores = {};

function cacheDir() { return require('../config/config').CACHE_DIR; }

function meliStore() {
  stores.meli ||= createProposalStore(cacheDir());
  return stores.meli;
}

function amazonStore() {
  stores.amazon ||= createProposalStore(cacheDir(), 'AMAZON_STORAGE_ERROR');
  return stores.amazon;
}

function amazonCoverage() {
  stores.coverage ||= createCoverageStore(cacheDir());
  return stores.coverage;
}

/** Lê uma vez as propostas pendentes de todos os stores e avalia as reivindicações em conjunto. Falha de leitura de
 * qualquer store propaga: ninguém decide com visão incompleta. A fonte é identificada pela posição em `stores`.
 * @param {Array<{pending: () => any[]}>} stores @returns {{claims: ReturnType<typeof evaluateClaims>, rows: any[][]}} */
function readClaims(stores) {
  const rows = stores.map(store => store.pending());
  return { claims: evaluateClaims(rows.map((group, index) => ({ source: String(index), rows: group }))), rows };
}

module.exports = { meliStore, amazonStore, amazonCoverage, readClaims };
