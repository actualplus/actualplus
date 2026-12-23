'use strict';
require('./_setup');

/**
 * A fase `monthlyReport` do pipeline, com a resolução de perfil e o
 * `cardLimitLogLine` REAIS. O defeito que este arquivo cobre só aparece na
 * costura: `cardLimitLogLine` recebia um formatador que descartava a moeda da
 * conta, e o lote misto BRL/USD imprimia reais para o cartão em dólar. Um teste
 * que injeta um formatador já correto no helper não vê a ligação quebrada.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');

const ACTUAL = require.resolve('../actual');
const PIPELINE = require.resolve('../orchestration/pipeline.js');

const cacheEntry = (filename, exports) =>
  ({ id: filename, filename, loaded: true, exports, children: [], paths: [] });

const formatAmount = require('../lib/utils.js').formatAmount;
const brl = cents => formatAmount(cents);
const usd = cents => formatAmount(cents, 'USD');

const NOW = new Date().toISOString();

/** @param {string} id @param {{usedLimit: number, totalLimit?: number, availableLimit?: number}} card */
function profileEntry(id, card) {
  return {
    lastAttemptAt: NOW,
    lastAttemptState: 'success',
    profile: {
      schemaVersion: 1, actualAccountId: id, pluggyAccountId: `pluggy-${id}`,
      collectedAt: NOW, sourceUpdatedAt: NOW, source: 'pluggy', kind: 'credit-card',
      currency: id.endsWith('usd') ? 'USD' : 'BRL', overdraft: null,
      creditCard: {
        totalLimit: 2000000, availableLimit: 946644, usedLimit: 1033356,
        flexible: false, customizedLimit: null, lines: [], ...card,
      },
    },
  };
}

/**
 * Roda a fase real com o extrato mensal e a revisão semanal simulados. O store
 * de perfis é um documento em memória; `resolveFinancialProfiles`,
 * `classifyNegativeAccounts` e `cardLimitLogLine` são os de produção.
 */
async function rodarFase({ contas, balances, profiles }) {
  const actual = require('../actual');
  const config = require('../config/config.js');
  const salvos = new Map([
    [ACTUAL, require.cache[ACTUAL]],
    [PIPELINE, require.cache[PIPELINE]],
  ]);
  const contasOriginais = config.actualBudget.contas;
  const cartoesOriginais = config.actualBudget.creditCardAccounts;
  const stderrWrite = process.stderr.write;
  const avisos = [];

  require.cache[ACTUAL] = /** @type {any} */ (cacheEntry(ACTUAL, {
    ...actual,
    fetchMonthlyReportExtras: async () => null,
    fetchWeeklyReport: () => null,
    financialProfileStore: { ...actual.financialProfileStore, read: () => profiles },
  }));
  delete require.cache[PIPELINE];

  const onBudgetBalances = Object.fromEntries(
    Object.entries(balances).map(([id, balance]) => [id, { name: contas.find(c => c.id === id).rotulo, balance }]),
  );
  config.actualBudget.contas = contas;
  config.actualBudget.creditCardAccounts = contas.map(c => c.rotulo);
  process.stderr.write = /** @type {any} */ (chunk => { avisos.push(String(chunk)); return true; });

  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({ DRY_RUN: true, NO_NOTIFY: true, DAEMON: false });
    const fase = pipeline.PHASES.find(p => p.name === 'monthlyReport');
    assert.ok(fase);
    const ctx = { warnings: [], onBudgetBalances, offBudgetBalances: {}, budgetContext: null };
    await fase.fn(ctx);
    return { ctx, avisos: avisos.join('') };
  } finally {
    process.stderr.write = stderrWrite;
    config.actualBudget.contas = contasOriginais;
    config.actualBudget.creditCardAccounts = cartoesOriginais;
    for (const [arquivo, entrada] of salvos) {
      if (entrada) require.cache[arquivo] = entrada;
      else delete require.cache[arquivo];
    }
  }
}

test('log do sync preserva BRL e USD no mesmo lote, com banco, conciliação e fallback do razão', async () => {
  const contas = [
    { id: 'card-brl', rotulo: 'Visa BRL', papel: 'cartao' },
    { id: 'card-usd', rotulo: 'Visa USD', papel: 'cartao' },
    { id: 'manual-brl', rotulo: 'Manual BRL', papel: 'cartao' },
    { id: 'manual-usd', rotulo: 'Manual USD', papel: 'cartao' },
  ];
  const { ctx, avisos } = await rodarFase({
    contas,
    balances: {
      'card-brl': -1033356,
      'card-usd': -500000,
      'manual-brl': -250000,
      'manual-usd': -100000,
    },
    profiles: {
      schemaVersion: 1,
      accounts: {
        'card-brl': profileEntry('card-brl', { usedLimit: 1033356, availableLimit: 966644 }),
        'card-usd': profileEntry('card-usd', { usedLimit: 550000, availableLimit: 1450000 }),
      },
    },
  });

  assert.equal(ctx.creditCardAccounts.length, 4);
  assert.equal(
    avisos,
    `\nℹ️  Limite usado: Visa BRL (${brl(1033356)}), `
      + `Visa USD (${usd(550000)}; razão ${usd(500000)}), `
      + `Manual BRL (razão ${brl(250000)}, sem coleta do banco), `
      + `Manual USD (razão ${usd(100000)}, sem coleta do banco)\n`,
  );
});
