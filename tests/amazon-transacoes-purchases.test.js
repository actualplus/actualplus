'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { purchasesFromTransactions, createAmazonPurchaseService } = require('../integrations/amazon-purchases');
const { memoryCoverage } = require('./_amazon-coverage-memory');

const NOW = Date.parse('2026-11-12T12:00:00Z');
const ID = '702-0000000-0000001';
const ID2 = '702-0000000-0000002';

const card = (id, titles, extra = {}) => ({ id, date: { iso: '2026-11-03', source: 'x', confidence: 'confirmed' },
  titles, installmentHint: false, detail: null, detailError: null, ...extra });
const tx = (over = {}) => ({ date: '2026-11-03', section: 'Concluído', method: { kind: 'pix' },
  cents: -5000, refund: false, orderId: ID, merchant: 'AmazonBRRetail', ...over });
const detail = titles => ({ scope: 'order', products: titles.map(title => ({ title, confidence: 'confirmed' })),
  values: [{ label: 'total', cents: 5000, confidence: 'confirmed' }], installments: { state: 'not_stated', entries: [] }, date: null });

test('duas cobranças do mesmo pedido viram duas vagas, cada uma com data e meio', () => {
  const [purchase] = purchasesFromTransactions([card(ID, ['Copo térmico'])],
    [tx({ cents: -5000, date: '2026-11-03', method: { kind: 'card', brand: 'Visa', last4: '1234' } }),
      tx({ cents: -990, date: '2026-11-04', method: { kind: 'pix' } })]);
  assert.equal(purchase.id, ID);
  assert.equal(purchase.date, '2026-11-03');
  assert.deepEqual(purchase.titles, ['Copo térmico']);
  assert.deepEqual(purchase.payments.map(item => [item.index, item.totalPaidCents, item.date, item.method]),
    [[0, 5000, '2026-11-03', { kind: 'card', brand: 'Visa', last4: '1234' }],
      [1, 990, '2026-11-04', { kind: 'pix' }]]);
});

test('vagas numéricas seguem a ordem cronológica, não a da página (mais nova primeiro)', () => {
  const older = tx({ cents: -5000, date: '2026-11-03' });
  const newer = tx({ cents: -990, date: '2026-11-10' });
  const [fromPage] = purchasesFromTransactions([card(ID, ['Copo'])], [newer, older]);
  const [chronological] = purchasesFromTransactions([card(ID, ['Copo'])], [older, newer]);
  const byDate = purchase => purchase.payments.map(item => [item.index, item.date]);
  assert.deepEqual(byDate(fromPage), [[0, '2026-11-03'], [1, '2026-11-10']]);
  assert.deepEqual(byDate(chronological), byDate(fromPage));
});

test('cobrança nova, mais recente, entra no fim e não muda os índices existentes', () => {
  const older = tx({ cents: -5000, date: '2026-11-03' });
  const newer = tx({ cents: -990, date: '2026-11-10' });
  const newest = tx({ cents: -300, date: '2026-11-11' });
  const [before] = purchasesFromTransactions([card(ID, ['Copo'])], [newer, older]);
  const [after] = purchasesFromTransactions([card(ID, ['Copo'])], [newest, newer, older]);
  assert.deepEqual(after.payments.map(item => item.index), [0, 1, 2]);
  assert.deepEqual(after.payments.slice(0, 2).map(item => [item.index, item.totalPaidCents]),
    before.payments.map(item => [item.index, item.totalPaidCents]));
});

test('mesma data: desempate pelo valor e, se iguais, pela ordem de aparição; cobranças idênticas têm índices distintos', () => {
  const [purchase] = purchasesFromTransactions([card(ID, ['Copo'])], [
    tx({ cents: -9000, date: '2026-11-03' }), tx({ cents: -5000, date: '2026-11-03', method: { kind: 'pix' } }),
    tx({ cents: -5000, date: '2026-11-03', method: { kind: 'card', last4: '1234' } })]);
  assert.deepEqual(purchase.payments.map(item => [item.index, item.totalPaidCents, item.method.kind]),
    [[0, 5000, 'pix'], [1, 5000, 'card'], [2, 9000, 'pix']]);
});

test('data da compra é a da cobrança mais antiga, mesmo com a lista mais nova primeiro', () => {
  const [purchase] = purchasesFromTransactions([card(ID, ['Copo'])],
    [tx({ date: '2026-11-10' }), tx({ date: '2026-11-03' })]);
  assert.equal(purchase.date, '2026-11-03');
});

