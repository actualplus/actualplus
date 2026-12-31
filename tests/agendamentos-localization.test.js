// @ts-check
'use strict';
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const model = require('../web/agendamentos-model');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });
const recurrence = (kind, extra = {}) => ({ kind, interval: 1, perYear: 12, day: 15, weekday: 5, month: 4, weekend: null, lastDate: null, ...extra });
const item = (id, extra = {}) => ({ id, name: 'Outros <nome> & {{keep}}', direction: 'out', pillar: 'fixed', amount: 123456,
  perMonth: 123456, inCost: true, countsMonthly: true, endsThisMonth: false, approx: false, recurrence: recurrence('monthly'),
  next: { date: '2026-10-15', dueDate: '2026-10-15', status: 'upcoming' }, detail: { nextDates: [], payments: [], stale: null }, ...extra });

test('Agendamentos: independent contexts translate all recurrence families while keeping civil dates and conversion precision', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const pt = model.createForLocale(createLocaleContext('pt-BR'));
  /** @type {Array<[ReturnType<typeof recurrence>, string, string]>} */
  const cases = [
    [recurrence('once'), 'once', 'uma vez'],
    [recurrence('daily'), 'every day', 'todo dia'],
    [recurrence('daily', { interval: 2 }), 'every 2 days', 'a cada 2 dias'],
    [recurrence('weekly'), 'every Friday', 'toda sexta'],
    [recurrence('weekly', { interval: 2 }), 'every 2 weeks · Friday', 'a cada 2 semanas · sexta'],
    [recurrence('monthly', { day: -1 }), 'last day of each month', 'todo último dia'],
    [recurrence('monthly', { interval: 6, month: 10, day: 20 }), 'Apr and Oct · day 20', 'abr e out · dia 20'],
    [recurrence('monthly', { interval: 5 }), 'every 5 months · day 15', 'a cada 5 meses · dia 15'],
    [recurrence('yearly', { day: 20, month: 1 }), 'Jan 20', '20 de jan'],
  ];
  for (const [r, english, portuguese] of cases) {
    assert.equal(en.repeatText(r), english);
    assert.equal(pt.repeatText(r), portuguese);
    assert.equal(model.repeatText(r), portuguese);
  }
  assert.equal(en.conversionText({ perYear: 52.25 }), '× 52.25 ÷ 12');
  assert.equal(pt.conversionText({ perYear: 52.25 }), '× 52,25 ÷ 12');
  assert.equal(en.dateNote({ date: '2026-08-17', nominal: '2026-08-15' }), 'Monday · Aug 15 is Saturday');
  assert.match(en.ruleText(item('x', { approx: true, recurrence: recurrence('monthly', { weekend: 'before', lastDate: '2027-06-30' }) })), /previous business day.*R\$\s1,234.56.*Jun 30, 2027/);
  assert.equal(en.endText({ lastDate: '2027-06-30' }, false), 'through Jun/27');
});

test('Agendamentos: group/month/pillar totals, order, IDs and external names are identical between contexts', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const pt = model.createForLocale(createLocaleContext('pt-BR'));
  const items = [item('out'), item('income', { direction: 'in', pillar: 'income', amount: 500000 }),
    item('once', { recurrence: recurrence('once'), countsMonthly: false, perMonth: null }),
    item('foreign', { inCost: false, countsMonthly: false, outsideReason: 'conta-em-dolar' })];
  const months = [{ month: '2026-10', total: 123456, paid: 23456, pending: 100000,
    occurrences: [{ id: 'out', date: '2026-10-15', status: 'paid' }, { id: 'income', date: '2026-10-10', status: 'upcoming' }] }];
  const before = structuredClone({ items, months });
  const numbers = groups => groups.map(({ label: _label, conversion: _conversion, ...group }) => group);
  assert.deepEqual(numbers(en.groups(items, 'all')), numbers(pt.groups(items, 'all')));
  assert.deepEqual(numbers(en.monthGroups(items, months, '2026-10', 'all')), numbers(pt.monthGroups(items, months, '2026-10', 'all')));
  assert.equal(en.monthTitle('2026-10'), 'Schedules in October');
  assert.match(en.monthBars(months)[0].tooltip, /^Month: Oct\/26\nPaid: R\$\s234.56\nPending: R\$\s1,000.00\n\nTotal for the month: R\$\s1,234.56$/);
  assert.equal(en.pillarLabel('income'), 'Inflow');
  assert.equal(en.pillarLabel('savings'), 'Emergency fund');
  assert.equal(en.outsideText('conta-em-dolar'), 'USD account');
  assert.deepEqual({ items, months }, before);
});

test('Agendamentos: stale payments, states, plurals and zero stay localized without losing signs or counts', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  assert.match(en.staleText({ direction: 'down', average: 120000, ratio: -0.0515 }), /below.*R\$\s1,200.00.*−5.1%/);
  assert.equal(en.staleText(null), '');
  assert.equal(en.monthDatesText([{ date: '2026-10-01', status: 'paid' }, { date: '2026-10-02', status: 'overdue', daysLate: 1 }]), '1 paid, 2 1 day');
  assert.equal(en.paymentRows({ amount: 123456, detail: { payments: [{ date: '2026-10-01', amount: -123456 }] } })[0].diff, 'same');
  assert.equal(en.headline({ asOf: '2026-10-14', items: [] }).count, 0);
  assert.equal(en.emptyText('out', '2026-10'), 'No scheduled outflows in October.');
  assert.equal(en.emptyText('in', null), 'No scheduled inflows.');
  assert.equal(en.costNotes({ ending: { count: 0, total: 0 }, once: { count: 0, total: 0 }, outside: { count: 0, total: 0 } }).length, 0);
  assert.match(en.costNotes({ ending: { count: 2, total: 20000 }, once: { count: 0, total: 0 }, outside: { count: 0, total: 0 } })[0], /^2 schedules end this month.*R\$\s200.00.*excluded/);
});

test('Agendamentos: USD schedules keep their currency in rule/payment/stale details and never enter BRL totals', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const usd = item('usd', { account: { name: 'Conta USD <original>' }, inCost: false, countsMonthly: false,
    outsideReason: 'conta-em-dolar', approx: true, detail: { payments: [{ date: '2026-10-01', amount: -123556 }] } });
  assert.match(en.ruleText(usd), /US\$\s1,234.56/);
  assert.match(en.paymentRows(usd)[0].diff, /^\+US\$\s1.00$/);
  assert.match(en.staleText({ direction: 'up', average: 123556, ratio: 0.1 }, 'USD'), /US\$\s1,235.56/);
  assert.equal(en.groups([usd], 'out')[0].perMonth, 0);
  assert.equal(en.formatItemAmount(usd, 123456).replace(/\u00a0/g, ' '), 'US$ 1,234.56');
});

test('Agendamentos: excluded-cost notes present BRL and USD separately instead of labelling their sum as BRL', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const usd = item('usd', { amount: 123456, inCost: false, countsMonthly: false, outsideReason: 'conta-em-dolar' });
  const brl = item('transfer', { amount: 320000, inCost: false, countsMonthly: false, outsideReason: 'transferencia-entre-contas' });
  const before = structuredClone([usd, brl]);
  const note = en.costNotes(en.frequencyRows([usd, brl]))[0];
  assert.match(note, /R\$\s3,200.00/);
  assert.match(note, /US\$\s1,234.56/);
  assert.doesNotMatch(note, /R\$\s4,434.56/);
  assert.deepEqual([usd, brl], before);
});
