#!/usr/bin/env node
'use strict';
// @ts-check

/**
 * Automação supervisionada da migração Tracking -> Envelope.
 *
 * Scaffold, prepare e verify nunca alteram o orçamento de origem. O fluxo cria
 * checkpoints por meio do backup online do SQLite, registra fingerprints sem
 * dados financeiros e valida os estados antes/depois. A troca do modo e a
 * abertura do Envelope usam mutações sincronizadas do SDK somente na cópia.
 *
 * Fluxo:
 *   scaffold -> revisão humana do plano -> prepare --apply -> export-package
 *   -> importação da CÓPIA no Actual com novo Sync ID
 *   -> switch-copy -> verify --stage switched
 *   -> finalize-opening -> verify --stage funded
 *   -> verify --stage rollback
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const AdmZip = require('adm-zip');
const Database = require('better-sqlite3');
const { readBudgetMode } = require('../actual/budget-semantics.js');

const PLAN_KIND = 'actualplus-envelope-migration-plan';
const CHECKPOINT_KIND = 'actualplus-envelope-migration-checkpoint';
const REPORT_KIND = 'actualplus-envelope-migration-report';
const PLAN_VERSION = 2;
const PREPARE_CONFIRMATION = 'PREPARE_ENVELOPE_HOMOLOGATION';
const APPLY_CONFIRMATION = 'APPLY_ENVELOPE_PLAN';
const PRODUCTION_APPLY_CONFIRMATION = 'APPLY_ENVELOPE_PLAN_TO_PRODUCTION';
const SWITCH_CONFIRMATION = 'SWITCH_COPY_TO_ENVELOPE';
const PUBLISH_CONFIRMATION = 'PUBLISH_ENVELOPE_COPY';
const FINALIZE_CONFIRMATION = 'FINALIZE_ENVELOPE_OPENING';
const ALLOWED_STRATEGIES = new Set([
  'carrying-debt', 'keep-on-budget', 'move-off-budget', 'pay-before-cutover',
]);

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object' && !Buffer.isBuffer(value)) {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  if (Buffer.isBuffer(value)) return { type: 'blob', sha256: sha256(value) };
  return value;
}

function valueHash(value) {
  return sha256(JSON.stringify(canonical(value)));
}

function quoteIdentifier(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function loadJson(file) {
  return JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
}

function realExistingPath(file) {
  return fs.realpathSync(path.resolve(file));
}

function writeJsonAtomic(file, value) {
  const resolved = path.resolve(file);
  fs.mkdirSync(path.dirname(resolved), { recursive: true, mode: 0o700 });
  const temporary = `${resolved}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: 'utf8', mode: 0o600, flag: 'wx',
    });
    fs.renameSync(temporary, resolved);
    fs.chmodSync(resolved, 0o600);
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch {}
    throw error;
  }
  return resolved;
}

function writeBinaryAtomic(file, value) {
  const resolved = path.resolve(file);
  if (fs.existsSync(resolved)) throw new Error(`arquivo de saída já existe: ${resolved}`);
  fs.mkdirSync(path.dirname(resolved), { recursive: true, mode: 0o700 });
  const temporary = `${resolved}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try {
    fs.writeFileSync(temporary, value, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, resolved);
    fs.chmodSync(resolved, 0o600);
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch {}
    throw error;
  }
  return resolved;
}

function tableExists(db, table) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
}

function tableFingerprint(db, table, { excludeIds = [] } = {}) {
  if (!tableExists(db, table)) return { exists: false, rows: 0, sha256: null };
  const columns = db.prepare(`PRAGMA table_xinfo(${quoteIdentifier(table)})`).all()
    .filter(column => column.hidden === 0)
    .sort((left, right) => left.cid - right.cid)
    .map(column => column.name);
  const selection = columns.map(quoteIdentifier).join(', ');
  let sql = `SELECT ${selection} FROM ${quoteIdentifier(table)}`;
  /** @type {any[]} */
  let params = [];
  if (excludeIds.length && columns.includes('id')) {
    sql += ` WHERE ${quoteIdentifier('id')} NOT IN (${excludeIds.map(() => '?').join(',')})`;
    params = excludeIds;
  }
  const rows = db.prepare(sql).all(...params)
    .map(row => columns.map(column => canonical(row[column])))
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right), 'en'));
  return { exists: true, rows: rows.length, sha256: valueHash({ columns, rows }) };
}

function accountSnapshot(db) {
  const rows = db.prepare(`
    SELECT a.id, a.name, a.offbudget,
      COALESCE(SUM(CASE WHEN t.tombstone=0 AND (t.isParent IS NULL OR t.isParent=0)
        THEN t.amount ELSE 0 END), 0) AS balance
    FROM accounts a LEFT JOIN transactions t ON t.acct=a.id
    WHERE a.tombstone=0 AND a.closed=0
    GROUP BY a.id ORDER BY a.id
  `).all();
  const compact = rows.map(row => ({ id: row.id, offbudget: row.offbudget, balance: row.balance }));
  return {
    count: rows.length,
    onBudgetCount: rows.filter(row => !row.offbudget).length,
    onBudgetNet: rows.filter(row => !row.offbudget).reduce((sum, row) => sum + row.balance, 0),
    negativeOnBudget: rows.filter(row => !row.offbudget && row.balance < 0)
      .map(row => ({ id: row.id, name: row.name, balance: row.balance })),
    states: compact,
    balancesSha256: valueHash(compact.map(({ id, balance }) => ({ id, balance }))),
    sha256: valueHash(compact),
  };
}

function accountStatesThroughMonth(dbPath, month) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) throw new Error(`mês inválido: ${month}`);
  const cutoff = Number(`${month.replace('-', '')}31`);
  const db = new Database(path.resolve(dbPath), { readonly: true, fileMustExist: true });
  try {
    return db.prepare(`
      SELECT a.id, a.offbudget,
        COALESCE(SUM(CASE WHEN t.tombstone=0 AND (t.isParent IS NULL OR t.isParent=0)
          AND t.date<=? THEN t.amount ELSE 0 END), 0) AS balance
      FROM accounts a LEFT JOIN transactions t ON t.acct=a.id
      WHERE a.tombstone=0 AND a.closed=0
      GROUP BY a.id ORDER BY a.id
    `).all(cutoff);
  } finally { db.close(); }
}

/**
 * Escopo de cada conta depois das decisões do plano: `move-off-budget` sai do
 * orçamento, as demais estratégias mantêm a conta on-budget. Conta da decisão
 * que não existe é ignorada aqui; quem escreve confere a existência antes.
 * @param {any} plan @param {{id:string, offbudget:number}[]} accountStates
 */
function desiredAccountScopes(plan, accountStates) {
  const scopes = new Map(accountStates.map(account => [account.id, account.offbudget ? 1 : 0]));
  for (const debt of plan.decisions.debts || []) {
    if (!scopes.has(debt.accountId)) continue;
    scopes.set(debt.accountId, debt.strategy === 'move-off-budget' ? 1 : 0);
  }
  return scopes;
}

/**
 * Quanto a abertura precisa distribuir: soma das contas que ficam on-budget,
 * com lançamentos até o fim do mês de corte. Parcela datada depois do corte
 * fica fora — ela é obrigação do mês em que vence, não caixa de abertura.
 * @param {string} dbPath @param {string} resetMonth @param {Map<string, number>} scopes
 */
function openingOnBudgetTotal(dbPath, resetMonth, scopes) {
  return accountStatesThroughMonth(dbPath, resetMonth)
    .reduce((sum, account) => sum + (scopes.get(account.id) === 0 ? account.balance : 0), 0);
}

function selectedMonthStats(db, table) {
  if (!tableExists(db, table)) return { rows: 0, months: 0, firstMonth: null, lastMonth: null };
  return db.prepare(`SELECT COUNT(*) rows, COUNT(DISTINCT month) months,
    MIN(month) firstMonth, MAX(month) lastMonth FROM ${quoteIdentifier(table)}`).get();
}

function captureFinancialSnapshot(dbPath, { excludeTransactionIds = [] } = {}) {
  const resolved = path.resolve(dbPath);
  const db = new Database(resolved, { readonly: true, fileMustExist: true });
  try {
    const integrity = db.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') throw new Error(`SQLite sem integridade: ${String(integrity)}`);
    const mode = readBudgetMode(db);
    return {
      at: new Date().toISOString(),
      mode,
      integrity: 'ok',
      accounts: accountSnapshot(db),
      transactions: tableFingerprint(db, 'transactions', { excludeIds: excludeTransactionIds }),
      tracking: {
        ...selectedMonthStats(db, 'reflect_budgets'),
        ...tableFingerprint(db, 'reflect_budgets'),
      },
      envelope: {
        ...selectedMonthStats(db, 'zero_budgets'),
        ...tableFingerprint(db, 'zero_budgets'),
      },
    };
  } finally { db.close(); }
}

function activeCatalog(dbPath) {
  const db = new Database(path.resolve(dbPath), { readonly: true, fileMustExist: true });
  try {
    const categories = db.prepare(`SELECT c.id, c.name, g.name groupName, g.is_income isIncome,
      COALESCE(n.note, '') note
      FROM categories c JOIN category_groups g ON g.id=c.cat_group
      LEFT JOIN notes n ON n.id=c.id
      WHERE c.tombstone=0 AND g.tombstone=0 ORDER BY g.sort_order,c.sort_order`).all();
    return {
      categories,
      categoryIds: new Set(categories.map(category => category.id)),
      templates: categories.filter(category =>
        !category.isIncome && templatePriority(category.note).lines > 0),
    };
  } finally { db.close(); }
}

/**
 * Prioridade que o Actual vai usar para a nota de uma categoria. A nota é a
 * fonte: o plano só registra que alguém a aprovou.
 *
 * `#template-N` é explícita. `#template` sem número vale 0 no Actual — roda
 * antes de todos e ignora o dinheiro disponível —, então fura a fila calado:
 * `implicit`. Linhas da mesma categoria herdam a prioridade da primeira, então
 * números diferentes são uma nota que mente: `inconsistent`. `remainder` não
 * tem prioridade (roda sempre por último) e fica fora da conta.
 *
 * @param {string} note
 * @returns {{lines:number, priority:number|null, problem:'implicit'|'inconsistent'|null}}
 */
function templatePriority(note) {
  const priorities = [];
  for (const line of String(note || '').split('\n')) {
    const match = /^\s*#template(?:-(\d+))?\s+(\S.*)$/i.exec(line);
    if (!match || /^remainder\b/i.test(match[2])) continue;
    priorities.push(match[1] === undefined ? null : Number(match[1]));
  }
  const lines = priorities.length;
  if (priorities.includes(null)) return { lines, priority: null, problem: 'implicit' };
  if (new Set(priorities).size > 1) return { lines, priority: null, problem: 'inconsistent' };
  return { lines, priority: priorities[0] ?? null, problem: null };
}

