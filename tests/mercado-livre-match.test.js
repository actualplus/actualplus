'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { matchPurchases, briefDescription } = require('../integrations/mercado-livre-match');

const NONE = { resolved: new Set(), applied: new Set(), completed: new Set() };

function purchase(overrides = {}) {
  return { id: '1001', date: '2026-10-03T21:15:00.000-03:00', titles: ['Fone de ouvido'],
    payments: [{ index: 0, totalPaidCents: 15990, installments: 1, installmentCents: 15990 }],
    ...overrides };
}
function debit(id, date, cents, text = '') {
  return { id, accountId: 'a1', date, amount: -cents, text };
}
function run(purchases, txs, excluded = NONE) {
  return matchPurchases({ purchases, transactions: txs, excluded });
}

test('1x: um lançamento com o valor pago dentro de 5 dias é match único', () => {
  const [result] = run([purchase()], [debit('t1', '2026-10-05', 15990), debit('t2', '2026-10-05', 9900)]);
  assert.equal(result.status, 'unico');
  assert.deepEqual(result.slots.map(s => [s.candidates.map(c => c.id), s.pick]), [[['t1'], 't1']]);
});

test('1x: fora da janela de 0 a +5 dias não casa', () => {
  const txs = [debit('antes', '2026-10-02', 15990), debit('depois', '2026-10-09', 15990)];
  assert.equal(run([purchase()], txs)[0].status, 'sem_match');
  assert.equal(run([purchase()], [debit('limite', '2026-10-08', 15990)])[0].status, 'unico');
});

test('1x: crédito (valor positivo) nunca é candidato', () => {
  const credit = { id: 'c', accountId: 'a1', date: '2026-10-04', amount: 15990, text: '' };
  assert.equal(run([purchase()], [credit])[0].status, 'sem_match');
});

test('dois lançamentos de mesmo valor são ambíguos, sem pré-seleção', () => {
  const [result] = run([purchase()], [debit('t1', '2026-10-04', 15990), debit('t2', '2026-10-05', 15990)]);
  assert.equal(result.status, 'ambiguo');
  assert.equal(result.slots[0].pick, null);
  assert.deepEqual(result.slots[0].candidates.map(c => c.id).sort(), ['t1', 't2']);
});

test('prefere lançamento com MERCADO no texto quando há empate de valor', () => {
  const txs = [debit('outro', '2026-10-04', 15990, 'LOJA X'), debit('ml', '2026-10-04', 15990, 'MERCADOLIVRE*FONE')];
  const [result] = run([purchase()], txs);
  assert.equal(result.status, 'unico');
  assert.equal(result.slots[0].pick, 'ml');
});

test('sem texto de Mercado Livre o lançamento ainda casa (preferência não é exigência)', () => {
  assert.equal(run([purchase()], [debit('t1', '2026-10-04', 15990, 'PADARIA')])[0].status, 'unico');
});

test('parcelado 3x: uma parcela por mês, com tolerância de 1 centavo', () => {
  const order = purchase({ payments: [{ index: 0, totalPaidCents: 10000, installments: 3, installmentCents: 3333 }] });
  const txs = [debit('p1', '2026-10-28', 3333), debit('p2', '2026-11-27', 3334), debit('p3', '2026-12-01', 3332)];
  const [result] = run([order], txs);
  assert.equal(result.status, 'unico');
  assert.deepEqual(result.slots.map(s => s.pick), ['p1', 'p2', 'p3']);
});

test('parcelado: parcelas futuras ainda sem lançamento não impedem o match das existentes', () => {
  const order = purchase({ payments: [{ index: 0, totalPaidCents: 10000, installments: 3, installmentCents: 3333 }] });
  const [result] = run([order], [debit('p1', '2026-10-28', 3333)]);
  assert.equal(result.status, 'unico');
  assert.deepEqual(result.slots.map(s => s.pick), ['p1']);
});

test('parcelado: mesma parcela com dois lançamentos no mês é ambígua', () => {
  const order = purchase({ payments: [{ index: 0, totalPaidCents: 10000, installments: 3, installmentCents: 3333 }] });
  const [result] = run([order], [debit('a', '2026-10-10', 3333), debit('b', '2026-10-20', 3333)]);
  assert.equal(result.status, 'ambiguo');
});

