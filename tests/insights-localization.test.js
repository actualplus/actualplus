// @ts-check
'use strict';
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const model = require('../web/insights-model');
const { buildWeekendFixture } = require('../tools/screenshots/weekend-fixture.js');
const { buildMoneyCostFixture } = require('../tools/screenshots/money-cost-fixture.js');
const { buildRecurringFixture } = require('../tools/screenshots/recurring-fixture.js');
const { buildOutliersFixture } = require('../tools/screenshots/outliers-fixture.js');
const { buildSpendFreeFixture } = require('../tools/screenshots/spend-free-fixture.js');
const { buildDebtReserveFixture } = require('../tools/screenshots/debt-reserve-fixture.js');

const NOW = new Date('2026-06-12T14:00:00');
// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: NOW });

function contexts() {
  return {
    en: model.createForLocale(createLocaleContext('en')),
    pt: model.createForLocale(createLocaleContext('pt-BR')),
  };
}

test('Insights: finais de semana mudam de idioma sem perder valores nem janela', () => {
  const { en, pt } = contexts();
  const fixture = buildWeekendFixture(NOW);
  const a = en.buildWeekendView(fixture);
  const b = pt.buildWeekendView(fixture);
  assert.equal(a.weekends[0].label, 'Apr 17–19');
  assert.equal(b.weekends[0].label, '17–19/04');
  assert.equal(a.weekends[0].status, 'Complete weekend');
  assert.equal(b.weekends[0].status, 'Final de semana completo');
  assert.equal(a.weekends.at(-1).status, 'In progress');
  assert.equal(b.weekends.at(-1).status, 'Em andamento');
  assert.deepEqual(a.weekends[0].days.map(day => day.label), ['Friday', 'Saturday', 'Sunday']);
  assert.deepEqual(b.weekends[0].days.map(day => day.label), ['Sexta-feira', 'Sábado', 'Domingo']);
  assert.equal(a.subtitle, 'average of 8 complete weekends (Friday to Sunday)');
  assert.equal(b.subtitle, 'média de 8 finais de semana completos (sexta a domingo)');
  assert.equal(a.windowLabel, 'Apr 17 to Jun 14');
  assert.equal(b.windowLabel, '17/04 a 14/06');
  assert.equal(a.weekends[0].totalLabel.replace(/\s/g, ' '), 'R$ 280.00');
  assert.equal(a.weekends[0].total, b.weekends[0].total);
  assert.equal(a.averageReais, b.averageReais);
});

test('Insights: custo do dinheiro traduz componentes e notas, mantendo centavos', () => {
  const { en, pt } = contexts();
  const fixture = buildMoneyCostFixture(NOW);
  const a = en.buildMoneyCostView(fixture);
  const b = pt.buildMoneyCostView(fixture);
  assert.deepEqual(a.components.map(item => item.label), [
    'Overdraft and late-payment interest', 'Loan interest', 'Loan monetary correction',
    'IOF', 'Loan insurance and fees', 'Fees',
  ]);
  assert.deepEqual(b.components.map(item => item.label), [
    'Juros de cheque especial e atraso', 'Juros de empréstimo', 'Correção monetária de empréstimo',
    'IOF', 'Seguro e taxas de empréstimo', 'Tarifas',
  ]);
  assert.equal(a.components[0].total, b.components[0].total);
  assert.match(a.windowLabel, /^Jun 13, 2025 to Jun 12, 2026$/);
  assert.match(b.windowLabel, /^13\/06\/2025 a 12\/06\/2026$/);
  assert.equal(a.missingNote,
    'Paid installment without recorded interest is left out: Installment 01/2026 · statement · Dívida Imóvel.');
  assert.equal(b.missingNote,
    'Prestação paga sem juros registrados fica fora: Prestação 01/2026 · extrato · Dívida Imóvel.');
  const description = view => view.months.flatMap(month => month.transactions)
    .find(row => row.id === 'f1')?.description;
  assert.equal(description(a), 'Installment 08/2026 · statement',
    'a competência e a origem chegam estruturadas; a descrição é montada no idioma da tela');
  assert.equal(description(b), 'Prestação 08/2026 · extrato');
  assert.equal(a.coverageLabel, 'identified cost · 1 entry left out');
  assert.equal(b.coverageLabel, 'custo identificado · 1 lançamento fora');
  assert.equal(a.months[0].countLabel, '2 entries');
  assert.equal(b.months[0].countLabel, '2 lançamentos');
});

