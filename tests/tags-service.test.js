'use strict';
// Serviço da página de Tags: período padrão de 12 meses e ligação com o motor.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createTagsService, periodRange } = require('../daemon/tags-service.js');

const API = {
  getTags: async () => [{ id: 'tag-viagem', tag: 'Viagem', color: '#0af', description: null, hidden: false }],
  createTag: async () => 'tag-nova',
  updateTag: async () => {},
  deleteTag: async () => {},
};

const TX = [
  { id: 't1', date: '2026-06-02', amount: -20000, notes: '#viagem', payeeName: 'Loja', payeeId: 'p1',
    categoryId: 'c1', categoryName: 'Lazer', accountId: 'a1', accountName: 'Conta B', flowKind: 'despesa',
    currency: 'BRL', offBudget: false, transferAccount: null },
];

test('período padrão: 12 meses terminando hoje; explícito é validado', () => {
  assert.deepEqual(periodRange({}, '2026-06-30'), { from: '2025-07-01', to: '2026-06-30' });
  assert.deepEqual(periodRange({ from: '2026-01-01', to: '2026-06-30' }, '2026-06-30'),
    { from: '2026-01-01', to: '2026-06-30' });
  assert.throws(() => periodRange({ from: '2024-01-01', to: '2026-06-30' }, '2026-06-30'), /invalid_range/);
  assert.throws(() => periodRange({ from: '2026-06-30', to: '2026-06-01' }, '2026-06-30'), /invalid_range/);
});

test('catálogo e resumo usam o período resolvido e a mesma fonte de lançamentos', async () => {
  const ranges = [];
  const writes = [];
  const api = {
    ...API,
    createTag: async () => { writes.push('create'); return 'x'; },
    updateTag: async () => { writes.push('update'); },
    deleteTag: async () => { writes.push('delete'); },
  };
  const service = createTagsService({
    loadApi: async () => api,
    transactions: (from, to) => { ranges.push({ from, to }); return TX; },
    today: () => '2026-06-30',
  });
  const catalog = await service.catalogo({ from: '2026-06-01', to: '2026-06-30' });
  assert.deepEqual(ranges[0], { from: '2026-06-01', to: '2026-06-30' });
  assert.equal(catalog.tags.find(item => item.tag === 'Viagem').net, 20000);
  const detail = await service.resumo({ from: '2026-06-01', to: '2026-06-30', tag: 'viagem' });
  assert.equal(detail.tag.tag, 'Viagem');
  assert.equal(detail.net, 20000);
  assert.deepEqual(writes, [], 'nenhuma leitura escreve no cadastro');
});

test('renomear, excluir com notas e contagem passam pela camada injetada', async () => {
  const calls = [];
  const notes = {
    renomear: async (de, para) => { calls.push(['renomear', de, para]); return { alterados: 2, falhas: 0, ignorados: 0 }; },
    remover: async tag => { calls.push(['remover', tag]); return { alterados: 1, falhas: 0, ignorados: 0 }; },
    contar: tag => { calls.push(['contar', tag]); return 6; },
  };
  const service = createTagsService({ loadApi: async () => API, transactions: () => TX, today: () => '2026-06-30', notes });
  const renamed = await service.renomear({ id: 'tag-viagem', nome: 'Turismo' });
  assert.deepEqual(renamed, {
    id: 'tag-viagem', tag: 'Turismo', color: '#0af', description: null, hidden: false,
    alterados: 2, falhas: 0, ignorados: 0,
  });
  assert.deepEqual(calls[0], ['renomear', 'Viagem', 'Turismo']);
  const removed = await service.excluir({ id: 'tag-viagem', tambemDasTransacoes: true });
  assert.equal(/** @type {any} */ (removed).alterados, 1);
  assert.deepEqual(calls[1], ['remover', 'Viagem']);
  assert.deepEqual(await service.contagem({ tag: 'Viagem' }), { count: 6 });
  assert.deepEqual(calls[2], ['contar', 'Viagem']);
});

test('resumo de tag fora do catálogo falha com not_found', async () => {
  const service = createTagsService({
    loadApi: async () => API,
    transactions: () => TX,
    today: () => '2026-06-30',
  });
  await assert.rejects(service.resumo({ from: '2026-06-01', to: '2026-06-30', tag: 'nao-existe' }),
    (/** @type {any} */ error) => error.code === 'not_found');
});
