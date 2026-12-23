'use strict';
// @ts-check
// E-mail pedido por `--force-*-email` (o botão Reenviar da página Sobre chega
// aqui pelo gatilho do daemon) que não saiu faz o run sair com 1. Antes, o
// bloco de cada e-mail registrava o erro e seguia, o processo saía com 0 e o
// gatilho dizia "ok" para um e-mail que não foi enviado.
require('./_setup');

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const config = require('../config/config.js');

const pipelinePath = require.resolve('../orchestration/pipeline.js');
const utilsPath    = require.resolve('../lib/utils.js');

const cacheEntry = (path, exports) => ({ id: path, filename: path, loaded: true, exports });

afterEach(() => { process.exitCode = undefined; });

/**
 * Roda `doStructuredOutput` com `out`/`warn` capturados.
 * @param {{requested?: string[], sent?: string[], dryRun?: boolean,
 *   smtpHost?: string, notify?: Record<string, string>, overdraftAccounts?: object[]}} opts
 */
function run({ requested = [], sent, dryRun = false, smtpHost = 'smtp.example.com', notify = {},
  overdraftAccounts = /** @type {object[]} */ ([]) }) {
  const previous = { pipeline: require.cache[pipelinePath], utils: require.cache[utilsPath] };
  const originalEmail  = { ...config.email };
  const originalNotify = { ...config.notify };
  const utils = require('../lib/utils.js');
  /** @type {string[]} */ const outs = [];
  /** @type {string[]} */ const warns = [];
  require.cache[utilsPath] = /** @type {any} */ (cacheEntry(utilsPath, {
    ...utils,
    out: (/** @type {string} */ line) => { outs.push(line); },
    warn: (/** @type {string} */ line) => { warns.push(line); },
  }));
  delete require.cache[pipelinePath];
  Object.assign(config.email, { smtpHost });
  Object.assign(config.notify, notify);
  try {
    const pipeline = require('../orchestration/pipeline.js');
    pipeline.setFlags({ DRY_RUN: dryRun, ANY_EMAIL_FLAG: requested.length > 0, REQUESTED_EMAILS: requested });
    const ctx = {
      warnings: [], abFailed: [], staleAccounts: [], negativeAccounts: [], overdraftAccounts,
      creditCardAccounts: [], loanAccounts: [], overdueSchedules: [], atypicalTxns: [],
      cashFlowPivots: [], debtTimeline: [],
      ...(sent ? { emailsSent: sent } : {}),
    };
    pipeline.doStructuredOutput(/** @type {any} */ (ctx));
    return { outs, warns, exitCode: process.exitCode };
  } finally {
    Object.assign(config.email, originalEmail);
    for (const key of Object.keys(notify)) delete config.notify[key];
    Object.assign(config.notify, originalNotify);
    for (const [path, entry] of Object.entries({ [pipelinePath]: previous.pipeline, [utilsPath]: previous.utils })) {
      if (entry) require.cache[path] = /** @type {any} */ (entry);
      else delete require.cache[path];
    }
  }
}

test('e-mail pedido que saiu: STATUS:OK e código de saída intocado', () => {
  const r = run({ requested: ['daily'], sent: ['daily'], notify: { daily: 'email' } });
  assert.equal(r.outs[0], 'STATUS:OK');
  assert.equal(r.exitCode, undefined);
  assert.deepEqual(r.warns, []);
});

test('e-mail pedido que não saiu por falha no envio: STATUS:FAIL e saída 1', () => {
  const r = run({ requested: ['daily'], notify: { daily: 'email' } });
  assert.equal(r.outs[0], 'STATUS:FAIL:email-nao-enviado');
  assert.equal(r.exitCode, 1);
  assert.match(r.warns.join('\n'), /daily \(falha no envio/);
});

test('sem SMTP, o e-mail pedido falha e o aviso diz por quê', () => {
  const r = run({ requested: ['morning'], smtpHost: '', notify: { morning: 'email' } });
  assert.equal(r.exitCode, 1);
  assert.match(r.warns.join('\n'), /morning \(SMTP não configurado\)/);
});

test('canal desligado: o e-mail pedido falha nomeando a chave de notify', () => {
  const r = run({ requested: ['weekly'], notify: { weekly: 'off' } });
  assert.equal(r.exitCode, 1);
  assert.match(r.warns.join('\n'), /weekly \(notify\.weekly não inclui e-mail\)/);
});

test('dois pedidos, um saiu: só o que faltou é nomeado', () => {
  const r = run({ requested: ['monthly', 'budget'], sent: ['monthly'],
    notify: { monthly: 'email', budget: 'email' } });
  assert.equal(r.exitCode, 1);
  const aviso = r.warns.join('\n');
  assert.match(aviso, /budget/);
  assert.doesNotMatch(aviso, /monthly/);
});

test('dry-run não envia por definição: não é falha', () => {
  const r = run({ requested: ['daily'], dryRun: true, notify: { daily: 'email' } });
  assert.equal(r.outs[0], 'STATUS:OK');
  assert.equal(r.exitCode, undefined);
});

test('sync sem pedido explícito (inclusive o --force completo) não cobra e-mail', () => {
  const r = run({ requested: [], notify: { daily: 'off' } });
  assert.equal(r.outs[0], 'STATUS:OK');
  assert.equal(r.exitCode, undefined);
});

test('linha OVERDRAFT: só para conta com saldo negativo hoje', () => {
  const r = run({ overdraftAccounts: [
    { name: 'Positiva', balance: 100000, pct: 0, limit: 1000000 },
    { name: 'Zerada', balance: 0, pct: 0, limit: 1000000 },
    { name: 'Negativa', balance: -50000, pct: null, limit: null },
  ] });
  const lines = r.outs.filter(line => line.startsWith('OVERDRAFT:'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^OVERDRAFT:Negativa:/);
});