/**
 * Bloqueios de uma nota contra a prioridade aprovada no plano.
 * @param {string} categoryId @param {string} note @param {unknown} approved
 * @returns {string[]}
 */
function templatePriorityBlockers(categoryId, note, approved) {
  const observed = templatePriority(note);
  if (observed.problem) return [`template_priority_${observed.problem}:${categoryId}`];
  if (Number.isInteger(approved) && observed.priority !== approved) {
    return [`template_priority_mismatch:${categoryId}`];
  }
  return [];
}

function dailyPoolCandidate(category) {
  const value = `${category.groupName} ${category.name}`.toLocaleLowerCase('pt-BR');
  return ['bebida', 'churrasco', 'delivery', 'restaurante', 'entretenimento',
    'compras pessoais', 'transporte urbano'].some(part => value.includes(part));
}

function accountRole(accountId) {
  try {
    const config = require('../config/config.js');
    return (config.actualBudget.contas || []).find(account => account.id === accountId) || null;
  } catch { return null; }
}

function scaffoldPlan(dbPath) {
  const resolved = path.resolve(dbPath);
  const financial = captureFinancialSnapshot(resolved);
  const catalog = activeCatalog(resolved);
  const debtGroupName = catalog.categories.find(category =>
    String(category.groupName).toLocaleLowerCase('pt-BR').includes('dívida'))?.groupName || 'Dívidas';
  return {
    kind: PLAN_KIND,
    version: PLAN_VERSION,
    createdAt: new Date().toISOString(),
    source: { dbPath: resolved, expectedMode: financial.mode },
    policy: { requireZeroToBudget: true, allowUnexpectedNegativeEnvelopes: false },
    decisions: {
      debts: financial.accounts.negativeOnBudget.map(account => {
        const role = accountRole(account.id);
        const revolving = role?.papel === 'cartao' || role?.chequeEspecial != null;
        return {
          accountId: account.id,
          accountName: account.name,
          observedBalance: account.balance,
          suggestedStrategy: revolving ? 'carrying-debt' : 'move-off-budget',
          strategy: 'unresolved',
          categoryGroupName: debtGroupName,
          categoryName: '',
          rollover: false,
          allowedTransactionIds: [],
          approved: false,
        };
      }),
      templatePriorities: catalog.templates.map(category => ({
        categoryId: category.id,
        categoryName: category.name,
        groupName: category.groupName,
        observedPriority: templatePriority(category.note).priority,
        approvedPriority: null,
      })),
      dailyPool: catalog.categories.filter(category => !category.isIncome && dailyPoolCandidate(category))
        .map(category => ({ categoryId: category.id, categoryName: category.name, approved: false })),
      initialFunding: [],
      opening: null,
    },
    approvals: { financialModel: false, homologation: false, production: false },
  };
}

function planTransactionExceptions(plan) {
  return [...new Set((plan.decisions?.debts || [])
    .flatMap(debt => Array.isArray(debt.allowedTransactionIds) ? debt.allowedTransactionIds : [])
    .filter(id => typeof id === 'string' && id))].sort();
}

/**
 * Bloqueios das prioridades de template: cada item do plano contra a nota da
 * categoria, e cada categoria com template que o plano não aprovou.
 * @param {any} plan @param {ReturnType<typeof activeCatalog>} catalog @returns {string[]}
 */
function templatePlanBlockers(plan, catalog) {
  /** @type {string[]} */
  const blockers = [];
  const priorityById = new Map();
  const noteById = new Map(catalog.categories.map(category => [category.id, category.note]));
  for (const item of plan.decisions.templatePriorities) {
    if (!catalog.categoryIds.has(item.categoryId)) blockers.push(`template_category_missing:${item.categoryId}`);
    if (priorityById.has(item.categoryId)) blockers.push(`duplicate_template_priority:${item.categoryId}`);
    priorityById.set(item.categoryId, item.approvedPriority);
    if (!Number.isInteger(item.approvedPriority) || item.approvedPriority < 0) {
      blockers.push(`template_priority_not_approved:${item.categoryId}`);
    }
    if (!noteById.has(item.categoryId)) continue;
    const note = noteById.get(item.categoryId);
    blockers.push(...templatePriorityBlockers(item.categoryId, note, item.approvedPriority));
  }
  for (const category of catalog.templates) {
    if (priorityById.has(category.id)) continue;
    blockers.push(`template_without_priority:${category.id}`);
    blockers.push(...templatePriorityBlockers(category.id, category.note, undefined));
  }
  return blockers;
}

/**
 * Bloqueios da abertura (`opening`) e, quando dá para calcular, os dois totais:
 * o que o plano distribui e o que as contas on-budget somam no mês de corte.
 * @param {any} plan @param {string} dbPath @param {{id:string, offbudget:number}[]} accountStates
 * @returns {{blockers:string[], totals:{allocatedTotal:number, expectedTotal:number}|null}}
 */
function openingPlanBlockers(plan, dbPath, accountStates) {
  /** @type {string[]} */
  const blockers = [];
  const opening = plan.decisions.opening;
  /** @type {{allocatedTotal:number, expectedTotal:number}|null} */
  let openingTotals = null;
  if (opening != null) {
    if (plan.decisions.initialFunding.length) blockers.push('opening_conflicts_with_initial_funding');
    if (opening.approved !== true) blockers.push('opening_not_approved');
    if (!/^\d{4}-\d{2}$/.test(opening.resetMonth || '')) blockers.push('opening_reset_month_invalid');
    if (!/^\d{4}-\d{2}$/.test(opening.startMonth || '')) blockers.push('opening_start_month_invalid');
    if (/^\d{4}-\d{2}$/.test(opening.resetMonth || '')
        && /^\d{4}-\d{2}$/.test(opening.startMonth || '')
        && nextMonth(opening.resetMonth) !== opening.startMonth) {
      blockers.push('opening_months_not_consecutive');
    }
    if (!Array.isArray(opening.allocations) || !opening.allocations.length) {
      blockers.push('opening_allocations_missing');
    } else {
      const allocationIds = new Set();
      const carryingDebtNames = new Set(plan.decisions.debts
        .filter(debt => debt.strategy === 'carrying-debt')
        .map(debt => String(debt.categoryName || '').trim()));
      for (const item of opening.allocations) {
        const key = item.categoryId || `name:${item.categoryName}`;
        if (allocationIds.has(key)) blockers.push(`duplicate_opening_allocation:${key}`);
        allocationIds.add(key);
        if (item.approved !== true) blockers.push(`opening_allocation_not_approved:${key}`);
        if (!Number.isInteger(item.amount) || item.amount === 0) {
          blockers.push(`opening_allocation_invalid:${key}`);
        }
        if (!item.categoryId && !String(item.categoryName || '').trim()) {
          blockers.push(`opening_allocation_category_missing:${key}`);
        }
        if (Number(item.amount) < 0 && !carryingDebtNames.has(String(item.categoryName || '').trim())) {
          blockers.push(`negative_opening_allocation_not_debt:${key}`);
        }
      }
      if (/^\d{4}-\d{2}$/.test(opening.resetMonth || '')
          && opening.allocations.every(item => Number.isInteger(item.amount))) {
        openingTotals = {
          allocatedTotal: opening.allocations.reduce((sum, item) => sum + item.amount, 0),
          expectedTotal: openingOnBudgetTotal(dbPath, opening.resetMonth,
            desiredAccountScopes(plan, accountStates)),
        };
        const { allocatedTotal, expectedTotal } = openingTotals;
        if (allocatedTotal !== expectedTotal) {
          blockers.push(`opening_total_mismatch:${allocatedTotal}:${expectedTotal}`);
        }
      }
    }
  }
  return { blockers, totals: openingTotals };
}
function validatePlan(plan, dbPath) {
  /** @type {string[]} */
  const blockers = [];
  if (plan?.kind !== PLAN_KIND || plan?.version !== PLAN_VERSION) blockers.push('invalid_plan_header');
  if (plan?.source?.expectedMode !== 'tracking') blockers.push('source_mode_must_be_tracking');
  if (!plan?.approvals?.financialModel) blockers.push('financial_model_not_approved');
  if (!Array.isArray(plan?.decisions?.debts)) blockers.push('debt_decisions_missing');
  if (!Array.isArray(plan?.decisions?.templatePriorities)) blockers.push('template_priorities_missing');
  if (!Array.isArray(plan?.decisions?.dailyPool)) blockers.push('daily_pool_missing');
  if (!Array.isArray(plan?.decisions?.initialFunding)) blockers.push('initial_funding_missing');
  if (blockers.some(item => item.endsWith('_missing'))) return { ok: false, blockers, opening: null };

  const financial = captureFinancialSnapshot(dbPath, { excludeTransactionIds: planTransactionExceptions(plan) });
  const catalog = activeCatalog(dbPath);
  if (financial.mode !== plan.source.expectedMode) blockers.push('source_mode_changed');
  const negativeIds = new Set(financial.accounts.negativeOnBudget.map(account => account.id));
  const debtIds = new Set();
  for (const debt of plan.decisions.debts) {
    if (!negativeIds.has(debt.accountId)) blockers.push(`debt_account_not_negative:${debt.accountId}`);
    if (debtIds.has(debt.accountId)) blockers.push(`duplicate_debt_account:${debt.accountId}`);
    debtIds.add(debt.accountId);
    if (!debt.approved) blockers.push(`debt_not_approved:${debt.accountId}`);
    if (!ALLOWED_STRATEGIES.has(debt.strategy)) blockers.push(`debt_strategy_unresolved:${debt.accountId}`);
    if (debt.strategy === 'carrying-debt') {
      if (!String(debt.categoryGroupName || '').trim()) blockers.push(`debt_category_group_missing:${debt.accountId}`);
      if (!String(debt.categoryName || '').trim()) blockers.push(`debt_category_missing:${debt.accountId}`);
      if (debt.rollover !== true) blockers.push(`debt_rollover_required:${debt.accountId}`);
    }
  }
  for (const id of negativeIds) if (!debtIds.has(id)) blockers.push(`negative_account_unmapped:${id}`);

  blockers.push(...templatePlanBlockers(plan, catalog));


  const approvedPool = plan.decisions.dailyPool.filter(item => item.approved === true);
  if (!approvedPool.length) blockers.push('daily_pool_not_approved');
  const poolIds = new Set();
  for (const item of approvedPool) {
    if (!catalog.categoryIds.has(item.categoryId)) blockers.push(`daily_pool_category_missing:${item.categoryId}`);
    if (poolIds.has(item.categoryId)) blockers.push(`duplicate_daily_pool_category:${item.categoryId}`);
    poolIds.add(item.categoryId);
  }
  const fundingIds = new Set();
  for (const item of plan.decisions.initialFunding) {
    const key = item.categoryId || `name:${item.categoryName}`;
    if (fundingIds.has(key)) blockers.push(`duplicate_initial_funding:${key}`);
    fundingIds.add(key);
    if (item.approved !== true) blockers.push(`initial_funding_not_approved:${key}`);
    if (!Number.isInteger(item.amount) || item.amount < 0) blockers.push(`initial_funding_invalid:${key}`);
    if (!item.categoryId && !String(item.categoryName || '').trim()) blockers.push(`initial_funding_category_missing:${key}`);
  }
  const opening = openingPlanBlockers(plan, dbPath, financial.accounts.states);
  blockers.push(...opening.blockers);
  return { ok: blockers.length === 0, blockers, opening: opening.totals };
}

