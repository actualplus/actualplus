'use strict';
require('./_setup');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const dates = require('../lib/dates.js');
const {
  normalizeBill, openBillWindow, reconcileBill, publicBill, latestBillBalance, REVOLVING_GRACE_DAYS,
  revolvingCards,
} = require('../actual/bills.js');

test('normaliza total, vencimento e soma pagamentos em centavos', () => {
  const bill = normalizeBill({
    id: 'b-1', dueDate: '2026-09-10', closingDate: '2026-08-25',
    totalAmount: 1200.50, minimumPaymentAmount: 240.10, totalInstallments: 1,
    payments: [{ amount: 500.00, paymentDate: '2026-08-28T00:00:00.000Z' }],
  });
  assert.equal(bill.totalAmount, 120050);
  assert.equal(bill.paidAmount, 50000);
  assert.equal(bill.remainingAmount, 70050);
});

test('pagamento maior que o total nunca produz restante negativo', () => {
  const bill = normalizeBill({
    id: 'b-1', dueDate: '2026-09-10', closingDate: '2026-08-25',
    totalAmount: 100.00, minimumPaymentAmount: null, totalInstallments: 1,
    payments: [{ amount: 150.00, paymentDate: '2026-09-01T00:00:00.000Z' }],
  });
  assert.equal(bill.remainingAmount, 0);
});

test('campo ausente permanece null, nunca zero inventado', () => {
  const bill = normalizeBill({ id: 'b-1', dueDate: '2026-09-10', closingDate: null, totalAmount: 50.00, payments: [] });
  assert.equal(bill.closingDate, null);
  assert.equal(bill.minimumPaymentAmount, null);
  assert.equal(bill.totalInstallments, null);
});

test('lê o fechamento da Pluggy (billClosingDate), não o nome interno antigo', () => {
  const bill = normalizeBill({ id: 'b-1', dueDate: '2026-09-04', billClosingDate: '2026-08-29', totalAmount: 50.00, payments: [] });
  assert.equal(bill.closingDate, '2026-08-29');
});

test('normaliza as datas ISO completas da Pluggy para YYYY-MM-DD', () => {
  const bill = normalizeBill({
    id: 'b-1', dueDate: '2026-09-04T00:00:00.000Z', billClosingDate: '2026-08-29T00:00:00.000Z',
    totalAmount: 50.00, payments: [],
  });
  assert.equal(bill.dueDate, '2026-09-04');
  assert.equal(bill.closingDate, '2026-08-29');
});

// ─── Pagamentos: formato REAL da Pluggy (GET /bills, fixture sintético 14/09/2026) ──────────
// O campo é `paymentDate`, não `date` — ler o nome errado deixava toda data
// null. O banco informa o mesmo pagamento duas vezes (FULL_PAYMENT e
// OTHER_PAYMENT, mesmo dia e valor), e pagamento feito ANTES do fechamento
// pertence ao ciclo anterior.

/** Pagamento como a Pluggy manda. @param {string} day @param {number} amount @param {string} [valueType] */
const pay = (day, amount, valueType = 'OTHER_PAYMENT') => ({
  id: `p-${day}-${amount}-${valueType}`, valueType, paymentDate: `${day}T00:00:00.000Z`,
  paymentMode: 'BANK_SLIP', amount, currencyCode: 'BRL',
});

test('lê paymentDate da Pluggy como dia, não o nome interno date', () => {
  const bill = normalizeBill({
    id: 'b-1', dueDate: '2026-09-04T00:00:00.000Z', billClosingDate: '2026-08-29T00:00:00.000Z',
    totalAmount: 9999.0, payments: [pay('2026-09-04', 2222.0, 'INSTALLMENT_PAYMENT')],
  });
  assert.deepEqual(bill.payments, [{ amount: 222200, date: '2026-09-04' }]);
  assert.equal(bill.paidAmount, 222200);
  assert.equal(bill.remainingAmount, 777700);
});

test('o mesmo pagamento informado duas vezes conta uma vez', () => {
  // Cartão MC B, fatura que vence 25/04/2026: 46,79 e 56,11, cada um em dobro.
  const bill = normalizeBill({
    id: 'b-1', dueDate: '2026-04-25T00:00:00.000Z', billClosingDate: null, totalAmount: 46.79,
    payments: [
      pay('2026-04-24', 46.79, 'FULL_PAYMENT'), pay('2026-12-22', 56.11, 'FULL_PAYMENT'),
      pay('2026-12-22', 56.11), pay('2026-04-24', 46.79),
    ],
  });
  assert.equal(bill.payments.length, 2);
  assert.equal(bill.paidAmount, 4679 + 5611);
});

