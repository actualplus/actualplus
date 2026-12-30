'use strict';
// @ts-check

const { parentPort, workerData } = require('node:worker_threads');
const { runReadOnlyDomain } = require('../lib/escopo-leitura.js');

if (parentPort) {
  const result = runReadOnlyDomain(() => {
    // Carrega a configuração e os leitores já no escopo somente leitura.
    const { readAnnualSummary } = require('./resumo-anual.js');
    const { openReadOnlySqlite } = require('../lib/sqlite-leitura.js');
    const db = openReadOnlySqlite(workerData.dbPath);
    try { return db.transaction(() => readAnnualSummary(db, workerData.year, workerData))(); }
    finally { db.close(); }
  });
  parentPort.postMessage(result);
}
