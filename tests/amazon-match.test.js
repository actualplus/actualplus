'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { matchPurchases, briefDescription } = require('../integrations/mercado-livre-match');
const { purchasesFromOrders } = require('../integrations/amazon-purchases');

const NONE = { resolved: new Set(), applied: new Set(), completed: new Set() };
const ID = '702-1111111-2222222';

const confirmed = (cents, label = 'total') => ({ label, cents, currency: 'BRL', source: label, confidence: 'confirmed' });
function order(overrides = {}) {
  const { detail, ...rest } = overrides;
  return { id: ID, date: { iso: '2026-10-03', source: 'Pedido realizado | 3 de outubro de 2026', confidence: 'confirmed' },
    detailError: null, detail: { id: ID, scope: 'order', products: [{ asin: 'B0CUPSTAN1', title: 'Copo térmico 1,2 L', confidence: 'confirmed' }],
      values: [confirmed(15990)], installments: { state: 'not_stated', entries: [] }, ...detail }, ...rest };
}
const installments = (count, amountCents, confidence = 'confirmed') => ({ state: 'explicit',
  entries: [{ count, amountCents, currency: 'BRL', source: `${count} x`, confidence }] });
const debit = (id, date, cents, text = '') => ({ id, accountId: 'a1', date, amount: -cents, text });
const run = (orders, txs, excluded = NONE) => matchPurchases({ purchases: purchasesFromOrders(orders), transactions: txs, excluded,
  preferredText: /AMAZON|AMZN/i });

test('adaptador: só pedido com data, escopo do pedido e total confirmados vira compra', () => {
  assert.equal(purchasesFromOrders([order()]).length, 1);
  assert.equal(purchasesFromOrders([order({ date: null })]).length, 0);
  assert.equal(purchasesFromOrders([order({ date: { iso: '2026-10-03', source: 's', confidence: 'candidate' } })]).length, 0);
  assert.equal(purchasesFromOrders([order({ detail: { scope: 'page' } })]).length, 0);
  assert.equal(purchasesFromOrders([order({ detail: { values: [{ ...confirmed(15990), confidence: 'candidate' }] } })]).length, 0);
  assert.equal(purchasesFromOrders([order({ detail: { values: [confirmed(15990, 'subtotal')] } })]).length, 0);
  assert.equal(purchasesFromOrders([order({ detail: { values: [confirmed(0)] } })]).length, 0);
  assert.equal(purchasesFromOrders([{ id: ID, date: order().date, detail: null, detailError: 'AMAZON_TIMEOUT' }]).length, 0);
});

test('adaptador: produtos e parcelas candidatos são ignorados; só os confirmados contam', () => {
  const [purchase] = purchasesFromOrders([order({ detail: {
    products: [{ asin: 'A', title: 'Item confirmado', confidence: 'confirmed' }, { asin: 'B', title: 'Item candidato', confidence: 'candidate' }],
    installments: installments(3, 5330, 'candidate') } })]);
  assert.deepEqual(purchase.titles, ['Item confirmado']);
  assert.equal(purchase.payments[0].installments, 1);
});

test('total do pedido: débito de valor igual até 5 dias depois é match único', () => {
  const [result] = run([order()], [debit('t1', '2026-10-05', 15990), debit('t2', '2026-10-05', 9900)]);
  assert.equal(result.status, 'unico');
  assert.deepEqual(result.slots.map(s => s.pick), ['t1']);
});

test('janela de data: 5 dias entra, 6 dias e antes do pedido não', () => {
  assert.equal(run([order()], [debit('t', '2026-10-08', 15990)])[0].status, 'unico');
  assert.equal(run([order()], [debit('t', '2026-10-09', 15990)])[0].status, 'sem_match');
  assert.equal(run([order()], [debit('t', '2026-10-02', 15990)])[0].status, 'sem_match');
});

test('parcelado: a 1ª parcela casa perto da data do pedido, as seguintes mês a mês, cada uma numa vaga', () => {
  const o = order({ detail: { installments: installments(3, 5330) } });
  const [result] = run([o], [debit('p1', '2026-10-04', 5330), debit('p2', '2026-11-04', 5330), debit('p3', '2026-12-04', 5330)]);
  assert.equal(result.status, 'unico');
  assert.deepEqual(result.slots.map(s => [s.key, s.pick, s.installments]), [['0.1', 'p1', 3], ['0.2', 'p2', 3], ['0.3', 'p3', 3]]);
});

