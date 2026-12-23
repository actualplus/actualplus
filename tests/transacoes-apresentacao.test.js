'use strict';
require('./_setup');

// Meio de pagamento estruturado da proposta (o servidor não monta texto) e a
// formatação pelo i18n do cliente, inclusive o texto antigo já gravado.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n');
const { describeMethod, methodFromStored } = require('../integrations/mercado-livre-reconcile');
const Model = require('../web/transacoes-model.js');

test('servidor: meio estruturado (tipo, bandeira, final), sem texto em português', () => {
  assert.deepEqual(describeMethod({ kind: 'pix' }), { kind: 'pix' });
  assert.deepEqual(describeMethod({ kind: 'card', brand: ' Visa ', last4: '1234' }), { kind: 'card', brand: 'Visa', last4: '1234' });
  assert.deepEqual(describeMethod({ kind: 'card', last4: '9876' }), { kind: 'card', last4: '9876' });
  assert.equal(describeMethod({ kind: 'other' }), null);
  assert.equal(describeMethod(undefined), null);
});

test('servidor: gravado em JSON ou no texto antigo, devolve o mesmo formato', () => {
  const card = { kind: 'card', brand: 'Visa', last4: '1234' };
  assert.deepEqual(methodFromStored(JSON.stringify(card)), card);
  assert.deepEqual(methodFromStored('Visa final 1234'), card);
  assert.deepEqual(methodFromStored('final 1234'), { kind: 'card', last4: '1234' });
  assert.deepEqual(methodFromStored('Pix'), { kind: 'pix' });
  assert.equal(methodFromStored(''), null);
  assert.deepEqual(methodFromStored('Boleto'), { kind: 'text', text: 'Boleto' });
});

test('cliente: formata o meio pelo idioma (pt-BR, en e TARS) e aceita o texto antigo', () => {
  const card = { method: { kind: 'card', brand: 'Visa', last4: '1234' } };
  for (const [locale, sarcasmo, expected] of [['pt-BR', undefined, 'Visa final 1234'], ['en', undefined, 'Visa ending 1234'],
    ['pt-BR', 'tars', 'Visa final 1234'], ['en', 'tars', 'Visa ending 1234']]) {
    const model = Model.createForLocale(createLocaleContext(locale, /** @type {'tars' | undefined} */ (sarcasmo)));
    assert.equal(model.meliMethodLabel(card), expected, `${locale} ${sarcasmo || ''}`);
  }
  const en = Model.createForLocale(createLocaleContext('en'));
  assert.equal(en.meliMethodLabel({ method: { kind: 'card', last4: '9876' } }), 'Card ending 9876');
  assert.equal(en.meliMethodLabel({ method: { kind: 'pix' } }), 'Pix');
  assert.equal(en.meliMethodLabel({ method: { kind: 'text', text: 'Boleto' } }), 'Boleto');
  assert.equal(en.meliMethodLabel({ method: 'Visa final 1234' }), 'Visa ending 1234');
  assert.equal(en.meliMethodLabel({ method: '' }), '');
  assert.equal(en.meliMethodLabel({}), '');
});
