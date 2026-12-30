'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  collectPendencias, fromBalanceCheck, fromCardArtifacts, fromStaleDebts, fromCardBills, fromConsent, fromProjection,
  fromPurchaseProposals, fromUncategorizedSchedules,
} = require('../actual/pendencias');

const NOW = new Date('2026-10-12T12:00:00-03:00');
const balanceDoc = (over = {}) => ({ checkedAt: '2026-10-12T10:00:00.000Z', streak: 2,
  drifts: [{ id: 'a', name: 'Conta A', diff: -1500 }], ...over });

test('produtor que falha ou devolve null é "não conferido", nunca lista vazia', () => {
  const result = collectPendencias({
    saldo: () => [{ id: 'saldo:a', amount: -1500 }],
    importacao: () => { throw new Error('banco ilegível'); },
    projecao: () => null,
    divida: () => [],
  });
  assert.deepEqual(result.items, [{ source: 'saldo', id: 'saldo:a', amount: -1500 }]);
  assert.deepEqual(result.unchecked, ['importacao', 'projecao']);
});

test('saldo divergente só entra depois de se repetir; resultado velho deixa de valer', () => {
  assert.deepEqual(fromBalanceCheck(balanceDoc(), NOW),
    [{ id: 'saldo:a', accountId: 'a', name: 'Conta A', amount: -1500, date: '2026-10-12' }]);
  assert.deepEqual(fromBalanceCheck(balanceDoc({ streak: 1 }), NOW), [], 'primeira aparição ainda não é pendência');
  assert.deepEqual(fromBalanceCheck(balanceDoc({ streak: 0, drifts: [] }), NOW), []);
  assert.deepEqual(fromBalanceCheck(null, NOW), [], 'guarda que nunca rodou não tem o que conferir');
  // Dois dias ainda valem; no terceiro a guarda está sem conferir.
  assert.equal(fromBalanceCheck(balanceDoc({ checkedAt: '2026-10-10T15:00:00.000Z' }), NOW).length, 1);
  assert.equal(fromBalanceCheck(balanceDoc({ checkedAt: '2026-10-09T15:00:00.000Z' }), NOW), null);
});

test('artefatos de fatura viram uma pendência por conta, com contagem e soma com sinal', () => {
  const items = fromCardArtifacts([
    { accountId: 'c1', localAmount: -30000 }, { accountId: 'c1', localAmount: 12000 },
    { accountId: 'c2', localAmount: 5000 },
  ], new Map([['c1', 'Cartão Um']]));
  assert.deepEqual(items, [
    { id: 'importacao:c1', accountId: 'c1', name: 'Cartão Um', count: 2, amount: -18000 },
    { id: 'importacao:c2', accountId: 'c2', name: null, count: 1, amount: 5000 },
  ]);
  assert.deepEqual(fromCardArtifacts([], new Map()), []);
});

test('dívida: só a desatualizada; fatura: só a fechada a pagar (o rotativo é da Segurança)', () => {
  assert.deepEqual(fromStaleDebts([
    { id: 'd1', rotulo: 'Empréstimo', lastEntryDate: '2026-08-20', daysSince: 53, stale: true },
    { id: 'd2', rotulo: 'Em dia', lastEntryDate: '2026-10-01', daysSince: 11, stale: false },
    { id: 'd3', rotulo: 'Nova', lastEntryDate: null, daysSince: null, stale: true },
  ]), [
    { id: 'divida:d1', accountId: 'd1', name: 'Empréstimo', date: '2026-08-20', days: 53 },
    { id: 'divida:d3', accountId: 'd3', name: 'Nova', date: null, days: null },
  ]);
  const bill = (cycle, date) => ({ cardId: 'c1', name: 'Cartão Um', date, amount: 90000, estimated: cycle === 'open', cycle });
  assert.deepEqual(fromCardBills([bill('revolving', '2026-10-12'), bill('closed', '2026-10-15'), bill('open', '2026-11-16')]),
    [{ id: 'fatura:c1:2026-10-15', accountId: 'c1', name: 'Cartão Um', amount: 90000, date: '2026-10-15', estimated: false }]);
});

