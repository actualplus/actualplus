'use strict';
// @ts-check

// Recuperação de uma aplicação presa em `rollback_failed` quando o próprio SDK
// criou contrapartidas de transferência durante o preenchimento de favorecidos:
// o rollback restaurou as originais e removeu a regra, mas as contrapartidas
// ficaram no orçamento e bloqueiam toda aplicação seguinte. A simulação lê pelo
// SDK e pelo backup pré-aplicação; a escrita só ocorre com uma prova completa.

const crypto = require('node:crypto');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { findBudgetDbPath } = require('../db.js');
const { transactionProjection, transactionHash } = require('./snapshot.js');
const { rollbackApplication } = require('./application.js');
const {
  createVerifiedBudgetBackup,
  assertBudgetIntegrity,
  captureProtectedState,
  createManifestWriter,
  readManifest,
} = require('./backup.js');
const { isTransferLike } = require('./domain.js');

const HEX_HASH = /^[a-f0-9]{64}$/;

function recoveryError(code, message, details) {
  const error = /** @type {Error & {code: string, details?: unknown}} */ (new Error(message));
  error.code = code;
  if (details !== undefined) error.details = details;
  return error;
}

function id(value) {
  return value === null || value === undefined ? null : String(value);
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalValue(value[key])]));
  }
  return value;
}

function fullHash(value) {
  return crypto.createHash('sha256').update(JSON.stringify(canonicalValue(value))).digest('hex');
}

function dateInt(value) {
  const number = Number(String(value ?? '').replaceAll('-', ''));
  if (!Number.isSafeInteger(number) || number < 100001 || number > 99991231) {
    throw recoveryError('RECOVERY_STATE_INVALID', `Data de transação inválida: ${value}`);
  }
  return number;
}

function optionalText(value) {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text === '' ? null : text;
}

function flag(value) {
  return value === true || Number(value) === 1 ? 1 : 0;
}

function canonicalRow(row) {
  return {
    ...transactionProjection({ ...row, date: dateInt(row.date) }),
    notes: optionalText(row.notes),
    cleared: flag(row.cleared),
    reconciled: flag(row.reconciled),
    imported_id: optionalText(row.imported_id),
  };
}

function recoveryHash(row) {
  return fullHash(canonicalRow(row));
}

function indexRows(rows, code) {
  const result = new Map();
  for (const row of rows || []) {
    const rowId = id(row?.id);
    if (!rowId || result.has(rowId)) {
      throw recoveryError(code, `Inventário de transações com ID inválido ou repetido: ${rowId}`);
    }
    result.set(rowId, row);
  }
  return result;
}

const BACKUP_QUERY = `
  SELECT t.id, t.date, t.amount, t.acct AS account_id,
         a.name AS account_name, a.offbudget, a.closed,
         t.description AS payee_id, p.name AS payee_name,
         t.imported_description AS imported_payee, t.notes,
         t.category AS category_id, c.name AS category_name,
         g.name AS category_group, g.is_income, g.hidden AS group_hidden,
         c.hidden AS category_hidden, t.schedule AS schedule_id,
         t.transferred_id, t.isParent AS is_parent, t.isChild AS is_child,
         t.cleared, t.reconciled, t.financial_id AS imported_id
  FROM transactions t
  JOIN accounts a ON a.id = t.acct
  LEFT JOIN payees p ON p.id = t.description
  LEFT JOIN categories c ON c.id = t.category
  LEFT JOIN category_groups g ON g.id = c.cat_group
  WHERE t.tombstone = 0 AND a.tombstone = 0
`;

/**
 * Lê o inventário de transações do backup pré-aplicação (`transactions`: as
 * ativas; `physicalIds`: todos os IDs físicos, inclusive tombstones). O arquivo é uma cópia
 * congelada, aberta somente para leitura; o banco ativo do Actual nunca é
 * aberto por aqui.
 * @param {string} backupPath
 */
