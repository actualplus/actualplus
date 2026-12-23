// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Fmt = require('../lib/format-shared');
const UI = require('../web/components');
const Model = require('../web/transacoes-model');
const { createLocaleContext } = require('../lib/i18n');

test('complete BRL/USD output round-trips cents, signs and prefixes in independent contexts', () => {
  for (const locale of ['pt-BR', 'en']) {
    const fmt = Fmt.createForLocale(createLocaleContext(locale));
    for (const currency of ['BRL', 'USD']) {
      for (const cents of [0, 1, -1, 99, -99, 123456, -123456, 1190000000]) {
        for (const prefix of ['', 'target ', 'Saldo & Família: ']) {
          const money = fmt.fmtSigned(cents, { plus: true, fmt: currency === 'USD' ? fmt.fmtUSD : fmt.fmtBRL });
          const parsed = fmt.parseFormattedMoney(prefix + money);
          assert.ok(parsed);
          assert.equal(Math.round(parsed.value * 100), cents);
          assert.equal(parsed.currency, currency);
          assert.equal(parsed.prefix, prefix);
        }
      }
    }
    for (const text of ['R$ 1,23,45', 'R$ 1.2.3', 'R$ 1e6', 'US$ 1,2', 'R$ NaN', fmt.formatBRLCompact(1234567)]) {
      assert.equal(fmt.parseFormattedMoney(text), null, text);
    }
    const other = Fmt.createForLocale(createLocaleContext(locale === 'en' ? 'pt-BR' : 'en'));
    assert.equal(fmt.parseFormattedMoney(other.fmtBRL(123456)), null, 'foreign separators are rejected');
  }
  assert.equal(Fmt.fmtUSD(123456), 'US$\u00a01,234.56');
  assert.equal(Fmt.parseFormattedMoney('−$1,234.56').value, -1234.56);
});

test('localized components preserve external names, directions, amount and future date semantics', () => {
  const en = UI.createForLocale(createLocaleContext('en'));
  const pt = UI.createForLocale(createLocaleContext('pt-BR'));
  const txn = { date: '2099-12-31', amount: -123456, accountName: 'Conta <Banco> & Família',
    transferAccount: 'Outra <Conta> & Família' };
  const english = en.txnRowHtml(txn, { showAccount: true, categoryIcon: true });
  assert.match(english, /Account: Conta &lt;Banco&gt; &amp; Família/);
  assert.match(english, /to Outra &lt;Conta&gt; &amp; Família/);
  assert.match(english, />Transfer<|>Transfer<\/span>/);
  assert.match(english, />future</);
  assert.match(english, /−R\$\u00a01,234\.56/);
  assert.doesNotMatch(english, /&amp;lt;|Transferência|futura/);
  assert.match(pt.txnRowHtml(txn), /para Outra &lt;Conta&gt; &amp; Família/);
  assert.match(pt.txnRowHtml(txn), /−R\$\u00a01\.234,56/);
  assert.match(UI.txnRowHtml(txn), /Transferência/);
  assert.match(en.txnCategoryBadge({ amount: 0, transferAccount: 'Conta' }), /with Conta/);
  assert.match(en.txnCategoryBadge({ amount: 1, transferAccount: 'Conta' }), /from Conta/);
  assert.match(en.txnCategoryBadge({ amount: -1 }, { warnUncategorized: true }), /uncategorized/);
  assert.match(en.txnRowHtml({ ...txn, description: 'Texto <próprio>' }), /Texto &lt;próprio&gt;/);
  assert.equal(en.lateSeverity(1).label, '1 day');
  assert.equal(en.lateSeverity(8).label, '8 days');
  assert.equal(pt.lateSeverity(1).label, '1 dia');
  assert.equal(pt.lateSeverity(8).label, '8 dias');
  assert.match(en.schedStatusBadge({ daysLate: 8, status: 'paid' }), /pill--bad/);
  assert.match(en.schedStatusBadge({ status: 'pending' }), />pending</);
  assert.match(en.offlineEmptyState(), /No connection/);
  assert.match(en.emptyState(), /No data\./);
  assert.match(en.chartSummary('Title', [{ label: '<Item>', value: null }]), /&lt;Item&gt; no data/);
  assert.match(en.infoIcon('Text'), /aria-label="Reference"/);
  assert.equal(en.gradeShareTip('fixos', 2500, { label: 'October', receita: 20000, despesa: 10000 }),
    'month: October\nvalue: R$\u00a025.00\nmonth expenses: R$\u00a0100.00\n\n25% of October expenses');
  assert.match(en.gradeAllocHtml([10000], { fixos: [2500] }), /25% of income/);
  assert.equal(en.gradeReservaTip('tip', null), 'tip\n\nclosing balance: unavailable');
  assert.equal(pt.gradeShareTip('res', 2500, { label: 'Outubro', receita: 10000, despesa: 20000 }),
    'mês: Outubro\nvalor: R$\u00a025,00\nreceita do mês: R$\u00a0100,00\n\n25% da receita de Outubro');
});

