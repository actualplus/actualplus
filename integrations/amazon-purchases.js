// @ts-check
'use strict';
const { DAY_MS, WINDOW_DAYS, createPicker, inWindow, trimPurchase, windowStart } = require('./amazon-coverage');
const { chargeKey } = require('./amazon-transactions-parse');
// Pedidos coletados da Amazon no formato de compra do motor de conciliação. Só dado `confirmed` entra:
// data do cartão, escopo do pedido provado e total. Promoção e frete nunca são recalculados.

const MAX_INSTALLMENTS = 24;
const ANCHOR_DAYS = 5;

/** @param {any} order @returns {{total: number, entry: any} | null} */
function confirmedPayment(order) {
  const detail = order.detail;
  if (!detail || detail.scope !== 'order') return null;
  const total = detail.values?.find((/** @type {any} */ value) => value.label === 'total' && value.confidence === 'confirmed');
  if (!total || !(total.cents > 0)) return null;
  const entry = detail.installments?.state === 'explicit' ? detail.installments.entries.find((/** @type {any} */ item) =>
    item.confidence === 'confirmed' && item.count > 1 && item.count <= MAX_INSTALLMENTS && item.amountCents > 0) : null;
  return { total: total.cents, entry: entry ?? null };
}

/** Data confirmada: a do cartão da lista ou, sem ela, a do detalhe com escopo provado.
 * @param {any} order @returns {string | null} */
function confirmedDate(order) {
  if (order.date?.confidence === 'confirmed') return order.date.iso;
  const detail = order.detail;
  return detail?.scope === 'order' && detail.date?.confidence === 'confirmed' ? detail.date.iso : null;
}

/** @param {any[]} orders resultado da consulta da Amazon
 * @returns {Array<{id: string, date: string, titles: string[], payments: any[]}>} */
function purchasesFromOrders(orders) {
  const purchases = [];
  for (const order of orders) {
    const date = confirmedDate(order);
    const payment = date ? confirmedPayment(order) : null;
    if (!date || !payment) continue;
    const count = payment.entry?.count ?? 1;
    purchases.push({ id: order.id, date,
      titles: order.detail.products.filter((/** @type {any} */ item) => item.confidence === 'confirmed').map((/** @type {any} */ item) => item.title),
      payments: [{ index: 0, totalPaidCents: payment.total, installments: count,
        installmentCents: payment.entry?.amountCents ?? payment.total, orderDateFirst: true }] });
  }
  return purchases;
}

/** Títulos confirmados do cartão ou, sem eles, do detalhe provado.
 * @param {any} order @returns {string[]} */
function orderTitles(order) {
  if (order?.titles?.length) return order.titles;
  const products = order?.detail?.scope === 'order' ? order.detail.products ?? [] : [];
  return products.filter((/** @type {any} */ item) => item.confidence === 'confirmed').map((/** @type {any} */ item) => item.title);
}

/** ID sintético do pedido de reembolso: um por pedido de origem, com uma vaga por reembolso.
 * @param {string} orderId */
const refundId = orderId => `${orderId}#reembolso`;

/** Parcelamento confirmado do detalhe, quando a cobrança única corresponde a uma parcela. A cobrança igual ao
 * total do pedido não é dividida (o cartão pode ter cobrado tudo de uma vez).
 * @param {any} order @param {any} tx */
function installmentPayment(order, tx) {
  if (!order?.installmentHint || order.detail?.scope !== 'order') return null;
  const entry = order.detail.installments?.state === 'explicit'
    ? order.detail.installments.entries.find((item) => item.confidence === 'confirmed' && item.count > 1 && item.amountCents > 0)
    : null;
  if (!entry || Math.abs(tx.cents) !== entry.amountCents) return null;
  const total = order.detail.values?.find((value) => value.label === 'total' && value.confidence === 'confirmed' && value.cents > 0);
  return { index: 0, totalPaidCents: total?.cents ?? entry.amountCents * entry.count, installments: entry.count,
    installmentCents: entry.amountCents, orderDateFirst: true, date: tx.date, method: tx.method };
}