test('sem nenhum candidato o resultado é sem_match', () => {
  assert.equal(run([purchase()], [])[0].status, 'sem_match');
});

test('trio pedido+vaga+lançamento já aplicado ou descartado não volta; outra vaga segue elegível', () => {
  const txs = [debit('t1', '2026-10-05', 15990)];
  assert.equal(run([purchase()], txs, { ...NONE, resolved: new Set(['1001:0:t1']) })[0].status, 'sem_match');
  assert.equal(run([purchase()], txs, { ...NONE, resolved: new Set(['1001:9:t1']) })[0].status, 'unico');
});

test('lançamento já aplicado a outro pedido não é candidato', () => {
  const txs = [debit('t1', '2026-10-05', 15990)];
  assert.equal(run([purchase()], txs, { ...NONE, applied: new Set(['t1']) })[0].status, 'sem_match');
});

test('lançamento para dois pedidos iguais vira candidato dos dois: a exclusividade é decidida na leitura global', () => {
  const results = run([purchase({ id: '1' }), purchase({ id: '2' })], [debit('t1', '2026-10-05', 15990)]);
  assert.deepEqual(results.map(r => r.slots[0].candidates.map(c => c.id)), [['t1'], ['t1']]);
});

test('pagamento com mais de um pagamento aprovado casa cada um', () => {
  const order = purchase({ payments: [
    { index: 0, totalPaidCents: 5000, installments: 1, installmentCents: 5000 },
    { index: 1, totalPaidCents: 2500, installments: 1, installmentCents: 2500 }] });
  const [result] = run([order], [debit('a', '2026-10-04', 5000), debit('b', '2026-10-04', 2500)]);
  assert.equal(result.status, 'unico');
  assert.deepEqual(result.slots.map(s => s.pick).sort(), ['a', 'b']);
});

test('descrição breve: espaços colapsados e controles removidos', () => {
  assert.equal(briefDescription(['  Fone \t de\n ouvido\u0007 '], 60), 'Fone de ouvido');
});

test('descrição breve: corta em 60 no limite de palavra com reticências', () => {
  const title = 'Smartphone Samsung Galaxy A55 5G 256GB 8GB RAM Tela 6.6 Preto Original';
  const result = briefDescription([title]);
  assert.ok(result.length <= 60, result);
  assert.ok(result.endsWith('…'));
  assert.equal(result, 'Smartphone Samsung Galaxy A55 5G 256GB 8GB RAM Tela 6.6…');
});

test('descrição breve: palavra única longa é cortada a seco em 60', () => {
  const result = briefDescription(['x'.repeat(100)]);
  assert.equal(result.length, 60);
  assert.ok(result.endsWith('…'));
});

test('descrição breve: título curto fica intacto', () => {
  assert.equal(briefDescription(['Cabo USB']), 'Cabo USB');
  assert.equal(briefDescription(['a'.repeat(60)]), 'a'.repeat(60));
});

test('descrição breve: vários itens acrescentam " +N" e continuam em até 60', () => {
  const long = 'Smartphone Samsung Galaxy A55 5G 256GB 8GB RAM Tela 6.6 Preto Original';
  const result = briefDescription([long, 'Capa', 'Película']);
  assert.ok(result.endsWith(' +2'), result);
  assert.ok(result.length <= 60, result);
  assert.equal(briefDescription(['Cabo USB', 'Capa']), 'Cabo USB +1');
});

test('descrição breve: título vazio vira texto padrão', () => {
  assert.equal(briefDescription(['  \n ']), 'Compra Mercado Livre');
  assert.equal(briefDescription([]), 'Compra Mercado Livre');
});

test('vaga concluída do pedido não gera candidato; outra vaga do mesmo pedido continua elegível', () => {
  const order = purchase({ payments: [{ index: 0, totalPaidCents: 10000, installments: 2, installmentCents: 5000 }] });
  const txs = [debit('p1', '2026-10-28', 5000), debit('p2', '2026-11-27', 5000)];
  const [result] = run([order], txs, { ...NONE, completed: new Set(['1001:0.1']) });
  assert.deepEqual(result.slots.map(slot => [slot.key, slot.pick]), [['0.2', 'p2']]);
});

