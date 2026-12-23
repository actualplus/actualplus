'use strict';
// Separação de juros e principal no pagamento de empréstimo, contra o motor real do Actual (split
// com filhos em transferência), só a rede de fora.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const api = require('@actual-app/api');
const {
  applyTerms, applySplitOption, splitEnabled, markPosted, createConditionsStore,
} = require('../actual/condicoes-divida.js');
const { importedId } = require('../actual/correcao-divida-lancamento.js');
const { runPaymentSplits, splitPayment } = require('../actual/parcela-divida.js');
const { emBanco } = require('./_documentos.js');

/** @type {any} */
const PRICE = { tipo: 'prefixado', taxa: { valor: 0.0167, periodo: 'mensal' }, indice: null, diaBase: 5, deflacao: false };
const apiEntry = require.cache[require.resolve('@actual-app/api')];
const originalApi = apiEntry.exports;
let dir;
let sdk;
let jurosId;
let transferCategoryId;
let otherCategoryId;
let serial = 0;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-parcela-engine-'));
  const engine = await api.init({ dataDir: dir });
  await engine.send('create-budget', { budgetName: 'Synthetic loan test', avoidUpload: true });
  const expenses = await api.createCategoryGroup({ name: 'Despesas' });
  jurosId = await api.createCategory({ name: '💸 Juros e encargos de crédito', group_id: expenses });
  otherCategoryId = await api.createCategory({ name: 'Mercado', group_id: expenses });
  const transfers = await api.createCategoryGroup({ name: 'Xfers' });
  transferCategoryId = await api.createCategory({ name: 'Parcelas', group_id: transfers });
  apiEntry.exports = { ...api, init: async () => engine, downloadBudget: async () => {}, sync: async () => {} };
  sdk = require('../actual/sdk.js');
});