/** Cobranças em ordem cronológica crescente (data, valor, ordem de aparição): o índice numérico da vaga é a
 * posição nessa lista. Cobrança nova é mais recente e entra no fim, então os índices existentes não mudam.
 * @param {any[]} list @returns {any[]} */
const chronological = list => list.map((tx, order) => ({ tx, order }))
  .sort((a, b) => a.tx.date.localeCompare(b.tx.date) || Math.abs(a.tx.cents) - Math.abs(b.tx.cents) || a.order - b.order)
  .map(item => item.tx);

/** Cobrança mais antiga do pedido: a consulta ao Actual não pode começar na mais recente.
 * @param {any[]} list @returns {string} */
const earliestDate = list => list.reduce((min, tx) => (tx.date < min ? tx.date : min), list[0].date);

/** Compras a partir das cobranças e reembolsos da página "Seus pagamentos": cada cobrança é uma vaga do pedido;
 * o reembolso é uma compra própria ligada ao pedido de origem.
 * @param {any[]} orders cartões da lista (títulos e detalhe opcional)
 * @param {any[]} transactions saída de `parseTransactionsPage`
 * @returns {Array<{id: string, date: string, titles: string[], refund: boolean, originOrderId?: string, payments: any[]}>} */
function purchasesFromTransactions(orders, transactions) {
  const byId = new Map(orders.map(order => [order.id, order]));
  /** @type {Map<string, any[]>} */
  const charges = new Map();
  /** @type {Map<string, any[]>} */
  const refunds = new Map();
  for (const tx of transactions) {
    if (!tx?.orderId || !tx.date || !Number.isInteger(tx.cents) || tx.cents === 0) continue;
    const group = tx.refund ? refunds : charges;
    group.set(tx.orderId, [...(group.get(tx.orderId) ?? []), tx]);
  }
  const purchases = [];
  for (const [orderId, unsorted] of charges) {
    const list = chronological(unsorted);
    const order = byId.get(orderId);
    const split = list.length === 1 ? installmentPayment(order, list[0]) : null;
    purchases.push({ id: orderId, date: earliestDate(list), titles: orderTitles(order), refund: false,
      payments: split ? [split] : list.map((tx, index) => ({ index, totalPaidCents: Math.abs(tx.cents), installments: 1,
        installmentCents: Math.abs(tx.cents), orderDateFirst: true, date: tx.date, method: tx.method })) });
  }
  for (const [orderId, unsorted] of refunds) {
    const list = chronological(unsorted);
    purchases.push({ id: refundId(orderId), date: earliestDate(list), titles: orderTitles(byId.get(orderId)), refund: true,
      originOrderId: orderId,
      payments: list.map((tx, index) => ({ index, totalPaidCents: tx.cents, installments: 1, installmentCents: tx.cents,
        orderDateFirst: true, credit: true, refund: true, date: tx.date, method: tx.method })) });
  }
  return purchases;
}

/** Valor guardado corresponde à cobrança relida. @param {any} item @param {any} payment @returns {boolean} */
const sameAmount = (item, payment) => item.installments > 1
  ? item.installmentCents === payment.totalPaidCents
  : Math.abs(item.totalPaidCents) === payment.totalPaidCents || item.installmentCents === payment.totalPaidCents;

/** Reaproveita a compra guardada para as cobranças que não releram o detalhe: parcelas, título e data continuam
 * valendo. O cache antigo (`purchasesFromOrders`) não tem data no pagamento: nesse caso a data da compra identifica.
 * @param {any} purchase @param {any} stored @returns {any} */
function enrichFromKnown(purchase, stored) {
  if (!purchase || !stored) return purchase;
  /** @type {any[]} */
  const storedPayments = stored.payments ?? [];
  const used = new Set();
  const payments = purchase.payments.map((/** @type {any} */ payment) => {
    const at = storedPayments.findIndex((/** @type {any} */ item, index) => !used.has(index)
      && (item.date ?? stored.date) === payment.date && sameAmount(item, payment));
    if (at < 0) return payment;
    used.add(at);
    const match = storedPayments[at];
    return { ...payment, totalPaidCents: match.totalPaidCents ?? payment.totalPaidCents,
      installments: match.installments ?? payment.installments,
      installmentCents: match.installmentCents ?? payment.installmentCents,
      orderDateFirst: match.orderDateFirst ?? payment.orderDateFirst };
  });
  return { ...purchase, titles: purchase.titles.length ? purchase.titles : stored.titles ?? [], payments };
}

