'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  cardTier, overdraftTier, overdraftTierFromHistory, billIncomeTier,
  SYMBOLIC_LIMIT_CENTS, tierNeedsAttention, worstTier,
} = require('../lib/credit-tiers.js');

test('cartão: bordas 30% e 70% e disponível zero', () => {
  const at = (pct, extra = {}) => cardTier({ used: Math.round(pct * 1000000), total: 1000000, available: 1000000 - Math.round(pct * 1000000), ...extra });
  assert.equal(at(0.2999).tier, 'ok');
  assert.equal(at(0.30).tier, 'atencao');
  assert.equal(at(0.6999).tier, 'atencao');
  assert.equal(at(0.70).tier, 'critico');
  assert.equal(at(0.10, { available: 0 }).tier, 'critico', 'disponível zero é crítico mesmo com uso baixo');
  assert.equal(cardTier({ used: null, total: null, available: 0 }).tier, 'critico');
});

test('cartão: pico dos últimos 30 dias também eleva a faixa', () => {
  assert.equal(cardTier({ used: 100000, total: 1000000, available: 900000, peakPct: 0.75 }).tier, 'critico');
  assert.equal(cardTier({ used: 750000, total: 1000000, available: 250000 }).tier, 'critico');
  assert.equal(cardTier({ used: 750000, total: 1000000, available: 250000 }).pct, 0.75);
});

test('cartão: flexível não tem percentual nem faixa; sem limite é unknown', () => {
  assert.deepEqual(cardTier({ flexible: true, used: null, total: null, available: 100 }), { pct: null, peakPct: null, tier: null, symbolic: false });
  assert.equal(cardTier({ used: 100, total: null, available: null }).tier, 'unknown');
  assert.equal(cardTier({ used: null, total: 100000, available: null }).tier, 'unknown');
});

test('cartão com limite total ≤ R$ 200 nunca é crítico e vira simbólico', () => {
  assert.equal(SYMBOLIC_LIMIT_CENTS, 20000);
  assert.equal(cardTier({ used: 20000, total: 20000, available: 0 }).tier, 'simbolico');
  assert.equal(cardTier({ used: 19000, total: 20000, available: 1000 }).symbolic, true);
  assert.equal(cardTier({ used: 20100, total: 20100, available: 0 }).tier, 'critico', 'acima de R$ 200 segue a regra normal');
  assert.equal(cardTier({ used: 65000, total: 100000, available: 35000 }).tier, 'atencao');
});

test('cheque especial: 3/10 dias no negativo e pico de 70% definem as faixas', () => {
  const od = (over = {}) => overdraftTierFromHistory({ contracted: 1000000, used: 0, unarranged: 0, daysNegative: 0, maxPct: 0, ...over });
  assert.equal(od({}).tier, 'ok');
  assert.equal(od({ daysNegative: 3 }).tier, 'ok', 'até 3 dias não é atenção; precisa de mais de 3');
  assert.equal(od({ daysNegative: 4 }).tier, 'atencao');
  assert.equal(od({ daysNegative: 10 }).tier, 'atencao');
  assert.equal(od({ daysNegative: 11 }).tier, 'critico', 'mais de 10 dias no negativo');
  assert.equal(od({ daysNegative: 1, maxPct: 0.6999 }).tier, 'ok');
  assert.equal(od({ daysNegative: 1, maxPct: 0.70 }).tier, 'critico', '≥ 70% em algum dia');
  assert.equal(od({ daysNegative: 1, maxPct: 0.99 }).tier, 'critico');
  assert.equal(od({ daysNegative: 1, maxPct: 1 }).tier, 'estouro');
  assert.equal(od({ unarranged: 1, daysNegative: 0 }).tier, 'estouro', 'valor não autorizado mantém estouro');
  assert.equal(od({ contracted: 0, maxPct: 0.8, daysNegative: 11 }).tier, 'unknown');
  assert.equal(od({ contracted: null, unarranged: 0 }).tier, 'unknown');
});

test('overdraftTier (saldo atual) usa a mesma fonte única', () => {
  assert.deepEqual(overdraftTier(0, 100000), { pct: 0, tier: 'ok' });
  assert.equal(overdraftTier(-700000, 1000000).tier, 'critico');
  assert.equal(overdraftTier(-1000000, 1000000).tier, 'estouro');
  assert.deepEqual(overdraftTier(-1000, 0), { pct: null, tier: 'unknown' });
});

test('fatura ÷ receita-base: ok ≤25%, atenção 25–35%, crítico >35%', () => {
  assert.equal(billIncomeTier(25000, 100000).tier, 'ok');
  assert.equal(billIncomeTier(25001, 100000).tier, 'atencao');
  assert.equal(billIncomeTier(35000, 100000).tier, 'atencao');
  assert.equal(billIncomeTier(35001, 100000).tier, 'critico');
  assert.deepEqual(billIncomeTier(100, 0), { pct: null, tier: 'unknown' });
  assert.deepEqual(billIncomeTier(null, 100000), { pct: null, tier: 'unknown' });
});

test('utilidades de faixa: atenção e pior faixa', () => {
  assert.equal(tierNeedsAttention('atencao'), true);
  assert.equal(tierNeedsAttention('critico'), true);
  assert.equal(tierNeedsAttention('estouro'), true);
  assert.equal(tierNeedsAttention('ok'), false);
  assert.equal(tierNeedsAttention('simbolico'), false);
  assert.equal(worstTier(['ok', 'atencao', 'critico']), 'critico');
  assert.equal(worstTier(['ok', 'simbolico']), 'ok');
  assert.equal(worstTier([]), 'ok');
});
