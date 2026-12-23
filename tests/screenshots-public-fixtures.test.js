'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('../tools/screenshots/fixtures.js');
const { publicFixtures } = require('../tools/screenshots/public-fixtures.js');

// O conjunto público deixou de ser um relabel das fixtures sintéticas: agora é
// um livro de 12 meses lido pelas funções de produção. A coerência entre as
// páginas é o que `screenshots-public-dataset.test.js` guarda; aqui ficam os
// invariantes de publicação (marcas, dado oficial) que valem para qualquer base.

test('dado oficial do mercado (BCB) não é tocado — não é dado do usuário', () => {
  assert.deepEqual(publicFixtures.mercado, fixtures.mercado);
  assert.deepEqual(publicFixtures.daily.mercado, fixtures.daily.mercado);
});

test('capturas públicas não expõem instituições, contas, pessoas ou estabelecimentos reais', () => {
  const screenshots = JSON.stringify(publicFixtures);
  assert.doesNotMatch(screenshots, /Empréstimo B/i);
  // Limite de palavra: sem ele, trechos de hash (ex.: `cef` em `revision`)
  // viram falso positivo de instituição real.
  assert.doesNotMatch(
    screenshots,
    /\b(?:Nubank|Mercado Pago|AMEX|CEF|Fasano|iFood|Cinemark|Outback|SmartFit|OpenAI)\b/i,
  );
  assert.match(JSON.stringify(publicFixtures.routes['/api/contas']), /Crédito pessoal/);
});
