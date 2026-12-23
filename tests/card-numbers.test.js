'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { selectCurrentBill, buildCardNumbers } = require('../actual/card-numbers.js');

const NOW = new Date(2026, 10, 4, 9, 0, 0); // 04/11/2026

const openEstimate = (over = {}) => ({
  cycle: 886828, toPay: 0, toPayEstimated: false, toPayDue: null, toPayClosing: null,
  toPayDueDate: null, revolving: 0, total: 886828, from: '2026-10-29', to: '2026-11-29',
  due: '2026-12-05', ...over,
});
const published = (over = {}) => ({
  id: 'b1', dueDate: '2026-11-10', closingDate: '2026-11-03', totalAmount: 500000,
  paidAmount: 0, remainingAmount: 500000, ...over,
});

test('fatura recém-fechada e não vencida, sem publicação, é a atual (estimada)', () => {
  const bill = selectCurrentBill({
    latest: published({ dueDate: '2026-10-05', closingDate: '2026-09-29', remainingAmount: 0 }),
    openEstimate: openEstimate({ toPay: 905000, toPayEstimated: true, toPayDue: '2026-11-05',
      toPayClosing: '2026-10-29', toPayDueDate: '2026-11-05' }),
    now: NOW,
  });
  assert.deepEqual(bill, { amount: 905000, due: '2026-11-05', closing: '2026-10-29',
    source: 'estimated' });
});

test('fatura fechada publicada pela Pluggy vence a estimativa', () => {
  const bill = selectCurrentBill({
    latest: published(),
    openEstimate: openEstimate({ toPay: 500000, toPayEstimated: false, toPayDue: '2026-11-10',
      toPayClosing: '2026-11-03', toPayDueDate: '2026-11-10' }),
    now: NOW,
  });
  assert.deepEqual(bill, { amount: 500000, due: '2026-11-10', closing: '2026-11-03',
    source: 'published' });
});

test('publicada com fechamento futuro e saldo a pagar é a atual, mesmo sem a janela de fechada', () => {
  const bill = selectCurrentBill({
    latest: published({ closingDate: '2026-11-20', dueDate: '2026-11-27', remainingAmount: 120000 }),
    openEstimate: openEstimate(), now: NOW,
  });
  assert.deepEqual(bill, { amount: 120000, due: '2026-11-27', closing: '2026-11-20',
    source: 'published' });
});

test('sem fatura fechada a pagar, a atual é o ciclo aberto do razão, estimada', () => {
  const bill = selectCurrentBill({
    latest: published({ dueDate: '2026-10-05', closingDate: '2026-09-29', remainingAmount: 0 }),
    openEstimate: openEstimate(), now: NOW,
  });
  assert.deepEqual(bill, { amount: 886828, due: '2026-12-05', closing: '2026-11-29',
    source: 'estimated' });
});

test('cartão sem fatura nem estimativa não tem fatura atual', () => {
  assert.equal(selectCurrentBill({ latest: null, openEstimate: null, now: NOW }), null);
});

const card = (over = {}) => ({ totalLimit: 1260000, availableLimit: 226644, usedLimit: 1033356, ...over });

test('limite usado vem da fonte, não do saldo do razão com corte de hoje', () => {
  const n = buildCardNumbers({
    profileCard: card(), sourceState: 'current', collectedAt: '2026-11-04T02:29:00.000Z',
    bills: null, ledgerBalance: -1033356, now: NOW,
  });
  assert.equal(n.used.amount, 1033356);
  assert.equal(n.available.amount, 226644);
  assert.equal(n.reconciliation, null);
});

test('sem usedLimit, usa total menos disponível', () => {
  const n = buildCardNumbers({
    profileCard: card({ usedLimit: null }), sourceState: 'current', collectedAt: null,
    bills: null, ledgerBalance: null, now: NOW,
  });
  assert.equal(n.used.amount, 1033356);
});

