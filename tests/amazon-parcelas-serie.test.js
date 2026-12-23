'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { operate } = require('../integrations/mercado-livre-store');
const { createProposalStore } = require('../integrations/mercado-livre-proposals');
const { createReconciler } = require('../integrations/mercado-livre-reconcile');
const { createAmazonPurchaseService } = require('../integrations/amazon-purchases');
const { matchPurchases } = require('../integrations/mercado-livre-match');
const { createMeliLancamentos } = require('../actual/meli-lancamentos');
const { memoryCoverage } = require('./_amazon-coverage-memory');

const NOW = Date.parse('2026-10-10T12:00:00.000Z');
const ID = '702-0000000-0000001';
const CARD = { kind: 'card', brand: 'Visa', last4: '1234' };

const orderCard = () => ({ id: ID, date: { iso: '2026-10-03', source: 'x', confidence: 'confirmed' },
  titles: ['Copo térmico'], installmentHint: false, detail: null, detailError: null });
const charge = (over = {}) => ({ date: '2026-10-03', section: 'Concluído', method: CARD, cents: -10001, refund: false,
  orderId: ID, merchant: 'AmazonBRRetail', ...over });
const bank = (id, date, cents, extra = {}) => ({ id, accountId: 'a1', accountName: 'Conta Corrente', date, amount: -cents,
  text: 'AMAZON BR', card: '1234', ...extra });
const part = (number, total = 3) => ({ installment: { number, total } });
/** Série fictícia de 3 parcelas: 10001 = 3335 + 3333 + 3333. */
const series = (prefix = 's', extra = {}) => [
  bank(`${prefix}1`, '2026-10-04', 3335, { ...part(1), ...extra }),
  bank(`${prefix}2`, '2026-11-04', 3333, { ...part(2), ...extra }),
  bank(`${prefix}3`, '2026-12-04', 3333, { ...part(3), ...extra })];

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amz-serie-'));
  operate(dir, true, 'AMAZON_STORAGE_ERROR', () => {});
  return createProposalStore(dir, 'AMAZON_STORAGE_ERROR');
}

function setup({ transactions = [charge()], debits = [], credits = [], others = [], orders = [orderCard()] }) {
  const state = { transactions, debits, credits, orders, writes: [], now: NOW, since: null };
  const manager = { status: () => ({ connected: true }), query: async () => ({ orders: state.orders, transactions: state.transactions,
    coverage: {}, transactionsPage: { recognized: true, pagesRead: 1, stopReason: 'no_next_page' } }) };
  const actual = { listDebits: async from => { state.since = from; return state.debits; }, listCredits: async () => state.credits,
    applyDescriptions: async items => { state.writes.push(items); return { applied: items.map(item => item.id), skipped: [], dryRun: false }; } };
  const coverage = memoryCoverage();
  const proposals = makeStore();
  const reconciler = createReconciler({ source: 'amazon', proposals, actual, now: () => state.now, others,
    getService: () => createAmazonPurchaseService(() => manager, () => {}, { coverage, now: () => state.now }) });
  return { state, reconciler, proposals, coverage };
}

const slotsOf = proposal => proposal.slots.map(slot => [slot.slot, slot.candidates.map(c => c.transactionId)]);

test('3x com sobra de 2 centavos na 1ª parcela e total em "Seus pagamentos" vira uma proposta da série', async () => {
  const { reconciler, state } = setup({ debits: series() });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.deepEqual(slotsOf(proposal), [['0.1', ['s1']], ['0.2', ['s2']], ['0.3', ['s3']]]);
  assert.equal(proposal.status, 'unico');
  assert.ok(proposal.slots.every(slot => slot.candidates[0].suggested && slot.installments === 3));
  await reconciler.applyBatch({ orderId: ID, transactionIds: ['s1', 's2', 's3'] });
  assert.deepEqual(state.writes[0].map(item => [item.id, item.description, item.expectedAmount]),
    [['s1', 'Copo térmico', -3335], ['s2', 'Copo térmico', -3333], ['s3', 'Copo térmico', -3333]]);
  assert.deepEqual(reconciler.list(), []);
});

