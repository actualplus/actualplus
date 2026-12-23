'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const api = require('@actual-app/api');
const { resolveInstallmentEdit } = require('../actual/parcelas.js');
const { writeInstallmentField, writeInstallmentNotes } = require('../actual/parcelas-edit.js');
const { addTag, removeTag } = require('../actual/tags.js');
const { importedPayload } = require('./_pluggy-import.js');

async function assertManualReview(engine, dbPath, categoryId) {
  const apiEntry = require.cache[require.resolve('@actual-app/api')];
  const original = apiEntry.exports;
  const config = require('../config/config.js');
  const originalPath = config.actualBudget.directDbPath;
  try {
    apiEntry.exports = { ...api, init: async () => engine, downloadBudget: async () => {}, sync: async () => {} };
    config.actualBudget.directDbPath = dbPath;
    const sdk = require('../actual/sdk.js');
    const result = await sdk.setTransactionCategories([{ id: 'part-2', categoryId }, { id: 'part-3', categoryId }]);
    assert.deepEqual(result.applied.map(item => item.id).sort(), ['part-1', 'part-2', 'part-3'], 'manual review writes a purchase once');
    const conflict = await sdk.setTransactionCategories([{ id: 'part-1', categoryId }, { id: 'part-3', categoryId: 'different-category' }]);
    assert.equal(conflict.applied.length, 0);
    assert.equal(conflict.skipped.length, 2);
  } finally { apiEntry.exports = original; config.actualBudget.directDbPath = originalPath; }
}