function readBackupBudget(backupPath) {
  if (!backupPath || !fs.existsSync(backupPath)) {
    throw recoveryError('RECOVERY_BACKUP_UNAVAILABLE', 'Backup pré-aplicação não encontrado');
  }
  const db = new Database(backupPath, { readonly: true, fileMustExist: true });
  try {
    return {
      transactions: db.prepare(BACKUP_QUERY).all().map(row => ({
        ...row,
        eligible: flag(row.offbudget) === 0 && flag(row.closed) === 0
          && flag(row.is_parent) === 0 && flag(row.is_child) === 0 && !isTransferLike(row),
      })),
      physicalIds: db.prepare('SELECT id FROM transactions').all().map(row => String(row.id)),
    };
  } finally {
    db.close();
  }
}

function categoryMetadata(groups) {
  const categories = [];
  const byId = new Map();
  const categoryGroups = (groups || []).map(group => {
    const list = (group.categories || []).map(category => {
      const item = {
        id: id(category.id), name: category.name, hidden: Boolean(category.hidden),
        groupId: id(group.id), groupName: group.name, groupHidden: Boolean(group.hidden),
        isIncome: Boolean(group.is_income),
      };
      byId.set(item.id, item);
      categories.push(item);
      return item;
    });
    return { id: id(group.id), name: group.name, hidden: Boolean(group.hidden), is_income: group.is_income, categories: list };
  });
  return { categoryGroups, categories, byId };
}

function sdkRow(row, account, payeeById, categoryById) {
  const category = categoryById.get(id(row.category));
  const payeeId = id(row.payee);
  const payee = payeeById.get(payeeId);
  const base = {
    id: id(row.id),
    date: dateInt(row.date),
    amount: Number(row.amount) || 0,
    account_id: id(row.account ?? account.id),
    account_name: account.name,
    offbudget: flag(account.offbudget),
    closed: flag(account.closed),
    payee_id: payeeId,
    payee_name: payee ? payee.name : null,
    imported_payee: optionalText(row.imported_payee),
    notes: optionalText(row.notes),
    category_id: id(row.category),
    category_name: category ? category.name : null,
    category_group: category ? category.groupName : null,
    is_income: category ? (category.isIncome ? 1 : 0) : null,
    group_hidden: category ? (category.groupHidden ? 1 : 0) : null,
    category_hidden: category ? (category.hidden ? 1 : 0) : null,
    schedule_id: id(row.schedule),
    transferred_id: optionalText(row.transfer_id),
    is_parent: flag(row.is_parent),
    is_child: flag(row.is_child),
    cleared: flag(row.cleared),
    reconciled: flag(row.reconciled),
    imported_id: optionalText(row.imported_id),
  };
  base.eligible = base.offbudget === 0 && base.closed === 0 && base.is_parent === 0
    && base.is_child === 0 && !isTransferLike(base);
  return base;
}

function flattenSdkRows(rows, account) {
  const result = [];
  for (const row of rows || []) {
    if (row?.tombstone) continue;
    const children = Array.isArray(row.subtransactions) ? row.subtransactions : [];
    const parent = { ...row };
    delete parent.subtransactions;
    result.push({ parent, account });
    for (const child of children) result.push({ parent: { ...parent, ...child }, account });
  }
  return result;
}

/**
 * Reconstrói, somente pelo SDK, o mesmo inventário que o backup guarda. Nenhuma
 * consulta ao banco ativo: transações, contas, favorecidos e categorias vêm da
 * API sincronizada do daemon.
 * @param {any} api
 */
async function readSdkBudget(api) {
  const [accounts, payees, groups] = await Promise.all([
    api.getAccounts(), api.getPayees(), api.getCategoryGroups(),
  ]);
  const accountById = new Map((accounts || []).filter(item => !item.tombstone).map(item => [id(item.id), item]));
  const payeeById = new Map((payees || []).map(item => [id(item.id), item]));
  const { byId: categoryById } = categoryMetadata(groups);
  const transactions = [];
  for (const account of accountById.values()) {
    const rows = await api.getTransactions(account.id, '1995-01-01', '9999-12-31');
    for (const item of flattenSdkRows(rows, account)) {
      transactions.push(sdkRow(item.parent, item.account, payeeById, categoryById));
    }
  }
  return { transactions, payees: [...payeeById.values()], accounts: [...accountById.values()] };
}

