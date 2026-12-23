'use strict';

/** Compra fictícia já presente no razão em três meses. */
function installmentFixture(number = 1) {
  return { number, total: 3, purchaseDate: '2026-06-09', totalAmount: 52500, billMonth: null, billDueDate: null,
    linkState: 'complete', linkedCount: 3, transactions: [
      { id: 'u3', number: 1, date: '2026-06-09', amount: -17500 },
      { id: 'installment-2', number: 2, date: '2026-07-09', amount: -17500 },
      { id: 'installment-3', number: 3, date: '2026-08-09', amount: -17500 },
    ] };
}

const futureInstallments = { amount: 35000, count: 2, months: [
  { month: '2026-07', amount: 17500, count: 1, from: '2026-07-09', to: '2026-07-09', items: [
    { id: 'installment-2', date: '2026-07-09', name: 'AMZN MKTP BR*2X4F91', number: 2, total: 3, amount: 17500 }] },
  { month: '2026-08', amount: 17500, count: 1, from: '2026-08-09', to: '2026-08-09', items: [
    { id: 'installment-3', date: '2026-08-09', name: 'AMZN MKTP BR*2X4F91', number: 3, total: 3, amount: 17500 }] },
] };

module.exports = { installmentFixture, futureInstallments };
