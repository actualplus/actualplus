'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

/** @param {string} relative @param {any} exports */
function stubModule(relative, exports) {
  const filename = require.resolve(path.join(__dirname, '..', relative));
  require.cache[filename] = /** @type {any} */ ({ id: filename, filename, loaded: true, children: [], paths: [], exports });
}

const state = {
  /** @type {any} */
  inspect: { status: 'ok', anomalies: [], available: true },
  /** @type {any[]} */
  children: [],
  /** @type {any[]} */
  standaloneRows: [],
  /** @type {any[]} */
  updates: [],
  /** @type {any} */
  captured: null,
};

const fakeDb = {
  prepare(sql) {
    if (String(sql).includes('parent_id=?')) return { all: () => state.children, get: () => null };
    if (String(sql).includes('financial_id=?')) return { all: () => state.standaloneRows, get: () => null };
    return { all: () => [], get: () => null };
  },
};

stubModule('actual/import-recovery.js', {
  previewRepair: async () => null,
  applyRepair: async options => { state.captured = options; return { incidentId: options.incidentId, status: 'completed' }; },
});
stubModule('actual/sdk.js', {
  loadActualAPI: async () => ({ updateTransaction: async (id, data) => { state.updates.push({ id, data }); } }),
  loadActualAPIFromCache: async () => ({}),
  shutdown: async () => {},
});
stubModule('actual/db.js', { findBudgetDbPath: () => '/tmp/nao-usado.sqlite', withDb: fn => fn(fakeDb) });
stubModule('pluggy/transactions.js', { listAccountTransactions: async () => ({ transactions: [] }) });
stubModule('scripts/one-off-safety.js', { backupBudgetDb: async () => '/tmp/backup', verifyBudgetBackup: async () => true });
stubModule('actual/import-reconciliation.js', {
  inspectLocalImports: () => state.inspect,
  buildRepairIncident: () => null,
});

const { handleImportIntegrityRequest } = require('../daemon/import-integrity-http.js');

async function captureRepair() {
  const req = /** @type {any} */ ({ method: 'POST' });
  const res = /** @type {any} */ ({ status: null, body: null });
  const handled = await handleImportIntegrityRequest(req, res, new URL('/api/import-integrity/incidents/a%3Ac/repair', 'http://test.local'), {
    authed: () => true,
    json: (response, status, body) => { response.status = status; response.body = body; },
    readJson: async () => ({ expectedFingerprint: 'fp', confirm: true }),
    withWriteGate: async (_response, operation) => operation(),
  });
  assert.equal(handled, true);
  assert.equal(res.status, 200);
  assert.ok(state.captured, 'a recuperação precisa receber as operações do reparo');
  return state.captured;
}

function reset() {
  state.inspect = { status: 'ok', anomalies: [], available: true };
  state.children = [];
  state.standaloneRows = [];
  state.updates = [];
  state.captured = null;
}

const INCIDENT = {
  id: 'a1:c1',
  child: { id: 'c1', accountId: 'a1' },
  parent: { id: 'p1' },
  standalone: { date: '2026-09-01', amount: -500, imported_id: 'ext1' },
};

test('clearChildIdentity remonta o split com favorecido de description e preserva a ordem', async () => {
  reset();
  const options = await captureRepair();
  state.children = [
    { id: 'c1', date: 20260901, amount: -500, category: 'cat-1', notes: 'nota 1', description: 'payee-1', sort_order: -2, imported_id: 'ext1', raw_synced_data: '{"id":"ext1"}' },
    { id: 'c2', date: 20260901, amount: -300, category: 'cat-2', notes: 'nota 2', description: 'payee-2', sort_order: -1, imported_id: 'ext2', raw_synced_data: '{"id":"ext2"}' },
  ];
  await options.clearChildIdentity({ id: 'c1' }, { id: 'p1' });
  assert.equal(state.updates.length, 1);
  assert.equal(state.updates[0].id, 'p1');
  assert.deepEqual(state.updates[0].data.subtransactions, [
    { id: 'c1', amount: -500, category: 'cat-1', notes: 'nota 1', payee: 'payee-1', sort_order: -2, imported_id: null, raw_synced_data: null },
    { id: 'c2', amount: -300, category: 'cat-2', notes: 'nota 2', payee: 'payee-2', sort_order: -1, imported_id: 'ext2', raw_synced_data: '{"id":"ext2"}' },
  ]);
});

test('verifyLocal recusa inspeção indisponível, anomalia remanescente e avulsa ausente', async () => {
  reset();
  const options = await captureRepair();
  state.inspect = { status: 'unavailable', anomalies: [], available: false };
  await assert.rejects(() => options.verifyLocal(INCIDENT), /inspeção local indisponível/);

  state.inspect = { status: 'divergent', anomalies: [{ transactionId: 'c1' }], available: true };
  await assert.rejects(() => options.verifyLocal(INCIDENT), /anomalia permaneceu/);

  state.inspect = { status: 'ok', anomalies: [], available: true };
  state.standaloneRows = [];
  await assert.rejects(() => options.verifyLocal(INCIDENT), /ausente ou duplicada/);
});

test('verifyLocal e verifyFinal conferem identidade única, data e valor da transação avulsa', async () => {
  reset();
  const options = await captureRepair();
  state.standaloneRows = [{ id: 'avulsa', date: 20260901, amount: -500, parent_id: null }];
  await options.verifyLocal(INCIDENT);
  await options.verifyFinal(INCIDENT);

  state.standaloneRows = [{ id: 'avulsa', date: 20260901, amount: -500 }, { id: 'duplicada', date: 20260901, amount: -500 }];
  await assert.rejects(() => options.verifyLocal(INCIDENT), /ausente ou duplicada/);

  state.standaloneRows = [{ id: 'avulsa', date: 20260901, amount: -499 }];
  await assert.rejects(() => options.verifyLocal(INCIDENT), /valor da transação avulsa divergente/);

  state.standaloneRows = [{ id: 'avulsa', date: 20260831, amount: -500 }];
  await assert.rejects(() => options.verifyLocal(INCIDENT), /data da transação avulsa divergente/);

  state.standaloneRows = [{ id: 'c1', date: 20260901, amount: -500, parent_id: 'p1' }];
  await assert.rejects(() => options.verifyFinal(INCIDENT), /identidade ainda pertence ao filho/);

  state.inspect = { status: 'unavailable', anomalies: [], available: false };
  state.standaloneRows = [{ id: 'avulsa', date: 20260901, amount: -500 }];
  await assert.rejects(() => options.verifyFinal(INCIDENT), /inspeção local indisponível/);
});
