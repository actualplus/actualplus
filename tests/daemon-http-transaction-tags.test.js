'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');

const TMP = path.join(os.tmpdir(), `daemon-http-transaction-tags-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { startTestServer, req } = require('./_http-helpers.js');
const { createSession, makeSessionCookie } = require('../daemon/session.js');
const actual = require('../actual');
const TrxModel = require('../web/transacoes-model.js');
const { tryAcquireSdk } = require('../daemon/sdk-gate.js');

async function withActual(overrides, fn) {
  overrides = {
    readTransactionNotes: () => new Map(),
    fetchEditLockCodes: ids => new Map(ids.map(id => [id, null])),
    setInstallmentField: async () => null,
    syncBudget: async () => ({ syncPending: false }),
    setInstallmentNotes: async () => null,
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

function post(port, pathname, body, { authed = true } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (authed) headers.cookie = makeSessionCookie(createSession());
  return req(port, pathname, {
    method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function withServer(fn) {
  const { port, stop } = await startTestServer();
  try { await fn(port); } finally { await stop(); }
}

function writer() {
  const calls = [];
  return {
    calls,
    write: async (id, notes) => { calls.push([id, notes]); return { dryRun: false }; },
  };
}

test('POST /api/transaction-tags sem sessão é 401 e não grava', async () => {
  const w = writer();
  await withActual({ setTransactionNotes: w.write }, () => withServer(async port => {
    const r = await post(port, '/api/transaction-tags', { ids: ['tx1'], add: 'viagem' }, { authed: false });
    assert.equal(r.status, 401);
    assert.equal(w.calls.length, 0);
  }));
});

test('POST /api/transaction-tags recusa corpo fora do formato e nome de tag inválido', async () => {
  const w = writer();
  await withActual({ setTransactionNotes: w.write }, () => withServer(async port => {
    const invalid = [
      {},
      { ids: [] },
      { ids: 'tx1', add: 'x' },
      { ids: [42], add: 'x' },
      { ids: ['tx1'] },
      { ids: ['tx1'], add: 'x', remove: 'y' },
      { ids: ['tx1'], add: 'a b' },
      { ids: ['tx1'], add: 'a#b' },
      { ids: ['tx1'], add: '' },
      { ids: ['tx1'], add: 'x', extra: true },
      { ids: Array.from({ length: 201 }, (_, i) => `tx${i}`), add: 'x' },
      'não é json',
    ];
    for (const body of invalid) {
      const r = await post(port, '/api/transaction-tags', body);
      assert.equal(r.status, 400, `corpo ${JSON.stringify(body).slice(0, 80)}`);
      assert.equal(JSON.parse(r.body).ok, false);
    }
    assert.equal(w.calls.length, 0);
  }));
});

test('POST /api/transaction-tags pula com motivo sem gravar transferência, fora do orçamento e split', async () => {
  const w = writer();
  const locks = new Map([['xfer', 'transfer'], ['off', 'offbudget'], ['split', 'split'], ['some', null]]);
  await withActual({
    setTransactionNotes: w.write,
    fetchEditLockCodes: ids => new Map(ids.map(id => [id, locks.get(id) ?? null])),
    readTransactionNotes: () => new Map([['some', 'café']]),
  }, () => withServer(async port => {
    const r = await post(port, '/api/transaction-tags',
      { ids: ['xfer', 'off', 'split', 'some'], add: 'viagem' });
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body);
    assert.deepEqual(body.results.map(item => [item.id, item.status, item.reason]),
      [['xfer', 'skipped', 'transfer'], ['off', 'skipped', 'offbudget'],
        ['split', 'skipped', 'split'], ['some', 'ok', undefined]]);
    assert.deepEqual(w.calls, [['some', 'café #viagem']]);
  }));
});

test('POST /api/transaction-tags lê a nota vigente no servidor (concorrência) e é idempotente', async () => {
  const w = writer();
  // O cliente pediu só `add` sem mandar texto: a nota mudou depois da lista.
  const notes = new Map([['tx1', 'café #antiga'], ['tx2', '#viagem já tem']]);
  await withActual({
    setTransactionNotes: w.write,
    readTransactionNotes: () => notes,
  }, () => withServer(async port => {
    const r = await post(port, '/api/transaction-tags', { ids: ['tx1', 'tx2'], add: 'viagem' });
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body);
    assert.equal(body.applied, 1);
    assert.equal(body.unchanged, 1);
    assert.deepEqual(w.calls, [['tx1', 'café #antiga #viagem']]);
    assert.equal(body.results[0].notes, 'café #antiga #viagem');
    assert.equal(body.results[0].descriptionText, 'café');
    assert.deepEqual(body.results[0].tags, ['antiga', 'viagem']);
    assert.equal(body.results[1].status, 'unchanged');
  }));
});

test('POST /api/transaction-tags remove só a tag exata e preserva o restante da nota', async () => {
  const w = writer();
  await withActual({
    setTransactionNotes: w.write,
    readTransactionNotes: () => new Map([['tx1', 'café #ferias #ferias-2026']]),
  }, () => withServer(async port => {
    const r = await post(port, '/api/transaction-tags', { ids: ['tx1'], remove: 'ferias' });
    assert.equal(r.status, 200);
    assert.deepEqual(w.calls, [['tx1', 'café #ferias-2026']]);
  }));
});

test('POST /api/transaction-tags remove tag acima do limite de nome (o limite é da tag nova)', async () => {
  const w = writer();
  const longTag = 'x'.repeat(65);
  await withActual({
    setTransactionNotes: w.write,
    readTransactionNotes: () => new Map([['tx1', `café #${longTag} #viagem`]]),
  }, () => withServer(async port => {
    const r = await post(port, '/api/transaction-tags', { ids: ['tx1'], remove: longTag });
    assert.equal(r.status, 200);
    assert.deepEqual(w.calls, [['tx1', 'café #viagem']],
      'a tag longa gravada antes do limite pode ser removida');
    const add = await post(port, '/api/transaction-tags', { ids: ['tx1'], add: longTag });
    assert.equal(add.status, 400, 'o limite de 64 continua valendo para adicionar');
  }));
});

