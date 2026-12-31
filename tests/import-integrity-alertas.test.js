'use strict';
require('./_setup');

const { mock, test } = require('node:test');
const assert = require('node:assert/strict');

const config = require('../config/config.js');
const pipelinePath = require.resolve('../orchestration/pipeline.js');
const notifyPath = require.resolve('../integrations/notify.js');
const utilsPath = require.resolve('../lib/utils.js');
const reconPath = require.resolve('../actual/import-reconciliation.js');
const stateModule = require('../lib/state.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });

const cacheEntry = (pathName, exports) => ({ id: pathName, filename: pathName, loaded: true, exports });

const misdated = (id, localDate, externalDate, amount = -5000) => ({
  type: 'misdated-import', accountId: 'cc-corrente', accountName: 'Conta B', transactionId: id,
  externalId: `ext-${id}`, localDate, externalDate, localAmount: amount, driftDays: 7,
  description: `PIX ${id}`,
});

/** Ciclos sobre o mesmo estado: `findings` troca o que a inspeção local devolve. */
function setup(initialState = {}) {
  /** @type {Record<string, any>} */
  const cache = require.cache;
  const previous = {
    pipeline: cache[pipelinePath], notify: cache[notifyPath],
    utils: cache[utilsPath], recon: cache[reconPath],
  };
  const notify = require('../integrations/notify.js');
  const utils = require('../lib/utils.js');
  const recon = require('../actual/import-reconciliation.js');
  const alerts = [];
  /** @type {Record<string, any>} */
  let saved = { ...initialState };
  let findings = [];
  // gates.js lê e grava o estado pelo módulo lib/state.js (propriedades, não cópias).
  const realState = { loadState: stateModule.loadState, saveState: stateModule.saveState };
  stateModule.loadState = () => saved;
  stateModule.saveState = patch => { saved = { ...saved, ...patch }; };
  cache[notifyPath] = cacheEntry(notifyPath, {
    ...notify,
    sendErrorAlert: async (title, body) => { alerts.push({ title, body }); return true; },
  });
  cache[utilsPath] = cacheEntry(utilsPath, {
    ...utils,
    loadState: () => saved,
    saveState: patch => { saved = { ...saved, ...patch }; },
  });
  cache[reconPath] = cacheEntry(reconPath, {
    ...recon,
    inspectLocalImports: () => ({
      status: findings.length ? 'divergent' : 'ok', anomalies: findings,
      fingerprint: recon.fingerprint(findings),
    }),
  });
  delete cache[pipelinePath];
  const originalPushover = { ...config.pushover };
  Object.assign(config.pushover, { user: 'u', token: 't' });
  const pipeline = require('../orchestration/pipeline.js');
  pipeline.setFlags({ DRY_RUN: false, NO_NOTIFY: false });
  return {
    alerts,
    get state() { return saved; },
    async cycle(next) {
      findings = next;
      const phase = pipeline.PHASES.find(item => item.name === 'importIntegrityCheck');
      await phase.fn({ warnings: [] });
    },
    restore() {
      Object.assign(stateModule, realState);
      Object.assign(config.pushover, originalPushover);
      for (const [pathName, entry] of /** @type {[string, any][]} */ ([
        [pipelinePath, previous.pipeline], [notifyPath, previous.notify],
        [utilsPath, previous.utils], [reconPath, previous.recon],
      ])) {
        if (entry) cache[pathName] = entry;
        else delete cache[pathName];
      }
    },
  };
}

// Terça 10/11 → terça 17/11: atraso do banco acima do que a tolerância de fim de semana cobre.
const A = () => misdated('a', '20261110', '2026-11-17');
const B = () => misdated('b', '20261111', '2026-11-18');

test('achado novo alerta só ele; o antigo não é reenviado', async () => {
  const h = setup();
  try {
    await h.cycle([A()]);
    assert.equal(h.alerts.length, 1);
    await h.cycle([A()]);
    assert.equal(h.alerts.length, 1, 'mesmo achado, sem novo push');
    await h.cycle([A(), B()]);
    assert.equal(h.alerts.length, 2);
    assert.match(h.alerts[1].body, /PIX b/);
    assert.doesNotMatch(h.alerts[1].body, /PIX a/);
  } finally { h.restore(); }
});

test('achado que some sai do conjunto e volta a alertar se reaparecer', async () => {
  const h = setup();
  try {
    await h.cycle([A(), B()]);
    await h.cycle([B()]);
    assert.deepEqual(h.state.importIntegrityAlertKeys.length, 1);
    await h.cycle([A(), B()]);
    assert.equal(h.alerts.length, 2);
    assert.match(h.alerts[1].body, /PIX a/);
    assert.doesNotMatch(h.alerts[1].body, /PIX b/);
    await h.cycle([]);
    assert.deepEqual(h.state.importIntegrityAlertKeys, []);
  } finally { h.restore(); }
});

test('fingerprint antigo igual ao atual serve de semente sem reenviar', async () => {
  const { fingerprint } = require('../actual/import-reconciliation.js');
  const h = setup({ lastImportIntegrityAlert: fingerprint([A()]) });
  try {
    await h.cycle([A()]);
    assert.equal(h.alerts.length, 0);
    assert.equal(h.state.importIntegrityAlertKeys.length, 1);
    await h.cycle([A(), B()]);
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0].body, /PIX b/);
  } finally { h.restore(); }
});

test('fingerprint antigo diferente do atual não semeia: tudo alerta uma vez', async () => {
  const { fingerprint } = require('../actual/import-reconciliation.js');
  const h = setup({ lastImportIntegrityAlert: fingerprint([A()]) });
  try {
    await h.cycle([A(), B()]);
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0].body, /PIX a/);
    assert.match(h.alerts[0].body, /PIX b/);
  } finally { h.restore(); }
});

test('corpo do alerta traz conta, DD/MM, valor e descrição, sem UUID nem YYYYMMDD', async () => {
  const h = setup();
  try {
    await h.cycle([{ ...A(), transactionId: '3f2b8c1e-9d4a-4e7b-8a61-0c5d2e9f7a11' }]);
    const { body } = h.alerts[0];
    assert.match(body, /Conta B · 10\/11 · −R\$ 50,00/);
    assert.match(body, /17\/11/);
    assert.doesNotMatch(body, /[0-9a-f]{8}-[0-9a-f]{4}-/);
    assert.doesNotMatch(body, /\d{8}/);
  } finally { h.restore(); }
});

test('débito sexta→terça de conta bancária não alerta nem entra no conjunto', async () => {
  const h = setup();
  try {
    await h.cycle([misdated('sex-ter', '20261127', '2026-12-01')]);
    assert.equal(h.alerts.length, 0);
    assert.deepEqual(h.state.importIntegrityAlertKeys, []);
  } finally { h.restore(); }
});
