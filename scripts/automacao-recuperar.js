#!/usr/bin/env node
'use strict';
// @ts-check
/**
 * automacao-recuperar.js — recupera uma aplicação presa em `rollback_failed`.
 *
 * O caso real: uma aplicação de favorecidos vinculou transferências pelo SDK e
 * o rollback restaurou as originais, mas as contrapartidas criadas pelo SDK
 * ficaram no orçamento, bloqueando toda aplicação seguinte. A simulação (padrão)
 * só lê; `--aplicar` faz backup novo verificado, desfaz o vínculo, remove apenas
 * as contrapartidas comprovadas e chama a re-verificação existente.
 *
 * Uso:
 *   npm run automacao:recuperar -- --aplicacao <id>
 *   npm run automacao:recuperar -- --aplicacao <id> --aplicar
 */

const { createProposalStore } = require('../actual/import-rules');
const sdk = require('../actual');
const { recoverFailedRollback } = require('../actual/import-rules/recovery.js');
const { formatAmount } = require('../lib/utils.js');

function parseArgs(argv) {
  const result = { applicationId: null, apply: false, help: false };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === '--aplicar') result.apply = true;
    else if (argument === '--help' || argument === '-h') result.help = true;
    else if (argument === '--aplicacao') result.applicationId = argv[++index] || null;
    else if (argument.startsWith('--aplicacao=')) result.applicationId = argument.slice('--aplicacao='.length);
    else throw new Error(`Argumento desconhecido: ${argument}`);
  }
  return result;
}

function usage() {
  console.log('Uso: npm run automacao:recuperar -- --aplicacao <id> [--aplicar]');
  console.log('Sem --aplicar, apenas simula e lista as contrapartidas.');
}

function isoDate(value) {
  const text = String(value);
  return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
}

function printReport(result) {
  console.log(`Aplicação ${result.source.id} está em rollback_failed.`);
  console.log(`Contrapartidas comprovadas: ${result.counterparts.length}`);
  for (const item of result.counterparts) {
    console.log(`- ${item.id} | ${isoDate(item.date)} | ${formatAmount(item.amount)}`
      + ` | ${item.account} | par ${item.pair}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { usage(); return 0; }
  if (!args.applicationId) {
    usage();
    return 2;
  }
  const store = createProposalStore();
  try {
    const result = await recoverFailedRollback({
      applicationId: args.applicationId, store, sdk, apply: args.apply,
    });
    printReport(result);
    if (!result.applied) {
      console.log('Simulação: nenhuma escrita. Use --aplicar para executar.');
    } else {
      console.log(`Recuperação concluída: ${result.deleted.length} contrapartida(s) removida(s);`
        + ` status ${result.application.status}.`);
      if (result.resolvedRollbacks.length) {
        console.log(`Auditoria de rollback liberada: ${result.resolvedRollbacks.join(', ')}.`);
      }
    }
    return 0;
  } finally {
    try { await sdk.shutdown(); } catch { /* o processo termina em seguida */ }
    store.close();
  }
}

main().then(code => {
  process.exitCode = code;
}).catch(error => {
  console.error(`Recusa: ${error?.code || 'RECOVERY_FAILED'} — ${error?.message || error}`);
  process.exitCode = 1;
});