test('reembolso vira compra própria ligada ao pedido, com valor positivo e crédito', () => {
  const [refund] = purchasesFromTransactions([card(ID, ['Copo térmico'])],
    [tx({ cents: 4499, refund: true, date: '2026-11-05', method: { kind: 'pix' } })]);
  assert.equal(refund.id, `${ID}#reembolso`);
  assert.equal(refund.originOrderId, ID);
  assert.equal(refund.refund, true);
  assert.equal(refund.date, '2026-11-05');
  assert.deepEqual(refund.payments.map(item => [item.totalPaidCents, item.credit, item.refund, item.date]),
    [[4499, true, true, '2026-11-05']]);
});

test('dois reembolsos iguais no mesmo dia viram duas vagas distintas do mesmo pedido de reembolso', () => {
  const refund = tx({ cents: 4499, refund: true, date: '2026-11-05' });
  const [purchase] = purchasesFromTransactions([card(ID, ['Copo'])], [refund, { ...refund }]);
  assert.equal(purchase.id, `${ID}#reembolso`);
  assert.deepEqual(purchase.payments.map(item => [item.index, item.totalPaidCents, item.credit]), [[0, 4499, true], [1, 4499, true]]);
});

test('cobrança e reembolso do mesmo pedido não se misturam', () => {
  const purchases = purchasesFromTransactions([card(ID, ['Copo'])],
    [tx({ cents: -5000 }), tx({ cents: 4499, refund: true, date: '2026-11-05' })]);
  assert.deepEqual(purchases.map(item => [item.refund, item.payments.length]), [[false, 1], [true, 1]]);
});

test('título ausente no cartão usa o produto confirmado do detalhe; sem nenhum, fica vazio para o fallback', () => {
  const [comDetalhe] = purchasesFromTransactions([card(ID, [], { detail: detail(['Tênis de corrida']) })], [tx()]);
  assert.deepEqual(comDetalhe.titles, ['Tênis de corrida']);
  const [semNada] = purchasesFromTransactions([card(ID, [])], [tx()]);
  assert.deepEqual(semNada.titles, []);
  const [semCartao] = purchasesFromTransactions([], [tx()]);
  assert.deepEqual(semCartao.titles, []);
});

test('cobrança sem data ou com valor zero não vira compra', () => {
  assert.deepEqual(purchasesFromTransactions([card(ID, ['Copo'])], [tx({ date: null }), tx({ cents: 0 })]), []);
});

test('parcelamento indicado no cartão divide a cobrança única em parcelas', () => {
  const order = card(ID, ['Tênis de corrida'], { installmentHint: true, detail: {
    scope: 'order', products: [{ title: 'Tênis de corrida', confidence: 'confirmed' }],
    values: [{ label: 'total', cents: 15990, confidence: 'confirmed' }],
    installments: { state: 'explicit', entries: [{ count: 3, amountCents: 5330, confidence: 'confirmed' }] }, date: null } });
  const [purchase] = purchasesFromTransactions([order], [tx({ cents: -5330, date: '2026-11-03' })]);
  assert.deepEqual(purchase.payments.map(item => [item.installments, item.installmentCents, item.totalPaidCents, item.date]),
    [[3, 5330, 15990, '2026-11-03']]);
});

test('cobrança igual ao total do pedido não é dividida em parcelas futuras', () => {
  const order = card(ID, ['Tênis de corrida'], { installmentHint: true, detail: {
    scope: 'order', products: [], values: [{ label: 'total', cents: 15990, confidence: 'confirmed' }],
    installments: { state: 'explicit', entries: [{ count: 3, amountCents: 5330, confidence: 'confirmed' }] }, date: null } });
  const [purchase] = purchasesFromTransactions([order], [tx({ cents: -15990, date: '2026-11-03' })]);
  assert.deepEqual(purchase.payments.map(item => [item.installments, item.totalPaidCents]), [[1, 15990]]);
});

