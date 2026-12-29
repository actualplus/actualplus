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

/** Payload de 13 meses, o primeiro em curso, com a cobertura orçada dada.
 * @param {boolean[]} budgetCoverage @param {object} [extra] */
function janela13(budgetCoverage, extra = {}) {
  const months = Array.from({ length: 13 }, (_, i) => {
    const d = new Date(2026, 11 + i, 1);
    return { ym: d.getFullYear() * 100 + d.getMonth() + 1, receita: 1000,
      receitaOrcada: budgetCoverage[i] ? 900 : null, transferencias: 0 };
  });
  return { months, budgetCoverage, inicioTotais: 1, buckets: [], kpis: { saldoBase: 0 }, ...extra };
}

test('o 13º mês sem orçamento não troca a base de abertura e fica como lacuna', () => {
  const totais = Totais.porBase(janela13([...Array(12).fill(true), false]));
  assert.equal(totais.baseInicial, 'orc');
  assert.equal(totais.orc.grade.receita[12], null);
  assert.equal(totais.orc.receitaTotal, null, 'o total com lacuna não vira zero nem soma parcial');
  assert.equal(totais.orc.saldoFimAno, null);
});

test('lacuna nos 12 primeiros meses e Envelope continuam abrindo em Projetado', () => {
  const lacuna = [true, true, false, ...Array(10).fill(true)];
  assert.equal(Totais.porBase(janela13(lacuna)).baseInicial, 'proj');
  const envelope = janela13(Array(13).fill(true), { budgetMode: 'envelope' });
  assert.equal(Totais.porBase(envelope).baseInicial, 'proj');
});

test('os totais recalculados somam os 12 meses completos, não o mês em curso', () => {
  const orc = Totais.porBase(janela13(Array(13).fill(true))).orc;
  assert.equal(orc.receitaTotal, 12 * 900);
  assert.equal(orc.saldo12m, 13 * 900, 'o acumulado passa pelo mês em curso');
});