test('a consulta ao Actual inclui parcelas futuras do banco, mas lançamento futuro avulso não é candidato', async () => {
  const lone = bank('f1', '2026-10-12', 10001);
  const { reconciler } = setup({ debits: [lone] });
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('série incompleta, soma diferente ou cartão diferente não geram sugestão', async () => {
  for (const debits of [series().slice(0, 2), [...series().slice(0, 2), bank('s3', '2026-12-04', 3334, part(3))],
    series('s', { card: '9999' })]) {
    const { reconciler } = setup({ debits });
    await reconciler.sync();
    assert.deepEqual(reconciler.list(), []);
  }
});

test('o cartão da cobrança e das parcelas precisa ser um só, mesmo com a parcela 1 sem cartão', async () => {
  const noCard = { card: undefined };
  const mixed = (second, third) => [bank('s1', '2026-10-04', 3335, { ...part(1), ...noCard }),
    bank('s2', '2026-11-04', 3333, { ...part(2), card: second }), bank('s3', '2026-12-04', 3333, { ...part(3), card: third })];
  const noMethod = { method: { kind: 'other' } };
  const rejected = [{ transactions: [charge()], debits: mixed('9999', undefined) },
    { transactions: [charge(noMethod)], debits: mixed('1111', '2222') }];
  const accepted = [{ transactions: [charge(noMethod)], debits: series('s', noCard) },
    { transactions: [charge()], debits: mixed('1234', undefined) },
    { transactions: [charge(noMethod)], debits: mixed('9999', '9999') }];
  for (const { transactions, debits } of rejected) {
    const { reconciler } = setup({ transactions, debits });
    await reconciler.sync();
    assert.deepEqual(reconciler.list(), []);
  }
  for (const { transactions, debits } of accepted) {
    const { reconciler } = setup({ transactions, debits });
    await reconciler.sync();
    assert.equal(reconciler.list().length, 1);
  }
});

test('parcela sem o mês da série ou parcela 1 fora da janela não prova nada', async () => {
  const late = series().map((debit, at) => (at === 0 ? { ...debit, date: '2026-10-20' } : debit));
  const { reconciler } = setup({ debits: late });
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('duas séries iguais não propõem nenhuma série', async () => {
  const { reconciler } = setup({ debits: [...series('a'), ...series('b')] });
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

/** Série fictícia de 2 parcelas: 10001 = 5001 + 5000. */
const pair = (prefix = 'p') => [bank(`${prefix}1`, '2026-10-04', 5001, part(1, 2)), bank(`${prefix}2`, '2026-11-04', 5000, part(2, 2))];

test('séries de tamanhos diferentes com o mesmo total não propõem nada, em qualquer ordem', async () => {
  for (const debits of [[...series(), ...pair()], [...pair(), ...series()]]) {
    const { reconciler } = setup({ debits });
    await reconciler.sync();
    assert.deepEqual(reconciler.list(), []);
  }
});

const nothingApplicable = async (reconciler, transactionIds) => {
  assert.deepEqual(reconciler.list(), []);
  await assert.rejects(reconciler.applyBatch({ orderId: ID, transactionIds }), /AMAZON_PROPOSAL_NOT_FOUND/);
};

test('séries de tamanhos diferentes com o débito cheio não propõem nada', async () => {
  const { reconciler, state } = setup({ debits: [...pair(), ...series(), bank('full', '2026-10-04', 10001)] });
  await reconciler.sync();
  await nothingApplicable(reconciler, ['full']);
  assert.deepEqual(state.writes, []);
});

test('débito do valor cheio sozinho mantém o comportamento atual', async () => {
  const { reconciler } = setup({ debits: [bank('full', '2026-10-04', 10001)] });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.deepEqual(slotsOf(proposal), [['0', ['full']]]);
  assert.equal(proposal.status, 'unico');
});

test('débito do valor cheio e série provada na mesma cobrança não propõem nada nem entram no lote', async () => {
  const { reconciler, state } = setup({ debits: [bank('full', '2026-10-04', 10001), ...series()] });
  await reconciler.sync();
  await nothingApplicable(reconciler, ['full']);
  assert.deepEqual(state.writes, []);
});

test('vários débitos cheios e a série provada também não propõem nada', async () => {
  const fulls = [bank('f1', '2026-10-04', 10001), bank('f2', '2026-10-05', 10001)];
  const { reconciler } = setup({ debits: [...fulls, ...series()] });
  await reconciler.sync();
  await nothingApplicable(reconciler, ['f1']);
});

test('parcela futura alheia de valor igual ao total, dentro da janela, não vira candidata', async () => {
  const alien = bank('f1', '2026-10-12', 10001, part(2, 5));
  const { reconciler } = setup({ transactions: [charge({ date: '2026-10-11' })], debits: [alien] });
  await reconciler.sync();
  await nothingApplicable(reconciler, ['f1']);
});

test('a série com membros futuros continua propondo e aplicando as N parcelas', async () => {
  const { reconciler, state } = setup({ debits: series() });
  await reconciler.sync();
  assert.equal(reconciler.list()[0].status, 'unico');
  await reconciler.applyBatch({ orderId: ID, transactionIds: ['s1', 's2', 's3'] });
  assert.deepEqual(state.writes[0].map(item => item.id), ['s1', 's2', 's3']);
});

test('o Mercado Livre não usa série nem janela para trás: o casamento sem opções fica como antes', () => {
  const purchase = { id: 'm1', date: '2026-10-03', titles: ['x'], payments: [{ index: 0, totalPaidCents: 10001, installments: 1,
    installmentCents: 10001, orderDateFirst: true, date: '2026-10-03', method: CARD }] };
  const excluded = { resolved: new Set(), applied: new Set(), completed: new Set() };
  const early = bank('e1', '2026-10-01', 10001);
  assert.equal(matchPurchases({ purchases: [purchase], transactions: [...series(), early], excluded })[0].status, 'sem_match');
  const options = { series: true, lookBack: true };
  assert.deepEqual(matchPurchases({ purchases: [purchase], transactions: [...series(), early], excluded, options, preferredText: /AMAZON/ })[0].slots, []);
});

test('a data da cobrança que avança entre sincronizações mantém a primeira data vista', async () => {
  const { reconciler, state, coverage } = setup({ debits: [bank('t1', '2026-10-03', 10001)] });
  await reconciler.sync();
  state.transactions = [charge({ date: '2026-10-04' })];
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.equal(proposal.orderDate, '2026-10-03');
  assert.deepEqual(slotsOf(proposal), [['0', ['t1']]]);
  assert.equal(coverage.read()[0].purchase.payments[0].date, '2026-10-03');
  assert.ok(coverage.read()[0].charges.some(key => key.includes('|2026-10-04|')));
});

test('duas cobranças reais iguais do mesmo pedido não são confundidas com data alterada', async () => {
  const { reconciler, state, coverage } = setup({ transactions: [charge({ cents: -5000 })], debits: [] });
  await reconciler.sync();
  state.transactions = [charge({ cents: -5000 }), charge({ cents: -5000, date: '2026-10-04' })];
  await reconciler.sync();
  assert.deepEqual(coverage.read()[0].purchase.payments.map(payment => payment.date), ['2026-10-03', '2026-10-04']);
});

test('lançamento 2 e 5 dias antes da cobrança casa; 6 dias antes não', async () => {
  for (const [date, expected] of [['2026-10-01', true], ['2026-09-28', true], ['2026-09-27', false]]) {
    const { reconciler, state } = setup({ debits: [bank('b1', date, 10001)] });
    await reconciler.sync();
    assert.equal(reconciler.list().length, expected ? 1 : 0, `${date} ${expected}`);
    assert.equal(state.since, '2026-09-28');
  }
});

test('janela para trás exige texto da Amazon e o mesmo cartão', async () => {
  for (const debit of [bank('b1', '2026-10-01', 10001, { text: 'LOJA QUALQUER' }), bank('b1', '2026-10-01', 10001, { card: '9999' }),
    bank('b1', '2026-10-01', 10002)]) {
    const { reconciler } = setup({ debits: [debit] });
    await reconciler.sync();
    assert.deepEqual(reconciler.list(), []);
  }
});

test('mais de um lançamento na janela para trás não é pré-selecionado', async () => {
  const { reconciler } = setup({ debits: [bank('b1', '2026-10-01', 10001), bank('b2', '2026-10-02', 10001)] });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.equal(proposal.status, 'ambiguo');
  assert.equal(proposal.slots[0].candidates.length, 2);
});

test('reembolso mantém a janela atual, sem olhar para trás', async () => {
  const refund = charge({ cents: 4499, refund: true, date: '2026-10-06' });
  const early = { id: 'c1', accountId: 'a1', accountName: 'Conta Corrente', date: '2026-10-03', amount: 4499, text: 'AMAZON' };
  const { reconciler } = setup({ transactions: [refund], credits: [early] });
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('vaga 1x já aplicada não reabre como série', async () => {
  const full = bank('full', '2026-10-04', 10001);
  const { reconciler, state } = setup({ debits: [full] });
  await reconciler.sync();
  await reconciler.apply({ orderId: ID, transactionIds: ['full'] });
  state.debits = [full, ...series()];
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('série aplicada não reabre como vaga 1x nem como nova série', async () => {
  const { reconciler, state } = setup({ debits: series() });
  await reconciler.sync();
  await reconciler.apply({ orderId: ID, transactionIds: ['s1', 's2', 's3'] });
  state.debits = [...series(), bank('full', '2026-10-04', 10001)];
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('série descartada não volta na sincronização seguinte', async () => {
  const { reconciler } = setup({ debits: series() });
  await reconciler.sync();
  await reconciler.dismiss({ orderId: ID });
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('parcela da série reivindicada pelo Mercado Livre fica disputada, sem pré-seleção', async () => {
  const meli = makeStore();
  meli.save([{ orderId: '9001', rows: [{ orderId: '9001', transactionId: 's2', slot: '0', suggested: true, orderTitle: 'x',
    description: 'x', orderDate: '2026-10-03', expectedCents: 3333, txDate: '2026-11-04', txAmountCents: 3333, txLabel: '', accountName: '' }] }]);
  const { reconciler } = setup({ debits: series(), others: [meli] });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.equal(proposal.status, 'ambiguo');
  assert.ok(proposal.slots.find(slot => slot.slot === '0.2').candidates[0].contested);
});

test('listDebits devolve parcela e final do cartão do payload do banco', async () => {
  const raw = JSON.stringify({ 'creditCardMetadata.paymentType': 'INSTALLMENT', 'creditCardMetadata.totalInstallments': 3,
    'creditCardMetadata.installmentNumber': 1, 'creditCardMetadata.cardNumber': '1234' });
  const rows = [{ id: 'x1', amount: -3335, date: '2026-10-04', raw_synced_data: raw }, { id: 'x2', amount: -100, date: '2026-10-04' }];
  const lancamentos = createMeliLancamentos({ loadApi: async () => ({ getPayees: async () => [] }),
    accounts: () => [{ id: 'a1', name: 'Conta' }], fetchTransactions: async () => rows, isDryRun: () => false });
  const [first, second] = await lancamentos.listDebits('2026-10-01', '2026-10-31');
  assert.deepEqual([first.installment, first.card], [{ number: 1, total: 3 }, '1234']);
  assert.deepEqual([second.installment, second.card], [undefined, undefined]);
});

const pickedSlots = proposal => proposal.slots.map(slot => slot.slot);

test('aplicar 1 de 3 parcelas mantém as outras 2 propostas, sincronizando duas vezes', async () => {
  const { reconciler, state } = setup({ debits: series() });
  await reconciler.sync();
  await reconciler.apply({ orderId: ID, transactionIds: ['s1'] });
  for (let round = 0; round < 2; round++) {
    await reconciler.sync();
    const [proposal] = reconciler.list();
    assert.deepEqual(slotsOf(proposal), [['0.2', ['s2']], ['0.3', ['s3']]], `rodada ${round}`);
    assert.equal(proposal.status, 'unico');
  }
  await reconciler.apply({ orderId: ID, transactionIds: ['s2', 's3'] });
  state.debits = [...series(), bank('full', '2026-10-04', 10001)];
  for (let round = 0; round < 2; round++) {
    await reconciler.sync();
    assert.deepEqual(reconciler.list(), [], `rodada ${round}`);
  }
});

test('parcela aplicada nunca reabre a vaga 1x do valor cheio', async () => {
  const { reconciler, state } = setup({ debits: series() });
  await reconciler.sync();
  await reconciler.apply({ orderId: ID, transactionIds: ['s1'] });
  state.debits = [...series(), bank('full', '2026-10-04', 10001)];
  await reconciler.sync();
  assert.deepEqual(pickedSlots(reconciler.list()[0]), ['0.2', '0.3']);
  await reconciler.applyBatch({ orderId: ID, transactionIds: ['s2', 's3'] });
  assert.deepEqual(state.writes[1].map(item => item.id), ['s2', 's3']);
});

test('parcela aplicada em outra compra deixa a série sem prova', async () => {
  const other = makeStore();
  other.save([{ orderId: 'x9', rows: [{ orderId: 'x9', transactionId: 's2', slot: '0', suggested: true, orderTitle: 'x',
    description: 'x', orderDate: '2026-10-03', expectedCents: 3333, txDate: '2026-11-04', txAmountCents: 3333, txLabel: '', accountName: '' }] }]);
  other.markApplied('x9', [{ orderId: 'x9', transactionId: 's2', slot: '0' }]);
  const { reconciler: second } = setup({ debits: series(), others: [other] });
  await second.sync();
  assert.deepEqual(second.list(), []);
});

test('parcela 1 da série até 5 dias antes da cobrança casa; 6 dias antes não', async () => {
  const early = date => [bank('e1', date, 3335, part(1)), bank('e2', '2026-10-28', 3333, part(2)), bank('e3', '2026-11-28', 3333, part(3))];
  const ok = setup({ debits: early('2026-09-28') });
  await ok.reconciler.sync();
  assert.deepEqual(slotsOf(ok.reconciler.list()[0]).map(([slot]) => slot), ['0.1', '0.2', '0.3']);
  const late = setup({ debits: early('2026-09-27') });
  await late.reconciler.sync();
  assert.deepEqual(late.reconciler.list(), []);
});

test('parcela 1 antes da cobrança exige texto da Amazon e o mesmo cartão', async () => {
  for (const extra of [{ text: 'LOJA QUALQUER' }, { card: '9999' }]) {
    const debits = [bank('e1', '2026-09-30', 3335, { ...part(1), ...extra }), bank('e2', '2026-10-30', 3333, part(2)),
      bank('e3', '2026-11-30', 3333, part(3))];
    const { reconciler } = setup({ debits });
    await reconciler.sync();
    assert.deepEqual(reconciler.list(), []);
  }
});

test('as vagas da série levam o meio de pagamento da cobrança', async () => {
  const { reconciler } = setup({ debits: series() });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.ok(proposal.slots.every(slot => slot.method?.kind === 'card' && slot.method.last4 === '1234'));
});

test('Amazon mantém a janela original e o cursor mesmo com linhas parceladas legadas no store', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amz-legado-'));
  operate(dir, true, 'AMAZON_STORAGE_ERROR', () => {});
  const proposals = createProposalStore(dir, 'AMAZON_STORAGE_ERROR');
  proposals.save([{ orderId: '702-legado', rows: [{
    orderId: '702-legado', transactionId: 'legado', slot: '0.1', suggested: false, orderTitle: 'x', description: 'x',
    orderDate: '2026-08-03T12:00:00.000-03:00', expectedCents: 3333, txDate: '2026-08-04', txAmountCents: 3333,
    txLabel: 'AMAZON', accountName: 'Conta', installments: 3, method: '', refund: false, txSignedCents: -3333, accountId: 'a1' }] }]);
  const ordersCursor = { offset: 10, date: '2026-09-01T00:00:00.000Z', index: [] };
  proposals.writeCursor({ resumeFrom: '2026-09-15T00:00:00.000Z', ordersSince: '2026-09-01T00:00:00.000Z', ordersCursor });
  const queries = [];
  const service = { status: () => ({ connected: true }), listPurchases: async query => {
    queries.push(query); return { purchases: [], ineligibleIds: [] }; } };
  const actual = { listDebits: async () => [], applyDescriptions: async () => ({}) };
  const reconciler = createReconciler({ source: 'amazon', getService: () => service, proposals, actual, now: () => NOW });
  await reconciler.sync();
  assert.deepEqual(queries[0], { since: '2026-09-15T00:00:00.000Z', ordersSince: '2026-09-01T00:00:00.000Z', ordersCursor });
  assert.deepEqual(proposals.readOpenInstallments(), []);
  assert.deepEqual(proposals.readClosedInstallments(), []);
});
