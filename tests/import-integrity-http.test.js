'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

/** Troca um módulo já resolvido antes que o handler de integridade o carregue:
 * o helper padrão monta SDK, banco e backup por require, e aqui só interessa
 * qual contrato ele entrega à recuperação supervisionada. @param {string} relative @param {any} exports */
function stubModule(relative, exports) {
  const filename = require.resolve(path.join(__dirname, '..', relative));
  require.cache[filename] = /** @type {any} */ ({ id: filename, filename, loaded: true, children: [], paths: [], exports });
}

/** @type {any[]} */
let anomalies = [];
/** @type {string} */
let fingerprint = 'fp';
/** @type {any} */
let incidentArgs = null;
/** @type {any} */
let applyResult = { status: 'completed' };
/** @type {any} */
let capturedRepair = null;
/** @type {any[]} */
let addCalls = [];
let transactionFetches = 0;
/** @type {string|null} */
let accountType = 'CREDIT';

// O reparo é revalidado pelo fingerprint antes de escrever; o stub da
// recuperação devolve o incidente que o carregador entregou.
stubModule('actual/sdk.js', {
  loadActualAPI: async () => ({ addTransactions: async (accountId, transactions) => { addCalls.push({ accountId, transactions }); } }),
  loadActualAPIFromCache: async () => ({}),
  shutdown: async () => {},
});
stubModule('actual/db.js', {
  findBudgetDbPath: () => '/tmp/nao-usado.sqlite',
  withDb: fn => fn({ prepare: sql => ({ get: () => (String(sql).includes('FROM accounts') ? { pluggyId: 'p1' } : null) }) }),
});
stubModule('pluggy/transactions.js', {
  listAccountTransactions: async () => { transactionFetches++; return { transactions: [{ id: 'e1', date: '2026-09-01', amount: 12.34 }] }; },
});
stubModule('pluggy/balances.js', {
  fetchPluggyAccounts: async () => ({ accounts: new Map([['p1', { id: 'p1', type: accountType }]]), failures: new Map() }),
});
stubModule('scripts/one-off-safety.js', { backupBudgetDb: async () => '/tmp/backup', verifyBudgetBackup: async () => true });
stubModule('actual/import-reconciliation.js', {
  inspectLocalImports: () => ({ status: 'divergent', anomalies, fingerprint }),
  buildRepairIncident: args => {
    incidentArgs = args;
    if (!args.external) return null;
    return {
      id: 'a1:t1', fingerprint, checks: {}, child: { id: 't1' }, parent: { id: 'par1' },
      standalone: { date: '2026-09-01', amount: 1234, imported_id: 'e1' }, preview: {},
    };
  },
});
stubModule('actual/import-recovery.js', {
  previewRepair: async options => {
    const incident = await options.loadIncident(options.incidentId);
    return { incidentId: options.incidentId, fingerprint: incident?.fingerprint, checks: [], preview: null };
  },
  applyRepair: async options => { capturedRepair = options; return { incidentId: options.incidentId, ...applyResult }; },
});

const { handleImportIntegrityRequest } = require('../daemon/import-integrity-http.js');

/** @param {string} pathname @param {{method?:string, body?:any, fingerprint?:string}} [options] */
async function call(pathname, options = {}) {
  const body = options.body || (options.method === 'POST' ? { expectedFingerprint: 'fp', confirm: true } : null);
  const res = /** @type {any} */ ({ status: null, body: null });
  const url = new URL(pathname, 'http://test.local');
  const handled = await handleImportIntegrityRequest(
    /** @type {any} */ ({ method: options.method || 'GET' }),
    res,
    url,
    {
      authed: () => true,
      json: (response, status, value) => { response.status = status; response.body = value; },
      readJson: async () => body,
      withWriteGate: async (_response, operation) => operation(),
    },
  );
  assert.equal(handled, true);
  return res;
}

function reset() {
  anomalies = [];
  fingerprint = 'fp';
  incidentArgs = null;
  applyResult = { status: 'completed' };
  capturedRepair = null;
  addCalls = [];
  transactionFetches = 0;
  accountType = 'CREDIT';
}

test('reparo envia a data como string ISO, nunca como inteiro', async () => {
  reset();
  const res = await call('/api/import-integrity/incidents/a1%3At1/repair', { method: 'POST' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, status: 'completed' });

  await capturedRepair.addStandalone({ date: '2026-09-01', amount: 1234, imported_id: 'e1' });
  assert.equal(addCalls.length, 1);
  assert.equal(typeof addCalls[0].transactions[0].date, 'string', 'o SDK valida a data como string AAAA-MM-DD');
  assert.equal(addCalls[0].transactions[0].date, '2026-09-01');
  assert.equal(addCalls[0].transactions[0].cleared, true);
});

test('reparo reprovado devolve falha explícita sem vazar backup nem exceção', async () => {
  reset();
  applyResult = { status: 'failed', synced: true, backup: '/caminho/absoluto/backup', error: 'detalhe operacional' };
  const res = await call('/api/import-integrity/incidents/a1%3At1/repair', { method: 'POST' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: false, status: 'failed', code: 'repair_failed' });
  assert.doesNotMatch(JSON.stringify(res.body), /caminho\/absoluto|detalhe operacional/);
});

test('prévia resolve o tipo real da conta e lê o incidente uma única vez', async () => {
  reset();
  anomalies = [{ type: 'misdated-import', accountId: 'a1', transactionId: 't1', externalId: 'e1', parentId: 'par1' }];
  const res = await call('/api/import-integrity/incidents/a1%3At1?expectedFingerprint=fp');
  assert.equal(res.status, 200);
  assert.equal(incidentArgs?.accountType, 'CREDIT', 'o cartão inverte o sinal e precisa do tipo real, não do padrão BANK');
  assert.equal(transactionFetches, 1, 'a prévia não pode repetir a leitura local nem a consulta à Pluggy');
});

test('reparo entrega loadIncident à recuperação e confirma sem TypeError', async () => {
  reset();
  const res = await call('/api/import-integrity/incidents/a%3Ac/repair', { method: 'POST' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, status: 'completed' });
  assert.equal(typeof capturedRepair.loadIncident, 'function', 'applyRepair depende de loadIncident para revalidar o incidente');
  assert.equal(await capturedRepair.loadIncident('a:c'), null);
});
