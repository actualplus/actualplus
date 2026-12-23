'use strict';
// @ts-check
// Primitivas SQLite do banco do Actual Budget: localização do db.sqlite,
// abertura/fechamento seguro, filtros canônicos de transação e helpers de data.

const fs       = require('fs');
const path     = require('path');
const Database = require('better-sqlite3');
const { isReadOnlyDomain } = require('../lib/db.js');
const { openReadOnlySqlite } = require('../lib/sqlite-leitura.js');
const config   = require('../config/config.js');
const { warn, errMsg } = require('../lib/utils.js');
const dates    = require('../lib/dates.js');
const { foldKeepSpaces } = require('../lib/text.js');
const { accountType } = require('./account-type.js');

// Filtro canônico de transações válidas (não-tombstoned, não-pai, não-transferência).
// Usar em todo WHERE que precise destas três condições.
const SAFE_TXN = `t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0) AND (t.transferred_id IS NULL OR t.transferred_id = '')`;

// Substrings (case-insensitive) que identificam movimentação bancária/de fatura
// sem comerciante — nunca deve virar sugestão de beneficiário (nem regra
// determinística nem LLM). Regressão observada: SAQUE/rendimento/juros/IOF/aplicação
// automática aparecem como "recorrentes" em `notes` mas não são um comerciante.
const NON_MERCHANT_NOTES_PATTERNS = [
  'saque dinheiro', 'dep dinheiro', 'remuneracao aplicacao', 'rendimento',
  'debito de iof', 'cobranca de juros', 'juros', 'debito aut. titulo capitalizacao',
  'aplicacao cdb', 'pgto.boleto', 'pagto.boleto', 'total da fatura anterior',
  'fatura postergada', 'ajuste de saldo',
];

// True quando `notes` bate com algum padrão de NON_MERCHANT_NOTES_PATTERNS —
// usar antes de sugerir/gravar beneficiário para uma transação.
function isNonMerchantNotes(notes) {
  const s = String(notes || '').toLowerCase();
  if (!s) return false;
  return NON_MERCHANT_NOTES_PATTERNS.some(p => s.includes(p));
}

// Marcadores próprios de PAGAMENTO de fatura na descrição (notes/imported_description).
// Lista independente de NON_MERCHANT_NOTES_PATTERNS: "pagamento de boleto" na conta
// corrente e "fatura parcelada" continuam podendo ter beneficiário.
const CARD_PAYMENT_NOTES_PATTERNS = [
  'pgto', 'pagto', 'pagamento', 'boleto', 'credito fatura', 'fatura',
];

/** True quando a descrição parece pagamento de fatura: `pgto`, `pagto`,
 * `pagamento`, `boleto`, `credito fatura` ou `fatura`, sem acento e sem caixa.
 * @param {unknown} notes @returns {boolean} */
function isCardPaymentNotes(notes) {
  const s = foldKeepSpaces(notes || '');
  return Boolean(s) && CARD_PAYMENT_NOTES_PATTERNS.some(p => s.includes(p));
}

// Detecta grupos de transferência interna por substring (case-insensitive).
// Patterns vêm de TRANSFER_GROUP_PATTERNS (default ['xfer']). Permite renomear
// o grupo "🔄 Xfers" → "🔄 Transferências" sem quebrar filtros.
function _transferPatterns() {
  // Idem `lib/utils.js`: o `|| ['xfer']` que existia aqui era código morto,
  // porque `[]` é truthy. O default vive no schema.
  return config.actualBudget.transferGroupPatterns;
}