test('parcelado: parcela fora da janela de 5 dias na 1ª vaga não casa, mas a 2ª em outro mês sim', () => {
  const o = order({ detail: { installments: installments(3, 5330) } });
  const [result] = run([o], [debit('longe', '2026-10-20', 5330), debit('p2', '2026-11-10', 5330)]);
  assert.deepEqual(result.slots.map(s => [s.key, s.pick]), [['0.2', 'p2']]);
});

test('virada de mês: pedido de 31/01 e débito único em 01/02 ocupa só a 1ª vaga, com pré-seleção', () => {
  const o = order({ date: { iso: '2026-01-31', source: 'Pedido', confidence: 'confirmed' }, detail: { installments: installments(3, 5330) } });
  const [result] = run([o], [debit('p1', '2026-02-01', 5330)]);
  assert.equal(result.status, 'unico');
  assert.deepEqual(result.slots.map(s => [s.key, s.pick]), [['0.1', 'p1']]);
});

test('virada de mês: fim de fevereiro vira março sem duplicar a vaga', () => {
  const o = order({ date: { iso: '2026-02-28', source: 'Pedido', confidence: 'confirmed' }, detail: { installments: installments(2, 5330) } });
  const [result] = run([o], [debit('p1', '2026-03-02', 5330)]);
  assert.deepEqual(result.slots.map(s => [s.key, s.pick]), [['0.1', 'p1']]);
});

test('virada de mês: com 3 parcelas cada débito mensal casa com uma única vaga', () => {
  const o = order({ date: { iso: '2026-01-31', source: 'Pedido', confidence: 'confirmed' }, detail: { installments: installments(3, 5330) } });
  const txs = [debit('p1', '2026-02-01', 5330), debit('p2', '2026-02-28', 5330), debit('p3', '2026-03-31', 5330)];
  const [result] = run([o], txs);
  assert.equal(result.status, 'unico');
  assert.deepEqual(result.slots.map(s => [s.key, s.pick]), [['0.1', 'p1'], ['0.2', 'p2'], ['0.3', 'p3']]);
});

test('parcelado: a 1ª vaga também aceita o total (cobrança à vista), e o débito é candidato de uma só vaga', () => {
  const o = order({ detail: { installments: installments(3, 5330) } });
  const [result] = run([o], [debit('total', '2026-10-04', 15990)]);
  assert.deepEqual(result.slots.map(s => [s.key, s.pick]), [['0.1', 'total']]);
});

test('parcelado: total e parcela na mesma janela ficam ambíguos, sem pré-seleção', () => {
  const o = order({ detail: { installments: installments(3, 5330) } });
  const [result] = run([o], [debit('total', '2026-10-04', 15990), debit('parcela', '2026-10-04', 5330)]);
  assert.equal(result.status, 'ambiguo');
  assert.equal(result.slots[0].pick, null);
  assert.deepEqual(result.slots[0].candidates.map(c => c.id).sort(), ['parcela', 'total']);
});

test('valor diferente do total e da parcela não casa', () => {
  const o = order({ detail: { installments: installments(3, 5330) } });
  assert.equal(run([o], [debit('t', '2026-10-04', 5340), debit('u', '2026-10-04', 10660)])[0].status, 'sem_match');
});

test('texto "Amazon" do lançamento desempata entre candidatos', () => {
  const [result] = run([order()], [debit('a', '2026-10-04', 15990, 'AMAZON BR'), debit('b', '2026-10-04', 15990, 'PADARIA')]);
  assert.equal(result.status, 'unico');
  assert.equal(result.slots[0].pick, 'a');
});

test('duplicidade entre fontes: lançamento já aplicado (ao Mercado Livre) não vira proposta', () => {
  const applied = { ...NONE, applied: new Set(['t1']) };
  assert.equal(run([order()], [debit('t1', '2026-10-04', 15990)], applied)[0].status, 'sem_match');
});

test('descrição curta: título da Amazon em até 60 caracteres e fallback próprio', () => {
  const long = 'Copo térmico de aço inoxidável com tampa e canudo reutilizável 1,2 litros preto';
  assert.ok(briefDescription([long], 60, 'Compra Amazon').length <= 60);
  assert.equal(briefDescription([], 60, 'Compra Amazon'), 'Compra Amazon');
  assert.equal(briefDescription([]), 'Compra Mercado Livre');
});
