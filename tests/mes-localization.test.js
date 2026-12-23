// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadMes } = require('./_mes-harness');
const { semNbsp } = require('./_web-harness');

const timeline = {
  month: '2026-10', todayIndex: 0, saldoInicial: -123456,
  days: [{ day: 1, date: '2026-10-01', income: 100000, expense: 90000, cash: 10000,
    actual: { income: 100000, expense: 90000, refund: 10000, estorno: 1234, technical: -30000 },
    forecast: { income: 0, expense: 60000, refund: 20000, overdue: 60000 }, isHybrid: true },
  { day: 2, date: '2026-10-02', income: 200000, expense: 0, cash: 200000,
    isForecast: true, holiday: 'Natal' }],
};

test('Mês: independent contexts localize the balance chart, summaries, canvas marker and tooltip without changing chart values', () => {
  const en = loadMes('en'); const pt = loadMes('pt-BR');
  const before = structuredClone(timeline);
  en.api.renderTimeline(timeline);
  assert.match(en.host.innerHTML, /<span data-tooltip="[^"]*">Balance<\/span>/);
  assert.doesNotMatch(en.host.innerHTML, /Scheduled through month end|tl-fcast-toggle/);
  assert.match(semNbsp(en.host.innerHTML), /−R\$ 1,434.56/);
  assert.match(en.host.innerHTML, /actual: income/);
  assert.doesNotMatch(en.host.innerHTML, /Fluxo|Realizado|Agendado|Dia 1/);
  const chart = en.charts[0].config;
  assert.equal(chart.options.plugins.tooltip.callbacks.title([{ dataIndex: 0 }]), 'Day 1 · actual + scheduled');
  const lines = chart.options.plugins.tooltip.callbacks.label({ dataIndex: 0 }).map(semNbsp);
  assert.ok(lines.includes('Income received  +R$ 1,012.34'));
  assert.ok(lines.includes('Actual expense credit  +R$ 100.00'));
  assert.ok(lines.includes('Income reversal  −R$ 12.34'));
  assert.ok(lines.includes('of which overdue  R$ 600.00'));
  // Dia híbrido: o acumulado é o REALIZADO; o agendado do dia vira o projetado ao fim do dia.
  assert.ok(lines.includes('Accumulated this month  −R$ 1,434.56'), lines.join(' | '));
  assert.ok(lines.includes('Projected at end of day (with scheduled): −R$ 1,134.56'), lines.join(' | '));
  const written = [];
  const ctx = new Proxy({ fillText: text => written.push(text) }, { get: (target, key) => target[key] || (() => {}) });
  en.charts[0].config.plugins[0].afterDatasetsDraw({ scales: { x: { getPixelForValue: () => 1 } }, chartArea: { top: 0, bottom: 100 }, ctx });
  assert.deepEqual(written, ['today']);
  pt.api.renderTimeline(timeline);
  assert.match(pt.host.innerHTML, /<span data-tooltip="[^"]*">Saldo<\/span>/);
  assert.equal(pt.charts[0].config.options.plugins.tooltip.callbacks.title([{ dataIndex: 0 }]), 'Dia 1 · realizado + agendado');
  assert.equal(JSON.stringify(chart.data), JSON.stringify(pt.charts[0].config.data));
  assert.deepEqual(timeline, before);
});

test('Mês: calendar keeps Brazilian civil dates and holidays while localizing weekdays, compact amounts and escaped details', () => {
  const en = loadMes('en'); const pt = loadMes();
  en.api.renderCalendario(timeline);
  assert.match(en.host.innerHTML, /Calendar/);
  assert.match(en.host.innerHTML, /<span class="rcal-w">S<\/span><span class="rcal-w">M<\/span>/);
  assert.match(en.host.innerHTML, /\+2K/);
  assert.match(en.host.innerHTML, /Holiday: Christmas/);
  assert.match(en.host.innerHTML, /expense credit/);
  en.api.renderCalendario({ ...timeline, days: [{ ...timeline.days[1], holiday: 'Natal & <Família> {{keep}}' }] });
  assert.match(en.host.innerHTML, /Natal &amp; &lt;Família&gt; {{keep}}/);
  pt.api.renderCalendario(timeline);
  assert.match(pt.host.innerHTML, /\+2k/);
  assert.match(pt.host.innerHTML, /Feriado: Natal/);
});

test('Mês: destination localizes system labels from provenance and preserves colliding external names', () => {
  const en = loadMes('en');
  const flow = { partial: true, totals: { income: 500000, expense: 100000 }, income: [{ value: 500000 }],
    spending: [{ group: 'Outros', value: 75000 }, { group: null, groupKind: 'other', value: 25000 }],
    category: [], buckets: {} };
  const before = structuredClone(flow);
  en.api.renderDestino(flow);
  assert.match(en.host.innerHTML, /Spending by group/);
  assert.match(en.host.innerHTML, /Result so far/);
  assert.match(en.host.innerHTML, /Outros/);
  assert.match(en.host.innerHTML, />Other</);
  assert.match(en.host.innerHTML, /75.0% of expense/);
  assert.doesNotMatch(en.host.innerHTML, /% da despesa/);
  assert.deepEqual(flow, before);
  assert.doesNotMatch(en.host.innerHTML, /destino-drill|<details/);
});

test('Mês: result is labelled by sign in the current and closed month; zero and pillar identity', () => {
  const { api, host } = loadMes('en');
  assert.match(api._renderDestinoHeader({ partial: true, totals: { income: 0, expense: 123 } }), /Result so far/);
  assert.match(api._renderDestinoHeader({ partial: true, totals: { income: 123, expense: 0 } }), /Result so far/);
  assert.match(api._renderDestinoHeader({ totals: { income: 0, expense: 123 } }), /Monthly deficit/);
  assert.match(api._renderDestinoHeader({ totals: { income: 0, expense: 0 } }), /Monthly result/);
  const threeLines = api._renderDestinoHeader({ totals: { income: 1000, expense: 0 } },
    { result: 1000, savings: 200, cash: 800, aportes: 200, payroll: null, savingsRate: null });
  assert.match(threeLines, /Monthly surplus/);
  assert.doesNotMatch(threeLines, /Monthly savings|Left in cash/);
  assert.match(threeLines, /data-tooltip="Income minus expense/);
  api.renderDestino({ income: [], spending: [{ group: 'nome externo', value: 100 }], category: [], totals: { income: 0, expense: 100 } });
  assert.match(host.innerHTML, /nome externo/);
  assert.doesNotMatch(host.innerHTML, /By pillar|Fixed costs/, 'o Dashboard não tem corte por pilar');
  api.renderDestino(null);
  assert.match(host.innerHTML, /No data in this period/);
});