function transactionOperations(manifest) {
  const operations = (manifest?.operations || []).filter(operation =>
    operation?.type === 'updateTransaction' && ['pending', 'applied'].includes(operation.state));
  if (!operations.length) {
    throw recoveryError('RECOVERY_NO_TRANSACTIONS', 'O manifesto não registra operações de transação');
  }
  for (const operation of operations) {
    if (!id(operation.id) || !HEX_HASH.test(operation.beforeHash || '')
      || operation.beforePayee !== null || operation.afterPayee === undefined
      || !Array.isArray(operation.proposalIds)) {
      throw recoveryError('INVALID_APPLICATION_MANIFEST', 'Operação de transação inválida no manifesto');
    }
  }
  return operations;
}

function assertEvidence(manifest) {
  const before = manifest?.protectedBefore;
  const tables = Array.isArray(before?.tables) ? before.tables : [];
  const transactions = tables.find(table => String(table?.name).toLowerCase() === 'transactions');
  const names = Array.isArray(before?.tableNames) ? before.tableNames.map(name => String(name).toLowerCase()) : [];
  if (!HEX_HASH.test(before?.sha256 || '') || !names.includes('transactions')
    || !transactions || !HEX_HASH.test(transactions.sha256 || '')
    || !Number.isInteger(transactions.rowCount) || transactions.rowCount < 0) {
    throw recoveryError('RECOVERY_EVIDENCE_MISSING',
      'O manifesto não contém o inventário pré-aplicação das transações');
  }
}

function assertBackupFile(manifest) {
  const backupPath = manifest?.backup?.path;
  const expected = manifest?.backup?.sha256;
  if (!backupPath || !HEX_HASH.test(expected || '') || !fs.existsSync(backupPath)) {
    throw recoveryError('RECOVERY_BACKUP_UNAVAILABLE', 'Backup pré-aplicação ausente ou sem hash no manifesto');
  }
  const actual = crypto.createHash('sha256').update(fs.readFileSync(backupPath)).digest('hex');
  if (actual !== expected) {
    throw recoveryError('RECOVERY_BACKUP_UNAVAILABLE', 'Backup pré-aplicação não confere com o hash do manifesto');
  }
  assertBudgetIntegrity(backupPath);
  return backupPath;
}

function assertOriginals(operations, backupById) {
  return operations.map(operation => {
    const original = backupById.get(id(operation.id));
    if (!original) {
      throw recoveryError('RECOVERY_ORIGINAL_DIVERGED', `Transação original ausente no backup: ${operation.id}`);
    }
    if (transactionHash(original) !== operation.beforeHash) {
      throw recoveryError('RECOVERY_ORIGINAL_DIVERGED', `Original não confere com o hash pré-aplicação: ${operation.id}`);
    }
    return original;
  });
}

function assertNoUnexplainedDifference(backupById, currentById) {
  for (const [rowId, prior] of backupById) {
    const current = currentById.get(rowId);
    if (!current) {
      throw recoveryError('RECOVERY_TRANSACTION_MISSING', `Transação do backup desapareceu: ${rowId}`);
    }
    if (recoveryHash(current) !== recoveryHash(prior)) {
      throw recoveryError('RECOVERY_TRANSACTION_DIVERGED', `Transação do backup foi alterada: ${rowId}`);
    }
  }
}

function collectCounterparts(backupById, currentById, originalIds) {
  const counterparts = [];
  for (const [rowId, row] of currentById) {
    if (backupById.has(rowId)) continue;
    if (!originalIds.has(id(row.transferred_id))) {
      throw recoveryError('RECOVERY_UNEXPECTED_TRANSACTION', `Transação nova não explicada: ${rowId}`);
    }
    counterparts.push(row);
  }
  return counterparts;
}

