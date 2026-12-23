'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createToolbox } = require('../daemon/pergunte-tools.js');
const { validateInput } = require('../integrations/llm/tool-schema.js');

const catalogs = {
  categories: [{ id: 'mercado', name: 'Mercado' }, { id: 'rest', name: 'Restaurante' }],
  payees: [{ id: 'p1', name: 'iFood' }, { id: 'p2', name: 'Padaria Pão Quente' }, { id: 'p3', name: 'Mercado Livre' }],
  accounts: [{ id: 'a1', name: 'Conta B' }],
};
const row = (date, amount, extra = {}) => ({
  date, amount, categoryId: 'rest', categoryName: 'Restaurante', payeeId: 'p1', payeeName: 'iFood',
  accountId: 'a1', accountName: 'Conta B', notes: '', flowKind: 'despesa', currency: 'BRL', ...extra,
});
const ROWS = [row('2026-11-02', -4500), row('2026-10-10', -9000), row('2026-10-11', -2000, { categoryId: 'mercado', categoryName: 'Mercado', payeeId: 'p2', payeeName: 'Padaria Pão Quente' })];
function box(extra = {}) {
  return createToolbox({
    catalogs, today: '2026-11-09', transactions: async month => ROWS.filter(r => r.date.startsWith(month)),
    recurring: async () => ({ active: [{ description: 'Netflix', amount: 4490 }], monthlyTotal: 4490, asOf: '2026-11-09' }),
    allowance: async () => ({ available: 150000, perDay: 7500, until: '2026-11-30', untilSalary: true, asOf: '2026-11-09', mode: 'diario' }),
    ...extra,
  });
}

test('expõe todas as ferramentas do catálogo, todas com schema fechado e validado pelo servidor', () => {
  const { tools, handlers } = box();
  const { TOOLS } = require('../daemon/mcp-tools.js');
  assert.deepEqual(tools.map(tool => tool.name).sort(), TOOLS.map(tool => tool.name).sort());
  assert.equal(tools.length, TOOLS.length);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.additionalProperties, false, tool.name);
    assert.equal(typeof handlers[tool.name], 'function', tool.name);
  }
  assert.match(validateInput(tools.find(tool => tool.name === 'buscar_transacoes').inputSchema, { from: '2026-10-01', to: '2026-10-31', sql: 'x' }), /sql/);
});

test('agregar soma por favorecido com IDs do catálogo e devolve valores já formatados ao modelo', async () => {
  const { handlers, blocks } = box();
  const out = await handlers.agregar({ from: '2026-10-01', to: '2026-10-31', groupBy: 'payee', payeeIds: ['p1'] });
  assert.equal(out.total, 'R$ 90,00');
  assert.equal(out.rows[0].amount, 'R$ 90,00');
  const [block] = blocks([{ ok: true }]);
  assert.equal(block.kind, 'expenses');
  assert.equal(block.total, 9000);
  assert.equal(block.source.href, '/transacoes?de=2026-10-01&ate=2026-10-31');
});

test('buscar_transacoes respeita ordenação e o máximo de 50 linhas', async () => {
  const { handlers, tools } = box();
  const out = await handlers.buscar_transacoes({ from: '2026-10-01', to: '2026-11-09', sort: 'amount', order: 'desc', limit: 1 });
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].amount, '-R$ 90,00');
  assert.equal(out.count, 3);
  await assert.rejects(handlers.buscar_transacoes({ from: '2026-10-01', to: '2026-11-09', limit: 51 }), /invalid_filter/);
  assert.equal(tools.find(tool => tool.name === 'buscar_transacoes').inputSchema.properties.limit.maximum, 50);
});

test('ID fora do catálogo e período fora do limite viram erro (nada de SQL, regex ou caminho)', async () => {
  const { handlers } = box({ transactions: async () => assert.fail('não deve consultar') });
  await assert.rejects(handlers.agregar({ from: '2026-10-01', to: '2026-10-31', categoryIds: ['x; DROP TABLE'] }), /invalid_category/);
  await assert.rejects(handlers.agregar({ from: '2026-10-01', to: '2026-10-31', payeeIds: ['p9'] }), /invalid_filter/);
  await assert.rejects(handlers.agregar({ from: '2024-01-01', to: '2026-10-31' }), /invalid_range/);
  await assert.rejects(handlers.agregar({ from: '2026-10-01', to: '2027-01-31' }), /invalid_range/);
});

test('comparar_periodos usa o mês e o anterior; mês múltiplo é recusado', async () => {
  const { handlers, blocks } = box();
  const out = await handlers.comparar_periodos({ from: '2026-11-01', to: '2026-11-09' });
  assert.ok(Array.isArray(out.rows));
  assert.equal(blocks([{ ok: true }])[0].kind, 'compare');
  await assert.rejects(handlers.comparar_periodos({ from: '2026-09-01', to: '2026-10-31' }), /invalid_range/);
});

