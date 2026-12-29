'use strict';
// @ts-check
// Processo filho do app: aplica UM extrato já pré-visualizado (`actual/divida-extrato.js`) ou
// divide pagamentos já feitos pelo extrato registrado (`actual/parcela-divida.js`).
// Entrada: JSON na entrada padrão, {contaId, incoming} ou {contaId, retro: {confirm}} (`null`
// só lista); saída: uma linha JSON ({ok, summary, ledgerAfter}, {ok, splits, warnings} ou
// {ok: false, code, message}).
//
// Roda em processo separado, com `AB_DATA_DIR` próprio (pasta temporária que o daemon cria
// e apaga), porque o SDK apaga a pasta de dados ao detectar dessincronia: o SDK do daemon
// e a pasta dele ficam fora do alcance. `assertOwnDataDir` recusa a pasta do daemon.

const fs = require('node:fs');
const config = require('../config/config.js');
const { loadActualAPI, shutdown } = require('./sdk.js');
const core = require('./divida-extrato.js');

/** @param {string} contaId @param {{confirm: any[]|null}} retro */
async function splitPaid(contaId, { confirm }) {
  const { runRetroactiveSplitsWithStores } = require('./parcela-divida.js');
  const api = await loadActualAPI();
  try {
    const { splits, warnings } = await runRetroactiveSplitsWithStores({ accountId: contaId, confirm: confirm ?? undefined, api });
    await shutdown();
    return { ok: true, splits, warnings };
  } catch (e) {
    // Com confirmação, a falha pode vir depois de um lote gravado: o app relê o orçamento.
    if (confirm) /** @type {any} */ (e).written = true;
    await shutdown().catch(() => {});
    throw e;
  }
}

async function main() {
  const { contaId, incoming, retro } = JSON.parse(fs.readFileSync(0, 'utf8'));
  core.assertOwnDataDir(config);
  if (retro) return splitPaid(contaId, retro);
  core.mergeWithStored({ contaId, incoming }); // recusa o que não fecha antes de abrir o SDK
  const api = await loadActualAPI();
  /** @type {any} */
  let applied;
  /** @type {any} */
  let failure;
  try { applied = await core.applyStatement({ contaId, incoming, api }); } catch (e) { failure = e; }
  try { await shutdown(); } catch (e) {
    failure ??= e;
    if (applied?.plan.action === 'post') failure.written = true; // lançou e o encerramento falhou
  }
  if (failure) throw failure;
  return { ok: true, summary: core.summarizePlan(applied.merged, applied.plan, applied.discarded), ledgerAfter: applied.ledgerAfter };
}

main().then(result => {
  process.stdout.write(`${JSON.stringify(result)}\n`);
}, error => {
  process.stdout.write(`${JSON.stringify({ ok: false, code: error.code ?? 'failed', message: String(error.message), ...(error.written ? { written: true } : {}) })}\n`);
  process.exitCode = 1;
});
