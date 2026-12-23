// @ts-check
'use strict';
// Totais dos tooltips dos cards da Projeção quando um mês da janela está sem
// cobertura de orçamento (ou o saldo de abertura não veio). A regra é a mesma
// dos demais cards: lacuna é indisponível, nunca zero; e dinheiro não alocado
// sai dos valores, não de percentual arredondado.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadForecast } = require('./_forecast-page.js');

const flat = text => text.replace(/\u00a0/g, ' ');

/** Mês coberto do Big-4; `amounts` em centavos. */
const big4Month = (inc, amounts, livre = 0) => ({
  inc,
  fixed: { amt: amounts.fixed || 0 },
  guiltFree: { amt: amounts.guiltFree || 0 },
  savings: { amt: amounts.savings || 0 },
  investment: { amt: amounts.investment || 0 },
  outros: { amt: amounts.outros || 0 },
  livre,
});

/** Mês sem cobertura de orçamento, como `_big4Scenario` o publica. */
const uncoveredMonth = ym => ({
  ym, label: String(ym), inc: null,
  fixed: null, guiltFree: null, savings: null, investment: null,
  outros: null, livre: null,
});

function cen(over = {}) {
  return {
    months: [{ ym: 202608, label: 'Ago' }],
    receitaTotal: 0, despesaTotal: 0, orc: false, banda: [],
    big4: { months: [] }, netWorth: null,
    ...over,
  };
}

test('não alocado: receita − alocações reais, não o percentual arredondado', () => {
  const api = loadForecast();
  // Receita R$ 1.000,00, duas alocações de R$ 334,00: o percentual arredondado
  // (livre = 34%) reportaria R$ 340,00; o dinheiro real que sobra é R$ 332,00.
  const big4 = { months: [big4Month(100000, { fixed: 33400, guiltFree: 33400 }, 34)] };
  const totals = api._big4CardTotals(big4);
  assert.equal(totals.income, 100000);
  assert.equal(totals.free, 33200);

  const alloc = flat(api._cardTips({ kpis: { saldoBase: 0 } }, cen({ big4 }))[2]);
  assert.match(alloc, /não alocado: R\$ 332,00/);
  assert.doesNotMatch(alloc, /R\$ 340,00/, 'percentual arredondado não vira dinheiro');
});

test('pilares: mês sem cobertura deixa o total do pilar indisponível, nunca zero', () => {
  const api = loadForecast();
  const big4 = {
    months: [
      { ...big4Month(100000, { fixed: 40000 }, 60), ym: 202608 },
      uncoveredMonth(202609),
    ],
  };
  const totals = api._big4CardTotals(big4);
  assert.equal(totals.free, null, 'soma sem o mês coberto não é o não alocado da janela');
  assert.equal(totals.parts[0].amount, null, 'R$ 400 de um mês não é o total da janela');

  const alloc = flat(api._cardTips({ kpis: { saldoBase: 0 } }, cen({ big4 }))[2]);
  assert.doesNotMatch(alloc, /Fixos: R\$ 0,00/);
  assert.match(alloc, /Fixos: indisponível/);
  assert.match(alloc, /cobertura de orçamento incompleta/i);
});

test('patrimônio: fim da janela indisponível derruba resultado e variação', () => {
  const api = loadForecast();
  const serie = [100000, 200000, null];
  const totals = api._nwCardTotals({ serie, parts: {} });
  assert.equal(totals.result, null, 'não usa o último mês presente como fim da janela');
  assert.equal(totals.variation, null, 'a variação não cobre só parte do período');
  assert.equal(totals.endUnavailable, true);

  const nwTip = flat(api._cardTips({ kpis: { saldoBase: 0 } },
    cen({ netWorth: { serie, parts: {} } }))[3]);
  assert.doesNotMatch(nwTip, /patrimônio no fim da janela/);
  assert.doesNotMatch(nwTip, /variação no período/);
  assert.match(nwTip, /último mês da janela.*indisponíve/i);

  const completo = api._nwCardTotals({ serie: [100000, 200000], parts: {} });
  assert.equal(completo.result, 200000);
  assert.equal(completo.variation, 100000);
  assert.equal(completo.endUnavailable, false);
});

test('caixa: aportes e transferências reconciliam o saldo sem entrar no resultado', () => {
  const api = loadForecast();
  const tip = flat(api._cardTips(
    { kpis: { saldoBase: 500000, saldo12m: 700000 } },
    cen({
      receitaTotal: 100000, despesaTotal: 40000, saldo12m: 700000,
      months: [{ ym: 202608, label: 'Ago', aportes: 10000, transferencias: 20000 }],
    }))[0]);

  assert.match(tip, /receita projetada: R\$ 1\.000,00/);
  assert.match(tip, /despesa projetada: R\$ 400,00/, 'despesa é operacional');
  assert.match(tip, /aportes líquidos: −R\$ 100,00/);
  assert.match(tip, /outras transferências: R\$ 200,00/);
  assert.match(tip, /resultado do período \(receita − despesa\): R\$ 600,00/);
  assert.match(tip, /caixa no fim da janela: R\$ 7\.000,00/);
});

test('caixa: resgate (aporte negativo) não duplica o sinal', () => {
  const api = loadForecast();
  const tip = flat(api._cardTips(
    { kpis: { saldoBase: 0 } },
    cen({
      receitaTotal: 100000, despesaTotal: 40000,
      months: [{ ym: 202608, label: 'Ago', aportes: -10000, transferencias: 0 }],
    }))[0]);

  assert.match(tip, /aportes líquidos: \+R\$ 100,00/, 'resgate entra no caixa com sinal positivo');
  assert.doesNotMatch(tip, /−−/);
});

test('caixa: sem saldo de abertura só o resultado do período, com nota', () => {
  const api = loadForecast();
  const semAncora = flat(api._cardTips(
    { kpis: { saldoBase: null, saldo12m: 50000 } },
    cen({ saldo12m: 50000 }))[0]);
  assert.doesNotMatch(semAncora, /caixa no fim da janela: R\$/,
    'acumulado do período não é posição de caixa sem âncora');
  assert.match(semAncora, /resultado do período/);
  assert.match(semAncora, /saldo de abertura indisponível/i);

  const comAncora = flat(api._cardTips(
    { kpis: { saldoBase: 1000 } },
    cen({ saldo12m: 50000 }))[0]);
  assert.match(comAncora, /caixa no fim da janela: R\$ 500,00/);
  assert.doesNotMatch(comAncora, /saldo de abertura indisponível/i);
});