test('sem total e sem usado não inventa o limite usado', () => {
  const n = buildCardNumbers({
    profileCard: card({ usedLimit: null, totalLimit: null }), sourceState: 'current',
    collectedAt: null, bills: null, ledgerBalance: null, now: NOW,
  });
  assert.equal(n.used, null);
});

test('divergência acima de R$ 0,01 gera aviso com razão, banco e coleta', () => {
  const n = buildCardNumbers({
    profileCard: card(), sourceState: 'current', collectedAt: '2026-11-04T02:29:00.000Z',
    bills: null, ledgerBalance: -1051123, now: NOW,
  });
  assert.deepEqual(n.reconciliation, { ledger: 1051123, bank: 1033356,
    collectedAt: '2026-11-04T02:29:00.000Z' });
});

test('diferença de exatamente R$ 0,01 não gera aviso', () => {
  const n = buildCardNumbers({
    profileCard: card(), sourceState: 'current', collectedAt: null,
    bills: null, ledgerBalance: -1033357, now: NOW,
  });
  assert.equal(n.reconciliation, null);
});

test('coleta velha marca o disponível como defasado com a hora da coleta', () => {
  const n = buildCardNumbers({
    profileCard: card(), sourceState: 'stale', collectedAt: '2026-11-01T10:07:00.000Z',
    bills: null, ledgerBalance: null, now: NOW,
  });
  assert.equal(n.available.stale, true);
  assert.equal(n.available.collectedAt, '2026-11-01T10:07:00.000Z');
});

test('perfil ausente: só a fatura atual aparece, sem limites nem aviso', () => {
  const n = buildCardNumbers({
    profileCard: null, sourceState: 'unavailable', collectedAt: null,
    bills: { latest: null, openEstimate: openEstimate() }, ledgerBalance: -500000, now: NOW,
  });
  assert.equal(n.used, null);
  assert.equal(n.available, null);
  assert.equal(n.reconciliation, null);
  assert.equal(n.currentBill.amount, 886828);
});

const { cardLimitLogLine } = require('../actual/card-numbers.js');
const brl = cents => `R$ ${(cents / 100).toFixed(2)}`;

test('log do sync: limite usado do banco, com o razão completo quando diverge', () => {
  const profiles = new Map([['a', { creditCard: { usedLimit: 1033356, totalLimit: 1260000, availableLimit: 226644 } }]]);
  const line = cardLimitLogLine([{ id: 'a', name: 'Cartão Visa B', balance: -1051123 }], profiles, brl);
  assert.equal(line, 'Limite usado: Cartão Visa B (R$ 10333.56; razão R$ 10511.23)');
});

test('log do sync: sem divergência não repete o razão; sem perfil usa o razão rotulado', () => {
  const profiles = new Map([['a', { creditCard: { usedLimit: 1033356 } }]]);
  const cards = [
    { id: 'a', name: 'CC A', balance: -1033356 },
    { id: 'b', name: 'CC B', balance: -5000 },
  ];
  assert.equal(cardLimitLogLine(cards, profiles, brl),
    'Limite usado: CC A (R$ 10333.56), CC B (razão R$ 50.00, sem coleta do banco)');
});

test('log do sync: o formatador recebe o cartão e preserva a moeda de cada conta', () => {
  const usd = cents => `US$ ${(cents / 100).toFixed(2)}`;
  const mixed = (cents, card) => (card?.name?.endsWith('USD') ? usd(cents) : brl(cents));
  const profiles = new Map([
    ['brl', { creditCard: { usedLimit: 1033356 } }],
    ['usd', { creditCard: { usedLimit: 550000 } }],
  ]);
  const cards = [
    { id: 'brl', name: 'CC BRL', balance: -1033356 },
    { id: 'usd', name: 'CC USD', balance: -500000 },
    { id: 'manual-usd', name: 'CC Manual USD', balance: -5000 },
  ];
  assert.equal(cardLimitLogLine(cards, profiles, mixed),
    'Limite usado: CC BRL (R$ 10333.56), CC USD (US$ 5500.00; razão US$ 5000.00), '
      + 'CC Manual USD (razão US$ 50.00, sem coleta do banco)');
});
