'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { buildNetWorthSnapshot } = require('../actual/insights.js');

// buildNetWorthSnapshot mede patrimônio TOTAL (todas as contas BRL, incluindo
// Casa/Financiamento, que se compensam em equity). Compartilha
// totalNetWorthBRL/historicalTotalNetWorth (lib/utils.js)
// com buildMonthlyReport (lib/state.js) para que write/read nunca divirjam.

// ─── buildNetWorthSnapshot ─────────────────────────────────────────────────────

test('buildNetWorthSnapshot: sem histórico do mês anterior → prev/delta neutros', () => {
  const snap = buildNetWorthSnapshot(
    { a: { name: 'Conta B', balance: 100000 } },
    {},
    {},
  );
  assert.equal(snap.current, 100000);
  assert.equal(snap.prev, null);
  assert.equal(snap.delta, 0);
});

test('buildNetWorthSnapshot: exclui USD mas inclui imóvel no total atual (patrimônio total)', () => {
  const snap = buildNetWorthSnapshot(
    { a: { name: 'Conta B', balance: 100000 } },
    { b: { name: 'Imóvel', balance: 900000 }, c: { name: 'Conta em Dólar (USD)', balance: 999999 } },
    {},
  );
  // total = Conta B 100000 + Casa 900000 = 1000000 (exclui USD)
  assert.equal(snap.current, 1000000);
});

test('buildNetWorthSnapshot: formato legado (número) como mês anterior — degradado, sem crash', () => {
  const referenceDate = new Date('2026-08-15');
  const snap = buildNetWorthSnapshot(
    { a: { name: 'Conta B', balance: 150000 } },
    {},
    { '2026-07': 100000 }, // formato antigo, pré-histórico-por-conta
    referenceDate,
  );
  assert.equal(snap.prev, 100000);
  assert.equal(snap.delta, 50000);
});

test('buildNetWorthSnapshot: formato novo prev é TOTAL (imóvel e financiamento inclusos)', () => {
  const referenceDate = new Date('2026-08-15');
  const netWorthHistory = {
    '2026-07': { balances: { 'Conta B': 100000, 'Imóvel': 900000, 'Dívida Imóvel': -300000 } },
  };
  const snap = buildNetWorthSnapshot(
    { a: { name: 'Conta B', balance: 150000 } },
    { b: { name: 'Imóvel', balance: 950000 }, c: { name: 'Dívida Imóvel', balance: -280000 } },
    netWorthHistory,
    referenceDate,
  );
  assert.equal(snap.current, 150000 + 950000 - 280000);
  assert.equal(snap.prev, 100000 + 900000 - 300000);
  assert.equal(snap.delta, 120000);
});

test('buildNetWorthSnapshot: com PTAX soma o USD convertido (positivo e negativo); sem, comportamento antigo', () => {
  const on = { a: { name: 'Conta B', balance: 100000 } };
  const off = { b: { name: 'Conta em Dólar (USD)', balance: -20000 } };
  assert.equal(buildNetWorthSnapshot(on, off, {}, new Date(), { ptax: 5 }).current, 0);
  assert.equal(buildNetWorthSnapshot(on, { b: { name: 'Conta em Dólar (USD)', balance: 20000 } }, {}, new Date(), { ptax: 5 }).current, 200000);
  assert.equal(buildNetWorthSnapshot(on, off, {}, new Date(), { ptax: null }).current, 100000);
});