test('serviço: transações reconhecidas geram compras e registram as chaves das cobranças', async () => {
  const state = { queries: [] };
  const store = memoryCoverage();
  const manager = {
    status: () => ({ connected: true }),
    query: async opts => {
      state.queries.push(opts);
      return { orders: [card(ID, ['Copo'])], transactions: [tx({ cents: -5000 }), tx({ cents: -990, date: '2026-11-04' })],
        transactionsPage: { recognized: true, pagesRead: 1, stopReason: 'no_next_page' }, coverage: {} };
    },
  };
  const service = createAmazonPurchaseService(() => manager, () => {}, { coverage: store, now: () => NOW });
  const first = await service.listPurchases();
  assert.deepEqual(first.purchases.map(item => item.id), [ID]);
  assert.equal(first.purchases[0].payments.length, 2);
  assert.equal(store.rows.get(ID).charges.length, 2);
  const [knownFirst] = state.queries;
  assert.equal(knownFirst.withTransactions, true);
  assert.equal(knownFirst.knownCharges.size, 0);

  const second = await service.listPurchases();
  assert.deepEqual(second.purchases.map(item => item.id), [ID]);
  assert.deepEqual([...state.queries[1].knownCharges].sort(),
    [`${ID}|2026-11-03|-5000|0`, `${ID}|2026-11-04|-990|0`].sort());
});

test('serviço: reembolso aparece como proposta própria e a cobrança antiga continua', async () => {
  const manager = { status: () => ({ connected: true }), query: async () => ({
    orders: [card(ID, ['Copo térmico'])],
    transactions: [tx({ cents: -5000 }), tx({ cents: 4499, refund: true, date: '2026-11-05', method: { kind: 'pix' } })],
    transactionsPage: { recognized: true, pagesRead: 1, stopReason: 'no_next_page' }, coverage: {},
  }) };
  const { purchases } = await createAmazonPurchaseService(() => manager, () => {}, { coverage: memoryCoverage(), now: () => NOW }).listPurchases();
  assert.deepEqual(purchases.map(item => [item.id, item.refund]), [[ID, false], [`${ID}#reembolso`, true]]);
});

test('serviço: título do reembolso sobrevive à segunda sincronização sem reler o detalhe', async () => {
  const store = memoryCoverage();
  const state = { orders: [card(ID, [], { detail: detail(['Copo térmico']) })] };
  const manager = { status: () => ({ connected: true }), query: async () => ({
    orders: state.orders,
    transactions: [tx({ cents: -5000 }), tx({ cents: 4499, refund: true, date: '2026-11-05', method: { kind: 'pix' } })],
    transactionsPage: { recognized: true, pagesRead: 1, stopReason: 'no_next_page' }, coverage: {},
  }) };
  const service = createAmazonPurchaseService(() => manager, () => {}, { coverage: store, now: () => NOW });
  const first = await service.listPurchases();
  assert.deepEqual(first.purchases.find(item => item.refund).titles, ['Copo térmico']);
  state.orders = [card(ID, [])];
  const second = await service.listPurchases();
  assert.deepEqual(second.purchases.find(item => item.refund).titles, ['Copo térmico']);
});

test('serviço: reembolso cujo título só vem do detalhe mantém o título na 2ª sincronização, sem cobrança no pedido', async () => {
  const store = memoryCoverage();
  const state = { orders: [card(ID, [], { detail: detail(['Copo térmico']) })], reads: [] };
  const manager = { status: () => ({ connected: true }), query: async opts => {
    state.reads.push(opts.knownCharges.size);
    return { orders: state.orders, transactions: [tx({ cents: 4499, refund: true, date: '2026-11-05' })],
      transactionsPage: { recognized: true, pagesRead: 1, stopReason: 'no_next_page' }, coverage: {} };
  } };
  const service = createAmazonPurchaseService(() => manager, () => {}, { coverage: store, now: () => NOW });
  assert.deepEqual((await service.listPurchases()).purchases[0].titles, ['Copo térmico']);
  state.orders = [card(ID, [])];
  const second = (await service.listPurchases()).purchases;
  assert.equal(state.reads[1], 1);
  assert.deepEqual(second.map(item => [item.id, item.titles]), [[`${ID}#reembolso`, ['Copo térmico']]]);
});