/** Título do reembolso: o da compra de reembolso guardada ou, sem ela, o do pedido de origem. A 2ª sincronização
 * não relê o detalhe, e o pedido só com reembolso não tem cobrança cujo título guardar.
 * @param {any} purchase @param {Map<string, any>} known */
function restoreRefundTitles(purchase, known) {
  if (purchase.titles.length) return purchase;
  const titles = known.get(purchase.id)?.purchase?.titles?.length ? known.get(purchase.id).purchase.titles
    : known.get(purchase.originOrderId)?.purchase?.titles ?? [];
  return { ...purchase, titles };
}

/** Pedido só é analisado quando o detalhe era necessário e foi lido; sem título ou com parcelamento, a falta de
 * detalhe mantém a cobrança elegível para as próximas rodadas. @param {any} order */
const requiresDetail = order => !order?.titles?.length || order.installmentHint === true;
/** @param {any} order */
const detailAnalyzed = order => Boolean(order?.detail) || !requiresDetail(order);

/** @param {string} a @param {string} b @returns {number} dias entre duas datas YYYY-MM-DD */
const daysApart = (a, b) => Math.abs(Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / DAY_MS;

/** A data de uma cobrança pode avançar na Amazon (a conciliação precisa da primeira vista, a do lançamento do
 * banco). Quando a página traz UMA cobrança de um valor e o registro guarda UMA outra data próxima do mesmo
 * pedido, valor e tipo, a cobrança volta à data guardada. Duas cobranças iguais na página nunca se confundem.
 * @param {any[]} transactions @param {Map<string, any>} known @returns {any[]} */
function anchorDates(transactions, known) {
  /** @type {Map<string, any[]>} */
  const groups = new Map();
  for (const tx of transactions) {
    const key = `${tx.orderId}|${tx.refund ? 1 : 0}|${Math.abs(tx.cents)}`;
    groups.set(key, [...(groups.get(key) ?? []), tx]);
  }
  return transactions.map(tx => {
    const same = groups.get(`${tx.orderId}|${tx.refund ? 1 : 0}|${Math.abs(tx.cents)}`) ?? [];
    if (same.length !== 1 || !tx.date) return tx;
    const stored = known.get(tx.refund ? refundId(tx.orderId) : tx.orderId)?.purchase;
    const matching = (stored?.payments ?? []).filter((/** @type {any} */ item) =>
      Boolean(item.refund) === Boolean(tx.refund) && sameAmount(item, { totalPaidCents: Math.abs(tx.cents) }));
    const date = matching.length === 1 ? (matching[0].date ?? stored.date) : null;
    return date && date !== tx.date && daysApart(date, tx.date) <= ANCHOR_DAYS ? { ...tx, date } : tx;
  });
}

/** Aplica a rodada de transações ao registro: guarda as chaves de cobrança por pedido (pedido + data + valor +
 * reembolso) só depois de analisar o detalhe necessário; compras fora da janela saem. Compra guardada que não voltou
 * nas transações desta rodada continua valendo pelo registro, sem regravar a análise.
 * @param {any[]} transactions @param {any[]} orders @param {Map<string, any>} known @param {number} now @param {any} coverage */
function settleTransactions(transactions, orders, known, now, coverage) {
  const start = windowStart(now);
  const pageRecent = transactions.filter(tx => tx.date !== null && tx.date >= start);
  const recent = anchorDates(pageRecent, known);
  const byId = new Map(orders.map(order => [order.id, order]));
  /** @type {Map<string, any[]>} */
  const charges = new Map();
  for (const tx of recent) charges.set(tx.orderId, [...(charges.get(tx.orderId) ?? []), tx]);
  /** @type {Map<string, any[]>} */
  const pageCharges = new Map();
  for (const tx of pageRecent) pageCharges.set(tx.orderId, [...(pageCharges.get(tx.orderId) ?? []), tx]);
  const purchases = purchasesFromTransactions(orders, recent).map(purchase => {
    if (purchase.originOrderId) return restoreRefundTitles(purchase, known);
    return byId.get(purchase.id)?.detail ? purchase : enrichFromKnown(purchase, known.get(purchase.id)?.purchase);
  });
  /** @type {any[]} */
  const upsert = [];
  for (const [id, list] of charges) {
    const order = byId.get(id);
    if (!detailAnalyzed(order)) continue;
    const row = known.get(id);
    const purchase = purchases.find(item => item.id === id) ?? null;
    upsert.push({ id, date: order?.date?.iso ?? list[0].date, analyzedAt: now, purchase: trimPurchase(purchase),
      charges: [...new Set([...(row?.charges ?? []), ...list.map(chargeKey), ...(pageCharges.get(id) ?? []).map(chargeKey)])] });
  }
  const analyzed = new Set(upsert.map(row => row.id));
  for (const purchase of purchases) {
    if (!purchase.refund || !detailAnalyzed(byId.get(purchase.originOrderId))) continue;
    upsert.push({ id: purchase.id, date: purchase.date, analyzedAt: now, purchase: trimPurchase(purchase), charges: [] });
  }
  const rebuilt = new Set(purchases.map(purchase => purchase.id));
  const carried = [...known.values()]
    .filter(row => row.purchase && !rebuilt.has(row.id) && !isExpired(row, now))
    .map(row => row.purchase);
  const remove = [...known.values()].filter(row => isExpired(row, now)).map(row => row.id);
  coverage.apply({ upsert, remove });
  const pending = [...charges.keys()].filter(id => !analyzed.has(id));
  return { purchases: [...purchases, ...carried], ineligibleIds: [], read: [], pending, analyzed: analyzed.size };
}

/** Código do requisito que descartou o pedido; null quando ele vira compra.
 * @param {any} order @returns {string | null} */
function discardReason(order) {
  const detail = order.detail;
  if (!detail) return 'sem_detalhe';
  if (detail.scope !== 'order') return 'escopo_nao_provado';
  const totals = (detail.values ?? []).filter((/** @type {any} */ value) => value.label === 'total');
  if (!totals.length) return 'total_ausente';
  if (!totals.some((/** @type {any} */ value) => value.confidence === 'confirmed' && value.cents > 0)) return 'total_candidato';
  if (confirmedDate(order)) return null;
  return order.date || detail.date ? 'data_candidata' : 'sem_data';
}

/** Motivo de descarte por ID de pedido; só pedidos descartados aparecem.
 * @param {any[]} orders @returns {Record<string, string>} */
function discardReasons(orders) {
  /** @type {Record<string, string>} */
  const reasons = {};
  for (const order of orders) {
    const reason = discardReason(order);
    if (reason) reasons[order.id] = reason;
  }
  return reasons;
}

/** Contagem por motivo, sem IDs, produtos, valores nem HTML: seguro para o log.
 * @param {Record<string, string>} reasons @returns {string} */
function discardSummary(reasons) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const reason of Object.values(reasons)) counts[reason] = (counts[reason] ?? 0) + 1;
  return Object.entries(counts).map(([reason, count]) => `${reason}=${count}`).join(', ');
}

