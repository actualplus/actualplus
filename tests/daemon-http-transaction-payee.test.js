'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const os       = require('os');
const path     = require('path');
const fs       = require('fs');

const TMP = path.join(os.tmpdir(), `daemon-http-transaction-payee-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { startTestServer, req } = require('./_http-helpers.js');
const { createSession, makeSessionCookie } = require('../daemon/session.js');
const actual = require('../actual');
const { tryAcquireSdk } = require('../daemon/sdk-gate.js');

const PAYEES = [
  { id: 'pay-padaria', name: 'Padaria Estrela' },
  { id: 'pay-cafe', name: 'Café São João' },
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

/** Writers que registram o que receberam, como o SDK gravaria. */
function recordingWriter() {
  const resolved = [];
  const saved = [];
  const resolver = async target => {
    resolved.push(target);
    const known = PAYEES.find(p => p.id === target.payeeId);
    return known
      ? { ...known, payeeId: known.id, payeeName: known.name, dryRun: false }
      : { payeeId: 'pay-new', payeeName: target.payeeName, dryRun: false };
  };
  return {
    resolved,
    saved,
    resolver,
    writer: async (id, payeeId) => { saved.push([id, payeeId]); return { dryRun: false }; },
  };
}

function post(port, body, { authed = true } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (authed) headers.cookie = makeSessionCookie(createSession());
  return req(port, '/api/transaction-payee', {
    method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function withServer(fn) {
  const { port, stop } = await startTestServer();
  try { await fn(port); } finally { await stop(); }
}

test('GET /api/payees exige sessão e devolve o catálogo', async () => {
  await withActual({ fetchPayeeCatalog: async () => PAYEES }, () => withServer(async port => {
    assert.equal((await req(port, '/api/payees')).status, 401);
    const cookie = makeSessionCookie(createSession());
    const r = await req(port, '/api/payees', { headers: { cookie } });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, payees: PAYEES });
  }));
});

test('POST /api/transaction-payee sem sessão é 401 e não grava', async () => {
  const { saved, writer } = recordingWriter();
  await withActual({ setTransactionPayee: writer }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', payeeId: 'pay-padaria' }, { authed: false });
    assert.equal(r.status, 401);
    assert.equal(saved.length, 0);
  }));
});

test('POST /api/transaction-payee recusa corpo fora do formato {id, payeeId|payeeName}', async () => {
  const { saved, writer } = recordingWriter();
  await withActual({
    setTransactionPayee: writer,
    fetchEditLockCode: () => null,
  }, () => withServer(async port => {
    const invalid = [
      {},
      { id: 'tx1' },
      { id: '', payeeId: 'pay-padaria' },
      { id: 'tx1', payeeId: '' },
      { id: 'tx1', payeeId: 42 },
      { id: 'tx1', payeeName: '' },
      { id: 'tx1', payeeName: '   ' },
      { id: 'tx1', payeeName: 42 },
      { id: 'tx1', payeeName: 'x'.repeat(101) },
      { id: 'tx1', payeeId: 'pay-padaria', payeeName: 'Padaria Estrela' },
      { id: 'tx1', payeeId: 'pay-padaria', extra: true },
      'não é json',
    ];
    for (const body of invalid) {
      const r = await post(port, body);
      assert.equal(r.status, 400, `corpo ${JSON.stringify(body)}`);
      assert.equal(JSON.parse(r.body).ok, false);
    }
    assert.equal(saved.length, 0);
  }));
});

test('POST /api/transaction-payee devolve 400 com o motivo quando a transação não é editável', async () => {
  // Split, transferência e conta fora do orçamento não têm botão na página, mas
  // um POST direto não pode gravar neles. Transferência é a mais crítica: o
  // favorecido dela é a conta de destino.
  const { resolved, saved, resolver, writer } = recordingWriter();
  await withActual({
    resolvePayee: resolver,
    setTransactionPayee: writer,
    fetchEditLockCode: () => 'transfer',
  }, () => withServer(async port => {
    const r = await post(port, { id: 'origem', payeeName: 'Padaria Estrela' });
    assert.equal(r.status, 400);
    assert.deepEqual(JSON.parse(r.body), { ok: false, code: 'transfer', error: 'Transfer: edit in Actual.' });
    assert.equal(resolved.length, 0);
    assert.equal(saved.length, 0);
  }));
});

test('POST /api/transaction-payee grava um favorecido existente pelo ID, revalidando dentro do gate', async () => {
  const { resolved, saved, resolver, writer } = recordingWriter();
  await withActual({
    resolvePayee: resolver,
    setTransactionPayee: writer,
    fetchEditLockCode: id => {
      assert.equal(id, 'tx1');
      assert.equal(tryAcquireSdk(), null, 'a revalidação roda com o SDK já reservado');
      return null;
    },
  }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', payeeId: 'pay-padaria' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, payeeId: 'pay-padaria', payeeName: 'Padaria Estrela' });
    assert.deepEqual(resolved, [{ payeeId: 'pay-padaria' }]);
    assert.deepEqual(saved, [['tx1', 'pay-padaria']]);
  }));
});

test('POST /api/transaction-payee com nome novo repassa o nome ao resolvedor', async () => {
  const { resolved, saved, resolver, writer } = recordingWriter();
  await withActual({
    resolvePayee: resolver,
    setTransactionPayee: writer,
    fetchEditLockCode: () => null,
  }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', payeeName: '  Padaria Nova  ' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, payeeId: 'pay-new', payeeName: 'Padaria Nova' });
    assert.deepEqual(resolved, [{ payeeName: 'Padaria Nova' }]);
    assert.deepEqual(saved, [['tx1', 'pay-new']]);
  }));
});

test('POST /api/transaction-payee reaproveita um favorecido existente pelo nome', async () => {
  // O resolvedor compara sem caixa/acentos; a rota só entrega o nome aparado.
  const { saved, writer } = recordingWriter();
  await withActual({
    resolvePayee: async target => {
      assert.deepEqual(target, { payeeName: 'cafe sao joao' });
      return { payeeId: 'pay-cafe', payeeName: 'Café São João', dryRun: false };
    },
    setTransactionPayee: writer,
    fetchEditLockCode: () => null,
  }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', payeeName: 'cafe sao joao' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, payeeId: 'pay-cafe', payeeName: 'Café São João' });
    assert.deepEqual(saved, [['tx1', 'pay-cafe']]);
  }));
});

test('POST /api/transaction-payee usa a edição conjunta das parcelas quando há vínculo', async () => {
  const { saved, resolver, writer } = recordingWriter();
  const linked = { ids: ['part-1', 'part-2'], months: ['2026-07', '2026-08'], applied: 2, dryRun: false, syncPending: false };
  await withActual({
    resolvePayee: resolver,
    setTransactionPayee: writer,
    setInstallmentField: async (id, field, value) => {
      assert.deepEqual([id, field, value], ['part-2', 'payee', 'pay-padaria']);
      return linked;
    },
    fetchEditLockCode: () => null,
  }, () => withServer(async port => {
    const r = await post(port, { id: 'part-2', payeeId: 'pay-padaria' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), {
      ok: true, payeeId: 'pay-padaria', payeeName: 'Padaria Estrela', ...linked,
    });
    assert.deepEqual(saved, [], 'o lote substitui a gravação unitária');
  }));
});

test('POST /api/transaction-payee recusa favorecido de transferência pelo ID e pelo nome', async () => {
  // Nenhum dos dois pode trocar o favorecido da linha: a transação mantém o
  // favorecido anterior e o Actual não cria contrapartida em outra conta.
  const { saved, writer } = recordingWriter();
  const installments = [];
  const errors = {
    payeeId: Object.assign(new Error('favorecido inválido'), { code: 'invalidPayee' }),
    payeeName: Object.assign(new Error('favorecido de transferência'), { code: 'transferPayee' }),
  };
  await withActual({
    resolvePayee: async target => {
      throw errors[target.payeeId ? 'payeeId' : 'payeeName'];
    },
    setTransactionPayee: writer,
    setInstallmentField: async (...args) => { installments.push(args); return null; },
    fetchEditLockCode: () => null,
  }, () => withServer(async port => {
    const byId = await post(port, { id: 'tx1', payeeId: 'pay-transfer' });
    assert.equal(byId.status, 400);
    assert.deepEqual(JSON.parse(byId.body),
      { ok: false, code: 'invalidPayee', error: 'Invalid payee.' });

    const byName = await post(port, { id: 'tx1', payeeName: 'Conta Investimento' });
    assert.equal(byName.status, 400);
    assert.deepEqual(JSON.parse(byName.body),
      { ok: false, code: 'transferPayee', error: 'Transfer payee: choose another payee.' });

    assert.deepEqual(saved, [], 'a transação continua com o favorecido anterior');
    assert.deepEqual(installments, [], 'a compra parcelada também não pode ser reescrita');
  }));
});

test('POST /api/transaction-payee: favorecido inexistente é 400; erro do SDK é 500 genérico', async () => {
  const invalid = Object.assign(new Error('favorecido inválido'), { code: 'invalidPayee' });
  await withActual({
    resolvePayee: async () => { throw invalid; },
    fetchEditLockCode: () => null,
  }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', payeeId: 'pay-apagado' });
    assert.equal(r.status, 400);
    assert.deepEqual(JSON.parse(r.body), { ok: false, code: 'invalidPayee', error: 'Invalid payee.' });
  }));

  await withActual({
    resolvePayee: async () => ({ payeeId: 'pay-padaria', payeeName: 'Padaria Estrela', dryRun: false }),
    setTransactionPayee: async () => { throw new Error('detalhe interno do SDK'); },
    fetchEditLockCode: () => null,
  }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', payeeId: 'pay-padaria' });
    assert.equal(r.status, 500);
    assert.doesNotMatch(r.body, /detalhe interno/);
  }));
});

test('POST /api/transaction-payee com o SDK ocupado é 409 e não grava', async () => {
  const { saved, resolver, writer } = recordingWriter();
  await withActual({
    resolvePayee: resolver,
    setTransactionPayee: writer,
    fetchEditLockCode: () => null,
  }, () => withServer(async port => {
    const release = tryAcquireSdk();
    assert.ok(release);
    try {
      const r = await post(port, { id: 'tx1', payeeId: 'pay-padaria' });
      assert.equal(r.status, 409);
      assert.equal(saved.length, 0);
    } finally { release(); }
    const after = await post(port, { id: 'tx1', payeeId: 'pay-padaria' });
    assert.equal(after.status, 200, 'o 409 não pode deixar o gate preso');
  }));
});
