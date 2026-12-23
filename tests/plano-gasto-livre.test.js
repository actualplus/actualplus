'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { snapshot } = require('./_plano-gasto-livre-fixture');
const { pillarViews } = require('../web/plano-model');
const { plan } = require('../daemon/mcp-plano');
const { executePlan } = require('../daemon/pergunte-tools');

test('liquidez de Gasto livre segue no MCP e não muda a Situação da tela', async () => {
  const { guiltFreeDetails } = require('../daemon/mcp-plano-memoria');
  const { data, budget, today, month } = snapshot();
  const before = pillarViews(data, true).find(item => item.key === 'guiltFree').statusText;
  data.guiltFreeDetails = guiltFreeDetails(data, budget, today);
  const mcp = await plan({ today: () => today, plano: async () => data }, { mes: month });
  const { componentes, estados, total } = await executePlan(
    { kind: 'allowance' }, { allowance: async () => budget }, today);
  assert.equal(total, -200000);
  assert.deepEqual(data.guiltFreeDetails.pilar.estados, mcp.memoria.pilares.gastoLivre.estados);
  assert.deepEqual(mcp.liquidezAteSalario, { componentes, estados });
  assert.deepEqual(data.guiltFreeDetails.base, mcp.receitaBase.ponte);
  assert.equal(mcp.memoria.pilares.gastoLivre.categorias[0].estado, 'sem_orcamento');
  const after = pillarViews(data, true).find(item => item.key === 'guiltFree').statusText;
  assert.equal(after, before);
});
