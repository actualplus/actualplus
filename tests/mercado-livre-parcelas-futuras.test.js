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
const { matchPurchases } = require('../integrations/mercado-livre-match');

const NOW = Date.parse('2026-10-10T12:00:00.000Z');
const DATE = '2026-10-03T12:00:00.000-03:00';
const DAY = 86400000;

function part(number, total = 4, card = '1234') {
  return { installment: { number, total }, card };
}
function debit(id, date, cents, extra = {}) {
  return { id, accountId: 'a1', accountName: 'Conta Corrente', date, amount: -cents, text: 'MERCADO LIVRE', ...extra };
}
function purchase(id = 'mp900', overrides = {}) {
  const number = id.replace(/^mp/, '');
  return { id, date: DATE, titles: ['Fone de ouvido'],
    payments: [{ index: 0, key: `p${number}`, id: number, totalPaidCents: 10000, installments: 4,
      installmentCents: 2500, method: { kind: 'card' } }], ...overrides };
}
const single = (id = 'mp901', cents = 15990) => ({ id, date: DATE, titles: ['Cabo USB'],
  payments: [{ index: 0, key: `p${id.replace(/^mp/, '')}`, id: id.replace(/^mp/, ''), totalPaidCents: cents,
    installments: 1, installmentCents: cents, method: { kind: 'card' } }] });
/** Série sintética de 4 parcelas, com a primeira 1 centavo acima e a última 1 centavo abaixo. */
const series4 = (prefix = 'q', extra = {}) => [
  debit(`${prefix}1`, '2026-10-05', 2501, { ...part(1), ...extra }),
  debit(`${prefix}2`, '2026-11-05', 2500, { ...part(2), ...extra }),
  debit(`${prefix}3`, '2026-12-05', 2500, { ...part(3), ...extra }),
  debit(`${prefix}4`, '2027-01-05', 2499, { ...part(4), ...extra })];
const slotsOf = proposal => proposal.slots.map(slot => [slot.slot, slot.candidates.map(c => c.transactionId)]);

