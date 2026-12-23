'use strict';
require('./_setup');

const { test, mock } = require('node:test');
const assert = require('node:assert/strict');

const config = require('../config/config.js');
const { esquecerDocumentos } = require('./_documentos.js');
const pipelinePath = require.resolve('../orchestration/pipeline.js');
const notifyPath = require.resolve('../integrations/notify.js');
const utilsPath = require.resolve('../lib/utils.js');
const itemsPath = require.resolve('../pluggy/items.js');
const consentsPath = require.resolve('../pluggy/consents.js');
const contasPath = require.resolve('../pluggy/contas.js');

const cacheEntry = (pathName, exports) => ({ id: pathName, filename: pathName, loaded: true, exports });
const at = new Date(2026, 10, 28, 9);

const stored = (itemId, state) => ({
  itemId, institutionName: `Banco ${itemId}`, state, products: ['ACCOUNTS'],
  expiresAt: null, revokedAt: null, sourceUpdatedAt: '2026-09-07T10:00:00.000Z',
});

/** Pipeline com catálogo, leitura da API e envio de alerta controlados pelo teste. */
function setup({ catalog = [], apiState = 'UPDATED' } = {}) {
  esquecerDocumentos('consent-health');
  /** @type {Record<string, any>} */
  const cache = require.cache;
  const previous = { pipeline: cache[pipelinePath], notify: cache[notifyPath],
    utils: cache[utilsPath], consents: cache[consentsPath], items: cache[itemsPath], contas: cache[contasPath] };
  const notify = require('../integrations/notify.js');
  const utils = require('../lib/utils.js');
  const consents = require('../pluggy/consents.js');
  const alerts = [];
  let saved = { pluggyItemsCatalog: catalog.length ? { items: catalog, discoveredAt: at.toISOString() } : undefined };
  cache[notifyPath] = cacheEntry(notifyPath, { ...notify, sendErrorAlert: async (title, body) => { alerts.push({ title, body }); return true; } });
  cache[utilsPath] = cacheEntry(utilsPath, { ...utils, loadState: () => saved, saveState: patch => { saved = { ...saved, ...patch }; } });
  cache[consentsPath] = cacheEntry(consentsPath, {
    ...consents,
    fetchItemStatus: async () => ({ status: apiState, executionStatus: null }),
    fetchItemConsents: async () => [{ id: 'c', products: ['ACCOUNTS'], expiresAt: '2027-12-01T00:00:00.000Z', revokedAt: null }],
    fetchItemAuthorization: async () => null,
  });
  // A leitura das contas é rede; o teste não chama a API.
  cache[contasPath] = cacheEntry(contasPath, { atualizarContas: async () => {} });
  delete cache[pipelinePath];
  delete cache[itemsPath];
  const originalPluggy = { ...config.pluggy };
  const originalPushover = { ...config.pushover };
  Object.assign(config.pushover, { user: 'u', token: 't' });
  Object.assign(config.pluggy, { clientId: 'id', clientSecret: 'secret', itemIds: [] });
  const pipeline = require('../orchestration/pipeline.js');
  pipeline.setFlags({ DRY_RUN: false, NO_NOTIFY: false });
  const { consentHealthStore } = require('../actual/consent-health-store.js');
  mock.timers.enable({ apis: ['Date'], now: at });
  return {
    alerts, pipeline, store: consentHealthStore,
    get state() { return saved; },
    seed(patch) { saved = { ...saved, ...patch }; },
    seedStore(statuses) {
      consentHealthStore.recordBatch({
        attemptedAt: '2026-09-08T10:00:00.000Z',
        successes: new Map(statuses.map(s => [s.itemId, s])), failures: new Map(),
      });
    },
    restore() {
      mock.timers.reset();
      Object.assign(config.pluggy, originalPluggy);
      Object.assign(config.pushover, originalPushover);
      for (const [name, entry] of [[pipelinePath, previous.pipeline], [notifyPath, previous.notify],
        [utilsPath, previous.utils], [consentsPath, previous.consents], [itemsPath, previous.items], [contasPath, previous.contas]]) {
        if (entry) cache[name] = entry; else delete cache[name];
      }
    },
  };
}

test('item fora do catálogo em erro some do contexto e do store; nenhum aviso', async () => {
  const h = setup({ catalog: [{ id: 'vivo', institutionName: 'Banco vivo' }] });
  try {
    h.seedStore([stored('vivo', 'connected'), stored('morto', 'error')]);
    const ctx = {};
    await h.pipeline.doConsentHealthCheck(ctx);
    assert.deepEqual([...ctx.consentHealth.keys()], ['vivo']);
    assert.deepEqual(Object.keys(h.store.read().items), ['vivo']);
    h.seed({ consentAuthAlerted: { morto: 'error' } });
    await h.pipeline.doErrorNotifications({ warnings: [], abFailed: [], pluggyFailed: [], missedReports: [],
      prevFingerprint: { abFailed: [], pluggyFailed: [] }, currFingerprint: { abFailed: [], pluggyFailed: [] },
      bankSync: { attempted: true, accounts: {}, checkedAccountNames: [], pluggyAccountNames: [] }, ...ctx });
    assert.deepEqual(h.alerts, []);
    assert.deepEqual(h.state.consentAuthAlerted, {}, 'marca do item morto sai');
  } finally { h.restore(); }
});

