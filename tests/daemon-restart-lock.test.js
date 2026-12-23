'use strict';
require('./_setup');

// O reinício pedido por /api/restart sai com 75 para o supervisor religar.
// Se o `daemon.lock` ficar para trás, o processo novo — que no container tem o
// mesmo PID — encontra o lock da encarnação anterior como se estivesse vivo e
// sai com STATUS:LOCKED antes de subir. O lock tem que ser liberado ANTES do
// exit, sem depender dos handlers de sinal (que não rodam nesse caminho).

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { _exitForRestart } = require('../daemon/http.js');

test('_exitForRestart libera o daemon.lock antes de sair com 75', async () => {
  const events = [];
  _exitForRestart({
    releaseLock: () => { events.push('lock-release'); },
    exit: code => { events.push(`exit-${code}`); },
    delayMs: 0,
  });

  await new Promise(resolve => setTimeout(resolve, 20));

  assert.deepEqual(events, ['lock-release', 'exit-75']);
});
