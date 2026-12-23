'use strict';
// Pré-carga (`node --require`) do script `scripts/divida-extrato.js`: troca o SDK do
// Actual por uma conta em memória, para exercitar o --apply sem servidor. O razão
// inicial vem de DIVIDA_STUB_LEDGER (centavos, na data 2026-08-25); com
// DIVIDA_STUB_DROP=1 o lançamento "some" depois do sync (conferência deve acusar).

const path = require('node:path');

const sdkPath = require.resolve(path.join(__dirname, '..', 'actual', 'sdk.js'));
/** @type {Array<{date: string, amount: number}>} */
const entries = [{ date: '2026-08-25', amount: Number(process.env.DIVIDA_STUB_LEDGER || 0) }];

const api = {
  getTransactions: async (_id, from, to) => entries.filter(e => e.date >= from && e.date <= to),
  addTransactions: async (_id, list) => { if (process.env.DIVIDA_STUB_DROP !== '1') entries.push(...list); },
  sync: async () => {},
};
require.cache[sdkPath] = /** @type {any} */ ({
  id: sdkPath, filename: sdkPath, loaded: true, children: [], paths: [],
  exports: { loadActualAPI: async () => api, shutdown: async () => {} },
});
