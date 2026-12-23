'use strict';
require('./_setup');

const { test, mock } = require('node:test');
const assert = require('node:assert/strict');

const config = require('../config/config.js');
const pipelinePath = require.resolve('../orchestration/pipeline.js');
const actualPath = require.resolve('../actual');
const notifyPath = require.resolve('../integrations/notify.js');
const utilsPath = require.resolve('../lib/utils.js');
const itemsPath = require.resolve('../pluggy/items.js');

const cacheEntry = (pathName, exports) => ({ id: pathName, filename: pathName, loaded: true, exports });

const CONTA_A = { id: 'id-a', name: 'Conta A', pluggyId: 'p-a' };
const CONTA_B = { id: 'id-b', name: 'Conta B', pluggyId: 'p-b' };
const BUDGET = [CONTA_A, CONTA_B];

const FALHA = account => ({ name: account.name, id: account.id, error: 'falhou' });
const OK = account => ({ failed: [], attempted: [account.name] });
const FALHOU = account => ({ failed: [FALHA(account)], attempted: [account.name] });
const NADA = { failed: [], attempted: [] };
const LANCA = 'lanca';

/**
 * Harness com estado persistente entre ciclos. Só A está marcada em
 * `config.pluggy.accounts`; B está ligada à Pluggy no orçamento mas cai no
 * caminho não-Pluggy.
 * @param {(cycle:(paths:{pluggy:object|string, nonPluggy:object|string}) => Promise<object>) => Promise<void>} body
 */
async function withHarness(body) {
  /** @type {Record<string, any>} */
  const cache = require.cache;
  const paths = [pipelinePath, actualPath, notifyPath, utilsPath, itemsPath];
  const previous = new Map(paths.map(pathName => [pathName, cache[pathName]]));
  const originalPluggy = { ...config.pluggy };
  const originalPushover = { ...config.pushover };
  const alerts = [];
  let saved = {};
  let next = { pluggy: NADA, nonPluggy: NADA };
  const run = async result => {
    if (result === LANCA) throw new Error('caminho lançou');
    return { newTransactions: [], ...result };
  };

  cache[actualPath] = cacheEntry(actualPath, {
    ...require('../actual'),
    checkServerCompat: async () => ({ ok: false, mismatch: false, apiVersion: 'test' }),
    refreshBudget: async () => {},
    listPluggyAccounts: () => BUDGET,
    runPluggyBankSync: () => run(next.pluggy),
    runNonPluggyBankSync: () => run(next.nonPluggy),
  });
  cache[notifyPath] = cacheEntry(notifyPath, {
    ...require('../integrations/notify.js'),
    sendErrorAlert: async (title, body) => { alerts.push({ title, body }); return true; },
  });
  cache[utilsPath] = cacheEntry(utilsPath, {
    ...require('../lib/utils.js'),
    log: () => {}, warn: () => {}, out: () => {},
    loadState: () => saved,
    saveState: patch => { saved = { ...saved, ...patch }; },
    isBankQuietHours: () => false,
    markPluggySyncSuccess: () => {},
    markPluggyConnectionFailure: () => {},
  });
  cache[itemsPath] = cacheEntry(itemsPath, {
    ...require('../pluggy/items.js'),
    persistDiscoveredItems: () => {},
    resolvePluggyItems: ({ currentItems = [] } = {}) => currentItems,
  });
  delete cache[pipelinePath];
  Object.assign(config.pluggy, {
    accounts: [CONTA_A.name], clientId: 'id', clientSecret: 'secret', itemIds: [],
  });
  Object.assign(config.pushover, { user: 'u', token: 't' });

  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({ DRY_RUN: false, FORCE: true, SKIP_SYNC: false, NO_NOTIFY: false});
    mock.timers.reset();
    mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 30, 9) });
    const cycle = async paths => {
      next = paths;
      const ctx = { warnings: [], missedReports: [], prevFingerprint: {}, currFingerprint: {} };
      const before = alerts.length;
      await pipeline.PHASES.find(phase => phase.name === 'bankSync').fn(ctx);
      await pipeline.doErrorNotifications(ctx);
      const fresh = alerts.slice(before);
      return {
        ctx,
        outage: fresh.filter(alert => /Pluggy fora do ar/.test(alert.title)).length,
        recovered: fresh.filter(alert => /Pluggy/.test(alert.title) && !/fora do ar/.test(alert.title)).length,
        state: saved,
      };
    };
    await body(cycle);
  } finally {
    mock.timers.reset();
    Object.assign(config.pluggy, originalPluggy);
    Object.assign(config.pushover, originalPushover);
    for (const [pathName, entry] of previous) {
      if (entry) cache[pathName] = entry;
      else delete cache[pathName];
    }
  }
}

