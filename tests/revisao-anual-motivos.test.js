'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { annualReviewFixture } = require('./_annual-review-fixture.js');
const { buildAnnualReviewDocument } = require('../email/annual-review.js');
const { createLocaleContext } = require('../lib/i18n.js');

const context = locale => createLocaleContext(locale);

test('motivo desconhecido na revisão anual usa texto genérico e não imprime o valor bruto', () => {
  for (const locale of ['pt-BR', 'en']) {
    const ctx = context(locale);
    const summary = annualReviewFixture({ unquoted: true });
    summary.payroll.salaryMonths = [{ month: '2024-01', reason: 'ZZ_RAW_SALARY' }];
    summary.budget.expense.months[0].reason = 'ZZ_RAW_BUDGET';
    summary.budget.expense.months[1].reason = null;
    summary.wealth.change = null;
    summary.wealth.reason = 'ZZ_RAW_WEALTH';
    const document = buildAnnualReviewDocument(summary, undefined, { context: ctx });
    for (const part of [document.html, document.text]) {
      assert.ok(!part.includes('ZZ_RAW'), `motivo bruto saiu no relatório (${locale})`);
    }
    const t = key => ctx.t('annualReview:' + key);
    assert.ok(document.text.includes(t('salaryReasonUnknown')));
    assert.ok(document.text.includes(t('budgetReasonUnknown')));
    assert.ok(document.text.includes(t('wealthReasonUnknown')));
  }
});

test('contagens de um e de dois meses usam singular e plural nos dois idiomas', () => {
  for (const locale of ['pt-BR', 'en']) {
    const ctx = context(locale);
    /** @type {[number, string][]} */
    const counts = [[1, locale === 'pt-BR' ? '1 mês' : '1 month'],
      [2, locale === 'pt-BR' ? '2 meses' : '2 months']];
    for (const [count, expected] of counts) {
      const summary = annualReviewFixture();
      summary.months = summary.months.map((row, index) => index < count ? row : { ...row, result: null });
      for (const side of ['income', 'expense']) {
        summary.budget[side].months = summary.budget[side].months.slice(0, count);
        summary.budget[side].monthsCompared = count;
        summary.budget[side].actual = 1000;
      }
      const document = buildAnnualReviewDocument(summary, undefined, { context: ctx });
      assert.ok(document.text.includes(`(${expected})`));
      assert.ok(document.text.includes(locale === 'pt-BR'
        ? `${count} ${count === 1 ? 'mês comparado' : 'meses comparados'}`
        : `${count} ${count === 1 ? 'month compared' : 'months compared'}`));
    }
    const second = annualReviewFixture();
    second.months = second.months.map((row, index) => index === 6 ? row : { ...row, result: null });
    const document = buildAnnualReviewDocument(second, undefined, { context: ctx });
    assert.ok(document.text.includes(locale === 'pt-BR' ? '(1 mês)' : '(1 month)'));
    assert.match(document.text, locale === 'pt-BR' ? /2º semestre.*\(1 mês\)/ : /Second half.*\(1 month\)/);
  }
});