test('serviço: página de transações não reconhecida usa o fluxo antigo e registra só o código', async () => {
  const lines = [];
  const manager = { status: () => ({ connected: true }), query: async () => ({
    orders: [card(ID2, [], { detail: { ...detail(['Molho']), date: { iso: '2026-11-03', confidence: 'confirmed' } } })],
    transactions: [], transactionsPage: { recognized: false, pagesRead: 0, stopReason: 'unrecognized' }, coverage: {},
  }) };
  const { purchases } = await createAmazonPurchaseService(() => manager, line => lines.push(line), { coverage: memoryCoverage(), now: () => NOW }).listPurchases();
  assert.deepEqual(purchases.map(item => item.id), [ID2]);
  assert.match(lines.join('\n'), /\[amazon\] transacoes: nao_reconhecida/);
  assert.doesNotMatch(lines.join('\n'), new RegExp(ID2));
});

test('serviço: cobrança já registrada reaproveita parcelas e título do detalhe salvo', async () => {
  const store = memoryCoverage();
  const state = { detail: {
    scope: 'order', products: [{ title: 'Tênis de corrida', confidence: 'confirmed' }],
    values: [{ label: 'total', cents: 15990, confidence: 'confirmed' }],
    installments: { state: 'explicit', entries: [{ count: 3, amountCents: 5330, confidence: 'confirmed' }] }, date: null } };
  const manager = { status: () => ({ connected: true }), query: async () => ({
    orders: [card(ID, [], { installmentHint: true, detail: state.detail })],
    transactions: [tx({ cents: -5330 })],
    transactionsPage: { recognized: true, pagesRead: 1, stopReason: 'no_next_page' }, coverage: {},
  }) };
  const service = createAmazonPurchaseService(() => manager, () => {}, { coverage: store, now: () => NOW });
  const first = await service.listPurchases();
  assert.deepEqual(first.purchases[0].payments.map(item => [item.installments, item.installmentCents, item.totalPaidCents]),
    [[3, 5330, 15990]]);
  state.detail = null;
  const second = await service.listPurchases();
  assert.deepEqual(second.purchases[0].titles, ['Tênis de corrida']);
  assert.deepEqual(second.purchases[0].payments.map(item => [item.installments, item.installmentCents, item.totalPaidCents]),
    [[3, 5330, 15990]]);
  assert.deepEqual(store.rows.get(ID).purchase.payments.map(item => [item.installments, item.installmentCents]),
    [[3, 5330]]);
});

test('serviço: cobrança sem detalhe lido continua elegível na rodada seguinte', async () => {
  const ids = ['702-0000000-0000011', '702-0000000-0000012', '702-0000000-0000013', '702-0000000-0000014', '702-0000000-0000015'];
  const transactions = ids.map((id, index) => tx({ orderId: id, cents: -(index + 1) * 1000 }));
  const read = ids.map((id, index) => card(id, [], { detail: index < 3 ? detail([`Item ${index}`]) : null,
    ...(index === 4 ? { detailError: 'AMAZON_HTTP_500' } : {}) }));
  const state = { orders: read };
  const store = memoryCoverage();
  const queries = [];
  const manager = { status: () => ({ connected: true }), query: async opts => {
    queries.push(opts);
    return { orders: state.orders, transactions, transactionsPage: { recognized: true, pagesRead: 1, stopReason: 'no_next_page' }, coverage: {} };
  } };
  const service = createAmazonPurchaseService(() => manager, () => {}, { coverage: store, now: () => NOW });
  const first = await service.listPurchases();
  assert.deepEqual(first.purchases.map(item => item.id).sort(), [...ids].sort());
  for (const id of ids.slice(0, 3)) assert.equal(store.rows.get(id)?.charges.length, 1);
  assert.equal(store.rows.get(ids[3]), undefined);
  assert.equal(store.rows.get(ids[4]), undefined);

  await service.listPurchases();
  const known = queries[1].knownCharges;
  for (const key of transactions.slice(0, 3).map(item => `${item.orderId}|${item.date}|${item.cents}|0`)) assert.ok(known.has(key));
  for (const key of transactions.slice(3).map(item => `${item.orderId}|${item.date}|${item.cents}|0`)) assert.ok(!known.has(key));
});

test('serviço: cobrança fora da janela é descartada', async () => {
  const manager = { status: () => ({ connected: true }), query: async () => ({
    orders: [card(ID, ['Copo'])], transactions: [tx({ date: '2026-08-01' }), tx({ date: '2026-11-03' })],
    transactionsPage: { recognized: true, pagesRead: 1, stopReason: 'no_next_page' }, coverage: {},
  }) };
  const { purchases } = await createAmazonPurchaseService(() => manager, () => {}, { coverage: memoryCoverage(), now: () => NOW }).listPurchases();
  assert.deepEqual(purchases.map(item => item.payments.map(payment => payment.date)), [['2026-11-03']]);
});