/** Resultado dos dois caminhos num ciclo em que só `account` é afetada. */
function pathsFor(account, outcome) {
  const marked = account === CONTA_A;
  const other = marked ? CONTA_B : CONTA_A;
  const own = outcome === 'sucesso' ? OK(account) : outcome === 'falha' ? FALHOU(account) : NADA;
  const sibling = OK(other);
  return marked
    ? { pluggy: own, nonPluggy: sibling }
    : { pluggy: sibling, nonPluggy: own };
}

/** @type {Array<[string, typeof CONTA_A]>} */
const ORIGENS = [
  ['marcada (caminho Pluggy)', CONTA_A],
  ['não marcada (caminho não-Pluggy)', CONTA_B],
];

for (const [origem, account] of ORIGENS) {
  test(`${origem}: falha, depois sucesso → recuperação única; nova queda volta a avisar`, async () => {
    await withHarness(async cycle => {
      const queda = await cycle(pathsFor(account, 'falha'));
      assert.equal(queda.outage, 1);

      const volta = await cycle(pathsFor(account, 'sucesso'));
      assert.equal(volta.recovered, 1);
      assert.equal(volta.state.pluggyOutage, null);

      const estavel = await cycle(pathsFor(account, 'sucesso'));
      assert.equal(estavel.recovered, 0);
      assert.equal(estavel.outage, 0);

      const novaQueda = await cycle(pathsFor(account, 'falha'));
      assert.equal(novaQueda.outage, 1);
    });
  });

  test(`${origem}: falha, depois falha → sem recuperação e sem novo aviso`, async () => {
    await withHarness(async cycle => {
      assert.equal((await cycle(pathsFor(account, 'falha'))).outage, 1);
      const repetida = await cycle(pathsFor(account, 'falha'));
      assert.equal(repetida.recovered, 0);
      assert.equal(repetida.outage, 0);
      assert.ok(repetida.state.pluggyOutage);
    });
  });

  test(`${origem}: falha, depois não tentada → a falha continua, sem recuperação`, async () => {
    await withHarness(async cycle => {
      assert.equal((await cycle(pathsFor(account, 'falha'))).outage, 1);
      const semTentativa = await cycle(pathsFor(account, 'nao-tentada'));
      assert.equal(semTentativa.recovered, 0);
      assert.ok(semTentativa.state.pluggyOutage);
      assert.ok(!semTentativa.ctx.bankSync.checkedAccountNames.includes(account.name));
      assert.equal(semTentativa.ctx.bankSync.accounts[account.id], undefined);

      const volta = await cycle(pathsFor(account, 'sucesso'));
      assert.equal(volta.recovered, 1);
    });
  });
}

test('conta não marcada: sucesso no caminho não-Pluggy confere a conta e dá ok', async () => {
  await withHarness(async cycle => {
    const { ctx } = await cycle(pathsFor(CONTA_B, 'sucesso'));
    assert.deepEqual([...ctx.bankSync.checkedAccountNames].sort(), ['Conta A', 'Conta B']);
    assert.equal(ctx.bankSync.accounts[CONTA_B.id].status, 'ok');
  });
});

test('conta não tentada por nenhum caminho não é conferida nem recebe ok', async () => {
  await withHarness(async cycle => {
    const { ctx } = await cycle({ pluggy: OK(CONTA_A), nonPluggy: NADA });
    assert.deepEqual(ctx.bankSync.checkedAccountNames, ['Conta A']);
    assert.equal(ctx.bankSync.accounts[CONTA_B.id], undefined);
    assert.equal(ctx.bankSync.accounts[CONTA_A.id].status, 'ok');
  });
});

test('caminho Pluggy lança: o que o não-Pluggy conferiu continua valendo', async () => {
  await withHarness(async cycle => {
    assert.equal((await cycle(pathsFor(CONTA_B, 'falha'))).outage, 1);
    const volta = await cycle({ pluggy: LANCA, nonPluggy: OK(CONTA_B) });
    assert.equal(volta.recovered, 1);
    assert.deepEqual(volta.ctx.bankSync.checkedAccountNames, ['Conta B']);
    assert.equal(volta.ctx.bankSync.accounts[CONTA_A.id], undefined);
  });
});

test('caminho não-Pluggy lança: o que o Pluggy conferiu continua valendo', async () => {
  await withHarness(async cycle => {
    assert.equal((await cycle(pathsFor(CONTA_A, 'falha'))).outage, 1);
    const volta = await cycle({ pluggy: OK(CONTA_A), nonPluggy: LANCA });
    assert.equal(volta.recovered, 1);
    assert.deepEqual(volta.ctx.bankSync.checkedAccountNames, ['Conta A']);
    assert.equal(volta.ctx.bankSync.accounts[CONTA_B.id], undefined);
  });
});

test('o caminho que lança não confere a conta dele: a falha anterior fica', async () => {
  await withHarness(async cycle => {
    assert.equal((await cycle(pathsFor(CONTA_B, 'falha'))).outage, 1);
    const semB = await cycle({ pluggy: OK(CONTA_A), nonPluggy: LANCA });
    assert.equal(semB.recovered, 0);
    assert.ok(semB.state.pluggyOutage);
  });
});
