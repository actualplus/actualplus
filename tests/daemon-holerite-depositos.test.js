'use strict';
// Depósitos do holerite no app: prévia (não grava) e aplicar (revalida, isola a pasta de dados,
// serializa com o sync e é idempotente). SDK em memória; nunca toca o Actual real.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHoleriteDepositos } = require('../daemon/holerite-depositos.js');
const { createWorkerRunner } = require('../daemon/divida-extrato.js');
const { createPayslipStore } = require('../actual/holerite.js');
const { tryAcquireSdk } = require('../daemon/sdk-gate.js');
const { baseParameters } = require('./_setup');
const { emBanco } = require('./_documentos.js');

const CONTAS = [
  { id: 'fg', rotulo: 'FGTS', papel: 'fgts' },
  { id: 'p1', rotulo: 'Previdência minha', papel: 'previdencia' },
  { id: 'p2', rotulo: 'Plano filhos', papel: 'previdencia' },
];
const rub = (codigo, valor, natureza) => ({ codigo, descricao: `R${codigo}`, referencia: null, tipo: 'desconto', valor, natureza, saldoDevedor: null });
function storeWith(naturezas = { 2001: { natureza: 'previdencia', conta: 'p1' }, 2002: { natureza: 'previdencia' } }) {
  const filePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dep-hol-')), 'h.json');
  const slip = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'holerite', 'exemplo.json'), 'utf8'));
  slip.rubricas.push(rub('2002', 30000, 'previdencia'));
  slip.totalDescontos += 30000;
  slip.liquido -= 30000;
  fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 2, naturezas, holerites: { '2026-09:mensal': slip } }));
  return { filePath, store: createPayslipStore(emBanco(filePath)) };
}

function make(over = {}) {
  const calls = { worker: [], reload: 0, changed: 0 };
  const { store, filePath } = storeWith();
  const svc = createHoleriteDepositos({
    contas: () => CONTAS, store, ledgerOf: () => [], isTickInProgress: () => false,
    runWorker: async job => { calls.worker.push(job); return { ok: true, written: job.items.length }; },
    reload: async () => { calls.reload++; }, dataChanged: async () => { calls.changed++; },
    ...over,
  });
  return { svc, calls, store, filePath };
}

test('prévia: lista os lançamentos e a rubrica sem conta; nada é gravado', async () => {
  const { svc, calls } = make();
  const r = await svc.preview('2026-09');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.plan.items.map(i => i.importedId), ['holerite:2026-09:mensal:fgts', 'holerite:2026-09:mensal:prev:2001']);
  assert.deepEqual(r.body.plan.pending.map(p => p.codigo), ['2002']);
  assert.equal(r.body.canApply, false, 'rubrica sem conta bloqueia');
  assert.equal(calls.worker.length, 0);
});

test('aplicar: com a conta escolhida grava uma vez por lançamento no processo filho, salva o vínculo e relê o orçamento', async () => {
  const { svc, calls, store } = make();
  const r = await svc.apply('2026-09', { 2002: 'p2' });
  assert.equal(r.status, 200);
  assert.equal(r.body.written, 3);
  assert.deepEqual(calls.worker[0].items.map(i => [i.accountId, i.amount, i.txImportedId]), [
    ['fg', 72000, 'holerite:2026-09:mensal:fgts'], ['p1', 50000, 'holerite:2026-09:mensal:prev:2001'], ['p2', 30000, 'holerite:2026-09:mensal:prev:2002']]);
  assert.equal(store.read().naturezas['2002'].conta, 'p2');
  assert.equal(calls.reload, 1);
  assert.equal(calls.changed, 1);
  const free = tryAcquireSdk();
  assert.ok(free, 'gate preso');
  free();
});

test('contrapartida configurada: prévia lista e aplicar grava o item extra na mesma conta', async () => {
  const contas = CONTAS.map(c => (c.id === 'p1' ? { ...c, contrapartida: 0.5 } : c));
  const { svc, calls, store } = make({ contas: () => contas });
  const preview = await svc.preview('2026-09');
  const pat = preview.body.plan.items.find(i => i.importedId === 'holerite:2026-09:mensal:pat:2001');
  assert.deepEqual([pat.kind, pat.accountId, pat.amount], ['contrapartida', 'p1', 25000]);
  const r = await svc.apply('2026-09', { 2002: 'p2' });
  assert.equal(r.status, 200);
  assert.deepEqual(calls.worker[0].items.map(i => [i.accountId, i.amount, i.txImportedId]), [
    ['fg', 72000, 'holerite:2026-09:mensal:fgts'],
    ['p1', 50000, 'holerite:2026-09:mensal:prev:2001'],
    ['p1', 25000, 'holerite:2026-09:mensal:pat:2001'],
    ['p2', 30000, 'holerite:2026-09:mensal:prev:2002']]);
  assert.equal(store.read().naturezas['2002'].conta, 'p2');
});

