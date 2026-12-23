'use strict';
require('./_setup');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAmazonPurchaseService } = require('../integrations/amazon-purchases');
const { memoryCoverage } = require('./_amazon-coverage-memory');
const { createCoverageStore } = require('../integrations/amazon-coverage');

const DAY = 86400000;
const NOW = Date.parse('2026-11-11T12:00:00Z');
const isoDaysAgo = days => new Date(NOW - days * DAY).toISOString().slice(0, 10);
const detailFor = (id, daysAgo = null) => ({ scope: 'order', values: [{ label: 'total', cents: 1000, confidence: 'confirmed' }],
  products: [{ title: `Produto ${id}`, confidence: 'confirmed' }], installments: { state: 'not_stated', entries: [] },
  date: daysAgo === null ? null : { iso: isoDaysAgo(daysAgo), source: 'x', confidence: 'confirmed' } });
const card = (id, daysAgo) => ({ id, date: { iso: isoDaysAgo(daysAgo), source: 'x', confidence: 'confirmed' } });

const memoryStore = memoryCoverage;

/** Manager falso: a lista tem `cards`; os detalhes lidos seguem `pick` e o limite de 3, como em amazon.js. */
function fakeManager(cards, { block = null, detailAge = {} } = {}) {
  const calls = { details: [], manual: 0 };
  return { calls, query: async ({ pick } = /** @type {any} */ ({})) => {
    const orders = cards.map(item => ({ ...item, detail: null, detailError: null }));
    const chosen = (pick ? pick(orders) : orders).slice(0, 3);
    let blocked = null;
    for (const order of chosen) {
      if (blocked) break;
      if (block === order.id) { order.detailError = 'AMAZON_RATE_LIMITED'; blocked = 'AMAZON_RATE_LIMITED'; continue; }
      order.detail = detailFor(order.id, detailAge[order.id] ?? null);
      calls.details.push(order.id);
    }
    return { orders, coverage: blocked ? { error: blocked } : {} };
  } };
}

const service = (manager, store, lines = [], now = NOW) =>
  createAmazonPurchaseService(() => manager, line => lines.push(line), { coverage: store, now: () => now });

test('10 pedidos, 3 por rodada: em 4 rodadas todos são detalhados, do mais novo ao mais antigo', async () => {
  const cards = Array.from({ length: 10 }, (_, index) => card(`p${index}`, index + 1));
  const manager = fakeManager(cards);
  const store = memoryStore();
  for (let round = 0; round < 4; round++) await service(manager, store).listPurchases();
  assert.deepEqual(manager.calls.details, cards.map(item => item.id));
});

test('pedido já analisado e confirmado continua como compra sem novo detalhe', async () => {
  const cards = [card('a', 1), card('b', 2)];
  const manager = fakeManager(cards);
  const store = memoryStore();
  await service(manager, store).listPurchases();
  manager.calls.details.length = 0;
  const { purchases, ineligibleIds } = await service(manager, store, [], NOW + DAY).listPurchases();
  assert.deepEqual(manager.calls.details, []);
  assert.deepEqual(purchases.map(item => item.id).sort(), ['a', 'b']);
  assert.equal(purchases[0].payments[0].totalPaidCents, 1000);
  assert.deepEqual(ineligibleIds, []);
});

test('pedido fora de 60 dias não é detalhado e fica no registro até expirar', async () => {
  const manager = fakeManager([card('novo', 1), card('velho', 61)]);
  const store = memoryStore();
  store.rows.set('velho', { id: 'velho', date: isoDaysAgo(61), analyzedAt: NOW - DAY, purchase: null });
  const { purchases } = await service(manager, store).listPurchases();
  assert.deepEqual(manager.calls.details, ['novo']);
  assert.deepEqual(purchases.map(item => item.id), ['novo']);
  assert.deepEqual([...store.rows.keys()].sort(), ['novo', 'velho']);
});

test('registro de pedido fora da janela e analisado há mais de 60 dias sai mesmo fora da lista', async () => {
  const manager = fakeManager([card('novo', 1)]);
  const store = memoryStore();
  store.rows.set('sumiu', { id: 'sumiu', date: isoDaysAgo(70), analyzedAt: NOW - 61 * DAY, purchase: null });
  await service(manager, store).listPurchases();
  assert.deepEqual([...store.rows.keys()], ['novo']);
});

test('revisita depois de 7 dias, só quando sobra vaga e depois dos ainda não detalhados', async () => {
  const cards = [card('a', 1), card('b', 2), card('c', 3), card('d', 4)];
  const manager = fakeManager(cards);
  const store = memoryStore();
  store.rows.set('a', { id: 'a', date: cards[0].date.iso, analyzedAt: NOW - 8 * DAY, purchase: null });
  store.rows.set('b', { id: 'b', date: cards[1].date.iso, analyzedAt: NOW - 2 * DAY, purchase: null });
  await service(manager, store).listPurchases();
  assert.deepEqual(manager.calls.details, ['c', 'd', 'a']);
  assert.equal(store.rows.get('a').analyzedAt, NOW);
  assert.equal(store.rows.get('b').analyzedAt, NOW - 2 * DAY);
});

