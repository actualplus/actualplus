'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, req } = require('./_http-helpers.js');
const { createSession, makeSessionCookie } = require('../daemon/session.js');
const { tryAcquireSdk } = require('../daemon/sdk-gate.js');
const actual = require('../actual');

/** @param {{ writtenNotes?: 'absent' | Record<string, string> }} [options] */
async function withWriters(writer, fn, options = {}) {
  const { writtenNotes } = options;
  const originals = { ...actual };
  actual.fetchEditLock = () => null;
  actual.fetchEditLockCode = () => null;
  actual.readTransactionNotes = () => new Map([['part-2', '']]);
  actual.fetchCategoryCatalog = async () => [{ id: 'shopping', name: 'Compras' }];
  actual.setInstallmentField = writer;
  // A descrição ligada grava por membro: o stub materializa a operação sobre a
  // nota atual (vazia no fixture), mantendo a asserção do lote da série. Por
  // padrão devolve o mapa `notes` como o gravador real; `writtenNotes` permite
  // simular um gravador que não traz a nota escolhida.
  actual.setInstallmentNotes = async (id, apply) => {
    const notes = apply('');
    const result = await writer(id, 'notes', notes);
    if (writtenNotes === 'absent') return result;
    return { ...result, notes: writtenNotes === undefined ? { [id]: notes } : writtenNotes };
  };
  actual.setTransactionNotes = async () => assert.fail('a linked purchase cannot use the single-row writer');
  actual.setTransactionCategories = async () => assert.fail('a linked purchase cannot use the ordinary writer');
  const { port, stop } = await startTestServer();
  try { await fn(port); } finally { Object.assign(actual, originals); await stop(); }
}

function post(port, field) {
  return req(port, '/api/transaction-' + (field === 'notes' ? 'notes' : 'category'), {
    method: 'POST', headers: { 'content-type': 'application/json', cookie: makeSessionCookie(createSession()) },
    body: JSON.stringify(field === 'notes' ? { id: 'part-2', notes: 'Notebook' } : { id: 'part-2', categoryId: 'shopping' }),
  });
}

test('joint notes/category routes return all committed IDs and months under the SDK gate', async () => {
  const calls = [];
  const result = { ids: ['part-1', 'part-2', 'part-3'], months: ['2026-10', '2026-11', '2026-12'], applied: 3,
    syncPending: true, dryRun: false };
  await withWriters(async (...args) => {
    assert.equal(tryAcquireSdk(), null, 'joint revalidation and mutation share the reserved SDK');
    calls.push(args); return result;
  }, async port => {
    for (const field of ['notes', 'category']) {
      const response = await post(port, field);
      assert.equal(response.status, 200);
      assert.deepEqual(JSON.parse(response.body), {
        ok: true,
        ...(field === 'notes' ? { notes: 'Notebook', descriptionText: 'Notebook', tags: [] } : {}),
        ...result,
      });
    }
  });
  assert.deepEqual(calls, [['part-2', 'notes', 'Notebook'], ['part-2', 'category', 'shopping']]);
});

test('joint notes route falls back to the calculated note when the writer omits it', async () => {
  const result = { ids: ['part-1', 'part-2', 'part-3'], months: ['2026-10', '2026-11', '2026-12'], applied: 3,
    syncPending: true, dryRun: false };
  // Gravador real devolve `notes`; se esse mapa vier ausente (ou sem a chave da
  // parcela escolhida), a resposta não pode quebrar: usa a nota calculada.
  for (const writtenNotes of ['absent', {}]) {
    await withWriters(async () => result, async port => {
      const response = await post(port, 'notes');
      assert.equal(response.status, 200);
      assert.deepEqual(JSON.parse(response.body), {
        ok: true, notes: 'Notebook', descriptionText: 'Notebook', tags: [], ...result,
      });
    }, { writtenNotes });
  }
});

test('ambiguous purchase rejects both routes and releases SDK gate without an ordinary write', async () => {
  await withWriters(async () => { throw Object.assign(new Error('Não foi possível identificar todas as parcelas.'), { code: 'INSTALLMENT_LINK' }); }, async port => {
    for (const field of ['notes', 'category']) {
      const response = await post(port, field);
      assert.equal(response.status, 409);
      assert.match(JSON.parse(response.body).error, /parcelas/);
      const release = tryAcquireSdk(); assert.ok(release); release();
    }
  });
});
