'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createMercadoLivre } = require('../integrations/mercado-livre');
const { operate } = require('../integrations/mercado-livre-store');
const { createProposalStore } = require('../integrations/mercado-livre-proposals');
const { createReconciler } = require('../integrations/mercado-livre-reconcile');

const BASE = 'https://dash.example/api/integrations/mercado-livre/callback';
const SINCE = '2026-09-01T00:00:00.000Z';
const NOW = Date.parse('2026-10-10T12:00:00.000Z');
const PURCHASE_DATE = '2026-10-03T21:15:00.000-03:00';
const COMPRA = '5000000001';

/** Pedido do ML: pagamentos internos de valor cheio, sem relação com a cobrança do cartão. */
function order(id, itemId, title, overrides = {}) {
  return { id, date_created: PURCHASE_DATE, status: 'paid', currency_id: 'BRL', total_amount: 100, buyer: { id: 123 },
    pack_id: 7000 + id, order_items: [{ quantity: 1, unit_price: 100, item: { id: itemId, title } }],
    payments: [{ id: 9000 + id, status: 'approved', currency_id: 'BRL', total_paid_amount: 100 }], ...overrides };
}

/** Cobrança do cartão no Mercado Pago, no formato lido da API. */
function charge(id, overrides = {}) {
  const { itemIds = ['MLB1', 'MLB2'], total = 27963, ...rest } = overrides;
  return { id, date_created: PURCHASE_DATE, status: 'approved', operation_type: 'regular_payment',
    payment_type_id: 'credit_card', currency_id: 'BRL', installments: 1, transaction_amount: 324.75,
    coupon_amount: 45.12, transaction_amount_refunded: 0,
    transaction_details: { total_paid_amount: total / 100, installment_amount: total / 100 },
    order: { type: 'mercadolibre', id: COMPRA }, external_reference: COMPRA,
    additional_info: { items: itemIds.map(item => ({ id: item })) }, ...rest };
}

const FIVE = [1, 2, 3, 4, 5].map(n => order(n, `MLB${n}`, `Produto ${n}`));

/** @param {{payments?: any[], orders?: any[], paymentsHandler?: (url: URL) => Response}} [options] */
function service({ payments = [], orders = [], paymentsHandler } = {}) {
  const urls = [];
  let state = { accessToken: 'access', refreshToken: 'refresh', expiresAt: Date.now() + 3600000 };
  const client = createMercadoLivre({ clientId: '123', clientSecret: 'secret', redirectUri: BASE,
    store: { read: () => state, write: value => { state = value; }, clear: () => { state = null; } },
    fetchImpl: async (url, options) => {
      const target = new URL(String(url));
      urls.push({ url: target, headers: options?.headers });
      if (target.pathname === '/users/me') return Response.json({ id: 123 });
      const offset = Number(target.searchParams.get('offset') ?? 0);
      if (target.hostname === 'api.mercadopago.com') {
        if (paymentsHandler) return paymentsHandler(target);
        return Response.json({ paging: { total: payments.length }, results: payments.slice(offset, offset + 50) });
      }
      return Response.json({ paging: { total: orders.length }, results: orders.slice(offset, offset + 50) });
    } });
  return { client, urls };
}

test('lê /v1/payments/search no Mercado Pago, paginado, do mesmo período, com o token da conexão', async () => {
  const many = Array.from({ length: 60 }, (_, index) => charge(1000 + index, { itemIds: [] }));
  const { client, urls } = service({ payments: many });
  await client.listPurchases({ since: SINCE });
  const searches = urls.filter(call => call.url.hostname === 'api.mercadopago.com');
  assert.equal(searches.length, 2);
  assert.equal(searches[0].url.pathname, '/v1/payments/search');
  assert.equal(searches[0].url.searchParams.get('range'), 'date_created');
  assert.equal(searches[0].url.searchParams.get('begin_date'), '2026-09-01T00:00:00.000-00:00');
  assert.equal(searches[0].url.searchParams.get('end_date'), 'NOW');
  assert.equal(searches[0].url.searchParams.get('sort'), 'date_created');
  assert.equal(searches[0].url.searchParams.get('criteria'), 'asc');
  assert.equal(searches[1].url.searchParams.get('offset'), '50');
  assert.equal(searches[0].headers.Authorization, 'Bearer access');
});

