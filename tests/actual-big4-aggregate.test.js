'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { _aggregateBig4 } = require('../actual/big4.js');

function pillar(ok, pct = 10, amount = 100000, target = 10) {
  return { ok, pct, amount, target };
}

function month({ income = 1000000, partial = false, fixed, investment, savings, guiltFree }) {
  return {
    year: 2026, month: 1, monthKey: '2026-01',
    income, receivedIncome: income, partial,
    fixed, investment, savings, guiltFree,
  };
}

test('_aggregateBig4: 2 months, all 4 pillars ok → 8/8 = 100', () => {
  const ok = pillar(true, 25, 250000, 25);
  const results = [
    month({ fixed: ok, investment: ok, savings: ok, guiltFree: ok }),
    month({ fixed: ok, investment: ok, savings: ok, guiltFree: ok }),
  ];
  const result = _aggregateBig4(results, true);
  assert.equal(result.okCount, 8);
  assert.equal(result.maxOk, 8);
  assert.equal(result.adherenceScore, 100);
  assert.equal(result.streak, 2);
  assert.equal(result.hasGuiltFree, true);
});

test('_aggregateBig4: mixed 3/4/4 pillars (bug fix — no inflation when guiltFree added mid-history)', () => {
  const ok3 = pillar(true, 50, 500000, 50);
  const ok4 = pillar(true, 25, 250000, 25);
  const results = [
    month({ fixed: ok3, investment: ok3, savings: ok3, guiltFree: null }),
    month({ fixed: ok4, investment: ok4, savings: ok4, guiltFree: ok4 }),
    month({ fixed: ok4, investment: ok4, savings: ok4, guiltFree: ok4 }),
  ];
  const result = _aggregateBig4(results, true);
  assert.equal(result.okCount, 11);
  assert.equal(result.maxOk, 11);
  assert.equal(result.adherenceScore, 100);
});

test('_aggregateBig4: same mixed shape, one pillar failing → 10/11 = 91', () => {
  const ok3  = pillar(true, 50, 500000, 50);
  const bad3 = pillar(false, 60, 600000, 50);
  const ok4  = pillar(true, 25, 250000, 25);
  const results = [
    month({ fixed: bad3, investment: ok3, savings: ok3, guiltFree: null }),
    month({ fixed: ok4,  investment: ok4, savings: ok4, guiltFree: ok4 }),
    month({ fixed: ok4,  investment: ok4, savings: ok4, guiltFree: ok4 }),
  ];
  const result = _aggregateBig4(results, true);
  assert.equal(result.okCount, 10);
  assert.equal(result.maxOk, 11);
  assert.equal(result.adherenceScore, 91);
  // Meses oldest→newest: [falha, ok, ok] → streak conta os dois mais recentes.
  assert.equal(result.streak, 2);
});

test('_aggregateBig4: streak quebra no primeiro mês não-verde e ignora mês sem veredito', () => {
  const ok  = pillar(true, 25, 250000, 25);
  const bad = pillar(false, 60, 600000, 25);
  const none = { ok: null };
  // oldest→newest: verde, sem-veredito, verde, verde  → streak = 2 (para no sem-veredito)
  const a = _aggregateBig4([
    month({ fixed: ok, investment: ok, savings: ok, guiltFree: ok }),
    month({ fixed: none, investment: none, savings: none, guiltFree: none }),
    month({ fixed: ok, investment: ok, savings: ok, guiltFree: ok }),
    month({ fixed: ok, investment: ok, savings: ok, guiltFree: ok }),
  ], true);
  assert.equal(a.streak, 2);
  // mês mais recente com falha → streak zero, mesmo com histórico verde atrás
  const b = _aggregateBig4([
    month({ fixed: ok, investment: ok, savings: ok, guiltFree: ok }),
    month({ fixed: bad, investment: ok, savings: ok, guiltFree: ok }),
  ], true);
  assert.equal(b.streak, 0);
});

