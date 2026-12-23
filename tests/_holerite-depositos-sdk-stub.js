'use strict';
// Pré-carga (`node --require`) do worker de depósitos do holerite: SDK do Actual em memória.
// HOLERITE_STUB_EXISTING (JSON) traz lançamentos já no servidor; os gravados vão para o arquivo
// HOLERITE_STUB_OUT, para o teste conferir. Nunca toca o Actual real.

const fs = require('node:fs');
const path = require('node:path');

const sdkPath = require.resolve(path.join(__dirname, '..', 'actual', 'sdk.js'));
const existing = JSON.parse(process.env.HOLERITE_STUB_EXISTING || '{}');
/** @type {Array<{accountId: string, tx: any}>} */
const added = [];

const api = {
  getTransactions: async (id) => existing[id] ?? [],
  addTransactions: async (id, list) => { for (const tx of list) added.push({ accountId: id, tx }); },
  sync: async () => {},
};
process.on('exit', () => { if (process.env.HOLERITE_STUB_OUT) fs.writeFileSync(process.env.HOLERITE_STUB_OUT, JSON.stringify(added)); });
require.cache[sdkPath] = /** @type {any} */ ({
  id: sdkPath, filename: sdkPath, loaded: true, children: [], paths: [],
  exports: { loadActualAPI: async () => api, shutdown: async () => {} },
});
