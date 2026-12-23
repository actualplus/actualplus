'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const config = require('../config/config.js');

const notifyPath = require.resolve('../integrations/notify.js');
const utilsPath = require.resolve('../lib/utils.js');

const cacheEntry = (id, exports) => ({ id, filename: id, loaded: true, exports });

/**
 * Carrega `notify.js` com `request` espionado, sem bater na rede. A política de
 * retentativa de `request` fica com o módulo real; aqui só o resultado dele é
 * controlado.
 * @param {(url: string, options: object, body: any) => Promise<any>} request
 */
function loadWithRequest(request) {
  const realUtils = require('../lib/utils.js');
  const previous = {
    notify: require.cache[notifyPath],
    utils: require.cache[utilsPath],
  };
  const originalPushover = { ...config.pushover };
  Object.assign(config.pushover, { user: 'u', token: 't' });
  require.cache[utilsPath] = /** @type {any} */ (cacheEntry(utilsPath, {
    ...realUtils, request, log: () => {}, warn: () => {},
  }));
  delete require.cache[notifyPath];
  const notify = require('../integrations/notify.js');
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    Object.assign(config.pushover, originalPushover);
    for (const [pathName, entry] of /** @type {[string, any][]} */ ([
      [notifyPath, previous.notify], [utilsPath, previous.utils],
    ])) {
      if (entry) require.cache[pathName] = entry;
      else delete require.cache[pathName];
    }
  };
  return { notify, restore };
}

test('sendPushover: HTTP 200 com status 1 confirma o aceite', async () => {
  const { notify, restore } = loadWithRequest(async () => ({
    status: 200, body: { status: 1, request: 'req' },
  }));
  try {
    assert.deepEqual(await notify.sendPushover('Título', 'Corpo'), {
      accepted: true, status: 200, reason: 'ok',
    });
  } finally { restore(); }
});

test('sendPushover: rejeição HTTP não confirma o aceite', async () => {
  const { notify, restore } = loadWithRequest(async () => ({
    status: 500, body: { status: 0, errors: ['internal server error'] },
  }));
  try {
    assert.deepEqual(await notify.sendPushover('Título', 'Corpo'), {
      accepted: false, status: 500, reason: 'http',
    });
  } finally { restore(); }
});

test('sendPushover: HTTP 200 com status da API diferente de 1 é rejeição da API', async () => {
  const { notify, restore } = loadWithRequest(async () => ({
    status: 200, body: { status: 0, errors: ['user key is invalid'] },
  }));
  try {
    assert.deepEqual(await notify.sendPushover('Título', 'Corpo'), {
      accepted: false, status: 200, reason: 'api',
    });
  } finally { restore(); }
});

test('sendPushover: falha de transporte após as retentativas não derruba o chamador', async () => {
  const { notify, restore } = loadWithRequest(async () => {
    throw Object.assign(new Error('HTTP request timeout'), { code: 'ETIMEDOUT' });
  });
  try {
    assert.deepEqual(await notify.sendPushover('Título', 'Corpo'), {
      accepted: false, status: null, reason: 'transport',
    });
  } finally { restore(); }
});

test('sendErrorAlert: o retorno reflete o aceite do Pushover', async () => {
  const aceito = loadWithRequest(async () => ({ status: 200, body: { status: 1 } }));
  try {
    assert.equal(await aceito.notify.sendErrorAlert('Falha', 'Detalhes'), true);
  } finally { aceito.restore(); }

  const rejeitado = loadWithRequest(async () => ({
    status: 200, body: { status: 0, errors: ['user key is invalid'] },
  }));
  try {
    assert.equal(await rejeitado.notify.sendErrorAlert('Falha', 'Detalhes'), false);
  } finally { rejeitado.restore(); }
});
