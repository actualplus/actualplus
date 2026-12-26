'use strict';
// MCP: consultas de Contas não podem iniciar/migrar o banco local nem importar o JSON
// legado. O caminho padrão (`defaultSources`) passa pelas fontes das telas — saldo,
// patrimônio e dívida — e a primeira leitura de bills/loans importava o legado dentro de
// uma transação de escrita, criando `actualplus.sqlite` no meio de uma consulta.
require('./_setup');

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { writeParameters } = require('./_setup');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-contas-readonly-'));
const cacheDir = tmp;
const budgetDir = path.join(tmp, 'budget');
const budgetDb = path.join(budgetDir, 'db.sqlite');
const auxDb = path.join(cacheDir, 'actualplus.sqlite');
const billsFile = path.join(cacheDir, 'bills.json');
const legacyBills = JSON.stringify({
  schemaVersion: 1,
  accounts: {
    card1: {
      bills: [{
        id: 'b1', dueDate: '2026-12-20', closingDate: '2026-12-10', totalAmount: 100000,
        minimumPaymentAmount: 10000, totalInstallments: null, payments: [], paidAmount: 0, remainingAmount: 100000,
      }],
      lastAttemptAt: '2026-12-01T00:00:00Z', lastAttemptState: 'success',
    },
  },
}, null, 2);

/** Orçamento sintético: uma conta-cartão com um lançamento no mês corrente. */
function createBudgetDb() {
  fs.mkdirSync(budgetDir, { recursive: true });
  const db = new Database(budgetDb);
  db.exec(`
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0,
      is_income INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0);
    CREATE TABLE transactions (id TEXT, amount INTEGER, date INTEGER, category TEXT,
      tombstone INTEGER DEFAULT 0, isParent INTEGER, transferred_id TEXT, acct TEXT,
      description TEXT, imported_description TEXT, notes TEXT, sort_order INTEGER DEFAULT 0,
      raw_synced_data TEXT, isChild INTEGER, financial_id TEXT);
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0,
      closed INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0, account_sync_source TEXT, account_id TEXT);
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0);
    CREATE TABLE payees (id TEXT, name TEXT, tombstone INTEGER DEFAULT 0, transfer_acct TEXT);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE preferences (id TEXT, value TEXT);
    CREATE VIEW v_transactions AS
      SELECT id, amount, date, category, tombstone, isParent AS is_parent,
             transferred_id AS transfer_id, acct AS account, sort_order, notes,
             description AS payee, imported_description AS imported_payee
      FROM transactions;
  `);
  const date = new Date().getFullYear() * 10000 + (new Date().getMonth() + 1) * 100
    + Math.min(new Date().getDate(), 28);
  db.prepare('INSERT INTO accounts VALUES (?,?,?,?,?,?,?,?)')
    .run('card1', 'Cartão Aurora', 0, 0, 0, 0, null, null);
  db.prepare('INSERT INTO transactions (id, amount, date, acct) VALUES (?,?,?,?)')
    .run('t1', -50000, date, 'card1');
  db.close();
}

createBudgetDb();
process.env.ACTUALPLUS_CACHE_DIR = cacheDir;
process.env.AB_DIRECT_DB_PATH = budgetDb;
writeParameters({ contas: [{ id: 'card1', rotulo: 'Cartão Aurora', papel: 'cartao' }] });

const { runTool } = require('../daemon/mcp-tool-calls.js');
const { defaultSources } = require('../daemon/mcp-tool-calls.js');
const { closeDb, runReadOnlyDomain } = require('../lib/db.js');
require('../daemon/pagedata.js');

function resetAux() {
  closeDb();
  for (const file of [auxDb, `${auxDb}-wal`, `${auxDb}-shm`]) {
    try { fs.unlinkSync(file); } catch { /* não existia */ }
  }
  try { fs.unlinkSync(billsFile); } catch { /* não existia */ }
}

/** Registra as escritas de fs durante `fn`; diretório já existente não é dado de domínio. */
async function withWriteSpy(fn) {
  const writes = [];
  const names = ['writeFileSync', 'appendFileSync', 'renameSync', 'unlinkSync', 'chmodSync', 'copyFileSync', 'mkdirSync'];
  const originals = Object.fromEntries(names.map(name => [name, fs[name]]));
  for (const name of names) {
    fs[name] = (target, ...rest) => {
      if (!(name === 'mkdirSync' && fs.existsSync(target))) writes.push({ op: name, target: String(target) });
      return originals[name](target, ...rest);
    };
  }
  try { return { result: await fn(), writes }; } finally {
    for (const name of names) fs[name] = originals[name];
  }
}

test('sem banco auxiliar e sem legado: Contas responde e não cria actualplus.sqlite', async () => {
  resetAux();
  const sources = defaultSources();
  const { result, writes } = await withWriteSpy(() => runTool(sources, 'listar_contas', {}));
  assert.equal(result.balancesAvailable, true);
  assert.equal(result.rows.find(row => row.id === 'card1').balance, -500);
  assert.deepEqual(writes, []);
  assert.equal(fs.existsSync(auxDb), false, 'consulta não pode criar o banco local');
  assert.equal(fs.existsSync(`${auxDb}-wal`), false);
  assert.equal(fs.existsSync(`${auxDb}-shm`), false);

  const patrimonio = await runTool(sources, 'patrimonio', {});
  assert.equal(patrimonio.balancesAvailable, true);
  const dividas = await runTool(sources, 'dividas', {});
  const card = dividas.rows.find(row => row.accountId === 'card1');
  assert.equal(card.closedBill, null, 'sem fatura lida, o contrato é indisponível, não zero');
  assert.equal(card.openBill, null, 'sem estimativa de fatura, também não vira zero');
  assert.equal(fs.existsSync(auxDb), false);
});

