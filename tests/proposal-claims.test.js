'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { evaluateClaims } = require('../integrations/proposal-claims');

const row = (orderId, slot, transactionId) => ({ orderId, slot, transactionId });
const group = (source, rows) => ({ source, rows });

test('um lançamento reivindicado por uma só vaga é pré-selecionado', () => {
  const claims = evaluateClaims([group('a', [row('1', '0', 't1')])]);
  assert.equal(claims.pick('a', '1', '0'), 't1');
  assert.equal(claims.orderEligible('a', '1'), true);
  assert.equal(claims.isContested('t1'), false);
});

test('singleton contra vaga ambígua: o lançamento é disputado e ninguém o recebe', () => {
  const claims = evaluateClaims([group('a', [row('1', '0', 't1'), row('2', '0', 't1'), row('2', '0', 't2')])]);
  assert.equal(claims.isContested('t1'), true);
  assert.equal(claims.pick('a', '1', '0'), null);
  assert.equal(claims.pick('a', '2', '0'), null);
  assert.equal(claims.orderEligible('a', '1'), false);
});

test('mesma vaga repetida não cria disputa', () => {
  const claims = evaluateClaims([group('a', [row('1', '0', 't1'), row('1', '0', 't1')])]);
  assert.equal(claims.pick('a', '1', '0'), 't1');
});

test('ids de pedido iguais em fontes diferentes são vagas diferentes', () => {
  const claims = evaluateClaims([group('a', [row('1', '0', 't1')]), group('b', [row('1', '0', 't1')])]);
  assert.equal(claims.isContested('t1'), true);
});

test('o mesmo lançamento em duas vagas do mesmo pedido é disputa', () => {
  const claims = evaluateClaims([group('a', [row('1', '0.1', 't1'), row('1', '0.2', 't1')])]);
  assert.equal(claims.orderEligible('a', '1'), false);
});

test('vaga com dois candidatos não tem pré-seleção, mesmo sem disputa', () => {
  const claims = evaluateClaims([group('a', [row('1', '0', 't1'), row('1', '0', 't2')])]);
  assert.equal(claims.pick('a', '1', '0'), null);
  assert.equal(claims.orderEligible('a', '1'), false);
});

test('pedido só é elegível quando todas as vagas têm pré-seleção', () => {
  const claims = evaluateClaims([group('a', [row('1', '0.1', 't1'), row('1', '0.2', 't2'), row('1', '0.2', 't3')])]);
  assert.equal(claims.orderEligible('a', '1'), false);
});

test('propriedade: permutar linhas e grupos não muda o resultado e disputados nunca são elegíveis', () => {
  let seed = 7;
  const random = max => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % max; };
  for (let round = 0; round < 200; round++) {
    const groups = ['a', 'b'].map(source => group(source, Array.from({ length: random(8) }, () =>
      row(String(random(3)), String(random(2)), `t${random(4)}`))));
    const shuffled = groups.map(g => group(g.source, g.rows.slice().sort(() => random(3) - 1))).reverse();
    const first = evaluateClaims(groups);
    const second = evaluateClaims(shuffled);
    for (const { source, rows } of groups) {
      const claimants = new Map();
      for (const group of groups) for (const r of group.rows) {
        claimants.set(r.transactionId, (claimants.get(r.transactionId) ?? new Set()).add(`${group.source}|${r.orderId}|${r.slot}`));
      }
      for (const r of rows) {
        assert.equal(first.pick(source, r.orderId, r.slot), second.pick(source, r.orderId, r.slot));
        assert.equal(first.orderEligible(source, r.orderId), second.orderEligible(source, r.orderId));
        const picked = first.pick(source, r.orderId, r.slot);
        if (picked) assert.equal(claimants.get(picked).size, 1);
      }
    }
  }
});
