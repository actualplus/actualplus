'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { runTool } = require('../daemon/mcp-tool-calls.js');

const payees = [
  { id: 'a', name: 'Jardím-DoSol Mercado' },
  { id: 'b', name: 'JARDIM DO SOL MERCAD' },
  { id: 'c', name: 'COMPRA JARDIM DO SOL MERCADO 123456' },
  { id: 'd', name: 'Jardim do Sol Farmácia' },
  { id: 'e', name: 'JARDIMDOSOLMERCADO', transfer_acct: 'account' },
  { id: 'f', name: 'JARDIMDOSOLMERCADO', tombstone: 1 },
  { id: 'g', name: 'Oficina Alameda' },
  { id: 'h', name: 'Oficina Alameda Norte' },
  { id: 'i', name: 'Oficina Alameda Sul' },
];
const snapshot = () => payees.map(payee => ({ ...payee,
  transactionCount: payee.id === 'c' ? 5 : 1, ruleCount: payee.id === 'b' ? 2 : 0 }));

test('agrupa equivalentes e truncados, omite transferência e prefixo ambíguo', () => {
  const { groupDuplicatePayees } = require('../actual/payee-duplicates.js');
  const groups = groupDuplicatePayees(snapshot());
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].payees.map(p => p.id), ['c', 'a', 'b']);
  assert.equal(groups[0].keepId, 'c');
  assert.deepEqual(groups[0].reasons, ['mesmo-nome', 'prefixo']);
  assert.equal(groups[0].payees[2].ruleCount, 2);
});

test('reconhece abreviação de restaurante e nome composto sem espaços', () => {
  const { groupDuplicatePayees } = require('../actual/payee-duplicates.js');
  const usage = ['Pescadores', 'REST. DOS PESCADORE', 'Restaurante dos Pescadores',
    'BistroHappyHour', 'BISTRO HAPPY HOUR CH'].map((name, index) =>
    ({ id: String(index), name, transactionCount: 1, ruleCount: 0 }));
  assert.deepEqual(groupDuplicatePayees(usage).map(group => group.payees.map(p => p.id)),
    [['0', '1', '2'], ['3', '4']]);
});

function seedSplitUsage(db) {
  db.exec(`
      CREATE TABLE payees (id, name, transfer_acct, tombstone);
      CREATE TABLE transactions (id, description, tombstone, isChild, parent_id);
      CREATE TABLE payee_mapping (id, targetId);
      CREATE TABLE rules (id, conditions, actions, tombstone);
      INSERT INTO payees VALUES ('a', 'Jardim do Sol', NULL, 0), ('b', 'JARDIM DO SOL', NULL, 0);
      INSERT INTO payee_mapping VALUES ('antigo', 'a'), ('alias-b', 'b');
      INSERT INTO transactions VALUES
        ('split-1', 'antigo', 0, 0, NULL),
        ('filho-1', 'a', 0, 1, 'split-1'),
        ('filho-2', 'antigo', 0, 1, 'split-1'),
        ('filho-3', 'alias-b', 0, 1, 'split-1'),
        ('split-2', NULL, 0, NULL, NULL),
        ('filho-4', 'b', 0, 1, 'split-2'),
        ('filho-removido', 'a', 1, 1, 'split-2'),
        ('removido', 'a', 1, 0, NULL);
      INSERT INTO rules VALUES
        ('r1', '[{"field":"description","op":"oneOf","value":["antigo","a"]}]',
          '[{"field":"payee","op":"set","value":"a"}]', 0),
        ('r2', '[]', '[{"field":"notes","op":"set","value":"a"}]', 0),
        ('r3', '[]', '[{"field":"payee","op":"set","value":"a"}]', 1);
  `);
}

test('deduplica o uso por favorecido canônico e lançamento raiz, incluindo filhos', () => {
  const { groupDuplicatePayees, readPayeeUsage } = require('../actual/payee-duplicates.js');
  const db = new DatabaseSync(':memory:');
  try {
    seedSplitUsage(db);
    const [group] = groupDuplicatePayees(readPayeeUsage(db));
    assert.equal(group.keepId, 'b');
    assert.deepEqual(group.payees.map(({ id, transactionCount, ruleCount }) =>
      [id, transactionCount, ruleCount]), [['b', 2, 0], ['a', 1, 1]]);
  } finally { db.close(); }
});

