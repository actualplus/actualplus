// @ts-check
'use strict';
const { cents } = require('./mercado-livre-order');

/** Tipos de pagamento com débito conciliável: cartão (a fatura/conta recebe a cobrança) e Pix (`bank_transfer`,
 * débito imediato na conta). Saldo do Mercado Pago, boleto e demais não geram um débito datável na compra. */
const CHARGE_TYPES = new Set(['credit_card', 'debit_card', 'bank_transfer']);
const ITEM_ID = /^[A-Z]{3}\d{1,20}$/;
const MAX_ITEMS = 100;

/** @param {any} value @returns {string} */
function digits(value) {
  if ((typeof value !== 'string' && !Number.isSafeInteger(value)) || !/^\d{1,30}$/.test(String(value))) {
    throw new Error('MELI_UPSTREAM_INVALID');
  }
  return String(value);
}

/** @param {any} value @returns {string} */
function label(value) { return typeof value === 'string' ? value.slice(0, 40) : ''; }

/** Só o necessário da cobrança: nada de cartão, pagador, nome ou documento.
 * @param {any} raw @returns {{id: string, date: string, status: string, type: string, currency: string,
 * orderType: string, orderId: string|null, itemIds: string[], totalPaidCents: number|null, installments: number,
 * installmentCents: number|null, transactionCents: number|null, refundedCents: number}} */
function normalizePayment(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.date_created !== 'string'
      || !Number.isFinite(Date.parse(raw.date_created))) throw new Error('MELI_UPSTREAM_INVALID');
  const items = raw.additional_info?.items;
  if (items !== undefined && items !== null && (!Array.isArray(items) || items.length > MAX_ITEMS)) {
    throw new Error('MELI_UPSTREAM_INVALID');
  }
  const itemIds = [...new Set((items ?? []).map((/** @type {any} */ item) => item?.id).filter(
    (/** @type {any} */ id) => typeof id === 'string' && ITEM_ID.test(id)))];
  const orderId = raw.order?.id;
  return { id: digits(raw.id), date: raw.date_created, status: label(raw.status), type: label(raw.payment_type_id),
    currency: label(raw.currency_id), orderType: label(raw.order?.type),
    orderId: orderId === undefined || orderId === null || orderId === '' ? null : digits(orderId), itemIds,
    totalPaidCents: cents(raw.transaction_details?.total_paid_amount),
    installments: Number.isSafeInteger(raw.installments) && raw.installments > 0 ? raw.installments : 1,
    installmentCents: cents(raw.transaction_details?.installment_amount),
    transactionCents: cents(raw.transaction_amount), refundedCents: cents(raw.transaction_amount_refunded) ?? 0 };
}

/** Compra do Mercado Livre cobrada em BRL, aprovada, em meio conciliável e sem estorno total.
 * @param {ReturnType<typeof normalizePayment>} payment */
function isEligible(payment) {
  const paid = payment.totalPaidCents ?? 0;
  if (payment.orderType !== 'mercadolibre' || payment.status !== 'approved' || payment.currency !== 'BRL'
      || !CHARGE_TYPES.has(payment.type) || paid <= 0) return false;
  return !(payment.refundedCents > 0 && payment.refundedCents >= (payment.transactionCents ?? paid));
}

/** @typedef {{orderId: string, packId: string|null, items: Map<string, string>}} IndexedOrder */

/** Pedidos do ML com o pack e os itens (id -> título), para ligar a cobrança ao pedido certo.
 * @param {any[]} orders @returns {IndexedOrder[]} */
function indexOrders(orders) {
  return orders.map(order => {
    if (!Array.isArray(order?.order_items) || order.order_items.length > MAX_ITEMS) throw new Error('MELI_UPSTREAM_INVALID');
    const orderId = digits(order.id);
    const packId = order.pack_id === undefined || order.pack_id === null ? null : digits(order.pack_id);
    /** @type {Map<string, string>} */
    const items = new Map();
    for (const line of order.order_items) {
      const id = line?.item?.id;
      if (typeof id !== 'string' || !ITEM_ID.test(id) || items.has(id)) continue;
      if (typeof line.item.title !== 'string') throw new Error('MELI_UPSTREAM_INVALID');
      // eslint-disable-next-line no-control-regex -- Remove controles de texto recebido da API.
      items.set(id, line.item.title.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 240));
    }
    return { orderId, packId, items };
  });
}

