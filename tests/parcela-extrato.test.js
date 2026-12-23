'use strict';
// Divisão de juros e principal pelos juros que o extrato do contrato informa por prestação,
// contra o motor real do Actual, só a rede de fora.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const api = require('@actual-app/api');
const {
  createConditionsStore, extractSplitOption, applyExtractSplitOption, applyTerms,
} = require('../actual/condicoes-divida.js');
const { importedId } = require('../actual/correcao-divida-lancamento.js');
const { validateStatement, mergeContract } = require('../actual/contratos-divida.js');
const { runPaymentSplits, runRetroactiveSplits } = require('../actual/parcela-divida.js');
const { futureInterest } = require('../actual/parcela-extrato.js');
const { priceStatement, INSTALLMENT } = require('./_extrato-price.js');
const { emBanco } = require('./_documentos.js');

const apiEntry = require.cache[require.resolve('@actual-app/api')];
const originalApi = apiEntry.exports;
let dir;
let sdk;
let jurosId;
let otherCategoryId;
let serial = 0;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-parcela-extrato-'));
  const engine = await api.init({ dataDir: dir });
  await engine.send('create-budget', { budgetName: 'Synthetic statement test', avoidUpload: true });
  const expenses = await api.createCategoryGroup({ name: 'Despesas' });
  jurosId = await api.createCategory({ name: '💸 Juros e encargos de crédito', group_id: expenses });
  otherCategoryId = await api.createCategory({ name: 'Moradia', group_id: expenses });
  apiEntry.exports = { ...api, init: async () => engine, downloadBudget: async () => {}, sync: async () => {} };
  sdk = require('../actual/sdk.js');
});