// Cláusula SQL "(LOWER(<alias>.name) NOT LIKE '%p1%' AND ... NOT LIKE '%pN%')".
// Patterns vêm de env. Escapa aspas simples, % e _ para evitar alteração de semântica LIKE.
function _transferExclusionSql(alias = 'g') {
  const patterns = _transferPatterns();
  if (patterns.length === 0) return '1=1';
  const clauses = patterns.map(p => {
    const safe = p.replace(/'/g, "''").replace(/%/g, '\\%').replace(/_/g, '\\_');
    return `LOWER(${alias}.name) NOT LIKE '%${safe}%' ESCAPE '\\'`;
  });
  return `(${clauses.join(' AND ')})`;
}

// Filtro SQL equivalente a lib/utils.js:isUSDAccount. Actual não possui moeda
// nativa: por convenção, contas terminadas em " USD" ou "(USD)" não entram em
// totais BRL. Requer uma tabela/alias de accounts com coluna `name`.
function _brlAccountSql(alias = 'a') {
  return `NOT (UPPER(TRIM(${alias}.name)) LIKE '% USD' OR UPPER(TRIM(${alias}.name)) LIKE '%(USD)')`;
}

// Perna do orçamento (alias `t`) de uma transferência que o Actual conta como
// despesa: vai para uma conta de dívida fora do orçamento e leva categoria de
// despesa — a regra de `isDebtExpense` (actual/classificacao.js), em SQL. Nunca
// devolve NULL, então pode ser negada.
function _debtExpenseSql(db) {
  const ids = db.prepare('SELECT id, name FROM accounts WHERE offbudget = 1').all()
    .filter(account => accountType(account.name, account.id) === 'loan')
    .map(account => `'${String(account.id).replace(/'/g, "''")}'`);
  if (ids.length === 0) return '0';
  return `COALESCE(
    EXISTS (SELECT 1 FROM transactions dp
      WHERE dp.id = t.transferred_id AND dp.acct IN (${ids.join(',')}))
    AND COALESCE((SELECT dm.transferId FROM category_mapping dm WHERE dm.id = t.category),
      t.category) IN (
      SELECT dc.id FROM categories dc JOIN category_groups dg ON dg.id = dc.cat_group
      WHERE dc.tombstone = 0 AND dg.tombstone = 0 AND dg.is_income = 0
        AND ${_transferExclusionSql('dg')}), 0)`;
}

// `SAFE_TXN` mais a transferência categorizada para dívida: o universo de toda
// leitura de receita e despesa por categoria.
function _budgetTxnSql(db) {
  return `t.tombstone = 0 AND (t.isParent IS NULL OR t.isParent = 0)
    AND (t.transferred_id IS NULL OR t.transferred_id = '' OR ${_debtExpenseSql(db)})`;
}

// Filtro canônico de "despesa operacional" do mês: transação válida (`_budgetTxnSql`) em
// conta on-budget, categoria de despesa (não-income) visível (não-hidden), fora
// do grupo de transferência. Requer joins com aliases t/a/c/g (transactions,
// accounts, categories, category_groups) no escopo da query. Usar em toda
// métrica de "despesa do mês/médio" para as páginas convergirem no mesmo total.
function _operationalSpendSql(db) {
  return `${_budgetTxnSql(db)} AND a.offbudget = 0 AND g.is_income = 0 AND g.hidden = 0 AND c.hidden = 0 AND ${_transferExclusionSql('g')}`;
}

let _budgetDbPath = null;
let _warnedMissingDirectDbPath = '';

// Esquece o caminho memorizado. O cache local do SDK é apagado e re-baixado com
// outra pasta (out-of-sync), então quem limpa o orçamento precisa chamar isto;
// sem isso, toda leitura direta fica presa a um db.sqlite que não existe mais.
function invalidateBudgetDbPathCache() {
  _budgetDbPath = null;
}

// AB_DIRECT_DB_PATH pode apontar para dentro do dataDir; um re-download troca o
// nome da pasta e o caminho fixo deixa de existir. Avisa uma vez (findBudgetDbPath
// roda a cada leitura) e deixa a descoberta automática achar o banco novo.
function _warnMissingDirectDbPath(direct) {
  if (_warnedMissingDirectDbPath === direct) return;
  _warnedMissingDirectDbPath = direct;
  warn(`⚠️ AB_DIRECT_DB_PATH não existe (${direct}); usando a descoberta automática em ${config.actualBudget.dataDir}.`);
}

function findBudgetDbPath() {
  if (_budgetDbPath && fs.existsSync(_budgetDbPath)) return _budgetDbPath;
  _budgetDbPath = null;
  const direct = config.actualBudget.directDbPath;
  if (direct) {
    if (fs.existsSync(direct)) { _budgetDbPath = direct; return direct; }
    _warnMissingDirectDbPath(direct);
  }
  const base = config.actualBudget.dataDir;
  for (const entry of fs.readdirSync(base)) {
    const full = path.join(base, entry);
    try {
      if (!fs.statSync(full).isDirectory()) continue;
      const db = path.join(full, 'db.sqlite');
      if (fs.existsSync(db)) { _budgetDbPath = db; return db; }
    } catch (e) { warn(`⚠️ Não foi possível verificar ${full}: ${errMsg(e)}`); }
  }
  throw new Error(`db.sqlite não encontrado em ${base}`);
}

// Abre o banco SQLite, executa fn(db) e fecha — garante close mesmo em exceções.
function withDb(fn) {
  const file = findBudgetDbPath();
  // Consulta MCP não pode nem criar os sidecars do WAL.
  const db = isReadOnlyDomain() ? openReadOnlySqlite(file) : new Database(file, { readonly: true });
  try { return fn(db); } finally { db.close(); }
}

// Prova de vida do SQLite para o /api/health. Em 07/08/2026 o nodesource subiu o
// Node do servidor de major, o binário nativo do better-sqlite3 ficou na ABI
// antiga e toda leitura falhou por ~40min — bank sync incluso, porque o
// downloadBudget do SDK abre o mesmo addon. O health respondia `ok:true` o tempo
// todo, e a verificação de deploy deu OK sobre uma produção morta.
//
// `sqlite_master` e não `SELECT 1`: cobre os três degraus da falha (o addon
// carrega? o arquivo abre? é mesmo um banco legível?) sem acoplar a nenhuma
// tabela do schema do Actual, que é de terceiro e pode mudar de nome.
const PROBE_TTL_MS = 5000;
let _probe = { at: 0, ok: false };

/**
 * Verifica se este processo consegue abrir e ler o banco do orçamento.
 * Nunca lança: qualquer falha (path não resolvido, addon quebrado, arquivo
 * corrompido) vira `false`. Resultado é reusado por {@link PROBE_TTL_MS} para
 * que a rota sem auth que a consome não vire amplificador de I/O em disco.
 * @returns {boolean}
 */
function probeDb() {
  const now = Date.now();
  if (now - _probe.at < PROBE_TTL_MS) return _probe.ok;
  let ok = false;
  try {
    ok = withDb(db => db.prepare('SELECT count(*) AS n FROM sqlite_master').get() != null);
  } catch (e) {
    warn(`⚠️  Probe do banco falhou: ${errMsg(e)}`);
  }
  _probe = { at: now, ok };
  return ok;
}

const _dateStrToInt = (s) => dates.abDateInt(dates.parseIso(s));
const _addDays      = dates.addDays;

/**
 * Extracts numeric value from a schedule's _amount field.
 * Supports raw integers or JSON ranges {"num1":X,"num2":Y} (op=isbetween → midpoint).
 * @param {number|string} raw
 * @returns {number}
 */
function _parseScheduleAmount(raw) {
  if (typeof raw === 'number') return raw;
  try {
    const obj = JSON.parse(raw);
    if (obj && typeof obj === 'object') return Math.round(((obj.num1 || 0) + (obj.num2 || 0)) / 2);
  } catch {}
  return 0;
}

/**
 * Returns the category id assigned by a schedule's action list, or null.
 * @param {string} actionsRaw  JSON-encoded array of rule actions
 * @returns {string|null}
 */
function scheduleCategory(actionsRaw) {
  try {
    for (const a of JSON.parse(actionsRaw)) {
      if (a.field === 'category' && a.op === 'set') return a.value;
    }
  } catch {}
  return null;
}

/**
 * Mês (YYYY-MM) da transação mais antiga não-tombstoned na base. Usado para
 * limitar o horizonte retroativo do seletor de mês do frontend — nunca deixa
 * o usuário navegar para antes de haver dados. Retorna null se a base não
 * tiver nenhuma transação.
 * @returns {string|null}
 */
function fetchEarliestTxnMonth(db) {
  const read = handle => {
    const row = handle.prepare(`SELECT MIN(date) AS minDate FROM transactions WHERE tombstone = 0`).get();
    if (!row || row.minDate == null) return null;
    return dates.monthKey(dates.parseAbDate(row.minDate));
  };
  return db ? read(db) : withDb(read);
}

/**
 * Último mês com lançamento vivo em conta aberta — o mesmo universo que a
 * página de Transações lista. Lançamento futuro (parcela de cartão já lançada)
 * põe esse mês à frente do mês em andamento.
 * @param {any} [db] conexão já aberta (reaproveitada pelos cálculos combinados)
 * @returns {string|null} YYYY-MM, ou `null` com a base vazia
 */
function fetchLatestTxnMonth(db) {
  const read = handle => {
    const row = handle.prepare(`
      SELECT MAX(t.date) AS maxDate
      FROM transactions t
      JOIN accounts a ON a.id = t.acct
      WHERE t.tombstone = 0 AND a.tombstone = 0 AND a.closed = 0
    `).get();
    if (!row || row.maxDate == null) return null;
    return dates.monthKey(dates.parseAbDate(row.maxDate));
  };
  return db ? read(db) : withDb(read);
}

/**
 * Os três limites de `/api/month-range` numa única conexão SQLite.
 * @returns {{earliest: string|null, latest: string|null, budgeted: string|null}}
 */
function fetchMonthRangeBounds() {
  return withDb(db => {
    const { readLatestBudgetMonth } = require('./budget-semantics.js');
    return {
      earliest: fetchEarliestTxnMonth(db),
      latest: fetchLatestTxnMonth(db),
      budgeted: readLatestBudgetMonth(db),
    };
  });
}

/**
 * Dentre `ids`, quais ainda são transações vivas no banco.
 *
 * Existe porque o pipeline captura as transações novas no bank sync e só
 * notifica depois da fase `selfTransferLink`, que apaga a duplicata importada
 * de uma autotransferência entre contas próprias. Perguntar ao banco cobre
 * qualquer caminho de remoção, sem acoplar quem notifica às entranhas de
 * actual/transfers.js. `SAFE_TXN` já exclui tombstone, splits-pai e pernas de
 * transferência.
 *
 * @param {string[]} ids
 * @returns {Set<string>}
 */
function filterExistingTransactionIds(ids) {
  if (!ids || ids.length === 0) return new Set();
  return withDb(db => {
    const placeholders = ids.map(() => '?').join(',');
    const rows = db.prepare(
      `SELECT t.id FROM transactions t WHERE ${SAFE_TXN} AND t.id IN (${placeholders})`
    ).all(...ids);
    return new Set(rows.map(r => r.id));
  });
}

module.exports = {
  SAFE_TXN,
  filterExistingTransactionIds,
  NON_MERCHANT_NOTES_PATTERNS,
  CARD_PAYMENT_NOTES_PATTERNS,
  isNonMerchantNotes,
  isCardPaymentNotes,
  withDb,
  probeDb,
  findBudgetDbPath,
  invalidateBudgetDbPathCache,
  _transferExclusionSql,
  _brlAccountSql,
  _operationalSpendSql,
  _budgetTxnSql,
  _debtExpenseSql,
  _dateStrToInt,
  _addDays,
  _parseScheduleAmount,
  scheduleCategory,
  fetchEarliestTxnMonth,
  fetchLatestTxnMonth,
  fetchMonthRangeBounds,
};
