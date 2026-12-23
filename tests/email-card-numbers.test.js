'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { buildMorningBriefingHtml, buildMorningBriefingDocument } = require('../email/morning.js');
const { getTheme, fmt, balanceTotals } = require('../email/theme.js');

const cardNumbers = (over = {}) => ({
  currentBill: { amount: 904595, due: '2026-11-05', closing: '2026-10-29', source: 'estimated' },
  used: { amount: 1033356 },
  available: { amount: 226644, stale: false, collectedAt: '2026-11-04T02:29:00.000Z' },
  reconciliation: null,
  ...over,
});

const accountBalances = (numbers = cardNumbers()) => [
  { name: 'Conta Corrente', balance: 150000 },
  { name: 'Cartão Visa B', balance: -720035, isCreditCard: true, cardNumbers: numbers },
  { name: 'Cartão Master C', balance: -10339, isCreditCard: true, cardNumbers: null },
];

const baseData = (balances) => ({
  date: '2026-11-04', schedules: [], overdueSchedules: [],
  onBudgetBalances: [{ name: 'Conta Corrente', balance: 150000 }],
  accountBalances: balances, creditCardBalances: [], loanBalances: [], overdraftInUse: [],
  dailyBudget: null, predictiveAlerts: [], overBudget: { total: 0, categories: [] },
});

test('balanceTotals expõe uma linha por cartão com a fatura atual, não a soma dos saldos', () => {
  const totals = balanceTotals(accountBalances());
  assert.deepEqual(totals.cardLines.map(line => line.name), ['Cartão Visa B', 'Cartão Master C']);
  assert.equal(totals.cardLines[0].numbers.currentBill.amount, 904595);
  assert.equal(totals.cardLines[1].numbers, null);
});

test('e-mail da manhã mostra por cartão fatura atual (vence), usado e disponível', () => {
  const html = buildMorningBriefingHtml(baseData(accountBalances()), getTheme());
  assert.ok(html.includes('Cartão Visa B'));
  assert.ok(html.includes('vence 05/11'));
  assert.ok(html.includes('estimada'));
  assert.ok(html.includes(fmt(904595)));
  assert.ok(html.includes(fmt(1033356)));
  assert.ok(html.includes(fmt(226644)));
  assert.ok(!html.includes(fmt(720035)), 'saldo com corte de hoje não aparece');
});

test('versão texto traz os mesmos números do cartão', () => {
  const doc = buildMorningBriefingDocument(baseData(accountBalances()), getTheme());
  const text = JSON.stringify(doc.text ?? doc);
  assert.ok(text.includes('Cartão Visa B'));
  assert.ok(text.includes(fmt(904595)));
  assert.ok(text.includes('vence 05/11'));
});

test('aviso de conciliação aparece com razão, banco e hora da coleta', () => {
  const html = buildMorningBriefingHtml(baseData(accountBalances(cardNumbers({
    reconciliation: { ledger: 1051123, bank: 1033356, collectedAt: '2026-11-04T05:29:00.000Z' },
  }))), getTheme());
  assert.ok(html.includes(`razão ${fmt(1051123)}`));
  assert.ok(html.includes(`banco ${fmt(1033356)}`));
  assert.match(html, /coleta \d{2}:\d{2}/);
});

test('coleta velha indica a hora e o dia no disponível', () => {
  const html = buildMorningBriefingHtml(baseData(accountBalances(cardNumbers({
    available: { amount: 226644, stale: true, collectedAt: '2026-11-01T13:07:00.000Z' },
  }))), getTheme());
  assert.match(html, /coleta \d{2}:\d{2}\/\d{2}/);
});

test('sem números do cartão mantém a linha "Cartões" com a soma', () => {
  const html = buildMorningBriefingHtml(baseData([
    { name: 'Conta Corrente', balance: 150000 },
    { name: 'Conta B', balance: -30000, isCreditCard: true },
  ]), getTheme());
  assert.ok(html.includes('Cartões'));
  assert.ok(html.includes(fmt(30000)));
});

// `buildCardNumbers` sem fatura nem perfil devolve um objeto com os três
// números nulos. Esse objeto NÃO pode esconder o saldo conhecido do cartão:
// antes ele trocava a soma de "Cartões" por uma linha sem valor nenhum.
const emptyNumbers = () => ({
  currentBill: null, used: null, available: null, reconciliation: null,
});

test('cartão sem dados coletados mostra a dívida conhecida, não some com o saldo', () => {
  const balances = [
    { name: 'Conta Corrente', balance: 150000 },
    { name: 'Cartão Manual', balance: -450000, isCreditCard: true, cardNumbers: emptyNumbers() },
  ];
  const totals = balanceTotals(balances);
  assert.equal(totals.cardLines, undefined, 'sem nenhum cartão coletado, volta à soma de "Cartões"');
  const html = buildMorningBriefingHtml(baseData(balances), getTheme());
  assert.ok(html.includes('Cartões'));
  assert.ok(html.includes(fmt(450000)), 'dívida do razão aparece');
  const doc = buildMorningBriefingDocument(baseData(balances), getTheme());
  const text = JSON.stringify(doc.text ?? doc);
  assert.ok(text.includes(fmt(450000)), 'versão texto também preserva a dívida');
});

test('conjunto misto: cartão com dados mantém a fatura e o sem dados mantém a dívida', () => {
  const balances = [
    { name: 'Conta Corrente', balance: 150000 },
    { name: 'Cartão Visa B', balance: -720035, isCreditCard: true, cardNumbers: cardNumbers() },
    { name: 'Cartão Manual', balance: -450000, isCreditCard: true, cardNumbers: emptyNumbers() },
  ];
  const totals = balanceTotals(balances);
  assert.equal(totals.cardLines.length, 2);
  assert.equal(totals.cardLines[1].numbers, null);
  const html = buildMorningBriefingHtml(baseData(balances), getTheme());
  assert.ok(html.includes(fmt(904595)), 'fatura do cartão com dados');
  assert.ok(html.includes(fmt(450000)), 'dívida do cartão sem dados');
  assert.ok(html.includes('sem fatura nem limite coletados'), 'detalhe explica a ausência');
});

test('zero real coletado não é ausência: cartão com limite zerado continua na linha', () => {
  const zeroNumbers = {
    currentBill: null,
    used: { amount: 0 },
    available: { amount: 0, stale: false, collectedAt: null },
    reconciliation: null,
  };
  const balances = [
    { name: 'Conta Corrente', balance: 150000 },
    { name: 'Cartão Zerado', balance: 0, isCreditCard: true, cardNumbers: zeroNumbers },
  ];
  const totals = balanceTotals(balances);
  assert.equal(totals.cardLines.length, 1);
  assert.equal(totals.cardLines[0].numbers, zeroNumbers);
  const html = buildMorningBriefingHtml(baseData(balances), getTheme());
  assert.ok(html.includes(`Limite usado ${fmt(0)}`), 'zero é valor coletado, não ausência');
  assert.ok(html.includes(`disponível ${fmt(0)}`));
});
