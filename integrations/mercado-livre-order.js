// @ts-check
'use strict';

const { toCents } = require('../lib/utils.js');

/** Valores da API em reais; o restante da aplicação recebe centavos inteiros.
 * Ausente é `null`; inválido ou negativo lança `MELI_UPSTREAM_INVALID`.
 * @param {any} value @returns {number|null} */
const cents = value => toCents(value, { strict: 'MELI_UPSTREAM_INVALID' });

/** @param {any} value @returns {string} */
function label(value) { return typeof value === 'string' ? value.slice(0, 80) : ''; }

/** Id numérico opcional, guardado como texto; ausente não é erro.
 * @param {any} value @returns {string|null} */
function optionalId(value) {
  if (value === null || value === undefined) return null;
  if ((typeof value !== 'string' && !Number.isSafeInteger(value)) || !/^\d{1,30}$/.test(String(value))) {
    throw new Error('MELI_UPSTREAM_INVALID');
  }
  return String(value);
}

/** Nunca deduz cronograma da fatura, nem soma pagamentos recusados com aprovados.
 * @param {any} order */
function paymentEvidence(order) {
  if (!Array.isArray(order.payments) || order.payments.length > 100) throw new Error('MELI_UPSTREAM_INVALID');
  return order.payments.map(payment => {
    if (!payment || typeof payment !== 'object') throw new Error('MELI_UPSTREAM_INVALID');
    return { status: label(payment.status), currency: label(payment.currency_id),
      type: label(payment.payment_type), method: label(payment.payment_method_id), id: optionalId(payment.id),
      totalPaidCents: cents(payment.total_paid_amount), transactionCents: cents(payment.transaction_amount),
      installmentCents: cents(payment.installment_amount), couponCents: cents(payment.coupon_amount),
      refundedCents: cents(payment.transaction_amount_refunded), shippingCents: cents(payment.shipping_cost),
      installments: Number.isSafeInteger(payment.installments) && payment.installments > 0 ? payment.installments : null };
  });
}

/** amounts.total já inclui quantidade; cashback permanece separado de cupom/desconto.
 * @param {any} raw */
function discountEvidence(raw) {
  if (!Array.isArray(raw?.details) || raw.details.length > 100) throw new Error('MELI_UPSTREAM_INVALID');
  const entries = raw.details.map(detail => {
    if (!detail || !Array.isArray(detail.items) || detail.items.length > 100) throw new Error('MELI_UPSTREAM_INVALID');
    return { type: label(detail.type), items: detail.items.map(item => ({
      quantity: Number.isSafeInteger(item?.quantity) && item.quantity > 0 ? item.quantity : null,
      amountCents: cents(item?.amounts?.total), sellerCents: cents(item?.amounts?.seller),
    })) };
  });
  return { available: true, entries };
}

module.exports = { paymentEvidence, discountEvidence, cents };