test('aplicar: rubrica sem conta ⇒ 422 needsAccount e nada é gravado', async () => {
  const { svc, calls } = make();
  const r = await svc.apply('2026-09', {});
  assert.equal(r.status, 422);
  assert.equal(r.code, 'needsAccount');
  assert.deepEqual(r.body.codes, ['2002']);
  assert.equal(calls.worker.length, 0);
});

test('aplicar: tudo já lançado ⇒ não abre o SDK nem relê o orçamento', async () => {
  const done = id => ({ fg: [{ date: '2026-09-30', amount: 72000, importedId: 'holerite:2026-09:mensal:fgts' }],
    p1: [{ date: '2026-09-30', amount: 50000, importedId: 'holerite:2026-09:mensal:prev:2001' }],
    p2: [{ date: '2026-09-30', amount: 30000, importedId: 'holerite:2026-09:mensal:prev:2002' }] })[id];
  const { svc, calls } = make({ ledgerOf: done });
  const r = await svc.apply('2026-09', { 2002: 'p2' });
  assert.equal(r.status, 200);
  assert.equal(r.body.written, 0);
  assert.equal(calls.worker.length, 0);
  assert.equal(calls.reload, 0);
});

test('aplicar: sync em andamento ou gate ocupado ⇒ 409 e nada é gravado', async () => {
  const busy = make({ isTickInProgress: () => true });
  assert.equal((await busy.svc.apply('2026-09', { 2002: 'p2' })).code, 'syncBusy');
  const release = tryAcquireSdk();
  try {
    const held = make();
    assert.equal((await held.svc.apply('2026-09', { 2002: 'p2' })).code, 'syncBusy');
    assert.equal(held.calls.worker.length, 0);
  } finally { release(); }
});

test('competência inválida ⇒ 400; sem conta com o papel ⇒ plano vazio sem erro', async () => {
  const { svc } = make();
  assert.equal((await svc.preview('setembro')).status, 400);
  const none = make({ contas: () => [{ id: 'cc', rotulo: 'Corrente', papel: 'corrente' }] });
  const r = await none.svc.preview('2026-09');
  assert.equal(r.status, 200);
  assert.equal(r.body.plan.hasTargets, false);
});

test('falha do worker ⇒ 500, reler o orçamento e liberar o gate', async () => {
  const { svc, calls } = make({ runWorker: async () => { throw new Error('morreu'); } });
  const r = await svc.apply('2026-09', { 2002: 'p2' });
  assert.equal(r.status, 500);
  assert.equal(calls.reload, 1);
  const free = tryAcquireSdk();
  assert.ok(free, 'gate preso');
  free();
});

test('aplicar: a pasta temporária do worker é apagada no sucesso e na falha', async () => {
  let dir = '';
  const ok = make({ runWorker: async job => { dir = job.dataDir; return { ok: true, written: job.items.length }; } });
  assert.equal((await ok.svc.apply('2026-09', { 2002: 'p2' })).status, 200);
  assert.equal(fs.existsSync(dir), false);

  const falha = make({ runWorker: async job => { dir = job.dataDir; throw new Error('morreu'); } });
  assert.equal((await falha.svc.apply('2026-09', { 2002: 'p2' })).status, 500);
  assert.equal(fs.existsSync(dir), false);
});

test('worker real (SDK em memória): grava com imported_id, pula o que já está no servidor e recusa a pasta do daemon', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dep-worker-'));
  fs.writeFileSync(path.join(cacheDir, 'parameters.json'), JSON.stringify({ ...baseParameters(), contas: CONTAS }));
  const out = path.join(cacheDir, 'saida.json');
  const stub = path.join(__dirname, '_holerite-depositos-sdk-stub.js');
  const existing = { fg: [{ imported_id: 'holerite:2026-09:mensal:fgts', amount: 72000 }] };
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, ACTUALPLUS_CACHE_DIR: cacheDir, HOLERITE_STUB_OUT: out, HOLERITE_STUB_EXISTING: JSON.stringify(existing) };
  delete env.AB_DATA_DIR;
  const run = createWorkerRunner({ execArgv: ['--require', stub], env, workerFile: path.join(__dirname, '..', 'actual', 'holerite-depositos-worker.js') });
  const items = [
    { accountId: 'fg', date: '2026-09-30', amount: 72000, notes: 'n', txImportedId: 'holerite:2026-09:mensal:fgts' },
    { accountId: 'p1', date: '2026-09-30', amount: 50000, notes: 'n', txImportedId: 'holerite:2026-09:mensal:prev:2001' },
  ];
  const ok = await run({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dep-worker-dados-')), items });
  assert.deepEqual([ok.ok, ok.written], [true, 1], JSON.stringify(ok));
  const added = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(added.length, 1);
  assert.deepEqual([added[0].accountId, added[0].tx.amount, added[0].tx.imported_id, added[0].tx.date], ['p1', 50000, 'holerite:2026-09:mensal:prev:2001', '2026-09-30']);
  const refused = await run({ dataDir: path.join(cacheDir, 'actual-budget'), items });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /AB_DATA_DIR aponta para a pasta do daemon/);
});