test('item vivo em login-error avisa só ele, mesmo com item morto em erro', async () => {
  const h = setup({ catalog: [{ id: 'vivo', institutionName: 'Banco vivo' }, { id: 'vivo2', institutionName: 'Banco vivo2' }],
    apiState: 'LOGIN_ERROR' });
  try {
    h.seedStore([stored('morto', 'error'), stored('vivo2', 'connected')]);
    const ctx = {};
    await h.pipeline.doConsentHealthCheck(ctx);
    assert.deepEqual([...ctx.consentHealth.keys()].sort(), ['vivo', 'vivo2']);
    await h.pipeline.doErrorNotifications({ warnings: [], abFailed: [], pluggyFailed: [], missedReports: [],
      prevFingerprint: { abFailed: [], pluggyFailed: [] }, currFingerprint: { abFailed: [], pluggyFailed: [] },
      bankSync: { attempted: true, accounts: {}, checkedAccountNames: [], pluggyAccountNames: [] }, ...ctx });
    assert.equal(h.alerts.length, 1);
    assert.doesNotMatch(h.alerts[0].body + h.alerts[0].title, /morto/);
    assert.deepEqual(Object.keys(h.state.consentAuthAlerted).sort(), ['vivo', 'vivo2']);
  } finally { h.restore(); }
});

test('sem catálogo nada é podado nem escondido', async () => {
  const h = setup({ catalog: [] });
  try {
    h.seedStore([stored('a', 'connected'), stored('b', 'error')]);
    const ctx = {};
    await h.pipeline.doConsentHealthCheck(ctx);
    assert.deepEqual([...ctx.consentHealth.keys()].sort(), ['a', 'b']);
    assert.deepEqual(Object.keys(h.store.read().items).sort(), ['a', 'b']);
  } finally { h.restore(); }
});

test('marca de aviso de item fora do catálogo é limpa mesmo com ctx já filtrado ou não', async () => {
  const h = setup({ catalog: [{ id: 'vivo', institutionName: 'Banco vivo' }] });
  try {
    h.seed({ consentAuthAlerted: { morto: 'error', vivo: 'error' } });
    await h.pipeline.doErrorNotifications({ warnings: [], abFailed: [], pluggyFailed: [], missedReports: [],
      prevFingerprint: { abFailed: [], pluggyFailed: [] }, currFingerprint: { abFailed: [], pluggyFailed: [] },
      bankSync: { attempted: true, accounts: {}, checkedAccountNames: [], pluggyAccountNames: [] },
      consentHealth: new Map([['morto', stored('morto', 'error')], ['vivo', stored('vivo', 'error')]]) });
    assert.deepEqual(h.state.consentAuthAlerted, { vivo: 'error' }, 'só o vivo mantém a marca; o morto nem avisa');
    assert.deepEqual(h.alerts, []);
  } finally { h.restore(); }
});

const notifyCtx = ctx => ({ warnings: [], abFailed: [], pluggyFailed: [], missedReports: [],
  prevFingerprint: { abFailed: [], pluggyFailed: [] }, currFingerprint: { abFailed: [], pluggyFailed: [] },
  bankSync: { attempted: true, accounts: {}, checkedAccountNames: [], pluggyAccountNames: [] }, ...ctx });

test('item aguardando o usuário avisa uma vez', async () => {
  const h = setup({ catalog: [{ id: 'vivo', institutionName: 'Banco vivo' }], apiState: 'WAITING_USER_INPUT' });
  try {
    const ctx = {};
    await h.pipeline.doConsentHealthCheck(ctx);
    await h.pipeline.doErrorNotifications(notifyCtx(ctx));
    assert.equal(h.alerts.length, 1);
    assert.deepEqual(h.state.consentAuthAlerted, { vivo: 'waiting-user-input' });
  } finally { h.restore(); }
});

test('item em atualização não avisa e não rearma a marca de um aviso anterior', async () => {
  const h = setup({ catalog: [{ id: 'vivo', institutionName: 'Banco vivo' }], apiState: 'UPDATING' });
  try {
    h.seed({ consentAuthAlerted: { vivo: 'login-error' } });
    const ctx = {};
    await h.pipeline.doConsentHealthCheck(ctx);
    await h.pipeline.doErrorNotifications(notifyCtx(ctx));
    assert.deepEqual(h.alerts, []);
    assert.deepEqual(h.state.consentAuthAlerted, { vivo: 'login-error' });
  } finally { h.restore(); }
});
