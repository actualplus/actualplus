'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const fs       = require('fs');
const path     = require('path');

const {
  BANK_MATCHERS,
  CARD_FLAG_MATCHERS,
  matchBank,
  matchCardFlag,
  matchLogo,
} = require('../lib/bank-logos-shared.js');

test('matchBank: nomes reais de conta casam com o banco esperado', () => {
  for (const [name, label] of [
    ['Banco Santander',  'Santander'],
    ['BB Digital',       'Banco do Brasil'],
    ['CEF Poupança',     'Caixa'],
    ['Caixa Econômica',  'Caixa'],
    ['MP',               'Mercado Pago'],
    ['MP Corrente',      'Mercado Pago'],
    ['Mercado Pago Extra', 'Mercado Pago'],
    ['Amex Gold USD',    'American Express'],
    ['BofA Checking',    'Bank of America'],
    ['Nubank Roxinho',   'Nubank'],
    ['Itaú Corrente',    'Itaú'],
  ]) {
    assert.equal(matchBank(name)?.label, label, `${name} → ${label}`);
  }
});

test('matchBank: sem match retorna null; MP não casa no meio de palavra', () => {
  assert.equal(matchBank('Banco Desconhecido'), null);
  assert.equal(matchBank('Campinas'), null, '"mp" interno não é Mercado Pago');
  assert.equal(matchBank(''), null);
  assert.equal(matchBank(null), null);
});

test('matchCardFlag: bandeiras por nome de cartão', () => {
  assert.equal(matchCardFlag('Santander Visa')?.label, 'Visa');
  assert.equal(matchCardFlag('MP Mastercard')?.label, 'Mastercard');
  assert.equal(matchCardFlag('Cartão Master BB')?.label, 'Mastercard');
  assert.equal(matchCardFlag('Cartão Elo Exemplo')?.label, 'Elo');
  assert.equal(matchCardFlag('Amex Gold USD')?.label, 'American Express');
  assert.equal(matchCardFlag('Nubank MC')?.label, 'Mastercard');
  assert.equal(matchCardFlag('MC')?.label, 'Mastercard');
  assert.equal(matchCardFlag('McDonald'), null, '"mc" interno não é bandeira');
  assert.equal(matchCardFlag('Cartão Genérico'), null);
});

test('matchLogo: cartão tenta a bandeira primeiro, e só cai no banco sem bandeira', () => {
  // O caso de produção: "Cartão Visa A" não casa nenhum banco, mas é Visa.
  assert.equal(matchLogo('Cartão Visa A', 'creditCard')?.label, 'Visa');
  // Cartão com nome de banco: a bandeira continua vencendo (mesma regra da Contas).
  assert.equal(matchLogo('Cartão MC B', 'creditCard')?.label, 'Mastercard');
  // Sem bandeira, o banco responde.
  assert.equal(matchLogo('CC Nubank', 'creditCard')?.label, 'Nubank');
});

test('matchLogo: não-cartão vai direto para o banco; sem tipo degrada ao matchBank', () => {
  assert.equal(matchLogo('Cartão Visa A', 'checking'), null);
  assert.equal(matchLogo('Cartão Visa A'), null);
  assert.equal(matchLogo('CEF Poupança', 'checking')?.label, 'Caixa');
  assert.equal(matchLogo('CEF Poupança')?.label, 'Caixa');
});

test('matchers: todo file aponta para um PNG existente em assets/', () => {
  const root = path.join(__dirname, '..', 'assets');
  for (const m of [...BANK_MATCHERS, ...CARD_FLAG_MATCHERS]) {
    assert.ok(fs.existsSync(path.join(root, m.file)), `assets/${m.file} ausente`);
  }
});