test('bloqueio no meio não marca como analisado o pedido que não foi lido', async () => {
  const cards = [card('a', 1), card('b', 2), card('c', 3)];
  const manager = fakeManager(cards, { block: 'b' });
  const store = memoryStore();
  const lines = [];
  const result = await service(manager, store, lines).listPurchases();
  assert.equal(result.stoppedBy, 'AMAZON_RATE_LIMITED');
  assert.deepEqual([...store.rows.keys()], ['a']);
  assert.match(lines.join('\n'), /cobertura: analisados=1 pendentes=2/);
});

test('sessão inválida levanta o erro e não grava nada', async () => {
  const store = memoryStore();
  const manager = { query: async () => { throw new Error('AMAZON_SESSION_INVALID'); } };
  await assert.rejects(service(manager, store).listPurchases(), /AMAZON_SESSION_INVALID/);
  assert.equal(store.rows.size, 0);
});

test('consulta manual (sem seleção) detalha os 3 primeiros e não toca no registro', async () => {
  const manager = fakeManager(Array.from({ length: 5 }, (_, index) => card(`p${index}`, index + 1)));
  const store = memoryStore();
  await manager.query({ keepSession: false });
  assert.deepEqual(manager.calls.details, ['p0', 'p1', 'p2']);
  assert.equal(store.rows.size, 0);
});

test('o log de cobertura traz só contagens, sem dado do pedido', async () => {
  const lines = [];
  await service(fakeManager([card('702-1111111-2222222', 1), card('702-3333333-4444444', 2)]), memoryStore(), lines).listPurchases();
  assert.deepEqual(lines, ['[amazon] cobertura: analisados=2 pendentes=0']);
  assert.doesNotMatch(lines.join(), /702-|Produto|1000|10,00/);
});

test('o registro no banco único guarda só a compra normalizada', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amazon-cobertura-'));
  const store = createCoverageStore(dir);
  assert.deepEqual(store.read(), []);
  store.apply({ upsert: [{ id: 'x', date: '2026-11-01', analyzedAt: 5, purchase: null }], remove: [] });
  assert.deepEqual(store.read().map(row => row.id), ['x']);
  const purchase = { id: 'x', date: '2026-11-01', titles: ['Copo'], payments: [{ index: 0, totalPaidCents: 1000,
    installments: 1, installmentCents: 1000, orderDateFirst: true }] };
  store.apply({ upsert: [{ id: 'x', date: '2026-11-01', analyzedAt: 5, purchase },
    { id: 'y', date: '2026-11-02', analyzedAt: 6, purchase: null }], remove: [] });
  assert.deepEqual(store.read(), [{ id: 'x', date: '2026-11-01', analyzedAt: 5, purchase, charges: [] },
    { id: 'y', date: '2026-11-02', analyzedAt: 6, purchase: null, charges: [] }]);
  store.apply({ upsert: [], remove: ['x'] });
  assert.deepEqual(store.read().map(row => row.id), ['y']);
});

const undated = id => ({ id, date: null });

test('cartão sem data cujo detalhe tem mais de 60 dias não vira compra nem fica elegível', async () => {
  const manager = fakeManager([undated('velho'), card('novo', 1)], { detailAge: { velho: 90 } });
  const store = memoryStore();
  const { purchases, ineligibleIds } = await service(manager, store).listPurchases();
  assert.deepEqual(purchases.map(item => item.id), ['novo']);
  assert.deepEqual(ineligibleIds, ['velho']);
  assert.equal(store.rows.get('velho').purchase, null);
  assert.equal(store.rows.get('velho').date, isoDaysAgo(90));
});

test('cartão sem data fora da janela não é detalhado de novo nas rodadas seguintes', async () => {
  const manager = fakeManager([undated('velho')], { detailAge: { velho: 90 } });
  const store = memoryStore();
  await service(manager, store).listPurchases();
  for (const days of [1, 10, 30]) {
    const { purchases } = await service(manager, store, [], NOW + days * DAY).listPurchases();
    assert.deepEqual(purchases, []);
  }
  assert.deepEqual(manager.calls.details, ['velho']);
});

test('o registro de fora da janela expira depois de 60 dias e o pedido pode ser relido', async () => {
  const manager = fakeManager([undated('velho')], { detailAge: { velho: 90 } });
  const store = memoryStore();
  await service(manager, store).listPurchases();
  await service(manager, store, [], NOW + 61 * DAY).listPurchases();
  assert.equal(store.rows.has('velho'), false);
  await service(manager, store, [], NOW + 62 * DAY).listPurchases();
  assert.deepEqual(manager.calls.details, ['velho', 'velho']);
});

test('cartão sem data com detalhe dentro da janela continua virando compra', async () => {
  const manager = fakeManager([undated('a')], { detailAge: { a: 5 } });
  const store = memoryStore();
  const { purchases } = await service(manager, store).listPurchases();
  assert.deepEqual(purchases.map(item => item.id), ['a']);
  assert.equal(purchases[0].date, isoDaysAgo(5));
  assert.equal(store.rows.get('a').date, isoDaysAgo(5));
});
