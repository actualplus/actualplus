'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const config = require('../config/config.js');

const pipelinePath = require.resolve('../orchestration/pipeline.js');
const actualPath   = require.resolve('../actual');
const webpushPath  = require.resolve('../integrations/webpush');

/** @param {string} path @param {object} exports */
const cacheEntry = (path, exports) => ({ id: path, filename: path, loaded: true, exports });

/**
 * Roda a fase `webPushNewTxns` com o acesso ao banco e o transporte de push
 * substituídos, e devolve o que o transporte recebeu.
 *
 * @param {{newTransactions: any[], aliveIds?: string[]|null, flags?: object, webpush?: object,
 *          broadcast?: (payload: any) => Promise<any>}} opts
 */
async function runPhase({ newTransactions, aliveIds = null, flags = {}, webpush = {}, broadcast }) {
  const previous = {
    pipeline: require.cache[pipelinePath],
    actual:   require.cache[actualPath],
    webpush:  require.cache[webpushPath],
  };
  const originalWebpushConfig = { ...config.webpush };
  const actual = require('../actual');

  /** @type {any[]} */ const broadcasts = [];
  /** @type {string[][]} */ const idQueries = [];

  require.cache[actualPath] = /** @type {any} */ (cacheEntry(actualPath, {
    ...actual,
    filterExistingTransactionIds: ids => {
      idQueries.push(ids);
      return new Set(aliveIds === null ? ids : aliveIds);
    },
  }));
  require.cache[webpushPath] = /** @type {any} */ (cacheEntry(webpushPath, {
    isConfigured: () => true,
    broadcastWebPush: async payload => {
      broadcasts.push(payload);
      if (broadcast) return broadcast(payload);
      return { sent: 1, failed: 0, pruned: 0 };
    },
  }));
  delete require.cache[pipelinePath];

  Object.assign(config.webpush, { enable: true, detail: 'full', ...webpush });

  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({ DRY_RUN: false, NO_NOTIFY: false, ANY_EMAIL_FLAG: false, ...flags });

    const phase = pipeline.PHASES.find(p => p.name === 'webPushNewTxns');
    assert.ok(phase, 'fase webPushNewTxns não registrada em PHASES');

    const ctx = { warnings: [], newTransactions, selfTransfersLinked: null };
    await phase.fn(ctx);
    return { broadcasts, idQueries, ctx };
  } finally {
    Object.assign(config.webpush, originalWebpushConfig);
    for (const [path, entry] of [
      [pipelinePath, previous.pipeline], [actualPath, previous.actual], [webpushPath, previous.webpush],
    ]) {
      if (entry) require.cache[/** @type {string} */ (path)] = /** @type {any} */ (entry);
      else delete require.cache[/** @type {string} */ (path)];
    }
    delete require.cache[pipelinePath];
  }
}

const txn = (over = {}) => ({
  id: 't1', account: 'Conta B', amount: -3290, notes: 'Uber', date: '2026-08-10', ...over,
});

// ─── ORDEM NO PIPELINE ───────────────────────────────────────────────────────

test('a fase roda depois de selfTransferLink', () => {
  // Antes dela, ctx.newTransactions ainda lista a duplicata que aquela fase
  // apaga — o mesmo Pix apareceria duas vezes na notificação.
  const { PHASES } = require('../orchestration/pipeline.js');
  const names = PHASES.map(p => p.name);
  assert.ok(names.indexOf('webPushNewTxns') > names.indexOf('selfTransferLink'));
});

// ─── ENVIO ───────────────────────────────────────────────────────────────────

test('transações novas viram uma notificação agrupada', async () => {
  const { broadcasts } = await runPhase({
    newTransactions: [txn({ id: 'a' }), txn({ id: 'b', notes: 'Padaria', amount: -1850 })],
  });

  assert.equal(broadcasts.length, 1);
  assert.match(broadcasts[0].title, /2 transações/);
  assert.equal(broadcasts[0].path, '/transacoes');
});

test('sem transações novas, não consulta o banco nem envia', async () => {
  const { broadcasts, idQueries } = await runPhase({ newTransactions: [] });
  assert.equal(broadcasts.length, 0);
  assert.equal(idQueries.length, 0);
});

test('WEBPUSH_DETAIL=discreet chega ao builder', async () => {
  const { broadcasts } = await runPhase({
    newTransactions: [txn({ notes: 'Farmácia', amount: -19990 })],
    webpush: { detail: 'discreet' },
  });
  assert.doesNotMatch(broadcasts[0].title + broadcasts[0].body, /Farmácia|199,90/);
});

// ─── FILTRO DE APAGADAS ──────────────────────────────────────────────────────

test('transação apagada por selfTransferLink não entra na notificação', async () => {
  // O débito sobrevive como transferência nativa; o crédito duplicado morre.
  const { broadcasts, idQueries } = await runPhase({
    newTransactions: [
      txn({ id: 'debito',  account: 'Itaú', amount: -500000, notes: 'Pix próprio' }),
      txn({ id: 'credito', account: 'Conta Corrente A',  amount: 500000,  notes: 'Pix próprio' }),
    ],
    aliveIds: ['debito'],
  });

  assert.deepEqual(idQueries[0], ['debito', 'credito']);
  // Sobrou uma só: o formato de transação única põe o lançamento no título e a
  // conta no corpo. A perna apagada (Conta Corrente A) não pode aparecer em nenhum dos dois.
  assert.match(broadcasts[0].title, /Pix próprio/);
  assert.equal(broadcasts[0].body, 'Itaú');
  assert.doesNotMatch(broadcasts[0].title + broadcasts[0].body, /Conta Corrente A/);
});

test('se TODAS foram apagadas, não envia notificação vazia', async () => {
  const { broadcasts } = await runPhase({
    newTransactions: [txn({ id: 'a' }), txn({ id: 'b' })],
    aliveIds: [],
  });
  assert.equal(broadcasts.length, 0);
});

// ─── GUARDAS ─────────────────────────────────────────────────────────────────

test('--dry-run não envia', async () => {
  const { broadcasts } = await runPhase({ newTransactions: [txn()], flags: { DRY_RUN: true } });
  assert.equal(broadcasts.length, 0);
});

test('--no-notify não envia', async () => {
  const { broadcasts } = await runPhase({ newTransactions: [txn()], flags: { NO_NOTIFY: true } });
  assert.equal(broadcasts.length, 0);
});

test('rodada de e-mail forçado não envia', async () => {
  // `--force-daily-email` existe para reemitir um relatório, não para
  // reanunciar transações que já foram notificadas no tick de verdade.
  const { broadcasts } = await runPhase({
    newTransactions: [txn()], flags: { ANY_EMAIL_FLAG: true },
  });
  assert.equal(broadcasts.length, 0);
});

// ─── ISOLAMENTO DE FALHA ─────────────────────────────────────────────────────

test('erro no envio vira warning no ctx, não derruba o tick', async () => {
  // Push é acessório: uma falha aqui não pode custar o sync inteiro.
  const { ctx } = await runPhase({
    newTransactions: [txn()],
    broadcast: async () => { throw new Error('push service fora do ar'); },
  });

  assert.equal(ctx.warnings.length, 1);
  assert.equal(ctx.warnings[0].phase, 'webPushNewTxns');
  assert.match(ctx.warnings[0].msg, /fora do ar/);
});
