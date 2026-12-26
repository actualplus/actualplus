// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const model = require('../web/plano-model');

const data = {
  income: { effective: 2000000, pillarBase: 2000000 },
  classification: { enabled: { fixed: true, guiltFree: true } },
  pillars: {
    fixed: { amount: 123456, pct: 6.2, target: 67.5, targetAmount: 1350000, targetKind: 'ratio', ok: true, state: 'ok' },
    guiltFree: { amount: 20000, pct: 1, target: 20, targetAmount: 400000, targetKind: 'ratio', ok: true, state: 'ok' },
    savings: { amount: -12345, pct: -0.6, target: 1.5, targetAmount: 30000, targetKind: 'amount', ok: false, state: 'fail' },
    investment: { amount: 0, pct: 0, target: 0, targetAmount: 0, targetKind: 'amount', ok: true, state: 'ok', reason: 'no_commitment' },
  },
  expenses: { fixed: 123456, guiltFree: 20000, other: 10000 },
  // O principal do consignado tem segmento próprio na composição e também
  // precisa de rótulo nos dois idiomas.
  allocation: { incomeBasis: 2000000, consignadoPrincipal: 80000 },
};

test('Plano: veredito de pilar em mês futuro segue o idioma', () => {
  const { createForLocale } = require('../lib/format-shared');
  const en = createForLocale(createLocaleContext('en'));
  const pt = createForLocale(createLocaleContext('pt-BR'));
  const base = { pct: 10, target: 50, targetAmount: 100000, targetKind: 'ratio', ok: true, state: 'ok' };
  const opts = { mode: 'cap', isCurrent: false, plan: true, income: 1000000 };
  const clean = text => text.replace(/\u00a0/g, ' ');
  assert.equal(clean(en.pillarStatus({ ...base, amount: 0 }, opts).text), 'No budgeted amount this month');
  assert.equal(clean(pt.pillarStatus({ ...base, amount: 0 }, opts).text), 'Sem orçado neste mês');
  assert.equal(clean(en.pillarStatus({ ...base, amount: 90000 }, opts).text), 'Fits the cap, R$ 100.00 of room');
  assert.equal(clean(pt.pillarStatus({ ...base, amount: 90000 }, opts).text), 'Cabe no teto, folga de R$ 100,00');
  assert.equal(clean(en.pillarStatus({ ...base, amount: 120000 }, opts).text), 'Budgeted R$ 200.00 above the cap');
  assert.equal(clean(pt.pillarStatus({ ...base, amount: 120000 }, opts).text), 'Orçado R$ 200,00 acima do teto');
  const floor = { mode: 'floor', isCurrent: false, plan: true, income: 1000000 };
  assert.equal(clean(en.pillarStatus({ ...base, amount: 90000 }, floor).text), 'Scheduled stays R$ 100.00 below the target');
  assert.equal(clean(en.pillarStatus({ ...base, amount: 100000 }, floor).text), 'Scheduled covers the target');
});

test('Plano: independent contexts translate rules and states while retaining exact cents, geometry and legacy presentation', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const pt = model.createForLocale(createLocaleContext('pt-BR'));
  const before = structuredClone(data);
  const english = en.pillarViews(data, true);
  const portuguese = pt.pillarViews(data, true);
  assert.equal(english[0].label, 'Fixed costs');
  assert.equal(english[0].pctText, '6%');
  assert.equal(english[0].targetRule, '≤ 67.5%');
  assert.equal(english[0].targetKindLabel, 'cap');
  assert.equal(portuguese[0].targetRule, '≤ 67,5%');
  const savings = english.find(p => p.key === 'savings');
  assert.equal(savings.targetRule.replace(/\u00a0/g, ' '), '≥ R$ 300.00');
  assert.equal(savings.targetSub, '1.5% of base income');
  assert.match(savings.statusText, /Net withdrawal/);
  assert.equal(english.find(p => p.key === 'investment').statusText, 'No scheduled contribution');
  assert.equal(model.pillarViews(data, true)[0].label, 'Fixos');
  const numbers = rows => rows.map(({ label: _label, pctText: _pct, targetRule: _rule, targetKindLabel: _kind, targetSub: _sub, statusText: _status, ...row }) => row);
  assert.deepEqual(numbers(english), numbers(portuguese));
  assert.equal(en.compositionView(data).segments.find(s => s.key === 'other').label, 'Other');
  assert.equal(en.compositionView(data).segments.find(s => s.key === 'unallocated').label, 'Unallocated');
  const enComposition = en.compositionView(data);
  const ptComposition = pt.compositionView(data);
  assert.equal(enComposition.segments.find(s => s.key === 'amortization').label, 'Payroll loan amortization');
  assert.equal(ptComposition.segments.find(s => s.key === 'amortization').label, 'Amortização do consignado');
  const enAmortization = enComposition.segments.find(s => s.key === 'amortization');
  assert.match(en.compositionSegmentTip(enAmortization), /It is not an expense/);
  const geometry = view => ({ ...view, segments: view.segments.map(({ label: _label, ...segment }) => segment) });
  assert.deepEqual(geometry(en.compositionView(data)), geometry(pt.compositionView(data)));
  assert.deepEqual(data, before);
});

test('Plano: history localizes months and series without changing signed values or partial-month markers', () => {
  const en = model.createForLocale(createLocaleContext('en'));
  const pt = model.createForLocale(createLocaleContext('pt-BR'));
  const history = [{ monthKey: '2025-12', income: 100000, fixed: { pct: 70 }, savings: { pct: -10 } },
    { monthKey: '2026-01', partial: true, income: 200000, fixed: { pct: 50 }, savings: { pct: 0 } }];
  assert.deepEqual(en.historyAxisLabels(history), { wide: ['Dec/25', 'Jan/26*'], narrow: [['Dec', '2025'], ['Jan*', '2026']] });
  assert.deepEqual(pt.historyAxisLabels(history).wide, ['Dez/25', 'Jan/26*']);
  const english = en.historyView({ history });
  const portuguese = pt.historyView({ history });
  assert.equal(english.series.find(s => s.key === 'savings').label, 'Emergency fund');
  assert.deepEqual(english.series.map(s => s.values), portuguese.series.map(s => s.values));
  assert.deepEqual(english.axis, { min: -20, max: 100 });
});

test('Plano: editorial facts and legacy snapshots render in the chosen language without translating unknown external text', () => {
  const quotes = require('../email/quotes');
  const en = model.createForLocale(createLocaleContext('en'));
  const pt = model.createForLocale(createLocaleContext('pt-BR'));
  const quote = quotes.getDailyQuoteFacts('2026-12-26');
  assert.equal(typeof quote.key, 'string');
  assert.equal(quote.text, undefined);
  assert.ok(pt.quoteText(quote).length > 10);
  assert.ok(en.quoteText(quote).length > 10);
  for (const { text, author } of quotes.QUOTES) {
    const legacy = { text, author };
    assert.equal(pt.quoteText(legacy), legacy.text);
    assert.ok(en.quoteText(legacy).length > 10);
    assert.notEqual(en.quoteText(legacy), legacy.text);
  }
  const unknown = { text: 'Texto <externo> & {{keep}}', author: 'Autor externo' };
  assert.equal(pt.quoteText(unknown), unknown.text);
  assert.equal(en.quoteText(unknown), '');
  assert.equal(en.quoteText({ key: 'does.not.exist' }), '');
});