after(async () => {
  apiEntry.exports = originalApi;
  await api.shutdown();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Conta corrente, dívida fora do orçamento e condições (data-base dia 5) ativas desde `since`. */
async function makeLoan({ terms = PRICE, since = '2026-01-10' } = {}) {
  serial += 1;
  const checking = await api.createAccount({ name: `Corrente ${serial}` });
  const debt = await api.createAccount({ name: `Empréstimo ${serial}`, offbudget: true });
  const payee = (await api.getPayees()).find(p => p.transfer_acct === debt).id;
  const store = createConditionsStore(emBanco(path.join(dir, `condicoes-${serial}.json`)));
  const doc = applyTerms({ schemaVersion: 1, contas: {} }, debt, terms, since);
  store.write(applySplitOption(doc, debt, undefined, since));
  const contas = [{ id: debt, rotulo: 'Empréstimo Teste', papel: 'emprestimo', dividaId: null }];
  return { checking, debt, payee, store, contas };
}

/** O que o tick de correção deixa: o lançamento na dívida e o período marcado no controle. */
async function correction(loan, date, amount) {
  await api.addTransactions(loan.debt, [{ date, amount: -amount, imported_id: importedId(loan.debt, date) }]);
  const doc = loan.store.read();
  loan.store.write({ ...doc, contas: { [loan.debt]: markPosted(doc.contas[loan.debt], date) } });
}

const pay = (loan, date, amount, extra = {}) => api.addTransactions(loan.checking,
  [{ date, amount: -amount, payee: loan.payee, ...extra }], { runTransfers: true });

const rows = async accountId => (await api.getTransactions(accountId, '2026-01-01', '2027-01-01'))
  .sort((a, b) => a.date.localeCompare(b.date));

const run = (loan, today, over = {}) => runPaymentSplits({
  today, contas: loan.contas, contractsDoc: { contas: {} }, loanLinked: () => false,
  store: loan.store, api: { ...api, sync: async () => {} },
  write: lot => sdk.batchUpdateTransactions(lot), ...over,
});

const parts = payment => payment.subtransactions.map(c => [c.amount, c.category])
  .sort((a, b) => Number(Boolean(b[1])) - Number(Boolean(a[1])));

test('splitPayment limita os juros ao valor pago e nunca fica negativo', () => {
  assert.deepEqual(splitPayment(53000, 32900), { interest: 32900, principal: 20100 });
  assert.deepEqual(splitPayment(20000, 32900), { interest: 20000, principal: 0 });
  assert.deepEqual(splitPayment(53000, -150), { interest: 0, principal: 53000 });
});

test('Price em dois meses: cada pagamento leva os juros do seu período e a dívida recebe o total', async () => {
  const loan = await makeLoan();
  await correction(loan, '2026-02-05', 32900);
  await pay(loan, '2026-02-10', 53000, { notes: 'Parcela', cleared: true });
  const first = await run(loan, '2026-02-10');
  assert.deepEqual(first.splits.map(s => [s.date, s.interest, s.principal]), [['2026-02-10', 32900, 20100]]);

  await correction(loan, '2026-03-05', 32564);
  await pay(loan, '2026-03-10', 53000);
  const second = await run(loan, '2026-03-10');
  assert.deepEqual(second.splits.map(s => [s.interest, s.principal]), [[32564, 20436]]);

  const [feb, mar] = await rows(loan.checking);
  assert.equal(feb.is_parent, true);
  assert.equal(feb.amount, -53000);
  assert.deepEqual(parts(feb), [[-32900, jurosId], [-20100, null]]);
  assert.deepEqual(parts(mar), [[-32564, jurosId], [-20436, null]]);

  const credits = (await rows(loan.debt)).filter(t => t.amount > 0);
  assert.equal(credits.reduce((sum, t) => sum + t.amount, 0), 106000);
  const children = [...feb.subtransactions, ...mar.subtransactions];
  for (const child of children) {
    assert.equal(child.payee, loan.payee);
    const peer = credits.find(t => t.id === child.transfer_id);
    assert.equal(peer.amount, -child.amount);
    assert.equal(peer.transfer_id, child.id);
    assert.equal(peer.category, null);
  }
  assert.equal(credits.length, children.length);
});

test('rodar de novo não refaz, nem depois de o usuário desfazer a divisão', async () => {
  const loan = await makeLoan();
  await correction(loan, '2026-02-05', 32900);
  await pay(loan, '2026-02-10', 53000);
  await run(loan, '2026-02-10');
  const split = await rows(loan.checking);
  assert.deepEqual((await run(loan, '2026-02-11')).splits, []);
  assert.deepEqual(await rows(loan.checking), split);

  await sdk.batchUpdateTransactions({
    updated: [{ id: split[0].id, is_parent: false, payee: loan.payee, transfer_id: split[0].subtransactions[0].transfer_id }],
    deleted: split[0].subtransactions.map(c => ({ id: c.id })),
  });
  assert.deepEqual((await run(loan, '2026-02-12')).splits, []);
  assert.equal((await rows(loan.checking))[0].is_parent, false);
});

test('pagamento menor que os juros vai inteiro para Juros, sem divisão', async () => {
  const loan = await makeLoan();
  await correction(loan, '2026-02-05', 32900);
  await pay(loan, '2026-02-10', 20000);
  await run(loan, '2026-02-10');
  const [payment] = await rows(loan.checking);
  assert.equal(payment.is_parent, false);
  assert.equal(payment.category, jurosId);
  assert.ok(payment.transfer_id);
});

test('sem correção no período é tudo principal, e segundo pagamento no mês também', async () => {
  const loan = await makeLoan();
  await pay(loan, '2026-02-02', 53000);
  assert.deepEqual((await run(loan, '2026-02-02')).splits, []);
  await correction(loan, '2026-02-05', 32900);
  await pay(loan, '2026-02-10', 53000);
  await pay(loan, '2026-02-20', 10000);
  const result = await run(loan, '2026-02-20');
  assert.deepEqual(result.splits.map(s => s.date), ['2026-02-10']);
  const [early, , extra] = await rows(loan.checking);
  assert.equal(early.category, null);
  assert.equal(extra.is_parent, false);
  assert.equal(extra.category, null);
});

test('dois pagamentos no mesmo dia não contam os mesmos juros duas vezes', async () => {
  const loan = await makeLoan();
  await correction(loan, '2026-02-05', 32900);
  await pay(loan, '2026-02-10', 30000);
  await pay(loan, '2026-02-10', 30000);
  const result = await run(loan, '2026-02-10');
  assert.equal(result.splits.reduce((sum, s) => sum + s.interest, 0), 32900);
  assert.deepEqual((await run(loan, '2026-02-11')).splits, []);
});

test('categoria do grupo de transferência fica no principal', async () => {
  const loan = await makeLoan();
  await correction(loan, '2026-02-05', 32900);
  await pay(loan, '2026-02-10', 53000, { category: transferCategoryId });
  await run(loan, '2026-02-10');
  assert.deepEqual((await rows(loan.checking))[0].subtransactions.map(c => c.category).sort(),
    [jurosId, transferCategoryId].sort());
});

test('pagamento editado à mão, conciliado, antigo ou futuro fica como está', async () => {
  const loan = await makeLoan({ since: '2026-02-01' });
  await correction(loan, '2026-02-05', 32900);
  await pay(loan, '2026-01-20', 53000);
  await pay(loan, '2026-02-10', 53000, { category: otherCategoryId });
  await pay(loan, '2026-02-11', 53000, { reconciled: true });
  await pay(loan, '2026-03-30', 53000);
  const before = await rows(loan.checking);
  assert.deepEqual((await run(loan, '2026-02-28')).splits, []);
  assert.deepEqual(await rows(loan.checking), before);
});

test('o agendamento do pagamento fica só no pai', async () => {
  const loan = await makeLoan();
  await correction(loan, '2026-02-05', 32900);
  await pay(loan, '2026-02-10', 53000);
  const [debit] = await rows(loan.checking);
  const schedule = await api.createSchedule({ name: 'Parcela', date: '2026-02-10', amount: -53000, amountOp: 'is', account: loan.checking, payee: loan.payee });
  await sdk.batchUpdateTransactions({ updated: [{ id: debit.id, schedule }, { id: debit.transfer_id, schedule }] });
  await run(loan, '2026-02-10');
  const [payment] = await rows(loan.checking);
  assert.equal(payment.schedule, schedule);
  assert.deepEqual((await rows(loan.debt)).filter(t => t.amount > 0).map(t => t.schedule), [null, null]);
});

test('período vencido ainda não corrigido adia a divisão', async () => {
  const loan = await makeLoan();
  await pay(loan, '2026-02-10', 53000);
  const result = await run(loan, '2026-02-10');
  assert.deepEqual(result.waiting.map(w => w.date), ['2026-02-10']);
  assert.equal(loan.store.read().contas[loan.debt].separados, undefined);
});

test('dry-run informa a divisão sem gravar no orçamento nem no controle', async () => {
  const loan = await makeLoan();
  await correction(loan, '2026-02-05', 32900);
  await pay(loan, '2026-02-10', 53000);
  const stored = loan.store.read();
  const result = await run(loan, '2026-02-10', { dryRun: true });
  assert.equal(result.splits.length, 1);
  assert.equal((await rows(loan.checking))[0].is_parent, false);
  assert.deepEqual(loan.store.read(), stored);
});

test('opção: ligada por padrão só no prefixado, e só vale dali em diante', async () => {
  /** @type {any} */
  const index = { tipo: 'indice', taxa: null, indice: { chave: 'ipca', percentualCdi: null }, diaBase: 5, deflacao: false };
  const base = applyTerms({ schemaVersion: 1, contas: {} }, 'a', index, '2026-01-01');
  assert.equal(splitEnabled(base.contas.a), false);
  const on = applySplitOption(base, 'a', true, '2026-03-01');
  assert.equal(on.contas.a.separarDesde, '2026-03-01');
  assert.equal(applySplitOption(on, 'a', undefined, '2026-04-01'), on);
  const off = applySplitOption(on, 'a', false, '2026-04-01');
  assert.equal(off.contas.a.separarDesde, undefined);
  assert.equal(applySplitOption(off, 'a', true, '2026-05-01').contas.a.separarDesde, '2026-05-01');
  assert.equal(splitEnabled(applyTerms(base, 'b', PRICE, '2026-01-01').contas.b), true);
});

test('condições gravadas antes da opção começam a valer no primeiro tick, sem retroagir', async () => {
  const loan = await makeLoan();
  const doc = loan.store.read();
  delete doc.contas[loan.debt].separarDesde;
  loan.store.write(doc);
  await correction(loan, '2026-02-05', 32900);
  await pay(loan, '2026-02-10', 53000);
  assert.deepEqual((await run(loan, '2026-02-15')).splits, []);
  assert.equal(loan.store.read().contas[loan.debt].separarDesde, '2026-02-15');
});

test('conta sem opção, com extrato ou sem a categoria Juros não é tocada', async () => {
  const loan = await makeLoan();
  await correction(loan, '2026-02-05', 32900);
  await pay(loan, '2026-02-10', 53000);
  const withContract = await run(loan, '2026-02-10', { contractsDoc: { contas: { [loan.debt]: {} } } });
  assert.deepEqual(withContract.splits, []);
  const noCategory = await run(loan, '2026-02-10',
    { api: { ...api, sync: async () => {}, getCategoryGroups: async () => [] } });
  assert.match(noCategory.warnings[0], /Juros e encargos de crédito/);
  const offline = await run(loan, '2026-02-10',
    { api: { ...api, sync: async () => { throw new Error('offline'); } } });
  assert.match(offline.warnings[0], /offline/);
  loan.store.write(applySplitOption(loan.store.read(), loan.debt, false, '2026-02-10'));
  assert.deepEqual((await run(loan, '2026-02-10')).splits, []);
  assert.equal((await rows(loan.checking))[0].is_parent, false);
});