function payeeById(payees) {
  return new Map((payees || []).map(payee => [id(payee.id), payee]));
}

function counterpartShape(counterpart) {
  return {
    account_id: id(counterpart.account_id),
    amount: Number(counterpart.amount),
    date: Number(counterpart.date),
    payee_id: id(counterpart.payee_id),
    transferred_id: id(counterpart.transferred_id),
    notes: optionalText(counterpart.notes),
    imported_payee: optionalText(counterpart.imported_payee),
    schedule_id: id(counterpart.schedule_id),
    cleared: flag(counterpart.cleared),
    reconciled: flag(counterpart.reconciled),
    imported_id: optionalText(counterpart.imported_id),
    is_parent: flag(counterpart.is_parent),
    is_child: flag(counterpart.is_child),
  };
}

function assertCounterpart(operation, original, counterpart, payees) {
  const afterPayee = payees.get(id(operation.afterPayee));
  const destination = afterPayee?.transfer_acct ? id(afterPayee.transfer_acct) : null;
  const sourceTransfer = [...payees.values()].find(payee => id(payee.transfer_acct) === id(original.account_id));
  const expected = {
    account_id: destination,
    amount: -Number(original.amount),
    date: Number(original.date),
    payee_id: sourceTransfer ? id(sourceTransfer.id) : null,
    transferred_id: id(original.id),
    notes: optionalText(original.notes),
    imported_payee: null,
    schedule_id: id(original.schedule_id),
    cleared: 0,
    reconciled: 0,
    imported_id: null,
    is_parent: 0,
    is_child: 0,
  };
  if (!destination || !sourceTransfer || destination === id(original.account_id)
    || fullHash(counterpartShape(counterpart)) !== fullHash(expected)) {
    throw recoveryError('RECOVERY_COUNTERPART_DIVERGED', `Contrapartida não confere com o vínculo: ${counterpart.id}`);
  }
}

function pairCounterparts(operations, originals, counterparts, payees) {
  if (counterparts.length !== operations.length) {
    throw recoveryError('RECOVERY_COUNTERPART_COUNT',
      `Contrapartidas (${counterparts.length}) não batem com as operações (${operations.length})`);
  }
  const byOriginal = new Map();
  for (const counterpart of counterparts) {
    const originalId = id(counterpart.transferred_id);
    if (byOriginal.has(originalId)) {
      throw recoveryError('RECOVERY_COUNTERPART_COUNT', `Duas contrapartidas apontam para ${originalId}`);
    }
    byOriginal.set(originalId, counterpart);
  }
  const map = payeeById(payees);
  return operations.map((operation, index) => {
    const counterpart = byOriginal.get(id(operation.id));
    if (!counterpart) {
      throw recoveryError('RECOVERY_COUNTERPART_COUNT', `Sem contrapartida para a operação ${operation.id}`);
    }
    assertCounterpart(operation, originals[index], counterpart, map);
    return counterpart;
  });
}

function operationReport(operations, originals, counterparts) {
  return {
    operations: operations.length,
    originals: originals.map(row => ({
      id: id(row.id), date: row.date, amount: row.amount,
      account: row.account_name, accountId: id(row.account_id),
    })),
    counterparts: counterparts.map((row, index) => ({
      id: id(row.id), date: row.date, amount: row.amount,
      account: row.account_name, accountId: id(row.account_id),
      pair: id(operations[index].id),
    })),
  };
}

function assertCounterpartsAreNew(counterparts, physicalIds) {
  const known = new Set(physicalIds);
  for (const counterpart of counterparts) {
    if (known.has(id(counterpart.id))) {
      throw recoveryError('RECOVERY_COUNTERPART_NOT_NEW',
        `Contrapartida com ID já existente no backup: ${counterpart.id}`);
    }
  }
}

