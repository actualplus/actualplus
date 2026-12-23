'use strict';
// Contas ilíquidas no patrimônio (patrimonio, fgts, previdencia): visão por conta com a defasagem do
// saldo e a referência do holerite (só informação). Fixtures fictícias.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { ILLIQUID_ROLES, illiquidAccounts, payrollReference } = require('../actual/patrimonio-iliquido.js');

const CONTAS = [
  { id: 'cc', rotulo: 'Corrente', papel: 'corrente' },
  { id: 'rs', rotulo: 'Reserva', papel: 'reserva' },
  { id: 'fg', rotulo: 'FGTS', papel: 'fgts' },
  { id: 'p1', rotulo: 'Previdência minha', papel: 'previdencia' },
  { id: 'p2', rotulo: 'Plano filhos', papel: 'previdencia' },
  { id: 'im', rotulo: 'Imóvel', papel: 'patrimonio' },
];
const ACCOUNTS = CONTAS.map((c, i) => ({ id: c.id, name: `${c.rotulo} (Actual)`, balance: (i + 1) * 100000 }));
const LEDGERS = {
  fg: [{ date: '2026-05-10', amount: 1, importedId: null }, { date: '2026-09-30', amount: 1, importedId: 'holerite:2026-09:mensal:fgts' }],
  p1: [{ date: '2026-09-01', amount: 1, importedId: 'x' }],
  p2: [{ date: '2026-09-30', amount: 1, importedId: 'holerite:2026-09:mensal:prev:2002' }],
  im: [{ date: '2026-01-01', amount: 1, importedId: null }],
};

test('só papéis ilíquidos entram, uma linha por conta (duas de previdência separadas), na ordem da configuração', () => {
  assert.deepEqual(ILLIQUID_ROLES, ['patrimonio', 'fgts', 'previdencia']);
  const out = illiquidAccounts({ accounts: ACCOUNTS, contas: CONTAS, ledgerOf: id => LEDGERS[id] ?? [], today: '2026-10-28' });
  assert.deepEqual(out.map(a => [a.id, a.papel, a.name, a.balance]), [
    ['fg', 'fgts', 'FGTS (Actual)', 300000], ['p1', 'previdencia', 'Previdência minha (Actual)', 400000],
    ['p2', 'previdencia', 'Plano filhos (Actual)', 500000], ['im', 'patrimonio', 'Imóvel (Actual)', 600000]]);
});

test('defasagem: último lançamento, último que não veio do holerite e aviso; patrimônio não tem defasagem de extrato', () => {
  const by = Object.fromEntries(illiquidAccounts({ accounts: ACCOUNTS, contas: CONTAS, ledgerOf: id => LEDGERS[id] ?? [], today: '2026-10-28' }).map(a => [a.id, a]));
  assert.deepEqual([by.fg.lastEntry, by.fg.lastStatement, by.fg.stale], ['2026-09-30', '2026-05-10', true]);
  assert.deepEqual([by.p1.lastEntry, by.p1.lastStatement, by.p1.stale], ['2026-09-01', '2026-09-01', false]);
  assert.deepEqual([by.p2.lastEntry, by.p2.lastStatement, by.p2.stale], ['2026-09-30', null, true]);
  assert.deepEqual([by.im.lastEntry, by.im.lastStatement, by.im.stale], ['2026-01-01', null, false]);
});

test('defasagem: a emissão registrada do extrato vale mesmo sem lançamento na conta', () => {
  const by = Object.fromEntries(illiquidAccounts({ accounts: ACCOUNTS, contas: CONTAS, ledgerOf: id => LEDGERS[id] ?? [],
    statementEmissionOf: id => (id === 'fg' ? '2026-10-20' : null), today: '2026-10-28' }).map(a => [a.id, a]));
  assert.deepEqual([by.fg.lastStatement, by.fg.stale], ['2026-10-20', false]);
  assert.deepEqual([by.p1.lastStatement, by.p1.stale], ['2026-09-01', false], 'previdência segue pelo razão');
});

test('razão ilegível: a conta aparece sem afirmar defasagem; conta que sumiu do Actual fica de fora', () => {
  const out = illiquidAccounts({ accounts: ACCOUNTS.filter(a => a.id !== 'p2'), contas: CONTAS,
    ledgerOf: () => { throw new Error('banco ilegível'); }, today: '2026-10-28' });
  assert.equal(out.length, 3);
  assert.ok(out.every(a => a.stale === null && a.lastEntry === null));
});

test('referência do holerite: saldo FGTS e capital segurado do último mensal, só informação', () => {
  const doc = /** @type {any} */ ({ schemaVersion: 2, naturezas: {}, holerites: {
    '2026-08:mensal': { competencia: '2026-08', tipo: 'mensal', saldoFgts: 100, capitalSegurado: 7 },
    '2026-09:mensal': { competencia: '2026-09', tipo: 'mensal', saldoFgts: 9000000, capitalSegurado: 30000000 },
    '2026-10:ferias': { competencia: '2026-10', tipo: 'ferias', saldoFgts: 5, capitalSegurado: 5 },
  } });
  assert.deepEqual(payrollReference(doc), { fgtsAccumulated: { month: '2026-09', valor: 9000000 }, insuredCapital: { month: '2026-09', valor: 30000000 } });
  assert.deepEqual(payrollReference({ schemaVersion: 2, naturezas: {}, bancos: {}, holerites: {} }), { fgtsAccumulated: null, insuredCapital: null });
});