test('listar_* devolvem só o catálogo do servidor e buscam favorecido por nome sem acento', async () => {
  const { handlers, blocks } = box();
  assert.deepEqual((await handlers.listar_categorias({})).rows.map(r => r.id), ['mercado', 'rest']);
  assert.deepEqual((await handlers.listar_contas({})).rows, [{ id: 'a1', name: 'Conta B', currency: 'BRL', type: 'checking', class: 'asset',
    balance: null, clearedBalance: null, unclearedBalance: null, lastTransactionDate: null, offBudget: null }]);
  assert.deepEqual((await handlers.listar_favorecidos({ busca: 'PAO quente' })).rows, [{ id: 'p2', name: 'Padaria Pão Quente' }]);
  assert.equal((await handlers.listar_favorecidos({ busca: 'mercado' })).rows[0].id, 'p3');
  assert.equal((await handlers.listar_favorecidos({ busca: 'zzz' })).rows.length, 0);
  assert.deepEqual(blocks([{ ok: true }, { ok: true }, { ok: true }, { ok: true }, { ok: true }]), [], 'consultas de catálogo não viram bloco de dados');
});

test('recorrentes e livre_ate_salario reaproveitam as fontes do app; salário indisponível é sinalizado', async () => {
  const { handlers, blocks } = box();
  assert.equal((await handlers.recorrentes({})).total, 'R$ 44,90');
  assert.equal((await handlers.livre_ate_salario({})).total, 'R$ 1.500,00');
  assert.deepEqual(blocks([{ ok: true }, { ok: true }]).map(b => b.kind), ['recurring', 'allowance']);
  const parcial = box({ allowance: async () => ({ available: 1000, perDay: 100, until: '2026-11-30', untilSalary: true, asOf: '2026-11-09',
    mode: 'diario', partial: true, components: { undatedCards: 2, essentials: null, margin: 5, marginSource: 'auto' } }) });
  await parcial.handlers.livre_ate_salario({});
  assert.deepEqual(parcial.blocks([{ ok: true }])[0].partialReasons, ['undatedCards', 'essentials']);
  const sem = box({ allowance: async () => ({ mode: 'envelope' }) });
  assert.equal((await sem.handlers.livre_ate_salario({})).unavailable, true);
});

test('livre_ate_salario: valores em reais dos componentes entram formatados e a explicação que os cita não é descartada', async () => {
  const { handlers } = box({ allowance: async () => ({ available: -200000, perDay: -10000, until: '2026-11-30', untilSalary: true,
    asOf: '2026-11-09', mode: 'diario', horizonEnd: '2026-11-30', components: { bankBalance: 100000, commitments: 300000, bills: 0, aportes: 0,
      essentials: 0, margin: 0, marginSource: 'manual', undatedCards: 0 } }) });
  const facts = await handlers.livre_ate_salario({});
  const saldo = facts.componentes.itens.find(item => item.codigo === 'saldo-bancario');
  assert.equal(saldo.valor, 'R$ 1.000,00');
  assert.equal(facts.componentes.resultado, '-R$ 2.000,00');
  const { checkedNarrative } = require('../daemon/pergunte-facts.js');
  const texto = 'O saldo de R$ 1.000,00 não cobre os agendados e a folga fica em -R$ 2.000,00.';
  assert.equal(checkedNarrative(texto, facts, 'Como a folga foi calculada?'), texto);
  assert.equal(checkedNarrative('O saldo é R$ 1.234,00.', facts, 'Como a folga foi calculada?'), null);
});

test('blocos seguem o rastro: chamadas com erro não geram bloco e a ordem é preservada', async () => {
  const { handlers, blocks } = box();
  await handlers.agregar({ from: '2026-10-01', to: '2026-10-31' });
  await assert.rejects(handlers.agregar({ from: '2026-10-01', to: '2026-10-31', payeeIds: ['p9'] }));
  await handlers.buscar_transacoes({ from: '2026-10-01', to: '2026-10-31' });
  const list = blocks([{ ok: true, name: 'agregar' }, { ok: false, name: 'agregar' }, { ok: true, name: 'buscar_transacoes' }]);
  assert.deepEqual(list.map(b => b.kind), ['expenses', 'transactions']);
});

test('listar_contas busca por nome entre 120 contas e informa o total', async () => {
  const accounts = Array.from({ length: 120 }, (_, i) => ({ id: `c${i + 1}`, name: `Conta ${i + 1}` }));
  const { handlers, tools } = createToolbox({
    catalogs: { ...catalogs, accounts }, today: '2026-11-09', transactions: async () => [],
    recurring: async () => ({ active: [], monthlyTotal: 0, asOf: '2026-11-09' }), allowance: async () => null,
  });
  const achada = await handlers.listar_contas({ busca: 'conta 110' });
  assert.deepEqual(achada.rows, [{ id: 'c110', name: 'Conta 110', currency: 'BRL', type: 'checking', class: 'asset',
    balance: null, clearedBalance: null, unclearedBalance: null, lastTransactionDate: null, offBudget: null }]);
  assert.equal(achada.total, 1);
  const todas = await handlers.listar_contas({});
  assert.equal(todas.rows.length, 120);
  assert.equal(todas.total, 120);
  assert.equal(tools.find(tool => tool.name === 'listar_contas').inputSchema.properties.busca.maxLength, 100);
});