test('POST /api/transaction-tags pode deixar a nota vazia ao remover a última tag', async () => {
  const w = writer();
  await withActual({
    setTransactionNotes: w.write,
    readTransactionNotes: () => new Map([['tx1', '#viagem']]),
  }, () => withServer(async port => {
    const r = await post(port, '/api/transaction-tags', { ids: ['tx1'], remove: 'viagem' });
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body);
    assert.equal(body.results[0].notes, '');
    assert.deepEqual(body.results[0].tags, []);
    assert.deepEqual(w.calls, [['tx1', '']]);
  }));
});

test('POST /api/transaction-tags remove a última tag de parcela vinculada com nota vazia', async () => {
  const w = writer();
  const edits = [];
  const linked = { ids: ['tx1', 'tx2'], months: ['2026-07', '2026-08'], applied: 2, syncPending: false };
  await withActual({
    setTransactionNotes: w.write,
    setInstallmentNotes: async (id, apply) => {
      const notes = { tx1: apply('#viagem'), tx2: 'outra #trabalho' };
      edits.push([id, notes[id]]);
      return { ...linked, notes };
    },
    readTransactionNotes: () => new Map([['tx1', '#viagem']]),
  }, () => withServer(async port => {
    const r = await post(port, '/api/transaction-tags', { ids: ['tx1'], remove: 'viagem' });
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body);
    assert.equal(body.results[0].status, 'ok');
    assert.equal(body.results[0].notes, '');
    assert.deepEqual(body.results[0].ids, ['tx1', 'tx2']);
    assert.deepEqual(edits, [['tx1', '']],
      'a operação chega ao gravador da série, que aceita a nota vazia');
    assert.equal(w.calls.length, 0, 'parcela vinculada não cai no gravador avulso');
  }));
});

