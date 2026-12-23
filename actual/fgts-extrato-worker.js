'use strict';
// @ts-check
// Processo filho do app: aplica UM extrato do FGTS já pré-visualizado (`actual/fgts-extrato.js`).
// Entrada: JSON {contaId, doc, today, abertura, saldoApp, transfers} na entrada padrão;
// saída: uma linha JSON ({ok, summary, ledgerAfter, written} ou {ok:false, code, message, written}).
//
// Roda em processo separado, com `AB_DATA_DIR` próprio (pasta temporária que o daemon cria e
// apaga), porque o SDK apaga a pasta de dados ao detectar dessincronia. `assertOwnDataDir` recusa
// a pasta do daemon. O plano é refeito com o razão do SDK, nunca com o que o navegador viu.

const fs = require('node:fs');
const config = require('../config/config.js');
const { loadActualAPI, shutdown } = require('./sdk.js');
const { debtContractsStore } = require('./contratos-divida.js');
const core = require('./fgts-extrato.js');
const { assertOwnDataDir } = require('./divida-extrato.js');

/** @param {any[]} rows */
const sum = rows => rows.reduce((s, r) => s + r.amount, 0);

async function main() {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const { contaId, doc, today, abertura = null, saldoApp = null, transfers = {}, revision, recordedEmission } = input;
  core.checkStatement(doc);
  assertOwnDataDir(config);
  const api = await loadActualAPI();
  let written = 0;
  /** @type {any} */ let result = null;
  /** @type {any} */ let failure;
  try {
    const ledger = await core.ledgerFromSdk(api, contaId);
    const plan = core.planStatement({
      doc, contaId, ledger, today, openingDate: abertura, appBalance: saldoApp,
      contas: config.actualBudget.contas || [], contracts: debtContractsStore.read(), transfers, recordedEmission,
    });
    // O extrato é a autoridade do saldo: com o razão já divergente e sem o saldo do app para
    // o ajuste explícito, gravar registraria a emissão conciliada com o saldo errado.
    if (revision !== core.previewRevision(ledger, plan)) {
      throw Object.assign(new Error('O razão ou o plano mudou desde a prévia'), { code: 'previewChanged' });
    }
    core.assertReconciled(plan);
    written = await core.applyPlan({ plan, api });
    if (written) await api.sync();
    const after = sum(await core.ledgerFromSdk(api, contaId));
    if (after !== plan.balances.projected) {
      const error = new core.FgtsStatementError('ledgerMismatch',
        `saldo da conta ficou em ${after}, esperado ${plan.balances.projected} — o extrato NÃO foi conciliado`);
      /** @type {any} */ (error).written = written > 0;
      throw error;
    }
    result = { ok: true, summary: { ...plan.summary, written }, ledgerAfter: after, written };
  } catch (e) { failure = e; }
  try { await shutdown(); } catch (e) {
    failure ??= e;
    if (written) failure.written = true;
  }
  if (failure) throw failure;
  return result;
}

main().then(result => {
  process.stdout.write(`${JSON.stringify(result)}\n`);
}, error => {
  process.stdout.write(`${JSON.stringify({ ok: false, code: error.code ?? 'failed', message: String(error.message),
    ...(error.written ? { written: true } : {}) })}\n`);
  process.exitCode = 1;
});