function planRecovery(source, manifest, backup, current, payees) {
  const backupRows = backup.transactions;
  assertEvidence(manifest);
  const operations = transactionOperations(manifest);
  const backupById = indexRows(backupRows, 'RECOVERY_BACKUP_INVALID');
  const currentById = indexRows(current.transactions, 'RECOVERY_STATE_INVALID');
  const originals = assertOriginals(operations, backupById);
  assertNoUnexplainedDifference(backupById, currentById);
  const originalIds = new Set(originals.map(row => id(row.id)));
  const counterparts = collectCounterparts(backupById, currentById, originalIds);
  const paired = pairCounterparts(operations, originals, counterparts, payees);
  assertCounterpartsAreNew(paired, backup.physicalIds || []);
  return {
    source, manifest, operations, originalRows: originals, counterpartRows: paired,
    backupById, counterpartIds: paired.map(row => id(row.id)),
    ...operationReport(operations, originals, paired),
  };
}

async function openBudget(sdk) {
  await sdk.stabilizeActualAPI();
  await sdk.shutdown();
  return sdk.loadActualAPIFromCache();
}

function protectedDiffers(expected, actual) {
  return !actual || actual.sha256 !== expected.sha256
    || fullHash(actual.tableNames || []) !== fullHash(expected.tableNames || []);
}

// Compara o banco ativo, linha a linha e coluna a coluna, com o estado protegido
// pré-aplicação, descontando somente os IDs das contrapartidas já provadas.
function assertPhysicalState({ plan, captureState, dbPath, phase }) {
  const actual = captureState(dbPath, { excludeTransactionIds: plan.counterpartIds });
  if (protectedDiffers(plan.manifest.protectedBefore, actual)) {
    throw recoveryError('RECOVERY_STATE_DIFFERS',
      `Estado físico do orçamento difere do inventário pré-aplicação (${phase}); nada foi escrito além do já registrado`);
  }
}

// Depois da exclusão cada contrapartida precisa existir como tombstone,
// desvinculada: ausência física ou linha ainda ativa não prova a remoção.
function assertCounterpartsTombstoned(dbPath, ids) {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const select = db.prepare('SELECT tombstone, transferred_id, description FROM transactions WHERE id = ?');
    for (const rowId of ids) {
      const found = select.get(rowId);
      if (!found || flag(found.tombstone) !== 1 || optionalText(found.transferred_id) || optionalText(found.description)) {
        throw recoveryError('RECOVERY_VERIFICATION_FAILED',
          `Contrapartida não ficou excluída e desvinculada: ${rowId}`);
      }
    }
  } finally {
    db.close();
  }
}

/**
 * Estado físico de cada ID no banco ativo: `deleted` (tombstone e desvinculada),
 * `linked` (tombstone, mas ainda com vínculo), `active` ou `missing`.
 * @param {string} dbPath
 * @param {string[]} ids
 */
function counterpartStates(dbPath, ids) {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const select = db.prepare('SELECT tombstone, transferred_id, description FROM transactions WHERE id = ?');
    const states = {};
    for (const rowId of ids) {
      const found = select.get(rowId);
      if (!found) states[rowId] = 'missing';
      else if (flag(found.tombstone) !== 1) states[rowId] = 'active';
      else states[rowId] = optionalText(found.transferred_id) || optionalText(found.description) ? 'linked' : 'deleted';
    }
    return states;
  } finally {
    db.close();
  }
}

// O diário fica ao lado do backup original (caminho derivável do manifesto),
// para que uma nova execução o encontre sem depender do backup da tentativa.
function journalWriter(manifest) {
  return createManifestWriter(`${manifest.backup.path}.recovery`);
}

function readJournal(manifest, loadManifest) {
  const journalPath = journalWriter(manifest).path;
  if (!fs.existsSync(journalPath)) return null;
  try {
    return loadManifest(journalPath);
  } catch (error) {
    throw recoveryError('RECOVERY_JOURNAL_INVALID', `Diário da recuperação ilegível: ${error.message}`);
  }
}

