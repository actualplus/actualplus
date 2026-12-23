'use strict';
require('./_setup');

// Reparo dos registros que a captura gravou com um txId inválido (o antigo
// `"o"` saía da desestruturação do `"ok"` do SDK). O reparo procura no banco a
// transação que a captura criou — mesma conta, data, valor e nota — e troca o
// ID apenas quando o casamento é único.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { createCapturaStore } = require('../actual/captura-store.js');
const { createCaptura } = require('../daemon/captura.js');
const { dbFor } = require('./_documentos');

const BOM = '00000000-0000-4000-8000-000000000001';

function bancoCom(transacoes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captura-reparo-'));
  const dbPath = path.join(dir, 'db.sqlite');
  const db = new Database(dbPath);
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  const inserir = db.prepare(`INSERT INTO transactions
    (id, acct, amount, date, notes, financial_id, tombstone, isParent, isChild)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  for (const t of transacoes) {
    inserir.run(t.id, t.acct || 'acc-1', t.amount, t.date, t.notes ?? 'Wallet',
      t.financial_id ?? null, t.tombstone || 0, t.isParent || 0, t.isChild || 0);
  }
  db.close();
  return { dir, dbPath };
}

async function comBanco(transacoes, fn) {
  const { dir, dbPath } = bancoCom(transacoes);
  const config = require('../config/config.js');
  const anterior = config.actualBudget.directDbPath;
  const db = require('../actual/db.js');
  config.actualBudget.directDbPath = dbPath;
  db.invalidateBudgetDbPathCache();
  try { return await fn(); }
  finally {
    config.actualBudget.directDbPath = anterior;
    db.invalidateBudgetDbPathCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function montar() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captura-reparo-store-'));
  const store = createCapturaStore({ filePath: path.join(dir, 'captura.json'), db: dbFor(path.join(dir, 'captura.json')), onWarning: () => {} });
  store.registrarProcessada({ chave: 'compra-a', status: 'gravada', txId: 'o', contaId: 'acc-1' },
    new Date('2026-11-12T15:00:00Z'));
  store.registrarGravada({ txId: 'o', contaId: 'acc-1', valor: -9187, dia: '2026-11-12',
    estabelecimento: 'Estabelecimento sintético', cartao: 'Cartão sintético' }, new Date('2026-11-12T15:00:00Z'));
  const service = createCaptura({ store, nota: () => 'Wallet', agora: () => new Date('2026-11-13T12:00:00Z') });
  return { dir, store, service };
}

function limpar(ctx) { fs.rmSync(ctx.dir, { recursive: true, force: true }); }

/** Duas compras distintas que compartilham o mesmo ID inválido `"o"`. */
function compraInvalida(chave, { em, valor, dia, contaId = 'acc-1' }) {
  return {
    em,
    processada: { chave, status: 'gravada', txId: 'o', contaId },
    gravada: { txId: 'o', contaId, valor, dia, estabelecimento: 'Estabelecimento sintético', cartao: 'Cartão sintético' },
  };
}

function montarCom(compras) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captura-reparo-store-'));
  const store = createCapturaStore({ filePath: path.join(dir, 'captura.json'), db: dbFor(path.join(dir, 'captura.json')), onWarning: () => {} });
  for (const compra of compras) {
    store.registrarProcessada(compra.processada, new Date(compra.em));
    store.registrarGravada(compra.gravada, new Date(compra.em));
  }
  const service = createCaptura({ store, nota: () => 'Wallet', agora: () => new Date('2026-11-13T12:00:00Z') });
  return { dir, store, service };
}

test('reparo com casamento único troca o ID em gravadas e processadas', async () => {
  const ctx = montar();
  try {
    await comBanco([
      { id: BOM, amount: -9187, date: 20261112 },
      { id: '00000000-0000-4000-8000-000000000002', amount: -100, date: 20261112 },
    ], async () => {
      const r = await ctx.service.reparar();
      assert.deepEqual(r, { corrigidos: 1, ambiguos: 0, ausentes: 0 });
      assert.equal(ctx.store.listGravadas()[0].txId, BOM);
      assert.equal(ctx.store.processada('compra-a').txId, BOM);
    });
  } finally { limpar(ctx); }
});

test('reparo não propaga o ID resolvido para outra compra com o mesmo ID inválido', async () => {
  const a = compraInvalida('compra-a', { em: '2026-11-12T15:00:00.000Z', valor: -9187, dia: '2026-11-12' });
  const b = compraInvalida('compra-b', { em: '2026-11-11T10:00:00.000Z', valor: -2500, dia: '2026-11-11' });
  const ctx = montarCom([a, b]);
  try {
    await comBanco([{ id: BOM, amount: -9187, date: 20261112 }], async () => {
      const r = await ctx.service.reparar();
      assert.deepEqual(r, { corrigidos: 1, ambiguos: 0, ausentes: 1 });
      assert.equal(ctx.store.listGravadas()[0].txId, BOM);
      assert.equal(ctx.store.listGravadas()[1].txId, 'o');
      assert.equal(ctx.store.processada('compra-a').txId, BOM);
      assert.equal(ctx.store.processada('compra-b').txId, 'o');
    });
  } finally { limpar(ctx); }
});

test('reparo não propaga o ID resolvido quando a outra compra é ambígua', async () => {
  const a = compraInvalida('compra-a', { em: '2026-11-12T15:00:00.000Z', valor: -9187, dia: '2026-11-12' });
  const b = compraInvalida('compra-b', { em: '2026-11-11T10:00:00.000Z', valor: -2500, dia: '2026-11-11' });
  const ctx = montarCom([a, b]);
  try {
    await comBanco([
      { id: BOM, amount: -9187, date: 20261112 },
      { id: '00000000-0000-4000-8000-000000000011', amount: -2500, date: 20261111 },
      { id: '00000000-0000-4000-8000-000000000012', amount: -2500, date: 20261111 },
    ], async () => {
      const r = await ctx.service.reparar();
      assert.deepEqual(r, { corrigidos: 1, ambiguos: 1, ausentes: 0 });
      assert.equal(ctx.store.listGravadas()[0].txId, BOM);
      assert.equal(ctx.store.listGravadas()[1].txId, 'o');
      assert.equal(ctx.store.processada('compra-a').txId, BOM);
      assert.equal(ctx.store.processada('compra-b').txId, 'o');
    });
  } finally { limpar(ctx); }
});

test('reparo não usa o vínculo de importação para desempatar duas capturas iguais', async () => {
  const a = compraInvalida('compra-a', { em: '2026-11-12T15:00:00.000Z', valor: -9187, dia: '2026-11-12' });
  const b = compraInvalida('compra-b', { em: '2026-11-11T10:00:00.000Z', valor: -9187, dia: '2026-11-12' });
  const ctx = montarCom([a, b]);
  try {
    await comBanco([
      { id: BOM, amount: -9187, date: 20261112, financial_id: 'pluggy-1' },
      { id: '00000000-0000-4000-8000-000000000013', amount: -9187, date: 20261112 },
    ], async () => {
      const r = await ctx.service.reparar();
      assert.deepEqual(r, { corrigidos: 0, ambiguos: 2, ausentes: 0 });
      assert.deepEqual(ctx.store.listGravadas().map(g => g.txId), ['o', 'o']);
      assert.equal(ctx.store.processada('compra-a').txId, 'o');
      assert.equal(ctx.store.processada('compra-b').txId, 'o');
    });
  } finally { limpar(ctx); }
});

test('reparo aceita transação que já ganhou vínculo de importação', async () => {
  const ctx = montar();
  try {
    await comBanco([
      { id: BOM, amount: -9187, date: 20261112, financial_id: 'pluggy-1' },
    ], async () => {
      const r = await ctx.service.reparar();
      assert.equal(r.corrigidos, 1);
      assert.equal(ctx.store.listGravadas()[0].txId, BOM);
    });
  } finally { limpar(ctx); }
});

test('reparo ambíguo mantém o ID e registra o motivo', async () => {
  const ctx = montar();
  try {
    await comBanco([
      { id: BOM, amount: -9187, date: 20261112 },
      { id: '00000000-0000-4000-8000-000000000003', amount: -9187, date: 20261112 },
    ], async () => {
      const r = await ctx.service.reparar();
      assert.deepEqual(r, { corrigidos: 0, ambiguos: 1, ausentes: 0 });
      assert.equal(ctx.store.listGravadas()[0].txId, 'o');
      assert.equal(ctx.store.processada('compra-a').txId, 'o');
    });
  } finally { limpar(ctx); }
});

test('reparo sem candidata mantém o ID e não apaga nada', async () => {
  const ctx = montar();
  try {
    await comBanco([], async () => {
      const r = await ctx.service.reparar();
      assert.deepEqual(r, { corrigidos: 0, ambiguos: 0, ausentes: 1 });
      assert.equal(ctx.store.listGravadas().length, 1);
      assert.equal(ctx.store.listGravadas()[0].txId, 'o');
    });
  } finally { limpar(ctx); }
});

test('reparo ignora transação apagada, de outra conta, de outro valor e com outra nota', async () => {
  const ctx = montar();
  try {
    await comBanco([
      { id: '00000000-0000-4000-8000-000000000004', amount: -9187, date: 20261112, tombstone: 1 },
      { id: '00000000-0000-4000-8000-000000000005', acct: 'acc-2', amount: -9187, date: 20261112 },
      { id: '00000000-0000-4000-8000-000000000006', amount: -9188, date: 20261112 },
      { id: '00000000-0000-4000-8000-000000000007', amount: -9187, date: 20261112, notes: 'Outra nota' },
      { id: '00000000-0000-4000-8000-000000000008', amount: -9187, date: 20261113 },
    ], async () => {
      const r = await ctx.service.reparar();
      assert.equal(r.ausentes, 1);
      assert.equal(ctx.store.listGravadas()[0].txId, 'o');
    });
  } finally { limpar(ctx); }
});

test('o primeiro uso do serviço repara o store antes de responder', async () => {
  const ctx = montar();
  try {
    await comBanco([{ id: BOM, amount: -9187, date: 20261112 }], async () => {
      const token = ctx.store.createToken('teste').registro;
      await ctx.service.receber({ origem: 'wallet', valor: 'R$ 91,87', estabelecimento: 'Estabelecimento sintético',
        cartao: 'Cartão sintético', nome: 'Cliente', data: '2026-11-12T12:00:00-03:00' }, token);
      assert.equal(ctx.store.listGravadas()[0].txId, BOM);
      assert.equal(ctx.store.processada('compra-a').txId, BOM);
    });
  } finally { limpar(ctx); }
});

test('o reparo é idempotente: a segunda carga não encontra ID inválido', async () => {
  const ctx = montar();
  try {
    await comBanco([{ id: BOM, amount: -9187, date: 20261112 }], async () => {
      assert.equal((await ctx.service.reparar()).corrigidos, 1);
      assert.deepEqual(await ctx.service.reparar(), { corrigidos: 0, ambiguos: 0, ausentes: 0 });
      assert.equal(ctx.store.listGravadas()[0].txId, BOM);
    });
  } finally { limpar(ctx); }
});
