'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const os       = require('os');
const path     = require('path');
const fs       = require('fs');

const TMP = path.join(os.tmpdir(), `daemon-http-transaction-category-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { startTestServer, req } = require('./_http-helpers.js');
const { createSession, makeSessionCookie } = require('../daemon/session.js');
const actual = require('../actual');
const { tryAcquireSdk } = require('../daemon/sdk-gate.js');

const CATALOG = [
  { id: 'cat-mercado', name: '🛒 Mercado', group: 'Gasto livre' },
  { id: 'cat-salario', name: '💼 Salário', group: 'Receitas' },
];

async function withActual(overrides, fn) {
  overrides = { setInstallmentField: async () => null, ...overrides };
  const previous = {};
  for (const [name, value] of Object.entries(overrides)) {
    previous[name] = actual[name];
    actual[name] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [name, value] of Object.entries(previous)) actual[name] = value;
  }
}

/** Writer que registra o que recebeu e aplica como o SDK aplicaria. */
function recordingWriter() {
  const calls = [];
  const writer = async items => {
    calls.push(items);
    return { applied: items, skipped: [], dryRun: false };
  };
  return { calls, writer };
}

function post(port, body, { authed = true } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (authed) headers.cookie = makeSessionCookie(createSession());
  return req(port, '/api/transaction-category', {
    method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function withServer(fn) {
  const { port, stop } = await startTestServer();
  try { await fn(port); } finally { await stop(); }
}

test('GET /api/categories exige sessão e devolve o catálogo', async () => {
  await withActual({ fetchCategoryCatalog: async () => CATALOG }, () => withServer(async port => {
    assert.equal((await req(port, '/api/categories')).status, 401);
    const cookie = makeSessionCookie(createSession());
    const r = await req(port, '/api/categories', { headers: { cookie } });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, categories: CATALOG });
  }));
});

test('POST /api/transaction-category sem sessão é 401 e não grava', async () => {
  const { calls, writer } = recordingWriter();
  await withActual({ setTransactionCategories: writer }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', categoryId: 'cat-mercado' }, { authed: false });
    assert.equal(r.status, 401);
    assert.equal(calls.length, 0);
  }));
});

test('POST /api/transaction-category recusa corpo fora do formato {id, categoryId}', async () => {
  const { calls, writer } = recordingWriter();
  await withActual({
    setTransactionCategories: writer,
    fetchEditLockCode: () => null,
  }, () => withServer(async port => {
    const invalid = [
      {},
      { id: 'tx1' },
      { id: '', categoryId: 'cat-mercado' },
      { id: 'tx1', categoryId: '' },
      { id: 'tx1', categoryId: 42 },
      { id: 'tx1', categoryId: 'cat-mercado', extra: true },
      'não é json',
    ];
    for (const body of invalid) {
      const r = await post(port, body);
      assert.equal(r.status, 400, `corpo ${JSON.stringify(body)}`);
      assert.equal(JSON.parse(r.body).ok, false);
    }
    assert.equal(calls.length, 0);
  }));
});

test('POST /api/transaction-category devolve 400 com o motivo quando a transação não é editável', async () => {
  // Falha se a rota confiar na página: split, transferência e conta fora do
  // orçamento não têm botão, mas um POST direto não pode gravar neles.
  const { calls, writer } = recordingWriter();
  await withActual({
    setTransactionCategories: writer,
    fetchEditLockCode: () => 'split',
  }, () => withServer(async port => {
    const r = await post(port, { id: 'filho', categoryId: 'cat-mercado' });
    assert.equal(r.status, 400);
    assert.deepEqual(JSON.parse(r.body), {
      ok: false, code: 'split', error: 'Split transaction: edit in Actual.',
    });
    assert.equal(calls.length, 0);
  }));
});

test('POST /api/transaction-category grava UMA transação, revalidando dentro do gate', async () => {
  const { calls, writer } = recordingWriter();
  await withActual({
    setTransactionCategories: writer,
    fetchEditLockCode: id => {
      assert.equal(id, 'tx1');
      assert.equal(tryAcquireSdk(), null, 'a revalidação roda com o SDK já reservado');
      return null;
    },
  }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', categoryId: 'cat-mercado' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true });
    assert.deepEqual(calls, [[{ id: 'tx1', categoryId: 'cat-mercado' }]]);
  }));
});

test('POST /api/transaction-category: categoria oculta ou apagada é 400; erro do SDK é 500 genérico', async () => {
  let reason = 'categoria inválida';
  await withActual({
    fetchEditLockCode: () => null,
    setTransactionCategories: async items => ({
      applied: [], skipped: [{ ...items[0], reason }], dryRun: false,
    }),
  }, () => withServer(async port => {
    const invalid = await post(port, { id: 'tx1', categoryId: 'cat-oculta' });
    assert.equal(invalid.status, 400);
    assert.deepEqual(JSON.parse(invalid.body), { ok: false, code: 'invalidCategory', error: 'Invalid category.' });

    reason = 'erro ao gravar: detalhe interno do SDK';
    const failed = await post(port, { id: 'tx1', categoryId: 'cat-mercado' });
    assert.equal(failed.status, 500);
    assert.doesNotMatch(failed.body, /detalhe interno/);
  }));
});

test('POST /api/transaction-category com o SDK ocupado é 409 e não grava', async () => {
  const { calls, writer } = recordingWriter();
  await withActual({
    setTransactionCategories: writer,
    fetchEditLockCode: () => null,
  }, () => withServer(async port => {
    const release = tryAcquireSdk();
    assert.ok(release);
    try {
      const r = await post(port, { id: 'tx1', categoryId: 'cat-mercado' });
      assert.equal(r.status, 409);
      assert.equal(calls.length, 0);
    } finally { release(); }
    const after = await post(port, { id: 'tx1', categoryId: 'cat-mercado' });
    assert.equal(after.status, 200, 'o 409 não pode deixar o gate preso');
  }));
});

test('POST /api/transaction-category propaga syncPending quando a categoria foi gravada e o sync ficou pendente', async () => {
  // Falha se a rota responder só { ok: true } e a tela disser que sincronizou.
  await withActual({
    setTransactionCategories: async items => ({ applied: items, skipped: [], dryRun: false, syncPending: true }),
    fetchEditLockCode: () => null,
  }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', categoryId: 'food' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, syncPending: true });
  }));
});
