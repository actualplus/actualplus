'use strict';
// Processo filho de `mcp-fontes-somente-leitura.test.js`: semeia um diretório sintético, instala
// espiões de escrita, rede, processo, SDK e IA e roda todas as ferramentas pelo caminho padrão
// (`defaultSources`). Imprime um JSON com o que foi observado.
//
// Processo próprio porque o cenário é um cold start: cache de módulos, conexões e relógio zerados.

require('./_setup');

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { writeParameters } = require('./_setup');

const scenario = process.argv[2];
const root = process.env.ACTUALPLUS_CACHE_DIR;
// Layout padrão do SDK (`<cache>/actual-budget/<orçamento>/db.sqlite`), sem caminho direto.
const budgetDb = path.join(root, 'actual-budget', 'sintetico', 'db.sqlite');
// `inicializado` usa o caminho direto, que lê do SQLite o que sem ele pede o SDK aberto.
if (scenario === 'inicializado' || scenario === 'falhas') process.env.AB_DIRECT_DB_PATH = budgetDb;

// Relógio das capturas: o livro sintético e os `argsDeTeste` são de junho de 2026.
const RealDate = Date;
const NOW = new RealDate('2026-06-12T14:00:00').getTime();
class FixedDate extends RealDate {
  /** @param {any[]} args */
  constructor(...args) {
    if (args.length) super(.../** @type {[any]} */ (args));
    else super(NOW);
  }
  static now() { return NOW; }
}
global.Date = /** @type {DateConstructor} */ (/** @type {unknown} */ (FixedDate));

const { ACCOUNTS, PILLARS } = require('../tools/screenshots/demo/catalog.js');
const { INVESTMENT_ITEMS } = require('../tools/screenshots/demo/stores.js');

writeParameters({
  // Credenciais sintéticas: sem elas uma ida à Pluggy morreria antes da rede e passaria despercebida.
  pluggy: { clientId: 'id-sintetico', clientSecret: 'segredo-sintetico', itemIds: [] },
  contas: ACCOUNTS.map(([id, rotulo, , papel]) => ({ id, rotulo, papel,
    investimentoItemIds: INVESTMENT_ITEMS.filter(item => item.account === id).map(item => item.id) })),
  categorias: { investimento: 'Investimentos', reserva: 'Economias', fixos: PILLARS.fixos, gastoLivre: PILLARS.gastoLivre,
    receitaRecorrente: ['💼 Salário'], transferencia: ['xfer'], envelopeDiario: [], dividas: ['💳 Crédito pessoal'] },
});

/** Pagamento de fatura sem vínculo em contas da Pluggy: é o caminho que consultaria a API deles. */
function seedPendingTransfer(db) {
  const debit = { operationType: 'OPERACAO_CREDITO', type: 'DEBIT', description: 'Pagamento de fatura' };
  const credit = { category: 'Credit card payment', status: 'POSTED' };
  const insert = db.prepare(`INSERT INTO transactions (id, acct, amount, date, raw_synced_data, sort_order, isParent, isChild)
    VALUES (?, ?, ?, 20260610, ?, 0, 0, 0)`);
  insert.run('pendente-debito', 'aurora', -12345, JSON.stringify(debit));
  insert.run('pendente-credito', 'cartao', 12345, JSON.stringify(credit));
  db.prepare("UPDATE accounts SET account_sync_source = 'pluggyai', account_id = 'pluggy-' || id WHERE id IN ('aurora', 'cartao')").run();
}

function seed() {
  const { buildLedger, balanceAt } = require('../tools/screenshots/demo/ledger.js');
  const entries = buildLedger();
  fs.mkdirSync(path.dirname(budgetDb), { recursive: true });
  require('../tools/screenshots/demo/seed.js').seedDatabase(budgetDb, entries);
  // WAL fechado, sem `-wal`/`-shm`: abrir em leitura comum os criaria.
  const budget = new Database(budgetDb);
  budget.pragma('journal_mode = WAL');
  seedPendingTransfer(budget);
  budget.close();
  require('../tools/screenshots/demo/stores.js').seedStores(entries);
  const { payslipDocument } = require('../tools/screenshots/demo/payroll.js');
  require('../actual/holerite.js').payslipStore.write(payslipDocument(iso => balanceAt(entries, 'fgts', iso)));
  const { getDb, closeDb } = require('../lib/db.js');
  const documents = /** @type {{nome: string, conteudo: string}[]} */ (
    getDb().prepare('SELECT nome, conteudo FROM documentos').all());
  closeDb();
  if (scenario === 'inicializado' || scenario === 'falhas') {
    require('../actual/import-rules/store.js').createProposalStore().close();
    return;
  }
  for (const name of fs.readdirSync(root)) if (name.startsWith('actualplus.sqlite')) fs.unlinkSync(path.join(root, name));
  // Sem o banco, os documentos de domínio vêm do JSON legado; faturas e empréstimos, só em `legado`.
  for (const { nome, conteudo } of documents) {
    if (scenario === 'legado' || !['bills', 'loans'].includes(nome)) {
      fs.writeFileSync(path.join(root, `${nome}.json`), conteudo);
    }
  }
  if (scenario === 'legado') {
    fs.writeFileSync(path.join(root, 'loans.json'), JSON.stringify({ schemaVersion: 1, items: {} }));
  }
}

/** Caminho relativo → hash do conteúdo (diretórios entram: criar um já é efeito). */
function snapshot() {
  const files = {};
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    const full = path.join(entry.parentPath, entry.name);
    files[path.relative(root, full)] = entry.isFile()
      ? crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex') : 'dir';
  }
  return files;
}