const installmentDetail = () => ({ scope: 'order',
  products: [{ title: 'Tênis de corrida', confidence: 'confirmed' }],
  values: [{ label: 'total', cents: 15990, confidence: 'confirmed' }],
  installments: { state: 'explicit', entries: [{ count: 3, amountCents: 5330, confidence: 'confirmed' }] }, date: null });

test('serviço: compra analisada que não volta nas transações continua na lista, sem regravar a análise', async () => {
  const store = memoryCoverage();
  const state = { transactions: [tx({ cents: -5330 })] };
  const manager = { status: () => ({ connected: true }), query: async () => ({
    orders: [card(ID, ['Tênis de corrida'], { installmentHint: true, detail: installmentDetail() })],
    transactions: state.transactions, transactionsPage: { recognized: true, pagesRead: 1, stopReason: 'no_next_page' }, coverage: {},
  }) };
  const service = createAmazonPurchaseService(() => manager, () => {}, { coverage: store, now: () => NOW });
  const first = await service.listPurchases();
  assert.deepEqual(first.purchases.map(item => item.payments.map(payment => payment.installments)), [[3]]);
  assert.equal(store.rows.get(ID).analyzedAt, NOW);

  state.transactions = [];
  const second = await service.listPurchases();
  assert.deepEqual(second.purchases.map(item => item.id), [ID]);
  assert.deepEqual(second.purchases[0].payments.map(payment => [payment.installments, payment.installmentCents]), [[3, 5330]]);
  assert.equal(store.rows.get(ID).analyzedAt, NOW);
});

test('serviço: compra expirada fora das transações não volta e sai do registro', async () => {
  const store = memoryCoverage();
  let at = NOW;
  const state = { transactions: [tx({ cents: -5000 })] };
  const manager = { status: () => ({ connected: true }), query: async () => ({
    orders: [card(ID, ['Copo'])], transactions: state.transactions,
    transactionsPage: { recognized: true, pagesRead: 1, stopReason: 'no_next_page' }, coverage: {},
  }) };
  const service = createAmazonPurchaseService(() => manager, () => {}, { coverage: store, now: () => at });
  await service.listPurchases();
  assert.ok(store.rows.has(ID));

  at = Date.parse('2027-01-15T12:00:00Z');
  state.transactions = [];
  const { purchases } = await service.listPurchases();
  assert.deepEqual(purchases, []);
  assert.equal(store.rows.has(ID), false);
});

test('serviço: compra reconstruída na rodada não aparece duplicada', async () => {
  const store = memoryCoverage();
  const manager = { status: () => ({ connected: true }), query: async () => ({
    orders: [card(ID, ['Copo'])], transactions: [tx({ cents: -5000 })],
    transactionsPage: { recognized: true, pagesRead: 1, stopReason: 'no_next_page' }, coverage: {},
  }) };
  const service = createAmazonPurchaseService(() => manager, () => {}, { coverage: store, now: () => NOW });
  await service.listPurchases();
  const { purchases } = await service.listPurchases();
  assert.deepEqual(purchases.map(item => item.id), [ID]);
});

test('serviço: falha na 2ª página de transações mantém as compras guardadas', async () => {
  const store = memoryCoverage();
  const state = { transactions: [tx({ cents: -5000 })], page: { recognized: true, pagesRead: 1, stopReason: 'no_next_page' } };
  const manager = { status: () => ({ connected: true }), query: async () => ({
    orders: [card(ID, ['Copo']), card(ID2, ['Molho'])], transactions: state.transactions,
    transactionsPage: state.page, coverage: {},
  }) };
  const service = createAmazonPurchaseService(() => manager, () => {}, { coverage: store, now: () => NOW });
  await service.listPurchases();

  state.transactions = [tx({ orderId: ID2, cents: -990, date: '2026-11-10' })];
  state.page = { recognized: true, pagesRead: 2, stopReason: 'error', error: 'AMAZON_HTTP_500' };
  const second = await service.listPurchases();
  assert.deepEqual(second.purchases.map(item => item.id).sort(), [ID, ID2].sort());
  assert.equal(second.stoppedBy, 'AMAZON_HTTP_500');
});