function assertJournalShape(journal, source, operations) {
  const entries = journal?.counterparts;
  const operationIds = operations.map(operation => id(operation.id)).sort();
  const valid = journal?.version === 1 && journal.kind === 'recovery'
    && journal.sourceApplicationId === source.id
    && ['prepared', 'counterparts_deleted'].includes(journal.state)
    && Array.isArray(entries) && entries.every(entry => id(entry?.id) && id(entry?.pair))
    && new Set(entries.map(entry => id(entry.id))).size === entries.length
    && fullHash(entries.map(entry => id(entry.pair)).sort()) === fullHash(operationIds);
  if (!valid) {
    throw recoveryError('RECOVERY_JOURNAL_INVALID',
      `Diário da recuperação inconsistente com a aplicação ${source.id}; nada foi escrito`);
  }
  return entries.map(entry => id(entry.id));
}

/**
 * Compara o diário com o banco ativo: `resume` quando todas as contrapartidas
 * do diário já estão excluídas e desvinculadas; `fresh` quando nenhuma foi
 * tocada; qualquer outra combinação é recusada.
 */
function journalProgress(journal, source, operations, dbPath) {
  const ids = assertJournalShape(journal, source, operations);
  const values = Object.values(counterpartStates(dbPath, ids));
  if (values.every(state => state === 'active')) return 'fresh';
  if (values.every(state => state === 'deleted')) return 'resume';
  throw recoveryError('RECOVERY_JOURNAL_DIVERGED',
    'O banco não confere com o diário da recuperação (contrapartidas parcialmente excluídas, ausentes ou ativas); nada foi escrito');
}

// Retomada: as contrapartidas do diário já estão excluídas; o resto do estado
// ativo precisa ser exatamente o do backup, sem nenhuma linha a mais.
function planResume(source, manifest, backup, current, journal) {
  assertEvidence(manifest);
  const operations = transactionOperations(manifest);
  const backupById = indexRows(backup.transactions, 'RECOVERY_BACKUP_INVALID');
  const currentById = indexRows(current.transactions, 'RECOVERY_STATE_INVALID');
  const originals = assertOriginals(operations, backupById);
  assertNoUnexplainedDifference(backupById, currentById);
  const originalIds = new Set(originals.map(row => id(row.id)));
  collectCounterparts(backupById, currentById, originalIds);
  const counterpartIds = journal.counterparts.map(entry => id(entry.id));
  assertCounterpartsAreNew(counterpartIds.map(rowId => ({ id: rowId })), backup.physicalIds || []);
  assertRecoveredState({ backupById }, current.transactions);
  return {
    source, manifest, operations, originalRows: originals, counterpartRows: [], backupById,
    counterpartIds, resumed: true, journal,
    ...operationReport(operations, originals, []),
  };
}

async function inspectRecovery({ source, manifest, sdk, readBackup, captureState, readJournalFile, open = openBudget }) {
  const backupPath = assertBackupFile(manifest);
  const api = await open(sdk);
  const [backup, current] = [readBackup(backupPath), await readSdkBudget(api)];
  const dbPath = sdk.dbPath || findBudgetDbPath();
  const journal = readJournalFile();
  const progress = journal
    ? journalProgress(journal, source, transactionOperations(manifest), dbPath) : 'fresh';
  const plan = progress === 'resume'
    ? planResume(source, manifest, backup, current, journal)
    : planRecovery(source, manifest, backup, current, current.payees);
  assertPhysicalState({ plan, captureState, dbPath, phase: 'antes da escrita' });
  return { api, ...plan };
}

async function unlinkAndDelete(api, counterpart, accountTransactions) {
  await api.updateTransaction(counterpart.id, { payee: null, transfer_id: null });
  const rows = await accountTransactions(counterpart.account_id);
  const current = (rows || []).find(row => id(row.id) === id(counterpart.id));
  if (!current || optionalText(current.transfer_id) || id(current.payee)) {
    throw recoveryError('RECOVERY_UNLINK_FAILED', `Não foi possível desfazer o vínculo da contrapartida: ${counterpart.id}`);
  }
  await api.deleteTransaction(counterpart.id);
}

