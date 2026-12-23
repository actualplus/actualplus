'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const http     = require('http');
const os       = require('os');
const path     = require('path');
const fs       = require('fs');

const TMP = path.join(os.tmpdir(), `daemon-write-gate-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { startTestServer, req } = require('./_http-helpers.js');
const { createSession, makeSessionCookie } = require('../daemon/session.js');
const actual = require('../actual');
const { tryAcquireSdk } = require('../daemon/sdk-gate.js');

function deferred() {
  let resolve = /** @type {(value?: any) => void} */ (() => {});
  let reject = /** @type {(reason?: any) => void} */ (() => {});
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function withActual(overrides, fn) {
  const previous = {};
  for (const [name, value] of Object.entries(overrides)) {
    previous[name] = actual[name];
    actual[name] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [name, value] of Object.entries(previous)) actual[name] = value;
  }
}

function eligibleActual(overrides = {}) {
  return {
    getOnBudgetAccountIds: async () => new Set(['abc123']),
    filterOnBudgetAccounts: (accounts, ids) => accounts.filter(account => ids.has(account.id)),
    fetchCurrentMonthUncategorized: async () => [{
      id: 'category-current',
      account: 'Test Account',
      date: '2026-07-29',
      amount: -1500,
      notes: 'PADARIA',
      payee: '',
    }],
    extractPayeeCandidates: () => [{
      id: 'payee-current',
      account: 'Test Account',
      date: '2026-07-29',
      amount: -1500,
      notes: 'PADARIA',
    }],
    fetchEditLockCodes: ids => new Map(ids.map(id => [id, null])),
    ...overrides,
  };
}

async function authedPost(port, pathname, items) {
  const cookie = makeSessionCookie(createSession());
  return req(port, pathname, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ items }),
  });
}

test('POSTs de categoria e favorecido compartilham gate sem enfileirar o segundo write', async () => {
  const entered = deferred();
  const release = deferred();
  let categoryWrites = 0;
  let payeeWrites = 0;

  await withActual(eligibleActual({
    setTransactionCategories: async items => {
      categoryWrites++;
      entered.resolve();
      await release.promise;
      return { applied: items, skipped: [], dryRun: false };
    },
    applyPayeeSuggestions: async items => {
      payeeWrites++;
      return { applied: items, skipped: [], dryRun: false };
    },
  }), async () => {
    const { port, stop } = await startTestServer();
    try {
      const first = authedPost(port, '/api/apply-categorization', [
        { id: 'category-current', categoryId: 'food' },
      ]);
      await entered.promise;

      const second = await authedPost(port, '/api/apply-payee', [
        { id: 'payee-current', payeeName: 'Padaria' },
      ]);
      assert.equal(second.status, 409);
      assert.deepEqual(JSON.parse(second.body), {
        ok: false,
        code: 'syncBusy',
        error: 'Synchronization is in progress. Try again shortly.',
      });
      assert.equal(categoryWrites + payeeWrites, 1);

      release.resolve();
      assert.equal((await first).status, 200);
      const afterRelease = await authedPost(port, '/api/apply-payee', [
        { id: 'payee-current', payeeName: 'Padaria' },
      ]);
      assert.equal(afterRelease.status, 200);
      assert.equal(categoryWrites + payeeWrites, 2);
    } finally {
      release.resolve();
      await stop();
    }
  });
});

test('dois POSTs de favorecido concorrentes executam o writer uma única vez', async () => {
  const entered = deferred();
  const release = deferred();
  let payeeWrites = 0;

  await withActual(eligibleActual({
    applyPayeeSuggestions: async items => {
      payeeWrites++;
      entered.resolve();
      await release.promise;
      return { applied: items, skipped: [], dryRun: false };
    },
  }), async () => {
    const { port, stop } = await startTestServer();
    try {
      const first = authedPost(port, '/api/apply-payee', [
        { id: 'payee-current', payeeName: 'Padaria' },
      ]);
      await entered.promise;

      const second = await authedPost(port, '/api/apply-payee', [
        { id: 'payee-current', payeeName: 'Padaria duplicada' },
      ]);
      assert.equal(second.status, 409);
      assert.equal(payeeWrites, 1);

      release.resolve();
      assert.equal((await first).status, 200);
      assert.equal(payeeWrites, 1);
    } finally {
      release.resolve();
      await stop();
    }
  });
});

test('owner HTTP entrega o gate ao daemon somente depois de concluir o write', async () => {
  const httpEntered = deferred();
  const releaseHttp = deferred();
  const daemonEntered = deferred();
  const daemon = require('../daemon/daemon.js');

  await withActual(eligibleActual({
    setTransactionCategories: async items => {
      httpEntered.resolve();
      await releaseHttp.promise;
      return { applied: items, skipped: [], dryRun: false };
    },
  }), async () => {
    const { port, stop } = await startTestServer();
    let daemonStartup;
    try {
      const post = authedPost(port, '/api/apply-categorization', [
        { id: 'category-current', categoryId: 'food' },
      ]);
      await httpEntered.promise;

      daemonStartup = daemon._initializeSdk(async () => { daemonEntered.resolve(); });
      const beforeRelease = await Promise.race([
        daemonEntered.promise.then(() => 'daemon-entered'),
        new Promise(resolve => setTimeout(() => resolve('http-still-owner'), 30)),
      ]);
      assert.equal(beforeRelease, 'http-still-owner');

      releaseHttp.resolve();
      assert.equal((await post).status, 200);
      await daemonStartup;
      assert.equal(await daemonEntered.promise.then(() => 'daemon-entered'), 'daemon-entered');
    } finally {
      releaseHttp.resolve();
      if (daemonStartup) await daemonStartup.catch(() => {});
      await stop();
    }
  });
});

test('POST de categoria revalida IDs e combina stale skips com skips do SDK', async () => {
  let receivedItems;
  await withActual(eligibleActual({
    getOnBudgetAccountIds: async () => {
      assert.equal(tryAcquireSdk(), null, 'elegibilidade deve executar dentro do gate');
      return new Set(['abc123']);
    },
    setTransactionCategories: async items => {
      receivedItems = items;
      return {
        applied: [],
        skipped: [{ ...items[0], reason: 'categoria inválida' }],
        dryRun: false,
      };
    },
  }), async () => {
    const { port, stop } = await startTestServer();
    try {
      const response = await authedPost(port, '/api/apply-categorization', [
        { id: 'category-current', categoryId: 'missing-category' },
        { id: 'category-stale', categoryId: 'food' },
      ]);
      assert.equal(response.status, 200);
      assert.deepEqual(receivedItems, [
        { id: 'category-current', categoryId: 'missing-category' },
      ]);
      assert.deepEqual(JSON.parse(response.body), {
        ok: true,
        applied: 0,
        skipped: 2,
      });
    } finally { await stop(); }
  });
});

test('revisões aprovadas respondem com o que foi aplicado', async () => {
  // Fails if manual category or payee review stops reporting the applied count.
  await withActual(eligibleActual({
    setTransactionCategories: async items => ({ applied: items, skipped: [], dryRun: false }),
    applyPayeeSuggestions: async items => ({
      applied: items.map(item => ({ ...item, payeeId: 'p-padaria' })), skipped: [], dryRun: false,
    }),
  }), async () => {
    const { port, stop } = await startTestServer();
    try {
      const category = await authedPost(port, '/api/apply-categorization', [
        { id: 'category-current', categoryId: 'food' },
      ]);
      const payee = await authedPost(port, '/api/apply-payee', [
        { id: 'payee-current', payeeName: 'Padaria São Jorge' },
      ]);
      assert.deepEqual(JSON.parse(category.body), { ok: true, applied: 1, skipped: 0 });
      assert.deepEqual(JSON.parse(payee.body), { ok: true, applied: 1, skipped: 0 });
    } finally { await stop(); }
  });
});

test('POST de categoria com todos os itens stale retorna sucesso sem chamar writer', async () => {
  let writes = 0;
  await withActual(eligibleActual({
    setTransactionCategories: async () => {
      writes++;
      throw new Error('writer não deveria ser chamado');
    },
  }), async () => {
    const { port, stop } = await startTestServer();
    try {
      const response = await authedPost(port, '/api/apply-categorization', [
        { id: 'category-stale-1', categoryId: 'food' },
        { id: 'category-stale-2', categoryId: 'rent' },
      ]);
      assert.equal(response.status, 200);
      assert.deepEqual(JSON.parse(response.body), {
        ok: true,
        applied: 0,
        skipped: 2,
      });
      assert.equal(writes, 0);
    } finally { await stop(); }
  });
});

test('POST de favorecido revalida candidatos e combina stale skips com skips do SDK', async () => {
  let receivedItems;
  await withActual(eligibleActual({
    getOnBudgetAccountIds: async () => {
      assert.equal(tryAcquireSdk(), null, 'elegibilidade deve executar dentro do gate');
      return new Set(['abc123']);
    },
    applyPayeeSuggestions: async items => {
      receivedItems = items;
      return {
        applied: [],
        skipped: [{ ...items[0], reason: 'erro ao gravar' }],
        dryRun: false,
      };
    },
  }), async () => {
    const { port, stop } = await startTestServer();
    try {
      const response = await authedPost(port, '/api/apply-payee', [
        { id: 'payee-current', payeeName: '  Padaria São Jorge  ' },
        { id: 'payee-stale', payeeName: 'Mercado' },
      ]);
      assert.equal(response.status, 200);
      assert.deepEqual(receivedItems, [
        { id: 'payee-current', payeeName: 'Padaria São Jorge' },
      ]);
      assert.deepEqual(JSON.parse(response.body), {
        ok: true,
        applied: 0,
        skipped: 2,
      });
    } finally { await stop(); }
  });
});

test('POST de favorecido com todos os itens stale retorna sucesso sem chamar writer', async () => {
  let writes = 0;
  await withActual(eligibleActual({
    applyPayeeSuggestions: async () => {
      writes++;
      throw new Error('writer não deveria ser chamado');
    },
  }), async () => {
    const { port, stop } = await startTestServer();
    try {
      const response = await authedPost(port, '/api/apply-payee', [
        { id: 'payee-stale', payeeName: 'Mercado' },
      ]);
      assert.equal(response.status, 200);
      assert.deepEqual(JSON.parse(response.body), {
        ok: true,
        applied: 0,
        skipped: 1,
      });
      assert.equal(writes, 0);
    } finally { await stop(); }
  });
});

test('gate é liberado depois de exceção no writer HTTP', async () => {
  let categoryWrites = 0;
  let payeeWrites = 0;
  await withActual(eligibleActual({
    setTransactionCategories: async () => {
      categoryWrites++;
      throw new Error('write falhou');
    },
    applyPayeeSuggestions: async items => {
      payeeWrites++;
      return { applied: items, skipped: [], dryRun: false };
    },
  }), async () => {
    const { port, stop } = await startTestServer();
    try {
      const failed = await authedPost(port, '/api/apply-categorization', [
        { id: 'category-current', categoryId: 'food' },
      ]);
      assert.equal(failed.status, 500);

      const next = await authedPost(port, '/api/apply-payee', [
        { id: 'payee-current', payeeName: 'Padaria' },
      ]);
      assert.equal(next.status, 200);
      assert.equal(categoryWrites, 1);
      assert.equal(payeeWrites, 1);
    } finally { await stop(); }
  });
});

async function assertIncompleteBodyDoesNotBlockTick(pathname) {
  const entered = deferred();
  const releaseTick = deferred();
  const pipelinePath = require.resolve('../orchestration/pipeline.js');
  const previousPipeline = require.cache[pipelinePath];
  require.cache[pipelinePath] = /** @type {any} */ ({
    id: pipelinePath,
    filename: pipelinePath,
    loaded: true,
    exports: {
      PHASES: [],
      runPhases: async () => {
        entered.resolve();
        await releaseTick.promise;
      },
      doStructuredOutput: () => {},
      doErrorNotifications: async () => {},
      doNotifications: async () => {},
    },
  });

  const daemon = require('../daemon/daemon.js');
  const { port, stop } = await startTestServer();
  const cookie = makeSessionCookie(createSession());
  const slowRequest = http.request({
    hostname: '127.0.0.1',
    port,
    path: pathname,
    method: 'POST',
    headers: {
      cookie,
      'content-type': 'application/json',
      'content-length': '1024',
    },
  });
  slowRequest.on('error', () => {});
  slowRequest.write('{"items":[');
  // Dá ao servidor real tempo de autenticar e chegar à leitura parcial. O
  // cliente mantém o corpo aberto deliberadamente.
  await new Promise(resolve => setTimeout(resolve, 30));

  let tick;
  try {
    tick = daemon._tick();
    const ownership = await Promise.race([
      entered.promise.then(() => 'tick-entered'),
      new Promise(resolve => setTimeout(() => resolve('body-held-gate'), 100)),
    ]);
    assert.equal(ownership, 'tick-entered');
  } finally {
    slowRequest.destroy();
    releaseTick.resolve();
    if (tick) await tick.catch(() => {});
    await stop();
    if (previousPipeline) require.cache[pipelinePath] = previousPipeline;
    else delete require.cache[pipelinePath];
  }
}

test('body de categorização incompleto não possui o gate nem impede o tick', async () => {
  await assertIncompleteBodyDoesNotBlockTick('/api/apply-categorization');
});

test('body de favorecido incompleto não possui o gate nem impede o tick', async () => {
  await assertIncompleteBodyDoesNotBlockTick('/api/apply-payee');
});

test('tick do daemon mantém o mesmo gate enquanto possui o SDK', async () => {
  const entered = deferred();
  const release = deferred();
  let seenCtx;
  const pipelinePath = require.resolve('../orchestration/pipeline.js');
  const previousPipeline = require.cache[pipelinePath];
  require.cache[pipelinePath] = /** @type {any} */ ({
    id: pipelinePath,
    filename: pipelinePath,
    loaded: true,
    exports: {
      PHASES: [],
      runPhases: async (_phases, ctx) => {
        seenCtx = ctx;
        entered.resolve();
        await release.promise;
      },
      doStructuredOutput: () => {},
      doErrorNotifications: async () => {},
      doNotifications: async () => {},
    },
  });

  await withActual(eligibleActual({
    setTransactionCategories: async items => ({ applied: items, skipped: [], dryRun: false }),
  }), async () => {
    const daemon = require('../daemon/daemon.js');
    const { port, stop } = await startTestServer();
    let tick;
    try {
      assert.equal(typeof daemon._tick, 'function');
      tick = daemon._tick();
      await entered.promise;
      assert.equal(seenCtx.sdkGateHeld, true);

      const response = await authedPost(port, '/api/apply-categorization', [
        { id: 'category-current', categoryId: 'food' },
      ]);
      assert.equal(response.status, 409);

      release.resolve();
      await tick;
      assert.equal(daemon._tickInProgress(), false);
    } finally {
      release.resolve();
      if (tick) await tick.catch(() => {});
      await stop();
      if (previousPipeline) require.cache[pipelinePath] = previousPipeline;
      else delete require.cache[pipelinePath];
    }
  });
});

test('lotes de categoria e favorecido não gravam id com trava de edição (filho de split)', async () => {
  // Falha se o lote voltar a gravar o filho de split que a edição individual recusa.
  let categoryItems = null;
  let payeeItems = null;
  await withActual(eligibleActual({
    fetchCurrentMonthUncategorized: async () => [
      { id: 'filho', account: 'A', date: '2026-07-29', amount: -500, notes: 'X', payee: '' },
      { id: 'comum', account: 'A', date: '2026-07-29', amount: -500, notes: 'Y', payee: '' },
    ],
    extractPayeeCandidates: () => [
      { id: 'filho', account: 'A', date: '2026-07-29', amount: -500, notes: 'X' },
      { id: 'comum', account: 'A', date: '2026-07-29', amount: -500, notes: 'Y' },
    ],
    fetchEditLockCodes: ids => new Map(ids.map(id => [id, id === 'filho' ? 'split' : null])),
    setTransactionCategories: async items => {
      categoryItems = items;
      return { applied: items, skipped: [], dryRun: false };
    },
    applyPayeeSuggestions: async items => {
      payeeItems = items;
      return { applied: items, skipped: [], dryRun: false };
    },
  }), async () => {
    const { port, stop } = await startTestServer();
    try {
      const category = await authedPost(port, '/api/apply-categorization', [
        { id: 'filho', categoryId: 'food' }, { id: 'comum', categoryId: 'food' },
      ]);
      const payee = await authedPost(port, '/api/apply-payee', [
        { id: 'filho', payeeName: 'Padaria' }, { id: 'comum', payeeName: 'Padaria' },
      ]);
      assert.deepEqual(categoryItems, [{ id: 'comum', categoryId: 'food' }]);
      assert.deepEqual(payeeItems, [{ id: 'comum', payeeName: 'Padaria' }]);
      assert.equal(JSON.parse(category.body).skipped, 1);
      assert.equal(JSON.parse(payee.body).skipped, 1);
    } finally { await stop(); }
  });
});

async function runTickWithSnapshot({ occupyGateAfterTick }) {
  const snapshotModule = require('../actual/import-rules/snapshot.js');
  const { readLastValidSnapshot } = require('../daemon/import-rules-snapshot-cache.js');
  const pipelinePath = require.resolve('../orchestration/pipeline.js');
  const previousPipeline = require.cache[pipelinePath];
  const previousRead = snapshotModule.readHistorySnapshot;
  let reads = 0;
  snapshotModule.readHistorySnapshot = async () => ({ marker: `leitura-${++reads}` });
  require.cache[pipelinePath] = /** @type {any} */ ({
    id: pipelinePath, filename: pipelinePath, loaded: true,
    exports: {
      PHASES: [],
      runPhases: async () => {},
      doStructuredOutput: () => {},
      doErrorNotifications: async () => {},
      doNotifications: async () => {},
    },
  });
  try {
    await withActual({ loadActualAPI: async () => ({}) }, async () => {
      const daemon = require('../daemon/daemon.js');
      await daemon._refreshImportRulesSnapshot();
      assert.deepEqual(readLastValidSnapshot(snapshotModule.readHistorySnapshot), { marker: 'leitura-1' });
      const owner = occupyGateAfterTick ? tryAcquireSdk() : null;
      if (owner) daemon._setTickInProgress(false);
      const done = occupyGateAfterTick ? daemon._refreshImportRulesSnapshot() : daemon._tick();
      await done;
      if (owner) owner();
    });
    return { reads, snapshot: readLastValidSnapshot(snapshotModule.readHistorySnapshot) };
  } finally {
    snapshotModule.readHistorySnapshot = previousRead;
    if (previousPipeline) require.cache[pipelinePath] = previousPipeline;
    else delete require.cache[pipelinePath];
  }
}

test('tick concluído renova o snapshot da Automação', async () => {
  const { reads, snapshot } = await runTickWithSnapshot({ occupyGateAfterTick: false });
  assert.equal(reads, 2);
  assert.deepEqual(snapshot, { marker: 'leitura-2' });
});

test('SDK ocupado após a partida mantém o snapshot anterior', async () => {
  const { reads, snapshot } = await runTickWithSnapshot({ occupyGateAfterTick: true });
  assert.equal(reads, 1);
  assert.deepEqual(snapshot, { marker: 'leitura-1' });
});
