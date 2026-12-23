'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { _computeAllocSplit } = require('../actual/insights.js');

test('_computeAllocSplit: no transactions → null', () => {
  assert.equal(_computeAllocSplit([], 10000), null);
});

test('_computeAllocSplit: all spending within income → all in incomeZone', () => {
  const txns = [
    { date: 20260601, bucket: 'fixed',    amount: 3000 },
    { date: 20260602, bucket: 'guiltFree', amount: 4000 },
  ];
  const r = _computeAllocSplit(txns, 10000);
  assert.deepEqual(r, {
    incomeZone:  { fixos: 3000, guiltFree: 4000 },
    deficitZone: { fixos: 0,    guiltFree: 0    },
  });
});

test('_computeAllocSplit: all spending over income → all in deficitZone', () => {
  const txns = [
    { date: 20260601, bucket: 'fixed', amount: 5000 },
  ];
  const r = _computeAllocSplit(txns, 0);
  assert.deepEqual(r, {
    incomeZone:  { fixos: 0,    guiltFree: 0 },
    deficitZone: { fixos: 5000, guiltFree: 0 },
  });
});

test('_computeAllocSplit: crossing day splits proportionally', () => {
  // effective = 5000. Day 1: fixos 4000 (cumulative 4000, still within).
  // Day 2: fixos 2000 + guiltFree 2000 (dayTotal 4000, crossing point).
  // ratio = (5000 - 4000) / 4000 = 0.25
  //   incomeZone.fixos  += round(2000*0.25) = 500 → total 4000+500=4500
  //   incomeZone.guiltFree += round(2000*0.25) = 500
  //   deficitZone.fixos += round(2000*0.75) = 1500
  //   deficitZone.guiltFree += round(2000*0.75) = 1500
  const txns = [
    { date: 20260601, bucket: 'fixed',    amount: 4000 },
    { date: 20260602, bucket: 'fixed',    amount: 2000 },
    { date: 20260602, bucket: 'guiltFree', amount: 2000 },
  ];
  const r = _computeAllocSplit(txns, 5000);
  assert.equal(r.incomeZone.fixos,      4500);
  assert.equal(r.incomeZone.guiltFree,   500);
  assert.equal(r.deficitZone.fixos,     1500);
  assert.equal(r.deficitZone.guiltFree, 1500);
});

test('_computeAllocSplit: consistency — sum(income) + sum(deficit) ≈ sum(txns)', () => {
  const txns = [
    { date: 20260601, bucket: 'fixed',    amount: 3000 },
    { date: 20260601, bucket: 'guiltFree', amount: 2000 },
    { date: 20260602, bucket: 'fixed',    amount: 4000 },
    { date: 20260602, bucket: 'guiltFree', amount: 1000 },
    { date: 20260603, bucket: 'fixed',    amount: 2000 },
  ];
  const effective = 7500;
  const r = _computeAllocSplit(txns, effective);
  const totalIncome  = r.incomeZone.fixos  + r.incomeZone.guiltFree;
  const totalDeficit = r.deficitZone.fixos + r.deficitZone.guiltFree;
  const totalTxns = txns.reduce((s, t) => s + t.amount, 0);
  assert.equal(totalIncome + totalDeficit, totalTxns,
    `sum mismatch: ${totalIncome + totalDeficit} vs ${totalTxns}`);
});

test('_computeAllocSplit: effective >= total → no deficitZone', () => {
  const txns = [
    { date: 20260601, bucket: 'fixed', amount: 3000 },
  ];
  const r = _computeAllocSplit(txns, 99999);
  assert.equal(r.deficitZone.fixos,    0);
  assert.equal(r.deficitZone.guiltFree, 0);
});
