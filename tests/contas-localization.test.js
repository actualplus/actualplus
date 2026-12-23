// @ts-check
'use strict';
const setup = require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const Model = require('../web/contas-model');
const fixtures = require('../tools/screenshots/fixtures');
const { startTestServer, req, login } = require('./_http-helpers');
const { loadParameters } = require('../lib/parameters');

const en = createLocaleContext('en');
const pt = createLocaleContext('pt-BR');
test.afterEach(() => setup.writeParameters());

test('account contexts keep financial facts, states and budget names independent of locale', () => {
  const english = Model.createForLocale(en), portuguese = Model.createForLocale(pt);
  const before = JSON.stringify(fixtures.contas);
  for (const model of [english, portuguese]) {
    assert.deepEqual(model.splitFavorites(fixtures.contas.accounts, ['a1', 'a5']), Model.splitFavorites(fixtures.contas.accounts, ['a1', 'a5']));
    for (const a of [...fixtures.contas.accounts.onBudget, ...fixtures.contas.accounts.offBudget]) {
      assert.deepEqual(model.billSummary(a), Model.billSummary(a));
      assert.deepEqual(model.openBillSummary(a), Model.openBillSummary(a));
      const expected = Model.accountFinancialSummary(a), actual = model.accountFinancialSummary(a);
      for (const key of ['kind', 'tier', 'meterPct', 'details', 'unarranged', 'lines', 'stale', 'sourceUpdatedAt']) assert.deepEqual(actual[key], expected[key]);
    }
  }
  const card = fixtures.contas.debts.cards[0];
  const a = english.debtCardView(card, fixtures.contas.indicadores), b = portuguese.debtCardView(card, fixtures.contas.indicadores);
  assert.equal(a.title, b.title);
  assert.equal(a.latestInstallment.effect.direction, b.latestInstallment.effect.direction);
  assert.equal(a.metrics[0].value, en.fmt.fmtBRL(-card.balance));
  assert.equal(b.metrics[0].value, pt.fmt.fmtBRL(-card.balance));
  assert.equal(a.latestInstallment.rows[1].label, 'Index adjustment');
  assert.equal(a.indicator.key, b.indicator.key);
  assert.equal(english.transactionCountText(1, 1), '1 transaction this month');
  assert.equal(portuguese.transactionCountText(1, 1), '1 lançamento no mês');
  assert.equal(english.transactionCountText(35, 20), '20 of 35 transactions this month');
  assert.equal(english.transactionCountText(0, 0), '0 transactions this month');
  assert.equal(english.transactionPager(35, 20).label, 'Load more');
  assert.equal(portuguese.transactionPager(35, 20).label, 'Carregar mais');
  assert.equal(english.transactionPager(35, 35).doneLabel, 'All transactions for the month are shown.');
  assert.equal(portuguese.transactionPager(35, 35).doneLabel, 'Todas as transações do mês estão na tela.');
  assert.equal(JSON.stringify(fixtures.contas), before);
});

test('account attention translates stable artifact/revolving facts and preserves external literal text', () => {
  const model = Model.createForLocale(en);
  const account = { id: 'card', name: '<Cartão> & {{value}}', importArtifacts: [
    { type: 'payment-copy', label: 'Português antigo', date: '2026-10-12', amount: -12345,
      description: '<original> & {{key}}', reimportDeleted: true },
  ] };
  const flag = model.importArtifactFlag(account);
  assert.match(flag.detail, /duplicate statement payment on Oct 12/);
  assert.match(flag.detail, /<original> & {{key}}/);
  assert.doesNotMatch(flag.detail, /Português antigo/);
  assert.ok(model.importArtifactFlag({ ...account, name: 'Card USD' }).detail.includes(en.fmt.fmtSigned(-12345, { fmt: en.fmt.fmtUSD })));
  assert.ok(model.importArtifactFlag({ ...account, name: 'Card USD' }).detail.includes('US$'));
  const banner = model.cardAttentionBanner({ onBudget: [account] }, { card: { amount: 12345, dueDate: '2026-10-05', text: 'antigo' } });
  assert.equal(banner.tone, 'bad');
  assert.equal(banner.cards[0].name, account.name);
  assert.match(banner.cards[0].reasons[0].text, /unpaid.*Oct 5/);
  assert.equal(model.responseError({ code: 'syncBusy', error: 'antigo' }), en.t('contas:http.syncBusy'));
  assert.equal(model.responseError({ error: '<provider> & {{key}}' }), 'Technical detail: <provider> & {{key}}');
});

test('account write refusals use the instance locale, keep disk unchanged and expose stable codes', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    for (const locale of ['en', 'pt-BR']) {
      setup.writeParameters({ ...setup.baseParameters(), localization: { locale } });
      const context = createLocaleContext(locale);
      const before = JSON.stringify(loadParameters().data);
      for (const [route, body, code] of [
        ['account-favorite', {}, 'invalidFavoriteBody'],
        ['account-favorite', { id: '<missing>', favorite: true }, 'unknownAccount'],
        ['debt-link', {}, 'invalidDebtBody'],
        ['debt-link', { actualAccountId: 'abc123', dividaId: '<missing>' }, 'unknownDebt'],
        ['investment-link', {}, 'invalidInvestmentBody'],
        ['import-account', {}, 'invalidSyncBody'],
        ['import-account', { id: 'abc123' }, 'accountNotPluggy'],
      ]) {
        const response = await req(port, '/api/' + route, { method: 'POST',
          headers: { Cookie: cookie, 'Content-Type': 'application/json', 'Accept-Language': locale === 'en' ? 'pt-BR' : 'en-US' }, body: JSON.stringify(body) });
        assert.equal(response.status, 400);
        const data = JSON.parse(response.body);
        assert.equal(data.code, code);
        assert.equal(data.error, context.t('contas:http.' + code, data.params));
        assert.equal(JSON.stringify(loadParameters().data), before);
      }
      const data = JSON.parse((await req(port, '/api/debt-link', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ actualAccountId: '<missing>', dividaId: null }) })).body);
      assert.equal(data.errors[0].code, 'config.validation.unknownAccount');
      assert.equal(data.errors[0].message, context.t('config:validation.unknownAccount', { id: '<missing>' }));
    }
  } finally { await stop(); }
});