/** @param {string | null} date @param {string} start */
const isBefore = (date, start) => date !== null && date.slice(0, 10) < start;

/** Linha fora da janela some só depois de 60 dias da análise: até lá ela impede reler o pedido sem data.
 * @param {any} row @param {number} now */
const isExpired = (row, now) => isBefore(row.date, windowStart(now)) && row.analyzedAt <= now - WINDOW_DAYS * DAY_MS;

/** Aplica o resultado da rodada ao registro: guarda os pedidos lidos agora, remove os fora da janela e devolve
 * compras, inelegíveis e contagens. Pedido não lido nesta rodada vale pelo que já estava guardado.
 * @param {any[]} orders @param {Map<string, any>} known @param {number} now @param {any} coverage */
function settle(orders, known, now, coverage) {
  const start = windowStart(now);
  const recent = orders.filter(order => inWindow(order, known, now));
  const outside = new Set(recent.filter(order => order.detail && isBefore(confirmedDate(order), start)).map(order => order.id));
  const read = recent.filter(order => order.detail && !outside.has(order.id));
  const upsert = recent.filter(order => order.detail).map(order => {
    const purchase = outside.has(order.id) ? null : trimPurchase(purchasesFromOrders([order])[0] ?? null);
    return { id: order.id, date: confirmedDate(order) ?? order.date?.iso ?? null, analyzedAt: now, purchase,
      charges: known.get(order.id)?.charges ?? [] };
  });
  const remove = [...known.values()].filter(row => isExpired(row, now)).map(row => row.id);
  coverage.apply({ upsert, remove });
  const stored = new Map([...known].filter(([id]) => !remove.includes(id)));
  for (const row of upsert) stored.set(row.id, row);
  const carried = recent.filter(order => !order.detail && stored.has(order.id));
  const pending = recent.filter(order => !order.detail && !stored.has(order.id));
  const purchases = [...purchasesFromOrders(read), ...carried.map(order => stored.get(order.id).purchase).filter(Boolean)];
  const kept = new Set(purchases.map(purchase => purchase.id));
  const ineligibleIds = [...read, ...carried].filter(order => !kept.has(order.id)).map(order => order.id)
    .concat([...outside]);
  return { purchases, ineligibleIds, read, pending, analyzed: recent.length - pending.length };
}