after(async () => {
  apiEntry.exports = originalApi;
  await api.shutdown();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function makeLoan(statement = priceStatement()) {
  serial += 1;
  const checking = await api.createAccount({ name: `Corrente ${serial}` });
  const debt = await api.createAccount({ name: `Pessoal ${serial}`, offbudget: true });
  const payee = (await api.getPayees()).find(p => p.transfer_acct === debt).id;
  const store = createConditionsStore(emBanco(path.join(dir, `condicoes-${serial}.json`)));
  const contas = [{ id: debt, rotulo: 'Empréstimo Teste', papel: 'emprestimo', dividaId: null }];
  const contractsDoc = { schemaVersion: 1, contas: { [debt]: statement } };
  return { checking, debt, payee, store, contas, contractsDoc };
}

/** Opção ligada (padrão) desde `since`, como o primeiro tick depois de importar o extrato. */
function enable(loan, since, choice) {
  loan.store.write(applyExtractSplitOption(loan.store.read(), loan.debt,
    loan.contractsDoc.contas[loan.debt], choice, since));
}

const pay = (loan, date, amount = INSTALLMENT, extra = {}) => api.addTransactions(loan.checking,
  [{ date, amount: -amount, payee: loan.payee, ...extra }], { runTransfers: true });

const rows = async accountId => (await api.getTransactions(accountId, '2026-01-01', '2027-01-01'))
  .sort((a, b) => a.date.localeCompare(b.date));

/** @returns {any} */
const input = (loan, today, over = {}) => ({
  today, contas: loan.contas, contractsDoc: loan.contractsDoc, loanLinked: () => false,
  store: loan.store, api: { ...api, sync: async () => {} },
  write: lot => sdk.batchUpdateTransactions(lot), ...over,
});
const run = (loan, today, over) => runPaymentSplits(input(loan, today, over));
const retro = (loan, today, confirm) => runRetroactiveSplits(input(loan, today, { accountId: loan.debt, confirm }));

const parts = payment => payment.subtransactions.map(c => [c.amount, c.category])
  .sort((a, b) => Number(Boolean(b[1])) - Number(Boolean(a[1])));
const row = (loan, index) => loan.contractsDoc.contas[loan.debt].prestacoes[index];

test('extrato com prestações futuras valida e a fusão com extrato mais novo as mantém', () => {
  const statement = priceStatement();
  assert.deepEqual(validateStatement(statement), []);
  statement.prestacoes[5].mora = 250;
  const newer = priceStatement();
  newer.prestacoes = newer.prestacoes.slice(0, 5);
  const merged = mergeContract(statement, newer);
  assert.equal(merged.prestacoes.length, 12);
  assert.equal(merged.prestacoes[5].pagamento, null);
  assert.equal(merged.prestacoes[5].mora, 250);
});

test('pagamento é dividido pelos juros da prestação que casa, uma vez só', async () => {
  const loan = await makeLoan();
  enable(loan, '2026-04-20');
  await pay(loan, '2026-05-11');
  const result = await run(loan, '2026-05-11');
  const { juros, amortizacao } = row(loan, 4);
  assert.deepEqual(result.splits.map(s => [s.interest, s.principal]), [[juros, amortizacao]]);
  const [payment] = await rows(loan.checking);
  assert.deepEqual(parts(payment), [[-juros, jurosId], [-amortizacao, null]]);
  const credits = (await rows(loan.debt)).filter(t => t.amount > 0);
  assert.equal(credits.reduce((sum, t) => sum + t.amount, 0), INSTALLMENT);
  assert.deepEqual((await run(loan, '2026-05-12')).splits, []);
});

test('prestação com parte paga por FGTS casa com o débito líquido', async () => {
  const statement = priceStatement();
  statement.prestacoes[4].fgts = 30000;
  const loan = await makeLoan(statement);
  enable(loan, '2026-04-20');
  const net = INSTALLMENT - 30000;
  await pay(loan, '2026-05-10', net);
  const result = await run(loan, '2026-05-10');
  const { juros } = row(loan, 4);
  assert.deepEqual(result.splits.map(s => [s.date, s.interest, s.principal]), [['2026-05-10', juros, net - juros]]);
});

test('FGTS com encargos de atraso também casa pelo valor líquido', async () => {
  const statement = priceStatement();
  Object.assign(statement.prestacoes[4], { fgts: 30000, mora: 900 });
  const loan = await makeLoan(statement);
  enable(loan, '2026-04-20');
  const net = INSTALLMENT - 30000 + 900;
  await pay(loan, '2026-05-10', net);
  const result = await run(loan, '2026-05-10');
  assert.deepEqual(result.splits.map(s => [s.date, s.interest]), [['2026-05-10', row(loan, 4).juros + 900]]);
});

test('sem FGTS o valor líquido não vale e o débito fora do bruto segue recusado', async () => {
  const withoutFgts = await makeLoan();
  enable(withoutFgts, '2026-04-20');
  await pay(withoutFgts, '2026-05-10', INSTALLMENT - 30000);
  assert.deepEqual((await run(withoutFgts, '2026-05-10')).splits, []);

  const statement = priceStatement();
  statement.prestacoes[4].fgts = 30000;
  const withFgts = await makeLoan(statement);
  enable(withFgts, '2026-04-20');
  await pay(withFgts, '2026-05-10', INSTALLMENT - 20000);
  assert.deepEqual((await run(withFgts, '2026-05-10')).splits, []);
});

test('projeção dos juros da parcela agendada usa o líquido do FGTS', () => {
  const statement = priceStatement();
  statement.prestacoes[5].fgts = 30000;
  const due = { date: '2026-06-10', paid: INSTALLMENT - 30000 };
  assert.equal(futureInterest(statement, due), statement.prestacoes[5].juros);
  assert.equal(futureInterest(statement, { ...due, paid: INSTALLMENT - 20000 }), null);

  const withoutFgts = priceStatement();
  assert.equal(futureInterest(withoutFgts, due), null);
  assert.equal(futureInterest(withoutFgts, { ...due, paid: INSTALLMENT }), withoutFgts.prestacoes[5].juros);
});

test('juros por atraso somam aos juros e o pagamento atrasado casa pela data de pagamento', async () => {
  const statement = priceStatement();
  Object.assign(statement.prestacoes[4], { pagamento: '2026-05-25', mora: 900, prestacao: INSTALLMENT + 900 });
  const loan = await makeLoan(statement);
  enable(loan, '2026-04-20');
  await pay(loan, '2026-05-25', INSTALLMENT + 900);
  const result = await run(loan, '2026-05-25');
  assert.deepEqual(result.splits.map(s => s.interest), [statement.prestacoes[4].juros + 900]);
});

test('valor ou data fora da janela não casa, e o pagamento fica para um extrato mais novo', async () => {
  const loan = await makeLoan();
  enable(loan, '2026-04-20');
  await pay(loan, '2026-05-10', INSTALLMENT - 500);
  await pay(loan, '2026-06-14');
  assert.deepEqual((await run(loan, '2026-06-14')).splits, []);
  assert.equal(loan.store.read().extratos[loan.debt].separados, undefined);
});

test('duas parcelas iguais na mesma janela: uma prestação só serve a um pagamento', async () => {
  const loan = await makeLoan();
  enable(loan, '2026-04-20');
  await pay(loan, '2026-05-09');
  await pay(loan, '2026-05-10');
  const result = await run(loan, '2026-05-10');
  assert.deepEqual(result.splits.map(s => s.date), ['2026-05-10']);
  assert.deepEqual((await run(loan, '2026-05-11')).splits, []);
});

test('prestação sem juros no extrato cai na correção lançada desde o pagamento anterior', async () => {
  const statement = priceStatement();
  statement.prestacoes[4].juros = null;
  const loan = await makeLoan(statement);
  enable(loan, '2026-04-20');
  await api.addTransactions(loan.debt, [{ date: '2026-05-05', amount: -4200, imported_id: importedId(loan.debt, '2026-05-05') }]);
  await pay(loan, '2026-05-10');
  const result = await run(loan, '2026-05-10');
  assert.deepEqual(result.splits.map(s => [s.interest, s.principal]), [[4200, INSTALLMENT - 4200]]);
});

test('pagamento categorizado em despesa ou conciliado fica como está', async () => {
  const loan = await makeLoan();
  enable(loan, '2026-04-20');
  await pay(loan, '2026-05-10', INSTALLMENT, { category: otherCategoryId });
  await pay(loan, '2026-06-10', INSTALLMENT, { reconciled: true });
  const before = await rows(loan.checking);
  assert.deepEqual((await run(loan, '2026-06-10')).splits, []);
  assert.deepEqual(await rows(loan.checking), before);
});

test('opção: ligada por padrão com juros por prestação, desligada sem eles, e escolha vale', async () => {
  const statement = priceStatement();
  const empty = { schemaVersion: 1, contas: {} };
  assert.equal(extractSplitOption(empty, 'a', statement).enabled, true);
  const onlyNext = priceStatement();
  for (const p of onlyNext.prestacoes.slice(1)) p.juros = null;
  assert.equal(extractSplitOption(empty, 'a', onlyNext).enabled, false);
  const off = applyExtractSplitOption(empty, 'a', statement, false, '2026-04-20');
  assert.deepEqual(extractSplitOption(off, 'a', statement), { enabled: false, choice: false, since: undefined, done: [] });
  assert.equal(applyExtractSplitOption(off, 'a', statement, true, '2026-05-01').extratos.a.separarDesde, '2026-05-01');
  /** @type {any} */
  const fromConditions = { schemaVersion: 1, contas: { a: { separarJuros: false } } };
  assert.equal(extractSplitOption(fromConditions, 'a', statement).enabled, false);

  const loan = await makeLoan();
  enable(loan, '2026-04-20', false);
  await pay(loan, '2026-05-10');
  assert.deepEqual((await run(loan, '2026-05-10')).splits, []);
});

test('o primeiro tick liga a opção de hoje em diante, sem retroagir', async () => {
  const loan = await makeLoan();
  await pay(loan, '2026-04-10');
  assert.deepEqual((await run(loan, '2026-04-20')).splits, []);
  assert.equal(loan.store.read().extratos[loan.debt].separarDesde, '2026-04-20');
  assert.equal((await rows(loan.checking))[0].is_parent, false);
});

test('retroativa: a pré-visualização não grava e só o confirmado é dividido', async () => {
  const loan = await makeLoan();
  await pay(loan, '2026-02-10');
  await pay(loan, '2026-03-10');
  await pay(loan, '2026-05-10');
  const preview = await retro(loan, '2026-05-20');
  assert.deepEqual(preview.splits.map(s => [s.date, s.interest]),
    [['2026-02-10', row(loan, 1).juros], ['2026-03-10', row(loan, 2).juros]], 'só prestação paga');
  assert.equal((await rows(loan.checking)).some(t => t.is_parent), false);
  assert.deepEqual(loan.store.read().contas, {});
  assert.equal(loan.store.read().extratos, undefined);

  const [first] = preview.splits;
  const applied = await retro(loan, '2026-05-20', [{ transactionId: first.transactionId, interest: first.interest }]);
  assert.equal(applied.splits.length, 1);
  assert.deepEqual((await rows(loan.checking)).map(t => t.is_parent), [true, false, false]);
  assert.deepEqual((await retro(loan, '2026-05-20')).splits.map(s => s.date), ['2026-03-10']);

  const stale = await retro(loan, '2026-05-20', [{ transactionId: preview.splits[1].transactionId, interest: 1 }]);
  assert.deepEqual(stale.splits, [], 'juros diferente do que o usuário viu não grava');
});

test('retroativa: prestação paga em parte com FGTS casa pelo líquido', async () => {
  const statement = priceStatement();
  statement.prestacoes[1].fgts = 40000;
  const loan = await makeLoan(statement);
  await pay(loan, '2026-02-10', INSTALLMENT - 40000);
  const preview = await retro(loan, '2026-05-20');
  assert.deepEqual(preview.splits.map(s => [s.date, s.interest]), [['2026-02-10', row(loan, 1).juros]]);
});

test('retroativa: a confirmação preserva a escolha de não separar e o que já foi avaliado', async () => {
  const loan = await makeLoan();
  /** @type {any} */
  const terms = { tipo: 'sem-correcao', taxa: null, indice: null, diaBase: 5, deflacao: false };
  const base = applyTerms({ schemaVersion: 1, contas: {} }, loan.debt, terms, '2026-01-10');
  loan.store.write({ ...base, contas: { [loan.debt]: { ...base.contas[loan.debt],
    separarJuros: false, separarDesde: '2026-01-10', separados: ['pagamento-antigo'] } } });
  await pay(loan, '2026-02-10');
  await pay(loan, '2026-03-10');
  const [first] = (await retro(loan, '2026-05-20')).splits;
  await retro(loan, '2026-05-20', [{ transactionId: first.transactionId, interest: first.interest }]);

  const saved = loan.store.read().extratos[loan.debt];
  assert.equal(saved.separarJuros, false, 'a escolha das condições continua valendo');
  assert.equal(saved.separarDesde, '2026-01-10');
  assert.deepEqual(saved.separados, ['pagamento-antigo', first.transactionId]);

  assert.deepEqual((await run(loan, '2026-05-20')).splits, [], 'o tick automático não volta a separar');
  assert.equal(loan.store.read().extratos[loan.debt].separarJuros, false);
  assert.equal((await rows(loan.checking)).filter(t => t.is_parent).length, 1);
});
