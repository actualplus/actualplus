'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { operate } = require('../integrations/mercado-livre-store');
const { createProposalStore } = require('../integrations/mercado-livre-proposals');
const { createReconciler, syncSafely } = require('../integrations/mercado-livre-reconcile');

const NOW = Date.parse('2026-10-10T12:00:00.000Z');
const DAY = 86400000;

function purchase(id, overrides = {}) {
  return { id, date: '2026-10-03T21:15:00.000-03:00', titles: ['Fone de ouvido'],
    payments: [{ index: 0, totalPaidCents: 15990, installments: 1, installmentCents: 15990 }], ...overrides };
}
/** @param {string} id @param {string} date @param {number} cents @param {string | Record<string, any>} [text] */
function debit(id, date, cents, text = '') { return { id, accountId: 'a1', accountName: 'Conta Corrente', date, amount: -cents, ...(typeof text === 'string' ? { text } : text) }; }
function keyedPayment(id, totalPaidCents, overrides = {}) {
  return { index: 0, key: `p${id}`, id, totalPaidCents, installments: 1, installmentCents: totalPaidCents, ...overrides };
}

function setup({ purchases = [], transactions = [], stoppedBy = null, resumeFrom = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meli-prop-'));
  const state = { purchases, transactions, stoppedBy, resumeFrom, searches: [], ordersSearches: [], writes: [], connected: true };
  const service = { status: () => ({ connected: state.connected }),
    listPurchases: async query => {
      state.searches.push(query.since);
      state.ordersSearches.push(query.ordersSince);
      return { purchases: state.purchases, ineligibleIds: state.ineligibleIds ?? [], stoppedBy: state.stoppedBy,
        resumeFrom: state.resumeFrom ?? query.since };
    } };
  const actual = { listDebits: async () => state.transactions,
    applyDescriptions: async items => {
      if (state.slow) await state.slow;
      state.writes.push(items);
      return { applied: items.map(item => item.id), skipped: [], dryRun: state.dryRun === true,
        ...(state.syncPending ? { syncPending: true } : {}) };
    } };
  operate(dir, true, 'MELI_STORAGE_ERROR', () => {}); // a conexão (settings) já criou o SQLite; as propostas só o usam
  const proposals = createProposalStore(dir);
  const reconciler = createReconciler({ getService: () => (state.service === null ? null : service),
    proposals, actual, now: () => NOW });
  return { state, reconciler, proposals, dir };
}

test('match único vira proposta pendente com sugestão automática', async () => {
  const { reconciler } = setup({ purchases: [purchase('1')], transactions: [debit('t1', '2026-10-05', 15990)] });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.equal(proposal.orderId, '1');
  assert.equal(proposal.status, 'unico');
  assert.equal(proposal.description, 'Fone de ouvido');
  assert.deepEqual(proposal.slots[0].candidates.map(c => [c.transactionId, c.suggested, c.amountCents]),
    [['t1', true, 15990]]);
});

test('dois lançamentos iguais ficam ambíguos, com lista e sem pré-seleção', async () => {
  const { reconciler } = setup({ purchases: [purchase('1')],
    transactions: [debit('t1', '2026-10-04', 15990), debit('t2', '2026-10-05', 15990)] });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.equal(proposal.status, 'ambiguo');
  assert.equal(proposal.slots[0].candidates.length, 2);
  assert.ok(proposal.slots[0].candidates.every(c => c.suggested === false));
});

test('sem match não gera proposta', async () => {
  const { reconciler } = setup({ purchases: [purchase('1')], transactions: [debit('t1', '2026-10-05', 1)] });
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('parcelado 3x gera um slot por parcela com arredondamento', async () => {
  const order = purchase('2', { payments: [{ index: 0, totalPaidCents: 10000, installments: 3, installmentCents: 3333 }] });
  const txs = [debit('p1', '2026-10-28', 3333), debit('p2', '2026-11-27', 3334), debit('p3', '2026-12-02', 3332)]
    .map((item, index) => ({ ...item, installment: { number: index + 1, total: 3 } }));
  const { reconciler } = setup({ purchases: [order], transactions: txs });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.equal(proposal.status, 'unico');
  assert.deepEqual(proposal.slots.map(s => s.candidates[0].transactionId), ['p1', 'p2', 'p3']);
});

test('idempotente: rodar duas vezes não duplica propostas', async () => {
  const { reconciler, dir } = setup({ purchases: [purchase('1')], transactions: [debit('t1', '2026-10-05', 15990)] });
  await reconciler.sync();
  await reconciler.sync();
  assert.equal(reconciler.list().length, 1);
  assert.equal(reconciler.list()[0].slots[0].candidates.length, 1);
  assert.ok(fs.existsSync(path.join(dir, 'actualplus.sqlite')));
});

test('proposta pendente some quando o lançamento deixa de casar', async () => {
  const { reconciler, state } = setup({ purchases: [purchase('1')], transactions: [debit('t1', '2026-10-05', 15990)] });
  await reconciler.sync();
  state.transactions = [];
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('aplicar grava a descrição breve, marca aplicada e não volta a ser proposta', async () => {
  const { reconciler, state } = setup({ purchases: [purchase('1', { titles: ['  Fone   de\nouvido  '] })],
    transactions: [debit('t1', '2026-10-05', 15990, 'MERCADOLIVRE')] });
  await reconciler.sync();
  const result = await reconciler.apply({ orderId: '1', transactionIds: ['t1'] });
  assert.deepEqual(result.applied, ['t1']);
  assert.deepEqual(state.writes, [[{ id: 't1', description: 'Fone de ouvido', expectedAmount: -15990, accountId: 'a1' }]]);
  assert.deepEqual(reconciler.list(), []);
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('aplicar em ambíguo exige escolha e descarta as demais opções do mesmo slot', async () => {
  const { reconciler, state } = setup({ purchases: [purchase('1')],
    transactions: [debit('t1', '2026-10-04', 15990), debit('t2', '2026-10-05', 15990)] });
  await reconciler.sync();
  await reconciler.apply({ orderId: '1', transactionIds: ['t2'] });
  assert.deepEqual(state.writes[0].map(item => item.id), ['t2']);
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

test('aplicar recusa lançamento fora da proposta, vazio ou dois do mesmo slot', async () => {
  const { reconciler, state } = setup({ purchases: [purchase('1')],
    transactions: [debit('t1', '2026-10-04', 15990), debit('t2', '2026-10-05', 15990)] });
  await reconciler.sync();
  await assert.rejects(reconciler.apply({ orderId: '1', transactionIds: ['zzz'] }), { message: 'MELI_REQUEST_INVALID' });
  await assert.rejects(reconciler.apply({ orderId: '1', transactionIds: [] }), { message: 'MELI_REQUEST_INVALID' });
  await assert.rejects(reconciler.apply({ orderId: '1', transactionIds: ['t1', 't2'] }), { message: 'MELI_REQUEST_INVALID' });
  await assert.rejects(reconciler.apply({ orderId: '9', transactionIds: ['t1'] }), { message: 'MELI_PROPOSAL_NOT_FOUND' });
  assert.deepEqual(state.writes, []);
  assert.equal(reconciler.list().length, 1);
});

test('em dry-run nada é marcado como aplicado', async () => {
  const { reconciler, state } = setup({ purchases: [purchase('1')], transactions: [debit('t1', '2026-10-05', 15990)] });
  state.dryRun = true;
  await reconciler.sync();
  const result = await reconciler.apply({ orderId: '1', transactionIds: ['t1'] });
  assert.equal(result.dryRun, true);
  assert.equal(reconciler.list().length, 1);
});

test('sincronização pendente ainda marca os aplicados e tira a proposta da lista', async () => {
  const { reconciler, state } = setup({ purchases: [purchase('1')], transactions: [debit('t1', '2026-10-05', 15990)] });
  state.syncPending = true;
  await reconciler.sync();
  const result = await reconciler.apply({ orderId: '1', transactionIds: ['t1'] });
  assert.equal(result.syncPending, true);
  assert.deepEqual(state.writes.map(items => items.map(item => item.id)), [['t1']]);
  assert.deepEqual(reconciler.list(), []);
});

test('descartar impede que o mesmo pedido e lançamento voltem', async () => {
  const { reconciler } = setup({ purchases: [purchase('1')], transactions: [debit('t1', '2026-10-05', 15990)] });
  await reconciler.sync();
  assert.deepEqual(await reconciler.dismiss({ orderId: '1' }), { dismissed: 1 });
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
  await assert.rejects(reconciler.dismiss({ orderId: '1' }), { message: 'MELI_PROPOSAL_NOT_FOUND' });
});

test('primeira execução busca os últimos 60 dias; a seguinte parte da última conclusão menos 60 dias', async () => {
  const { reconciler, state } = setup();
  await reconciler.sync();
  assert.equal(state.searches[0], new Date(NOW - 60 * DAY).toISOString());
  await reconciler.sync();
  assert.equal(state.searches[1], new Date(NOW - 60 * DAY).toISOString());
});

test('parada por limite de taxa grava o ponto de retomada e a próxima execução parte dele', async () => {
  const { reconciler, state } = setup({ purchases: [purchase('1')], transactions: [debit('t1', '2026-10-05', 15990)],
    stoppedBy: 'MELI_RATE_LIMITED', resumeFrom: '2026-10-03T21:15:00.000-03:00' });
  const first = await reconciler.sync();
  assert.equal(first.stoppedBy, 'MELI_RATE_LIMITED');
  assert.equal(reconciler.list().length, 1);
  state.stoppedBy = null;
  await reconciler.sync();
  assert.equal(state.searches[1], '2026-10-03T21:15:00.000-03:00');
});

test('ao retomar, os pedidos seguem pela janela completa e só os pagamentos partem do ponto guardado', async () => {
  const { reconciler, state } = setup({ stoppedBy: 'MELI_RATE_LIMITED', resumeFrom: '2026-10-03T21:15:00.000-03:00' });
  await reconciler.sync();
  state.stoppedBy = null;
  await reconciler.sync();
  assert.equal(state.searches[1], '2026-10-03T21:15:00.000-03:00');
  assert.equal(state.ordersSearches[1], new Date(NOW - 60 * DAY).toISOString());
  assert.equal(state.ordersSearches[1], state.ordersSearches[0]);
});

test('sem integração conectada não consulta nada', async () => {
  const { reconciler, state } = setup();
  state.connected = false;
  assert.deepEqual(await reconciler.sync(), { status: 'skipped' });
  state.service = null;
  assert.deepEqual(await reconciler.sync(), { status: 'skipped' });
  assert.deepEqual(state.searches, []);
});

test('falha do Mercado Livre não quebra a sincronização: devolve só o código', async () => {
  const failing = { sync: async () => { throw new Error('MELI_UPSTREAM_ERROR secret-token-123'); } };
  const known = { sync: async () => { throw new Error('MELI_UPSTREAM_ERROR'); } };
  assert.deepEqual(await syncSafely(known), { status: 'failed', code: 'MELI_UPSTREAM_ERROR' });
  assert.deepEqual(await syncSafely(failing), { status: 'failed', code: 'MELI_INTERNAL_ERROR' });
  assert.deepEqual(await syncSafely({ sync: async () => ({ status: 'skipped' }) }), { status: 'skipped' });
});

test('mesmo lançamento candidato de dois pedidos: aplicar um invalida o outro e recusa a segunda escrita', async () => {
  const { reconciler, state } = setup({ purchases: [purchase('1'), purchase('2')],
    transactions: [debit('t1', '2026-10-05', 15990), debit('t2', '2026-10-05', 15990)] });
  await reconciler.sync();
  await reconciler.apply({ orderId: '1', transactionIds: ['t1'] });
  const [other] = reconciler.list();
  assert.equal(other.orderId, '2');
  assert.deepEqual(other.slots[0].candidates.map(c => c.transactionId), ['t2']);
  await assert.rejects(reconciler.apply({ orderId: '2', transactionIds: ['t1'] }),
    { message: 'MELI_TRANSACTION_ALREADY_APPLIED' });
  assert.deepEqual(state.writes.map(items => items.map(item => item.id)), [['t1']]);
});

test('débito igual importado depois não repropõe vaga concluída; parcela aberta continua proposta', async () => {
  const single = setup({ purchases: [purchase('1')], transactions: [debit('t1', '2026-10-05', 15990)] });
  await single.reconciler.sync();
  await single.reconciler.apply({ orderId: '1', transactionIds: ['t1'] });
  single.state.transactions = [debit('t1', '2026-10-05', 15990), debit('t2', '2026-10-06', 15990)];
  await single.reconciler.sync();
  assert.deepEqual(single.reconciler.list(), []);

  const order = purchase('2', { payments: [{ index: 0, totalPaidCents: 10000, installments: 3, installmentCents: 3333 }] });
  const part = (number, total = 3) => ({ installment: { number, total } });
  const parcels = setup({ purchases: [order], transactions: [debit('p1', '2026-10-28', 3333, part(1))] });
  await parcels.reconciler.sync();
  await parcels.reconciler.apply({ orderId: '2', transactionIds: ['p1'] });
  parcels.state.transactions = [debit('p1', '2026-10-28', 3333, part(1)), debit('p2', '2026-11-27', 3334, part(2))];
  await parcels.reconciler.sync();
  const [proposal] = parcels.reconciler.list();
  assert.deepEqual(proposal.slots.map(s => [s.slot, s.candidates[0].transactionId]), [['0.2', 'p2']]);
});

test('pedido cancelado ou estornado perde a proposta pendente; a aplicada fica como histórico', async () => {
  const { reconciler, state, proposals } = setup({ purchases: [purchase('1'), purchase('2')],
    transactions: [debit('t1', '2026-10-05', 15990), debit('t2', '2026-10-05', 15990)] });
  await reconciler.sync();
  await reconciler.apply({ orderId: '1', transactionIds: ['t1'] });
  state.purchases = [];
  state.ineligibleIds = ['1', '2'];
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
  assert.deepEqual([...proposals.exclusions().applied], ['t1']);
  await assert.rejects(reconciler.apply({ orderId: '2', transactionIds: ['t2'] }), { message: 'MELI_PROPOSAL_NOT_FOUND' });
});

test('dois pagamentos iguais com dois débitos iguais: as duas vagas aplicam com lançamentos distintos', async () => {
  const order = purchase('3', { payments: [
    { index: 0, totalPaidCents: 5000, installments: 1, installmentCents: 5000 },
    { index: 1, totalPaidCents: 5000, installments: 1, installmentCents: 5000 }] });
  const { reconciler, state, proposals } = setup({ purchases: [order],
    transactions: [debit('t1', '2026-10-04', 5000), debit('t2', '2026-10-05', 5000)] });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.equal(proposal.slots.length, 2);
  assert.ok(proposal.slots.every(slot => slot.candidates.length === 2));
  await reconciler.apply({ orderId: '3', transactionIds: ['t1', 't2'] });
  assert.deepEqual(state.writes[0].map(item => item.id), ['t1', 't2']);
  assert.deepEqual(proposals.pending(), []);
});

test('aplicar um dos dois débitos iguais deixa o outro disponível para a vaga restante', async () => {
  const order = purchase('3', { payments: [
    { index: 0, totalPaidCents: 5000, installments: 1, installmentCents: 5000 },
    { index: 1, totalPaidCents: 5000, installments: 1, installmentCents: 5000 }] });
  const { reconciler, proposals } = setup({ purchases: [order],
    transactions: [debit('t1', '2026-10-04', 5000), debit('t2', '2026-10-05', 5000)] });
  await reconciler.sync();
  await reconciler.apply({ orderId: '3', transactionIds: ['t1'] });
  const pending = proposals.pending();
  assert.deepEqual(pending.map(row => [row.slot, row.transactionId]), [['1', 't2']]);
});

test('o mesmo lançamento não resolve duas vagas', async () => {
  const order = purchase('3', { payments: [
    { index: 0, totalPaidCents: 5000, installments: 1, installmentCents: 5000 },
    { index: 1, totalPaidCents: 5000, installments: 1, installmentCents: 5000 }] });
  const { reconciler } = setup({ purchases: [order], transactions: [debit('t1', '2026-10-04', 5000)] });
  await reconciler.sync();
  await assert.rejects(reconciler.apply({ orderId: '3', transactionIds: ['t1', 't1'] }), /MELI_REQUEST_INVALID/);
});

function conexaoLegada(dir, sql) {
  fs.mkdirSync(path.join(dir, 'mercado-livre'), { recursive: true });
  const Database = require('better-sqlite3');
  const db = new Database(path.join(dir, 'mercado-livre', 'connection.sqlite'));
  db.exec(sql);
  db.close();
}

test('migra o SQLite antigo da conexão sem perder propostas', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meli-mig-'));
  conexaoLegada(dir, `CREATE TABLE proposals (
    order_id TEXT NOT NULL, transaction_id TEXT NOT NULL, slot TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pendente', 'aplicada', 'descartada')),
    suggested INTEGER NOT NULL DEFAULT 0, order_title TEXT NOT NULL, description TEXT NOT NULL,
    order_date TEXT NOT NULL, expected_cents INTEGER NOT NULL, tx_date TEXT NOT NULL,
    tx_amount_cents INTEGER NOT NULL, tx_label TEXT NOT NULL, PRIMARY KEY (order_id, transaction_id));
    INSERT INTO proposals VALUES ('9', 't1', '0', 'pendente', 1, 'T', 'D', '2026-10-03', 5000, '2026-10-04', 5000, '');`);
  const store = createProposalStore(dir);
  assert.deepEqual(store.pending().map(row => [row.orderId, row.slot, row.transactionId]), [['9', '0', 't1']]);
  store.save([{ orderId: '9', rows: ['0', '1'].map(slot => ({ orderId: '9', transactionId: 't1', slot, suggested: false,
    orderTitle: 'T', description: 'D', orderDate: '2026-10-03', expectedCents: 5000, txDate: '2026-10-04',
    txAmountCents: 5000, txLabel: '', accountName: 'Conta Corrente' })) }]);
  assert.equal(store.pending().length, 2);
  assert.equal(createProposalStore(dir).pending().length, 2);
  assert.ok(fs.existsSync(path.join(dir, 'mercado-livre', 'connection.sqlite')), 'o arquivo antigo fica no lugar');
});

test('cada candidato devolve o nome da conta do lançamento', async () => {
  const { reconciler } = setup({ purchases: [purchase('1')], transactions: [debit('t1', '2026-10-05', 15990)] });
  await reconciler.sync();
  assert.equal(reconciler.list()[0].slots[0].candidates[0].accountName, 'Conta Corrente');
});

test('migra a tabela sem a coluna de conta: propostas antigas ficam com nome vazio', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meli-mig2-'));
  conexaoLegada(dir, `CREATE TABLE proposals (
    order_id TEXT NOT NULL, transaction_id TEXT NOT NULL, slot TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pendente', 'aplicada', 'descartada')),
    suggested INTEGER NOT NULL DEFAULT 0, order_title TEXT NOT NULL, description TEXT NOT NULL,
    order_date TEXT NOT NULL, expected_cents INTEGER NOT NULL, tx_date TEXT NOT NULL,
    tx_amount_cents INTEGER NOT NULL, tx_label TEXT NOT NULL, PRIMARY KEY (order_id, slot, transaction_id));
    INSERT INTO proposals VALUES ('9', 't1', '0', 'pendente', 1, 'T', 'D', '2026-10-03', 5000, '2026-10-04', 5000, '');`);
  assert.deepEqual(createProposalStore(dir).pending().map(row => row.accountName), ['']);
  // Segunda abertura: a migração roda uma vez e não perde a proposta.
  assert.equal(createProposalStore(dir).pending().length, 1);
});

test('duas compras de mesmo valor em lotes diferentes ficam ambíguas, sem o mesmo débito sugerido', async () => {
  const { state, reconciler } = setup({ purchases: [purchase('1')], transactions: [debit('t1', '2026-10-05', 15990)],
    stoppedBy: 'rate_limit' });
  await reconciler.sync();
  assert.equal(reconciler.list()[0].status, 'unico');
  state.purchases = [purchase('2')];
  state.stoppedBy = null;
  await reconciler.sync();
  const proposals = reconciler.list();
  assert.deepEqual(proposals.map(p => [p.orderId, p.status]), [['1', 'ambiguo'], ['2', 'ambiguo']]);
  assert.ok(proposals.every(p => p.slots[0].candidates.every(c => c.suggested === false)));
});

test('a vaga leva o total de parcelas do pagamento', async () => {
  const payments = [{ index: 0, totalPaidCents: 100000, installments: 10, installmentCents: 10000 }];
  const { reconciler } = setup({ purchases: [purchase('1', { payments })], transactions: [debit('t1', '2026-10-05', 10000)] });
  await reconciler.sync();
  const [proposal] = reconciler.list();
  assert.deepEqual(proposal.slots.map(s => [s.slot, s.installments]), [['0.1', 10]]);
});

test('2x R$ 50 com só t1 aplicado mantém t2 proposto para a vaga 2 após nova sincronização', async () => {
  const order = purchase('3', { payments: [
    { index: 0, totalPaidCents: 5000, installments: 1, installmentCents: 5000 },
    { index: 1, totalPaidCents: 5000, installments: 1, installmentCents: 5000 }] });
  const { reconciler, proposals } = setup({ purchases: [order],
    transactions: [debit('t1', '2026-10-04', 5000), debit('t2', '2026-10-05', 5000)] });
  await reconciler.sync();
  await reconciler.apply({ orderId: '3', transactionIds: ['t1'] });
  await reconciler.sync();
  assert.deepEqual(proposals.pending().map(row => [row.slot, row.transactionId]), [['1', 't2']]);
});

test('descartar o pedido segue valendo por vaga: o mesmo lançamento não volta', async () => {
  const { reconciler, proposals } = setup({ purchases: [purchase('1')], transactions: [debit('t1', '2026-10-05', 15990)] });
  await reconciler.sync();
  await reconciler.dismiss({ orderId: '1' });
  await reconciler.sync();
  assert.deepEqual(proposals.pending(), []);
});

test('reset coordenado: aplicar em curso termina antes, não recria o banco e as leituras seguintes funcionam', async () => {
  /** @type {(value?: any) => void} */
  let release = () => {};
  const { reconciler, proposals, state, dir } = setup({ purchases: [purchase('1')], transactions: [debit('t1', '2026-10-05', 15990)] });
  state.slow = new Promise(resolve => { release = resolve; });
  await reconciler.sync();
  const { limparConexao } = require('../integrations/mercado-livre-store');
  const applying = reconciler.apply({ orderId: '1', transactionIds: ['t1'] });
  let resetDone = false;
  const resetting = reconciler.exclusive(async () => {
    limparConexao(dir, 'mercado-livre');
    resetDone = true;
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(resetDone, false);
  release();
  await applying;
  await resetting;
  assert.deepEqual(proposals.pending(), []);
  assert.deepEqual(reconciler.list(), []);
  assert.ok(fs.existsSync(path.join(dir, 'actualplus.sqlite')));
});

test('escritas usam o banco único e não recriam o SQLite da conexão', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meli-prop-'));
  const proposals = createProposalStore(dir);
  proposals.markApplied('1', [{ transactionId: 't1', slot: '0' }]);
  proposals.writeCursor({ completedAt: 1 });
  assert.deepEqual(proposals.readCursor(), { completedAt: 1 });
  assert.ok(fs.existsSync(path.join(dir, 'actualplus.sqlite')));
  assert.ok(!fs.existsSync(path.join(dir, 'connection.sqlite')));
});

test('disputa com a Amazon continua na sincronização seguinte do Mercado Livre: segue ambíguo', async () => {
  const amazon = setup().proposals;
  amazon.save([{ orderId: '702-1', rows: [{ orderId: '702-1', transactionId: 't1', slot: '0', suggested: true,
    orderTitle: 'x', description: 'x', orderDate: '2026-10-03', expectedCents: 15990, txDate: '2026-10-05',
    txAmountCents: 15990, txLabel: '', accountName: '' }] }]);
  const { state, dir } = setup({ purchases: [purchase('1')], transactions: [debit('t1', '2026-10-05', 15990)] });
  const withOthers = createReconciler({ getService: () => ({ status: () => ({ connected: true }),
    listPurchases: async query => ({ purchases: state.purchases, stoppedBy: null, resumeFrom: query.since }) }),
  proposals: createProposalStore(dir), actual: { listDebits: async () => state.transactions }, now: () => NOW, others: [amazon] });
  await withOthers.sync();
  await withOthers.sync();
  assert.equal(withOthers.list()[0].status, 'ambiguo');
  assert.equal(withOthers.list()[0].slots[0].candidates[0].suggested, false);
});

test('banco com oito conclusões antigas por pedido do ML não reabre nenhuma vaga da cobrança do Mercado Pago', async () => {
  const { dir, reconciler, state } = setup();
  createProposalStore(dir).pending();
  const rows = [
    ['1', '0', 't1', 0, 5000, 5000],
    ['2', '0.1', 't21', 2, 2500, 2500], ['2', '0.2', 't22', 2, 2500, 2500, '2026-11-05'],
    ['3', '0.1', 't31', 3, 3000, 3000], ['3', '0.2', 't32', 3, 3000, 3000, '2026-11-05'],
    ['3', '0.3', 't33', 3, 3000, 3000, '2026-12-05'],
    ['4', '0', 't4', 2, 2500, 5000],
    ['5', '0', 't5', 3, 3000, 9000],
  ];
  operate(dir, false, 'MELI_STORAGE_ERROR', db => {
    const insert = db.prepare(`INSERT INTO meli_proposals(order_id, transaction_id, slot, state, order_title,
      description, order_date, expected_cents, tx_date, tx_amount_cents, tx_label, installments)
      VALUES (?, ?, ?, 'aplicada', 'T', 'D', '2026-10-03', ?, ?, ?, '', ?)`);
    for (const [order, slot, tx, installments, expected, amount, date = '2026-10-05'] of rows) {
      insert.run(order, tx, slot, expected, date, amount, installments);
    }
  });
  state.purchases = [
    purchase('mp11', { orderIds: ['1'], payments: [keyedPayment('11', 5000)] }),
    purchase('mp22', { orderIds: ['2'], payments: [keyedPayment('22', 5000, { installments: 2, installmentCents: 2500 })] }),
    purchase('mp33', { orderIds: ['3'], payments: [keyedPayment('33', 9000, { installments: 3, installmentCents: 3000 })] }),
    purchase('mp44', { orderIds: ['4'], payments: [keyedPayment('44', 5000, { installments: 2, installmentCents: 2500 })] }),
    purchase('mp55', { orderIds: ['5'], payments: [keyedPayment('55', 9000, { installments: 3, installmentCents: 3000 })] }),
  ];
  state.transactions = [
    debit('d1', '2026-10-05', 5000),
    debit('d21', '2026-10-06', 2500), debit('d22', '2026-11-05', 2500),
    debit('d31', '2026-10-06', 3000), debit('d32', '2026-11-05', 3000), debit('d33', '2026-12-05', 3000),
    debit('d41', '2026-10-06', 2500), debit('d42', '2026-11-05', 2500),
    debit('d51', '2026-10-06', 3000), debit('d52', '2026-11-05', 3000), debit('d53', '2026-12-05', 3000),
  ];
  await reconciler.sync();
  assert.deepEqual(reconciler.list(), []);
});

/** Grava uma conclusão antiga (por pedido do ML) com o lançamento aplicado. */
function seedApplied(dir, orderId, transactionId, txDate, cents) {
  operate(dir, false, 'MELI_STORAGE_ERROR', db => db.prepare(`INSERT INTO meli_proposals(order_id, transaction_id, slot, state,
    order_title, description, order_date, expected_cents, tx_date, tx_amount_cents, tx_label, installments)
    VALUES (?, ?, '0', 'aplicada', 'T', 'D', '2026-10-03', ?, ?, ?, '', 1)`).run(orderId, transactionId, cents, txDate, cents));
}

test('um débito antigo aplicado conclui só uma de duas cobranças de mesmo valor do mesmo pedido', async () => {
  const { dir, reconciler, state, proposals } = setup();
  createProposalStore(dir).pending();
  seedApplied(dir, '1', 't1', '2026-10-05', 5000);
  state.purchases = [
    purchase('mp11', { orderIds: ['1'], payments: [keyedPayment('11', 5000)] }),
    purchase('mp22', { orderIds: ['1'], date: '2026-10-04T10:00:00.000-03:00', payments: [keyedPayment('22', 5000)] }),
  ];
  state.transactions = [debit('d1', '2026-10-05', 5000)];
  await reconciler.sync();
  assert.deepEqual(proposals.pending().map(row => row.orderId).sort(), ['mp11']);
});

test('empate entre cobranças candidatas do mesmo débito antigo não conclui nenhuma', async () => {
  const { dir, reconciler, state, proposals } = setup();
  createProposalStore(dir).pending();
  seedApplied(dir, '1', 't1', '2026-10-05', 5000);
  state.purchases = [
    purchase('mp11', { orderIds: ['1'], payments: [keyedPayment('11', 5000)] }),
    purchase('mp22', { orderIds: ['1'], payments: [keyedPayment('22', 5000)] }),
  ];
  state.transactions = [debit('d1', '2026-10-05', 5000)];
  await reconciler.sync();
  const rows = proposals.pending();
  assert.deepEqual([...new Set(rows.map(row => row.orderId))].sort(), ['mp11', 'mp22']);
});