test('Insights: recorrências, fora do padrão e dias sem gasto localizam rótulos e plurais', () => {
  const { en, pt } = contexts();
  const recurring = buildRecurringFixture(NOW);
  const a = en.buildRecurringView(recurring);
  const b = pt.buildRecurringView(recurring);
  assert.equal(a.countLabel, '7 active payments');
  assert.equal(b.countLabel, '7 pagamentos ativos');
  assert.ok(a.active.every(row => row.sinceLabel.startsWith('since ')));
  assert.ok(b.active.every(row => row.sinceLabel.startsWith('desde ')));
  assert.match(a.active[0].lastLabel, /^last payment on /);
  assert.match(b.active[0].lastLabel, /^último pagamento em /);
  const newer = a.active.find(row => row.tags.some(tag => tag.kind === 'new'));
  if (newer) assert.match(newer.tags.find(tag => tag.kind === 'new').tooltip, /^Started on [A-Z][a-z]{2} \d{1,2}/);
  const adjusted = a.active.find(row => row.tags.some(tag => tag.kind === 'up' || tag.kind === 'down'));
  const adjustedPt = b.active.find(row => row.tags.some(tag => tag.kind === 'up' || tag.kind === 'down'));
  assert.match(adjusted.tags.find(tag => tag.kind !== 'new').text, /^adjustment [+−]/);
  assert.match(adjustedPt.tags.find(tag => tag.kind !== 'new').text, /^reajuste [+−]/);

  const outliers = buildOutliersFixture(NOW);
  const c = en.buildOutliersView(outliers);
  const d = pt.buildOutliersView(outliers);
  assert.equal(c.countLabel, '6 purchases');
  assert.equal(d.countLabel, '6 compras');
  assert.match(c.top[0].tags[0].tooltip, /median entry of the category.*R\$.*145\.00$/);
  assert.match(d.top[0].tags[0].tooltip, /mediana dos lançamentos da categoria.*R\$.*145,00$/);
  assert.equal(c.top.length, 5);
  assert.equal(d.top.length, 5);

  const free = buildSpendFreeFixture(NOW);
  const e = en.buildSpendFreeView(free);
  const f = pt.buildSpendFreeView(free);
  assert.match(e.leadLabel, /^\d+ of 30 days$/);
  assert.match(f.leadLabel, /^\d+ de 30 dias$/);
  assert.match(e.contextLabel, /^no guilt-free spending through /);
  assert.match(f.contextLabel, /^sem gasto livre até /);
  assert.deepEqual(e.rows.map(row => row.label), ['Last 90 days', 'Longest streak in 90 days',
    'Days in a row without guilt-free spending, through yesterday']);
  assert.deepEqual(f.rows.map(row => row.label), ['Últimos 90 dias', 'Maior sequência em 90 dias',
    'Dias seguidos sem gasto livre até ontem']);
  assert.equal(e.rows[1].value, f.rows[1].value.replace('dias', 'days'));

  const zero = { active: [], stopped: [recurring.active[0]], monthlyTotal: 0 };
  assert.equal(en.buildRecurringView(zero).countLabel, '0 active payments');
  assert.equal(pt.buildRecurringView(zero).countLabel, '0 pagamentos ativos');
});

