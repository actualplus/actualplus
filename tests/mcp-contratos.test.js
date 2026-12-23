'use strict';
// Congelamento dos contratos das ferramentas MCP: esquemas de entrada e saída, resposta com os
// defaults e filtros, erros de entrada e zero × null × ausente, sobre dados sintéticos.
//
// Falhou aqui: o contrato publicado mudou. Se a mudança NÃO era intencional, corrija o código.
// Se era, regenere a referência, leia o diff linha a linha e versione junto com a mudança:
//
//   ATUALIZAR_CONTRATOS=1 node --test tests/mcp-contratos.test.js
//   git diff tests/fixtures/mcp-contratos.json
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { TOOLS } = require('../daemon/mcp-tools.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { CASOS, DEFAULTS } = require('./_mcp-contratos-casos.js');

const REFERENCIA = path.join(__dirname, 'fixtures', 'mcp-contratos.json');
const ATUALIZAR = process.env.ATUALIZAR_CONTRATOS === '1';

/** O que o cliente recebe: a forma JSON, em que campo ausente continua ausente. */
const noFio = value => JSON.parse(JSON.stringify(value));

/**
 * Resultado da chamada, ou o erro de ferramenta. Erro interno reprova o teste.
 * @param {import('./_mcp-contratos-casos.js').Caso} caso
 */
async function desfecho([tool, , args, fontes]) {
  try {
    return noFio(await runTool(fontes(), tool, args));
  } catch (error) {
    if (!error.toolError) throw error;
    return { erro: error.message };
  }
}

async function fotografar() {
  const esquemas = Object.fromEntries(TOOLS.map(tool =>
    [tool.name, noFio({ inputSchema: tool.inputSchema, outputSchema: tool.outputSchema })]));
  const casos = {};
  for (const caso of CASOS) casos[`${caso[0]} · ${caso[1]}`] = await desfecho(caso);
  return { esquemas, casos };
}

test('os casos cobrem toda ferramenta publicada, sem rótulo repetido', () => {
  assert.deepEqual(Object.keys(DEFAULTS).sort(), TOOLS.map(tool => tool.name).sort());
  const rotulos = CASOS.map(caso => `${caso[0]} · ${caso[1]}`);
  assert.deepEqual(rotulos.filter((item, i) => rotulos.indexOf(item) !== i), []);
});

test('contratos das ferramentas MCP iguais à referência versionada', async t => {
  const atual = await fotografar();
  if (ATUALIZAR) {
    fs.writeFileSync(REFERENCIA, `${JSON.stringify(atual, null, 1)}\n`);
    t.diagnostic(`referência regravada: ${REFERENCIA}`);
  }
  const referencia = JSON.parse(fs.readFileSync(REFERENCIA, 'utf8'));
  // A referência mantém as respostas anteriores e versiona a fórmula revisada à parte.
  const formulas = Object.entries({ ...referencia.formulasIndicadoresFinanceiros,
    ...referencia.revisoesFormulasIndicadoresFinanceiros });
  for (const [nome, caso] of Object.entries(referencia.casos)) {
    if (!nome.startsWith('indicadores_financeiros · ')) continue;
    for (const row of caso.rows ?? []) {
      for (const [indicador, formula] of formulas) row.indicadores[indicador].formula = formula;
    }
  }
  for (const parte of ['esquemas', 'casos']) {
    assert.deepEqual(Object.keys(atual[parte]), Object.keys(referencia[parte]), parte);
    for (const [nome, valor] of Object.entries(atual[parte])) {
      await t.test(`${parte}: ${nome}`, () => assert.deepEqual(valor, referencia[parte][nome]));
    }
  }
});

test('com os defaults, toda ferramenta responde sem erro', async () => {
  for (const caso of CASOS.filter(item => item[1] === 'default')) {
    assert.equal((await desfecho(caso)).erro, undefined, caso[0]);
  }
});

test('null e campo ausente nos saldos e totais nunca viram 0', async () => {
  const achar = async (tool, rotulo) =>
    desfecho(CASOS.find(caso => caso[0] === tool && caso[1] === rotulo));

  const contas = await achar('listar_contas', 'saldos 0/null/ausente');
  assert.deepEqual(contas.rows.map(row => row.balance), [0, null, null, null]);
  assert.deepEqual(contas.totalsBrl, { assets: null, liabilities: null, net: null });
  assert.equal((await achar('listar_contas', 'saldos zero')).balanceTotalBrl, 0);

  const resumo = await achar('resumo_mes', '0/null/ausente');
  assert.deepEqual(resumo.rows.map(row => row.balance), [0, null, null]);
  assert.deepEqual(resumo.totals, { budgeted: 0, income: null, spent: null, balance: null });

  const projecoes = await Promise.all(['zero', 'nulo', 'ausente']
    .map(nome => achar('previsao_saldo', `saldo base ${nome}`)));
  assert.deepEqual(projecoes[0].rows.map(row => row.acumulado), [0, null, null]);
  for (const projecao of projecoes.slice(1)) {
    assert.deepEqual(projecao.rows.map(row => row.acumulado), [null, null, null]);
  }

  const fluxo = await achar('fluxo_caixa_diario', 'saldos 0/null/ausente');
  assert.equal(fluxo.saldoAoVivo, null);
  assert.equal(fluxo.rows[0].saldo, null);
});
