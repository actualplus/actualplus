'use strict';
// Fase debtCorrections do pipeline com dependências falsas (sem Actual real): o que ela
// escreve no razão, idempotência, DRY_RUN, categoria ausente e conta com extrato/Pluggy.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const pipeline = /** @type {any} */ (require('../orchestration/pipeline.js'));
const { runCorrections } = require('../actual/correcao-divida-lancamento.js');
const { applyTerms, createConditionsStore } = require('../actual/condicoes-divida.js');
const { emBanco } = require('./_documentos.js');

const TODAY = '2026-12-07';
/** @type {any} */
const TERMS = { tipo: 'prefixado', taxa: { valor: 0.02, periodo: 'mensal' }, indice: null, diaBase: 7, deflacao: false };
const NO_INDICES = { mensal: {}, datado: {}, diario: {} };
const NOTE = 'Correção: 2% a.m.';
const CATEGORY = { id: 'cat1', name: '💸 Juros e encargos de crédito' };

afterEach(() => pipeline.setFlags({ DRY_RUN: false }));

/** @param {{categories?: any[], contas?: any[], contractsDoc?: any, loanLinked?: boolean}} [options] */
function makeEnv({ categories = [CATEGORY], contas, contractsDoc = { contas: {} }, loanLinked = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fase-correcao-'));
  const store = createConditionsStore(emBanco(path.join(dir, 'c.json')));
  store.write(applyTerms({ schemaVersion: 1, contas: {} }, 'a1', TERMS, '2026-11-07'));
  /** @type {any[]} */
  const entries = [{ id: 'seed', date: '2026-10-01', amount: -100000 }];
  const api = {
    getTransactions: async (_id, from, to) => entries.filter(e => e.date >= from && e.date <= to),
    addTransactions: async (_id, list) => { for (const t of list) entries.push({ ...t, id: `n${entries.length}` }); },
    sync: async () => {},
    getCategories: async () => categories,
    getPayees: async () => [],
    createPayee: async () => 'payee1',
  };
  const accounts = contas ?? [{ id: 'a1', rotulo: 'Empréstimo Teste', papel: 'emprestimo', dividaId: null }];
  /** @type {string[]} */
  const calls = [];
  const getTransactions = api.getTransactions;
  api.getTransactions = async (...args) => { calls.push('readLedger'); return getTransactions(...args); };
  // O refresh real (SDK) não existe no teste: a fase passa o dela e `refreshStub` o substitui.
  const runTick = ({ dryRun, refreshStub }) => runCorrections({
    today: TODAY, dryRun, refresh: refreshStub && (async () => { calls.push('refresh'); return refreshStub(); }), contas: accounts, contractsDoc, loanLinked: () => loanLinked, store, api,
    indicesFor: async () => NO_INDICES, note: () => NOTE,
  });
  return { store, entries, runTick, calls };
}

/** @param {any} env @returns {Promise<any>} */
async function runPhase(env) {
  const ctx = { warnings: [] };
  await pipeline.doDebtCorrections(ctx, env.runTick);
  return ctx;
}

test('a fase lança um período na data-base com valor, categoria, favorecido e nota', async () => {
  const env = makeEnv();
  const ctx = await runPhase(env);
  assert.equal(ctx.debtCorrections.length, 1);
  assert.equal(env.entries.length, 2);
  const { date, amount, payee, category, notes } = env.entries[1];
  assert.deepEqual({ date, amount, payee, category, notes },
    { date: TODAY, amount: -2000, payee: 'payee1', category: 'cat1', notes: NOTE });
  assert.deepEqual(ctx.warnings, []);
});

test('segunda execução no mesmo dia não duplica o lançamento', async () => {
  const env = makeEnv();
  await runPhase(env);
  const second = await runPhase(env);
  assert.equal(env.entries.length, 2);
  assert.deepEqual(second.debtCorrections, []);
});

test('lançamento apagado não é recriado: o último período fica no arquivo de condições', async () => {
  const env = makeEnv();
  await runPhase(env);
  env.entries.pop();
  const second = await runPhase(env);
  assert.equal(env.store.read().contas.a1.ultimoPeriodo, TODAY);
  assert.equal(env.entries.length, 1);
  assert.deepEqual(second.debtCorrections, []);
});

test('DRY_RUN não escreve no razão nem no controle', async () => {
  pipeline.setFlags({ DRY_RUN: true });
  const env = makeEnv();
  const ctx = await runPhase(env);
  assert.equal(env.entries.length, 1);
  assert.equal(env.store.read().contas.a1.ultimoPeriodo, null);
  assert.equal(ctx.debtCorrections.length, 1);
});

test('categoria ausente: não lança e registra o aviso no contexto', async () => {
  const env = makeEnv({ categories: [{ id: 'c', name: 'Mercado' }] });
  const ctx = await runPhase(env);
  assert.equal(env.entries.length, 1);
  assert.deepEqual(ctx.debtCorrections, []);
  assert.equal(ctx.warnings.length, 1);
  assert.equal(ctx.warnings[0].phase, 'debtCorrections');
  assert.match(ctx.warnings[0].msg, /Juros e encargos de crédito/);
});

test('conta com extrato ou Loan da Pluggy é ignorada', async () => {
  const withStatement = makeEnv({ contractsDoc: { contas: { a1: {} } } });
  assert.deepEqual((await runPhase(withStatement)).debtCorrections, []);
  assert.equal(withStatement.entries.length, 1);
  const withLoan = makeEnv({ loanLinked: true });
  assert.deepEqual((await runPhase(withLoan)).debtCorrections, []);
  assert.equal(withLoan.entries.length, 1);
});

test('falha do tick vira aviso da fase em vez de derrubar o pipeline', async () => {
  const ctx = { warnings: [] };
  await pipeline.doDebtCorrections(ctx, async () => { throw new Error('sdk fora'); });
  assert.deepEqual(ctx.warnings, [{ phase: 'debtCorrections', msg: 'sdk fora' }]);
});

test('tick com bank sync pulado recarrega o orçamento antes de ler o razão', async () => {
  const env = makeEnv();
  const order = [];
  const ctx = { warnings: [] };
  await pipeline.doDebtCorrections(ctx, opts => env.runTick({ ...opts, refreshStub: async () => { order.push('refresh'); } }));
  assert.equal(ctx.debtCorrections.length, 1);
  assert.deepEqual(order, ['refresh']);
  assert.equal(env.calls[0], 'refresh');
  assert.equal(env.calls[1], 'readLedger');
});

test('falha do refresh: nada lançado e aviso registrado', async () => {
  const env = makeEnv();
  const ctx = { warnings: [] };
  await pipeline.doDebtCorrections(ctx, opts => env.runTick({ ...opts, refreshStub: async () => { throw new Error('rede fora'); } }));
  assert.equal(env.entries.length, 1);
  assert.equal(env.calls.includes('readLedger'), false);
  assert.deepEqual(ctx.debtCorrections, []);
  assert.match(ctx.warnings[0].msg, /rede fora/);
});

test('bank sync que já recarregou no tick dispensa novo refresh', async () => {
  const env = makeEnv();
  const ctx = { warnings: [], budgetRefreshed: true };
  let received = 'não chamado';
  await pipeline.doDebtCorrections(ctx, opts => { received = opts.refresh; return env.runTick(opts); });
  assert.equal(received, undefined);
  ctx.budgetRefreshed = false;
  await pipeline.doDebtCorrections(ctx, opts => { received = opts.refresh; return env.runTick(opts); });
  assert.equal(typeof received, 'function');
});

test('fase debtPaymentSplits: respeita o DRY_RUN e leva os avisos ao relatório', async () => {
  pipeline.setFlags({ DRY_RUN: false });
  const seen = [];
  const ctx = { warnings: [] };
  await pipeline.doDebtPaymentSplits(ctx, async opts => {
    seen.push(opts);
    return { splits: [{ name: 'Empréstimo Teste', date: TODAY, interest: 100, principal: 200 }],
      waiting: [{ accountId: 'a1', date: TODAY }], warnings: ['sem categoria'] };
  });
  assert.deepEqual(seen, [{ dryRun: false }]);
  assert.deepEqual(ctx.warnings, [{ phase: 'debtPaymentSplits', msg: 'sem categoria' }]);
  await pipeline.doDebtPaymentSplits(ctx, async () => { throw new Error('sem orçamento'); });
  assert.deepEqual(ctx.warnings.at(-1), { phase: 'debtPaymentSplits', msg: 'sem orçamento' });
});