/** Serviço de compras da Amazon para o reconciliador. A coleta respeita os limites do coletor e nunca descarta o
 * cookie; qualquer falha da coleta (bloqueio ou erro transitório, na lista ou no detalhe) vira `stoppedBy`,
 * e o pipeline só encerra o dia nos bloqueios; falha transitória é tentada de novo. Pedido cujo detalhe foi lido mas não é
 * confirmado fica inelegível (a proposta pendente dele sai). Cobertura gradual: a cada rodada os detalhes vão para
 * pedidos ainda não analisados (depois os analisados há mais de 7 dias), e pedido já analisado continua valendo pelo
 * registro, sem novo GET; pedido sem detalhe e sem registro fica pendente e não muda nada.
 * @param {() => any} getManager @param {(line: string) => void} log
 * @param {{coverage: any, now?: () => number}} deps */
function createAmazonPurchaseService(getManager, log, { coverage, now = Date.now }) {
  return {
    status: () => getManager().status(),
    listPurchases: async () => {
      const at = now();
      const known = new Map(coverage.read().map((/** @type {any} */ row) => [row.id, row]));
      const knownCharges = new Set([...known.values()].flatMap((/** @type {any} */ row) => row.charges ?? []));
      const { orders, transactions, transactionsPage, coverage: report } = await getManager().query({
        keepSession: true, pick: createPicker(known, at), withTransactions: true, knownCharges });
      const recognized = transactionsPage?.recognized === true;
      let settled;
      if (recognized) {
        settled = settleTransactions(transactions ?? [], orders, known, at, coverage);
        if (settled.analyzed || settled.pending.length) {
          log(`[amazon] cobertura: analisados=${settled.analyzed} pendentes=${settled.pending.length}`);
        }
      } else {
        if (transactionsPage?.recognized === false) log('[amazon] transacoes: nao_reconhecida');
        settled = settle(orders, known, at, coverage);
        const summary = discardSummary(discardReasons([...settled.read, ...settled.pending]));
        if (summary) log(`[amazon] descartados: ${summary}`);
        if (settled.read.length + settled.analyzed + settled.pending.length) {
          log(`[amazon] cobertura: analisados=${settled.analyzed} pendentes=${settled.pending.length}`);
        }
      }
      const { purchases, ineligibleIds } = settled;
      const stoppedBy = report?.error ?? transactionsPage?.error
        ?? orders.find((/** @type {any} */ order) => order.detailError)?.detailError ?? undefined;
      return { purchases, ineligibleIds, stoppedBy };
    },
  };
}

module.exports = { purchasesFromOrders, purchasesFromTransactions, discardReasons, createAmazonPurchaseService };