test('POST /api/transaction-tags devolve a nota pós-sync da parcela vinculada', async () => {
  // Outro aparelho mudou a nota da parcela entre o snapshot da lista e a
  // gravação. A resposta não pode descrever o snapshot: o override da tela
  // precisa ser a nota que o servidor realmente tem, senão ele nunca sai.
  const w = writer();
  const notes = new Map([['tx1', 'café #antiga']]);
  await withActual({
    setTransactionNotes: w.write,
    readTransactionNotes: () => notes,
    setInstallmentNotes: async (id, apply) => {
      const written = { tx1: apply('café #nova'), tx2: apply('outra #trabalho') };
      return { ids: ['tx1', 'tx2'], months: ['2026-07', '2026-08'], applied: 1, syncPending: false, notes: written };
    },
  }, () => withServer(async port => {
    const r = await post(port, '/api/transaction-tags', { ids: ['tx1'], add: 'viagem' });
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body);
    assert.equal(body.results[0].status, 'ok');
    assert.equal(body.results[0].notes, 'café #nova #viagem');
    assert.equal(body.results[0].descriptionText, 'café');
    assert.deepEqual(body.results[0].tags, ['nova', 'viagem']);
    // A tela guarda a resposta em `_editOverrides`; com a nota gravada, o
    // payload seguinte confirma o override e mostra o texto do servidor.
    const overrides = new Map([['tx1', {
      notes: body.results[0].notes, descriptionText: body.results[0].descriptionText, tags: body.results[0].tags,
    }]]);
    const server = [{ id: 'tx1', notes: 'café #nova #viagem', description: 'café', tags: ['nova', 'viagem'] }];
    const shown = TrxModel.applyEditOverrides(server, overrides);
    assert.equal(shown[0].description, 'café');
    assert.equal(overrides.has('tx1'), false, 'a tela solta o override ao ver a nota gravada');
    assert.equal(w.calls.length, 0);
  }));
});

test('POST /api/transaction-tags usa a nota calculada quando o gravador omite o mapa de notas', async () => {
  const w = writer();
  await withActual({
    setTransactionNotes: w.write,
    readTransactionNotes: () => new Map([['tx1', 'café #antiga']]),
    setInstallmentNotes: async () => ({ ids: ['tx1', 'tx2'], months: ['2026-07', '2026-08'], applied: 1, syncPending: false }),
  }, () => withServer(async port => {
    const r = await post(port, '/api/transaction-tags', { ids: ['tx1'], add: 'viagem' });
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body);
    assert.equal(body.results[0].notes, 'café #antiga #viagem');
    assert.equal(body.results[0].descriptionText, 'café');
    assert.deepEqual(body.results[0].tags, ['antiga', 'viagem']);
    assert.equal(w.calls.length, 0, 'parcela vinculada não cai no gravador avulso');
  }));
});

test('POST /api/transaction-tags propaga a parcela vinculada, como a descrição', async () => {
  const w = writer();
  let batchSyncs = 0;
  const linked = { ids: ['tx1', 'tx2'], months: ['2026-07', '2026-08'], applied: 2, syncPending: true };
  await withActual({
    setTransactionNotes: w.write,
    syncBudget: async () => { batchSyncs++; return { syncPending: false }; },
    setInstallmentNotes: async (id, apply) => {
      assert.equal(id, 'tx1');
      assert.equal(apply('loja'), 'loja #viagem', 'a nota escolhida recebe a tag');
      assert.equal(apply('outra loja #trabalho'), 'outra loja #trabalho #viagem',
        'a rota entrega a OPERAÇÃO, não a nota pronta de uma parcela');
      return { ...linked, notes: { tx1: 'loja #viagem', tx2: 'outra loja #trabalho #viagem' } };
    },
    readTransactionNotes: () => new Map([['tx1', 'loja']]),
  }, () => withServer(async port => {
    const r = await post(port, '/api/transaction-tags', { ids: ['tx1'], add: '#viagem' });
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body);
    assert.equal(body.results[0].status, 'ok');
    assert.equal(body.results[0].notes, 'loja #viagem');
    assert.deepEqual(body.results[0].ids, ['tx1', 'tx2']);
    assert.deepEqual(body.results[0].months, ['2026-07', '2026-08']);
    assert.equal(body.results[0].syncPending, true);
    assert.equal(w.calls.length, 0);
    assert.equal(batchSyncs, 0);
  }));
});

