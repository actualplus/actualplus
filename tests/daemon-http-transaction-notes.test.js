'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const os       = require('os');
const path     = require('path');
const fs       = require('fs');

const TMP = path.join(os.tmpdir(), `daemon-http-transaction-notes-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { startTestServer, req } = require('./_http-helpers.js');
const { createSession, makeSessionCookie } = require('../daemon/session.js');
const actual = require('../actual');
const { tryAcquireSdk } = require('../daemon/sdk-gate.js');

async function withActual(overrides, fn) {
  overrides = {
    setInstallmentField: async () => null,
    setInstallmentNotes: async () => null,
    readTransactionNotes: () => new Map(),
    ...overrides,
  };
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

/** Writer que registra o que recebeu, como o SDK gravaria. */
function recordingWriter() {
  const calls = [];
  const writer = async (id, notes) => {
    calls.push([id, notes]);
    return { dryRun: false };
  };
  return { calls, writer };
}

function post(port, body, { authed = true } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (authed) headers.cookie = makeSessionCookie(createSession());
  return req(port, '/api/transaction-notes', {
    method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function withServer(fn) {
  const { port, stop } = await startTestServer();
  try { await fn(port); } finally { await stop(); }
}

test('POST /api/transaction-notes sem sessão é 401 e não grava', async () => {
  const { calls, writer } = recordingWriter();
  await withActual({ setTransactionNotes: writer }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', notes: 'Padaria' }, { authed: false });
    assert.equal(r.status, 401);
    assert.equal(calls.length, 0);
  }));
});

test('POST /api/transaction-notes recusa corpo fora do formato e descrição vazia ou longa', async () => {
  // Vazio é recusado porque o bank sync preencheria a nota de novo com o texto
  // do banco: a tela mostraria uma edição que não dura.
  const { calls, writer } = recordingWriter();
  await withActual({
    setTransactionNotes: writer,
    fetchEditLockCode: () => null,
  }, () => withServer(async port => {
    const invalid = [
      {},
      { id: 'tx1' },
      { id: '', notes: 'Padaria' },
      { id: 'tx1', notes: '' },
      { id: 'tx1', notes: '   ' },
      { id: 'tx1', notes: 42 },
      { id: 'tx1', notes: 'x'.repeat(501) },
      { id: 'tx1', notes: 'Padaria', extra: true },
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

test('POST /api/transaction-notes devolve 400 com o motivo quando a transação não é editável', async () => {
  // Falha se a rota confiar na página: split, transferência e conta fora do
  // orçamento não têm botão, mas um POST direto não pode gravar neles.
  const { calls, writer } = recordingWriter();
  await withActual({
    setTransactionNotes: writer,
    fetchEditLockCode: () => 'transfer',
  }, () => withServer(async port => {
    const r = await post(port, { id: 'origem', notes: 'Reserva' });
    assert.equal(r.status, 400);
    assert.deepEqual(JSON.parse(r.body), { ok: false, code: 'transfer', error: 'Transfer: edit in Actual.' });
    assert.equal(calls.length, 0);
  }));
});

test('POST /api/transaction-notes grava a descrição aparada, revalidando dentro do gate', async () => {
  const { calls, writer } = recordingWriter();
  await withActual({
    setTransactionNotes: writer,
    fetchEditLockCode: id => {
      assert.equal(id, 'tx1');
      assert.equal(tryAcquireSdk(), null, 'a revalidação roda com o SDK já reservado');
      return null;
    },
  }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', notes: '  Padaria do bairro  ' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, notes: 'Padaria do bairro', descriptionText: 'Padaria do bairro', tags: [] });
    assert.deepEqual(calls, [['tx1', 'Padaria do bairro']]);
  }));
});

test('POST /api/transaction-notes reacrescenta as tags vigentes ao texto editado', async () => {
  const { calls, writer } = recordingWriter();
  await withActual({
    setTransactionNotes: writer,
    fetchEditLockCode: () => null,
    readTransactionNotes: () => new Map([['tx1', 'café #viagem #trabalho']]),
  }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', notes: '  padaria do bairro  ' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), {
      ok: true,
      notes: 'padaria do bairro #viagem #trabalho',
      descriptionText: 'padaria do bairro',
      tags: ['viagem', 'trabalho'],
    });
    assert.deepEqual(calls, [['tx1', 'padaria do bairro #viagem #trabalho']]);
  }));
});

test('POST /api/transaction-notes preserva tag vigente acima do limite de entrada', async () => {
  const { calls, writer } = recordingWriter();
  const longTag = 'x'.repeat(65);
  await withActual({
    setTransactionNotes: writer,
    fetchEditLockCode: () => null,
    readTransactionNotes: () => new Map([['tx1', `café #${longTag}`]]),
  }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', notes: 'padaria' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), {
      ok: true,
      notes: `padaria #${longTag}`,
      descriptionText: 'padaria',
      tags: [longTag],
    });
    assert.deepEqual(calls, [['tx1', `padaria #${longTag}`]]);
  }));
});

