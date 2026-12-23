'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('../tools/screenshots/fixtures.js');
const { buildBig4ReportDocument } = require('../email/big4.js');
const { buildPeriodEmailDocument } = require('../email/period.js');
const { getTheme } = require('../email/theme.js');

test('Big4 e semanal identificam mediana e entradas reais em HTML e texto', () => {
  const documents = [
    buildBig4ReportDocument(fixtures.big4, null, getTheme()),
    buildPeriodEmailDocument({ variant: 'weekly', data: fixtures.weekly, theme: getTheme() }),
  ];
  for (const document of documents) {
    for (const body of [document.html, document.text]) {
      assert.match(body, /Entradas até agora/);
      assert.match(body, /Receita-base mensal/);
      assert.match(body, /mediana da receita/);
      assert.match(body, /Percentuais provisórios/);
      assert.doesNotMatch(body, /antes do dia 25|receita orçada/);
    }
  }
  assert.match(documents[0].text, /19,01/);
});