test('consentimento: tudo que não está conectado; projeção: cartão sem data, e a falta da leitura', () => {
  const status = (itemId, state, expiresAt = null) => ({ itemId, institutionName: `Banco ${itemId}`, state, expiresAt });
  assert.deepEqual(fromConsent([status('i1', 'connected'), status('i2', 'consent-expiring', '2026-10-20T03:00:00.000Z'),
    status('i3', 'login-error')]), [
    { id: 'consentimento:i2', name: 'Banco i2', state: 'consent-expiring', date: '2026-10-20' },
    { id: 'consentimento:i3', name: 'Banco i3', state: 'login-error', date: null },
  ]);
  assert.deepEqual(fromProjection({ undatedCards: [{ id: 'c9', name: 'Cartão Sem Fatura' }] }),
    [{ id: 'projecao:c9', accountId: 'c9', name: 'Cartão Sem Fatura' }]);
  assert.deepEqual(fromProjection({ undatedCards: [] }), []);
  assert.equal(fromProjection(null), null);
});

test('consentimento: aguardando ação entra nas pendências; em atualização não', () => {
  const status = (itemId, state) => ({ itemId, institutionName: `Banco ${itemId}`, state, expiresAt: null });
  assert.deepEqual(fromConsent([status('i1', 'updating'), status('i2', 'waiting-user-input')]),
    [{ id: 'consentimento:i2', name: 'Banco i2', state: 'waiting-user-input', date: null }]);
});

test('compras a conciliar: uma pendência por fonte com a contagem de pedidos (0/1/N)', () => {
  assert.deepEqual(fromPurchaseProposals('amazon', []), [], 'sem proposta, sem pendência');
  assert.deepEqual(fromPurchaseProposals('amazon', [{ orderId: 'A1' }]),
    [{ id: 'conciliacao:amazon', name: 'amazon', count: 1 }]);
  // Várias vagas/candidatos do mesmo pedido contam um pedido só — a mesma conta do aviso de Transações.
  assert.deepEqual(fromPurchaseProposals('mercado-livre', [{ orderId: '1' }, { orderId: '1' }, { orderId: '2' }, { orderId: '3' }]),
    [{ id: 'conciliacao:mercado-livre', name: 'mercado-livre', count: 3 }]);
});

test('compras a conciliar: integração desconectada não cria pendência; leitura que falha é "não conferida"', () => {
  assert.deepEqual(fromPurchaseProposals('amazon', undefined), []);
  assert.equal(fromPurchaseProposals('amazon', null), null);
  const result = collectPendencias({
    'conciliacao-amazon': () => fromPurchaseProposals('amazon', null),
    'conciliacao-mercado-livre': () => fromPurchaseProposals('mercado-livre', undefined),
  });
  assert.deepEqual(result, { items: [], unchecked: ['conciliacao-amazon'] });
});

const scheduleEvent = (over = {}) => ({ id: 'a', name: 'Reembolso', date: '2026-10-20', amount: 60000,
  isIncome: null, transfer: false, ...over });
const uncategorizedItem = entries => [{ id: 'agendamento-sem-categoria',
  count: new Set(entries.map(entry => entry.id)).size, entries }];
const entryOf = event => ({ id: event.id, name: event.name, amount: event.amount, date: event.date });

test('agendamento sem categoria: só entrada, só saída e as duas', () => {
  const entrada = scheduleEvent();
  const saida = scheduleEvent({ id: 'b', name: 'Aluguel', amount: -150000, date: '2026-10-25' });
  assert.deepEqual(fromUncategorizedSchedules([entrada]), uncategorizedItem([entryOf(entrada)]));
  assert.deepEqual(fromUncategorizedSchedules([saida]), uncategorizedItem([entryOf(saida)]));
  assert.deepEqual(fromUncategorizedSchedules([saida, entrada]),
    uncategorizedItem([entryOf(entrada), entryOf(saida)]), 'na ordem da próxima data');
});

test('agendamento sem categoria: recorrente conta uma vez, com a próxima ocorrência', () => {
  const events = ['2026-12-05', '2026-10-05', '2026-11-05'].map(date => scheduleEvent({ date }));
  assert.deepEqual(fromUncategorizedSchedules(events),
    uncategorizedItem([entryOf(scheduleEvent({ date: '2026-10-05' }))]));
});