test('Insights: dívida ou Reserva localiza escada, taxas e método com os mesmos números', () => {
  const { en, pt } = contexts();
  const fixture = buildDebtReserveFixture(NOW);
  const a = en.buildDebtReserveView(fixture);
  const b = pt.buildDebtReserveView(fixture);
  assert.deepEqual(a.steps.map(step => step.title).slice(0, 3), [
    'Revolving credit', '1-month emergency fund', 'Loans, from the highest interest to the lowest',
  ]);
  assert.deepEqual(b.steps.map(step => step.title).slice(0, 3), [
    'Crédito rotativo', 'Reserva de 1 mês', 'Empréstimos, do maior juro ao menor',
  ]);
  assert.match(a.steps[0].items[0].detail, /8%.*interest \+ IOF tax.*Mar\/26, Apr\/26, May\/26/);
  assert.match(b.steps[0].items[0].detail, /8%.*juros \+ IOF.*Mar\/26, Abr\/26, Mai\/26/);
  assert.match(a.steps[0].items[0].rateTooltip, /contractual rate.*CET/);
  assert.match(b.steps[0].items[0].rateTooltip, /taxa contratual nem o CET/);
  assert.match(a.steps[0].items[0].name, /^Overdraft · /);
  assert.match(b.steps[0].items[0].name, /^Cheque especial · /);
  assert.match(a.steps[0].note, /^Paying it back reopens the limit/);
  assert.match(b.steps[0].note, /^Pagar reabre o limite/);
  assert.match(a.steps[1].note, /^An early payment does not come back/);
  assert.match(b.steps[1].note, /^Parcela antecipada não volta/);
  assert.match(a.steps[2].items[0].detail, /p\.a\./);
  assert.match(b.steps[2].items[0].detail, /a\.a\./);
  assert.equal(a.sim, null);
  assert.equal(b.sim, null);

  const simEn = en.buildDebtReserveView(fixture, { open: true, amount: 500000 });
  const simPt = pt.buildDebtReserveView(fixture, { open: true, amount: 500000 });
  assert.equal(simEn.amountText, '5,000');
  assert.equal(simPt.amountText, '5.000');
  assert.equal(simEn.sim.caption.replace(/\u00a0/g, ' '), 'Where the R$ 5,000.00 goes');
  assert.equal(simPt.sim.caption.replace(/\u00a0/g, ' '), 'Para onde vão os R$ 5.000,00');
  assert.equal(simEn.sim.rows.length, simPt.sim.rows.length);
  assert.match(simEn.sim.savedLabel, /^≈ .* per month$/);
  assert.match(simPt.sim.savedLabel, /^≈ .* por mês$/);
  assert.match(simPt.sim.bars[0].rateLabel, /%$/);
  assert.doesNotMatch(simPt.sim.bars[0].rateLabel, /a\.a\./);

  const methodEn = en.buildDebtReserveMethod(fixture);
  const methodPt = pt.buildDebtReserveMethod(fixture);
  assert.deepEqual(methodEn.map(section => section.title), [
    'The order', 'When the loan comes before the emergency fund', 'Where the rates come from', 'Simulation',
  ]);
  assert.deepEqual(methodPt.map(section => section.title), [
    'A ordem', 'Quando o empréstimo vem antes da Reserva', 'De onde vêm as taxas', 'Simulação',
  ]);
  assert.match(methodEn[0].items[0], /^Revolving credit:/);
  assert.match(methodPt[0].items[0], /^Crédito rotativo:/);
  assert.match(methodEn[2].items[0], /last 3 completed months.*following month/);
  assert.match(methodPt[2].items[0], /últimas 3 competências fechadas.*mês seguinte/);
});

test('Insights: exportação sem contexto continua em pt-BR', () => {
  const fixture = buildWeekendFixture(NOW);
  const view = model.buildWeekendView(fixture);
  assert.equal(view.weekends[0].status, 'Final de semana completo');
  assert.equal(view.weekends[0].days[0].label, 'Sexta-feira');
  assert.equal(model.buildMoneyCostView(buildMoneyCostFixture(NOW)).components[0].label,
    'Juros de cheque especial e atraso');
});