/** Linhas nas tabelas da auditoria da coleta, se o banco único já existir. */
function contagemDaAuditoria() {
  const file = path.join(root, 'actualplus.sqlite');
  if (!fs.existsSync(file)) return { execucoes: 0, itens: 0 };
  const db = new Database(file, { readonly: true });
  try {
    const existe = name => Boolean(db.prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
    const contar = name => (existe(name)
      ? /** @type {{n: number}} */ (db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get()).n : 0);
    return { execucoes: contar('execucoes_coleta'), itens: contar('itens_coleta') };
  } finally { db.close(); }
}

const calls = [];

/** @param {any} target @param {string} name @param {string} label @param {(args: any[]) => boolean} [counts] */
function spy(target, name, label, counts = () => true) {
  const original = target[name];
  if (typeof original !== 'function') return;
  target[name] = function spied(...args) {
    if (counts(args)) calls.push(`${label}.${name} ${typeof args[0] === 'string' ? path.basename(args[0]) : ''}`.trim());
    return original.apply(this, args);
  };
}

const writeFlag = flag => (typeof flag === 'number'
  ? (flag & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT)) !== 0
  : /[wa+]/.test(flag ?? 'r'));

function installSpies() {
  for (const name of ['writeFileSync', 'appendFileSync', 'renameSync', 'unlinkSync', 'rmSync', 'chmodSync', 'copyFileSync',
    'truncateSync', 'writeFile', 'appendFile', 'rename', 'unlink', 'createWriteStream']) spy(fs, name, 'fs');
  spy(fs, 'mkdirSync', 'fs', ([target]) => !fs.existsSync(target));
  spy(fs, 'openSync', 'fs', ([, flags]) => writeFlag(flags));
  for (const name of ['spawn', 'spawnSync', 'fork', 'exec', 'execFile', 'execSync', 'execFileSync']) {
    spy(require('node:child_process'), name, 'processo');
  }
  spy(global, 'fetch', 'rede');
  for (const protocol of ['node:http', 'node:https']) for (const name of ['request', 'get']) spy(require(protocol), name, 'rede');
  spy(require('node:net').Socket.prototype, 'connect', 'rede');
  // Fronteira com o servidor do Actual: abrir, baixar, sincronizar ou importar do banco.
  const api = require('@actual-app/api');
  for (const name of ['init', 'downloadBudget', 'loadBudget', 'sync', 'runBankSync', 'addTransactions', 'importTransactions']) {
    spy(api, name, 'sdk');
  }
  const llm = require('../integrations/llm');
  for (const name of ['llmRequest', 'llmToolLoop']) spy(llm, name, 'ia');
  const trigger = require('../daemon/trigger.js');
  for (const name of Object.keys(trigger)) spy(trigger, name, 'sync');
}

/** Uma chamada pelo núcleo JSON-RPC, o mesmo que responde ao cliente e registra o erro no log. */
async function call(sources, name, args) {
  const { handleMessage } = require('../daemon/mcp-server.js');
  const response = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    { sources });
  return response.result;
}

/** Erro abaixo das fontes: o leitor compartilhado com as telas o engole e avisa no log. */
async function runDeepFault(sources, secret) {
  require('../actual').loadBudgetContext = async () => { throw new Error(`falha profunda ${secret}`); };
  return [await call(sources, 'plano', {}), await call(sources, 'previsao_saldo', {})];
}

/** Derruba cada fonte padrão, uma por vez, em cada ferramenta que a usa. */
async function runFaults(secret) {
  const { defaultSources } = require('../daemon/mcp-tool-calls.js');
  const { TOOLS, ARGS_DE_TESTE } = require('../daemon/mcp-tools.js');
  const sources = defaultSources();
  const faults = [];
  const listed = await call(sources, 'buscar_transacoes', ARGS_DE_TESTE.buscar_transacoes);
  const firstId = listed.structuredContent.rows[0].id;
  for (const { name } of TOOLS) {
    // As duas que partem de um lançamento listado; as demais usam os argumentos publicados.
    const args = name === 'lancamento_origem' ? { id: firstId }
      : name === 'regras' ? { testar: firstId } : ARGS_DE_TESTE[name];
    const used = new Set();
    const tracking = new Proxy(sources, { get(target, key) {
      if (typeof target[key] === 'function' && key !== 'today') used.add(key);
      return target[key];
    } });
    const baseline = await call(tracking, name, args);
    for (const source of used) {
      const broken = { ...sources, [source]: () => { throw new Error(`falha sintética ${secret}`); } };
      faults.push({ tool: name, source, baseline, faulted: await call(broken, name, args) });
    }
  }
  const available = Object.keys(sources).filter(key => typeof sources[key] === 'function' && key !== 'today');
  return { faults, available, deep: await runDeepFault(sources, secret) };
}

async function runAllTools() {
  const { runTool, defaultSources } = require('../daemon/mcp-tool-calls.js');
  const { TOOLS, ARGS_DE_TESTE } = require('../daemon/mcp-tools.js');
  const sources = defaultSources();
  const results = {};
  for (const { name } of TOOLS) {
    const input = name === 'lancamento_origem' ? { id: results.buscar_transacoes?.rows?.[0]?.id } : ARGS_DE_TESTE[name];
    try { results[name] = await runTool(sources, name, input); } catch (error) { results[name] = { erro: error.message }; }
  }
  return results;
}

async function main() {
  seed();
  const auditoriaAntes = contagemDaAuditoria();
  const before = snapshot();
  installSpies();
  const results = scenario === 'falhas' ? await runFaults(process.argv[3]) : await runAllTools();
  const auditoriaDepois = contagemDaAuditoria();
  // Antes de fechar as conexões: o SQLite apaga sidecars no último close e esconderia o efeito.
  const after = snapshot();
  process.stdout.write(JSON.stringify({
    before, after, calls, results, auditoria: { antes: auditoriaAntes, depois: auditoriaDepois },
  }));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