test('compra de 5 pedidos com cupom vira uma só compra pela cobrança do cartão, com os títulos dos itens', async () => {
  const itemIds = ['MLB1', 'MLB2', 'MLB3', 'MLB4', 'MLB5'];
  const { client } = service({ payments: [charge(111, { itemIds })], orders: FIVE });
  const { purchases, ineligibleIds } = await client.listPurchases({ since: SINCE });
  assert.equal(purchases.length, 1);
  assert.deepEqual(purchases[0], { id: 'mp111', date: PURCHASE_DATE,
    titles: ['Produto 1', 'Produto 2', 'Produto 3', 'Produto 4', 'Produto 5'],
    orderIds: ['1', '2', '3', '4', '5', COMPRA],
    payments: [{ index: 0, key: 'p111', id: '111', totalPaidCents: 27963, installments: 1, installmentCents: 27963,
      method: { kind: 'card' } }] });
  assert.deepEqual(ineligibleIds, ['1', '2', '3', '4', '5']);
});

test('movimento sem order (Pix, saldo, money_exchange) é ignorado', async () => {
  const pix = charge(1, { order: {}, payment_type_id: 'bank_transfer' });
  const exchange = charge(2, { order: {}, operation_type: 'money_exchange', payment_type_id: 'account_money' });
  const noOrderField = (() => { const { order: _order, ...rest } = charge(3); return rest; })();
  const { client } = service({ payments: [pix, exchange, noOrderField, charge(4)], orders: FIVE });
  const { purchases } = await client.listPurchases({ since: SINCE });
  assert.deepEqual(purchases.map(item => item.id), ['mp4']);
});

test('só cartão de crédito/débito e Pix de compra do ML, aprovados, em BRL e sem estorno total', async () => {
  const cases = [
    charge(10), charge(11, { payment_type_id: 'debit_card' }), charge(12, { payment_type_id: 'bank_transfer' }),
    charge(20, { status: 'pending' }), charge(21, { status: 'refunded' }), charge(22, { currency_id: 'USD' }),
    charge(23, { payment_type_id: 'account_money' }), charge(24, { payment_type_id: 'ticket' }),
    charge(25, { order: { type: 'mercadopago', id: '1' } }),
    charge(26, { transaction_amount_refunded: 324.75 }),
    charge(27, { transaction_amount_refunded: 10 }),
  ];
  const { client } = service({ payments: cases });
  const { purchases, ineligibleIds } = await client.listPurchases({ since: SINCE });
  assert.deepEqual(purchases.map(item => item.id), ['mp10', 'mp11', 'mp12', 'mp27']);
  assert.deepEqual(purchases.find(item => item.id === 'mp12').payments[0].method, { kind: 'pix' });
  assert.deepEqual(ineligibleIds, ['mp20', 'mp21', 'mp22', 'mp23', 'mp24', 'mp26']);
});

test('parcelado: guarda as parcelas e o valor da parcela', async () => {
  const raw = charge(30, { installments: 3, total: 30000 });
  raw.transaction_details.installment_amount = 100;
  const { client } = service({ payments: [raw], orders: FIVE });
  const [purchase] = (await client.listPurchases({ since: SINCE })).purchases;
  assert.equal(purchase.payments[0].installments, 3);
  assert.equal(purchase.payments[0].installmentCents, 10000);
  assert.equal(purchase.payments[0].totalPaidCents, 30000);
});

test('sem dados pessoais: a compra normalizada não carrega cartão, nome nem documento', async () => {
  const raw = charge(40, { card: { last_four_digits: '1234', cardholder: { name: 'Fulano', identification: { number: '1' } } },
    payer: { email: 'a@b.c', identification: { number: '2' } } });
  const { client } = service({ payments: [raw] });
  const text = JSON.stringify(await client.listPurchases({ since: SINCE }));
  for (const secret of ['1234', 'Fulano', 'a@b.c']) assert.ok(!text.includes(secret), secret);
});

