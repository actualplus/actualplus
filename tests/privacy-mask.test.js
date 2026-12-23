'use strict';
// @ts-check
const test = require('node:test');
const assert = require('node:assert/strict');
const { isMoney, maskText, maskMoneyIn, maskLabel } = require('../web/privacy.js');

test('isMoney reconhece BRL/USD com sinal e sufixo compacto', () => {
  assert.equal(isMoney('R$ 1.234,56'), true);
  assert.equal(isMoney('R$\u00A01,00'), true);
  assert.equal(isMoney('R$  5.000,00'), true);
  assert.equal(isMoney('US$ 10.00'), true);
  assert.equal(isMoney('−R$ 800,00'), true);
  assert.equal(isMoney('+R$ 800,00'), true);
  assert.equal(isMoney('R$ 11,9 mil'), true);
  assert.equal(isMoney('34%'), false);
  assert.equal(isMoney('11,9 mil'), false, 'compacto sem símbolo é via .prv, não automática');
  assert.equal(isMoney('R$'), false);
  assert.equal(isMoney(null), false);
});

test('maskText troca todo dígito preservando símbolo, sinal e separadores', () => {
  assert.equal(maskText('R$ 1.234,56'), 'R$ \u2022.\u2022\u2022\u2022,\u2022\u2022');
  assert.equal(maskText('−R$ 800,00'), '−R$ \u2022\u2022\u2022,\u2022\u2022');
});

test('maskMoneyIn mascara só os dígitos do valor, não os do contexto', () => {
  assert.equal(
    maskMoneyIn('Moradia: R$ 1.234,56, 34%'),
    'Moradia: R$ \u2022.\u2022\u2022\u2022,\u2022\u2022, 34%',
  );
  assert.equal(maskMoneyIn('sem dinheiro aqui'), 'sem dinheiro aqui');
});

test('maskLabel: puro vira "Valor oculto"; misto preserva o contexto', () => {
  assert.equal(maskLabel('R$ 1.234,56'), 'Valor oculto');
  assert.equal(maskLabel('−R$ 800,00'), 'Valor oculto');
  assert.equal(maskLabel('Moradia: R$ 1.234,56, 34%'), 'Moradia: Valor oculto, 34%');
  assert.equal(maskLabel('capacidade definida mês a mês'), 'capacidade definida mês a mês');
});

test('maskLabel accepts the localized hidden-value label without changing contextual numbers', () => {
  const { createLocaleContext } = require('../lib/i18n');
  for (const [locale, label] of [['en', 'Hidden value'], ['pt-BR', 'Valor oculto']]) {
    const context = createLocaleContext(locale);
    const hidden = context.t('privacy.hiddenValue');
    assert.equal(maskLabel('US$ 1,234.56', hidden), label);
    assert.equal(maskLabel('Nov/26: R$ 1,234.56 · US$ 25.00, 34%', hidden),
      `Nov/26: ${label} · ${label}, 34%`);
  }
});

test('USD sem prefixo "US" (formatAmount: -$1,234.56, $0.99) é dinheiro', () => {
  assert.equal(isMoney('-$1,234.56'), true);
  assert.equal(isMoney('$0.99'), true);
  assert.equal(isMoney('+$ 10.00'), true);
  assert.equal(maskMoneyIn('Compra -$1,234.56 em 12/06'), 'Compra -$\u2022,\u2022\u2022\u2022.\u2022\u2022 em 12/06');
  assert.equal(maskMoneyIn('saldo $0.99'), 'saldo $\u2022.\u2022\u2022');
});

test('"$" isolado sem dígito, $HOME e variáveis não são dinheiro', () => {
  assert.equal(isMoney('$HOME'), false);
  assert.equal(isMoney('cd $HOME/actualplus'), false);
  assert.equal(isMoney('custo em $'), false);
  assert.equal(maskMoneyIn('echo $HOME 12'), 'echo $HOME 12');
});

test('R$ e US$ são mascarados uma vez só (o "$" não casa de novo)', () => {
  assert.equal(maskMoneyIn('R$ 1.234,56'), 'R$ \u2022.\u2022\u2022\u2022,\u2022\u2022');
  assert.equal(maskMoneyIn('US$ 10.00'), 'US$ \u2022\u2022.\u2022\u2022');
  assert.equal(maskMoneyIn('R$ 5,00 e $7.00'), 'R$ \u2022,\u2022\u2022 e $\u2022.\u2022\u2022');
});
