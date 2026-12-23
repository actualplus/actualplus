'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { mergeLinks, suggestLinks, findConflicts, normalizeVinculos } = require('../actual/pluggy-links.js');

const ABERTAS = [
  { id: 'b1', name: 'Itaú Conta', syncSource: 'pluggyai', pluggyAccountId: 'p-itau' },
  { id: 'b2', name: 'Nubank Cartão 4321', syncSource: null, pluggyAccountId: null },
  { id: 'b3', name: 'Conta E', syncSource: 'simplefin', pluggyAccountId: 'sf-1' },
];

test('mergeLinks: sem vínculo do Actual+ usa só o vínculo do Actual', () => {
  assert.deepEqual(mergeLinks(ABERTAS, {}), [{ id: 'b1', name: 'Itaú Conta', pluggyId: 'p-itau', origin: 'actual' }]);
});

test('mergeLinks: vínculo do Actual+ vem primeiro e substitui o do Actual na mesma conta', () => {
  const r = mergeLinks(ABERTAS, { 'p-novo': 'b1', 'p-nu': 'b2' });
  assert.deepEqual(r.map(l => [l.id, l.pluggyId, l.origin]), [
    ['b1', 'p-novo', 'actualplus'], ['b2', 'p-nu', 'actualplus'],
  ]);
});

test('mergeLinks: vínculo para conta ausente ou fechada é ignorado, sem sumir o do Actual', () => {
  const r = mergeLinks(ABERTAS, { 'p-x': 'fantasma' });
  assert.deepEqual(r.map(l => l.id), ['b1']);
});

test('mergeLinks: conta com origem de outro provedor não vira Pluggy', () => {
  assert.equal(mergeLinks(ABERTAS, {}).some(l => l.id === 'b3'), false);
});

test('normalizeVinculos: descarta entradas inválidas e preserva as válidas', () => {
  assert.deepEqual(normalizeVinculos({ a: 'b', '': 'x', c: '', d: 5, e: null }), { a: 'b' });
  assert.deepEqual(normalizeVinculos(null), {});
  assert.deepEqual(normalizeVinculos([1]), {});
});

const PLUGGY = [
  { id: 'p-itau', institution: 'Itaú', type: 'BANK', last4: '1234' },
  { id: 'p-nu', institution: 'Nubank', type: 'CREDIT', last4: '4321' },
  { id: 'p-xx', institution: 'Banco Desconhecido', type: 'BANK', last4: '0000' },
];
const ORCAMENTO = [
  { id: 'b1', name: 'Itaú Conta', kind: 'bank' },
  { id: 'b2', name: 'Nubank Cartão 4321', kind: 'credit-card' },
  { id: 'b9', name: 'Dinheiro', kind: 'unknown' },
];

test('suggestLinks: o vínculo do Actual vira sugestão com origem "actual"', () => {
  const r = suggestLinks({
    pluggyAccounts: PLUGGY, budgetAccounts: ORCAMENTO, vinculos: {},
    actualLinks: [{ id: 'b1', pluggyId: 'p-itau' }],
  });
  assert.deepEqual(r['p-itau'], { budgetAccountId: 'b1', origin: 'actual' });
});

test('suggestLinks: sem vínculo no Actual usa instituição + tipo + final', () => {
  const r = suggestLinks({ pluggyAccounts: PLUGGY, budgetAccounts: ORCAMENTO, vinculos: {}, actualLinks: [] });
  assert.deepEqual(r['p-nu'], { budgetAccountId: 'b2', origin: 'heuristic' });
  assert.deepEqual(r['p-itau'], { budgetAccountId: 'b1', origin: 'heuristic' });
  assert.equal(r['p-xx'], undefined);
});

test('suggestLinks: tipo incompatível não sugere (cartão contra conta corrente)', () => {
  const r = suggestLinks({
    pluggyAccounts: [{ id: 'p', institution: 'Itaú', type: 'CREDIT', last4: '9' }],
    budgetAccounts: ORCAMENTO, vinculos: {}, actualLinks: [],
  });
  assert.equal(r.p, undefined);
});

test('suggestLinks: ambiguidade fica explícita (sem sugestão) e o final desempata', () => {
  const duas = [{ id: 'c1', name: 'Itaú Corrente 1234', kind: 'bank' }, { id: 'c2', name: 'Itaú Poupança 9999', kind: 'bank' }];
  const r = suggestLinks({ pluggyAccounts: [PLUGGY[0]], budgetAccounts: duas, vinculos: {}, actualLinks: [] });
  assert.deepEqual(r['p-itau'], { budgetAccountId: 'c1', origin: 'heuristic' });
  const semFinal = suggestLinks({ pluggyAccounts: [{ ...PLUGGY[0], last4: '0001' }], budgetAccounts: duas, vinculos: {}, actualLinks: [] });
  assert.equal(semFinal['p-itau'], undefined);
});

test('suggestLinks: uma conta do orçamento não é sugerida a duas contas Pluggy (1:1)', () => {
  const dois = [PLUGGY[0], { id: 'p-itau2', institution: 'Itaú', type: 'BANK', last4: '1234' }];
  const r = suggestLinks({ pluggyAccounts: dois, budgetAccounts: ORCAMENTO, vinculos: {}, actualLinks: [] });
  assert.equal(r['p-itau'], undefined);
  assert.equal(r['p-itau2'], undefined);
});

test('suggestLinks: vínculo já gravado no Actual+ prevalece e é marcado como "saved"', () => {
  const r = suggestLinks({
    pluggyAccounts: PLUGGY, budgetAccounts: ORCAMENTO, vinculos: { 'p-itau': 'b9' },
    actualLinks: [{ id: 'b1', pluggyId: 'p-itau' }],
  });
  assert.deepEqual(r['p-itau'], { budgetAccountId: 'b9', origin: 'saved' });
});

test('findConflicts: duas contas Pluggy na mesma conta do orçamento', () => {
  assert.deepEqual(findConflicts({ a: 'b1', c: 'b1', d: 'b2' }), [{ budgetAccountId: 'b1', pluggyIds: ['a', 'c'] }]);
  assert.deepEqual(findConflicts({ a: 'b1', d: 'b2' }), []);
});

test('mergeLinks: id Pluggy vinculado a outra conta aberta não volta pelo vínculo do Actual', () => {
  const r = mergeLinks(ABERTAS, { 'p-itau': 'b2' });
  assert.deepEqual(r.map(l => [l.id, l.pluggyId, l.origin]), [['b2', 'p-itau', 'actualplus']]);
});