test('rejeita a confirmação se o uso mudar em um filho de split', async t => {
  const { mergeDuplicatePayees } = require('../actual/payee-duplicates.js');
  const sdk = require('../actual/sdk.js');
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  try {
    seedSplitUsage(db);
    t.mock.method(require('../actual/db.js'), 'withDb', read => read(db));
    t.mock.method(sdk, 'getDryRun', () => true);
    const input = { targetId: 'b', mergeIds: ['a'] };
    const { preview } = await mergeDuplicatePayees(input);
    db.exec("UPDATE transactions SET description = 'a' WHERE id = 'filho-4'");
    await assert.rejects(mergeDuplicatePayees({ ...input, dryRun: false, preview }), /preview_changed/);
  } finally { db.close(); }
});

test('exige nova prévia se a inicialização do SDK mudar o uso do favorecido', async t => {
  const { mergeDuplicatePayees } = require('../actual/payee-duplicates.js');
  const sdk = require('../actual/sdk.js');
  const Database = require('better-sqlite3');
  const db = new Database(':memory:');
  t.after(() => db.close());
  seedSplitUsage(db);
  t.mock.method(require('../actual/db.js'), 'withDb', read => read(db));
  const mergePayees = t.mock.fn(async () => {});
  t.mock.method(sdk, 'loadActualAPI', async () => {
    db.exec("INSERT INTO transactions VALUES ('novo', 'a', 0, 0, NULL)");
    return {
      getPayees: async () => db.prepare('SELECT id, name, transfer_acct FROM payees').all(),
      mergePayees,
      sync: async () => {},
    };
  });

  const input = { targetId: 'b', mergeIds: ['a'] };
  const { preview } = await mergeDuplicatePayees(input);
  await assert.rejects(mergeDuplicatePayees({ ...input, dryRun: false, preview }), /preview_changed/);
  assert.equal(mergePayees.mock.callCount(), 0);
  const refreshed = await mergeDuplicatePayees(input);
  assert.equal(refreshed.payees[1].transactionCount, 2);
  assert.notEqual(refreshed.preview, preview);
});

test('ensaio é somente leitura e a confirmação executa uma chamada de junção ao SDK', async t => {
  const duplicates = require('../actual/payee-duplicates.js');
  const sdk = require('../actual/sdk.js');
  const calls = [];
  t.mock.method(require('../actual/db.js'), 'withDb', () => snapshot());
  const load = t.mock.method(sdk, 'loadActualAPI', async () => ({
    getPayees: async () => payees,
    mergePayees: async (...args) => { calls.push(args); },
    sync: async () => {},
  }));
  const input = { targetId: 'c', mergeIds: ['b', 'a'] };
  const preview = await duplicates.mergeDuplicatePayees(input);
  assert.equal(preview.dryRun, true);
  assert.equal(preview.payees.length, 3);
  assert.equal(load.mock.callCount(), 0);
  await assert.rejects(duplicates.mergeDuplicatePayees({ ...input, dryRun: false }), /preview_required/);
  await assert.rejects(duplicates.mergeDuplicatePayees({ ...input, dryRun: false, preview: '0'.repeat(64) }), /preview_changed/);
  assert.deepEqual(calls, []);
  const result = await duplicates.mergeDuplicatePayees({ ...input, dryRun: false, preview: preview.preview });
  assert.equal(result.dryRun, false);
  assert.deepEqual(calls, [['c', ['a', 'b']]]);
});

test('MCP publica apenas a leitura dos grupos', async () => {
  const groups = [{ keepId: 'a', reasons: ['mesmo-nome'], payees: [] }];
  const result = await runTool({ payeeDuplicates: () => ({ groups }) }, 'favorecidos_duplicados', {});
  assert.deepEqual(result.groups, groups);
  await assert.rejects(runTool({}, 'favorecidos_duplicados', { dryRun: false }), /invalid_arguments/);
});

