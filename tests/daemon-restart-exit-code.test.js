'use strict';
require('./_setup');

// O auto-reparo do SDK troca o @actual-app/api em disco e pede restart. Como o
// unit tem `Restart=on-failure`, sair 0 encerraria o daemon de vez em vez de
// religá-lo — o código de saída É o mecanismo, não um detalhe cosmético.
// Arquivo separado dos outros testes de shutdown porque `_shutdownDaemon` tem
// guarda de reentrância (`_shuttingDown`): a segunda chamada no mesmo processo
// vira no-op.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');

const TMP = path.join(os.tmpdir(), `daemon-restart-exit-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const actualPath = require.resolve('../actual');
require.cache[actualPath] = /** @type {any} */ ({
  id: actualPath,
  filename: actualPath,
  loaded: true,
  exports: {
    loadActualAPI: async () => {},
    shutdown: async () => {},
    clearBudgetCache: () => {},
    _requestReinit: async () => {},
  },
});

const daemon = require('../daemon/daemon.js');

test('_shutdownDaemon: exitCode 75 pedido pelo realinhamento do SDK chega no exit', async () => {
  const events = [];
  await daemon._shutdownDaemon('realinhamento do SDK', {
    stopHttp: async () => { events.push('http-stop'); },
    shutdownSdk: async () => { events.push('sdk-shutdown'); },
    releaseLock: () => { events.push('lock-release'); },
    exit: /** @type {any} */ (code => { events.push(`exit-${code}`); }),
    exitCode: 75,
    childGraceMs: 5,
  });

  assert.deepEqual(events, ['http-stop', 'sdk-shutdown', 'lock-release', 'exit-75']);
  assert.ok(events.at(-1) !== 'exit-0',
    'exit 0 com Restart=on-failure encerraria o daemon em vez de reiniciá-lo');
});
