#!/usr/bin/env node
'use strict';
// @ts-check
/**
 * divida-extrato.js — registra o extrato de uma dívida e põe o razão no saldo dele.
 *
 * Este é um dos DOIS caminhos de entrada da lógica de `actual/divida-extrato.js`:
 *
 *   - SCRIPT (este arquivo): o agente transcreve o PDF do banco para o JSON de
 *     `actual/contratos-divida.js` (exemplos reais em `tests/fixtures/contratos/`) e
 *     roda o script no servidor.
 *   - APP: no cartão da dívida, o usuário envia o PDF, o LLM configurado extrai o JSON e
 *     o app pré-visualiza e aplica com a confirmação (`daemon/divida-extrato.js`). O
 *     `--anterior` existe só aqui.
 *
 * Os dois passam pelo mesmo portão (`validateContract`/`validateAccountRecord`). O script:
 *
 *   1. valida o JSON e funde com o contrato já registrado (campo a campo, `null`
 *      não apaga);
 *   2. calcula o lançamento que leva o razão ao saldo após a última prestação paga;
 *   3. com --apply: grava o lançamento pelo SDK, sincroniza, confere o saldo e só
 *      então grava o contrato no banco do Actual+.
 *
 * `--anterior` registra o extrato de um contrato ENCERRADO da mesma conta (renovação):
 * entra em `anteriores` pelo número, e o razão não muda — ele segue o contrato atual.
 *
 * Roda NO SERVIDOR (o store é lido pelo daemon de lá, e o SDK só alcança o Actual de
 * lá). O dry-run lê o SQLite do daemon, que pode estar alguns minutos atrás; o
 * --apply relê tudo pelo SDK antes de gravar.
 *
 * **--apply nunca usa a pasta de dados do daemon.** O SDK apaga a pasta de dados
 * quando detecta dessincronia (`clearBudgetCache`). Sem `AB_DATA_DIR`, o script cria
 * uma pasta temporária e a apaga no fim; com `AB_DATA_DIR`, recusa a pasta do daemon e
 * deixa a pasta informada onde está. (O app aplica num processo filho com pasta própria.)
 *
 * `--json=-` lê o extrato da entrada padrão, o que dispensa copiar o arquivo:
 *   ssh <servidor> 'cd <pasta da instalação> && node scripts/divida-extrato.js \
 *     --conta="Empréstimo B" --json=-' < credora.json
 *   ssh <servidor> 'cd <pasta da instalação> && node scripts/divida-extrato.js \
 *     --conta="Empréstimo B" --json=- --apply' < credora.json
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APPLY = process.argv.includes('--apply');
const PREVIOUS = process.argv.includes('--anterior');

// Antes do require da config: ela lê AB_DATA_DIR no load, e o .env só preenche chave ausente.
const ownDataDir = APPLY && !process.env.AB_DATA_DIR
  ? fs.mkdtempSync(path.join(os.tmpdir(), 'divida-extrato-'))
  : null;
if (ownDataDir) process.env.AB_DATA_DIR = ownDataDir;

const config = require('../config/config.js');
const { loadActualAPI, shutdown } = require('../actual/sdk.js');
const { formatAmount } = require('../lib/utils.js');
const { debtContractsStore } = require('../actual/contratos-divida.js');
const core = require('../actual/divida-extrato.js');

/** @param {string} name @returns {string|undefined} */
function arg(name) {
  const hit = process.argv.slice(2).find(a => a.startsWith(`--${name}=`));
  return hit === undefined ? undefined : hit.slice(name.length + 3);
}

/** @param {string} rotulo */
function resolveConta(rotulo) {
  const conta = (config.actualBudget.contas || []).find(c => c.rotulo === rotulo);
  if (!conta) throw new Error(`"${rotulo}" não está em contas[] da configuração`);
  if (conta.papel !== 'emprestimo') throw new Error(`"${rotulo}" tem papel "${conta.papel}", não "emprestimo"`);
  return conta;
}

/** @param {string} file */
function readStatement(file) {
  const source = file === '-' ? 'a entrada padrão' : file;
  let doc;
  try { doc = JSON.parse(fs.readFileSync(file === '-' ? 0 : file, 'utf8')); }
  catch (e) { throw new Error(`não consegui ler ${source}: ${/** @type {Error} */ (e).message}`); }
  return core.checkStatement(doc, PREVIOUS);
}

/** @param {string[]} lines */
function print(lines) { for (const line of lines) console.log(line); }

/** Contrato encerrado: só o registro muda; o razão segue o contrato atual.
 * @param {any} conta @param {any} incoming */
function registerPrevious(conta, incoming) {
  const { merged } = core.previewStatement({ contaId: conta.id, incoming, previous: true, readLedger: () => ({ ledgerAtDate: 0, entriesAfter: 0 }) });
  print(core.previousStatementLines(conta, merged, incoming, APPLY));
  if (!APPLY) { console.log('\n  Acrescente --apply para gravar.\n'); return; }
  debtContractsStore.upsertPrevious(conta.id, incoming);
  console.log('\n  ✅ contrato anterior gravado no banco do Actual+\n');
}

/** @param {any} conta @param {any} incoming */
async function apply(conta, incoming) {
  core.assertOwnDataDir(config);
  core.mergeWithStored({ contaId: conta.id, incoming }); // recusa o que não fecha antes de abrir o SDK
  const api = await loadActualAPI();
  const { ledgerAfter } = await core.applyStatement({
    contaId: conta.id, incoming, api,
    onPlan: (merged, plan, discarded) => print(core.planLines(conta, merged, plan,
      { apply: true, source: 'SDK', discarded })),
  });
  if (ledgerAfter !== null) console.log(`\n  ✅ lançado e sincronizado; razão em ${formatAmount(ledgerAfter)}`);
  console.log('  ✅ contrato gravado no banco do Actual+\n');
}

async function main() {
  const rotulo = arg('conta');
  const file = arg('json');
  if (!rotulo || !file) throw new Error('uso: --conta="<rótulo>" --json=<arquivo> [--anterior] [--apply]');
  const incoming = readStatement(file);
  const conta = resolveConta(rotulo);
  if (PREVIOUS) { registerPrevious(conta, incoming); return; }
  if (APPLY) {
    try { await apply(conta, incoming); } finally { await shutdown(); }
    return;
  }
  const { merged, plan, discarded } = core.previewStatement({
    contaId: conta.id, incoming, readLedger: date => core.ledgerFromSqlite(conta.id, date),
  });
  print(core.planLines(conta, merged, plan, { apply: false, source: 'SQLite do daemon', discarded }));
  if (plan.action === 'blocked') console.log(`\n  ⚠️  o razão tem lançamento depois de ${plan.date}; --apply vai recusar`);
  console.log('\n  Acrescente --apply (com AB_DATA_DIR próprio) para gravar.\n');
}

main().catch(e => {
  console.error(`\n  ❌ ${e.message}\n`);
  process.exitCode = 1;
}).finally(() => {
  if (ownDataDir) fs.rmSync(ownDataDir, { recursive: true, force: true });
});