function nextMonth(month) {
  const [year, value] = String(month).split('-').map(Number);
  const date = new Date(Date.UTC(year, value, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function assertSafeWorkspace(workspace, sourceDb) {
  const resolved = path.resolve(workspace);
  const source = path.resolve(sourceDb);
  const forbidden = new Set([path.parse(resolved).root, os.homedir(), process.cwd(), path.dirname(source), source]);
  if (forbidden.has(resolved)) throw new Error(`workspace inseguro ou amplo demais: ${resolved}`);
  if (fs.existsSync(resolved)) throw new Error(`workspace já existe: ${resolved}`);
  return resolved;
}

async function createConsistentCopy(sourceDb, destinationDb) {
  const source = new Database(path.resolve(sourceDb), { readonly: true, fileMustExist: true });
  try { await source.backup(path.resolve(destinationDb)); }
  finally { source.close(); }
  const copy = new Database(path.resolve(destinationDb), { readonly: true, fileMustExist: true });
  try {
    const integrity = copy.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') throw new Error(`backup SQLite sem integridade: ${String(integrity)}`);
  } finally { copy.close(); }
  fs.chmodSync(destinationDb, 0o600);
  return { path: path.resolve(destinationDb), size: fs.statSync(destinationDb).size,
    sha256: sha256(fs.readFileSync(destinationDb)), integrity: 'ok' };
}

async function prepareWorkspace({ plan, sourceDb, workspace, apply = false, confirmation = '' }) {
  const validation = validatePlan(plan, sourceDb);
  const preview = {
    kind: REPORT_KIND, version: PLAN_VERSION, stage: 'prepare', at: new Date().toISOString(),
    applied: false, passed: validation.ok, blockers: validation.blockers,
    source: { mode: captureFinancialSnapshot(sourceDb).mode },
    opening: validation.opening,
  };
  if (!apply || !validation.ok) return preview;
  if (confirmation !== PREPARE_CONFIRMATION) {
    return { ...preview, passed: false, blockers: [...preview.blockers, 'confirmation_token_missing'] };
  }
  const resolvedWorkspace = assertSafeWorkspace(workspace, sourceDb);
  fs.mkdirSync(resolvedWorkspace, { recursive: false, mode: 0o700 });
  const copyPath = path.join(resolvedWorkspace, 'db.sqlite');
  const backup = await createConsistentCopy(sourceDb, copyPath);
  const exceptions = planTransactionExceptions(plan);
  const baseline = captureFinancialSnapshot(copyPath, { excludeTransactionIds: exceptions });
  const checkpoint = {
    kind: CHECKPOINT_KIND,
    version: PLAN_VERSION,
    createdAt: new Date().toISOString(),
    sourceDb: path.resolve(sourceDb),
    copy: backup,
    planSha256: valueHash(plan),
    transactionExceptions: exceptions,
    baseline,
  };
  writeJsonAtomic(path.join(resolvedWorkspace, 'plan.json'), plan);
  writeJsonAtomic(path.join(resolvedWorkspace, 'checkpoint.json'), checkpoint);
  const report = { ...preview, applied: true, workspace: resolvedWorkspace, backup,
    checkpoint: path.join(resolvedWorkspace, 'checkpoint.json') };
  writeJsonAtomic(path.join(resolvedWorkspace, 'prepare-report.json'), report);
  return report;
}

async function apiAccountFingerprint(api) {
  const accounts = (await api.getAccounts())
    .filter(account => account.closed !== true && account.closed !== 1);
  const compact = [];
  // `getAccountBalance()` sem cutoff usa hoje, enquanto o SQLite local também
  // contém transações futuras já lançadas. O fingerprint precisa comparar o
  // mesmo conjunto dos dois lados; 9999 inclui todo o ledger sem depender do
  // relógio do processo nem mudar na virada do dia.
  const ledgerEnd = new Date(9999, 11, 31);
  for (const account of accounts) {
    compact.push({
      id: account.id,
      offbudget: account.offbudget ? 1 : 0,
      balance: await api.getAccountBalance(account.id, ledgerEnd),
    });
  }
  compact.sort((left, right) => left.id.localeCompare(right.id, 'en'));
  return valueHash(compact);
}

function assertActualZip(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b
      || ![[0x03, 0x04], [0x05, 0x06], [0x07, 0x08]].some(signature =>
        buffer[2] === signature[0] && buffer[3] === signature[1])) {
    throw new Error('exportBudget não retornou um arquivo ZIP válido');
  }
  if (!buffer.includes(Buffer.from('db.sqlite')) || !buffer.includes(Buffer.from('metadata.json'))) {
    throw new Error('ZIP exportado não contém db.sqlite e metadata.json');
  }
}

function prepareNamedImportArchive(archive, budgetName) {
  const name = String(budgetName || '').trim();
  if (!name || name.length > 100 || /[\\/]/.test(name) || name.includes('\u0000')) {
    throw new Error('nome inválido para a cópia importada');
  }
  assertActualZip(archive);
  const zip = new AdmZip(archive);
  const entry = zip.getEntry('metadata.json');
  if (!entry || entry.isDirectory) throw new Error('ZIP sem metadata.json importável');
  let metadata;
  try { metadata = JSON.parse(entry.getData().toString('utf8')); }
  catch { throw new Error('metadata.json inválido no pacote'); }
  const sourceIdentity = {
    budgetName: metadata.budgetName || null,
    groupId: metadata.groupId || null,
    cloudFileId: metadata.cloudFileId || null,
  };
  metadata.id = `${String(metadata.id || 'budget')}-copy-${sha256(name).slice(0, 8)}`;
  metadata.budgetName = name;
  for (const key of ['cloudFileId', 'groupId', 'lastUploaded', 'encryptKeyId', 'lastSyncedTimestamp']) {
    delete metadata[key];
  }
  zip.updateFile('metadata.json', Buffer.from(JSON.stringify(metadata), 'utf8'));
  const buffer = zip.toBuffer();
  assertActualZip(buffer);
  return { buffer, metadata, sourceIdentity, sha256: sha256(buffer) };
}

function uniqueGroupId(budgets, name) {
  const ids = [...new Set((budgets || [])
    .filter(budget => budget?.name === name && typeof budget.groupId === 'string' && budget.groupId)
    .map(budget => budget.groupId))];
  if (ids.length !== 1) throw new Error(`esperado um Sync ID para "${name}", encontrados ${ids.length}`);
  return ids[0];
}

function uniqueRemoteGroupId(budgets, name) {
  return uniqueGroupId((budgets || []).filter(budget => budget?.state === 'remote'), name);
}

async function publishLoadedCopy({ api, budgetName, sourceBudgetName, confirmation }) {
  if (confirmation !== PUBLISH_CONFIRMATION) {
    throw new Error(`confirmação exigida: ${PUBLISH_CONFIRMATION}`);
  }
  const before = await api.getBudgets();
  const sourceGroupId = uniqueRemoteGroupId(before, sourceBudgetName);
  const existingRemote = before.filter(budget => budget?.state === 'remote' && budget?.name === budgetName);
  if (existingRemote.length) {
    const copyGroupId = uniqueRemoteGroupId(before, budgetName);
    if (copyGroupId === sourceGroupId) throw new Error('cópia remota possui o mesmo Sync ID da origem');
    return { sourceGroupId, copyGroupId, alreadyRemote: true };
  }
  const local = before.filter(budget => budget?.name === budgetName && budget?.id);
  if (local.length !== 1) throw new Error(`esperada uma cópia local para publicar, encontradas ${local.length}`);
  const send = api.internal?.send;
  if (typeof send !== 'function') throw new Error('SDK não expõe upload-budget para publicar a cópia');
  const staleGroupId = local[0].groupId;
  if (staleGroupId) {
    const remoteWithSameGroup = before.filter(budget =>
      budget?.state === 'remote' && budget?.groupId === staleGroupId);
    if (remoteWithSameGroup.length) {
      throw new Error(`Sync ID local já pertence a um arquivo remoto: ${staleGroupId}`);
    }
    // An interrupted/hidden first upload can leave cloud identity in local
    // metadata while the server no longer lists that file (for example, a
    // tombstoned files row). Clear only that local sync identity so Actual can
    // allocate a fresh cloud file and group on the supported upload path.
    await api.loadBudget(local[0].id);
    await send.call(api.internal, 'save-prefs', {
      cloudFileId: null,
      groupId: null,
      lastUploaded: null,
      lastSyncedTimestamp: null,
      encryptKeyId: null,
    });
  }
  // upload-budget with an explicit id loads that budget's prefs itself. The
  // SDK bootstrap leaves the configured source budget open, so close it first
  // to avoid either uploading the source or failing with "prefs already loaded".
  await send.call(api.internal, 'close-budget');
  const upload = await send.call(api.internal, 'upload-budget', { id: local[0].id });
  if (upload?.error) throw new Error(`falha ao publicar cópia: ${JSON.stringify(upload.error)}`);
  const after = await api.getBudgets();
  const copyGroupId = uniqueRemoteGroupId(after, budgetName);
  if (copyGroupId === sourceGroupId) throw new Error('cópia publicada recebeu o mesmo Sync ID da origem');
  return { sourceGroupId, copyGroupId, alreadyRemote: false };
}

async function importCopy({ plan, sourceDb, packageFile, budgetName, sourceBudgetName, api }) {
  const source = realExistingPath(sourceDb);
  if (source !== realExistingPath(plan.source?.dbPath || '')) {
    throw new Error('banco de origem não corresponde ao plano');
  }
  const validation = validatePlan(plan, source);
  if (!validation.ok) throw new Error(`plano bloqueado: ${validation.blockers.join(', ')}`);
  const before = captureFinancialSnapshot(source, {
    excludeTransactionIds: planTransactionExceptions(plan),
  });
  const preferences = await api.getPreferences();
  if (preferences?.budgetType !== 'tracking') {
    throw new Error(`orçamento carregado na API não está em Tracking: ${preferences?.budgetType || 'desconhecido'}`);
  }
  if (await apiAccountFingerprint(api) !== before.accounts.sha256) {
    throw new Error('orçamento carregado na API não corresponde ao banco de origem');
  }
  const existing = await api.getBudgets();
  if (existing.some(budget => budget?.name === budgetName)) {
    throw new Error(`já existe um budget chamado "${budgetName}"`);
  }
  const sourceGroupId = uniqueGroupId(existing, sourceBudgetName);
  const archive = prepareNamedImportArchive(fs.readFileSync(realExistingPath(packageFile)), budgetName);
  const imported = await api.importBudget(archive.buffer, {
    type: 'actual', filename: `${budgetName}.actual.zip`,
  });
  await api.sync();
  const importedPreferences = await api.getPreferences();
  if (importedPreferences?.budgetType !== 'tracking') {
    throw new Error(`cópia importada não preservou Tracking: ${importedPreferences?.budgetType || 'desconhecido'}`);
  }
  if (await apiAccountFingerprint(api) !== before.accounts.sha256) {
    throw new Error('cópia importada diverge das contas e saldos de origem');
  }
  const published = await publishLoadedCopy({
    api, budgetName, sourceBudgetName, confirmation: PUBLISH_CONFIRMATION,
  });
  const copyGroupId = published.copyGroupId;
  const after = captureFinancialSnapshot(source, {
    excludeTransactionIds: planTransactionExceptions(plan),
  });
  const checks = invariantChecks(before, after);
  if (Object.values(checks).some(ok => !ok)) {
    throw new Error(`origem mudou durante a importação: ${JSON.stringify(checks)}`);
  }
  return {
    kind: REPORT_KIND,
    version: PLAN_VERSION,
    stage: 'import-copy',
    at: new Date().toISOString(),
    passed: true,
    budgetName,
    localBudgetId: imported.id,
    sourceGroupId,
    copyGroupId,
    distinctSyncId: true,
    remote: true,
    packageSha256: archive.sha256,
    mode: importedPreferences.budgetType,
    checks,
    next: 'Troque somente a cópia para Envelope e execute verify --stage switched.',
  };
}

async function exportPackage({ plan, sourceDb, out, api }) {
  const source = realExistingPath(sourceDb);
  if (source !== realExistingPath(plan.source?.dbPath || '')) {
    throw new Error('banco de origem não corresponde ao plano');
  }
  if (!String(out).toLocaleLowerCase('en').endsWith('.zip')) {
    throw new Error('export-package exige saída com extensão .zip');
  }
  const validation = validatePlan(plan, source);
  if (!validation.ok) throw new Error(`plano bloqueado: ${validation.blockers.join(', ')}`);
  const before = captureFinancialSnapshot(source, {
    excludeTransactionIds: planTransactionExceptions(plan),
  });
  const preferences = await api.getPreferences();
  if (preferences?.budgetType !== 'tracking') {
    throw new Error(`orçamento carregado na API não está em Tracking: ${preferences?.budgetType || 'desconhecido'}`);
  }
  const apiAccountsSha256 = await apiAccountFingerprint(api);
  if (apiAccountsSha256 !== before.accounts.sha256) {
    throw new Error('orçamento carregado na API não corresponde ao banco de origem');
  }
  const archive = Buffer.from(await api.exportBudget());
  assertActualZip(archive);
  const after = captureFinancialSnapshot(source, {
    excludeTransactionIds: planTransactionExceptions(plan),
  });
  const checks = invariantChecks(before, after);
  if (Object.values(checks).some(ok => !ok)) {
    throw new Error(`origem mudou durante a exportação: ${JSON.stringify(checks)}`);
  }
  const output = writeBinaryAtomic(out, archive);
  return {
    kind: REPORT_KIND,
    version: PLAN_VERSION,
    stage: 'export-package',
    at: new Date().toISOString(),
    passed: true,
    output,
    size: archive.length,
    sha256: sha256(archive),
    planSha256: valueHash(plan),
    sourceMode: before.mode,
    checks,
    next: 'Importe como novo arquivo e confirme que recebeu um Sync ID diferente da origem.',
  };
}

function invariantChecks(baseline, current, { allowedOffbudgetIds = [] } = {}) {
  const allowed = new Set(allowedOffbudgetIds);
  const baselineStates = Array.isArray(baseline.accounts.states) ? baseline.accounts.states : null;
  const currentStates = Array.isArray(current.accounts.states) ? current.accounts.states : null;
  const accountsMatch = baselineStates && currentStates
    ? baselineStates.length === currentStates.length && baselineStates.every(before => {
      const after = currentStates.find(candidate => candidate.id === before.id);
      if (!after || after.balance !== before.balance) return false;
      return after.offbudget === before.offbudget
        || (allowed.has(before.id) && before.offbudget === 0 && after.offbudget === 1);
    })
    : baseline.accounts.sha256 === current.accounts.sha256;
  return {
    transactionsUnchanged: baseline.transactions.sha256 === current.transactions.sha256,
    accountBalancesUnchanged: accountsMatch,
    trackingBudgetPreserved: baseline.tracking.sha256 === current.tracking.sha256,
    sqliteIntegrity: current.integrity === 'ok',
  };
}

function hydrateCheckpointBaseline(checkpoint, baselineDbPath) {
  if (Array.isArray(checkpoint?.baseline?.accounts?.states)) return checkpoint;
  const baseline = captureFinancialSnapshot(baselineDbPath, {
    excludeTransactionIds: checkpoint?.transactionExceptions || [],
  });
  const legacy = checkpoint?.baseline;
  const matchesLegacy = legacy
    && legacy.mode === baseline.mode
    && legacy.accounts?.sha256 === baseline.accounts.sha256
    && legacy.transactions?.sha256 === baseline.transactions.sha256
    && legacy.tracking?.sha256 === baseline.tracking.sha256;
  if (!matchesLegacy) {
    throw new Error('checkpoint legado não corresponde ao banco-base preservado no workspace');
  }
  return { ...checkpoint, baseline };
}

function debtCategoryIds(plan, dbPath) {
  const names = new Set((plan.decisions.debts || [])
    .filter(debt => debt.strategy === 'carrying-debt')
    .map(debt => String(debt.categoryName || '').trim()).filter(Boolean));
  if (!names.size) return new Set();
  const db = new Database(path.resolve(dbPath), { readonly: true, fileMustExist: true });
  try {
    const rows = db.prepare(`SELECT id,name FROM categories WHERE tombstone=0`).all();
    return new Set(rows.filter(row => names.has(row.name)).map(row => row.id));
  } finally { db.close(); }
}

function validateSdkSnapshot(plan, sdkSnapshot, dbPath) {
  /** @type {string[]} */
  const blockers = [];
  if (sdkSnapshot?.mode !== 'envelope') blockers.push('sdk_snapshot_mode_not_envelope');
  if (sdkSnapshot?.available !== true) blockers.push('sdk_snapshot_unavailable');
  if (!Number.isFinite(sdkSnapshot?.toBudget)) blockers.push('sdk_to_budget_unavailable');
  else if (plan.policy?.requireZeroToBudget !== false && sdkSnapshot.toBudget !== 0) {
    blockers.push('sdk_to_budget_not_zero');
  } else if (sdkSnapshot.toBudget < 0) blockers.push('sdk_to_budget_negative');
  const categories = Array.isArray(sdkSnapshot?.categories) ? sdkSnapshot.categories : [];
  const debtIds = debtCategoryIds(plan, dbPath);
  for (const category of categories.filter(item => Number(item.balance) < 0)) {
    if (!debtIds.has(category.id) && plan.policy?.allowUnexpectedNegativeEnvelopes !== true) {
      blockers.push(`unexpected_negative_envelope:${category.id}`);
    }
  }
  const balanceById = new Map(categories.map(category => [category.id, Number(category.balance)]));
  for (const item of plan.decisions.dailyPool.filter(entry => entry.approved === true)) {
    if (!balanceById.has(item.categoryId)) blockers.push(`daily_pool_snapshot_missing:${item.categoryId}`);
    else if (balanceById.get(item.categoryId) < 0) blockers.push(`daily_pool_negative:${item.categoryId}`);
  }
  return blockers;
}

function flattenBudgetCategories(budgetMonth) {
  return (budgetMonth?.categoryGroups || []).flatMap(group => group.categories || []);
}

function expenseBudgetCategories(budgetMonth) {
  return (budgetMonth?.categoryGroups || []).flatMap(group => {
    if (group.is_income === true || group.is_income === 1) return [];
    return (group.categories || []).filter(category =>
      category.is_income !== true && category.is_income !== 1);
  });
}

function openingResetTargets(budgetMonth) {
  return expenseBudgetCategories(budgetMonth)
    .filter(category => Number(category.balance || 0) !== 0)
    .map(category => ({
      categoryId: category.id,
      categoryName: category.name,
      beforeBudgeted: Number(category.budgeted ?? category.allocated ?? 0),
      beforeBalance: Number(category.balance || 0),
      amount: Number(category.budgeted ?? category.allocated ?? 0) - Number(category.balance || 0),
    }));
}

function sdkSnapshotFromBudgetMonth(budgetMonth, month) {
  return {
    kind: 'actualplus-envelope-sdk-snapshot',
    at: new Date().toISOString(),
    month,
    mode: 'envelope',
    available: true,
    toBudget: Number(budgetMonth?.toBudget),
    categories: expenseBudgetCategories(budgetMonth).map(category => ({
      id: category.id,
      name: category.name,
      balance: Number(category.balance || 0),
      budgeted: Number(category.budgeted ?? category.allocated ?? 0),
      spent: Number(category.spent || 0),
    })),
  };
}

function uniqueCategory(categories, item) {
  const matches = item.categoryId
    ? categories.filter(category => category.id === item.categoryId)
    : categories.filter(category => category.name === item.categoryName);
  if (matches.length !== 1) {
    throw new Error(`esperada uma categoria para ${item.categoryId || item.categoryName}, encontradas ${matches.length}`);
  }
  if (item.categoryName && matches[0].name !== item.categoryName) {
    throw new Error(`nome da categoria diverge para ${item.categoryId}: ${matches[0].name}`);
  }
  return matches[0];
}

async function ensureCarryingDebtCategories({ plan, month, api, operations }) {
  const groups = await api.getCategoryGroups();
  let categories = await api.getCategories();
  const groupByName = new Map(groups.map(group => [group.name, group]));
  const debtCategoryByAccount = new Map();
  for (const debt of plan.decisions.debts.filter(item => item.strategy === 'carrying-debt')) {
    let group = groupByName.get(debt.categoryGroupName);
    if (!group) {
      const id = await api.createCategoryGroup({
        name: debt.categoryGroupName, is_income: false, hidden: false,
      });
      group = { id, name: debt.categoryGroupName };
      groupByName.set(group.name, group);
      operations.push({ type: 'createDebtGroup', id, name: debt.categoryGroupName });
    }
    const matches = categories.filter(category => category.name === debt.categoryName);
    if (matches.length > 1) throw new Error(`categoria de dívida ambígua: ${debt.categoryName}`);
    let category = matches[0];
    if (!category) {
      const id = await api.createCategory({
        name: debt.categoryName, group_id: group.id, is_income: false, hidden: false,
      });
      category = { id, name: debt.categoryName, group_id: group.id };
      categories = [...categories, category];
      operations.push({ type: 'createDebtCategory', id, name: debt.categoryName });
    }
    debtCategoryByAccount.set(debt.accountId, category.id);
    await api.setBudgetCarryover(month, category.id, true);
    operations.push({ type: 'setDebtCarryover', categoryId: category.id, month });
  }
  return { categories, debtCategoryByAccount };
}

async function applyApprovedPlan({ plan, month, api, updateDailyPool = async (_pool) => null }) {
  // O SDK interpreta `hidden: true` como "somente ocultos", não "incluir
  // ocultos". Sem filtro ele retorna o catálogo completo e permite reutilizar
  // grupos/categorias existentes em vez de criar duplicatas.
  const groups = await api.getCategoryGroups();
  let categories = await api.getCategories();
  const operations = [];
  const categoryByName = () => new Map(categories.map(category => [category.name, category]));
  const groupByName = new Map(groups.map(group => [group.name, group]));
  const debtCategoryByAccount = new Map();
  const funding = plan.decisions.initialFunding || [];

  // A nota é a fonte da prioridade; o plano só a aprovou. Confere na CÓPIA,
  // antes da primeira escrita — nota editada depois do scaffold, ou que não foi
  // colada no orçamento de origem, bloqueia em vez de ser reescrita.
  const priorityBlockers = [];
  for (const item of plan.decisions.templatePriorities) {
    const note = (await api.getNote(item.categoryId))?.note || '';
    priorityBlockers.push(...templatePriorityBlockers(item.categoryId, note, item.approvedPriority));
  }
  if (priorityBlockers.length) {
    throw new Error(`prioridade de template diverge do plano: ${priorityBlockers.join(', ')}`);
  }

  // O financiamento precisa ser validado antes da primeira escrita. Categorias de
  // dívida ainda inexistentes podem participar do plano, com alocação atual zero.
  if (funding.length) {
    const before = await api.getBudgetMonth(month);
    const budgetCategories = flattenBudgetCategories(before);
    const allocatedById = new Map(budgetCategories.map(category =>
      [category.id, Number(category.budgeted || category.allocated || 0)]));
    const plannedDebtNames = new Set(plan.decisions.debts
      .filter(item => item.strategy === 'carrying-debt')
      .map(item => String(item.categoryName || '').trim()).filter(Boolean));
    const delta = funding.reduce((sum, item) => {
      const category = item.categoryId
        ? categories.find(candidate => candidate.id === item.categoryId)
        : categoryByName().get(item.categoryName);
      if (!category && !plannedDebtNames.has(String(item.categoryName || '').trim())) {
        throw new Error(`categoria do financiamento inicial não existe: ${item.categoryId || item.categoryName}`);
      }
      const allocated = category ? allocatedById.get(category.id) || 0 : 0;
      return sum + item.amount - allocated;
    }, 0);
    const projectedToBudget = Number(before.toBudget) - delta;
    if (projectedToBudget < 0) throw new Error(`financiamento excede To Budget em ${Math.abs(projectedToBudget)} centavos`);
    if (plan.policy?.requireZeroToBudget !== false && projectedToBudget !== 0) {
      throw new Error(`financiamento deixa To Budget em ${projectedToBudget} centavos; esperado 0`);
    }
  }

  for (const debt of plan.decisions.debts.filter(item => item.strategy === 'carrying-debt')) {
    let group = groupByName.get(debt.categoryGroupName);
    if (!group) {
      const id = await api.createCategoryGroup({ name: debt.categoryGroupName, is_income: false, hidden: false });
      group = { id, name: debt.categoryGroupName };
      groupByName.set(group.name, group);
      operations.push({ type: 'createDebtGroup', id, name: debt.categoryGroupName });
    }
    let category = categoryByName().get(debt.categoryName);
    if (!category) {
      const id = await api.createCategory({ name: debt.categoryName, group_id: group.id,
        is_income: false, hidden: false });
      category = { id, name: debt.categoryName, group_id: group.id };
      categories = [...categories, category];
      operations.push({ type: 'createDebtCategory', id, name: debt.categoryName });
    }
    debtCategoryByAccount.set(debt.accountId, category.id);
    await api.setBudgetCarryover(month, category.id, true);
    operations.push({ type: 'setDebtCarryover', categoryId: category.id, month });
    for (const transactionId of debt.allowedTransactionIds || []) {
      await api.updateTransaction(transactionId, { category: category.id });
      operations.push({ type: 'categorizeDebtTransaction', transactionId, categoryId: category.id });
    }
  }

  if (funding.length) {
    const resolved = funding.map(item => {
      const category = item.categoryId
        ? categories.find(candidate => candidate.id === item.categoryId)
        : categoryByName().get(item.categoryName);
      if (!category) throw new Error(`categoria do financiamento inicial não existe: ${item.categoryId || item.categoryName}`);
      return { ...item, categoryId: category.id };
    });
    await api.batchBudgetUpdates(async () => {
      for (const item of resolved) await api.setBudgetAmount(month, item.categoryId, item.amount);
    });
    operations.push(...resolved.map(item => ({ type: 'setInitialFunding', categoryId: item.categoryId,
      month, amount: item.amount })));
  }

  await api.sync();
  const approvedPool = plan.decisions.dailyPool.filter(item => item.approved === true)
    .map(item => ({ id: item.categoryId, rotulo: item.categoryName }));
  await updateDailyPool(approvedPool);
  operations.push({ type: 'setDailyPool', categoryIds: approvedPool.map(item => item.id) });
  return { operations, debtCategoryByAccount: Object.fromEntries(debtCategoryByAccount) };
}

/**
 * Grava uma mudança no `parameters.json` vivo pelo mesmo caminho da página de
 * Configuração (validação + recarga), com cópia do arquivo anterior no
 * workspace — a primeira cópia de cada etapa vence, para o rollback achar o
 * estado de antes da migração.
 * @param {string} workspace @param {string} backupName @param {(data:any) => any} change
 * @param {string} what nome da mudança para a mensagem de erro
 */
function editParameters(workspace, backupName, change, what) {
  const { loadParameters, parametersFile } = require('../lib/parameters.js');
  const { applyEdit } = require('../config/config-editor.js');
  const loaded = loadParameters();
  if (!loaded.data) throw new Error(`parameters.json indisponível: ${loaded.error}`);
  const backup = path.join(path.resolve(workspace), backupName);
  if (!fs.existsSync(backup)) {
    fs.copyFileSync(parametersFile(), backup, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(backup, 0o600);
  }
  const result = applyEdit(change(loaded.data));
  if (!result.ok) throw new Error(`${what} inválido: ${JSON.stringify(result.errors)}`);
  return { backup, restartNeeded: result.restartNeeded };
}

function updateParametersDailyPool(pool, workspace) {
  const result = editParameters(workspace, 'parameters.before-apply.json',
    data => ({ ...data, categorias: { ...data.categorias, envelopeDiario: pool } }), 'pool diário');
  return { ...result, count: pool.length };
}

function updateParametersEnvelopeStart(month, workspace) {
  const result = editParameters(workspace, 'parameters.before-finalize.json',
    data => ({ ...data, actual: { ...data.actual, envelopeDesde: month } }), 'início do Envelope');
  return { ...result, envelopeStart: month };
}

async function applyPlanToConfiguredBudget({
  plan, checkpoint, dbPath, workspace, month, confirmation, api: suppliedApi = null,
}) {
  const target = realExistingPath(dbPath);
  const source = realExistingPath(plan.source.dbPath);
  const production = target === source;
  const requiredConfirmation = production ? PRODUCTION_APPLY_CONFIRMATION : APPLY_CONFIRMATION;
  if (confirmation !== requiredConfirmation) throw new Error(`confirmação exigida: ${requiredConfirmation}`);
  if (production && plan.approvals?.homologation !== true) {
    throw new Error('aprovação da homologação ausente no plano');
  }
  if (production && plan.approvals?.production !== true) throw new Error('aprovação de produção ausente no plano');
  if (checkpoint.planSha256 !== valueHash(plan)) throw new Error('checkpoint não corresponde ao plano');
  if (captureFinancialSnapshot(target).mode !== 'envelope') throw new Error('destino ainda não está em Envelope');
  const before = captureFinancialSnapshot(target, { excludeTransactionIds: planTransactionExceptions(plan) });
  const { findBudgetDbPath } = require('../actual/db.js');
  const { loadActualAPI, shutdown } = require('../actual/sdk.js');
  if (!suppliedApi && realExistingPath(findBudgetDbPath()) !== target) {
    throw new Error('AB_DIRECT_DB_PATH/config não aponta para o --db informado');
  }
  const api = suppliedApi || await loadActualAPI();
  try {
    if (await apiAccountFingerprint(api) !== before.accounts.sha256) {
      throw new Error('budget carregado na API não corresponde ao banco de destino');
    }
    const result = await applyApprovedPlan({ plan, month, api,
      updateDailyPool: async pool => updateParametersDailyPool(pool, workspace) });
    const after = captureFinancialSnapshot(target, { excludeTransactionIds: planTransactionExceptions(plan) });
    const invariants = {
      accountBalancesUnchanged: before.accounts.sha256 === after.accounts.sha256,
      trackingBudgetPreserved: before.tracking.sha256 === after.tracking.sha256,
    };
    if (Object.values(invariants).some(ok => !ok)) {
      throw new Error(`invariante financeiro violado: ${JSON.stringify(invariants)}`);
    }
    return { kind: REPORT_KIND, version: PLAN_VERSION, stage: 'apply-plan', at: new Date().toISOString(),
      passed: true, production, month, invariants, operations: result.operations };
  } finally {
    if (!suppliedApi) await shutdown();
  }
}

async function finalizeEnvelopeOpening({
  plan, checkpoint, dbPath, api, sourceGroupId, copyGroupId, confirmation,
  recordEnvelopeStart = async (_month) => null,
}) {
  if (confirmation !== FINALIZE_CONFIRMATION) {
    throw new Error(`confirmação exigida: ${FINALIZE_CONFIRMATION}`);
  }
  if (!copyGroupId || copyGroupId === sourceGroupId) {
    throw new Error('Sync ID da cópia ausente ou igual ao da origem');
  }
  if (checkpoint.planSha256 !== valueHash(plan)) throw new Error('checkpoint não corresponde ao plano');
  const validation = validatePlan(plan, plan.source.dbPath);
  if (!validation.ok) throw new Error(`plano bloqueado: ${validation.blockers.join(', ')}`);
  const opening = plan.decisions.opening;
  if (!opening) throw new Error('plano não contém abertura do Envelope');

  const target = realExistingPath(dbPath);
  if (target === realExistingPath(plan.source.dbPath)) {
    throw new Error('finalização da abertura só pode ser executada em uma cópia');
  }
  const before = captureFinancialSnapshot(target, {
    excludeTransactionIds: checkpoint.transactionExceptions || planTransactionExceptions(plan),
  });
  if (before.mode !== 'envelope') throw new Error(`cópia não está em Envelope: ${before.mode}`);
  if (await apiAccountFingerprint(api) !== before.accounts.sha256) {
    throw new Error('budget carregado na API não corresponde ao banco da cópia');
  }
  const preferences = await api.getPreferences();
  if (preferences?.budgetType !== 'envelope') throw new Error('API não está carregada na cópia Envelope');

  const apiAccounts = await api.getAccounts();
  const apiAccountById = new Map(apiAccounts.map(account => [account.id, account]));
  const copyAccountIds = new Set(before.accounts.states.map(account => account.id));
  for (const debt of plan.decisions.debts) {
    if (!copyAccountIds.has(debt.accountId) || !apiAccountById.has(debt.accountId)) {
      throw new Error(`conta da decisão não existe na cópia: ${debt.accountId}`);
    }
  }
  const desiredScopes = desiredAccountScopes(plan, before.accounts.states);
  const openingTotal = opening.allocations.reduce((sum, item) => sum + item.amount, 0);
  const projectedOnBudgetNet = openingOnBudgetTotal(target, opening.resetMonth, desiredScopes);
  if (openingTotal !== projectedOnBudgetNet) {
    throw new Error(`abertura soma ${openingTotal}, mas as contas on-budget somam ${projectedOnBudgetNet}`);
  }

  const operations = [];
  for (const [accountId, desired] of desiredScopes) {
    const account = apiAccountById.get(accountId);
    const current = account?.offbudget ? 1 : 0;
    if (current !== desired) {
      await api.updateAccount(accountId, { offbudget: desired === 1 });
      operations.push({
        type: desired === 1 ? 'moveAccountOffBudget' : 'moveAccountOnBudget', accountId,
      });
    }
  }
  await api.sync();
  const ensured = await ensureCarryingDebtCategories({
    plan, month: opening.startMonth, api, operations,
  });
  await api.sync();

  const resetBefore = await api.getBudgetMonth(opening.resetMonth);
  const resetTargets = openingResetTargets(resetBefore);
  if (resetTargets.length) {
    await api.batchBudgetUpdates(async () => {
      for (const item of resetTargets) {
        await api.setBudgetAmount(opening.resetMonth, item.categoryId, item.amount);
      }
    });
    operations.push(...resetTargets.map(item => ({
      type: 'resetCategoryBalance', month: opening.resetMonth,
      categoryId: item.categoryId, amount: item.amount,
    })));
  }
  await api.sync();
  const resetAfter = await api.getBudgetMonth(opening.resetMonth);
  const remainingResetBalances = expenseBudgetCategories(resetAfter)
    .filter(category => Number(category.balance || 0) !== 0);
  if (remainingResetBalances.length) {
    throw new Error(`reset não zerou ${remainingResetBalances.length} categorias em ${opening.resetMonth}`);
  }

  const startBefore = await api.getBudgetMonth(opening.startMonth);
  if (Number(startBefore.toBudget) !== openingTotal) {
    throw new Error(`To Budget inicial é ${Number(startBefore.toBudget)}, esperado ${openingTotal}`);
  }
  const resolved = opening.allocations.map(item => {
    const category = uniqueCategory(ensured.categories, item);
    const budgetCategory = uniqueCategory(flattenBudgetCategories(startBefore), {
      categoryId: category.id, categoryName: category.name,
    });
    const currentBudgeted = Number(budgetCategory.budgeted ?? budgetCategory.allocated ?? 0);
    const currentBalance = Number(budgetCategory.balance || 0);
    return {
      ...item,
      categoryId: category.id,
      currentBudgeted,
      expectedBalance: currentBalance + item.amount - currentBudgeted,
    };
  });
  await api.batchBudgetUpdates(async () => {
    for (const item of resolved) {
      await api.setBudgetAmount(opening.startMonth, item.categoryId, item.amount);
    }
  });
  operations.push(...resolved.map(item => ({
    type: 'setOpeningAllocation', month: opening.startMonth,
    categoryId: item.categoryId, amount: item.amount,
  })));
  await api.sync();

  const finalMonth = await api.getBudgetMonth(opening.startMonth);
  const finalCategories = flattenBudgetCategories(finalMonth);
  for (const item of resolved) {
    const category = uniqueCategory(finalCategories, { categoryId: item.categoryId });
    const budgeted = Number(category.budgeted ?? category.allocated ?? 0);
    if (budgeted !== item.amount) {
      throw new Error(`alocação final diverge em ${category.name}: ${budgeted}, esperado ${item.amount}`);
    }
    if (Number(category.balance || 0) !== item.expectedBalance) {
      throw new Error(`saldo final diverge em ${category.name}: ${Number(category.balance || 0)}, esperado ${item.expectedBalance}`);
    }
  }
  const sdkSnapshot = sdkSnapshotFromBudgetMonth(finalMonth, opening.startMonth);
  const after = captureFinancialSnapshot(target, {
    excludeTransactionIds: checkpoint.transactionExceptions || planTransactionExceptions(plan),
  });
  const invariants = {
    transactionsUnchanged: before.transactions.sha256 === after.transactions.sha256,
    accountBalancesUnchanged: before.accounts.balancesSha256 === after.accounts.balancesSha256,
    trackingBudgetPreserved: before.tracking.sha256 === after.tracking.sha256,
  };
  if (Object.values(invariants).some(ok => !ok)) {
    throw new Error(`invariante financeiro violado: ${JSON.stringify(invariants)}`);
  }
  const verified = verifyStage({
    plan, checkpoint, dbPath: target, stage: 'funded', sdkSnapshot,
  });
  if (!verified.passed) throw new Error(`cópia falhou no gate funded: ${verified.blockers.join(', ')}`);
  // Só depois de tudo conferido: o mês de corte agora guarda o artefato da
  // abertura, e a fronteira faz o Actual+ lê-lo como mês sem orçado.
  const envelopeStart = await recordEnvelopeStart(opening.startMonth);
  return {
    ...verified,
    envelopeStart,
    sourceGroupId,
    copyGroupId,
    distinctSyncId: true,
    resetMonth: opening.resetMonth,
    startMonth: opening.startMonth,
    openingTotal,
    resetCategories: resetTargets.length,
    allocations: resolved.map(item => ({
      categoryId: item.categoryId,
      categoryName: item.categoryName,
      amount: item.amount,
      balance: item.expectedBalance,
    })),
    invariants,
    operations,
    sdkSnapshot,
  };
}

function verifyStage({ plan, checkpoint, dbPath, stage, sdkSnapshot = null }) {
  const current = captureFinancialSnapshot(dbPath, {
    excludeTransactionIds: checkpoint.transactionExceptions || planTransactionExceptions(plan),
  });
  const allowedOffbudgetIds = (plan.decisions?.debts || [])
    .filter(debt => debt.approved === true && debt.strategy === 'move-off-budget')
    .map(debt => debt.accountId);
  const checks = invariantChecks(checkpoint.baseline, current, { allowedOffbudgetIds });
  const baselineScope = new Map((checkpoint.baseline.accounts.states || [])
    .map(account => [account.id, account.offbudget]));
  const currentScope = new Map((current.accounts.states || [])
    .map(account => [account.id, account.offbudget]));
  checks.accountScopesApproved = (plan.decisions?.debts || []).every(debt => {
    const before = baselineScope.get(debt.accountId);
    const after = currentScope.get(debt.accountId);
    if (before === undefined || after === undefined) return false;
    return debt.strategy === 'move-off-budget' ? before === 0 && after === 1 : after === before;
  });
  /** @type {string[]} */
  const blockers = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
  const expectedMode = stage === 'rollback' || stage === 'tracking' ? 'tracking' : 'envelope';
  if (current.mode !== expectedMode) blockers.push(`unexpected_mode:${current.mode}`);
  if (stage === 'funded') {
    if (current.envelope.rows === 0) blockers.push('envelope_budget_rows_missing');
    if (!sdkSnapshot) blockers.push('sdk_snapshot_required');
    else blockers.push(...validateSdkSnapshot(plan, sdkSnapshot, dbPath));
  }
  const report = {
    kind: REPORT_KIND, version: PLAN_VERSION, stage, at: new Date().toISOString(),
    passed: blockers.length === 0, blockers, checks,
    budget: { mode: current.mode, envelopeRows: current.envelope.rows, envelopeMonths: current.envelope.months },
  };
  return report;
}

async function switchLoadedCopyToEnvelope({
  plan, checkpoint, dbPath, api, sourceGroupId, copyGroupId, confirmation,
}) {
  if (confirmation !== SWITCH_CONFIRMATION) {
    throw new Error(`confirmação exigida: ${SWITCH_CONFIRMATION}`);
  }
  if (!copyGroupId || copyGroupId === sourceGroupId) {
    throw new Error('Sync ID da cópia ausente ou igual ao da origem');
  }
  if (checkpoint.planSha256 !== valueHash(plan)) throw new Error('checkpoint não corresponde ao plano');
  const target = realExistingPath(dbPath);
  const before = captureFinancialSnapshot(target, {
    excludeTransactionIds: planTransactionExceptions(plan),
  });
  if (before.mode !== 'tracking') throw new Error(`cópia não está em Tracking: ${before.mode}`);
  if (await apiAccountFingerprint(api) !== before.accounts.sha256) {
    throw new Error('budget carregado na API não corresponde ao banco da cópia');
  }
  const accounts = await api.getAccounts();
  const byId = new Map(accounts.map(account => [account.id, account]));
  const operations = [];
  for (const debt of plan.decisions.debts || []) {
    const account = byId.get(debt.accountId);
    if (!account) throw new Error(`conta da decisão não existe na cópia: ${debt.accountId}`);
    if (debt.strategy === 'move-off-budget') {
      if (!account.offbudget) {
        await api.updateAccount(debt.accountId, { offbudget: true });
        operations.push({ type: 'moveAccountOffBudget', accountId: debt.accountId });
      }
    } else if (account.offbudget) {
      throw new Error(`conta que deve permanecer on-budget está off-budget: ${debt.accountId}`);
    }
  }
  await api.sync();
  const send = api.internal?.send;
  if (typeof send !== 'function') {
    throw new Error('SDK não expõe o RPC sincronizado de preferências; use a interface para trocar o modo');
  }
  await send.call(api.internal, 'preferences/save', { id: 'budgetType', value: 'envelope' });
  await api.sync();
  const preferences = await api.getPreferences();
  if (preferences?.budgetType !== 'envelope') throw new Error('troca para Envelope não foi confirmada pela API');
  operations.push({ type: 'switchBudgetMode', from: 'tracking', to: 'envelope' });
  const report = verifyStage({ plan, checkpoint, dbPath: target, stage: 'switched' });
  if (!report.passed) throw new Error(`cópia falhou no gate switched: ${report.blockers.join(', ')}`);
  return {
    ...report,
    sourceGroupId,
    copyGroupId,
    distinctSyncId: true,
    operations,
  };
}

async function captureSdkSnapshot(month) {
  const { loadBudgetContext } = require('../actual/budget-semantics.js');
  const { shutdown } = require('../actual/sdk.js');
  try {
    const context = await loadBudgetContext([month]);
    const snapshot = context.snapshots.get(month);
    return {
      kind: 'actualplus-envelope-sdk-snapshot', at: new Date().toISOString(), month,
      mode: context.mode,
      available: snapshot?.available === true,
      toBudget: snapshot?.toBudget ?? null,
      categories: (snapshot?.categories || []).map(category => ({ id: category.id, balance: category.balance })),
    };
  } finally { await shutdown(); }
}

function argParser(argv) {
  const [command = 'help', ...args] = argv;
  const value = (flag, fallback = '') => {
    const index = args.indexOf(flag);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
  };
  return { command, args, value, has: flag => args.includes(flag) };
}

function usage() {
  return `Automação supervisionada Tracking -> Envelope\n\n` +
    `  scaffold --db <db.sqlite> [--out <plan.json>]\n` +
    `  prepare --plan <plan.json> --workspace <dir> [--apply --confirm ${PREPARE_CONFIRMATION}]\n` +
    `  export-package --plan <plan.json> --out <arquivo.actual.zip>\n` +
    `  import-copy --plan <plan.json> --package <arquivo.actual.zip> --name <nome> [--source-name <nome>]\n` +
    `  publish-copy --name <nome> [--source-name <nome>] --confirm ${PUBLISH_CONFIRMATION}\n` +
    `  switch-copy --plan <plan.json> --workspace <dir> --name <nome> --confirm ${SWITCH_CONFIRMATION}\n` +
    `  apply-plan --plan <plan.json> --workspace <dir> (--name <cópia>|--db <db.sqlite>) --month YYYY-MM --apply --confirm ${APPLY_CONFIRMATION}\n` +
    `  finalize-opening --plan <plan.json> --workspace <dir> --name <cópia> --confirm ${FINALIZE_CONFIRMATION}\n` +
    `  audit-copy --plan <plan.json> --workspace <dir> --name <cópia> [--report <funded.json>]\n` +
    `  snapshot --month YYYY-MM --out <snapshot.json>\n` +
    `  verify --plan <plan.json> --workspace <dir> --db <db.sqlite> --stage switched|funded|rollback [--snapshot <json>] [--out <report.json>]\n\n` +
    `prepare é dry-run por padrão. Comandos de mutação exigem confirmação e uma cópia com Sync ID distinto.\n`;
}

async function main(argv = process.argv.slice(2)) {
  const cli = argParser(argv);
  if (cli.command === 'help' || cli.has('--help')) {
    process.stdout.write(usage());
    return;
  }
  if (cli.command === 'scaffold') {
    const dbPath = cli.value('--db');
    if (!dbPath) throw new Error('scaffold exige --db <db.sqlite>');
    const plan = scaffoldPlan(dbPath);
    const out = cli.value('--out');
    if (out) writeJsonAtomic(out, plan);
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
    return;
  }
  if (cli.command === 'prepare') {
    const planFile = cli.value('--plan');
    const workspace = cli.value('--workspace');
    if (!planFile || !workspace) throw new Error('prepare exige --plan e --workspace');
    const plan = loadJson(planFile);
    const sourceDb = path.resolve(cli.value('--db', plan.source?.dbPath || ''));
    const result = await prepareWorkspace({ plan, sourceDb, workspace,
      apply: cli.has('--apply'), confirmation: cli.value('--confirm') });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!result.passed) process.exitCode = 2;
    return;
  }
  if (cli.command === 'snapshot') {
    const month = cli.value('--month');
    const out = cli.value('--out');
    if (!/^\d{4}-\d{2}$/.test(month) || !out) throw new Error('snapshot exige --month YYYY-MM e --out');
    const result = await captureSdkSnapshot(month);
    writeJsonAtomic(out, result);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  if (cli.command === 'export-package') {
    const planFile = cli.value('--plan');
    const out = cli.value('--out');
    if (!planFile || !out) throw new Error('export-package exige --plan e --out <arquivo.zip>');
    const plan = loadJson(planFile);
    const sourceDb = path.resolve(cli.value('--db', plan.source?.dbPath || ''));
    const { loadActualAPI: loadImportActualAPI, shutdown: shutdownImportAPI } = require('../actual/sdk.js');
    const api = await loadImportActualAPI();
    try {
      const report = await exportPackage({ plan, sourceDb, out, api });
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } finally { await shutdownImportAPI(); }
    return;
  }
  if (cli.command === 'import-copy') {
    const planFile = cli.value('--plan');
    const packageFile = cli.value('--package');
    const budgetName = cli.value('--name');
    if (!planFile || !packageFile || !budgetName) {
      throw new Error('import-copy exige --plan, --package e --name');
    }
    const plan = loadJson(planFile);
    const sourceDb = path.resolve(cli.value('--db', plan.source?.dbPath || ''));
    const importConfig = require('../config/config.js');
    const sourceBudgetName = cli.value('--source-name', importConfig.actualBudget.budgetName);
    if (!sourceBudgetName) throw new Error('import-copy exige --source-name quando budgetName não está configurado');
    const { loadActualAPI, shutdown } = require('../actual/sdk.js');
    const api = await loadActualAPI();
    try {
      const report = await importCopy({ plan, sourceDb, packageFile, budgetName, sourceBudgetName, api });
      const out = cli.value('--out');
      if (out) writeJsonAtomic(out, report);
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } finally { await shutdown(); }
    return;
  }
  if (cli.command === 'switch-copy') {
    const planFile = cli.value('--plan');
    const workspace = cli.value('--workspace');
    const budgetName = cli.value('--name');
    if (!planFile || !workspace || !budgetName) {
      throw new Error('switch-copy exige --plan, --workspace e --name');
    }
    const plan = loadJson(planFile);
    const resolvedWorkspace = path.resolve(workspace);
    const checkpoint = hydrateCheckpointBaseline(
      loadJson(path.join(resolvedWorkspace, 'checkpoint.json')),
      path.join(resolvedWorkspace, 'db.sqlite'),
    );
    const switchConfig = require('../config/config.js');
    const sourceBudgetName = cli.value('--source-name', switchConfig.actualBudget.budgetName);
    const { loadActualAPI: loadSwitchAPI, shutdown: shutdownSwitchAPI } = require('../actual/sdk.js');
    const api = await loadSwitchAPI();
    try {
      const budgets = await api.getBudgets();
      const sourceGroupId = uniqueGroupId(budgets, sourceBudgetName);
      const copyGroupId = uniqueGroupId(budgets, budgetName);
      if (copyGroupId === sourceGroupId) throw new Error('cópia e origem possuem o mesmo Sync ID');
      await api.downloadBudget(copyGroupId);
      const loaded = await api.getBudgets();
      const local = loaded.filter(budget => budget.groupId === copyGroupId && budget.id);
      if (local.length !== 1) throw new Error(`esperado um arquivo local para a cópia, encontrados ${local.length}`);
      await api.loadBudget(local[0].id);
      const dbPath = path.join(switchConfig.actualBudget.dataDir, local[0].id, 'db.sqlite');
      const report = await switchLoadedCopyToEnvelope({
        plan, checkpoint, dbPath, api, sourceGroupId, copyGroupId,
        confirmation: cli.value('--confirm'),
      });
      const out = cli.value('--out', path.join(resolvedWorkspace, 'switched.json'));
      writeJsonAtomic(out, report);
      process.stdout.write(`${JSON.stringify({ ...report, dbPath }, null, 2)}\n`);
    } finally { await shutdownSwitchAPI(); }
    return;
  }
  if (cli.command === 'publish-copy') {
    const budgetName = cli.value('--name');
    if (!budgetName) throw new Error('publish-copy exige --name');
    const publishConfig = require('../config/config.js');
    const sourceBudgetName = cli.value('--source-name', publishConfig.actualBudget.budgetName);
    const { loadActualAPI: loadPublishAPI, shutdown: shutdownPublishAPI } = require('../actual/sdk.js');
    const api = await loadPublishAPI();
    try {
      const result = await publishLoadedCopy({
        api, budgetName, sourceBudgetName, confirmation: cli.value('--confirm'),
      });
      process.stdout.write(`${JSON.stringify({
        kind: REPORT_KIND, version: PLAN_VERSION, stage: 'publish-copy',
        at: new Date().toISOString(), passed: true, budgetName, remote: true,
        distinctSyncId: result.copyGroupId !== result.sourceGroupId, ...result,
      }, null, 2)}\n`);
    } finally { await shutdownPublishAPI(); }
    return;
  }
  if (cli.command === 'apply-plan') {
    const planFile = cli.value('--plan');
    const workspace = cli.value('--workspace');
    let dbPath = cli.value('--db');
    const budgetName = cli.value('--name');
    const month = cli.value('--month');
    if (!planFile || !workspace || (!dbPath && !budgetName) || !/^\d{4}-\d{2}$/.test(month)) {
      throw new Error('apply-plan exige --plan, --workspace, --month e --name ou --db');
    }
    if (!cli.has('--apply')) throw new Error('apply-plan só executa com --apply explícito');
    const plan = loadJson(planFile);
    const resolvedWorkspace = path.resolve(workspace);
    const checkpoint = hydrateCheckpointBaseline(
      loadJson(path.join(resolvedWorkspace, 'checkpoint.json')),
      path.join(resolvedWorkspace, 'db.sqlite'),
    );
    let api = null;
    let shutdown = null;
    let targetIdentity = null;
    if (budgetName) {
      const applyConfig = require('../config/config.js');
      const sourceBudgetName = cli.value('--source-name', applyConfig.actualBudget.budgetName);
      const sdk = require('../actual/sdk.js');
      shutdown = sdk.shutdown;
      api = await sdk.loadActualAPI();
      const budgets = await api.getBudgets();
      const sourceGroupId = uniqueGroupId(budgets, sourceBudgetName);
      const copyGroupId = uniqueGroupId(budgets, budgetName);
      if (copyGroupId === sourceGroupId) throw new Error('cópia e origem possuem o mesmo Sync ID');
      await api.downloadBudget(copyGroupId);
      const loaded = await api.getBudgets();
      const local = loaded.filter(budget => budget.groupId === copyGroupId && budget.id);
      if (local.length !== 1) throw new Error(`esperado um arquivo local para a cópia, encontrados ${local.length}`);
      await api.loadBudget(local[0].id);
      const resolvedDbPath = path.join(applyConfig.actualBudget.dataDir, local[0].id, 'db.sqlite');
      if (dbPath && realExistingPath(dbPath) !== realExistingPath(resolvedDbPath)) {
        throw new Error('--db não corresponde à cópia selecionada por --name');
      }
      dbPath = resolvedDbPath;
      targetIdentity = { budgetName, sourceGroupId, copyGroupId };
    }
    try {
      const report = await applyPlanToConfiguredBudget({ plan, checkpoint, dbPath, workspace, month,
        confirmation: cli.value('--confirm'), api });
      const complete = { ...report, ...targetIdentity, dbPath };
      const out = cli.value('--out', path.join(resolvedWorkspace, 'apply-plan-report.json'));
      writeJsonAtomic(out, complete);
      process.stdout.write(`${JSON.stringify(complete, null, 2)}\n`);
    } finally {
      if (shutdown) await shutdown();
    }
    return;
  }
  if (cli.command === 'finalize-opening') {
    const planFile = cli.value('--plan');
    const workspace = cli.value('--workspace');
    const budgetName = cli.value('--name');
    if (!planFile || !workspace || !budgetName) {
      throw new Error('finalize-opening exige --plan, --workspace e --name');
    }
    const plan = loadJson(planFile);
    const resolvedWorkspace = path.resolve(workspace);
    const checkpoint = hydrateCheckpointBaseline(
      loadJson(path.join(resolvedWorkspace, 'checkpoint.json')),
      path.join(resolvedWorkspace, 'db.sqlite'),
    );
    const finalizeConfig = require('../config/config.js');
    const sourceBudgetName = cli.value('--source-name', finalizeConfig.actualBudget.budgetName);
    const { loadActualAPI: loadFinalizeAPI, shutdown: shutdownFinalizeAPI } = require('../actual/sdk.js');
    const api = await loadFinalizeAPI();
    try {
      const budgets = await api.getBudgets();
      const sourceGroupId = uniqueGroupId(budgets, sourceBudgetName);
      const copyGroupId = uniqueGroupId(budgets, budgetName);
      if (copyGroupId === sourceGroupId) throw new Error('cópia e origem possuem o mesmo Sync ID');
      await api.downloadBudget(copyGroupId);
      const loaded = await api.getBudgets();
      const local = loaded.filter(budget => budget.groupId === copyGroupId && budget.id);
      if (local.length !== 1) throw new Error(`esperado um arquivo local para a cópia, encontrados ${local.length}`);
      await api.loadBudget(local[0].id);
      const dbPath = path.join(finalizeConfig.actualBudget.dataDir, local[0].id, 'db.sqlite');
      const report = await finalizeEnvelopeOpening({
        plan, checkpoint, dbPath, api, sourceGroupId, copyGroupId,
        confirmation: cli.value('--confirm'),
        recordEnvelopeStart: async month => updateParametersEnvelopeStart(month, resolvedWorkspace),
      });
      const complete = { ...report, budgetName, dbPath };
      writeJsonAtomic(cli.value('--out', path.join(resolvedWorkspace, 'funded.json')), complete);
      process.stdout.write(`${JSON.stringify(complete, null, 2)}\n`);
    } finally { await shutdownFinalizeAPI(); }
    return;
  }
  if (cli.command === 'audit-copy') {
    const planFile = cli.value('--plan');
    const workspace = cli.value('--workspace');
    const budgetName = cli.value('--name');
    if (!planFile || !workspace || !budgetName) {
      throw new Error('audit-copy exige --plan, --workspace e --name');
    }
    const plan = loadJson(planFile);
    const opening = plan.decisions?.opening;
    if (!opening) throw new Error('plano não contém abertura do Envelope');
    const resolvedWorkspace = path.resolve(workspace);
    const checkpoint = hydrateCheckpointBaseline(
      loadJson(path.join(resolvedWorkspace, 'checkpoint.json')),
      path.join(resolvedWorkspace, 'db.sqlite'),
    );
    if (checkpoint.planSha256 !== valueHash(plan)) throw new Error('checkpoint não corresponde ao plano');
    const expectedFile = cli.value('--report', path.join(resolvedWorkspace, 'funded.json'));
    const expected = loadJson(expectedFile);
    const auditConfig = require('../config/config.js');
    const sourceBudgetName = cli.value('--source-name', auditConfig.actualBudget.budgetName);
    const { loadActualAPI: loadAuditAPI, shutdown: shutdownAuditAPI } = require('../actual/sdk.js');
    const api = await loadAuditAPI();
    try {
      const budgets = await api.getBudgets();
      const sourceGroupId = uniqueGroupId(budgets, sourceBudgetName);
      const copyGroupId = uniqueGroupId(budgets, budgetName);
      if (copyGroupId === sourceGroupId) throw new Error('cópia e origem possuem o mesmo Sync ID');
      await api.downloadBudget(copyGroupId);
      const loaded = await api.getBudgets();
      const local = loaded.filter(budget => budget.groupId === copyGroupId && budget.id);
      if (local.length !== 1) throw new Error(`esperado um arquivo local para a cópia, encontrados ${local.length}`);
      await api.loadBudget(local[0].id);
      const dbPath = path.join(auditConfig.actualBudget.dataDir, local[0].id, 'db.sqlite');
      const reset = await api.getBudgetMonth(opening.resetMonth);
      const finalMonth = await api.getBudgetMonth(opening.startMonth);
      const snapshot = sdkSnapshotFromBudgetMonth(finalMonth, opening.startMonth);
      const verified = verifyStage({
        plan, checkpoint, dbPath, stage: 'funded', sdkSnapshot: snapshot,
      });
      const resetBalancesZero = expenseBudgetCategories(reset)
        .every(category => Number(category.balance || 0) === 0);
      const finalCategories = flattenBudgetCategories(finalMonth);
      const allocationsExact = (expected.allocations || []).every(item => {
        const category = uniqueCategory(finalCategories, { categoryId: item.categoryId });
        return Number(category.budgeted ?? category.allocated ?? 0) === item.amount
          && Number(category.balance || 0) === item.balance;
      });
      const checks = {
        ...verified.checks,
        resetBalancesZero,
        allocationsExact,
        distinctSyncId: copyGroupId !== sourceGroupId,
      };
      const report = {
        ...verified,
        stage: 'audit-copy',
        passed: verified.passed && resetBalancesZero && allocationsExact,
        checks,
        sourceGroupId,
        copyGroupId,
        budgetName,
        resetMonth: opening.resetMonth,
        startMonth: opening.startMonth,
        toBudget: snapshot.toBudget,
        dbPath,
      };
      const out = cli.value('--out');
      if (out) writeJsonAtomic(out, report);
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      if (!report.passed) process.exitCode = 2;
    } finally { await shutdownAuditAPI(); }
    return;
  }
  if (cli.command === 'verify') {
    const planFile = cli.value('--plan');
    const workspace = cli.value('--workspace');
    const dbPath = cli.value('--db');
    const stage = cli.value('--stage');
    if (!planFile || !workspace || !dbPath || !['switched', 'funded', 'rollback', 'tracking'].includes(stage)) {
      throw new Error('verify exige --plan, --workspace, --db e --stage switched|funded|rollback');
    }
    const plan = loadJson(planFile);
    const resolvedWorkspace = path.resolve(workspace);
    const checkpoint = hydrateCheckpointBaseline(
      loadJson(path.join(resolvedWorkspace, 'checkpoint.json')),
      path.join(resolvedWorkspace, 'db.sqlite'),
    );
    if (checkpoint.kind !== CHECKPOINT_KIND || checkpoint.planSha256 !== valueHash(plan)) {
      throw new Error('checkpoint não corresponde ao plano informado');
    }
    const snapshotFile = cli.value('--snapshot');
    const report = verifyStage({ plan, checkpoint, dbPath, stage,
      sdkSnapshot: snapshotFile ? loadJson(snapshotFile) : null });
    const out = cli.value('--out');
    if (out) writeJsonAtomic(out, report);
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (!report.passed) process.exitCode = 2;
    return;
  }
  throw new Error(`comando desconhecido: ${cli.command}\n\n${usage()}`);
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(`${error.stack || error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  PLAN_KIND, CHECKPOINT_KIND, REPORT_KIND, PLAN_VERSION, PREPARE_CONFIRMATION,
  APPLY_CONFIRMATION, PRODUCTION_APPLY_CONFIRMATION, SWITCH_CONFIRMATION, PUBLISH_CONFIRMATION,
  FINALIZE_CONFIRMATION,
  canonical, valueHash, writeJsonAtomic, writeBinaryAtomic, tableFingerprint, captureFinancialSnapshot,
  scaffoldPlan, validatePlan, createConsistentCopy, prepareWorkspace, verifyStage,
  validateSdkSnapshot, invariantChecks, hydrateCheckpointBaseline, templatePriority, dailyPoolCandidate,
  applyApprovedPlan, updateParametersDailyPool, updateParametersEnvelopeStart,
  expenseBudgetCategories, openingResetTargets, sdkSnapshotFromBudgetMonth,
  ensureCarryingDebtCategories, finalizeEnvelopeOpening,
  applyPlanToConfiguredBudget, apiAccountFingerprint, assertActualZip, exportPackage,
  prepareNamedImportArchive, uniqueGroupId, uniqueRemoteGroupId, publishLoadedCopy, importCopy,
  switchLoadedCopyToEnvelope,
  captureSdkSnapshot, main,
};