test('POST /api/transaction-notes aceita texto vazio quando as tags mantêm a nota não vazia', async () => {
  const { calls, writer } = recordingWriter();
  await withActual({
    setTransactionNotes: writer,
    fetchEditLockCode: () => null,
    readTransactionNotes: () => new Map([['tx1', '#viagem']]),
  }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', notes: '' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), {
      ok: true, notes: '#viagem', descriptionText: '', tags: ['viagem'],
    });
    assert.deepEqual(calls, [['tx1', '#viagem']]);
  }));
});

test('POST /api/transaction-notes aceita exatamente 500 caracteres', async () => {
  const { calls, writer } = recordingWriter();
  await withActual({
    setTransactionNotes: writer,
    fetchEditLockCode: () => null,
  }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', notes: 'x'.repeat(500) });
    assert.equal(r.status, 200);
    assert.equal(calls.length, 1);
  }));
});

test('POST /api/transaction-notes preserva as tags de cada parcela na descrição propagada', async () => {
  const applied = [];
  const linked = { ids: ['tx1', 'tx2'], months: ['2026-07', '2026-08'], applied: 2, syncPending: false };
  await withActual({
    fetchEditLockCode: () => null,
    setTransactionNotes: async () => { throw new Error('não pode cair no gravador avulso'); },
    setInstallmentNotes: async (id, apply) => {
      const written = { tx1: apply('café #viagem'), tx2: apply('café #trabalho') };
      applied.push([id, written.tx1, written.tx2]);
      return { ...linked, notes: written };
    },
    readTransactionNotes: () => new Map([['tx1', 'café #viagem']]),
  }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', notes: 'padaria' });
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body);
    assert.deepEqual(applied, [['tx1', 'padaria #viagem', 'padaria #trabalho']],
      'o texto novo entra em cada parcela com as tags que ela já tinha');
    assert.equal(body.notes, 'padaria #viagem', 'resposta descreve a parcela escolhida');
    assert.deepEqual(body.ids, ['tx1', 'tx2']);
    assert.deepEqual(body.months, ['2026-07', '2026-08']);
  }));
});

test('POST /api/transaction-notes devolve a nota pós-sync da parcela vinculada', async () => {
  // A nota da parcela mudou em outro aparelho depois do snapshot: a resposta
  // deve trazer o que o gravador escreveu, com as tags da nota atual.
  await withActual({
    fetchEditLockCode: () => null,
    setTransactionNotes: async () => { throw new Error('não pode cair no gravador avulso'); },
    setInstallmentNotes: async (id, apply) => ({
      ids: ['tx1', 'tx2'], months: ['2026-07', '2026-08'], applied: 1, syncPending: false,
      notes: { tx1: apply('café #trabalho'), tx2: 'outra #viagem' },
    }),
    readTransactionNotes: () => new Map([['tx1', 'café #viagem']]),
  }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', notes: 'padaria' });
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body);
    assert.equal(body.notes, 'padaria #trabalho');
    assert.equal(body.descriptionText, 'padaria');
    assert.deepEqual(body.tags, ['trabalho']);
    assert.doesNotMatch(r.body, /outra #viagem/, 'a resposta não expõe as notas das outras parcelas');
  }));
});

test('POST /api/transaction-notes: erro do SDK é 500 genérico', async () => {
  await withActual({
    fetchEditLockCode: () => null,
    setTransactionNotes: async () => { throw new Error('detalhe interno do SDK'); },
  }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', notes: 'Padaria' });
    assert.equal(r.status, 500);
    assert.doesNotMatch(r.body, /detalhe interno/);
  }));
});

test('POST /api/transaction-notes com o SDK ocupado é 409 e não grava', async () => {
  const { calls, writer } = recordingWriter();
  await withActual({
    setTransactionNotes: writer,
    fetchEditLockCode: () => null,
  }, () => withServer(async port => {
    const release = tryAcquireSdk();
    assert.ok(release);
    try {
      const r = await post(port, { id: 'tx1', notes: 'Padaria' });
      assert.equal(r.status, 409);
      assert.equal(calls.length, 0);
    } finally { release(); }
    const after = await post(port, { id: 'tx1', notes: 'Padaria' });
    assert.equal(after.status, 200, 'o 409 não pode deixar o gate preso');
  }));
});

test('POST /api/transaction-notes propaga syncPending quando a nota foi gravada e o sync ficou pendente', async () => {
  // Falha se a rota devolver só { ok, notes } e a tela disser que sincronizou.
  await withActual({
    setTransactionNotes: async () => ({ dryRun: false, syncPending: true }),
    fetchEditLockCode: () => null,
  }, () => withServer(async port => {
    const r = await post(port, { id: 'tx1', notes: 'Padaria' });
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true, notes: 'Padaria', descriptionText: 'Padaria', tags: [], syncPending: true });
  }));
});
