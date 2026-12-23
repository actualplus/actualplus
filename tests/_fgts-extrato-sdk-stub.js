'use strict';
// Pré-carga (`node --require`) do worker do extrato do FGTS: SDK do Actual em memória.
// FGTS_STUB_EXISTING (JSON) traz o razão por conta; o que for gravado/alterado vai para
// FGTS_STUB_OUT, para o teste conferir. FGTS_STUB_DROP=1 descarta as gravações depois do
// sync (a conferência do saldo deve acusar). Nunca toca o Actual real.

const fs = require('node:fs');
const path = require('node:path');

const sdkPath = require.resolve(path.join(__dirname, '..', 'actual', 'sdk.js'));
/** @type {Record<string, any[]>} */
const rows = JSON.parse(process.env.FGTS_STUB_EXISTING || '{}');
const payees = JSON.parse(process.env.FGTS_STUB_PAYEES || '[{"id":"pay-fin","name":"Transfer : Dívida Imóvel","transfer_acct":"fin"}]');
/** @type {Array<{accountId: string, tx: any, options: any}>} */
const added = [];
/** @type {Array<{id: string, fields: any}>} */
const updated = [];
let seq = 0;

const api = {
  getTransactions: async (id, from, to) => (rows[id] ?? []).filter(t => (!from || t.date >= from) && (!to || t.date <= to)),
  updateTransaction: async (id, fields) => {
    updated.push({ id, fields });
    for (const list of Object.values(rows)) {
      const row = list.find(t => t.id === id);
      if (row) Object.assign(row, fields);
    }
  },
  getPayees: async () => payees,
  addTransactions: async (id, list, options) => {
    for (const tx of list) added.push({ accountId: id, tx, options });
    if (process.env.FGTS_STUB_DROP !== '1') {
      rows[id] = [...(rows[id] ?? []), ...list.map(tx => ({ ...tx, id: `stub-${++seq}` }))];
    }
  },
  sync: async () => {},
};

process.on('exit', () => {
  if (process.env.FGTS_STUB_OUT) fs.writeFileSync(process.env.FGTS_STUB_OUT, JSON.stringify({ added, updated }));
});
require.cache[sdkPath] = /** @type {any} */ ({
  id: sdkPath, filename: sdkPath, loaded: true, children: [], paths: [],
  exports: { loadActualAPI: async () => api, shutdown: async () => {} },
});
