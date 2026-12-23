'use strict';
require('./_setup');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const config   = require('../config/config.js');
const { loansStore } = require('../actual/loans-store.js');
const { investmentsStore } = require('../actual/investments-store.js');
const { normalizeLoan } = require('../actual/loans.js');
const { normalizeInvestment } = require('../actual/investments.js');
const { esquecerDocumentos } = require('./_documentos.js');

const AT = '2026-12-01T10:00:00.000Z';
const ITEM = { id: 'item-1', institutionName: 'Banco Exemplo' };
const loan = normalizeLoan({ raw: { id: 'l1', ipocCode: 'L1', type: 'LOAN' }, itemId: ITEM.id, institutionName: ITEM.institutionName });
const position = normalizeInvestment({ raw: { id: 'p1', type: 'FIXED_INCOME', balance: 100 }, itemId: ITEM.id });

/** Pipeline com a Pluggy trocada por respostas fixas. @param {Record<string, any>} stubs @param {(run: (name: string, ctx: any) => Promise<any>) => Promise<void>} fn */
async function comPluggy(stubs, fn) {
  const files = { '../pluggy/items.js': { resolvePluggyItems: () => [ITEM] }, ...stubs };
  const pipelineFile = require.resolve('../orchestration/pipeline.js');
  const saved = new Map([[pipelineFile, require.cache[pipelineFile]]]);
  for (const [name, exports] of Object.entries(files)) {
    const filename = require.resolve(name);
    const real = require(name);
    saved.set(filename, require.cache[filename]);
    require.cache[filename] = /** @type {any} */ ({ id: filename, filename, loaded: true, children: [], paths: [], exports: { ...real, ...exports } });
  }
  delete require.cache[pipelineFile];
  const { contas } = config.actualBudget;
  const { clientId, clientSecret } = config.pluggy;
  config.actualBudget.contas = [{ id: 'inv', rotulo: 'Investimentos', papel: 'investimento', investimentoItemIds: [ITEM.id] }];
  config.pluggy.clientId = 'id';
  config.pluggy.clientSecret = 'secret';
  try {
    const { PHASES } = require('../orchestration/pipeline.js');
    await fn((name, ctx) => PHASES.find(phase => phase.name === name).fn(ctx));
  } finally {
    config.actualBudget.contas = contas;
    Object.assign(config.pluggy, { clientId, clientSecret });
    for (const [filename, entry] of saved) { if (entry) require.cache[filename] = entry; else delete require.cache[filename]; }
    esquecerDocumentos('consent-health', 'investments', 'loans');
  }
}

const consentStubs = authorization => ({ '../pluggy/consents.js': {
  fetchItemStatus: async () => ({ status: 'UPDATED', executionStatus: 'SUCCESS', staleProducts: [] }),
  fetchItemConsents: async () => [{ id: 'c1', products: ['LOANS'], expiresAt: null, revokedAt: null }],
  fetchItemAuthorization: authorization,
} });
const novoCtx = () => ({ warnings: [] });

test('autorização vencida: dívida e investimento vazios mantêm o último dado', async () => {
  await comPluggy({
    ...consentStubs(async () => ({ expiresAt: '2026-01-01T00:00:00.000Z', expired: false })),
    '../pluggy/loans.js': { fetchItemLoans: async () => [] },
    '../pluggy/investments.js': { fetchItemInvestments: async () => [] },
  }, async run => {
    loansStore.recordBatch({ attemptedAt: AT, successes: new Map([[ITEM.id, [loan]]]), failures: new Map() });
    investmentsStore.recordBatch({ attemptedAt: AT, successes: new Map([[ITEM.id, [position]]]), failures: new Map() });
    const ctx = novoCtx();
    await run('consentHealthCheck', ctx);
    assert.equal(ctx.consentHealth.get(ITEM.id).state, 'authorization-expired');
    await run('loansCheck', ctx);
    assert.deepEqual(ctx.loans.get(ITEM.id), [loan]);
    assert.equal(loansStore.read().items[ITEM.id].lastAttemptState, 'unavailable');
    await run('investmentsCheck', ctx);
    assert.deepEqual(investmentsStore.read().items[ITEM.id].positions, [position]);
    assert.equal(investmentsStore.read().items[ITEM.id].lastSuccessAt, AT);
  });
});

test('conexão saudável: dívida quitada some', async () => {
  await comPluggy({
    ...consentStubs(async () => ({ expiresAt: '2099-01-01T00:00:00.000Z', expired: false })),
    '../pluggy/loans.js': { fetchItemLoans: async () => [] },
  }, async run => {
    loansStore.recordBatch({ attemptedAt: AT, successes: new Map([[ITEM.id, [loan]]]), failures: new Map() });
    const ctx = novoCtx();
    await run('consentHealthCheck', ctx);
    await run('loansCheck', ctx);
    assert.deepEqual(ctx.loans.get(ITEM.id), []);
  });
});

test('espelho ilegível não derruba a saúde da conexão e mantém a validade conhecida', async () => {
  let falha = false;
  await comPluggy(consentStubs(async () => {
    if (falha) throw new Error('502');
    return { expiresAt: '2099-01-01T00:00:00.000Z', expired: false };
  }), async run => {
    await run('consentHealthCheck', novoCtx());
    falha = true;
    const ctx = novoCtx();
    await run('consentHealthCheck', ctx);
    assert.equal(ctx.consentHealth.get(ITEM.id).state, 'connected');
    assert.equal(ctx.consentHealth.get(ITEM.id).authorizationExpiresAt, '2099-01-01T00:00:00.000Z');
  });
});