test('agendamento sem categoria: categorizado, transferência e nenhum caso ficam fora', () => {
  assert.deepEqual(fromUncategorizedSchedules([
    scheduleEvent({ isIncome: 1 }), scheduleEvent({ isIncome: 0, amount: -100 }),
    scheduleEvent({ transfer: true }), scheduleEvent({ transfer: true, amount: -100 }),
  ]), []);
  assert.deepEqual(fromUncategorizedSchedules([]), []);
});

test('agendamento dividido: entra com o valor da parte sem categoria, sem a transferência', () => {
  const part = (amount, over = {}) => ({ amount, isIncome: null, transfer: false, ...over });
  const split = scheduleEvent({ name: 'Parcela', amount: -100000, isIncome: 0,
    parts: [part(-70000, { isIncome: 0 }), part(-20000), part(-10000, { transfer: true })] });
  assert.deepEqual(fromUncategorizedSchedules([split]),
    uncategorizedItem([{ ...entryOf(split), amount: -20000 }]));
  assert.deepEqual(fromUncategorizedSchedules([{ ...split,
    parts: [part(-70000, { isIncome: 0 }), part(-30000, { transfer: true })] }]), []);
});

test('agendamento dividido com parte de entrada e de saída sem categoria: nenhuma some', () => {
  const split = scheduleEvent({ parts: [{ amount: 5000, isIncome: null }, { amount: -5000, isIncome: null }] });
  const [item] = fromUncategorizedSchedules([split]);
  assert.equal(item.count, 1, 'um agendamento');
  assert.deepEqual(item.entries.map(entry => entry.amount), [5000, -5000]);
});

test('agendamento sem categoria: fonte que falha é "não conferida"', () => {
  assert.equal(fromUncategorizedSchedules(null), null);
  const result = collectPendencias({ 'agendamento-sem-categoria': () => fromUncategorizedSchedules(null) });
  assert.deepEqual(result, { items: [], unchecked: ['agendamento-sem-categoria'] });
});

test('consentimento: produto parado há mais de um dia e autorização a vencer', () => {
  const agora = new Date('2026-12-03T12:00:00.000Z');
  const st = (itemId, state, extra) => ({ itemId, institutionName: 'Banco', state, expiresAt: null, ...extra });
  const parado = lastUpdatedAt => ({ staleProducts: [{ product: 'creditCards', lastUpdatedAt }] });
  assert.deepEqual(fromConsent([
    st('a', 'connected', parado('2026-12-01T15:00:00.000Z')), st('b', 'connected', parado('2026-12-03T11:00:00.000Z')),
    st('c', 'connected', parado(null)), st('d', 'authorization-expiring', { authorizationExpiresAt: '2026-12-20T13:00:00.000Z' }),
  ], agora), [
    { id: 'consentimento:a', name: 'Banco', state: 'products-stale', products: ['creditCards'], date: '2026-12-01' },
    { id: 'consentimento:d', name: 'Banco', state: 'authorization-expiring', date: '2026-12-20' },
  ]);
});

test('secret da Pluggy: só situação fora do "ok" vira pendência, com estado, dias e data', () => {
  const { fromPluggySecret } = require('../actual/pendencias');
  assert.deepEqual(fromPluggySecret({ state: 'ok', daysLeft: 90, expiresOn: '2027-03-01', presumido: false }), []);
  assert.deepEqual(fromPluggySecret({ state: 'expiring', daysLeft: 9, expiresOn: '2027-03-01', presumido: true }),
    [{ id: 'pluggy-secret', state: 'expiring', days: 9, date: '2027-03-01', presumed: true }]);
  assert.deepEqual(fromPluggySecret({ state: 'pluggy-client-disabled', daysLeft: 90, expiresOn: '2027-03-01', presumido: false }),
    [{ id: 'pluggy-secret', state: 'pluggy-client-disabled', days: 90, date: '2027-03-01', presumed: false }]);
});

test('janela de 12 meses: mesmo dia no ano seguinte; 29/02 cai em 28/02', () => {
  const { oneYearAfter } = require('../lib/dates');
  assert.equal(oneYearAfter('2026-12-31'), '2027-12-31');
  assert.equal(oneYearAfter('2028-02-29'), '2029-02-28');
});
