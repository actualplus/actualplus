'use strict';
require('./_setup');

const { test, mock } = require('node:test');
const assert = require('node:assert/strict');

const config = require('../config/config.js');
const pipelinePath = require.resolve('../orchestration/pipeline.js');
const notifyPath = require.resolve('../integrations/notify.js');
const utilsPath = require.resolve('../lib/utils.js');
const apiPath = require.resolve('../pluggy/api.js');

const cacheEntry = (pathName, exports) => ({ id: pathName, filename: pathName, loaded: true, exports });
const baseCycle = {
  warnings: [], abFailed: [], pluggyFailed: [], missedReports: [],
  prevFingerprint: { abFailed: [], pluggyFailed: [] }, currFingerprint: { abFailed: [], pluggyFailed: [] },
  bankSync: { attempted: true, accounts: {}, checkedAccountNames: [], pluggyAccountNames: [] },
};

function setup() {
  /** @type {Record<string, any>} */
  const cache = require.cache;
  const previous = { pipeline: cache[pipelinePath], notify: cache[notifyPath], utils: cache[utilsPath], api: cache[apiPath] };
  const notify = require('../integrations/notify.js');
  const utils = require('../lib/utils.js');
  const api = require('../pluggy/api.js');
  const alerts = [];
  let saved = {};
  let authFalha;
  const ctl = { channelsDown: false };
  cache[notifyPath] = cacheEntry(notifyPath, { ...notify, sendErrorAlert: async (title, body) => { if (ctl.channelsDown) return false; alerts.push({ title, body }); return true; } });
  cache[utilsPath] = cacheEntry(utilsPath, {
    ...utils, loadState: () => saved, saveState: patch => { saved = { ...saved, ...patch }; },
  });
  cache[apiPath] = cacheEntry(apiPath, { ...api, estadoDaAutenticacao: () => ({ falha: authFalha }) });
  delete cache[pipelinePath];
  const original = { pushover: { ...config.pushover }, pluggy: { ...config.pluggy } };
  Object.assign(config.pushover, { user: 'u', token: 't' });
  Object.assign(config.pluggy, { clientId: 'id', clientSecret: 'secret', clientSecretCriadoEm: null });
  const pipeline = require('../orchestration/pipeline.js');
  pipeline.setFlags({ DRY_RUN: false, NO_NOTIFY: false });
  return {
    alerts,
    get state() { return saved; },
    set auth(value) { authFalha = value; },
    set channelsDown(value) { ctl.channelsDown = value; },
    seed(patch) { saved = { ...saved, ...patch }; },
    secretCriadoEm(value) { config.pluggy.clientSecretCriadoEm = value; },
    async tick(at) {
      mock.timers.reset();
      mock.timers.enable({ apis: ['Date'], now: at });
      await pipeline.doErrorNotifications({ ...baseCycle });
    },
    restore() {
      mock.timers.reset();
      Object.assign(config.pushover, original.pushover);
      Object.assign(config.pluggy, original.pluggy);
      for (const [pathName, entry] of [[pipelinePath, previous.pipeline], [notifyPath, previous.notify],
        [utilsPath, previous.utils], [apiPath, previous.api]]) {
        if (entry) cache[pathName] = entry; else delete cache[pathName];
      }
    },
  };
}

// Secret criado em 2026-11-24 vence em 2027-05-23 00:00 UTC.
const CRIADO = '2026-11-24';
const em = (dia, hora = 12) => new Date(Date.UTC(2026, 10, dia, hora));
const emVenc = (dia, hora = 12) => new Date(Date.UTC(2027, 4, dia, hora));

test('a 15 dias do vencimento não avisa; a 14 avisa uma vez por dia', async () => {
  const h = setup();
  try {
    h.secretCriadoEm(CRIADO);
    await h.tick(emVenc(9)); // 14 dias de calendário → aviso
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0].title, /vence em 14 dias/);
    await h.tick(emVenc(9, 18));
    assert.equal(h.alerts.length, 1, 'mesmo dia não repete');
    await h.tick(emVenc(10));
    assert.equal(h.alerts.length, 2, 'dia seguinte lembra de novo');
    assert.match(h.alerts[1].title, /vence em 13 dias/);
  } finally { h.restore(); }
});

test('15 dias antes: silêncio', async () => {
  const h = setup();
  try {
    h.secretCriadoEm(CRIADO);
    await h.tick(emVenc(8, 12)); // 15 dias de calendário
    assert.deepEqual(h.alerts, []);
  } finally { h.restore(); }
});