/** Forma gravável do índice, para guardar os pedidos já lidos entre syncs.
 * @param {IndexedOrder[]} index */
function serializeIndex(index) {
  return index.map(order => ({ orderId: order.orderId, packId: order.packId, items: [...order.items] }));
}

/** @param {any} saved @returns {IndexedOrder[]} */
function restoreIndex(saved) {
  if (saved === undefined) return [];
  if (!Array.isArray(saved)) throw new Error('MELI_UPSTREAM_INVALID');
  return saved.map(order => ({ orderId: digits(order?.orderId),
    packId: order.packId === null ? null : digits(order.packId), items: new Map(order.items) }));
}

/** Pedidos de um item do pagamento: se mais de um pedido tem o item, só entram os cujos itens cabem todos no
 * pagamento; ainda mais de um, a associação é ambígua.
 * @param {string} itemId @param {IndexedOrder[]} orders @param {Set<string>} paymentItems */
function ordersForItem(itemId, orders, paymentItems) {
  const holders = orders.filter(order => order.items.has(itemId));
  if (holders.length <= 1) return holders;
  const fitting = holders.filter(order => [...order.items.keys()].every(id => paymentItems.has(id)));
  return fitting.length === 1 ? fitting : holders;
}

/** Pedidos e títulos da cobrança. Primeiro `order.id` (id do pedido ou do pack/compra); sem isso, os itens do
 * pagamento contra os de cada pedido. Item presente em mais de um pedido sem desempate: sem pedido (ambíguo).
 * @param {ReturnType<typeof normalizePayment>} payment @param {IndexedOrder[]} orders
 * @returns {{orderIds: string[], titles: string[]}} */
function linkOrders(payment, orders) {
  const referenced = payment.orderId === null ? []
    : orders.filter(order => order.orderId === payment.orderId || order.packId === payment.orderId);
  if (referenced.length) {
    const titles = referenced.flatMap(order => [...order.items.values()]);
    return { orderIds: referenced.map(order => order.orderId), titles };
  }
  const paymentItems = new Set(payment.itemIds);
  /** @type {string[]} */
  const orderIds = [];
  /** @type {string[]} */
  const titles = [];
  for (const itemId of payment.itemIds) {
    const holders = ordersForItem(itemId, orders, paymentItems);
    const names = new Set(holders.map(order => order.items.get(itemId)));
    if (names.size === 1) titles.push(/** @type {string} */ ([...names][0]));
    if (holders.length === 1) orderIds.push(holders[0].orderId);
  }
  return { orderIds, titles };
}

/** Cada cobrança elegível vira uma compra: uma vaga (1x) ou N (parcelado) com o valor realmente cobrado.
 * `orderIds`: pedidos do ML ligados à cobrança (e a compra, `order.id`), para reconhecer conclusões antigas.
 * @param {ReturnType<typeof normalizePayment>} payment @param {IndexedOrder[]} orders */
function purchaseFromPayment(payment, orders) {
  const linked = linkOrders(payment, orders);
  const orderIds = [...new Set([...linked.orderIds, ...(payment.orderId ? [payment.orderId] : [])])];
  const total = /** @type {number} */ (payment.totalPaidCents);
  return { id: `mp${payment.id}`, date: payment.date, titles: linked.titles, orderIds,
    payments: [{ index: 0, key: `p${payment.id}`, id: payment.id, totalPaidCents: total,
      installments: payment.installments, installmentCents: payment.installmentCents ?? Math.round(total / payment.installments),
      method: payment.type === 'bank_transfer' ? { kind: 'pix' } : { kind: 'card' } }] };
}

module.exports = { normalizePayment, isEligible, indexOrders, serializeIndex, restoreIndex, purchaseFromPayment };