test('pagamento anterior ao fechamento é do ciclo anterior e não paga esta fatura', () => {
  // Cartão Visa A, fatura que fecha 29/07 e vence 04/08: 135 em 26/07 é do ciclo
  // anterior; 135 em 30/07 + 8.657,29 em 04/08 = total exato.
  const bill = normalizeBill({
    id: 'b-1', dueDate: '2026-08-04T00:00:00.000Z', billClosingDate: '2026-07-29T00:00:00.000Z',
    totalAmount: 8792.29,
    payments: [pay('2026-07-26', 135), pay('2026-08-04', 8657.29, 'FULL_PAYMENT'), pay('2026-07-30', 135)],
  });
  assert.equal(bill.paidAmount, 879229);
  assert.equal(bill.remainingAmount, 0);
});

// ─── latestBillBalance — a fatura fechada mais recente: a pagar ou rotativo ───
// Só a MAIS RECENTE conta: saldo não pago de fatura antiga rola para o total da
// seguinte, então somar faturas conta duas vezes e ressuscita fatura já paga (as
// faturas de 2025 do Cartão MC B vêm sem pagamento nenhum).

const setembro = () => normalizeBill({
  id: 'set', dueDate: '2026-09-04T00:00:00.000Z', billClosingDate: '2026-08-29T00:00:00.000Z',
  totalAmount: 9999.0, payments: [pay('2026-09-04', 2222.0, 'INSTALLMENT_PAYMENT')],
});
const antigaSemPagamento = () => normalizeBill({
  id: 'velha', dueDate: '2025-07-25T00:00:00.000Z', billClosingDate: null, totalAmount: 92.8, payments: [],
});
const at = day => dates.parseIso(day);

test('latestBillBalance: sem fatura é null', () => {
  assert.equal(latestBillBalance([], at('2026-09-14')), null);
  assert.equal(latestBillBalance(undefined, at('2026-09-14')), null);
});

test('latestBillBalance: antes do vencimento o saldo é a pagar, não rotativo', () => {
  const r = latestBillBalance([antigaSemPagamento(), setembro()], at('2026-09-01'));
  assert.deepEqual(r, { billId: 'set', dueDate: '2026-09-04', amount: 777700, revolving: false });
});

test('latestBillBalance: no vencimento e dentro da carência ainda não é rotativo', () => {
  assert.equal(REVOLVING_GRACE_DAYS, 2);
  assert.equal(latestBillBalance([setembro()], at('2026-09-04')).revolving, false);
  assert.equal(latestBillBalance([setembro()], at('2026-09-06')).revolving, false);
});

test('latestBillBalance: passada a carência, saldo não pago é rotativo', () => {
  const r = latestBillBalance([setembro(), antigaSemPagamento()], at('2026-09-07'));
  assert.deepEqual(r, { billId: 'set', dueDate: '2026-09-04', amount: 777700, revolving: true });
});

test('latestBillBalance: fatura vencida e paga não é rotativo, e a antiga sem pagamento não volta', () => {
  const paga = normalizeBill({
    id: 'ago', dueDate: '2026-08-25T00:00:00.000Z', billClosingDate: '2026-08-14T00:00:00.000Z',
    totalAmount: 103.39,
    payments: [pay('2026-08-20', 103.39), pay('2026-08-20', 103.39, 'FULL_PAYMENT'), pay('2026-08-25', 103.39)],
  });
  const r = latestBillBalance([antigaSemPagamento(), paga], at('2026-09-14'));
  assert.deepEqual(r, { billId: 'ago', dueDate: '2026-08-25', amount: 0, revolving: false });
});

test('latestBillBalance: fatura sem vencimento conhecido não é escolhida', () => {
  const semData = { ...setembro(), id: 'sem-data', dueDate: null };
  assert.equal(latestBillBalance([semData], at('2026-09-14')), null);
});