test('no dia do vencimento e vencido sem falha observada: alerta de vencido, uma vez', async () => {
  const h = setup();
  try {
    h.secretCriadoEm(CRIADO);
    await h.tick(emVenc(22, 12));
    assert.match(h.alerts[0].title, /vence em 1 dia/, 'a data exibida é amanhã, não hoje');
    assert.doesNotMatch(h.alerts[0].title, /hoje/);
    await h.tick(emVenc(24));
    assert.equal(h.alerts.length, 2);
    assert.match(h.alerts[1].title, /expirado/i);
    assert.match(h.alerts[1].body, /novo secret/);
    await h.tick(emVenc(25));
    assert.equal(h.alerts.length, 2, 'vencido avisa uma vez por ocorrência');
  } finally { h.restore(); }
});

test('campo vazio usa o vencimento presumido de 24/11/2027', async () => {
  const h = setup();
  try {
    await h.tick(new Date(Date.UTC(2027, 10, 9, 12))); // 15 dias
    assert.deepEqual(h.alerts, []);
    await h.tick(new Date(Date.UTC(2027, 10, 10, 12))); // 14 dias
    assert.match(h.alerts[0].title, /vence em 14 dias/);
    assert.match(h.alerts[0].body, /24\/11\/2027/);
    assert.match(h.alerts[0].body, /presumid/i);
  } finally { h.restore(); }
});

test('falha observada na /auth: um aviso por ocorrência, persistida e rearmada ao autenticar', async () => {
  const h = setup();
  try {
    h.secretCriadoEm('2026-12-01');
    h.auth = 'pluggy-client-disabled';
    await h.tick(em(2));
    assert.equal(h.state.pluggySecretFalha, 'pluggy-client-disabled');
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0].body, /reative a aplicação no painel/i);
    await h.tick(em(3));
    assert.equal(h.alerts.length, 1, 'falha persistente não repete a cada ciclo');
    h.auth = null;
    await h.tick(em(4));
    assert.equal(h.state.pluggySecretFalha, null);
    assert.equal(h.state.pluggySecretAlertado, null, 'recuperar rearma');
    h.auth = 'pluggy-keys-unauthorized';
    await h.tick(em(5));
    assert.equal(h.alerts.length, 2);
    assert.match(h.alerts[1].body, /Client ID e o Client Secret/);
  } finally { h.restore(); }
});

test('sem observação de /auth neste processo, a falha gravada permanece e avisa uma vez', async () => {
  const h = setup();
  try {
    h.secretCriadoEm('2026-12-01');
    h.seed({ pluggySecretFalha: 'pluggy-secret-expired' });
    await h.tick(em(2));
    await h.tick(em(3));
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0].body, /novo secret no painel da Pluggy/);
    assert.equal(h.state.pluggySecretFalha, 'pluggy-secret-expired');
  } finally { h.restore(); }
});

test('sem entrega por nenhum canal, não marca e repete no próximo ciclo', async () => {
  const h = setup();
  try {
    h.secretCriadoEm(CRIADO);
    h.channelsDown = true;
    await h.tick(emVenc(24));
    assert.equal(h.state.pluggySecretAlertado ?? null, null);
    h.channelsDown = false;
    await h.tick(emVenc(25));
    assert.equal(h.alerts.length, 1);
    assert.equal(h.state.pluggySecretAlertado.key, 'expired');
  } finally { h.restore(); }
});

test('sem credenciais da Pluggy, nada é avisado', async () => {
  const h = setup();
  try {
    Object.assign(config.pluggy, { clientId: null, clientSecret: null });
    h.secretCriadoEm(CRIADO);
    await h.tick(emVenc(24));
    assert.deepEqual(h.alerts, []);
  } finally { h.restore(); }
});

test('sem canal de notificação, a falha da /auth é gravada e limpa ao autenticar', async () => {
  const h = setup();
  try {
    Object.assign(config.pushover, { user: '', token: '' });
    h.secretCriadoEm('2026-12-01');
    h.auth = 'pluggy-secret-expired';
    await h.tick(em(2));
    assert.equal(h.state.pluggySecretFalha, 'pluggy-secret-expired');
    assert.deepEqual(h.alerts, [], 'sem canal, nada sai');
    h.auth = null;
    await h.tick(em(3));
    assert.equal(h.state.pluggySecretFalha, null);
  } finally { h.restore(); }
});

test('com NO_NOTIFY a falha continua gravada; com DRY_RUN nada é gravado', async () => {
  const h = setup();
  const pipeline = require('../orchestration/pipeline.js');
  try {
    h.secretCriadoEm('2026-12-01');
    h.auth = 'pluggy-client-disabled';
    pipeline.setFlags({ DRY_RUN: false, NO_NOTIFY: true });
    await h.tick(em(2));
    assert.equal(h.state.pluggySecretFalha, 'pluggy-client-disabled');
    assert.deepEqual(h.alerts, []);
    h.seed({ pluggySecretFalha: null });
    pipeline.setFlags({ DRY_RUN: true, NO_NOTIFY: false });
    await h.tick(em(3));
    assert.equal(h.state.pluggySecretFalha, null);
  } finally { h.restore(); }
});
