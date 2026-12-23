'use strict';
require('./_setup');

// Totais por base fora do navegador (`web/forecast-totais-model.js`): a mesma
// conta da grade, a partir do payload de /api/forecast.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Totais = require('../web/forecast-totais-model.js');
const Cenario = require('../web/cenario-model.js');
const { payload, CORTE_CINEMA } = require('./_forecast-totais-payload.js');

test('porBase devolve Projetado e Orçado e diz em qual a página abre', () => {
  const totais = Totais.porBase(payload());

  assert.equal(totais.baseInicial, 'orc');
  assert.deepEqual(totais.proj.cumulative, [1000000, 1300000, 1980000]);
  assert.equal(totais.proj.saldoFimAno, 1300000);
  assert.deepEqual(totais.orc.cumulative, [900000, 1100000, 1500000]);
  assert.equal(totais.orc.saldoFimAno, 1100000);
  assert.deepEqual(totais.orc.grade.despesasFamiliares, [410000, 410000, 410000]);
  assert.deepEqual(totais.orc.grade.aportesFuturos, [90000, 90000, 90000]);
});

test('porBase aplica as categorias desligadas e o cenário sem alterar o payload', () => {
  const data = payload();
  const original = structuredClone(data);

  const desligada = Totais.porBase(data, ['cinema']);
  assert.equal(desligada.proj.saldo12m, 2310000);
  assert.equal(desligada.orc.saldo12m, 1740000);

  const cenario = Totais.porBase(Cenario.apply(data, [CORTE_CINEMA]).data);
  assert.equal(cenario.proj.saldo12m, 2040000);
  assert.equal(cenario.orc.saldo12m, 1560000);
  assert.deepEqual(data, original);
});

test('Projetado sem nada mudado vale como o servidor publicou', () => {
  const data = payload();
  data.kpis.saldo12m = 123;
  assert.equal(Totais.porBase(data).proj.saldo12m, 123);
});

test('sem nenhum mês orçado, ou no Envelope, não há totais orçados', () => {
  const semOrcamento = payload();
  delete semOrcamento.budgetCoverage;
  const envelope = { ...payload(), budgetMode: 'envelope' };

  for (const data of [semOrcamento, envelope]) {
    const totais = Totais.porBase(data);
    assert.equal(totais.baseInicial, 'proj');
    assert.equal(totais.orcadoDisponivel, false);
  }
});

test('cobertura parcial abre em Projetado e mantém o Orçado com lacunas', () => {
  const data = payload();
  data.budgetCoverage = [true, false, true];
  data.months[1].receitaOrcada = null;
  const totais = Totais.porBase(data);

  assert.equal(totais.baseInicial, 'proj');
  assert.equal(totais.orcadoDisponivel, true);
  assert.deepEqual(totais.orc.cumulative, [900000, null, null]);
  assert.equal(/** @type {any} */ (totais.orc).budgetIncomplete, true);
});

test('janela sem meses não inventa total', () => {
  const totais = Totais.porBase({ months: [], kpis: {} });

  assert.equal(totais.baseInicial, 'proj');
  assert.deepEqual(totais.proj.cumulative, []);
  assert.equal(totais.orcadoDisponivel, false);
});
