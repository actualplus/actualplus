// @ts-check
'use strict';
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const Model = require('../web/dashboard-model');
const { createLocaleContext } = require('../lib/i18n');
const { semNbsp } = require('./_web-harness');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

// These tests catch a presenter using a global locale, stale server phrases,
// or localized values as financial inputs rather than the unchanged facts.
test('dashboard contexts localize credit facts independently, including old cached phrases', () => {
  const en = Model.createForLocale(createLocaleContext('en'));
  const pt = Model.createForLocale(createLocaleContext('pt-BR'));
  const facts = { accounts: { onBudget: [{ id: 'card', name: 'Cartão <original> & {{name}} (USD)' }] },
    profiles: { card: { actualAccountId: 'card', creditCard: { tier: 'atencao' }, sourceState: 'stale' } },
    revolving: { card: { amount: 123456, dueDate: '2026-10-05', text: 'frase antiga em português' } } };
  const before = structuredClone(facts);
  const result = en.creditAttentionView(facts);
  assert.equal(result.text, 'Credit needs attention · 1 account');
  assert.equal(result.count, 1);
  assert.equal(result.tone, 'bad');
  assert.ok(result.tooltip.startsWith(
    'An overdraft, card or card bill needs attention. Some data is outdated.\n'));
  assert.match(semNbsp(result.tooltip), /Cartão <original> & {{name}} \(USD\): US\$ 1,234\.56.*Oct 5/);
  assert.doesNotMatch(result.tooltip, /frase antiga|conta com/);
  assert.equal(pt.creditAttentionView(facts).text, 'Crédito exige atenção · 1 conta');
  assert.equal(Model.creditAttentionView(facts).text, 'Crédito exige atenção · 1 conta');
  assert.deepEqual(facts, before);
  assert.equal(en.creditAttentionView({}), null);
  assert.equal(en.creditEndView({ exhausted: true, date: null, disponivel: 0 }).text, 'Credit exhausted');
  assert.equal(en.creditEndView({ exhausted: false, date: null, disponivel: 0 }), null);
  const ending = en.creditEndView({ exhausted: false, date: '2026-10-12', disponivel: 240030 });
  assert.equal(ending.text, 'Credit runs out on Oct 12');
  assert.match(ending.tooltip, /^Date when the balance and overdraft run out/);
});

test('revolving balance uses the currency inferred from the actual account name, without a currency field', () => {
  const en = Model.createForLocale(createLocaleContext('en'));
  const view = en.creditAttentionView({
    accounts: { onBudget: [{ id: 'brl', name: 'Cartão BRL' }], offBudget: [{ id: 'usd', name: 'Cartão Dólar USD' }] },
    revolving: { brl: { amount: 123456, dueDate: '2026-10-05' }, usd: { amount: 123456, dueDate: '2026-10-05' } },
  });
  assert.equal(view.count, 2);
  assert.equal(view.tone, 'bad');
  assert.match(semNbsp(view.tooltip), /Cartão BRL: R\$ 1,234\.56/);
  assert.match(semNbsp(view.tooltip), /Cartão Dólar USD: US\$ 1,234\.56/);
});

test('dashboard agenda localizes horizon and expanders while preserving signed totals and boundaries', () => {
  const en = Model.createForLocale(createLocaleContext('en'));
  const pt = Model.createForLocale(createLocaleContext('pt-BR'));
  const upcoming = [{ id: 'near', date: '2026-10-20', amount: -100 },
    { id: 'later', date: '2026-10-21', amount: 250 }];
  const h = en.agendaHorizon(upcoming, '2026-10-13', 7);
  assert.equal(h.nearLabel, 'Next 7 days');
  assert.deepEqual(h.near, [upcoming[0]]);
  assert.equal(h.restTotal, 250);
  assert.equal(h.until, '2026-10-20');
  assert.equal(en.agendaHorizon(upcoming, '2026-10-30', 7).nearLabel, 'Upcoming through month end');
  assert.equal(pt.agendaHorizon(upcoming, '2026-10-13', 7).nearLabel, 'Próximos 7 dias');
  const lists = { overdue: [{ amount: -300, date: '2026-10-12' }],
    today: [{ amount: -900, date: '2026-10-13', status: 'paid' }], upcoming };
  const total = en.agendaTotals(lists.overdue, lists.today, lists.upcoming);
  assert.deepEqual(total, { net: -150, count: 3, inflow: 250, outflow: -400, until: '2026-10-21' });
  assert.deepEqual(pt.agendaTotals(lists.overdue, lists.today, lists.upcoming), total);
});

test('dashboard errors localize known codes and label escaped external details as technical', () => {
  const en = Model.createForLocale(createLocaleContext('en'));
  assert.equal(en.responseError({ code: 'dataFailed', error: 'Erro antigo' }), 'Could not load dashboard data.');
  assert.equal(en.responseError({ error: '<provider> & {{external}}' }), 'Technical detail: <provider> & {{external}}');
  assert.equal(en.responseError({}), 'Unknown error.');
});

