'use strict';
// Nenhuma lista do conector MCP sai cortada sem sinal: ou o cliente alcança o conjunto inteiro
// pelo nextCursor, ou a resposta declara `truncated: true` com o total que existe.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { summarizeSpending } = require('../actual/pergunte.js');
const { fakeSources } = require('./_mcp-fixture.js');

const PAYEES = 25;

/** Um lançamento de R$ 10 + índice por favorecido, em junho de 2026. */
function payeeTransactions(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: `t${index}`, date: '2026-06-05', amount: -(1000 + index), notes: '', payeeName: `Favorecido ${String(index).padStart(2, '0')}`,
    payeeId: `p${index}`, accountName: 'Banco Aurora', accountId: 'a1', categoryId: 'c1', categoryName: 'Mercado',
    flowKind: 'despesa', transferAccount: null, offBudget: 0,
  }));
}

async function walk(sources, name, args) {
  const rows = [];
  let cursor;
  let first;
  do {
    const page = await runTool(sources, name, { ...args, ...(cursor ? { cursor } : {}) });
    first ??= page;
    rows.push(...page.rows);
    cursor = page.nextCursor;
  } while (cursor);
  return { first, rows };
}

test('agregar por favorecido alcança os 25 grupos pelas páginas, com total do conjunto inteiro', async () => {
  const rows = payeeTransactions(PAYEES);
  const sources = { ...fakeSources(), transactions: async month => (month === '2026-06' ? rows : []) };
  const { first, rows: all } = await walk(sources, 'agregar', { groupBy: 'payee', from: '2026-06-01', to: '2026-06-12' });
  assert.equal(all.length, PAYEES);
  assert.equal(new Set(all.map(row => row.label)).size, PAYEES);
  assert.equal(first.count, PAYEES);
  assert.equal(all.reduce((sum, row) => sum + row.amount, 0), first.total);
});

test('agregar pagina o agrupamento completo também com páginas curtas de 200 linhas', async () => {
  const rows = payeeTransactions(250);
  const sources = { ...fakeSources(), transactions: async month => (month === '2026-06' ? rows : []) };
  const first = await runTool(sources, 'agregar', { groupBy: 'payee' });
  assert.equal(first.rows.length, 200);
  assert.ok(first.nextCursor);
  const second = await runTool(sources, 'agregar', { groupBy: 'payee', cursor: first.nextCursor });
  assert.equal(second.rows.length, 50);
  assert.equal(second.nextCursor, undefined);
});

test('o Pergunte mantém o corte de 20 grupos', () => {
  const result = summarizeSpending(payeeTransactions(PAYEES), { from: '2026-06-01', to: '2026-06-12', groupBy: 'payee' });
  assert.equal(result.rows.length, 20);
  assert.equal(result.count, PAYEES);
});

test('comparar_periodos pagina todos os grupos, sem corte', async () => {
  const rows = payeeTransactions(PAYEES);
  const sources = { ...fakeSources(), transactions: async month => (month === '2026-06' ? rows : []) };
  const { rows: all } = await walk(sources, 'comparar_periodos', { groupBy: 'payee', from: '2026-06-01', to: '2026-06-12' });
  assert.equal(all.length, PAYEES);
});

test('recorrentes pagina todos os pagamentos detectados', async () => {
  const active = Array.from({ length: 230 }, (_, index) => ({ description: `Serviço ${index}`, amount: 1000 + index }));
  const sources = { ...fakeSources(), recurring: async () => ({ active, monthlyTotal: 5, asOf: '2026-06-12' }) };
  const { rows } = await walk(sources, 'recorrentes', {});
  assert.equal(rows.length, 230);
});

test('buscar_transacoes alcança todos os lançamentos além do máximo de 50 por página', async () => {
  const rows = payeeTransactions(130);
  const sources = { ...fakeSources(), transactions: async month => (month === '2026-06' ? rows : []) };
  const { first, rows: all } = await walk(sources, 'buscar_transacoes', { limit: 50, from: '2026-06-01', to: '2026-06-12' });
  assert.equal(all.length, 130);
  assert.equal(first.count, 130);
});

test('insights: fora da curva com mais de 20 itens declara truncated e o total existente', async () => {
  const items = Array.from({ length: 25 }, (_, index) => ({ date: '2026-05-28', amount: 1000 + index, category: 'Casa',
    description: `Loja ${index}`, account: 'Cartão', median: 100, ratio: 5 }));
  const sources = { ...fakeSources(), outliers: async () => ({ windowStart: '2026-05-14', fixedConfigured: true, items }) };
  const { foraDaCurva } = await runTool(sources, 'insights', {});
  assert.equal(foraDaCurva.items.length, 20);
  assert.equal(foraDaCurva.count, 25);
  assert.equal(foraDaCurva.truncated, true);
});

test('insights: fora da curva completo vem com truncated false', async () => {
  const { foraDaCurva } = await runTool(fakeSources(), 'insights', {});
  assert.equal(foraDaCurva.truncated, false);
});

test('insights: fins de semana além de 10 declaram truncated e o total existente', async () => {
  const weekends = Array.from({ length: 14 }, (_, index) => ({ start: `2026-04-${String(index + 1).padStart(2, '0')}`,
    end: '2026-04-30', complete: true, total: 100 }));
  const sources = { ...fakeSources(), weekend: async () => ({ asOf: '2026-06-12', configured: true, categoryIssues: [],
    average: 1, completeCount: 14, weekends }) };
  const { fimDeSemana } = await runTool(sources, 'insights', {});
  assert.equal(fimDeSemana.weekends.length, 10);
  assert.equal(fimDeSemana.weekendsCount, 14);
  assert.equal(fimDeSemana.truncated, true);
});

test('insights: fins de semana completos vêm com truncated false', async () => {
  const { fimDeSemana } = await runTool(fakeSources(), 'insights', {});
  assert.equal(fimDeSemana.truncated, false);
  assert.equal(fimDeSemana.weekendsCount, 1);
});

test('holerite e resumo_mes paginam o histórico e as categorias inteiros', async () => {
  const history = Array.from({ length: 230 }, (_, index) => ({ month: `m${index}`, type: 'mensal', net: 100, savings: { total: 1 } }));
  const sources = { ...fakeSources({ categories: 230 }), holerite: async () => ({ latest: null, history }) };
  assert.equal((await walk(sources, 'holerite', {})).rows.length, 230);
  assert.equal((await walk(sources, 'resumo_mes', { mes: '2026-06' })).rows.length, 230);
});
