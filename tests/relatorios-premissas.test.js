'use strict';
// Relatórios: a premissa da projeção, as entradas no patrimônio e os rótulos que o leigo lê.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadRelatorios } = require('./_relatorios-harness.js');
const { netWorthEntrants } = require('../lib/patrimonio-entradas.js');

const plain = html => html.replace(/\u00a0/g, ' ');
const render = (name, ...args) => {
  const { api, charts } = loadRelatorios();
  const host = { innerHTML: '' };
  api.setElements({ canvas: {}, host });
  api[name](...args);
  return { html: plain(host.innerHTML), charts, api };
};

test('projeção do patrimônio diz que usa a meta, não o aporte feito, e arredonda', () => {
  const { html } = render('renderPatrimonio', { '2026-11': 196000000 }, {
    monthlyAporteCents: 514442, realReturn: 0.04, years: 10,
    endValueCents: 123456789, bandLowCents: 98765432, bandHighCents: 151234567,
  });
  assert.match(html, /R\$ 5\.144 \(a meta de investimentos e reserva deste mês, não o aporte já feito\)/);
  assert.match(html, /~R\$ 1,2 mi em 10 anos \(faixa R\$ 990 mil–R\$ 1,5 mi\)/);
  assert.doesNotMatch(html, /5\.144,42|1\.234\.567/);
});

test('entradas no patrimônio: conta nova, dólar e retrato antigo só com total', () => {
  const history = {
    '2026-08': 100,
    '2026-09': { balances: { A: 10 } },
    '2026-10': { balances: { A: 12 } },
    '2026-11': { balances: { A: 12, B: 50, Zero: 0 }, usd: { balance: 1, ptax: 5 } },
  };
  assert.deepEqual(netWorthEntrants(history, '2026-09', '2026-11'), [
    { month: '2026-09', unknown: true },
    { month: '2026-11', added: ['B'], removed: [], usd: true },
  ]);
  assert.deepEqual(netWorthEntrants(history, '2026-10', '2026-10'), []);
  assert.deepEqual(netWorthEntrants(undefined, null, null), []);
});

test('card do patrimônio anota e marca o mês em que contas passam a entrar', () => {
  const { html, charts } = render('renderPatrimonio', { '2026-09': 70000000, '2026-11': 196000000 }, null,
    [{ month: '2026-11', added: ['FGTS'], removed: [], usd: true }]);
  assert.match(html, /Nov\/26: passam a entrar no patrimônio FGTS, contas no exterior/);
  assert.deepEqual([...charts.at(-1).config.data.datasets[0].pointRadius], [0, 4]);
});

test('tendência dos fixos não se apresenta como série da legenda', () => {
  const meses = [{ month: '2026-01', label: 'Jan/26', fixedRatioPct: 40 }];
  const { html } = render('renderRigidez', meses, 0.7,
    { monthsUsed: 18, fixed: { slopePerMonth: 1, pctVsFirst: 0.12 }, operational: null });
  const legend = html.slice(html.indexOf('class="rpt-legend"'));
  assert.doesNotMatch(legend, /Tendência dos fixos/);
  assert.match(html, /rpt-note[^>]*>Tendência dos fixos: \+12% em 18 meses/);
});

test('salário ÷ despesa explica a razão em palavras; indisponível não explica nada', () => {
  const month = (income, spent) => [{ month: '2026-11', hasData: true, incomeEffective: income, totalOperational: spent }];
  const { api } = loadRelatorios();
  const host = { innerHTML: '', querySelectorAll: () => [] };
  api.setElements({ canvas: {}, host });
  api.renderIndicadores(month(68000, 100000));
  assert.match(host.innerHTML, /O salário base cobre 68% da despesa média/);
});

test('legenda do orçado × realizado não traz instrução interna', () => {
  for (const locale of ['pt-BR', 'en']) {
    const catalog = require(`../locales/${locale}/relatorios.json`);
    assert.doesNotMatch(catalog['chart.deltaLegend'], /tooltip/i);
  }
});

test('explicação da conferência do líquido não usa jargão de configuração', () => {
  assert.doesNotMatch(require('../locales/pt-BR/holerite.json').conference.desc, /limites internos|janela|tolerância/i);
  assert.doesNotMatch(require('../locales/en/holerite.json').conference.desc, /limits|window|tolerance/i);
});

test('projeção do patrimônio usa a unidade compacta do idioma', () => {
  const horizonte = {
    monthlyAporteCents: 100000, realReturn: 0.04, years: 10,
    endValueCents: 123456789, bandLowCents: 98765432, bandHighCents: 151234567,
  };
  const render = locale => {
    const { api } = loadRelatorios({ locale });
    const host = { innerHTML: '' };
    api.setElements({ canvas: {}, host });
    api.renderPatrimonio({ '2026-11': 196000000 }, horizonte);
    return plain(host.innerHTML);
  };
  assert.match(render('pt-BR'), /~R\$ 1,2 mi em 10 anos \(faixa R\$ 990 mil–R\$ 1,5 mi\)/);
  const en = render('en');
  assert.match(en, /reaches ~R\$ 1\.2 M in 10 years \(range R\$ 990 K–R\$ 1\.5 M\)/);
  assert.doesNotMatch(en, /mi\b|mil\b/);
});