test('_aggregateBig4: empty results → 0/0 = 0 (no division by zero)', () => {
  const result = _aggregateBig4([], false);
  assert.equal(result.okCount, 0);
  assert.equal(result.maxOk, 0);
  assert.equal(result.adherenceScore, 0);
});

test('_aggregateBig4: single 3-pillar month, all failing → 0/3 = 0', () => {
  const bad = pillar(false, 80, 800000, 50);
  const results = [
    month({ fixed: bad, investment: bad, savings: bad, guiltFree: null }),
  ];
  const result = _aggregateBig4(results, false);
  assert.equal(result.okCount, 0);
  assert.equal(result.maxOk, 3);
  assert.equal(result.adherenceScore, 0);
  assert.equal(result.hasGuiltFree, false);
});

test('_aggregateBig4: 2 months, all 3 pillars ok, hasGF=false → 6/6 = 100', () => {
  const ok = pillar(true, 50, 500000, 50);
  const results = [
    month({ fixed: ok, investment: ok, savings: ok, guiltFree: null }),
    month({ fixed: ok, investment: ok, savings: ok, guiltFree: null }),
  ];
  const result = _aggregateBig4(results, false);
  assert.equal(result.okCount, 6);
  assert.equal(result.maxOk, 6);
  assert.equal(result.adherenceScore, 100);
  assert.equal(result.hasGuiltFree, false);
});

// Piso com alvo agendado R$ 0 e nada aportado é "Sem aporte agendado" na página
// e nos e-mails — neutro. Contá-lo como acerto inflava a aderência: em fixture sintético, 10
// dos 14 "na meta" de 2026 eram Reserva/Investimentos sem meta nenhuma.
const semCompromisso = () => ({
  ok: true, pct: 0, amount: 0, target: 0, targetAmount: 0, targetKind: 'amount',
});

test('_aggregateBig4: pilar sem compromisso fica fora da aderência, do okRate e da sequência', () => {
  const ok = pillar(true, 25, 250000, 25);
  const bad = pillar(false, 60, 600000, 25);
  const result = _aggregateBig4([
    month({ fixed: bad, guiltFree: ok, investment: ok, savings: semCompromisso() }),
    month({ fixed: ok, guiltFree: ok, investment: ok, savings: semCompromisso() }),
  ], true);
  assert.equal(result.okCount, 5);
  assert.equal(result.maxOk, 6);
  assert.equal(result.adherenceScore, 83);
  assert.equal(result.avgSavings.okRate, null, 'nenhum mês com meta: sem taxa');
  assert.equal(result.avgSavings.pct, 0, 'a média de valor continua existindo');
  // O mês mais recente tem todos os pilares JULGADOS na meta: a Reserva sem
  // compromisso não sustenta nem quebra a sequência.
  assert.equal(result.streak, 1);
});

test('_aggregateBig4: mês só com pilares sem compromisso não conta como sequência', () => {
  const none = { ok: null };
  const result = _aggregateBig4([
    month({ fixed: none, guiltFree: none, investment: semCompromisso(), savings: semCompromisso() }),
  ], true);
  assert.equal(result.maxOk, 0);
  assert.equal(result.streak, 0);
});

test('_aggregateBig4: aporte fora da agenda e resgate continuam julgados', () => {
  const ok = pillar(true, 25, 250000, 25);
  const foraDaAgenda = { ...semCompromisso(), amount: 50000, pct: 5 };
  const resgate = { ...semCompromisso(), ok: false, amount: -50000, pct: -5 };
  const result = _aggregateBig4([
    month({ fixed: ok, guiltFree: ok, investment: resgate, savings: foraDaAgenda }),
  ], true);
  assert.equal(result.okCount, 3);
  assert.equal(result.maxOk, 4);
  assert.equal(result.avgSavings.okRate, 100);
  assert.equal(result.avgInvestment.okRate, 0);
  assert.equal(result.streak, 0);
});
