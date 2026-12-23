'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const actualPath = require.resolve('../actual');
const pipelinePath = require.resolve('../orchestration/pipeline.js');

/**
 * Roda accountSnapshot + monthlyReport e reconcilia o histórico como o tick
 * real faz. O mesmo caminho é usado nas duas metades do contraste:
 * indisponibilidade x leitura vazia bem-sucedida.
 */
async function rodarLeituraDeSaldos() {
  const history = require('../lib/notification-history.js');
  const pipeline = require('../orchestration/pipeline.js');
  pipeline.setFlags({ DRY_RUN: true, NO_NOTIFY: true, DAEMON: false });

  const fase = (/** @type {string} */ name) => {
    const found = pipeline.PHASES.find(p => p.name === name);
    assert.ok(found, `fase ${name} registrada`);
    return found;
  };
  const ctx = { warnings: [] };
  await fase('accountSnapshot').fn(ctx);
  await fase('monthlyReport').fn(ctx);
  pipeline._reconcileAlertHistory(ctx);
  return { ctx, history };
}

test('falha na leitura de saldo preserva os alertas; leitura vazia bem-sucedida resolve', async () => {
  const history = require('../lib/notification-history.js');
  fs.rmSync(history.filePath, { force: true });
  const push = (/** @type {string} */ type, /** @type {string} */ title) => history.record({
    key: 'alert:type:' + type, kind: 'alert', tone: 'bad',
    title, detail: 'Banco', href: '/contas', channel: 'push',
  });
  push('negative', 'Saldo negativo');
  push('overdraft', 'Cheque especial crítico');

  const actual = require('../actual');
  const savedActual = require.cache[actualPath];
  const savedPipeline = require.cache[pipelinePath];
  /** @type {{offline: boolean}} */
  const control = { offline: true };
  // O pipeline captura fetchBalances no load: o mock decide pelo closure, não
  // pela propriedade, para o mesmo módulo servir às duas execuções.
  require.cache[actualPath] = /** @type {any} */ ({
    id: actualPath,
    filename: actualPath,
    loaded: true,
    exports: {
      ...actual,
      fetchBalances: async () => {
        if (control.offline) throw new Error('razão indisponível');
        return {};
      },
      fetchMonthlyReportExtras: async () => null,
      fetchWeeklyReport: () => null,
    },
  });
  delete require.cache[pipelinePath];

  try {
    // 1. Indisponibilidade: mapa vazio por falha NÃO é leitura conferida.
    const offline = await rodarLeituraDeSaldos();
    assert.equal(offline.ctx.balancesRead, false);
    assert.notEqual(offline.ctx.alertChecks?.negative, true);
    assert.notEqual(offline.ctx.alertChecks?.overdraft, true);
    for (const item of offline.history.list({}).items) {
      assert.equal(item.resolvedAt, null, `${item.key} preservado durante a indisponibilidade`);
    }

    // 2. Leitura vazia bem-sucedida: não há condição, então resolve.
    control.offline = false;
    const online = await rodarLeituraDeSaldos();
    assert.equal(online.ctx.balancesRead, true);
    assert.equal(online.ctx.alertChecks?.negative, true);
    assert.equal(online.ctx.alertChecks?.overdraft, true);
    for (const item of online.history.list({}).items) {
      assert.ok(item.resolvedAt, `${item.key} resolvido com a leitura conferida`);
    }
  } finally {
    if (savedActual) require.cache[actualPath] = savedActual;
    else delete require.cache[actualPath];
    if (savedPipeline) require.cache[pipelinePath] = savedPipeline;
    else delete require.cache[pipelinePath];
  }
});
