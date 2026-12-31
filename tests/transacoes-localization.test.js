'use strict';
require('./_setup');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const Model = require('../web/transacoes-model');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

test('installment copy follows the selected locale', () => {
  const en = Model.createForLocale(createLocaleContext('en'));
  const pt = Model.createForLocale(createLocaleContext('pt-BR'));
  assert.equal(en.installmentLocale().t('installments:filter'), 'Installments');
  assert.equal(pt.installmentLocale().t('installments:filter'), 'Parceladas');
  assert.equal(en.installmentLocale().t('installments:label', { number: 2, total: 5 }), 'Installment 2 of 5');
  assert.equal(pt.installmentLocale().t('installments:label', { number: 2, total: 5 }), 'Parcela 2 de 5');
  const view = en.installmentView({
    number: 2, total: 5, purchaseDate: '2026-10-01', totalAmount: 12345,
    billDueDate: '2026-11-10', linkedCount: 5, linkState: 'complete', transactions: [],
  });
  assert.equal(view.label, 'Installment 2 of 5');
  assert.match(view.bill, /^Statement due on /);
  assert.equal(view.editHint, 'Editing category, payee or description changes all 5 installments of this purchase.');
  assert.doesNotMatch(view.label + view.bill + view.editHint, /Parcela|Fatura|Editar/);
});

test('transaction locale contexts preserve financial filters and external names independently', () => {
  const en = Model.createForLocale(createLocaleContext('en'));
  const pt = Model.createForLocale(createLocaleContext('pt-BR'));
  const rows = [
    { id: 'a', amount: -12345, date: '2026-10-12', flowKind: 'despesa', categoryName: '🛒 Mercado', accountName: 'Conta', description: 'Pão <Casa> & Família' },
    { id: 'b', amount: 50000, date: '2026-10-12', flowKind: 'receita' },
    { id: 'c', amount: -90000, date: '2099-12-31', flowKind: 'despesa' },
  ];
  assert.deepEqual(en.aggregate(rows, { asOf: '2026-10-12' }), pt.aggregate(rows, { asOf: '2026-10-12' }));
  assert.equal(en.aggregate(rows, { asOf: '2026-10-12' }).net, 37655);
  for (const model of [en, pt]) {
    assert.equal(model.matchesTransaction(rows[0], { q: 'PAO', kind: 'all', scope: 'on' }), true);
    assert.equal(model.categoryText(rows[0].categoryName), 'Mercado');
  }
  assert.equal(en.rangeLabel({ de: '2026-10-12', ate: '2026-10-13' }), 'Oct 12 to Oct 13');
  assert.equal(pt.rangeLabel({ de: '2026-10-12', ate: '2026-10-13' }), '12/10 a 13/10');
  assert.equal(en.responseError({ code: 'split', error: 'texto antigo' }), 'Split transaction: edit in Actual.');
  assert.equal(pt.responseError({ code: 'split' }), 'transação dividida: altere no Actual');
  assert.equal(en.responseError({ error: '<provider> & {{value}}' }), 'Technical detail: <provider> & {{value}}');
});

test('partial-data warning and retry are localized in both languages', () => {
  const pt = createLocaleContext('pt-BR');
  const en = createLocaleContext('en');
  assert.match(pt.t('transacoes:rangePartial', { months: 'outubro de 2026' }), /parciais.*outubro de 2026/);
  assert.match(en.t('transacoes:rangePartial', { months: 'October 2026' }), /Partial data.*October 2026/);
  assert.equal(pt.t('transacoes:rangeRetry'), 'Tentar novamente');
  assert.equal(en.t('transacoes:rangeRetry'), 'Try again');
});

test('transaction plurals retain zero, singular and plural semantics', () => {
  for (const locale of ['en', 'pt-BR']) {
    const ctx = createLocaleContext(locale);
    const catalog = require('../locales/' + locale + '/transacoes.json');
    for (const count of [0, 1, 2]) {
      const suffix = count === 0 ? 'zero' : count === 1 ? 'one' : 'other';
      assert.equal(ctx.t('transacoes:count', { count }), catalog['count_' + suffix].replace('{{count}}', String(count)));
      assert.equal(ctx.t('transacoes:review.applySuggestions', { count }), catalog.review['applySuggestions_' + suffix].replace('{{count}}', String(count)));
    }
  }
});