test('POST /api/transaction-tags: falha de uma escrita não impede as outras', async () => {
  await withActual({
    readTransactionNotes: () => new Map([['bad', 'a'], ['good', 'b']]),
    setTransactionNotes: async (id, notes) => {
      if (id === 'bad') throw new Error('detalhe interno do SDK');
      return { dryRun: false, notes };
    },
  }, () => withServer(async port => {
    const r = await post(port, '/api/transaction-tags', { ids: ['bad', 'good'], add: 'x' });
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body);
    assert.deepEqual(body.results.map(item => [item.id, item.status]),
      [['bad', 'skipped'], ['good', 'ok']]);
    assert.equal(body.results[0].reason, 'writeFailed');
    assert.doesNotMatch(r.body, /detalhe interno/);
  }));
});

test('POST /api/transaction-tags com o SDK ocupado é 409 e não grava', async () => {
  const w = writer();
  let syncs = 0;
  await withActual({
    setTransactionNotes: w.write,
    syncBudget: async () => { syncs++; return { syncPending: false }; },
  }, () => withServer(async port => {
    const release = tryAcquireSdk();
    assert.ok(release);
    try {
      const r = await post(port, '/api/transaction-tags', { ids: ['tx1', 'tx2'], add: 'x' });
      assert.equal(r.status, 409);
      assert.equal(w.calls.length, 0);
      assert.equal(syncs, 0);
    } finally { release(); }
  }));
});

test('POST /api/transaction-tags sincroniza nas fronteiras do lote e mantém resultados locais', async () => {
  const calls = [];
  await withActual({
    setTransactionNotes: async (id, notes, options) => {
      calls.push([id, options?.deferSync]);
      return { dryRun: false };
    },
    syncBudget: async () => {
      const syncPending = calls.length > 0;
      calls.push('sync');
      return { syncPending };
    },
  }, () => withServer(async port => {
    const response = await post(port, '/api/transaction-tags', { ids: ['one', 'two'], add: 'teste' });
    assert.equal(response.status, 200);
    const result = JSON.parse(response.body);
    assert.equal(result.applied, 2);
    assert.equal(result.syncPending, true);
    assert.deepEqual(calls, ['sync', ['one', true], ['two', true], 'sync']);
  }));
});

test('POST /api/transaction-tags preserva edição remota em parcelas e grava a série uma vez', async () => {
  const writes = [];
  const notes = new Map([['one', 'primeira'], ['two', 'segunda #teste']]);
  let syncs = 0;
  await withActual({
    readTransactionNotes: () => new Map(notes),
    setInstallmentNotes: async (id, apply, options) => {
      writes.push(id);
      assert.equal(options.deferSync, true);
      for (const [member, note] of notes) notes.set(member, apply(note));
      return { ids: ['one', 'two'], months: ['2026-07', '2026-08'], applied: 2,
        notes: Object.fromEntries(notes) };
    },
    syncBudget: async () => {
      const release = tryAcquireSdk();
      release?.();
      assert.equal(release, null, 'sync ocorre com a trava do SDK');
      if (++syncs === 1) {
        notes.set('one', 'primeira editada #viagem');
        notes.set('two', 'segunda editada #trabalho');
      }
      return { syncPending: false };
    },
  }, () => withServer(async port => {
    const response = await post(port, '/api/transaction-tags', { ids: ['one', 'two'], add: 'teste' });
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(response.body).results.map(({ status, notes }) => [status, notes]),
      [['ok', 'primeira editada #viagem #teste'], ['unchanged', 'segunda editada #trabalho #teste']]);
    assert.deepEqual(writes, ['one']);
    assert.equal(syncs, 2);
  }));
});

test('POST /api/transaction-tags aborta o lote sem ler notas ou gravar se o sync inicial falhar', async () => {
  const calls = [];
  await withActual({
    readTransactionNotes: () => { calls.push('read'); return new Map(); },
    setInstallmentNotes: async () => { calls.push('installment'); return null; },
    setTransactionNotes: async () => { calls.push('write'); return { dryRun: false }; },
    syncBudget: async () => { calls.push('sync'); return { syncPending: true }; },
  }, () => withServer(async port => {
    const response = await post(port, '/api/transaction-tags', { ids: ['one', 'two'], add: 'teste' });
    assert.equal(response.status, 500);
    assert.equal(JSON.parse(response.body).ok, false);
    assert.deepEqual(calls, ['sync']);
  }));
});
