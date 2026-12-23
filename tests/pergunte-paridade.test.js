'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createToolbox } = require('../daemon/pergunte-tools.js');
const { TOOLS } = require('../daemon/mcp-tools.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources } = require('./_mcp-fixture.js');

function box(sources = fakeSources()) {
  return createToolbox({
    catalogs: { categories: [{ id: 'c1', name: 'Mercado' }], payees: [{ id: 'p2', name: 'Padaria' }], accounts: [{ id: 'a1', name: 'Banco Aurora' }] },
    today: sources.today(), transactions: sources.transactions, recurring: sources.recurring, allowance: sources.allowance, sources,
  });
}

test('paridade: o Pergunte publica todas as ferramentas do MCP, na mesma ordem', () => {
  const { tools } = box();
  assert.deepEqual(tools.map(tool => tool.name), TOOLS.map(tool => tool.name));
  assert.equal(new Set(tools.map(tool => tool.name)).size, tools.length);
});

test('paridade: a mesma ferramenta tem o mesmo schema de saída nos dois canais', () => {
  const { tools } = box();
  for (const tool of tools) {
    const mcp = TOOLS.find(item => item.name === tool.name);
    assert.ok(mcp, `${tool.name}: ausente no MCP`);
    assert.deepEqual(tool.outputSchema, mcp.outputSchema, `${tool.name}: schema de saída divergente`);
    assert.equal(tool.inputSchema.properties.cursor, undefined, `${tool.name}: cursor é do MCP`);
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name}: entrada aberta`);
  }
});

test('paridade: listar_contas devolve os mesmos campos nos dois canais', async () => {
  const sources = fakeSources();
  const mcp = await runTool(sources, 'listar_contas', {});
  const pergunte = await box(sources).handlers.listar_contas({});
  assert.deepEqual(Object.keys(pergunte).sort(), Object.keys(mcp).sort());
  assert.deepEqual(Object.keys(pergunte.rows[0]).sort(), Object.keys(mcp.rows[0]).sort());
  assert.equal(pergunte.rows[0].currency, mcp.rows[0].currency);
  for (const key of ['type', 'class', 'balance', 'clearedBalance', 'unclearedBalance', 'lastTransactionDate', 'offBudget']) {
    assert.equal(pergunte.rows[0][key], mcp.rows[0][key], `${key}: mesmo valor nos dois canais`);
  }
  assert.deepEqual(pergunte.totalsBrl, mcp.totalsBrl);
  assert.deepEqual(pergunte.usd, mcp.usd);
  assert.equal(pergunte.balanceTotalBrl, mcp.balanceTotalBrl);
  assert.equal(pergunte.balancesAvailable, mcp.balancesAvailable);
});

test('ferramenta nova no Pergunte: bloco genérico em centavos e fatos formatados', async () => {
  const { handlers, blocks, outputs } = box();
  const facts = await handlers.holerite({});
  const [block] = blocks([{ ok: true, name: 'holerite' }]);
  assert.equal(outputs.length, 1);
  assert.equal(block.kind, 'generic');
  assert.equal(block.tool, 'holerite');
  assert.equal(block.linhas[0].valores[0].amount, 1250000);
  assert.equal(block.source.href, '/holerite');
  assert.match(JSON.stringify(facts), /R\$ 12\.500,00/);
  assert.doesNotMatch(JSON.stringify(facts), /1250000/);
});

test('ferramenta nova no Pergunte: dívidas com saldo, limite e fonte da tela', async () => {
  const atual = box();
  await atual.handlers.dividas({});
  const [block] = atual.blocks([{ ok: true, name: 'dividas' }]);
  assert.equal(block.kind, 'generic');
  assert.deepEqual(block.colunas, ['saldo', 'limite', 'parcela']);
  assert.equal(block.linhas[0].label, 'Empréstimo PREVIX');
  assert.equal(block.linhas[0].valores[0].amount, -4500000);
  assert.equal(block.source.labelKey, 'contasSource');
  const facts = await atual.handlers.dividas({});
  assert.match(JSON.stringify(facts), /"bankPayoff":"R\$ 43\.000,00"/, 'o modelo recebe o resultado completo, não só o bloco');
  assert.match(JSON.stringify(facts), /"rate":0\.021/, 'taxa não vira dinheiro');
});
