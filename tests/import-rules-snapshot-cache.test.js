'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { handleImportRulesRequest } = require('../daemon/import-rules-http.js');
const gate = require('../daemon/sdk-gate.js');
const {
  refreshLastValidSnapshot, readLastValidSnapshot, invalidateSnapshotCache,
} = require('../daemon/import-rules-snapshot-cache.js');

function deps(overrides = {}) {
  const warnings = [];
  const loads = [];
  const read = overrides.read || (async () => ({ marker: 'fresh' }));
  return {
    warnings, loads, read,
    options: {
      read,
      tryAcquireSdk: gate.tryAcquireSdk,
      loadActualAPI: async () => { loads.push('load'); return { api: true }; },
      warn: message => warnings.push(message),
      ...overrides,
    },
  };
}

test('renova o último válido com o gate livre e solta o gate', async () => {
  const { options } = deps({ read: async () => ({ marker: 'partida' }) });
  const done = await refreshLastValidSnapshot(options);
  assert.equal(done, true);
  assert.deepEqual(readLastValidSnapshot(options.read), { marker: 'partida' });
  const release = gate.tryAcquireSdk();
  assert.equal(typeof release, 'function', 'gate liberado');
  release();
  assert.equal(readLastValidSnapshot(async () => ({})), null, 'outra função de leitura não enxerga o snapshot');
});

test('SDK ocupado mantém o anterior, sem esperar nem tocar o SDK', async () => {
  let n = 0;
  const read = async () => ({ marker: n++ === 0 ? 'anterior' : 'novo' });
  await refreshLastValidSnapshot(deps({ read }).options);
  const owner = gate.tryAcquireSdk();
  const busy = deps({ read });
  const done = await refreshLastValidSnapshot(busy.options);
  owner();
  assert.equal(done, false);
  assert.deepEqual(busy.loads, []);
  assert.deepEqual(readLastValidSnapshot(read), { marker: 'anterior' });
});

test('falha na leitura vira aviso, mantém o anterior e solta o gate', async () => {
  const stable = async () => ({ marker: 'bom' });
  await refreshLastValidSnapshot(deps({ read: stable }).options);
  invalidateSnapshotCache();
  const failing = deps({ read: stable, loadActualAPI: async () => { throw new Error('sdk caiu'); } });
  const done = await refreshLastValidSnapshot(failing.options);
  assert.equal(done, false);
  assert.equal(failing.warnings.length, 1);
  assert.match(failing.warnings[0], /sdk caiu/);
  assert.deepEqual(readLastValidSnapshot(stable), { marker: 'bom' });
  const release = gate.tryAcquireSdk();
  assert.equal(typeof release, 'function');
  release();
});

test('sem ninguém abrir a página, o snapshot da partida atende detalhes durante o tick', async () => {
  const read = async () => ({ transactions: [], marker: 'partida' });
  await refreshLastValidSnapshot(deps({ read }).options);
  const seen = [];
  const req = /** @type {any} */ (new EventEmitter());
  req.method = 'GET';
  req.headers = {};
  const res = /** @type {any} */ ({
    status: null, body: '',
    writeHead(status) { this.status = status; },
    end(body = '') { this.body = body; },
  });
  const store = {
    getProposal: id => ({
      id, status: 'new', kind: 'pre', confidence: 'high', version: 1, semanticKey: 'k',
      dependencyHash: 'h', ruleTemplate: { conditions: [] }, predicateRef: {}, evidence: [],
      metrics: {}, conflicts: [],
    }),
  };
  const helpers = {
    authed: () => true,
    readJson: async () => ({}),
    json: (response, status, payload) => { response.writeHead(status); response.end(JSON.stringify(payload)); },
    getStore: () => store,
    tickInProgress: () => true,
    tryAcquireSdk: () => { throw new Error('gate não pode ser tomado durante o tick'); },
    sdk: { loadActualAPI: async () => { throw new Error('SDK não pode ser tocado'); } },
    readHistorySnapshot: read,
    materializeProposalRule: (snapshot) => { seen.push(snapshot.marker); return { conditions: [] }; },
    resolveEvidenceSamples: () => ({ positive: [], contradictory: [] }),
    buildRulePresentation: () => ({}),
    buildConflictLabels: () => [],
  };
  const url = new URL('http://localhost/api/import-rules/proposals/details?ids=proposal-1');
  await handleImportRulesRequest(req, res, url, helpers);
  assert.equal(res.status, 200);
  assert.deepEqual(seen, ['partida']);
});

test('resultado não-objeto é lido sem revisão e preserva o último snapshot válido', async () => {
  const { readCachedSnapshot, snapshotRevision } = require('../daemon/import-rules-snapshot-cache.js');
  const valid = { transactions: [] };
  /** @type {unknown} */
  let value = valid;
  const read = async () => value;
  assert.equal(await readCachedSnapshot(read, { api: {} }), valid);
  const revision = snapshotRevision(valid);
  assert.ok(revision);
  for (const primitive of [undefined, null, false, 0, 42, '', 'snapshot', 1n, Symbol('snapshot')]) {
    invalidateSnapshotCache();
    value = primitive;
    assert.equal(await readCachedSnapshot(read, { api: {} }), primitive);
    assert.equal(snapshotRevision(primitive), undefined);
    assert.equal(readLastValidSnapshot(read), valid);
    assert.equal(snapshotRevision(valid), revision);
  }
  assert.equal(await refreshLastValidSnapshot(deps({ read }).options), false);
  assert.equal(readLastValidSnapshot(read), valid);
});
