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

const PLUGGY_NU = { id: 'id-nu', name: 'Conta Corrente B', pluggyId: 'p-nu' };
const PLUGGY_CEF = { id: 'id-cef', name: 'Conta Corrente A', pluggyId: 'p-cef' };
const SIMPLEFIN = { name: 'Conta SimpleFIN', error: 'timeout' };
const failureOf = account => ({ name: account.name, id: account.id, error: 'falhou' });

/**
 * Roda a fase bankSync e depois os avisos de erro sobre o mesmo ciclo.
 * @param {{
 *   configured?: string[],
 *   listed?: Array<object>|Error,
 *   pluggyFailed?: object[],
 *   nonPluggyFailed?: object[],
 * }} scenario
 */
async function runCycle({ configured = [], listed = [], pluggyFailed = [], nonPluggyFailed = [] }) {
  /** @type {Record<string, any>} */
  const cache = require.cache;
  const paths = [pipelinePath, actualPath, notifyPath, utilsPath, itemsPath];
  const previous = new Map(paths.map(pathName => [pathName, cache[pathName]]));
  const originalPluggy = { ...config.pluggy };
  const originalPushover = { ...config.pushover };
  const alerts = [];
  let saved = {};

  cache[actualPath] = cacheEntry(actualPath, {
    ...require('../actual'),
    checkServerCompat: async () => ({ ok: false, mismatch: false, apiVersion: 'test' }),
    refreshBudget: async () => {},
    listPluggyAccounts: () => {
      if (listed instanceof Error) throw listed;
      return listed;
    },
    runPluggyBankSync: async () => ({
      failed: pluggyFailed, newTransactions: [], attempted: pluggyFailed.map(f => f.name),
    }),
    runNonPluggyBankSync: async () => ({ failed: nonPluggyFailed, newTransactions: [] }),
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
    accounts: configured, clientId: 'id', clientSecret: 'secret', itemIds: [],
  });
  Object.assign(config.pushover, { user: 'u', token: 't' });

  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({ DRY_RUN: false, FORCE: true, SKIP_SYNC: false, NO_NOTIFY: false});
    const ctx = { warnings: [], missedReports: [], prevFingerprint: {}, currFingerprint: {} };
    mock.timers.reset();
    mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 30, 9) });
    await pipeline.PHASES.find(phase => phase.name === 'bankSync').fn(ctx);
    await pipeline.doErrorNotifications(ctx);
    const immediate = alerts.filter(alert => /Bank sync/.test(alert.title));
    const outage = alerts.filter(alert => /Pluggy fora do ar/.test(alert.title));
    return { ctx, immediate, outage, state: saved };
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

const markedPluggy = ctx => ctx.abFailed.filter(f => f.pluggy).map(f => f.name);
const markedOther = ctx => ctx.abFailed.filter(f => !f.pluggy).map(f => f.name);

test('lista vazia: conta SimpleFIN que falha avisa na hora e fora da queda', async () => {
  const { ctx, immediate, outage, state } = await runCycle({
    listed: [PLUGGY_NU], pluggyFailed: [SIMPLEFIN],
  });
  assert.deepEqual(markedOther(ctx), ['Conta SimpleFIN']);
  assert.equal(immediate.length, 1);
  assert.match(immediate[0].body, /Conta SimpleFIN/);
  assert.equal(outage.length, 0);
  assert.equal(state.pluggyOutage?.failures.accounts?.length ?? 0, 0);
});

test('lista vazia: conta Pluggy que falha entra na queda e não no aviso imediato', async () => {
  const { ctx, immediate, outage } = await runCycle({
    listed: [PLUGGY_NU], pluggyFailed: [failureOf(PLUGGY_NU)],
  });
  assert.deepEqual(markedPluggy(ctx), ['Conta Corrente B']);
  assert.equal(immediate.length, 0);
  assert.equal(outage.length, 1);
  assert.match(outage[0].body, /Conta Corrente B/);
});

