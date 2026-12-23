'use strict';
// @ts-check
// Regressão: o trace da importação precisa carregar o favorecido real do
// lançamento. No banco do Actual a FK do favorecido fica em
// `transactions.description`; ler `transactions.payee` (coluna inexistente)
// gravava `payeeId: null` em silêncio.
require('./_setup');

const fs     = require('fs');
const os     = require('os');
const path   = require('path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { _dateStrToInt } = require('../actual/db.js');
const dates = require('../lib/dates.js');
const { openDatabase } = require('../lib/db.js');
const { criarTraceAutomacao, registrarAutomacoesDaImportacao } =
  require('../actual/automacao-trace.js');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-trace-payee-'));
const dbPath  = path.join(tmpRoot, 'db.sqlite');
process.env.AB_DATA_DIR = path.join(tmpRoot, 'actual-budget');
fs.mkdirSync(process.env.AB_DATA_DIR, { recursive: true });
process.env.AB_BUDGET_ID = 'budget-trace-payee-test';

const sdkPath    = require.resolve('../actual/sdk.js');
const dbModPath  = require.resolve('../actual/db.js');
const configPath = require.resolve('../config/config.js');
const apiPath    = require.resolve('@actual-app/api');

const PAYEE_ID = 'pay-padaria';

const mockApi = {
  init: async () => {},
  getBudgets: async () => [{ id: 'local-id', groupId: 'test-budget-id', name: 'B', state: 'local' }],
  downloadBudget: async () => {},
  shutdown: async () => {},
  // O sync real insere o lançamento importado; o diff do trace é lido depois,
  // do mesmo SQLite.
  runBankSync: async () => {
    const db = new Database(dbPath);
    try {
      db.prepare(`INSERT INTO transactions
        (id, acct, amount, date, description, notes, imported_description, cleared, tombstone)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`).run(
        'tx-padaria', 'a1', -1500, _dateStrToInt(dates.isoDate()),
        PAYEE_ID, 'PADARIA', 'PADARIA LTDA', 1);
    } finally { db.close(); }
  },
};

delete require.cache[configPath];
delete require.cache[dbModPath];
delete require.cache[sdkPath];
require.cache[apiPath] = /** @type {any} */ ({ exports: mockApi });

const config = require('../config/config.js');
config.actualBudget.directDbPath = dbPath;
config.actualBudget.accounts = [{ id: 'a1', name: 'Banco Aurora' }];
const sdk = /** @type {any} */ (require('../actual/sdk.js'));
sdk.configure({ dryRun: false });

function prepararBancoReal() {
  const db = new Database(dbPath);
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  db.prepare('INSERT INTO accounts (id, name, account_sync_source) VALUES (?, ?, ?)')
    .run('a1', 'Banco Aurora', '');
  db.prepare('INSERT INTO payees (id, name) VALUES (?, ?)').run(PAYEE_ID, 'Padaria Estrela');
  db.close();
}

test('lançamento importado com favorecido chega ao trace com payeeId preenchido', async () => {
  prepararBancoReal();
  const { newTransactions } = await sdk.runBankSync();
  assert.equal(newTransactions.length, 1);
  assert.equal(newTransactions[0].id, 'tx-padaria');
  assert.equal(newTransactions[0].payeeId, PAYEE_ID,
    'o trace lê a FK do favorecido de transactions.description');

  const traceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-trace-automacao-'));
  const traceDb = openDatabase(path.join(traceDir, 'actualplus.sqlite'));
  try {
    const trace = criarTraceAutomacao({ db: traceDb, orcamento: 'orcamento-teste', gatilho: 'tick' });
    registrarAutomacoesDaImportacao(trace, newTransactions, { versaoPipeline: '1.0.0' });
    trace.encerrarTodos();
    const [execucao] = trace.consultar({ lancamentoId: 'tx-padaria' }).execucoes;
    assert.equal(execucao.finalState.payeeId, PAYEE_ID,
      'o estado final do trace preserva o favorecido importado');
  } finally {
    traceDb.close();
    fs.rmSync(traceDir, { recursive: true, force: true });
  }
});
