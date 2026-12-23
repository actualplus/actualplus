'use strict';
// Janela de busca dos índices do BCB para a correção de empréstimo.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadIndices } = require('../actual/correcao-divida-indices.js');

/** @param {{to: string, today: string}} input */
async function windowFor({ to, today }) {
  /** @type {Array<{start: string, end: string}>} */
  const calls = [];
  await loadIndices({ keys: ['cdi'], from: '2026-11-05', to, today,
    fetchSeries: async (_code, opts) => { calls.push(opts); return []; } });
  return calls[0];
}

test('série é buscada com folga de 7 dias depois da data-base, limitada a hoje', async () => {
  assert.equal((await windowFor({ to: '2026-12-05', today: '2026-12-30' })).end, '2026-12-12');
  assert.equal((await windowFor({ to: '2026-12-05', today: '2026-12-08' })).end, '2026-12-08');
});

test('a busca nunca termina antes da data-base', async () => {
  assert.equal((await windowFor({ to: '2026-12-05', today: '2026-12-01' })).end, '2026-12-05');
});