test('range messages localize while validation codes and inclusive 92-day limit remain stable', () => {
  assert.equal(Model.rangeRejection('janela', createLocaleContext('en')), 'The date range can span up to 92 days.');
  assert.equal(Model.rangeRejection('ordem', createLocaleContext('en')), 'The end date is before the start date.');
  assert.equal(Model.rangeRejection('data', createLocaleContext('pt-BR')), 'Data inválida.');
  assert.equal(Model.normalizeRange('2026-01-01', '2026-04-02').ok, true);
  assert.equal(Model.normalizeRange('2026-01-01', '2026-04-03').reason, 'janela');
});

test('page loader captures locale and generation, including technical detail and offline states', async () => {
  const errors = [], data = [], pending = [];
  const element = { hidden: true, innerHTML: '' };
  let reachable = true;
  /** @type {any} */
  const sandbox = { module: { exports: {} }, Locale: createLocaleContext('en'), performance,
    cachedFetch: () => new Promise(resolve => pending.push(resolve)), serverReachable: () => reachable,
    offlineEmptyState: UI.offlineEmptyState, mountErrorState: (_el, message) => errors.push(message) };
  vm.runInNewContext(fs.readFileSync(require.resolve('../web/lib/page'), 'utf8'), sandbox);
  const loader = sandbox.module.exports.createPageLoader({ loading: () => element, error: () => element, content: () => element });
  const opts = { retry: () => {}, onData: value => data.push(value) };
  const old = loader.load('/old', opts), current = loader.load('/current', opts);
  sandbox.Locale = createLocaleContext('pt-BR');
  pending[0]({ data: { ok: false, error: 'old provider' } });
  await old;
  assert.deepEqual(errors, [], 'stale request is ignored');
  pending[1]({ data: { ok: false, error: 'provider <detail>' } });
  await current;
  assert.equal(errors[0], 'Could not load data. Technical detail: provider <detail>');
  reachable = false;
  const offline = loader.load('/offline', opts);
  pending[2](null);
  await offline;
  assert.match(element.innerHTML, /No connection/);
  assert.deepEqual(data, []);
});

test('page loader treats a render failure as a load error, never as a connection failure', async () => {
  const errors = [];
  const element = { hidden: false, innerHTML: '' };
  const sandbox = { module: { exports: {} }, Locale: createLocaleContext('en'), performance,
    cachedFetch: async () => ({ data: { ok: true } }), serverReachable: () => false,
    offlineEmptyState: UI.offlineEmptyState, mountErrorState: (_el, message) => errors.push(message) };
  vm.runInNewContext(fs.readFileSync(require.resolve('../web/lib/page'), 'utf8'), sandbox);
  const loader = sandbox.module.exports.createPageLoader({
    loading: () => element, error: () => element, content: () => element,
  });

  await loader.load('/render-failure', {
    retry: () => {},
    onData: () => { throw new Error('Missing translation: forecast:cash.estimatedDetail.payments'); },
  });

  assert.deepEqual(errors, ['Could not load data. Technical detail: Missing translation: forecast:cash.estimatedDetail.payments']);
  assert.doesNotMatch(errors[0], /connect/i, 'falha de apresentação não pode culpar a conexão');
});