test('lista vazia: conta Pluggy reconhecida só pelo id também é Pluggy', async () => {
  const { ctx } = await runCycle({
    listed: [PLUGGY_NU], pluggyFailed: [{ id: 'id-nu', name: 'Nome antigo', error: 'x' }],
  });
  assert.deepEqual(markedPluggy(ctx), ['Nome antigo']);
});

test('lista configurada: Pluggy vai para a queda e SimpleFIN para o aviso imediato', async () => {
  const { ctx, immediate, outage } = await runCycle({
    configured: ['Conta Corrente B'],
    listed: [PLUGGY_NU],
    pluggyFailed: [failureOf(PLUGGY_NU)],
    nonPluggyFailed: [SIMPLEFIN],
  });
  assert.deepEqual(markedPluggy(ctx), ['Conta Corrente B']);
  assert.deepEqual(markedOther(ctx), ['Conta SimpleFIN']);
  assert.equal(immediate.length, 1);
  assert.match(immediate[0].body, /Conta SimpleFIN/);
  assert.doesNotMatch(immediate[0].body, /Conta Corrente B/);
  assert.equal(outage.length, 1);
  assert.match(outage[0].body, /Conta Corrente B/);
  assert.doesNotMatch(outage[0].body, /SimpleFIN/);
});

test('listPluggyAccounts lança sem lista: a falha é tratada como não Pluggy e avisa', async () => {
  const { ctx, immediate, outage } = await runCycle({
    listed: new Error('db fechado'), pluggyFailed: [failureOf(PLUGGY_NU)],
  });
  assert.deepEqual(markedOther(ctx), ['Conta Corrente B']);
  assert.equal(immediate.length, 1);
  assert.equal(outage.length, 0);
});

test('listPluggyAccounts lança com lista: vale a lista configurada', async () => {
  const { ctx, immediate, outage } = await runCycle({
    configured: ['Conta Corrente B'],
    listed: new Error('db fechado'),
    pluggyFailed: [failureOf(PLUGGY_NU)],
    nonPluggyFailed: [SIMPLEFIN],
  });
  assert.deepEqual(markedPluggy(ctx), ['Conta Corrente B']);
  assert.deepEqual(markedOther(ctx), ['Conta SimpleFIN']);
  assert.equal(immediate.length, 1);
  assert.equal(outage.length, 1);
});

test('conta Pluggy ausente de listPluggyAccounts também conta na queda', async () => {
  const { ctx, immediate, outage } = await runCycle({
    configured: ['Conta Corrente A'],
    listed: [],
    pluggyFailed: [failureOf(PLUGGY_CEF)],
  });
  assert.deepEqual(markedPluggy(ctx), ['Conta Corrente A']);
  assert.equal(immediate.length, 0);
  assert.equal(outage.length, 1);
  assert.match(outage[0].body, /Conta Corrente A/);
});

test('cada falha cai em exatamente um caminho: aviso imediato ou queda', async () => {
  const { ctx, immediate, outage } = await runCycle({
    configured: ['Conta Corrente B', 'Conta Corrente A'],
    listed: [PLUGGY_NU],
    pluggyFailed: [failureOf(PLUGGY_NU), failureOf(PLUGGY_CEF), SIMPLEFIN],
  });
  const body = alert => alert.map(item => item.body).join('\n');
  for (const failure of ctx.abFailed) {
    const inImmediate = body(immediate).includes(failure.name);
    const inOutage = body(outage).includes(failure.name);
    assert.notEqual(inImmediate, inOutage, `${failure.name}: deve cair em exatamente um caminho`);
    assert.equal(inOutage, failure.pluggy === true, `${failure.name}: caminho segue o provedor`);
  }
});

test('a coleta só é marcada como concluída quando nenhuma conta falha', async () => {
  const limpa = await runCycle({ listed: [PLUGGY_NU] });
  assert.equal(limpa.ctx.bankSync.importCompleted, true);
  const falha = await runCycle({ listed: [PLUGGY_NU], nonPluggyFailed: [SIMPLEFIN] });
  assert.equal(falha.ctx.bankSync.importCompleted, false);
});