test('JSON legado existe sem banco auxiliar: lê a fatura sem importar nem criar nada', async () => {
  resetAux();
  fs.writeFileSync(billsFile, legacyBills, { mode: 0o600 });
  const sources = defaultSources();
  const { result, writes } = await withWriteSpy(() => runTool(sources, 'dividas', {}));
  const card = result.rows.find(row => row.accountId === 'card1');
  assert.deepEqual(card.closedBill, { total: 1000, paid: 0, remaining: 1000,
    dueDate: '2026-12-20', closingDate: '2026-12-10', minimumPayment: 100 });
  assert.deepEqual(writes, []);
  assert.equal(fs.existsSync(auxDb), false, 'legado não pode ser importado numa consulta');
  assert.equal(fs.readFileSync(billsFile, 'utf8'), legacyBills, 'JSON legado fica intacto');
});

test('banco auxiliar já migrado: consulta lê a linha gravada e não importa o legado', async () => {
  resetAux();
  fs.writeFileSync(billsFile, legacyBills, { mode: 0o600 });
  const { openDatabase } = require('../lib/db.js');
  const created = openDatabase(auxDb);
  const stored = JSON.parse(legacyBills);
  stored.accounts.card1.bills[0].totalAmount = 200000;
  stored.accounts.card1.bills[0].remainingAmount = 200000;
  created.prepare(`INSERT INTO documentos(nome, versao, conteudo, atualizado_em)
    VALUES ('bills', 1, ?, '2026-12-01T00:00:00Z')`).run(JSON.stringify(stored));
  created.close();
  const before = fs.readFileSync(auxDb);
  const sources = defaultSources();
  const { result, writes } = await withWriteSpy(async () => {
    const contas = await runTool(sources, 'listar_contas', {});
    const dividas = await runTool(sources, 'dividas', {});
    return { contas, dividas };
  });
  assert.equal(result.contas.rows.find(row => row.id === 'card1').balance, -500);
  assert.equal(result.dividas.rows.find(row => row.accountId === 'card1').closedBill.total, 2000,
    'a linha do banco prevalece sobre o JSON legado');
  assert.deepEqual(writes, []);
  const db = new Database(auxDb, { readonly: true });
  try {
    assert.deepEqual(db.prepare('SELECT nome FROM documentos').all(), [{ nome: 'bills' }], 'nada importado na consulta');
    assert.ok(db.prepare('SELECT versao FROM schema_migrations').all().some(row => row.versao === 1));
  } finally { db.close(); }
  assert.deepEqual(fs.readFileSync(auxDb), before, 'arquivo do banco não muda na consulta');
  assert.equal(fs.readFileSync(billsFile, 'utf8'), legacyBills);
});

test('escrita em store de domínio é bloqueada dentro do escopo somente leitura', () => {
  resetAux();
  const { createDocumentStore } = require('../lib/document-store.js');
  const store = createDocumentStore({ nome: 'teste', versao: 1, padrao: () => ({ itens: [] }) });
  assert.throws(() => runReadOnlyDomain(() => store.gravar({ itens: ['x'] })), /somente leitura/);
  assert.throws(() => runReadOnlyDomain(() => store.atualizar(doc => doc)), /somente leitura/);
  assert.equal(fs.existsSync(auxDb), false, 'tentativa bloqueada não cria o banco');
});

test('fontes MCP não expõem credenciais nem operações mutáveis', () => {
  const sources = defaultSources();
  for (const key of ['toolLoop', 'classify', 'narrate', 'file', 'provider', 'configured', 'supportsTools']) {
    assert.equal(key in sources, false, `${key} não pertence às dependências MCP`);
  }
  for (const key of ['transactions', 'accounts', 'accountBalances', 'contas', 'debts', 'ptax']) {
    assert.equal(typeof sources[key], 'function', `fonte de leitura ausente: ${key}`);
  }
});

test('as ferramentas seguem respondendo sob o escopo somente leitura', async () => {
  const { TOOLS, ARGS_DE_TESTE } = require('../daemon/mcp-tools.js');
  const { fakeSources } = require('./_mcp-fixture.js');
  const sources = fakeSources();
  /** @type {Record<string, any>} */
  const results = {};
  for (const tool of TOOLS) {
    const args = ARGS_DE_TESTE[tool.name] ?? {};
    const input = tool.name === 'lancamento_origem' ? { id: 't1' } : (typeof args === 'function' ? args(results) : args);
    const result = await runTool(sources, tool.name, input);
    assert.equal(result.currency, 'BRL', tool.name);
    for (const key of tool.outputSchema.required) assert.ok(key in result, `${tool.name}: falta ${key}`);
    results[tool.name] = result;
  }
});

after(() => {
  closeDb();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('independencia_financeira não grava no banco do orçamento nem cria o banco local', async () => {
  resetAux();
  const antes = fs.readFileSync(budgetDb);
  const { result, writes } = await withWriteSpy(() => runTool(defaultSources(), 'independencia_financeira',
    { taxaRetirada: 0.04, retornoReal: 0.05, incluirContas: ['card1'] }));
  assert.equal(result.metodologia, 'independencia-financeira/1');
  assert.deepEqual(writes, []);
  assert.equal(fs.existsSync(auxDb), false);
  assert.ok(antes.equals(fs.readFileSync(budgetDb)));
});