test('rotas exigem sessão e a junção só é confirmada por POST', async t => {
  const { startTestServer, req } = require('./_http-helpers.js');
  const { createSession, makeSessionCookie } = require('../daemon/session.js');
  t.mock.method(require('../actual/db.js'), 'withDb', () => snapshot());
  const { port, stop } = await startTestServer();
  try {
    const base = '/api/payees/duplicates';
    const merge = '/api/payees/merge';
    const headers = { cookie: makeSessionCookie(createSession()), 'content-type': 'application/json' };
    const body = JSON.stringify({ targetId: 'c', mergeIds: ['b'] });
    assert.equal((await req(port, base)).status, 401);
    assert.equal((await req(port, merge, { method: 'POST', body })).status, 401);
    assert.equal((await req(port, merge, { headers })).status, 404);
    const listing = await req(port, base, { headers });
    assert.equal(listing.status, 200);
    assert.equal(JSON.parse(listing.body).groups[0].keepId, 'c');
    const preview = await req(port, merge, { method: 'POST', headers, body });
    assert.equal(preview.status, 200);
    assert.equal(JSON.parse(preview.body).dryRun, true);
  } finally { await stop(); }
});

test('SDK local redireciona lançamentos e regras ao confirmar a junção', async t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const api = require('@actual-app/api');
  const sdk = require('../actual/sdk.js');
  const { mergeDuplicatePayees } = require('../actual/payee-duplicates.js');
  const dataDir = fs.mkdtempSync(path.join(process.env.ACTUALPLUS_CACHE_DIR, 'actual-sdk-'));
  await api.init({ dataDir });
  try {
    let targetId, sourceId, accountId, ruleId;
    await api.runImport('Orçamento sintético', async () => {
      targetId = await api.createPayee({ name: 'Papelaria Aurora' });
      sourceId = await api.createPayee({ name: 'PAPELARIA AUROR' });
      accountId = await api.createAccount({ name: 'Conta Exemplo', offbudget: false, closed: false });
      await api.addTransactions(accountId, [
        { date: '2026-06-10', amount: -1000, payee: sourceId },
        { date: '2026-06-11', amount: -1000, payee: targetId },
      ]);
      const rule = await api.createRule({ stage: 'pre', conditionsOp: 'and',
        conditions: [{ field: 'imported_payee', op: 'is', value: 'PAPELARIA AUROR' }],
        actions: [{ field: 'payee', op: 'set', value: sourceId }] });
      ruleId = rule.id;
    });
    const budgetDir = fs.readdirSync(dataDir).find(entry => fs.existsSync(path.join(dataDir, entry, 'db.sqlite')));
    assert.ok(budgetDir);
    await api.loadBudget(budgetDir);
    const Database = require('better-sqlite3');
    t.mock.method(require('../actual/db.js'), 'withDb', read => {
      const db = new Database(path.join(dataDir, budgetDir, 'db.sqlite'), { readonly: true });
      try { return read(db); } finally { db.close(); }
    });
    t.mock.method(sdk, 'loadActualAPI', async () => ({ ...api, sync: async () => { throw new Error('offline'); } }));

    const input = { targetId, mergeIds: [sourceId] };
    const preview = await mergeDuplicatePayees(input);
    assert.equal(preview.payees[1].ruleCount, 1);
    assert.equal(preview.payees[1].transactionCount, 1);
    assert.ok((await api.getPayees()).some(payee => payee.id === sourceId));
    assert.ok((await api.getTransactions(accountId, '2026-06-10', '2026-06-11')).some(tx => tx.payee === sourceId));

    const result = await mergeDuplicatePayees({ ...input, dryRun: false, preview: preview.preview });
    assert.equal(result.dryRun, false);
    assert.equal(result.syncPending, true);
    assert.ok(!(await api.getPayees()).some(payee => payee.id === sourceId));
    const transactions = await api.getTransactions(accountId, '2026-06-10', '2026-06-11');
    assert.deepEqual(transactions.map(tx => tx.payee), [targetId, targetId]);
    const rule = (await api.getRules()).find(entry => entry.id === ruleId);
    assert.equal(rule.actions[0].value, targetId);
  } finally { await api.shutdown(); }
});