test('real Actual engine: joint edit persists all rows and CRDT messages roll back on second-row failure', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-installments-engine-'));
  let db;
  let engine;
  try {
    engine = await api.init({ dataDir: dir });
    let accountId, categoryId;
    await engine.send('create-budget', { budgetName: 'Synthetic installment test', avoidUpload: true });
    {
      accountId = await api.createAccount({ name: 'Synthetic Card' });
      const groupId = await api.createCategoryGroup({ name: 'Synthetic Expenses' });
      categoryId = await api.createCategory({ name: 'Synthetic Shopping', group_id: groupId });
      await api.addTransactions(accountId, [1, 2, 3].map(number => ({ id: 'part-' + number,
        date: `2026-${String(number + 9).padStart(2, '0')}-10`, amount: -20000,
        notes: 'Original note', raw_synced_data: JSON.stringify(importedPayload({ id: 'pluggy-' + number,
          date: '2026-10-10T03:00:00.000Z', description: `SYNTHETIC STORE ${number}/3`, amount: 200,
          creditCardMetadata: { installmentNumber: number, totalInstallments: 3, purchaseDate: '2026-10-10T03:00:00.000Z' } })),
      })));
    }
    const budget = (await api.getBudgets()).find(item => item.id);
    const localApi = { ...api, sync: async () => {} }; // Network is outside this local engine test.
    db = new Database(path.join(dir, budget.id, 'db.sqlite'));
    const expected = resolveInstallmentEdit((await api.getTransactions(accountId, '2026-01-01', '2027-01-01'))
      .map(row => ({ ...row, accountId: row.account })), 'part-2');
    assert.ok(expected, 'fixture must exercise the real metadata path');
    const result = await writeInstallmentField(localApi, engine, expected, 'part-2', 'notes', 'Shared note');
    assert.deepEqual(result.ids.sort(), ['part-1', 'part-2', 'part-3']);
    assert.deepEqual((await api.getTransactions(accountId, '2026-01-01', '2027-01-01')).map(row => row.notes),
      ['Shared note', 'Shared note', 'Shared note']);
    const cleared = await writeInstallmentField(localApi, engine, expected, 'part-2', 'notes', '');
    assert.deepEqual(cleared.ids.sort(), ['part-1', 'part-2', 'part-3']);
    assert.ok((await api.getTransactions(accountId, '2026-01-01', '2027-01-01')).every(row => !row.notes),
      'nota vazia é permitida na série');
    await assert.rejects(writeInstallmentField(localApi, engine, expected, 'part-1', 'category', ''),
      { code: 'INSTALLMENT_INPUT' }, 'categoria continua exigindo valor');
    await writeInstallmentField(localApi, engine, expected, 'part-2', 'notes', 'Shared note');
    await writeInstallmentField(localApi, engine, expected, 'part-3', 'category', categoryId);
    assert.ok((await api.getTransactions(accountId, '2026-01-01', '2027-01-01')).every(row => row.category === categoryId));
    const payeeId = await api.createPayee({ name: 'Synthetic Payee' });
    await writeInstallmentField(localApi, engine, expected, 'part-1', 'payee', payeeId);
    assert.ok((await api.getTransactions(accountId, '2026-01-01', '2027-01-01')).every(row => row.payee === payeeId));
    await assert.rejects(writeInstallmentField(localApi, engine, expected, 'part-1', 'payee', 'deleted-payee'),
      { code: 'INSTALLMENT_INPUT' });
    await assertManualReview(engine, path.join(dir, budget.id, 'db.sqlite'), categoryId);
    await assert.rejects(writeInstallmentField(localApi, engine, expected, 'part-1', 'category', 'deleted-category'),
      { code: 'INSTALLMENT_INPUT' });
    await assert.rejects(writeInstallmentField({ ...localApi, sync: async () => { throw new Error('offline before commit'); } },
      engine, expected, 'part-1', 'notes', 'Never written'), /offline before commit/);
    let syncCalls = 0;
    const pending = await writeInstallmentField({ ...localApi, sync: async () => {
      if (++syncCalls === 2) throw new Error('offline after commit');
    } }, engine, expected, 'part-1', 'notes', 'Committed offline');
    assert.equal(pending.syncPending, true);
    assert.ok((await api.getTransactions(accountId, '2026-01-01', '2027-01-01')).every(row => row.notes === 'Committed offline'));
    const messagesBefore = db.prepare('SELECT COUNT(*) AS n FROM messages_crdt').get().n;
    const before = db.prepare('SELECT * FROM transactions ORDER BY id').all();
    db.exec(`CREATE TRIGGER fail_second_installment BEFORE UPDATE OF notes ON transactions
      WHEN NEW.id = 'part-2' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;`);
    await assert.rejects(writeInstallmentField(localApi, engine, expected, 'part-1', 'notes', 'Must roll back'),
      error => /** @type {any} */ (error).meta?.error?.message === 'synthetic failure');
    assert.deepEqual(db.prepare('SELECT * FROM transactions ORDER BY id').all(), before, 'all transaction fields roll back');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages_crdt').get().n, messagesBefore, 'no partial CRDT messages');
    db.exec('DROP TRIGGER fail_second_installment');
    const retry = await writeInstallmentField(localApi, engine, expected, 'part-1', 'notes', 'Retry entire purchase');
    assert.equal(retry.applied, 3);
    const dry = await writeInstallmentField(localApi, engine, expected, 'part-1', 'notes', 'Dry run', { dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.ok((await api.getTransactions(accountId, '2026-01-01', '2027-01-01')).every(row => row.notes === 'Retry entire purchase'));
    await api.deleteTransaction('part-3');
    await assert.rejects(writeInstallmentField(localApi, engine, expected, 'part-1', 'notes', 'Partial purchase'),
      { code: 'INSTALLMENT_LINK' });
    assert.ok((await api.getTransactions(accountId, '2026-01-01', '2027-01-01')).every(row => row.notes === 'Retry entire purchase'));
  } finally {
    db?.close();
    // Teste do motor local, sem rede: o `shutdown()` do SDK 26.11 sincroniza antes
    // de fechar e a gravação de prefs disparada pelo sync não é aguardada por ele,
    // podendo cair no diretório já removido. Fechar o orçamento direto mantém o
    // teardown determinístico sem antecipar o caminho de rede.
    try { await engine?.send('close-budget'); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('real Actual engine: tag aplicada à nota atual de cada parcela, sem regravar a inalterada', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-installment-notes-'));
  let engine;
  try {
    engine = await api.init({ dataDir: dir });
    let accountId;
    await engine.send('create-budget', { budgetName: 'Synthetic installment notes', avoidUpload: true });
    accountId = await api.createAccount({ name: 'Synthetic Card' });
    await api.addTransactions(accountId, [1, 2].map(number => ({ id: 'part-' + number,
      date: `2026-${String(number + 9).padStart(2, '0')}-10`, amount: -20000,
      notes: number === 1 ? 'shop #travel' : 'shop #work',
      raw_synced_data: JSON.stringify(importedPayload({ id: 'pluggy-' + number,
        date: '2026-10-10T03:00:00.000Z', description: `SYNTHETIC STORE ${number}/2`, amount: 200,
        creditCardMetadata: { installmentNumber: number, totalInstallments: 2, purchaseDate: '2026-10-10T03:00:00.000Z' } })),
    })));
    const localApi = { ...api, sync: async () => {} };
    const batches = [];
    const spyEngine = { send: async (name, payload) => {
      if (name === 'transactions-batch-update') batches.push(payload);
      return engine.send(name, payload);
    } };
    const notesOf = async () => (await api.getTransactions(accountId, '2026-01-01', '2027-01-01'))
      .sort((a, b) => a.date.localeCompare(b.date)).map(row => row.notes);
    const expected = resolveInstallmentEdit((await api.getTransactions(accountId, '2026-01-01', '2027-01-01'))
      .map(row => ({ ...row, accountId: row.account })), 'part-1');
    assert.ok(expected, 'fixture must exercise the real metadata path');

    const added = await writeInstallmentNotes(localApi, spyEngine, expected, 'part-1', notes => addTag(notes, 'food'));
    assert.equal(added.applied, 2);
    assert.deepEqual([...added.ids].sort(), ['part-1', 'part-2']);
    assert.deepEqual(added.notes, { 'part-1': 'shop #travel #food', 'part-2': 'shop #work #food' },
      'o gravador devolve a nota final de cada membro');
    assert.deepEqual(await notesOf(), ['shop #travel #food', 'shop #work #food'],
      'a tag entra na nota ATUAL de cada parcela');
    assert.deepEqual([...batches.at(-1).updated].sort((a, b) => a.id.localeCompare(b.id)), [
      { id: 'part-1', notes: 'shop #travel #food' }, { id: 'part-2', notes: 'shop #work #food' },
    ]);

    const removed = await writeInstallmentNotes(localApi, spyEngine, expected, 'part-2', notes => removeTag(notes, 'travel'));
    assert.deepEqual(removed.ids, ['part-1'], 'só a parcela que tem a tag é regravada');
    assert.equal(removed.applied, 1);
    assert.deepEqual(removed.notes, { 'part-1': 'shop #food', 'part-2': 'shop #work #food' },
      'membro inalterado também aparece com a nota final');
    assert.deepEqual(batches.at(-1).updated, [{ id: 'part-1', notes: 'shop #food' }]);
    assert.deepEqual(await notesOf(), ['shop #food', 'shop #work #food']);

    const batchesBefore = batches.length;
    const noop = await writeInstallmentNotes(localApi, spyEngine, expected, 'part-2', notes => notes);
    assert.equal(noop.applied, 0);
    assert.deepEqual(noop.ids, []);
    assert.deepEqual(noop.months, []);
    assert.equal(batches.length, batchesBefore, 'nenhuma parcela inalterada é enviada ao motor');

    const second = await writeInstallmentNotes(localApi, spyEngine, expected, 'part-2', notes => removeTag(notes, 'work'));
    assert.equal(second.applied, 1);
    assert.deepEqual(second.ids, ['part-2']);
    assert.deepEqual(await notesOf(), ['shop #food', 'shop #food'],
      'remover só mexe em quem tem a tag');

    const offline = { ...localApi, sync: async () => { throw new Error('sync reservado ao lote'); } };
    const deferred = await writeInstallmentNotes(offline, spyEngine, expected, 'part-1',
      notes => addTag(notes, 'batch'), { deferSync: true });
    assert.equal(deferred.applied, 2);
    assert.deepEqual(await notesOf(), ['shop #food #batch', 'shop #food #batch']);
    await api.deleteTransaction('part-2');
    await assert.rejects(writeInstallmentNotes(offline, spyEngine, expected, 'part-1',
      notes => addTag(notes, 'invalid'), { deferSync: true }), { code: 'INSTALLMENT_LINK' });
    assert.deepEqual(await notesOf(), ['shop #food #batch']);
  } finally {
    try { await engine?.send('close-budget'); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