async function removeCounterparts(api, counterparts) {
  const accountTransactions = accountId => api.getTransactions(accountId, '1995-01-01', '9999-12-31');
  for (const counterpart of counterparts) await unlinkAndDelete(api, counterpart, accountTransactions);
  return counterparts.map(row => id(row.id));
}

// Depois da remoção o inventário ativo é exatamente o do backup: originais e
// transações alheias intactas, nenhuma linha a mais.
function assertRecoveredState(plan, transactions) {
  const currentById = indexRows(transactions, 'RECOVERY_STATE_INVALID');
  for (const [rowId, prior] of plan.backupById) {
    const current = currentById.get(rowId);
    if (!current || recoveryHash(current) !== recoveryHash(prior)) {
      throw recoveryError('RECOVERY_VERIFICATION_FAILED', `Transação do backup não permaneceu intacta: ${rowId}`);
    }
  }
  for (const [rowId] of currentById) {
    if (!plan.backupById.has(rowId)) {
      throw recoveryError('RECOVERY_VERIFICATION_FAILED', `Transação não explicada após a remoção: ${rowId}`);
    }
  }
}

function listAllApplications(store) {
  const all = [];
  for (let offset = 0; ; offset += 500) {
    const page = store.listApplications({ limit: 500, offset });
    all.push(...page);
    if (page.length < 500) return all;
  }
}

// A tentativa de rollback que falhou também é uma aplicação `rollback_failed`:
// liberar só a aplicação-fonte deixaria a fila bloqueada pela auditoria.
function resolveRollbackAudits(store, source, loadManifest) {
  const resolved = [];
  for (const application of listAllApplications(store)) {
    if (application.id === source.id || application.status !== 'rollback_failed') continue;
    let manifest;
    try { manifest = loadManifest(application.manifestPath); } catch { continue; }
    if (manifest?.kind !== 'rollback' || manifest.sourceApplicationId !== source.id) continue;
    store.updateApplication(application.id, { status: 'rolled_back', error: null });
    resolved.push(application.id);
  }
  return resolved;
}

function recoveryJournal(plan, verifiedBackup, now) {
  return {
    version: 1, kind: 'recovery', sourceApplicationId: plan.source.id, state: 'prepared',
    originalBackup: plan.manifest.backup, recoveryBackup: verifiedBackup,
    counterparts: plan.counterpartRows.map((row, index) => ({
      id: id(row.id), hash: recoveryHash(row), pair: plan.counterparts[index].pair,
    })),
    createdAt: now().toISOString(),
  };
}

async function deleteAndVerify({ plan, api, sdk, captureState, dbPath, journal, writer }) {
  const deleted = await removeCounterparts(api, plan.counterpartRows);
  journal.state = 'counterparts_deleted';
  await writer.write(journal);
  await api.sync();
  const reopened = await openBudget(sdk);
  const after = await readSdkBudget(reopened);
  assertRecoveredState(plan, after.transactions);
  assertCounterpartsTombstoned(dbPath, plan.counterpartIds);
  assertPhysicalState({ plan, captureState, dbPath, phase: 'depois da escrita' });
  return deleted;
}

async function finishRecovery({ plan, deleted, verifiedBackup, journal, writer, ...context }) {
  const { store, sdk, captureState, checkIntegrity, readSnapshot, readManifest: loadManifest, now } = context;
  const application = await rollbackApplication({
    applicationId: plan.source.id, store, sdk, captureState, checkIntegrity, loadManifest, now,
    excludeTransactionIds: plan.counterpartIds,
    ...(readSnapshot ? { readSnapshot } : {}),
  });
  journal.state = 'completed';
  await writer.write(journal);
  const resolvedRollbacks = resolveRollbackAudits(store, plan.source, loadManifest);
  const { backupById: _backupById, journal: _journal, ...report } = plan;
  return { ...report, applied: true, backup: verifiedBackup, deleted, resolvedRollbacks, application };
}

