'use strict';
// @ts-check

/**
 * Backoff de retry sem a espera real. Esperas ≥ 1s rodam já e ficam
 * registradas (o teste pode afirmar a sequência exata); timers curtos —
 * timeout de socket, atraso proposital do servidor de teste — seguem reais.
 * `t.mock` restaura o `setTimeout` no fim do teste.
 * @param {import('node:test').TestContext} t
 * @returns {number[]} as esperas pedidas, em ms
 */
function instantBackoff(t) {
  const realSetTimeout = setTimeout;
  /** @type {number[]} */
  const delays = [];
  t.mock.method(globalThis, 'setTimeout', (/** @type {any} */ fn, /** @type {number} */ ms, /** @type {any[]} */ ...args) => {
    if (!(ms >= 1000)) return realSetTimeout(fn, ms, ...args);
    delays.push(ms);
    return setImmediate(fn, ...args);
  });
  return delays;
}

module.exports = { instantBackoff };