test('limite de taxa no Mercado Pago mantém o lido e retoma do ponto guardado', async () => {
  const first = charge(50, { itemIds: [] });
  const { client } = service({ paymentsHandler: url => (url.searchParams.get('offset') === '0'
    ? Response.json({ paging: { total: 100 }, results: [first] }) : new Response('{}', { status: 429 })) });
  const result = await client.listPurchases({ since: SINCE });
  assert.deepEqual(result.purchases.map(item => item.id), ['mp50']);
  assert.equal(result.stoppedBy, 'MELI_RATE_LIMITED');
  assert.equal(result.resumeFrom, PURCHASE_DATE);
});

test('limite de taxa já na primeira página retoma do mesmo ponto', async () => {
  const { client } = service({ paymentsHandler: () => new Response('{}', { status: 429 }) });
  const result = await client.listPurchases({ since: SINCE });
  assert.deepEqual(result.purchases, []);
  assert.equal(result.resumeFrom, SINCE);
});

test('token sem acesso ao Mercado Pago vira MELI_ACCESS_DENIED e outros erros sobem com o código', async () => {
  const denied = service({ paymentsHandler: () => new Response('{"error":"forbidden"}', { status: 403 }) });
  await assert.rejects(denied.client.listPurchases({ since: SINCE }), { message: 'MELI_ACCESS_DENIED' });
  const broken = service({ paymentsHandler: () => Response.json({ results: 'x' }) });
  await assert.rejects(broken.client.listPurchases({ since: SINCE }), { message: 'MELI_UPSTREAM_INVALID' });
  const down = service({ paymentsHandler: () => new Response('{}', { status: 500 }) });
  await assert.rejects(down.client.listPurchases({ since: SINCE }), { message: 'MELI_UPSTREAM_ERROR' });
});

test('data inicial inválida é recusada antes de qualquer chamada', async () => {
  const { client, urls } = service();
  await assert.rejects(client.listPurchases({ since: 'ontem' }), { message: 'MELI_CONFIG_INVALID' });
  assert.equal(urls.length, 0);
});

test('pagamento sem o pedido lido usa o texto padrão e não quebra', async () => {
  const { client } = service({ payments: [charge(60, { itemIds: ['MLB99'] })], orders: [] });
  const [purchase] = (await client.listPurchases({ since: SINCE })).purchases;
  assert.deepEqual(purchase.titles, []);
});

/** Conciliação ponta a ponta com a fonte do Mercado Pago e um banco no formato atual.
 * @param {{payments: any[], orders?: any[], transactions: any[], seed?: (db: any) => void}} options */
function reconcile({ payments, orders = FIVE, transactions, seed }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meli-mp-'));
  operate(dir, true, 'MELI_STORAGE_ERROR', () => {});
  const proposals = createProposalStore(dir);
  proposals.pending();
  if (seed) operate(dir, false, 'MELI_STORAGE_ERROR', db => seed(db));
  const { client } = service({ payments, orders });
  const writes = [];
  const actual = { listDebits: async () => transactions,
    applyDescriptions: async items => { writes.push(items); return { applied: items.map(item => item.id), skipped: [], dryRun: false }; } };
  const reconciler = createReconciler({ getService: () => ({ ...client, status: () => ({ connected: true }) }),
    proposals, actual, now: () => NOW });
  return { reconciler, proposals, writes };
}
const debit = (id, date, cents) => ({ id, accountId: 'a1', accountName: 'Conta', date, amount: -cents, text: 'MERCADOLIVRE' });
const ITEMS = ['MLB1', 'MLB2', 'MLB3', 'MLB4', 'MLB5'];

test('compra de 5 pedidos com cupom gera uma proposta de 279,63 pré-selecionada com a descrição dos itens', async () => {
  const { reconciler } = reconcile({ payments: [charge(111, { itemIds: ITEMS })],
    transactions: [debit('t1', '2026-10-04', 27963)] });
  await reconciler.sync();
  const proposals = reconciler.list();
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0].orderId, 'mp111');
  assert.equal(proposals[0].description, 'Produto 1 +4');
  assert.equal(proposals[0].status, 'unico');
  assert.equal(proposals[0].slots[0].expectedCents, 27963);
  assert.deepEqual(proposals[0].slots[0].candidates.map(item => [item.transactionId, item.suggested]), [['t1', true]]);
});

