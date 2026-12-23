'use strict';
// @ts-check
// Processo filho do app: grava os depósitos do holerite (`actual/holerite-depositos.js`) nas contas
// off-budget. Entrada: JSON {items: [{accountId, date, amount, notes, txImportedId}]} na entrada padrão;
// saída: uma linha JSON ({ok, written} ou {ok: false, message}). Mesmo isolamento do worker do extrato
// da dívida: `AB_DATA_DIR` próprio (pasta temporária do daemon), porque o SDK apaga a pasta de dados
// ao detectar dessincronia. Reconfere no servidor a marca de cada lançamento antes de gravar.

const fs = require('node:fs');
const config = require('../config/config.js');
const { loadActualAPI, shutdown } = require('./sdk.js');
const { assertOwnDataDir } = require('./divida-extrato.js');

async function main() {
  const { items } = JSON.parse(fs.readFileSync(0, 'utf8'));
  assertOwnDataDir(config);
  const api = await loadActualAPI();
  let written = 0;
  /** @type {any} */ let failure;
  try {
    /** @type {Map<string, any[]>} */ const byAccount = new Map();
    for (const item of items) byAccount.set(item.accountId, [...(byAccount.get(item.accountId) ?? []), item]);
    for (const [accountId, list] of byAccount) {
      const known = new Set((await api.getTransactions(accountId, '1900-01-01', '9999-12-31')).map((/** @type {any} */ t) => t.imported_id));
      const fresh = list.filter(i => !known.has(i.txImportedId));
      if (!fresh.length) continue;
      await api.addTransactions(accountId, fresh.map(i => ({ date: i.date, amount: i.amount, notes: i.notes, imported_id: i.txImportedId, cleared: true })));
      written += fresh.length;
    }
    if (written) await api.sync();
  } catch (e) { failure = e; }
  try { await shutdown(); } catch (e) { failure ??= e; }
  if (failure) { if (written) failure.written = true; throw failure; }
  return { ok: true, written };
}

main().then(result => {
  process.stdout.write(`${JSON.stringify(result)}\n`);
}, error => {
  process.stdout.write(`${JSON.stringify({ ok: false, message: String(error.message), ...(error.written ? { written: true } : {}) })}\n`);
  process.exitCode = 1;
});