function setup({ purchases = [], transactions = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meli-parcelas-'));
  operate(dir, true, 'MELI_STORAGE_ERROR', () => {});
  const state = { purchases, transactions, cancelled: [], searches: [], ordersSearches: [], queries: [], writes: [],
    stoppedBy: null, resumeFrom: null, ordersCursor: undefined, connected: true, now: NOW };
  const service = { status: () => ({ connected: state.connected }),
    listPurchases: async query => {
      state.searches.push(query.since);
      state.ordersSearches.push(query.ordersSince);
      state.queries.push(query);
      const inWindow = state.purchases.filter(item => Date.parse(item.date) >= Date.parse(query.since)
        && Date.parse(item.date) >= Date.parse(query.ordersSince));
      const cancelled = inWindow.filter(item => state.cancelled.includes(item.id));
      const active = inWindow.filter(item => !state.cancelled.includes(item.id));
      return { purchases: active, ineligibleIds: cancelled.map(item => item.id),
        stoppedBy: state.stoppedBy, resumeFrom: state.resumeFrom ?? query.since, ordersCursor: state.ordersCursor };
    } };
  const actual = { listDebits: async (from, to) => state.transactions.filter(item =>
    item.date.slice(0, 10) >= from.slice(0, 10) && item.date.slice(0, 10) <= to.slice(0, 10)),
  applyDescriptions: async items => {
    state.writes.push(items);
    return { applied: items.map(item => item.id), skipped: [], dryRun: false };
  } };
  let proposals;
  let reconciler;
  const restart = () => {
    proposals = createProposalStore(dir);
    reconciler = createReconciler({ getService: () => service, proposals, actual, now: () => state.now });
    return { proposals, reconciler };
  };
  restart();
  return { state, restart, get proposals() { return proposals; }, get reconciler() { return reconciler; }, dir };
}

test('4 parcelas com 1 centavo de diferença: futuras já importadas são candidatas e a primeira aplicada não reabre', async () => {
  const t = setup({ purchases: [purchase()], transactions: series4() });
  await t.reconciler.sync();
  const [first] = t.reconciler.list();
  assert.equal(first.status, 'unico');
  assert.deepEqual(slotsOf(first), [['p900.1', ['q1']], ['p900.2', ['q2']], ['p900.3', ['q3']], ['p900.4', ['q4']]]);
  await t.reconciler.apply({ orderId: 'mp900', transactionIds: ['q1'] });
  assert.deepEqual(t.state.writes[0].map(item => [item.id, item.expectedAmount]), [['q1', -2501]]);
  await t.reconciler.sync();
  const [after] = t.reconciler.list();
  assert.equal(after.status, 'unico');
  assert.deepEqual(slotsOf(after), [['p900.2', ['q2']], ['p900.3', ['q3']], ['p900.4', ['q4']]]);
  assert.ok(after.slots.every(slot => slot.candidates[0].suggested));
  await t.reconciler.applyBatch({ orderId: 'mp900', transactionIds: ['q2', 'q3', 'q4'] });
  assert.deepEqual(t.state.writes[1].map(item => [item.id, item.description, item.expectedAmount]),
    [['q2', 'Fone de ouvido', -2500], ['q3', 'Fone de ouvido', -2500], ['q4', 'Fone de ouvido', -2499]]);
  await t.reconciler.sync();
  assert.deepEqual(t.reconciler.list(), []);
});

test('lançamento futuro avulso, descrição genérica ou metadado errado não prova parcela', async () => {
  const lone = debit('f1', '2026-11-05', 2500);
  const generic = debit('f2', '2026-11-05', 2500, { ...part(2, 4), text: 'PADARIA' });
  for (const transactions of [[lone], [debit('f3', '2026-11-05', 2500, part(2, 3))],
    [debit('f4', '2026-11-05', 2500, part(1, 4))], [debit('f5', '2026-11-05', 2502, part(2, 4))]]) {
    const t = setup({ purchases: [purchase()], transactions });
    await t.reconciler.sync();
    assert.deepEqual(t.reconciler.list(), [], transactions[0].id);
  }
  // A descrição genérica não impede a prova quando os metadados formam a série completa.
  const withSeries = setup({ purchases: [purchase()], transactions: series4('g', { text: 'PADARIA' }) });
  await withSeries.reconciler.sync();
  assert.equal(withSeries.reconciler.list()[0].status, 'unico');
  assert.ok(generic);
});

test('séries concorrentes, conta divergente e compras concorrentes não pré-selecionam parcela futura', async () => {
  const both = setup({ purchases: [purchase()], transactions: [...series4('a'), ...series4('b')] });
  await both.reconciler.sync();
  const [ambiguous] = both.reconciler.list();
  assert.equal(ambiguous.status, 'ambiguo');
  assert.deepEqual(slotsOf(ambiguous), [['p900.1', ['a1', 'b1']], ['p900.2', ['a2', 'b2']],
    ['p900.3', ['a3', 'b3']], ['p900.4', ['a4', 'b4']]]);
  assert.ok(!ambiguous.slots.some(slot => slot.candidates.some(candidate => candidate.suggested)));
  await assert.rejects(both.reconciler.applyBatch({ orderId: 'mp900', transactionIds: ['a1'] }), /MELI_PROPOSAL_CONFLICT/);

  const mixedAccounts = setup({ purchases: [purchase()], transactions: [
    debit('d2', '2026-11-05', 2500, { ...part(2), accountId: 'a2' }),
    debit('d3', '2026-12-05', 2500, { ...part(3), accountId: 'a1' })] });
  await mixedAccounts.reconciler.sync();
  assert.deepEqual(mixedAccounts.reconciler.list(), []);

  const otherAccount = setup({ purchases: [purchase()], transactions: [series4('c')[0]] });
  await otherAccount.reconciler.sync();
  await otherAccount.reconciler.apply({ orderId: 'mp900', transactionIds: ['c1'] });
  otherAccount.state.transactions = [series4('c')[0], debit('x2', '2026-11-05', 2500, { ...part(2), accountId: 'a2' })];
  await otherAccount.reconciler.sync();
  assert.deepEqual(otherAccount.reconciler.list(), []);

  const rival = setup({ purchases: [purchase('mp900'), purchase('mp999', { titles: ['Outro'] })], transactions: series4() });
  await rival.reconciler.sync();
  const listed = rival.reconciler.list();
  assert.deepEqual(listed.map(item => item.status), ['ambiguo', 'ambiguo']);
  assert.ok(listed.every(item => item.slots.every(slot => slot.candidates.every(c => !c.suggested))));
  await assert.rejects(rival.reconciler.applyBatch({ orderId: 'mp900', transactionIds: ['q1'] }), /MELI_PROPOSAL_CONFLICT/);
});

test('parcelas 3 e 4 chegam depois de 60 dias, após reinício, e a compra continua aberta mesmo com parcela faltando', async () => {
  const t = setup({ purchases: [purchase()], transactions: [series4()[0]] });
  await t.reconciler.sync();
  await t.reconciler.apply({ orderId: 'mp900', transactionIds: ['q1'] });

  t.state.now = Date.parse('2026-11-10T12:00:00.000Z');
  t.state.transactions = [series4()[0], series4()[1]];
  await t.reconciler.sync();
  assert.deepEqual(slotsOf(t.reconciler.list()[0]), [['p900.2', ['q2']]]);
  await t.reconciler.apply({ orderId: 'mp900', transactionIds: ['q2'] });

  t.state.now = Date.parse('2026-12-03T12:00:00.000Z');
  await t.reconciler.sync();
  assert.deepEqual(t.reconciler.list(), []);

  t.state.now = Date.parse('2026-12-04T12:00:00.000Z');
  t.state.transactions = [...series4().slice(0, 2), series4()[2], series4()[3]];
  const restarted = t.restart();
  await restarted.reconciler.sync();
  assert.ok(Date.parse(t.state.searches.at(-1)) <= Date.parse('2026-10-02T12:00:00.000-03:00'),
    `busca deveria recuar até a compra aberta: ${t.state.searches.at(-1)}`);
  assert.ok(Date.parse(t.state.ordersSearches.at(-1)) <= Date.parse('2026-10-02T12:00:00.000-03:00'));
  const [proposal] = restarted.reconciler.list();
  assert.deepEqual(slotsOf(proposal), [['p900.3', ['q3']], ['p900.4', ['q4']]]);
  assert.equal(proposal.status, 'unico');

  await restarted.reconciler.sync();
  assert.deepEqual(slotsOf(restarted.reconciler.list()[0]), [['p900.3', ['q3']], ['p900.4', ['q4']]]);
  const again = t.restart();
  await again.reconciler.sync();
  assert.deepEqual(slotsOf(again.reconciler.list()[0]), [['p900.3', ['q3']], ['p900.4', ['q4']]]);
});

test('registro parcial legado sem estado novo recupera a compra pela proposta aplicada', async () => {
  const t = setup({ purchases: [purchase()], transactions: series4() });
  t.state.now = Date.parse('2027-01-10T12:00:00.000Z');
  operate(t.dir, false, 'MELI_STORAGE_ERROR', db => {
    db.prepare(`INSERT INTO meli_proposals(order_id, transaction_id, slot, state, suggested, order_title,
      description, order_date, expected_cents, tx_date, tx_amount_cents, tx_label, account_name, installments,
      method, tx_signed_cents, account_id)
      VALUES ('mp900', 'q1', 'p900.1', 'aplicada', 1, 'Fone', 'Fone de ouvido', ?, 2500, '2026-10-05', 2501,
        'MERCADO LIVRE', 'Conta Corrente', 4, '{"kind":"card"}', -2501, 'a1')`).run(DATE);
  });
  assert.deepEqual(t.proposals.exclusions().completed.size, 1);
  await t.reconciler.sync();
  assert.ok(Date.parse(t.state.searches.at(-1)) <= Date.parse(DATE));
  const [proposal] = t.reconciler.list();
  assert.deepEqual(slotsOf(proposal), [['p900.2', ['q2']], ['p900.3', ['q3']], ['p900.4', ['q4']]]);
  assert.equal(proposal.status, 'unico');
});

test('descartar mantém o descarte, cancelamento limpa a recuperação e compra à vista não usa série', async () => {
  const dismissed = setup({ purchases: [purchase()], transactions: series4() });
  await dismissed.reconciler.sync();
  await dismissed.reconciler.dismiss({ orderId: 'mp900' });
  await dismissed.reconciler.sync();
  assert.deepEqual(dismissed.reconciler.list(), []);
  await dismissed.reconciler.sync();
  assert.deepEqual(dismissed.reconciler.list(), []);
  assert.equal(dismissed.proposals.readOpenInstallments().length, 1);

  const cancelled = setup({ purchases: [purchase()], transactions: [series4()[0]] });
  await cancelled.reconciler.sync();
  cancelled.state.now = Date.parse('2027-01-10T12:00:00.000Z');
  cancelled.state.cancelled = ['mp900'];
  await cancelled.reconciler.sync();
  assert.deepEqual(cancelled.reconciler.list(), []);
  assert.deepEqual(cancelled.proposals.readOpenInstallments(), []);
  await cancelled.reconciler.sync();
  assert.ok(Date.parse(cancelled.state.searches.at(-1)) > Date.parse(DATE),
    'compra cancelada não pode manter a busca recuada');
  assert.deepEqual(cancelled.reconciler.list(), []);

  const cash = setup({ purchases: [single()], transactions: [debit('future', '2026-10-12', 15990, part(2, 4))] });
  await cash.reconciler.sync();
  assert.deepEqual(cash.reconciler.list(), []);
  assert.deepEqual(cash.proposals.readOpenInstallments(), []);
  cash.state.transactions = [debit('today', '2026-10-05', 15990)];
  await cash.reconciler.sync();
  assert.equal(cash.reconciler.list()[0].status, 'unico');
});

test('cartão contraditório no matcher impede a série futura', () => {
  const buy = { id: 'mp900', date: DATE, titles: ['Fone'], payments: [{ index: 0, key: 'p900', id: '900',
    totalPaidCents: 10000, installments: 4, installmentCents: 2500, method: { kind: 'card', last4: '9999' } }] };
  const excluded = { resolved: new Set(), applied: new Set(), completed: new Set() };
  const debits = series4().filter(item => item.date > '2026-10-10');
  const result = matchPurchases({ purchases: [buy], transactions: [], excluded, options: { futureDebits: debits,
    futureInstallments: true } });
  assert.deepEqual(result[0].slots, []);
});

test('janela de débito futura respeita 400 dias e não chama a lista além disso', async () => {
  const t = setup({ purchases: [purchase()], transactions: [] });
  const calls = [];
  const original = t.state.transactions;
  const actual = { listDebits: async (from, to) => { calls.push([from, to]); return original; },
    applyDescriptions: async () => ({ applied: [], skipped: [], dryRun: false }) };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meli-janela-'));
  operate(dir, true, 'MELI_STORAGE_ERROR', () => {});
  const proposals = createProposalStore(dir);
  const service = { status: () => ({ connected: true }), listPurchases: async () => ({ purchases: [purchase()], ineligibleIds: [] }) };
  const reconciler = createReconciler({ getService: () => service, proposals, actual, now: () => NOW });
  await reconciler.sync();
  assert.equal(calls[0][1], new Date(NOW + 400 * DAY).toISOString().slice(0, 10));
});

test('retomada com compra aberta preserva o cursor de pagamentos e a paginação dos pedidos; ampliar reinicia', async () => {
  const old = purchase('mp900', { date: '2026-08-15T12:00:00.000-03:00' });
  const t = setup({ purchases: [old], transactions: [] });
  await t.reconciler.sync();
  const cursorOfOrders = { offset: 50, date: '2026-08-10T12:00:00.000Z', index: [] };
  t.state.stoppedBy = 'MELI_PAGE_LIMIT';
  t.state.resumeFrom = '2026-09-20T12:00:00.000Z';
  t.state.ordersCursor = cursorOfOrders;
  await t.reconciler.sync();
  const firstQuery = t.state.queries[1];
  assert.ok(Date.parse(firstQuery.since) < Date.parse('2026-08-11T00:00:00.000Z'),
    'estabelecer a varredura com compra aberta aplica o piso');
  assert.equal(t.proposals.readCursor().resumeFrom, t.state.resumeFrom);
  assert.deepEqual(t.proposals.readCursor().ordersCursor, cursorOfOrders);

  t.state.stoppedBy = null;
  t.state.resumeFrom = null;
  await t.reconciler.sync();
  const resumed = t.state.queries[2];
  assert.equal(resumed.since, '2026-09-20T12:00:00.000Z', 'a retomada preserva o ponto alcançado nos pagamentos');
  assert.equal(resumed.ordersSince, firstQuery.ordersSince, 'a janela de pedidos não mudou');
  assert.deepEqual(resumed.ordersCursor, cursorOfOrders, 'a paginação dos pedidos continua de onde parou');

  const older = { id: 'mp800', date: '2026-07-01T12:00:00.000-03:00', untilMonth: '2026-10' };
  t.proposals.writeCursor({ resumeFrom: '2026-09-20T12:00:00.000Z', ordersSince: firstQuery.ordersSince,
    ordersCursor: cursorOfOrders });
  t.proposals.writeOpenInstallments([older]);
  t.state.stoppedBy = 'MELI_RATE_LIMITED';
  await t.reconciler.sync();
  const widened = t.state.queries[3];
  assert.ok(Date.parse(widened.since) < Date.parse('2026-07-01T12:00:00.000-03:00'));
  assert.equal(widened.ordersSince, widened.since, 'ampliar a janela recomeça as duas buscas juntas');
  assert.equal(widened.ordersCursor, undefined, 'ampliar a janela descarta a paginação antiga');
});

test('parcelas atuais e futuras divergentes em conta ou cartão não ficam aplicáveis juntas no lote', async () => {
  const current = debit('c1', '2026-10-05', 2500, { ...part(1), card: '1111' });
  const t = setup({ purchases: [purchase()], transactions: [current,
    debit('c2', '2026-11-05', 2500, { ...part(2), accountId: 'a2', card: '2222' }),
    debit('c3', '2026-12-05', 2500, { ...part(3), accountId: 'a2', card: '2222' }),
    debit('c4', '2027-01-05', 2499, { ...part(4), accountId: 'a2', card: '2222' })] });
  await t.reconciler.sync();
  const [proposal] = t.reconciler.list();
  assert.deepEqual(slotsOf(proposal), [['p900.1', ['c1']]]);
  assert.equal(proposal.status, 'unico');
  await assert.rejects(t.reconciler.applyBatch({ orderId: 'mp900', transactionIds: ['c1', 'c2'] }),
    /MELI_PROPOSAL_CONFLICT/);
  await t.reconciler.applyBatch({ orderId: 'mp900', transactionIds: ['c1'] });
  await t.reconciler.sync();
  assert.deepEqual(t.reconciler.list(), [], 'a futura de outra conta continua bloqueada depois da parcial');

  const card = setup({ purchases: [purchase()], transactions: [
    debit('k1', '2026-10-05', 2500, { ...part(1), card: '1111' }),
    debit('k2', '2026-11-05', 2500, { ...part(2), card: '2222' })] });
  await card.reconciler.sync();
  assert.deepEqual(slotsOf(card.reconciler.list()[0]), [['p900.1', ['k1']]]);

  const ambiguous = setup({ purchases: [purchase()], transactions: [
    debit('a1', '2026-10-05', 2500, { ...part(1), accountId: 'a1', card: '1111' }),
    debit('a2', '2026-10-05', 2500, { ...part(1), accountId: 'a2', card: '2222' }),
    debit('a3', '2026-11-05', 2500, { ...part(2), accountId: 'a1', card: '1111' })] });
  await ambiguous.reconciler.sync();
  const [divergent] = ambiguous.reconciler.list();
  assert.equal(divergent.status, 'ambiguo');
  assert.deepEqual(slotsOf(divergent), [['p900.1', ['a1', 'a2']]]);
  assert.ok(!divergent.slots.some(slot => slot.candidates.some(candidate => candidate.suggested)));
  await assert.rejects(ambiguous.reconciler.applyBatch({ orderId: 'mp900', transactionIds: ['a1'] }),
    /MELI_PROPOSAL_CONFLICT/);

  const matching = setup({ purchases: [purchase()], transactions: [
    debit('m1', '2026-10-05', 2500, { ...part(1), card: '1111' }),
    debit('m2', '2026-11-05', 2500, { ...part(2), card: '1111' })] });
  await matching.reconciler.sync();
  const [whole] = matching.reconciler.list();
  assert.equal(whole.status, 'unico');
  assert.deepEqual(slotsOf(whole), [['p900.1', ['m1']], ['p900.2', ['m2']]]);
  await matching.reconciler.applyBatch({ orderId: 'mp900', transactionIds: ['m1', 'm2'] });
  assert.deepEqual(matching.state.writes[0].map(item => item.id), ['m1', 'm2']);
});

test('última parcela importada após virar o mês ainda encontra a compra aberta por margem limitada', async () => {
  const old = { id: 'mp800', date: '2026-08-15T12:00:00.000-03:00', titles: ['Fone de ouvido'],
    payments: [{ index: 0, key: 'p800', id: '800', totalPaidCents: 10000, installments: 3,
      installmentCents: 3333, method: { kind: 'card' } }] };
  const first = debit('f1', '2026-08-16', 3333, { ...part(1, 3), card: '1234' });
  const second = debit('f2', '2026-09-16', 3333, { ...part(2, 3), card: '1234' });
  const t = setup({ purchases: [old], transactions: [first, second] });
  await t.reconciler.sync();
  await t.reconciler.applyBatch({ orderId: 'mp800', transactionIds: ['f1', 'f2'] });
  assert.deepEqual(t.proposals.readOpenInstallments().map(entry => [entry.id, entry.untilMonth]),
    [['mp800', '2026-10']]);

  t.state.now = Date.parse('2026-11-01T12:00:00.000Z');
  const last = debit('f3', '2026-10-31', 3333, { ...part(3, 3), card: '1234' });
  t.state.transactions = [first, second, last];
  await t.reconciler.sync();
  assert.ok(Date.parse(t.state.searches.at(-1)) < Date.parse('2026-08-11T00:00:00.000Z'));
  const [proposal] = t.reconciler.list();
  assert.deepEqual(slotsOf(proposal), [['p800.3', ['f3']]]);
  assert.equal(proposal.status, 'unico');
  await t.reconciler.applyBatch({ orderId: 'mp800', transactionIds: ['f3'] });
  await t.reconciler.sync();
  assert.deepEqual(t.proposals.readOpenInstallments(), []);

  const wrongMonth = setup({ purchases: [old], transactions: [] });
  await wrongMonth.reconciler.sync();
  wrongMonth.state.now = Date.parse('2026-11-01T12:00:00.000Z');
  wrongMonth.state.transactions = [debit('g3', '2026-11-01', 3333, { ...part(3, 3), card: '1234' })];
  await wrongMonth.reconciler.sync();
  assert.deepEqual(wrongMonth.reconciler.list(), [], 'a margem não amplia o mês aceito pela vaga');

  const expired = setup({ purchases: [old], transactions: [first, second] });
  await expired.reconciler.sync();
  await expired.reconciler.applyBatch({ orderId: 'mp800', transactionIds: ['f1', 'f2'] });
  expired.state.now = Date.parse('2026-11-10T12:00:00.000Z');
  await expired.reconciler.sync();
  assert.ok(Date.parse(expired.state.searches.at(-1)) >= Date.parse('2026-08-11T00:00:00.000Z'),
    'passada a margem limitada, a janela não recua mais até a compra antiga');
  assert.deepEqual(expired.proposals.readOpenInstallments(), []);
});

const OLD_OPEN = '2026-08-09T12:00:00.000Z';

/** Cenário com compra parcelada antiga aberta, compra recente, compra antiga à vista no limite do corte
 * ordinário (mesmo dia, instante anterior), parcelada antiga sem vínculo e compra antiga ainda mais velha. */
function recoveryFixture() {
  const oldOpen = purchase('mp900', { date: OLD_OPEN });
  const recent = single('mp901');
  const oldCash = { id: 'mp801', date: '2026-08-11T08:00:00.000-03:00', titles: ['Compra antiga à vista'],
    payments: [{ index: 0, key: 'p801', id: '801', totalPaidCents: 8888, installments: 1, installmentCents: 8888,
      method: { kind: 'card' } }] };
  const oldUnlinked = { id: 'mp700', date: '2026-08-05T12:00:00.000Z', titles: ['Parcelada sem vínculo'],
    payments: [{ index: 0, key: 'p700', id: '700', totalPaidCents: 40000, installments: 4,
      installmentCents: 10000, method: { kind: 'card' } }] };
  const oldCashOlder = { id: 'mp600', date: '2026-07-01T12:00:00.000Z', titles: ['Mais antiga à vista'],
    payments: [{ index: 0, key: 'p600', id: '600', totalPaidCents: 6666, installments: 1, installmentCents: 6666,
      method: { kind: 'card' } }] };
  return {
    purchases: [oldOpen, recent, oldCash, oldUnlinked, oldCashOlder],
    transactions: [debit('o1', '2026-08-10', 2500, part(1)), debit('r1', '2026-10-05', 15990),
      debit('c1', '2026-08-12', 8888), debit('u1', '2026-08-10', 10000, part(1)), debit('x1', '2026-07-02', 6666)],
    open: [{ id: 'mp900', date: OLD_OPEN, untilMonth: '2026-11' }],
  };
}

test('janela ampliada recupera parcela aberta e busca recente, mas não antiga à vista nem parcelada sem vínculo', async () => {
  const fx = recoveryFixture();
  const t = setup({ purchases: fx.purchases, transactions: fx.transactions });
  t.proposals.writeOpenInstallments(fx.open);
  await t.reconciler.sync();
  assert.deepEqual(t.reconciler.list().map(proposal => proposal.orderId).sort(), ['mp900', 'mp901']);
  const recovered = t.reconciler.list().find(proposal => proposal.orderId === 'mp900');
  assert.deepEqual(slotsOf(recovered), [['p900.1', ['o1']]]);
  const floor = Date.parse(OLD_OPEN) - 5 * DAY;
  assert.equal(Date.parse(t.state.searches.at(-1)), floor);
  assert.equal(Date.parse(t.state.ordersSearches.at(-1)), floor);
  assert.deepEqual(t.proposals.readOpenInstallments().map(entry => entry.id), ['mp900']);
});

test('corte ordinário sobrevive a limite de páginas e reinício da retomada', async () => {
  const fx = recoveryFixture();
  const cursor = { offset: 50, date: '2026-08-05T00:00:00.000Z', index: [] };
  const t = setup({ purchases: fx.purchases, transactions: fx.transactions });
  t.proposals.writeOpenInstallments(fx.open);
  t.state.stoppedBy = 'MELI_PAGE_LIMIT';
  t.state.resumeFrom = '2026-08-05T00:00:00.000Z';
  t.state.ordersCursor = cursor;
  const first = await t.reconciler.sync();
  assert.equal(first.stoppedBy, 'MELI_PAGE_LIMIT');
  assert.deepEqual(t.reconciler.list().map(proposal => proposal.orderId).sort(), ['mp900', 'mp901']);

  t.state.stoppedBy = null;
  t.state.resumeFrom = null;
  const restarted = t.restart();
  await restarted.reconciler.sync();
  const resumed = t.state.queries[1];
  assert.equal(resumed.since, '2026-08-05T00:00:00.000Z');
  assert.equal(Date.parse(resumed.ordersSince), Date.parse(OLD_OPEN) - 5 * DAY);
  assert.deepEqual(resumed.ordersCursor, cursor);
  assert.deepEqual(restarted.reconciler.list().map(proposal => proposal.orderId).sort(), ['mp900', 'mp901']);
  assert.deepEqual(restarted.proposals.readOpenInstallments().map(entry => entry.id), ['mp900']);
});

test('cancelamento de compra antiga recuperada remove a proposta, fecha a recuperação e não a reabre', async () => {
  const fx = recoveryFixture();
  const t = setup({ purchases: fx.purchases, transactions: fx.transactions });
  t.proposals.writeOpenInstallments(fx.open);
  await t.reconciler.sync();
  assert.ok(t.reconciler.list().some(proposal => proposal.orderId === 'mp900'));
  t.state.cancelled = ['mp900'];
  await t.reconciler.sync();
  assert.ok(!t.reconciler.list().some(proposal => proposal.orderId === 'mp900'));
  assert.deepEqual(t.proposals.readOpenInstallments().map(entry => entry.id), []);
  assert.deepEqual(t.proposals.readClosedInstallments().map(entry => entry.id), ['mp900']);
  await t.reconciler.sync();
  assert.ok(!t.reconciler.list().some(proposal => proposal.orderId === 'mp900'));
  assert.ok(Date.parse(t.state.searches.at(-1)) >= Date.parse(new Date(NOW - 60 * DAY).toISOString()));
});