test('compra simples 1x casa o valor pago no dia da compra a +5 dias', async () => {
  const { reconciler } = reconcile({ payments: [charge(112, { itemIds: ['MLB1'], total: 10000 })],
    transactions: [debit('ok', '2026-10-08', 10000), debit('cedo', '2026-10-02', 10000), debit('tarde', '2026-10-09', 10000)] });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.deepEqual(proposal.slots[0].candidates.map(item => item.transactionId), ['ok']);
});

test('parcelada 3x propõe uma parcela por mês', async () => {
  const raw = charge(113, { itemIds: ['MLB1'], installments: 3, total: 30000 });
  raw.transaction_details.installment_amount = 100;
  const part = number => ({ installment: { number, total: 3 } });
  const { reconciler } = reconcile({ payments: [raw], transactions: [
    { ...debit('p1', '2026-10-20', 10000), ...part(1) }, { ...debit('p2', '2026-11-20', 10000), ...part(2) },
    { ...debit('p3', '2026-12-20', 10000), ...part(3) }] });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.deepEqual(proposal.slots.map(slot => [slot.slot, slot.candidates.map(item => item.transactionId)]),
    [['p113.1', ['p1']], ['p113.2', ['p2']], ['p113.3', ['p3']]]);
});

test('débito de mesmo valor fora da janela não casa', async () => {
  const { reconciler } = reconcile({ payments: [charge(114, { itemIds: ITEMS })],
    transactions: [debit('antes', '2026-10-02', 27963), debit('depois', '2026-10-09', 27963)] });
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('estorno total remove a proposta pendente da cobrança', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meli-mp-'));
  operate(dir, true, 'MELI_STORAGE_ERROR', () => {});
  const proposals = createProposalStore(dir);
  const state = { payments: [charge(115, { itemIds: ITEMS })] };
  const { client } = service({ payments: state.payments, orders: FIVE });
  const service2 = { status: () => ({ connected: true }), listPurchases: query => client.listPurchases(query) };
  const actual = { listDebits: async () => [debit('t1', '2026-10-04', 27963)], applyDescriptions: async () => ({}) };
  const first = createReconciler({ getService: () => service2, proposals, actual, now: () => NOW });
  await first.sync();
  assert.equal(first.list().length, 1);
  const refunded = { ...charge(115, { itemIds: ITEMS }), transaction_amount_refunded: 324.75 };
  const { client: after } = service({ payments: [refunded], orders: FIVE });
  const second = createReconciler({ getService: () => ({ status: () => ({ connected: true }),
    listPurchases: query => after.listPurchases(query) }), proposals, actual, now: () => NOW });
  await second.sync();
  assert.deepEqual(second.list(), []);
});

/** Linha aplicada no formato atual do banco (uma conclusão antiga, por pedido do ML). */
function appliedRow(orderId, slot, txId, date, cents) {
  return db => db.prepare(`INSERT INTO meli_proposals(order_id, transaction_id, slot, state, suggested, order_title, description,
    order_date, expected_cents, tx_date, tx_amount_cents, tx_label, account_name, installments)
    VALUES (?, ?, ?, 'aplicada', 1, 't', 'd', '2026-10-03T21:15:00.000-03:00', ?, ?, ?, '', 'Conta', 1)`)
    .run(orderId, txId, slot, cents, date, cents);
}

test('conclusão antiga por pedido do ML bloqueia a cobrança correspondente (itens, data e valor)', async () => {
  const { reconciler } = reconcile({ payments: [charge(120, { itemIds: ITEMS })],
    transactions: [debit('novo', '2026-10-05', 27963)],
    seed: db => { appliedRow('3', 'p9003', 'antigo', '2026-10-04', 27963)(db); } });
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('conclusão antiga também bloqueia pelo order.id da compra', async () => {
  const { reconciler } = reconcile({ payments: [charge(121, { itemIds: ['MLB99'] })], orders: [],
    transactions: [debit('novo', '2026-10-05', 27963)],
    seed: db => { appliedRow(COMPRA, '0', 'antigo', '2026-10-04', 27963)(db); } });
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('conclusão antiga de outro valor, fora da janela ou de outro pedido não bloqueia', async () => {
  for (const [orderId, date, cents] of [['3', '2026-10-04', 10000], ['3', '2026-10-20', 27963], ['999', '2026-10-04', 27963]]) {
    const { reconciler } = reconcile({ payments: [charge(122, { itemIds: ITEMS })],
      transactions: [debit('novo', '2026-10-05', 27963)],
      seed: db => { appliedRow(orderId, '0', 'antigo', date, cents)(db); } });
    await reconciler.sync();
    assert.equal(reconciler.list().length, 1, `${orderId} ${date} ${cents}`);
  }
});

test('conclusão antiga parcelada bloqueia só a parcela do mês', async () => {
  const raw = charge(123, { itemIds: ['MLB1'], installments: 3, total: 30000 });
  raw.transaction_details.installment_amount = 100;
  const { reconciler } = reconcile({ payments: [raw], transactions: [
    { ...debit('p1', '2026-10-20', 10000), installment: { number: 1, total: 3 } },
    { ...debit('p2', '2026-11-20', 10000), installment: { number: 2, total: 3 } }],
  seed: db => { appliedRow('1', '0.1', 'antigo', '2026-10-20', 10000)(db); } });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.deepEqual(proposal.slots.map(slot => slot.slot), ['p123.2']);
});

test('proposta pendente antiga por pedido e por carrinho é descartada na sincronização', async () => {
  const { reconciler, proposals } = reconcile({ payments: [charge(124, { itemIds: ITEMS })],
    transactions: [debit('t1', '2026-10-04', 27963)],
    seed: db => {
      db.prepare(`INSERT INTO meli_proposals(order_id, transaction_id, slot, state, suggested, order_title, description,
        order_date, expected_cents, tx_date, tx_amount_cents, tx_label) VALUES ('1', 'tx', '0', 'pendente', 1, 't', 'd', 'x', 100,
        '2026-10-04', 100, '')`).run();
    } });
  await reconciler.sync();
  assert.deepEqual(proposals.pending().map(row => row.orderId), ['mp124']);
});

const TWO_MLB1 = [order(1, 'MLB1', 'Cabo'), order(2, 'MLB1', 'Cabo', { pack_id: null })];

test('duas compras do mesmo anúncio: o order.id do pagamento escolhe o pedido certo', async () => {
  const second = charge(222, { itemIds: ['MLB1'], order: { type: 'mercadolibre', id: '2' } });
  const { client } = service({ payments: [second], orders: TWO_MLB1 });
  const [purchase] = (await client.listPurchases({ since: SINCE })).purchases;
  assert.deepEqual(purchase.orderIds, ['2']);
  assert.deepEqual(purchase.titles, ['Cabo']);
});

test('order.id que referencia o pack liga todos os pedidos do pack', async () => {
  const packed = [order(1, 'MLB1', 'A', { pack_id: 777 }), order(2, 'MLB2', 'B', { pack_id: 777 })];
  const { client } = service({ payments: [charge(5, { itemIds: ['MLB1'], order: { type: 'mercadolibre', id: '777' } })],
    orders: packed });
  const [purchase] = (await client.listPurchases({ since: SINCE })).purchases;
  assert.deepEqual(purchase.orderIds, ['1', '2', '777']);
});

test('associação ambígua pelos itens não liga a nenhum pedido (sem conclusão legada)', async () => {
  const { client } = service({ payments: [charge(333, { itemIds: ['MLB1'] })], orders: TWO_MLB1 });
  const [purchase] = (await client.listPurchases({ since: SINCE })).purchases;
  assert.deepEqual(purchase.orderIds, [COMPRA]);
});

test('item único em um só pedido continua ligando pelo item', async () => {
  const { client } = service({ payments: [charge(4, { itemIds: ['MLB2'] })], orders: FIVE });
  const [purchase] = (await client.listPurchases({ since: SINCE })).purchases;
  assert.deepEqual(purchase.orderIds, ['2', COMPRA]);
  assert.deepEqual(purchase.titles, ['Produto 2']);
});

/** API que respeita o início do período de cada busca e para com 429 quando `failures` manda.
 * @param {{payments: any[], orders: any[], failures: {payments?: number, orders?: number}}} setup */
function dated({ payments, orders, failures }) {
  const calls = { payments: [], orders: [] };
  const left = { ...failures };
  const client = createMercadoLivre({ clientId: '123', clientSecret: 'secret', redirectUri: BASE,
    store: { read: () => ({ accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3600000 }), write: () => {}, clear: () => {} },
    fetchImpl: async url => {
      const target = new URL(String(url));
      if (target.pathname === '/users/me') return Response.json({ id: 123 });
      const kind = target.hostname === 'api.mercadopago.com' ? 'payments' : 'orders';
      const from = target.searchParams.get(kind === 'payments' ? 'begin_date' : 'order.date_created.from');
      calls[kind].push(from);
      if (left[kind] > 0 && target.searchParams.get('offset') !== '0') {
        left[kind] -= 1;
        return new Response('{}', { status: 429 });
      }
      const source = (kind === 'payments' ? payments : orders).filter(raw => Date.parse(raw.date_created) >= Date.parse(from));
      const offset = Number(target.searchParams.get('offset'));
      return Response.json({ paging: { total: source.length }, results: source.slice(offset, offset + 1) });
    } });
  return { client, calls };
}

const ORDER_AT = '2026-10-03T10:00:00.000Z';
const PAID_AT = '2026-10-03T10:01:00.000Z';
const LATER_AT = '2026-10-03T10:02:00.000Z';

test('retomar a busca de pagamentos não encurta a janela de pedidos: o pedido anterior ao pagamento continua lido', async () => {
  const payments = [charge(201, { date_created: PAID_AT, itemIds: ['MLB1'] }),
    charge(202, { date_created: LATER_AT, itemIds: ['MLB1'] })];
  const { client, calls } = dated({ payments, orders: [order(1, 'MLB1', 'Produto 1', { date_created: ORDER_AT })],
    failures: { payments: 1 } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meli-mp-'));
  operate(dir, true, 'MELI_STORAGE_ERROR', () => {});
  const proposals = createProposalStore(dir);
  const actual = { listDebits: async () => [], applyDescriptions: async () => ({}) };
  const reconciler = createReconciler({ getService: () => ({ ...client, status: () => ({ connected: true }) }),
    proposals, actual, now: () => NOW });
  const first = await reconciler.sync();
  assert.equal(first.stoppedBy, 'MELI_RATE_LIMITED');
  await reconciler.sync();
  assert.equal(calls.payments.at(-1), '2026-10-03T10:01:00.000-00:00', 'pagamentos retomam do último lido');
  assert.equal(calls.orders.at(-1), calls.orders[0], 'pedidos repetem a janela completa');
  const purchases = await client.listPurchases({ since: PAID_AT, ordersSince: calls.orders[0].replace('-00:00', 'Z') });
  assert.deepEqual(purchases.purchases.map(item => [item.id, item.titles, item.orderIds]),
    [['mp201', ['Produto 1'], ['1', COMPRA]], ['mp202', ['Produto 1'], ['1', COMPRA]]]);
});

test('listPurchases lê os pedidos a partir de ordersSince, independente de since', async () => {
  const { client, calls } = dated({ payments: [charge(203, { date_created: PAID_AT, itemIds: ['MLB1'] })],
    orders: [order(1, 'MLB1', 'Produto 1', { date_created: ORDER_AT })], failures: {} });
  const result = await client.listPurchases({ since: PAID_AT, ordersSince: SINCE });
  assert.equal(calls.orders[0], '2026-09-01T00:00:00.000-00:00');
  assert.deepEqual(result.purchases[0].titles, ['Produto 1']);
});

test('limite de taxa nos pedidos não move a janela de pedidos da próxima busca', async () => {
  const { client, calls } = dated({ payments: [charge(204, { date_created: PAID_AT, itemIds: ['MLB1'] })],
    orders: [order(1, 'MLB1', 'Produto 1', { date_created: ORDER_AT }), order(2, 'MLB2', 'Produto 2', { date_created: PAID_AT })],
    failures: { orders: 1 } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meli-mp-'));
  operate(dir, true, 'MELI_STORAGE_ERROR', () => {});
  const proposals = createProposalStore(dir);
  const reconciler = createReconciler({ getService: () => ({ ...client, status: () => ({ connected: true }) }),
    proposals, actual: { listDebits: async () => [], applyDescriptions: async () => ({}) }, now: () => NOW });
  assert.equal((await reconciler.sync()).stoppedBy, 'MELI_RATE_LIMITED');
  assert.equal((await reconciler.sync()).stoppedBy, null);
  assert.equal(calls.orders.at(-1), calls.orders[0]);
});

/** Mercado Livre com `count` pedidos em ordem de data (página de 50) e as cobranças dadas, filtradas por data.
 * @param {{count: number, payments: any[]}} setup */
function bigStore({ count, payments }) {
  const base = Date.parse('2026-10-03T00:00:00.000Z');
  const orders = Array.from({ length: count }, (_, index) => order(index + 1, `MLB${index + 1}`, `Produto ${index + 1}`,
    { date_created: new Date(base + index * 1000).toISOString() }));
  const offsets = [];
  const client = createMercadoLivre({ clientId: '123', clientSecret: 'secret', redirectUri: BASE,
    store: { read: () => ({ accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() + 3600000 }), write: () => {}, clear: () => {} },
    fetchImpl: async url => {
      const target = new URL(String(url));
      if (target.pathname === '/users/me') return Response.json({ id: 123 });
      const offset = Number(target.searchParams.get('offset'));
      if (target.hostname === 'api.mercadopago.com') {
        const from = Date.parse(target.searchParams.get('begin_date'));
        const source = payments.filter(raw => Date.parse(raw.date_created) >= from);
        return Response.json({ paging: { total: source.length }, results: source.slice(offset, offset + 50) });
      }
      offsets.push(offset);
      return Response.json({ paging: { total: orders.length }, results: orders.slice(offset, offset + 50) });
    } });
  return { client, offsets, lastDate: orders.at(-1).date_created };
}

test('com mais de mil pedidos, os syncs avançam a busca de pedidos e o pagamento do último pedido gera proposta', async () => {
  const afterAll = '2026-10-03T00:30:00.000Z';
  const payments = [charge(301, { date_created: afterAll, itemIds: ['MLB1001'], total: 11100 }),
    charge(302, { date_created: afterAll, itemIds: ['MLB1'], total: 22200 })];
  const { client, offsets } = bigStore({ count: 1001, payments });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meli-mp-'));
  operate(dir, true, 'MELI_STORAGE_ERROR', () => {});
  const proposals = createProposalStore(dir);
  const actual = { listDebits: async () => [debit('d1', '2026-10-04', 11100), debit('d2', '2026-10-04', 22200)],
    applyDescriptions: async () => ({}) };
  const reconciler = createReconciler({ getService: () => ({ ...client, status: () => ({ connected: true }) }),
    proposals, actual, now: () => NOW });
  const first = await reconciler.sync();
  assert.equal(first.stoppedBy, 'MELI_PAGE_LIMIT');
  assert.deepEqual(reconciler.list(), []);
  const second = await reconciler.sync();
  assert.equal(second.stoppedBy, null, 'o segundo sync alcança o fim dos pedidos');
  assert.ok(Math.max(...offsets) >= 1000, 'a busca de pedidos passou do milésimo');
  const found = new Map(reconciler.list().map(item => [item.orderId, item.description]));
  assert.equal(found.get('mp301'), 'Produto 1001');
  assert.equal(found.get('mp302'), 'Produto 1', 'pedido já lido continua associado');
  assert.equal(proposals.readCursor().ordersCursor, undefined, 'ciclo completo descarta o índice de pedidos');
});

test('compra parcelada aberta antiga não prende a busca de pagamentos na primeira página', async () => {
  const oldDate = '2026-08-15T12:00:00.000Z';
  const base = Date.parse('2026-08-15T12:00:01.000Z');
  const old = charge(900, { date_created: oldDate, itemIds: ['MLB1'], installments: 4, total: 40000 });
  old.transaction_details.installment_amount = 100;
  const fillers = Array.from({ length: 999 }, (_, index) =>
    charge(2000 + index, { date_created: new Date(base + index * 1000).toISOString(), itemIds: ['MLB9'], status: 'pending' }));
  const fresh = charge(1001, { date_created: '2026-10-08T12:00:00.000Z', itemIds: ['MLB1'], total: 11100 });
  fresh.transaction_details.installment_amount = 111;
  const payments = [old, ...fillers, fresh];
  const orders = [order(1, 'MLB1', 'Produto 1')];
  const token = { accessToken: 'access', refreshToken: 'refresh', expiresAt: Date.now() + 3600000 };
  const client = createMercadoLivre({ clientId: '123', clientSecret: 'secret', redirectUri: BASE,
    store: { read: () => token, write: () => {}, clear: () => {} },
    fetchImpl: async url => {
      const target = new URL(String(url));
      if (target.pathname === '/users/me') return Response.json({ id: 123 });
      const offset = Number(target.searchParams.get('offset') ?? 0);
      if (target.hostname === 'api.mercadopago.com') {
        const from = Date.parse(target.searchParams.get('begin_date'));
        const source = payments.filter(raw => Date.parse(raw.date_created) >= from);
        return Response.json({ paging: { total: source.length }, results: source.slice(offset, offset + 50) });
      }
      const from = Date.parse(target.searchParams.get('order.date_created.from'));
      const source = orders.filter(raw => Date.parse(raw.date_created) >= from);
      return Response.json({ paging: { total: source.length }, results: source.slice(offset, offset + 50) });
    } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meli-mp-'));
  operate(dir, true, 'MELI_STORAGE_ERROR', () => {});
  const proposals = createProposalStore(dir);
  proposals.writeOpenInstallments([{ id: 'mp900', date: oldDate, untilMonth: '2026-11' }]);
  const actual = { listDebits: async () => [debit('d1', '2026-10-09', 11100)],
    applyDescriptions: async () => ({}) };
  const reconciler = createReconciler({ getService: () => ({ ...client, status: () => ({ connected: true }) }),
    proposals, actual, now: () => NOW });
  const first = await reconciler.sync();
  assert.equal(first.stoppedBy, 'MELI_PAGE_LIMIT');
  const second = await reconciler.sync();
  assert.equal(second.stoppedBy, null, 'a retomada avança além da primeira página');
  const proposal = reconciler.list().find(item => item.orderId === 'mp1001');
  assert.ok(proposal, 'a compra nova além da primeira página foi analisada');
  assert.equal(proposal.status, 'unico');
});

test('limite de taxa com compra aberta retoma do ponto guardado sem voltar ao piso', async () => {
  const oldDate = '2026-08-15T12:00:00.000Z';
  const base = Date.parse('2026-08-15T12:00:01.000Z');
  const old = charge(901, { date_created: oldDate, itemIds: ['MLB1'], installments: 4, total: 40000 });
  old.transaction_details.installment_amount = 100;
  const fillers = Array.from({ length: 600 }, (_, index) =>
    charge(3000 + index, { date_created: new Date(base + index * 1000).toISOString(), itemIds: ['MLB9'], status: 'pending' }));
  const fresh = charge(1002, { date_created: '2026-10-08T12:00:00.000Z', itemIds: ['MLB1'], total: 22200 });
  fresh.transaction_details.installment_amount = 222;
  const payments = [old, ...fillers, fresh];
  const begins = [];
  const { client } = service({ payments, orders: [order(1, 'MLB1', 'Produto 1')], paymentsHandler: url => {
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const from = Date.parse(url.searchParams.get('begin_date'));
    if (offset === 0) begins.push(url.searchParams.get('begin_date'));
    if (offset > 0 && from <= Date.parse(oldDate)) return new Response('{}', { status: 429 });
    const source = payments.filter(raw => Date.parse(raw.date_created) >= from);
    return Response.json({ paging: { total: source.length }, results: source.slice(offset, offset + 50) });
  } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meli-mp-'));
  operate(dir, true, 'MELI_STORAGE_ERROR', () => {});
  const proposals = createProposalStore(dir);
  proposals.writeOpenInstallments([{ id: 'mp901', date: oldDate, untilMonth: '2026-11' }]);
  const actual = { listDebits: async () => [debit('d1', '2026-10-09', 22200)],
    applyDescriptions: async () => ({}) };
  const reconciler = createReconciler({ getService: () => ({ ...client, status: () => ({ connected: true }) }),
    proposals, actual, now: () => NOW });
  const first = await reconciler.sync();
  assert.equal(first.stoppedBy, 'MELI_RATE_LIMITED');
  const second = await reconciler.sync();
  assert.equal(second.stoppedBy, null);
  assert.ok(Date.parse(begins[1]) > Date.parse(oldDate), 'a retomada parte do último pagamento lido');
  assert.ok(reconciler.list().some(item => item.orderId === 'mp1002'));
});
