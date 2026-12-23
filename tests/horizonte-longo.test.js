'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { computeLongHorizon } = require('../actual/horizonte-longo.js');

// O aporte mensal chega pronto: é o alvo de aporte do mês (Investimentos +
// Reserva), o mesmo que o Plano julga e a folga diária reserva.

test('sem patrimônio positivo ⇒ null', () => {
  assert.equal(computeLongHorizon({ netWorthCents: 0, monthlyAporteCents: 0 }), null);
  assert.equal(computeLongHorizon({ netWorthCents: -100, monthlyAporteCents: 50000 }), null);
});

test('sem aporte E sem retorno ⇒ null (linha reta, nada a dizer)', () => {
  assert.equal(computeLongHorizon({ netWorthCents: 10000000, expectedRealReturn: 0, monthlyAporteCents: 0 }), null);
});

test('retorno > 0 sem aporte ⇒ composição pura do patrimônio', () => {
  const nw = 10000000; // R$ 100k
  const r = computeLongHorizon({ netWorthCents: nw, expectedRealReturn: 0.06, years: 10, monthlyAporteCents: 0 });
  assert.equal(r.monthlyAporteCents, 0);
  assert.equal(r.realReturn, 0.06);
  // 100k a 6% real por 10 anos ≈ 100k · (1.005)^120 ≈ 181.9k
  assert.ok(r.endValueCents > 17500000 && r.endValueCents < 18500000, `end ${r.endValueCents}`);
  assert.ok(r.bandLowCents < r.endValueCents && r.bandHighCents > r.endValueCents);
});

test('o alvo de aporte alimenta a projeção; retorno 0 ⇒ acumulação linear', () => {
  const nw = 5000000;      // R$ 50k
  const aporte = 100000;   // R$ 1.000/mês
  const r = computeLongHorizon({ netWorthCents: nw, expectedRealReturn: 0, years: 10, monthlyAporteCents: aporte });
  assert.equal(r.monthlyAporteCents, aporte);
  // 50k + 1000·120 = 170k, exatamente (retorno 0)
  assert.equal(r.endValueCents, nw + aporte * 120);
  // faixa: aporte ±20% → 50k + 800·120=146k .. 50k + 1200·120=194k
  assert.equal(r.bandLowCents, nw + aporte * 0.8 * 120);
  assert.equal(r.bandHighCents, nw + aporte * 1.2 * 120);
});

test('faixa é sensibilidade às premissas, sempre embaixo e em cima do meio', () => {
  const r = computeLongHorizon({ netWorthCents: 8000000, expectedRealReturn: 0.04, years: 10, monthlyAporteCents: 120000 });
  assert.ok(r.bandLowCents < r.endValueCents);
  assert.ok(r.bandHighCents > r.endValueCents);
  assert.ok(r.bandLowCents >= 0);
});
