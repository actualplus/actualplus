'use strict';
// Instalação sintética completa (a mesma das capturas) para as travas que varrem todas as rotas.
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { writeParameters } = require('./_setup');

/** @returns {string} caminho do SQLite do orçamento sintético */
function semear() {
  const budgetDb = path.join(process.env.ACTUALPLUS_CACHE_DIR, 'actual-budget', 'sintetico', 'db.sqlite');
  process.env.AB_DIRECT_DB_PATH = budgetDb;
  const { ACCOUNTS, PILLARS } = require('../tools/screenshots/demo/catalog.js');
  const { INVESTMENT_ITEMS } = require('../tools/screenshots/demo/stores.js');
  writeParameters({
    contas: ACCOUNTS.map(([id, rotulo, , papel]) => ({ id, rotulo, papel,
      investimentoItemIds: INVESTMENT_ITEMS.filter(item => item.account === id).map(item => item.id) })),
    categorias: { investimento: 'Investimentos', reserva: 'Economias', fixos: PILLARS.fixos,
      gastoLivre: PILLARS.gastoLivre, receitaRecorrente: ['💼 Salário'], transferencia: ['xfer'],
      envelopeDiario: [], dividas: ['💳 Crédito pessoal'] },
  });
  const { buildLedger, balanceAt } = require('../tools/screenshots/demo/ledger.js');
  const entries = buildLedger();
  fs.mkdirSync(path.dirname(budgetDb), { recursive: true });
  require('../tools/screenshots/demo/seed.js').seedDatabase(budgetDb, entries);
  const budget = new Database(budgetDb);
  budget.pragma('journal_mode = WAL');
  budget.close();
  require('../tools/screenshots/demo/stores.js').seedStores(entries);
  const { payslipDocument } = require('../tools/screenshots/demo/payroll.js');
  require('../actual/holerite.js').payslipStore.write(payslipDocument(iso => balanceAt(entries, 'fgts', iso)));
  return budgetDb;
}

module.exports = { semear };
