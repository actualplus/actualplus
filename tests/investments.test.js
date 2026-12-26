'use strict';
require('./_setup');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const Database = require('better-sqlite3');

const {
  normalizeInvestment, buildInvestmentSummary, reconcileInvestmentAccount,
  fetchAccountLedgerBalance, suggestInvestmentItemLink, buildInvestmentsView,
  buildInvestmentsViewLive, publicInvestmentAccountView,
} = require('../actual/investments.js');

/** @param {any[]} accounts @param {any[]} transactions */
function _openFixtureDb(accounts, transactions) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, closed INTEGER, offbudget INTEGER, tombstone INTEGER DEFAULT 0);
    CREATE TABLE transactions (id TEXT PRIMARY KEY, acct TEXT, amount INTEGER, date INTEGER, tombstone INTEGER, isParent INTEGER);
  `);
  const insA = db.prepare('INSERT INTO accounts (id, name, closed, offbudget, tombstone) VALUES (@id, @name, @closed, @offbudget, 0)');
  for (const a of accounts) insA.run(a);
  const insT = db.prepare('INSERT INTO transactions (id, acct, amount, date, tombstone, isParent) VALUES (@id, @acct, @amount, @date, @tombstone, @isParent)');
  for (const t of transactions) insT.run(t);
  return db;
}

test('normalizeInvestment mapeia os campos típicos e converte para centavos', () => {
  const pos = normalizeInvestment({
    raw: {
      id: 'POS-1', type: 'FIXED_INCOME', subtype: 'CDB', balance: 15000.55,
      amountWithdrawal: 15000.55, dueDate: '2027-01-10', gracePeriodDate: '2026-09-01',
      rate: 1.02, quantity: 1, date: '2026-08-20T10:00:00Z',
    },
    itemId: 'item-1',
  });
  assert.deepEqual(pos, {
    id: 'POS-1', itemId: 'item-1', type: 'FIXED_INCOME', subtype: 'CDB',
    netValue: 1500055, amountWithdrawal: 1500055, dueDate: '2027-01-10',
    gracePeriodEnd: '2026-09-01', rate: 1.02, quantity: 1, updatedAt: '2026-08-20T10:00:00Z',
  });
});

test('normalizeInvestment: campo ausente vira null, nunca zero', () => {
  const pos = normalizeInvestment({ raw: { id: 'POS-2', type: 'MUTUAL_FUND' }, itemId: 'item-1' });
  assert.equal(pos.netValue, null);
  assert.equal(pos.amountWithdrawal, null);
  assert.equal(pos.dueDate, null);
  assert.equal(pos.gracePeriodEnd, null);
  assert.equal(pos.rate, null);
  assert.equal(pos.quantity, null);
  assert.equal(pos.updatedAt, null);
});

test('normalizeInvestment: id ausente vira string vazia (nunca inventa identidade)', () => {
  assert.equal(normalizeInvestment({ raw: {}, itemId: 'item-1' }).id, '');
});

test('normalizeInvestment: carência lê gracePeriodDate — não gracePeriod nem gracePeriodEnd, que não existem na API real', () => {
  // Verificado contra fixture sintético: o campo da API
  // é `gracePeriodDate`. `gracePeriod`/`gracePeriodEnd` nunca existiram na
  // resposta — se este teste voltar a passar com esses dois nomes, a
  // detecção de carência quebrou em silêncio outra vez (toda posição bloqueada
  // volta a aparecer como "disponível hoje").
  const comNomeReal = normalizeInvestment({ raw: { id: 'POS-1', gracePeriodDate: '2026-09-01' }, itemId: 'item-1' });
  assert.equal(comNomeReal.gracePeriodEnd, '2026-09-01');
  const comNomesErrados = normalizeInvestment({ raw: { id: 'POS-2', gracePeriod: '2026-09-01', gracePeriodEnd: '2026-09-01' }, itemId: 'item-1' });
  assert.equal(comNomesErrados.gracePeriodEnd, null);
});

const fundoComCarencia = normalizeInvestment({
  raw: { id: 'POS-1', type: 'MUTUAL_FUND', balance: 5000, amountWithdrawal: 5000, gracePeriodDate: '2099-01-01', date: '2026-08-20' },
  itemId: 'item-1',
});
const rendaFixaLiquida = normalizeInvestment({
  raw: { id: 'POS-2', type: 'FIXED_INCOME', balance: 3000, amountWithdrawal: 3000, dueDate: '2027-01-01', date: '2026-08-19' },
  itemId: 'item-1',
});
const liquidezDesconhecida = normalizeInvestment({
  raw: { id: 'POS-3', type: 'FIXED_INCOME', balance: 1000, date: '2026-08-18' },
  itemId: 'item-1',
});
const totalmenteResgatada = normalizeInvestment({
  raw: { id: 'POS-4', type: 'TOTAL_WITHDRAWAL', balance: 2000, date: '2026-08-01' },
  itemId: 'item-1',
});
const saldoZerado = normalizeInvestment({
  raw: { id: 'POS-5', type: 'FIXED_INCOME', balance: 0, date: '2026-08-01' },
  itemId: 'item-1',
});

test('buildInvestmentSummary: filtra TOTAL_WITHDRAWAL mesmo com netValue remanescente', () => {
  const s = buildInvestmentSummary([totalmenteResgatada], '2026-08-25');
  assert.equal(s.subtotal, 0);
  assert.equal(s.positionCount, 0);
});

test('buildInvestmentSummary: filtra saldo zero/ausente independente do filtro de TOTAL_WITHDRAWAL', () => {
  const s = buildInvestmentSummary([saldoZerado], '2026-08-25');
  assert.equal(s.subtotal, 0);
  assert.equal(s.positionCount, 0);
});

test('buildInvestmentSummary: soma netValue das posições ativas e conta quantas entraram', () => {
  const s = buildInvestmentSummary([fundoComCarencia, rendaFixaLiquida], '2026-08-25');
  assert.equal(s.subtotal, 800000);
  assert.equal(s.positionCount, 2);
});

test('buildInvestmentSummary: deduplica por id, mantém a primeira ocorrência', () => {
  const duplicada = normalizeInvestment({ raw: { id: 'POS-2', type: 'FIXED_INCOME', balance: 9999.99, date: '2026-08-19' }, itemId: 'item-1' });
  const s = buildInvestmentSummary([rendaFixaLiquida, duplicada], '2026-08-25');
  assert.equal(s.subtotal, 300000);
  assert.equal(s.positionCount, 1);
});

test('buildInvestmentSummary: posição liquida hoje (sem carência pendente) entra em availableTodayCents', () => {
  const s = buildInvestmentSummary([rendaFixaLiquida], '2026-08-25');
  assert.equal(s.availableTodayCents, 300000);
  assert.equal(s.lockedCents, 0);
});

test('buildInvestmentSummary: posição com carência futura entra em lockedCents, com lockedUntil', () => {
  const s = buildInvestmentSummary([fundoComCarencia], '2026-08-25');
  assert.equal(s.availableTodayCents, 0);
  assert.equal(s.lockedCents, 500000);
  assert.equal(s.lockedUntil, '2099-01-01');
});

test('buildInvestmentSummary: posição sem amountWithdrawal entra em unknownLiquidityCents, nunca presumida líquida', () => {
  const s = buildInvestmentSummary([liquidezDesconhecida], '2026-08-25');
  assert.equal(s.availableTodayCents, 0);
  assert.equal(s.lockedCents, 0);
  assert.equal(s.unknownLiquidityCents, 100000);
});

test('buildInvestmentSummary: sem posições devolve subtotal zero e lockedUntil null', () => {
  const s = buildInvestmentSummary([], '2026-08-25');
  assert.deepEqual(s, {
    subtotal: 0, positionCount: 0, availableTodayCents: 0, lockedCents: 0,
    lockedUntil: null, unknownLiquidityCents: 0,
  });
});

// ─── Reconciliação, vínculo por conta e view combinada ───────────────────────

test('reconcileInvestmentAccount: dentro de R$5,00 de diferença é reconciled', () => {
  assert.deepEqual(reconcileInvestmentAccount({ subtotalCents: 800000, ledgerCents: 800500 }), { status: 'reconciled', diffCents: -500 });
});

test('reconcileInvestmentAccount: R$5,01 de diferença é divergent', () => {
  assert.deepEqual(reconcileInvestmentAccount({ subtotalCents: 800501, ledgerCents: 800000 }), { status: 'divergent', diffCents: 501 });
});

test('reconcileInvestmentAccount: diferença exatamente zero é reconciled', () => {
  assert.deepEqual(reconcileInvestmentAccount({ subtotalCents: 500000, ledgerCents: 500000 }), { status: 'reconciled', diffCents: 0 });
});

test('fetchAccountLedgerBalance: soma transações até hoje inclusive, ignora as futuras', () => {
  const db = _openFixtureDb([
    { id: 'acc-inv', name: 'Investimentos', closed: 0, offbudget: 0 },
  ], [
    { id: 't1', acct: 'acc-inv', amount: 500000, date: 20260101, tombstone: 0, isParent: null },
    { id: 't2', acct: 'acc-inv', amount: 300000, date: 20260825, tombstone: 0, isParent: null },
    { id: 't3', acct: 'acc-inv', amount: 999999, date: 20260826, tombstone: 0, isParent: null },
  ]);
  assert.equal(fetchAccountLedgerBalance(db, 'acc-inv', 20260825), 800000);
});

test('fetchAccountLedgerBalance: pai de split não conta em dobro com os filhos; apagada não conta', () => {
  const db = _openFixtureDb([
    { id: 'acc-inv', name: 'Investimentos', closed: 0, offbudget: 0 },
  ], [
    { id: 'p1', acct: 'acc-inv', amount: 500000, date: 20260101, tombstone: 0, isParent: 1 },
    { id: 'c1', acct: 'acc-inv', amount: 200000, date: 20260101, tombstone: 0, isParent: 0 },
    { id: 'c2', acct: 'acc-inv', amount: 300000, date: 20260101, tombstone: 0, isParent: 0 },
    { id: 'x1', acct: 'acc-inv', amount: 700000, date: 20260101, tombstone: 1, isParent: null },
  ]);
  assert.equal(fetchAccountLedgerBalance(db, 'acc-inv', 20260825), 500000);
});

test('fetchAccountLedgerBalance: conta sem transação alguma é zero, não null', () => {
  const db = _openFixtureDb([{ id: 'acc-inv', name: 'Investimentos', closed: 0, offbudget: 0 }], []);
  assert.equal(fetchAccountLedgerBalance(db, 'acc-inv', 20260825), 0);
});

test('fetchAccountLedgerBalance: só transação futura é zero, não null', () => {
  const db = _openFixtureDb([{ id: 'acc-inv', name: 'Investimentos', closed: 0, offbudget: 0 }], [
    { id: 't1', acct: 'acc-inv', amount: 999999, date: 20260901, tombstone: 0, isParent: null },
  ]);
  assert.equal(fetchAccountLedgerBalance(db, 'acc-inv', 20260825), 0);
});

test('fetchAccountLedgerBalance: conta fechada devolve null', () => {
  const db = _openFixtureDb([{ id: 'acc-inv', name: 'Investimentos', closed: 1, offbudget: 0 }], [
    { id: 't1', acct: 'acc-inv', amount: 500000, date: 20260101, tombstone: 0, isParent: null },
  ]);
  assert.equal(fetchAccountLedgerBalance(db, 'acc-inv', 20260825), null);
});

test('fetchAccountLedgerBalance: conta ausente devolve null', () => {
  const db = _openFixtureDb([], []);
  assert.equal(fetchAccountLedgerBalance(db, 'nao-existe', 20260825), null);
});

test('fetchAccountLedgerBalance: conta USD devolve null — moedas diferentes não são somadas', () => {
  const db = _openFixtureDb([{ id: 'acc-usd', name: 'Corretora USD', closed: 0, offbudget: 0 }], []);
  assert.equal(fetchAccountLedgerBalance(db, 'acc-usd', 20260825), null);
});

test('fetchAccountLedgerBalance: db falsy devolve null em vez de lançar', () => {
  assert.equal(fetchAccountLedgerBalance(null, 'acc-1', 20260825), null);
});

test('suggestInvestmentItemLink: casa por nome fuzzy contra o rótulo de uma única conta candidata', () => {
  const contas = [{ id: 'a1', rotulo: 'Investimentos Toro' }, { id: 'a2', rotulo: 'Reserva Conta Corrente A' }];
  assert.deepEqual(suggestInvestmentItemLink('Toro Investimentos', contas), { id: 'a1', rotulo: 'Investimentos Toro' });
});

test('suggestInvestmentItemLink: ambíguo (2+ candidatas) não sugere nada', () => {
  const contas = [{ id: 'a1', rotulo: 'Conta Corrente A Investimentos' }, { id: 'a2', rotulo: 'Conta Corrente A Reserva' }];
  assert.equal(suggestInvestmentItemLink('Conta Corrente A', contas), null);
});

test('suggestInvestmentItemLink: institutionName vazio ou ausente nunca sugere', () => {
  assert.equal(suggestInvestmentItemLink('', [{ id: 'a1', rotulo: 'Investimentos Toro' }]), null);
  assert.equal(suggestInvestmentItemLink(null, [{ id: 'a1', rotulo: 'Investimentos Toro' }]), null);
});

/** @param {string} nome @param {number|null} saldo */
function _dbComConta(nome, saldo) {
  return _openFixtureDb(
    [{ id: 'acc-1', name: nome, closed: 0, offbudget: 0 }],
    saldo === null ? [] : [{ id: 't1', acct: 'acc-1', amount: saldo, date: 20260101, tombstone: 0, isParent: null }],
  );
}

test('buildInvestmentsView: conta sem investimentoItemIds vira no-link', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: [] }];
  const view = buildInvestmentsView(contas, { schemaVersion: 1, items: {} }, _dbComConta('Investimentos', 0), 20260825);
  assert.equal(view[0].state, 'no-link');
  assert.equal(view[0].summary, null);
});

test('buildInvestmentsView: item vinculado sem nenhum sucesso ainda vira awaiting-sync', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1'] }];
  /** @type {InvestmentsDocument} */
  const doc = { schemaVersion: 1, items: { 'item-1': { positions: [], lastAttemptAt: '2026-08-25T00:00:00Z', lastAttemptState: 'unavailable', lastSuccessAt: null } } };
  const view = buildInvestmentsView(contas, doc, _dbComConta('Investimentos', 0), 20260825);
  assert.equal(view[0].state, 'awaiting-sync');
});

test('buildInvestmentsView: item vinculado ausente do store vira awaiting-sync', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1'] }];
  const view = buildInvestmentsView(contas, { schemaVersion: 1, items: {} }, _dbComConta('Investimentos', 0), 20260825);
  assert.equal(view[0].state, 'awaiting-sync');
  assert.equal(view[0].summary, null);
});

test('buildInvestmentsView: sucesso anterior + falha recente ainda reconcilia com o dado válido', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1'] }];
  const pos = { id: 'POS-1', itemId: 'item-1', type: 'FIXED_INCOME', subtype: '', netValue: 500000, amountWithdrawal: 500000, dueDate: null, gracePeriodEnd: null, rate: null, quantity: null, updatedAt: '2026-08-20' };
  /** @type {InvestmentsDocument} */
  const doc = { schemaVersion: 1, items: { 'item-1': { positions: [pos], lastAttemptAt: '2026-08-25T00:00:00Z', lastAttemptState: 'unavailable', lastSuccessAt: '2026-08-20T00:00:00Z' } } };
  const view = buildInvestmentsView(contas, doc, _dbComConta('Investimentos', 500000), 20260825);
  assert.equal(view[0].state, 'reconciled');
  assert.equal(view[0].summary.subtotal, 500000);
});

test('buildInvestmentsView: subtotal divergente do razão vira divergent, com driftFingerprint', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1'] }];
  const pos = { id: 'POS-1', itemId: 'item-1', type: 'FIXED_INCOME', subtype: '', netValue: 500000, amountWithdrawal: 500000, dueDate: null, gracePeriodEnd: null, rate: null, quantity: null, updatedAt: '2026-08-20' };
  /** @type {InvestmentsDocument} */
  const doc = { schemaVersion: 1, items: { 'item-1': { positions: [pos], lastAttemptAt: '2026-08-25T00:00:00Z', lastAttemptState: 'success', lastSuccessAt: '2026-08-25T00:00:00Z' } } };
  const view = buildInvestmentsView(contas, doc, _dbComConta('Investimentos', 450000), 20260825);
  assert.equal(view[0].state, 'divergent');
  assert.equal(view[0].diffCents, 50000);
  assert.equal(view[0].driftFingerprint, 'acc-1:50000');
});

test('buildInvestmentsView: reconciled nunca carrega driftFingerprint', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1'] }];
  const pos = { id: 'POS-1', itemId: 'item-1', type: 'FIXED_INCOME', subtype: '', netValue: 500000, amountWithdrawal: 500000, dueDate: null, gracePeriodEnd: null, rate: null, quantity: null, updatedAt: '2026-08-20' };
  /** @type {InvestmentsDocument} */
  const doc = { schemaVersion: 1, items: { 'item-1': { positions: [pos], lastAttemptAt: null, lastAttemptState: 'success', lastSuccessAt: '2026-08-20T00:00:00Z' } } };
  const view = buildInvestmentsView(contas, doc, _dbComConta('Investimentos', 500000), 20260825);
  assert.equal(view[0].driftFingerprint, null);
  assert.equal(view[0].ledgerCents, 500000);
});

test('buildInvestmentsView: agrega posições de MAIS DE UM item vinculado à mesma conta', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1', 'item-2'] }];
  const posA = { id: 'POS-1', itemId: 'item-1', type: 'FIXED_INCOME', subtype: '', netValue: 300000, amountWithdrawal: 300000, dueDate: null, gracePeriodEnd: null, rate: null, quantity: null, updatedAt: '2026-08-19' };
  const posB = { id: 'POS-2', itemId: 'item-2', type: 'FIXED_INCOME', subtype: '', netValue: 200000, amountWithdrawal: 200000, dueDate: null, gracePeriodEnd: null, rate: null, quantity: null, updatedAt: '2026-08-19' };
  /** @type {InvestmentsDocument} */
  const doc = {
    schemaVersion: 1,
    items: {
      'item-1': { positions: [posA], lastAttemptAt: null, lastAttemptState: 'success', lastSuccessAt: '2026-08-19T00:00:00Z' },
      'item-2': { positions: [posB], lastAttemptAt: null, lastAttemptState: 'success', lastSuccessAt: '2026-08-19T00:00:00Z' },
    },
  };
  const view = buildInvestmentsView(contas, doc, _dbComConta('Investimentos', 500000), 20260825);
  assert.equal(view[0].summary.subtotal, 500000);
  assert.equal(view[0].state, 'reconciled');
});

test('buildInvestmentsView: um item bem-sucedido entre vários sai de awaiting-sync mas fica em partial-sync', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1', 'item-2'] }];
  const posA = { id: 'POS-1', itemId: 'item-1', type: 'FIXED_INCOME', subtype: '', netValue: 500000, amountWithdrawal: 500000, dueDate: null, gracePeriodEnd: null, rate: null, quantity: null, updatedAt: '2026-08-19' };
  /** @type {InvestmentsDocument} */
  const doc = {
    schemaVersion: 1,
    items: {
      'item-1': { positions: [posA], lastAttemptAt: null, lastAttemptState: 'success', lastSuccessAt: '2026-08-19T00:00:00Z' },
      'item-2': { positions: [], lastAttemptAt: '2026-08-25T00:00:00Z', lastAttemptState: 'unavailable', lastSuccessAt: null },
    },
  };
  const view = buildInvestmentsView(contas, doc, _dbComConta('Investimentos', 500000), 20260825);
  assert.equal(view[0].state, 'partial-sync');
  assert.equal(view[0].summary.subtotal, 500000);
});

test('buildInvestmentsView: papel reserva também entra na view', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Reserva', papel: 'reserva', investimentoItemIds: [] }];
  const view = buildInvestmentsView(contas, { schemaVersion: 1, items: {} }, _dbComConta('Reserva', 0), 20260825);
  assert.equal(view.length, 1);
  assert.equal(view[0].papel, 'reserva');
});

test('buildInvestmentsView: papel diferente de investimento/reserva nunca entra na view', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Conta corrente', papel: 'corrente', investimentoItemIds: ['item-1'] }];
  const view = buildInvestmentsView(contas, { schemaVersion: 1, items: {} }, _dbComConta('Conta corrente', 0), 20260825);
  assert.deepEqual(view, []);
});

test('buildInvestmentsView: candidateItems traz item do catálogo ainda não vinculado a NENHUMA conta, com sugestão', () => {
  const contas = [
    { id: 'a1', rotulo: 'Investimentos Toro', papel: 'investimento', investimentoItemIds: [] },
    { id: 'a2', rotulo: 'Reserva Conta Corrente A', papel: 'reserva', investimentoItemIds: [] },
  ];
  const view = buildInvestmentsView(
    contas, { schemaVersion: 1, items: {} }, _dbComConta('Investimentos Toro', 0), 20260825,
    [{ id: 'item-toro', institutionName: 'Toro Investimentos' }],
  );
  const toroCard = view.find(v => v.accountId === 'a1');
  assert.deepEqual(toroCard.candidateItems, [{ id: 'item-toro', institutionName: 'Toro Investimentos', suggested: true }]);
  const cefCard = view.find(v => v.accountId === 'a2');
  assert.equal(cefCard.candidateItems[0].suggested, false);
});

test('buildInvestmentsView: item que casa com DUAS contas elegíveis não é sugerido em nenhuma', () => {
  const contas = [
    { id: 'a1', rotulo: 'Investimentos Toro', papel: 'investimento', investimentoItemIds: [] },
    { id: 'a2', rotulo: 'Reserva Toro', papel: 'reserva', investimentoItemIds: [] },
  ];
  const view = buildInvestmentsView(
    contas, { schemaVersion: 1, items: {} }, _dbComConta('Investimentos Toro', 0), 20260825,
    [{ id: 'item-toro', institutionName: 'Toro Investimentos' }],
  );
  assert.equal(view.find(v => v.accountId === 'a1').candidateItems[0].suggested, false);
  assert.equal(view.find(v => v.accountId === 'a2').candidateItems[0].suggested, false);
});

test('buildInvestmentsView: item já vinculado a uma conta nunca aparece como candidateItem de outra', () => {
  const contas = [
    { id: 'a1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1'] },
    { id: 'a2', rotulo: 'Reserva', papel: 'reserva', investimentoItemIds: [] },
  ];
  const view = buildInvestmentsView(
    contas, { schemaVersion: 1, items: {} }, _dbComConta('Investimentos', 0), 20260825,
    [{ id: 'item-1', institutionName: 'CEF' }],
  );
  const reservaCard = view.find(v => v.accountId === 'a2');
  assert.deepEqual(reservaCard.candidateItems, []);
});

test('buildInvestmentsView: linkedItems resolve o nome da instituição contra o catálogo COMPLETO', () => {
  // `unlinked` já filtrou fora exatamente os itens vinculados — resolver o
  // nome contra ela devolveria sempre vazio. A proveniência do vínculo tem
  // que sair do catálogo inteiro.
  const contas = [{ id: 'a1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-toro'] }];
  const view = buildInvestmentsView(
    contas, { schemaVersion: 1, items: {} }, _dbComConta('Investimentos', 0), 20260825,
    [{ id: 'item-toro', institutionName: 'Toro Investimentos' }, { id: 'item-cef', institutionName: 'CEF' }],
  );
  assert.deepEqual(view[0].linkedItems, [{ id: 'item-toro', institutionName: 'Toro Investimentos' }]);
  // E o item vinculado continua fora dos candidatos.
  assert.deepEqual(view[0].candidateItems.map(i => i.id), ['item-cef']);
});

test('buildInvestmentsView: item vinculado que sumiu do catálogo mantém o vínculo, sem nome', () => {
  // Item aposentado no meu.pluggy.ai não pode apagar o vínculo em silêncio —
  // o usuário precisa continuar enxergando (e podendo desfazer) o que ligou.
  const contas = [{ id: 'a1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-morto'] }];
  const view = buildInvestmentsView(
    contas, { schemaVersion: 1, items: {} }, _dbComConta('Investimentos', 0), 20260825,
    [{ id: 'item-cef', institutionName: 'CEF' }],
  );
  assert.deepEqual(view[0].linkedItems, [{ id: 'item-morto', institutionName: '' }]);
});

test('buildInvestmentsView: item sem institutionName vira string vazia', () => {
  const contas = [{ id: 'a1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1'] }];
  const view = buildInvestmentsView(
    contas, { schemaVersion: 1, items: {} }, _dbComConta('Investimentos', 0), 20260825,
    [{ id: 'item-1', institutionName: null }],
  );
  assert.deepEqual(view[0].linkedItems, [{ id: 'item-1', institutionName: '' }]);
});

test('buildInvestmentsView: db null degrada toda conta elegível com item bem-sucedido para ledger-unavailable', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1'] }];
  const pos = { id: 'POS-1', itemId: 'item-1', type: 'FIXED_INCOME', subtype: '', netValue: 500000, amountWithdrawal: 500000, dueDate: null, gracePeriodEnd: null, rate: null, quantity: null, updatedAt: '2026-08-20' };
  /** @type {InvestmentsDocument} */
  const doc = { schemaVersion: 1, items: { 'item-1': { positions: [pos], lastAttemptAt: null, lastAttemptState: 'success', lastSuccessAt: '2026-08-20T00:00:00Z' } } };
  const view = buildInvestmentsView(contas, doc, null, 20260825);
  assert.equal(view[0].state, 'ledger-unavailable');
  assert.equal(view[0].summary.subtotal, 500000);
  assert.equal(view[0].diffCents, null);
});

test('buildInvestmentsViewLive: erro ao abrir o banco degrada para o mesmo resultado de db:null, sem lançar', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: [] }];
  const withDbQueLanca = () => { throw new Error('sem banco'); };
  const view = buildInvestmentsViewLive(contas, { schemaVersion: 1, items: {} }, 20260825, [], withDbQueLanca);
  assert.equal(view[0].state, 'no-link');
});

test('buildInvestmentsViewLive: sucesso passa o db real de withDb adiante', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1'] }];
  const pos = { id: 'POS-1', itemId: 'item-1', type: 'FIXED_INCOME', subtype: '', netValue: 500000, amountWithdrawal: 500000, dueDate: null, gracePeriodEnd: null, rate: null, quantity: null, updatedAt: '2026-08-20' };
  /** @type {InvestmentsDocument} */
  const doc = { schemaVersion: 1, items: { 'item-1': { positions: [pos], lastAttemptAt: null, lastAttemptState: 'success', lastSuccessAt: '2026-08-20T00:00:00Z' } } };
  const dbReal = _dbComConta('Investimentos', 500000);
  const withDbFake = fn => fn(dbReal);
  const view = buildInvestmentsViewLive(contas, doc, 20260825, [], withDbFake);
  assert.equal(view[0].state, 'reconciled');
  assert.equal(view[0].ledgerCents, 500000);
});

test('publicInvestmentAccountView: expõe o ID do item (é o que a rota de vínculo aceita), nunca a posição', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1'] }];
  const pos = { id: 'POS-1', itemId: 'item-1', type: 'FIXED_INCOME', subtype: 'CDB', netValue: 500000, amountWithdrawal: 500000, dueDate: null, gracePeriodEnd: null, rate: 1.02, quantity: 1, updatedAt: '2026-08-20' };
  /** @type {InvestmentsDocument} */
  const doc = { schemaVersion: 1, items: { 'item-1': { positions: [pos], lastAttemptAt: null, lastAttemptState: 'success', lastSuccessAt: '2026-08-20T00:00:00Z' } } };
  const view = buildInvestmentsView(contas, doc, _dbComConta('Investimentos', 500000), 20260825);
  const publico = publicInvestmentAccountView(view[0]);
  assert.deepEqual(Object.keys(publico).sort(), [
    'accountId', 'availableTodayCents', 'candidateItems', 'collectionComplete', 'diffCents', 'ledgerCents',
    'linkedItems', 'lockedCents', 'lockedUntil', 'papel', 'positionCount',
    'rotulo', 'state', 'subtotalCents', 'toleranceCents', 'unknownLiquidityCents', 'updatedAt',
  ].sort());
  assert.equal(publico.subtotalCents, 500000);
  // `linkedItems` carrega o ID do ITEM (não da conta Pluggy) porque é ele que
  // o botão de desvincular devolve a POST /api/investment-link — o mesmo ID
  // que `candidateItems` já publicava para o botão de vincular.
  assert.deepEqual(publico.linkedItems, [{ id: 'item-1', institutionName: '' }]);
  // O que continua fora: nome de produto, subtipo e valor de cada posição.
  const json = JSON.stringify(publico);
  assert.equal(json.includes('CDB'), false);
  assert.equal(json.includes('POS-1'), false);
});

test('publicInvestmentAccountView: conta sem summary devolve os campos de posição nulos', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: [] }];
  const view = buildInvestmentsView(contas, { schemaVersion: 1, items: {} }, _dbComConta('Investimentos', 0), 20260825);
  const publico = publicInvestmentAccountView(view[0]);
  assert.equal(publico.subtotalCents, null);
  assert.equal(publico.positionCount, null);
  assert.equal(publico.updatedAt, null);
  assert.deepEqual(publico.linkedItems, []);
});

test('buildInvestmentsView: coleta parcial nunca vira reconciled, mesmo com subtotal igual ao razão', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1', 'item-2'] }];
  const pos = { id: 'p1', itemId: 'item-1', type: 'FIXED_INCOME', netValue: 100000, amountWithdrawal: 100000, gracePeriodEnd: null, updatedAt: null };
  /** @type {any} */
  const doc = { schemaVersion: 1, items: {
    'item-1': { positions: [pos], lastAttemptAt: '2026-08-25T00:00:00Z', lastAttemptState: 'ok', lastSuccessAt: '2026-08-25T00:00:00Z' },
    'item-2': { positions: [], lastAttemptAt: '2026-08-25T00:00:00Z', lastAttemptState: 'unavailable', lastSuccessAt: null },
  } };
  const view = buildInvestmentsView(contas, doc, _dbComConta('Investimentos', 100000), 20260825);
  assert.equal(view[0].state, 'partial-sync');
  assert.equal(view[0].driftFingerprint, null);
});

test('buildInvestmentsView: item vinculado ausente do store com outro coletado também é coleta parcial', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1', 'item-2'] }];
  /** @type {any} */
  const doc = { schemaVersion: 1, items: {
    'item-1': { positions: [], lastAttemptAt: 'x', lastAttemptState: 'ok', lastSuccessAt: '2026-08-25T00:00:00Z' },
  } };
  const view = buildInvestmentsView(contas, doc, _dbComConta('Investimentos', 0), 20260825);
  assert.equal(view[0].state, 'partial-sync');
});

test('buildInvestmentsView: carência usa a data local do razão (todayInt), não o dia UTC', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: ['item-1'] }];
  const pos = { id: 'p1', itemId: 'item-1', type: 'FIXED_INCOME', netValue: 100000, amountWithdrawal: 100000, gracePeriodEnd: '2026-10-01', updatedAt: null };
  /** @type {any} */
  const doc = { schemaVersion: 1, items: {
    'item-1': { positions: [pos], lastAttemptAt: 'x', lastAttemptState: 'ok', lastSuccessAt: '2026-09-30T00:00:00Z' },
  } };
  const view = buildInvestmentsView(contas, doc, _dbComConta('Investimentos', 100000), 20260930);
  assert.equal(view[0].summary.availableTodayCents, 0);
  assert.equal(view[0].summary.lockedCents, 100000);
  assert.equal(view[0].summary.lockedUntil, '2026-10-01');
});

test('buildInvestmentSummary: sem todayIso usa o dia local, não o UTC', () => {
  const orig = process.env.TZ;
  process.env.TZ = 'America/Sao_Paulo';
  const RealDate = Date;
  const fixed = new RealDate('2026-10-01T00:30:00Z'); // 21h30 de 30/09 em São Paulo
  // @ts-ignore substituição mínima de Date para o teste
  global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [fixed])); } };
  try {
    const s = buildInvestmentSummary([{ id: 'p', itemId: 'i', type: 'X', subtype: null, netValue: 100, amountWithdrawal: 100, dueDate: null, gracePeriodEnd: '2026-10-01', rate: null, quantity: null, updatedAt: null }]);
    assert.equal(s.lockedCents, 100);
  } finally {
    global.Date = RealDate;
    if (orig === undefined) delete process.env.TZ; else process.env.TZ = orig;
  }
});

const posicaoComData = data => ({ id: 'POS-1', itemId: 'item-1', type: 'FIXED_INCOME', subtype: '',
  netValue: 278, amountWithdrawal: 278, dueDate: null, gracePeriodEnd: null, rate: null,
  quantity: null, updatedAt: data });
const itemColetado = (positions, lastSuccessAt) => ({ positions, lastAttemptAt: lastSuccessAt,
  lastAttemptState: /** @type {const} */ ('success'), lastSuccessAt });

test('atualizado é o dia da coleta, não a data de referência da posição (que pode ser futura)', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Reserva', papel: 'reserva', investimentoItemIds: ['item-1'] }];
  // 01:00 UTC de 26/12 ainda é 25/12 em Brasília.
  /** @type {InvestmentsDocument} */
  const doc = { schemaVersion: 1, items: {
    'item-1': itemColetado([posicaoComData('2026-12-28')], '2026-12-26T01:00:00Z') } };
  const [view] = buildInvestmentsView(contas, doc, _dbComConta('Reserva', 276), 20261226);
  assert.equal(publicInvestmentAccountView(view).updatedAt, '2026-12-25');
});

test('atualizado com vários itens é o da coleta mais antiga', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Reserva', papel: 'reserva', investimentoItemIds: ['item-1', 'item-2'] }];
  /** @type {InvestmentsDocument} */
  const doc = { schemaVersion: 1, items: {
    'item-1': itemColetado([posicaoComData('2026-12-28')], '2026-12-26T15:00:00Z'),
    'item-2': itemColetado([], '2026-12-20T15:00:00Z') } };
  const [view] = buildInvestmentsView(contas, doc, _dbComConta('Reserva', 278), 20261226);
  assert.equal(publicInvestmentAccountView(view).updatedAt, '2026-12-20');
});

test('conciliado dentro da tolerância publica a diferença e a tolerância usada', () => {
  const contas = [{ id: 'acc-1', rotulo: 'Reserva', papel: 'reserva', investimentoItemIds: ['item-1'] }];
  /** @type {InvestmentsDocument} */
  const doc = { schemaVersion: 1, items: {
    'item-1': itemColetado([posicaoComData('2026-12-24')], '2026-12-26T15:00:00Z') } };
  const [view] = buildInvestmentsView(contas, doc, _dbComConta('Reserva', 276), 20261226);
  const publico = publicInvestmentAccountView(view);
  assert.equal(publico.state, 'reconciled');
  assert.equal(publico.diffCents, 2);
  assert.equal(publico.toleranceCents, 500);
});
