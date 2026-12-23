'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadMes } = require('./_mes-harness');

test('Destino: rosca positiva, legenda completa e fatia que navega', () => {
  const { api, charts } = loadMes();
  const canvas = {};
  const host = {
    innerHTML: '', querySelectorAll: () => [],
    querySelector: selector => selector === '.destino-canvas' ? canvas : null,
  };
  const flow = {
    income: [{ value: 10000 }], totals: { income: 10000, expense: 5000 },
    spending: [{ group: 'Casa', value: 6000 }, { group: 'Reembolso', value: -1000 }],
    category: [{ group: 'Casa', category: 'Aluguel', value: 6000 }], buckets: { Casa: 'fixed' },
  };
  api.render({ destino: host }, { expenseFlow: flow }, { monthResult: {
    income: 10000, expense: 5000, result: 5000, savings: 3000, aportes: 2000,
    cash: 2500, consignadoPrincipal: 500, payroll: { total: 1000, patrocinadora: 600, fgts: 400 },
  } });
  const config = charts.at(-1)?.config;
  assert.equal(config?.type, 'doughnut');
  assert.deepEqual(Array.from(config.data.datasets[0].data), [6000]);
  assert.match(host.innerHTML, /destino-donut-center/);
  assert.match(host.innerHTML, /R\$\s*50,00/);
  assert.doesNotMatch(host.innerHTML, /Além das despesas|<details|não é saldo bancário/);
  assert.match(host.innerHTML, /Investimentos \+ patrocinadora e FGTS/);
  assert.doesNotMatch(host.innerHTML, /destino-hd-lines/);
  assert.equal(typeof config.options.onClick, 'function', 'a fatia navega para as Transações');
});

test('Destino: substitui e destrói gráficos, preserva zero e reembolso líquido sem fatia negativa', () => {
  const { api, charts } = loadMes();
  const host = { innerHTML: '', querySelectorAll: () => [], querySelector: selector => selector === '.destino-canvas' ? {} : null };
  const flow = { income: [{ value: 0 }], totals: { income: 0, expense: -100 },
    spending: [{ group: 'Reembolso', value: -100 }, { group: 'Zero', value: 0 }],
    category: [], buckets: {}, pillars: {
      fixed: { total: -100, categories: [] }, guiltFree: { total: 0, categories: [] }, other: { total: 0, categories: [] },
    } };
  api.render({ destino: host }, { expenseFlow: flow });
  assert.equal(charts.length, 0, 'sem despesa positiva não há rosca para desenhar');
  assert.match(host.innerHTML, /Reembolso/);
  assert.match(host.innerHTML, /−R\$\s*1,00/);
  api.renderDestino(flow);
  assert.equal(charts.length, 0, 'sem despesa positiva não há rosca para desenhar');
  assert.match(host.innerHTML, /Sem despesas neste período/);
  flow.spending = [{ group: 'Casa', value: 100 }]; flow.totals.expense = 100;
  api.renderDestino(flow);
  assert.equal(charts[0].destroyed, false);
  assert.match(host.innerHTML, /Total de despesas/);
  api.renderDestino(null);
  assert.equal(charts[0].destroyed, true);
  assert.match(host.innerHTML, /Sem dados/);
  flow.spending = [{ group: 'Casa', value: 100 }];
  api.renderDestino(flow); api.destroy();
  assert.equal(charts.at(-1).destroyed, true);
});

test('Destino: folha reconcilia a rosca e resgates preservam o sinal na linha de investimentos', () => {
  const { api, charts } = loadMes();
  const host = { innerHTML: '', querySelectorAll: () => [], querySelector: selector => selector === '.destino-canvas' ? {} : null };
  const summary = { income: 1000, expense: 750, result: 250, savings: -50, aportes: -100,
    payroll: { total: 50 }, cash: 300, consignadoPrincipal: 50 };
  const flow = { income: [{ value: 1000 }], spending: [{ group: 'Casa', value: 500 }],
    category: [], buckets: { Casa: 'fixed' }, totals: { income: 1000, expense: 500 },
    pillars: { fixed: { total: 500, categories: [] }, guiltFree: { total: 0, categories: [] }, other: { total: 0, categories: [] } } };
  api.render({ destino: host }, { expenseFlow: flow }, { monthResult: summary });
  api.renderDestino(flow);
  assert.deepEqual(Array.from(charts.at(-1).config.data.datasets[0].data), [500, 250]);
  assert.match(host.innerHTML, /Despesas descontadas no holerite/);
  assert.match(host.innerHTML, /−R\$\s*0,50/);
  assert.doesNotMatch(host.innerHTML, /−R\$\s*1,00/, 'os aportes saíram com a "Poupança do mês"');
  assert.match(host.innerHTML, /R\$\s*7,50/);
  assert.equal(summary.cash, 300);
  assert.equal(flow.spending.length, 1);
});