async function applyRecovery(context) {
  const { plan, api, sdk, backup, captureState, now } = context;
  const dbPath = sdk.dbPath || findBudgetDbPath();
  const writer = journalWriter(plan.manifest);
  if (plan.resumed) {
    // A inspeção já provou o estado excluído; resta a liquidação.
    const { journal } = plan;
    return finishRecovery({
      ...context, plan, deleted: plan.counterpartIds,
      verifiedBackup: journal.recoveryBackup, journal: { ...journal, state: 'counterparts_deleted' }, writer,
    });
  }
  const verifiedBackup = backup(dbPath, `pre-import-rules-recovery-${plan.source.id}`);
  assertPhysicalState({ plan, captureState, dbPath, phase: 'antes da primeira escrita' });
  const journal = recoveryJournal(plan, verifiedBackup, now);
  await writer.write(journal);
  const deleted = await deleteAndVerify({ plan, api, sdk, captureState, dbPath, journal, writer });
  return finishRecovery({ ...context, plan, deleted, verifiedBackup, journal, writer });
}

function assertRecoverable(source) {
  if (!source) throw recoveryError('APPLICATION_NOT_FOUND', 'Aplicação não encontrada');
  if (source.status !== 'rollback_failed') {
    throw recoveryError('APPLICATION_NOT_RECOVERABLE', `Aplicação não está em rollback_failed: ${source.status}`);
  }
  if (!source.manifestPath) {
    throw recoveryError('RECOVERY_MANIFEST_UNAVAILABLE', 'Aplicação sem manifesto de auditoria');
  }
}

function assertApplyManifest(source, manifest) {
  const inventories = manifest?.inventories;
  if (!manifest || manifest.version !== 1 || manifest.kind !== 'apply'
    || manifest.state !== 'rolling_back' || manifest.applicationId !== source.id
    || !Array.isArray(manifest.operations) || !Array.isArray(manifest.proposalIds)
    || !Array.isArray(manifest.schedulesBefore) || !inventories
    || ['rules', 'payees', 'schedules'].some(name => !Array.isArray(inventories[name]))
    || fullHash(manifest.proposalIds) !== fullHash(source.proposalIds || [])) {
    throw recoveryError('INVALID_APPLICATION_MANIFEST', `Manifesto inválido para recuperação: ${source.id}`);
  }
}

/**
 * Simula (`apply: false`) ou executa a recuperação. A simulação só lê; a escrita
 * exige backup novo verificado antes e só remove contrapartidas comprovadas.
 * @param {{
 *   applicationId: string, store: any, sdk: any, apply?: boolean,
 *   backup?: Function, captureState?: Function,
 *   checkIntegrity?: Function, readSnapshot?: Function, readManifest?: Function,
 *   readBackup?: Function, now?: () => Date,
 * }} options
 */
async function recoverFailedRollback(options) {
  const {
    applicationId, store, sdk, apply = false,
    backup = createVerifiedBudgetBackup,
    captureState = captureProtectedState,
    checkIntegrity = assertBudgetIntegrity,
    readSnapshot,
    readManifest: loadManifest = readManifest,
    readBackup = readBackupBudget,
    now = () => new Date(),
  } = options || {};
  if (!store || !sdk?.stabilizeActualAPI || !sdk?.shutdown || !sdk?.loadActualAPIFromCache) {
    throw recoveryError('INVALID_APPLICATION', 'store e ciclo de vida seguro do SDK são obrigatórios');
  }
  const source = store.getApplication(applicationId);
  assertRecoverable(source);
  const manifest = loadManifest(source.manifestPath);
  assertApplyManifest(source, manifest);
  const inspected = await inspectRecovery({
    source, manifest, sdk, readBackup, captureState,
    readJournalFile: () => readJournal(manifest, loadManifest),
  });
  if (!apply) {
    const { api: _api, backupById: _backupById, ...report } = inspected;
    return { ...report, applied: false };
  }
  return applyRecovery({
    plan: inspected, api: inspected.api, sdk, store, backup, captureState,
    checkIntegrity, readSnapshot, readManifest: loadManifest, now,
  });
}

module.exports = {
  recoverFailedRollback,
  readBackupBudget,
  readSdkBudget,
  counterpartStates,
};
