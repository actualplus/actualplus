'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const {
  _parseCategorySuggestions,
  _parsePayeeSuggestions,
  _normalizeConfidence,
} = require('../integrations/llm');

/** Resposta JSON como a saída estruturada devolve. @param {any[]} itens */
const J = itens => JSON.stringify({ itens });

// ─── _normalizeConfidence ──────────────────────────────────────────────────────

test('_normalizeConfidence: reconhece variações', () => {
  assert.equal(_normalizeConfidence('alta'), 'alta');
  assert.equal(_normalizeConfidence('ALTA'), 'alta');
  assert.equal(_normalizeConfidence('média'), 'média');
  assert.equal(_normalizeConfidence('media'), 'média');
  assert.equal(_normalizeConfidence('baixa'), 'baixa');
  assert.equal(_normalizeConfidence(''), 'baixa');       // ausente → baixa (conservador)
  assert.equal(_normalizeConfidence('xyz'), 'baixa');    // irreconhecível → baixa
  assert.equal(_normalizeConfidence(undefined), 'baixa');
});

// ─── _parseCategorySuggestions ─────────────────────────────────────────────────

function makeUncat(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: `t${i + 1}`, account: 'CC', date: '2026-06-24',
    amount: -1000 * (i + 1), notes: `compra ${i + 1}`, payee: '',
  }));
}

test('_parseCategorySuggestions: mapeia o n (1-based) para a transação correta', () => {
  const items = _parseCategorySuggestions(J([
    { n: 1, categoria: 'Mercado', confianca: 'alta' },
    { n: 2, categoria: 'Aluguel', confianca: 'media' },
    { n: 3, categoria: 'Lazer', confianca: 'baixa' },
  ]), makeUncat(3));
  assert.deepEqual(items.map(i => i.id), ['t1', 't2', 't3']);
  assert.deepEqual(items.map(i => i.categoryName), ['Mercado', 'Aluguel', 'Lazer']);
  assert.deepEqual(items.map(i => i.confidence), ['alta', 'média', 'baixa']);
  assert.equal(items[0].description, 'compra 1');
  assert.equal(items[0].amount, -1000);
});

test('_parseCategorySuggestions: JSON cercado de texto (provedor sem saída estruturada) é lido', () => {
  const text = `Aqui está:\n${J([{ n: 1, categoria: 'Mercado', confianca: 'alta' }])}\nPronto.`;
  assert.equal(_parseCategorySuggestions(text, makeUncat(1)).length, 1);
});

test('_parseCategorySuggestions: descarta n fora da lista, categoria vazia e item malformado', () => {
  const items = _parseCategorySuggestions(J([
    { n: 1, categoria: 'Mercado', confianca: 'alta' },
    { n: 9, categoria: 'ForaDoRange', confianca: 'alta' },
    { n: 2, categoria: '  ', confianca: 'alta' },
    { categoria: 'SemNumero' },
    'lixo',
  ]), makeUncat(2));
  assert.deepEqual(items.map(i => i.id), ['t1']);
});

test('_parseCategorySuggestions: categoria fora do orçamento é descartada quando a lista é dada', () => {
  const allowed = new Set(['🛒 Mercado']);
  const items = _parseCategorySuggestions(J([
    { n: 1, categoria: '🛒 Mercado', confianca: 'alta' },
    { n: 2, categoria: 'Inventada', confianca: 'alta' },
  ]), makeUncat(2), allowed);
  assert.deepEqual(items.map(i => i.categoryName), ['🛒 Mercado']);
});

test('_parseCategorySuggestions: duplicata — o primeiro item do n vence', () => {
  const items = _parseCategorySuggestions(J([
    { n: 1, categoria: 'Mercado', confianca: 'alta' }, { n: 1, categoria: 'Lazer', confianca: 'baixa' },
  ]), makeUncat(1));
  assert.deepEqual(items.map(i => i.categoryName), ['Mercado']);
});

test('_parseCategorySuggestions: vazio, null e JSON inválido → []', () => {
  for (const text of ['', null, '{"itens": [', 'sem json', '{"outra": []}']) {
    assert.deepEqual(_parseCategorySuggestions(text, makeUncat(2)), [], String(text));
  }
});

test('_parseCategorySuggestions: payee, payeeId e descrição da transação', () => {
  const semNotas = [{ id: 'x', account: 'CC', date: '2026-06-24', amount: -500, notes: '', payee: 'AMAZON' }];
  assert.equal(_parseCategorySuggestions(J([{ n: 1, categoria: 'Compras', confianca: 'alta' }]), semNotas)[0]
    .description, 'AMAZON', 'usa payee quando notes vazio');

  const comNota = [{ id: 't1', account: 'CC', date: '2026-06-24', amount: -50, notes: 'nota', payee: 'AMAZON BR' }];
  const [item] = _parseCategorySuggestions(J([{ n: 1, categoria: 'Compras', confianca: 'alta' }]), comNota);
  assert.deepEqual([item.payee, item.description, item.payeeId], ['AMAZON BR', 'nota', null]);

  const comFk = [{ id: 't1', account: 'Cartão', date: '2026-07-23', amount: -50, notes: 'X', payee: '', payeeId: 'p-1' }];
  assert.equal(_parseCategorySuggestions(J([{ n: 1, categoria: 'R', confianca: 'alta' }]), comFk)[0].payeeId, 'p-1');
});

// ─── _parsePayeeSuggestions ─────────────────────────────────────────────────────

function makeCandidates(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: `t${i + 1}`, account: 'Cartão Visa A', date: '2026-07-20',
    amount: -1000 * (i + 1), notes: `nota ${i + 1}`,
  }));
}

test('_parsePayeeSuggestions: mapeia o n para a transação correta', () => {
  const items = _parsePayeeSuggestions(J([
    { n: 1, favorecido: 'Churrascaria Beta', confianca: 'alta' }, { n: 2, favorecido: 'Uber', confianca: 'media' },
  ]), makeCandidates(2));
  assert.deepEqual(items.map(i => [i.id, i.payeeName, i.confidence, i.notes]),
    [['t1', 'Churrascaria Beta', 'alta', 'nota 1'], ['t2', 'Uber', 'média', 'nota 2']]);
});

test('_parsePayeeSuggestions: "desconhecido" (qualquer grafia) nunca vira sugestão', () => {
  const items = _parsePayeeSuggestions(J([
    { n: 1, favorecido: 'desconhecido', confianca: 'baixa' },
    { n: 2, favorecido: 'Desconhecida', confianca: 'baixa' },
    { n: 3, favorecido: 'Amazon', confianca: 'alta' },
  ]), makeCandidates(3));
  assert.deepEqual(items.map(i => i.payeeName), ['Amazon']);
});

test('_parsePayeeSuggestions: descarta fora da lista, vazio, duplicata; JSON inválido → []', () => {
  const items = _parsePayeeSuggestions(J([
    { n: 1, favorecido: 'Churrascaria Beta', confianca: 'alta' },
    { n: 1, favorecido: 'Outro', confianca: 'baixa' },
    { n: 9, favorecido: 'ForaDoRange', confianca: 'alta' },
    { n: 2, favorecido: '', confianca: 'alta' },
  ]), makeCandidates(2));
  assert.deepEqual(items.map(i => i.payeeName), ['Churrascaria Beta']);
  assert.deepEqual(_parsePayeeSuggestions('nada aqui', makeCandidates(2)), []);
  assert.deepEqual(_parsePayeeSuggestions(null, makeCandidates(2)), []);
});