test('revolvingCards: um item por cartão configurado com rotativo, com o rótulo e a fatura', () => {
  const byAccount = new Map([['visa', [setembro()]], ['caixa', [antigaSemPagamento()]], ['sem-config', [setembro()]]]);
  const contas = [
    { id: 'visa', rotulo: 'Cartão Visa A', papel: 'cartao' },
    { id: 'caixa', rotulo: 'Cartão MC B', papel: 'cartao' },
  ];
  // A fatura de 2025 do Caixa é a única dele e está vencida sem pagamento: é
  // rotativo pela regra. Na vida real a Pluggy devolve também as recentes.
  assert.deepEqual(revolvingCards(byAccount, contas, at('2026-09-14')), [
    { id: 'visa', name: 'Cartão Visa A', amount: 777700, dueDate: '2026-09-04', billId: 'set' },
    { id: 'caixa', name: 'Cartão MC B', amount: 9280, dueDate: '2025-07-25', billId: 'velha' },
  ]);
  assert.deepEqual(revolvingCards(byAccount, contas, at('2026-09-05')).map(r => r.id), ['caixa']);
  assert.deepEqual(revolvingCards(new Map(), contas, at('2026-09-14')), []);
});

test('openBillWindow: ciclo corrente vai do último fechamento ao próximo', () => {
  const latest = normalizeBill({ id: 'b-1', dueDate: '2026-09-04', billClosingDate: '2026-08-29', totalAmount: 50.00, payments: [] });
  const win = openBillWindow(latest, dates.parseIso('2026-09-14'));
  assert.deepEqual(win, { from: '2026-08-29', to: '2026-09-29', due: '2026-10-04' });
});

test('openBillWindow: avança o ciclo quando o próximo fechamento já passou', () => {
  const latest = normalizeBill({ id: 'b-1', dueDate: '2026-09-04', billClosingDate: '2026-08-29', totalAmount: 50.00, payments: [] });
  const win = openBillWindow(latest, dates.parseIso('2026-10-02'));
  assert.deepEqual(win, { from: '2026-09-29', to: '2026-10-29', due: '2026-11-04' });
});

test('openBillWindow: null quando o fechamento não é conhecido', () => {
  const semFechamento = normalizeBill({ id: 'b-1', dueDate: '2026-09-04', totalAmount: 50.00, payments: [] });
  assert.equal(openBillWindow(semFechamento, new Date()), null);
});

test('reconciliação encontra transação de mesmo valor dentro da janela', () => {
  const bill = normalizeBill({
    id: 'b-1', dueDate: '2026-08-25', closingDate: '2026-08-10',
    totalAmount: 206.78, payments: [],
  });
  const candidatos = [
    { id: 't-1', date: '2026-08-24', amount: 20678 },
    { id: 't-2', date: '2026-08-01', amount: 20678 },
  ];
  const resultado = reconcileBill(bill, candidatos, { windowDays: 3 });
  assert.equal(resultado.reconciled, true);
  assert.equal(resultado.transactionId, 't-1');
});

test('sem candidato na janela, reconciliação é false e não escolhe às cegas', () => {
  const bill = normalizeBill({ id: 'b-1', dueDate: '2026-08-25', closingDate: '2026-08-10', totalAmount: 206.78, payments: [] });
  const resultado = reconcileBill(bill, [{ id: 't-1', date: '2026-08-01', amount: 20678 }], { windowDays: 3 });
  assert.equal(resultado.reconciled, false);
  assert.equal(resultado.transactionId, null);
});

// ─── publicBill — allowlist para o HTTP ────────────────────────────────────
// Mesmo papel de `publicFinancialProfile`: projeta só os campos que o
// frontend precisa, mesmo que o objeto de entrada carregue algo a mais
// (leitura corrompida, bug futuro em normalizeBill).

test('publicBill projeta só os campos da allowlist', () => {
  const dirty = {
    id: 'b-1', dueDate: '2026-08-25', closingDate: '2026-08-10',
    totalAmount: 20678, minimumPaymentAmount: 4000, totalInstallments: 1,
    payments: [{ amount: 5000, date: '2026-08-15' }], paidAmount: 5000, remainingAmount: 15678,
    pluggyAccountId: 'uuid-pluggy-secreto', cardNumber: '4111111111111111',
  };
  const clean = publicBill(dirty);
  assert.deepEqual(clean, {
    id: 'b-1', dueDate: '2026-08-25', closingDate: '2026-08-10',
    totalAmount: 20678, minimumPaymentAmount: 4000, totalInstallments: 1,
    payments: [{ amount: 5000, date: '2026-08-15' }], paidAmount: 5000, remainingAmount: 15678,
  });
  assert.equal('pluggyAccountId' in clean, false);
  assert.equal('cardNumber' in clean, false);
});
