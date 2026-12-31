'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('../tools/screenshots/fixtures.js');
const { weeklyReadingFacts } = require('../email/period.js');
const { executiveReadingFacts } = require('../email/executive.js');
const { validateReading } = require('../integrations/llm/validate-reading.js');
const { getTheme } = require('../email/theme.js');
const { createLocaleContext } = require('../lib/i18n.js');

// As prévias públicas do semanal e do Executivo mostram uma leitura do LLM. Ela precisa
// ser uma que o app aceitaria de verdade — senão a captura promete um texto que
// o validador descartaria.
test('a leitura da fixture do semanal passa no validador contra os fatos da própria fixture', () => {
  const { reading, ...data } = fixtures.weekly;
  assert.deepEqual(validateReading(reading, weeklyReadingFacts(data)), { ok: true, text: reading });
});

test('a leitura da fixture do Executivo passa no validador contra os fatos da própria fixture', () => {
  const { reading, ...data } = fixtures.executive;
  assert.deepEqual(validateReading(reading, executiveReadingFacts(data)), { ok: true, text: reading });
});

// A prévia pública mostra uma leitura editorial, mas ela precisa passar no
// mesmo validador que o app aplica à saída do LLM contra os fatos do dataset
// público — senão a captura promete um texto que o app descartaria.
test('as leituras das prévias públicas passam no validador contra os fatos do dataset público', () => {
  const { publicFixtures, READINGS } = require('../tools/screenshots/public-fixtures.js');
  /** @type {Array<[string, any]>} */
  const locales = [['pt-BR', createLocaleContext('pt-BR')], ['en', createLocaleContext('en')]];
  for (const [locale, context] of locales) {
    const theme = getTheme({ generatedAt: new Date('2026-06-12T14:00:00') });
    const { reading: weeklyReading, ...weekly } = { ...publicFixtures.weekly, reading: READINGS[locale].weekly };
    assert.deepEqual(validateReading(weeklyReading, weeklyReadingFacts(weekly, context), { locale }),
      { ok: true, text: weeklyReading }, `weekly ${locale}`);
    const { reading: executiveReading, ...executive } = { ...publicFixtures.executive, reading: READINGS[locale].executive };
    assert.deepEqual(validateReading(executiveReading, executiveReadingFacts(executive, theme, context), { locale }),
      { ok: true, text: executiveReading }, `executive ${locale}`);
  }
});

test('a leitura editorial do Executivo diz que Gasto livre e Fixos fecharam dentro do teto', () => {
  const { READINGS } = require('../tools/screenshots/public-fixtures.js');
  assert.match(READINGS['pt-BR'].executive, /Gasto livre e os Fixos fecharam dentro do teto/);
  assert.match(READINGS.en.executive, /Guilt-free spending and Fixed costs closed within the cap/);
});
