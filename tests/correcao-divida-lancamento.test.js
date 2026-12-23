'use strict';
// Lançamento da correção no razão: idempotência, não recriação, índice adiado, gates.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runCorrections, findCategoryId, importedId } = require('../actual/correcao-divida-lancamento.js');
const { applyTerms, createConditionsStore } = require('../actual/condicoes-divida.js');
const { emBanco } = require('./_documentos.js');

/** @type {any} */
const PRE = { tipo: 'prefixado', taxa: { valor: 0.02, periodo: 'mensal' }, indice: null, diaBase: 7, deflacao: false };
/** @type {any} */
const IPCA = { tipo: 'indice-taxa', taxa: { valor: 0.02, periodo: 'mensal' }, indice: { chave: 'ipca', percentualCdi: null }, diaBase: 7, deflacao: false };
const CONTAS = [{ id: 'a1', rotulo: 'Empréstimo Teste', papel: 'emprestimo', dividaId: null }];
/** @type {any} */
const NO_INDICES = { mensal: {}, datado: {}, diario: {} };

/** @param {{terms?: any, activated?: string, balance?: number, categories?: any[]}} [options] */
function makeEnv({ terms = PRE, activated = '2026-11-07', balance = -100000, categories } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lanc-'));
  const store = createConditionsStore(emBanco(path.join(dir, 'c.json')));
  store.write(applyTerms({ schemaVersion: 1, contas: {} }, 'a1', terms, activated));
  /** @type {any[]} */
  const entries = [{ id: 'seed', date: '2026-10-01', amount: balance }];
  const calls = { payees: 0 };
  const api = {
    getTransactions: async (_id, from, to) => entries.filter(e => e.date >= from && e.date <= to),
    addTransactions: async (_id, list) => { list.forEach((t, i) => entries.push({ ...t, id: `n${entries.length}${i}` })); },
    sync: async () => {},
    getCategories: async () => categories ?? [{ id: 'cat1', name: '💸 Juros e encargos de crédito' }],
    getPayees: async () => [],
    createPayee: async () => { calls.payees++; return 'payee1'; },
  };
  return { store, entries, api, calls };
}

/** @param {any} env @param {any} [over] */
const run = (env, over = {}) => runCorrections({
  today: '2026-12-07', contas: CONTAS, contractsDoc: { contas: {} }, loanLinked: () => false,
  store: env.store, api: env.api, indicesFor: async () => NO_INDICES, note: p => `nota ${p.amount}`, ...over,
});

test('lança uma correção por período, na data-base, aumentando o saldo devedor', async () => {
  const env = makeEnv();
  const result = await run(env);
  assert.equal(result.posted.length, 1);
  const posted = env.entries.at(-1);
  assert.deepEqual({ date: posted.date, amount: posted.amount, payee: posted.payee, category: posted.category,
    imported_id: posted.imported_id, notes: posted.notes },
  { date: '2026-12-07', amount: -2000, payee: 'payee1', category: 'cat1',
    imported_id: importedId('a1', '2026-12-07'), notes: 'nota 2000' });
  assert.equal(env.store.read().contas.a1.ultimoPeriodo, '2026-12-07');
});

test('segunda execução no mesmo dia não lança de novo', async () => {
  const env = makeEnv();
  await run(env);
  const second = await run(env);
  assert.equal(second.posted.length, 0);
  assert.equal(env.entries.filter(e => e.imported_id).length, 1);
});

test('lançamento apagado pelo usuário não é recriado', async () => {
  const env = makeEnv();
  await run(env);
  env.entries.splice(env.entries.findIndex(e => e.imported_id), 1);
  const again = await run(env);
  assert.equal(again.posted.length, 0);
  assert.equal(env.entries.filter(e => e.imported_id).length, 0);
});

test('queda entre lançar e gravar o controle: acha o lançamento e só avança o controle', async () => {
  const env = makeEnv();
  env.entries.push({ id: 'x', date: '2026-12-07', amount: -2000, imported_id: importedId('a1', '2026-12-07') });
  const result = await run(env);
  assert.equal(result.posted.length, 0);
  assert.equal(env.entries.filter(e => e.imported_id).length, 1);
  assert.equal(env.store.read().contas.a1.ultimoPeriodo, '2026-12-07');
});

test('índice não divulgado adia; depois lança com a data da data-base', async () => {
  const env = makeEnv({ terms: IPCA });
  const waiting = await run(env);
  assert.deepEqual(waiting.waiting, [{ accountId: 'a1', to: '2026-12-07', missing: 'ipca' }]);
  assert.equal(env.entries.length, 1);
  assert.equal(env.store.read().contas.a1.ultimoPeriodo, null);
  const published = await run(env, { today: '2026-12-11',
    indicesFor: async () => ({ ...NO_INDICES, mensal: { ipca: { '2026-11': 0.004 } } }) });
  assert.equal(published.posted.length, 1);
  assert.equal(env.entries.at(-1).date, '2026-12-07');
  assert.equal(env.entries.at(-1).amount, -Math.round(100000 * (1.02 * 1.004 - 1)));
});

test('sem a categoria de juros não lança e avisa', async () => {
  const env = makeEnv({ categories: [{ id: 'c', name: 'Mercado' }] });
  const result = await run(env);
  assert.equal(result.posted.length, 0);
  assert.equal(env.entries.length, 1);
  assert.match(result.warnings[0], /Juros e encargos de crédito/);
  assert.equal(env.store.read().contas.a1.ultimoPeriodo, null);
});

test('dry-run não escreve no orçamento nem no controle', async () => {
  const env = makeEnv();
  const result = await run(env, { dryRun: true });
  assert.equal(result.posted.length, 1);
  assert.equal(env.entries.length, 1);
  assert.equal(env.store.read().contas.a1.ultimoPeriodo, null);
});

test('conta com extrato ou Loan vinculado é ignorada', async () => {
  const withContract = makeEnv();
  assert.equal((await run(withContract, { contractsDoc: { contas: { a1: {} } } })).posted.length, 0);
  const withLoan = makeEnv();
  assert.equal((await run(withLoan, { loanLinked: () => true })).posted.length, 0);
  assert.equal(withLoan.entries.length, 1);
});

test('períodos atrasados saem em ordem, compondo sobre o saldo já corrigido', async () => {
  const env = makeEnv();
  const result = await run(env, { today: '2027-01-10' });
  assert.deepEqual(result.posted.map(p => p.to), ['2026-12-07', '2027-01-07']);
  assert.equal(result.posted[0].amount, 2000);
  assert.equal(result.posted[1].amount, Math.round(102000 * 0.02));
});

test('valor zero avança o controle sem lançar', async () => {
  const env = makeEnv({ balance: 0 });
  const result = await run(env);
  assert.equal(result.posted.length, 0);
  assert.equal(env.entries.length, 1);
  assert.equal(env.store.read().contas.a1.ultimoPeriodo, '2026-12-07');
});

test('findCategoryId ignora emoji e caixa', () => {
  assert.equal(findCategoryId([{ id: 'x', name: 'Juros e encargos de crédito' }]), 'x');
  assert.equal(findCategoryId([{ id: 'x', name: 'Juros' }]), null);
});
