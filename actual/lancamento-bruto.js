'use strict';
// @ts-check
// Leituras somente leitura do banco do Actual para o MCP: o lançamento como o
// banco o gravou (descrição bruta, nota, payload da Pluggy) e as regras de
// categorização no formato da API (`payee`, `account`, `imported_payee`).

const { getReadOnlyDb } = require('../lib/db.js');
const { withDb } = require('./db.js');
const { accountCurrency } = require('../lib/format-shared.js');
const dates = require('../lib/dates.js');

// O banco do Actual guarda estes campos de regra com outro nome que a API.
const RULE_FIELD_FROM_DB = Object.freeze({ description: 'payee', acct: 'account', imported_description: 'imported_payee' });

/** @param {string} text @returns {any[]} */
function parseList(text) {
  try {
    const list = JSON.parse(text);
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

/** @param {any} item */
const apiField = item => ({ ...item, field: RULE_FIELD_FROM_DB[/** @type {keyof typeof RULE_FIELD_FROM_DB} */ (item?.field)] ?? item?.field });

/**
 * O lançamento como está gravado, sem limpeza. `null` se o id não existe.
 * @param {string} id
 * @returns {{id: string, date: string, amount: number, notes: string|null, importedPayee: string|null,
 *   imported: boolean, scheduleId: string|null, payeeId: string|null, payeeName: string|null,
 *   accountId: string, accountName: string, offBudget: boolean, categoryId: string|null, categoryName: string|null,
 *   isSplitParent: boolean, rawSynced: string|null}|null}
 */
function fetchRawTransaction(id) {
  return withDb(db => {
    const columns = new Set(db.prepare('PRAGMA table_info(v_transactions)').all().map(column => column.name));
    const optional = (/** @type {string} */ name) => (columns.has(name) ? `t.${name}` : 'NULL') + ` AS ${name}`;
    const row = db.prepare(`
      SELECT t.id, t.date, t.amount, t.notes, t.payee AS payeeId, p.name AS payeeName, t.is_parent AS isParent,
             ${optional('imported_payee')}, ${optional('imported_id')}, ${optional('schedule')}, ${optional('raw_synced_data')},
             a.id AS accountId, a.name AS accountName, a.offbudget AS offBudget, c.id AS categoryId, c.name AS categoryName
      FROM v_transactions t
      JOIN accounts a ON a.id = t.account
      LEFT JOIN payees p ON p.id = t.payee
      LEFT JOIN category_mapping cm ON cm.id = t.category
      LEFT JOIN categories c ON c.id = COALESCE(cm.transferId, t.category) AND c.tombstone = 0
      WHERE t.id = ? AND t.tombstone = 0
    `).get(id);
    if (!row) return null;
    return { id: row.id, date: dates.isoDate(dates.parseAbDate(row.date)), amount: row.amount, notes: row.notes || null,
      importedPayee: row.imported_payee || null, imported: !!row.imported_id, scheduleId: row.schedule || null,
      payeeId: row.payeeId || null, payeeName: row.payeeName || null, accountId: row.accountId, accountName: row.accountName, offBudget: row.offBudget === 1,
      categoryId: row.categoryId || null, categoryName: row.categoryName || null, isSplitParent: row.isParent === 1,
      rawSynced: row.raw_synced_data || null };
  });
}

/**
 * Regras vivas na ordem do banco, no formato da API do Actual.
 * @returns {Array<{id: string, stage: string|null, conditionsOp: string, conditions: any[], actions: any[]}>}
 */
function fetchRules() {
  return withDb(db => db.prepare('SELECT id, stage, conditions_op, conditions, actions FROM rules WHERE tombstone = 0 ORDER BY id').all()
    .map(row => ({ id: row.id, stage: row.stage || null, conditionsOp: row.conditions_op || 'and',
      conditions: parseList(row.conditions).map(apiField), actions: parseList(row.actions).map(apiField) })));
}

/**
 * Quando a Automação adotou cada regra (`regras_managed_rules`), em leitura
 * direta e sem criar nem migrar o banco. Sem o banco ou sem a tabela, lista vazia.
 * @returns {Array<{actualRuleId: string, adoptedAt: string}>}
 */
function fetchManagedRuleDates() {
  try {
    const db = getReadOnlyDb();
    if (!db) return [];
    return db.prepare('SELECT actual_rule_id, adopted_at FROM regras_managed_rules').all()
      .map(row => ({ actualRuleId: row.actual_rule_id, adoptedAt: row.adopted_at }));
  } catch { return []; }
}

/**
 * Valor e moeda dos lançamentos citados pelo trace, para o volume das métricas.
 * Só lê o banco do Actual: valor em centavos, moeda derivada do nome da conta
 * pela mesma regra da tela. Ids sem lançamento ficam fora do mapa.
 * @param {string[]} ids
 * @returns {Map<string, {amountCents: number|null, currency: string}>}
 */
function fetchTransactionFacts(ids) {
  const fatos = new Map();
  const lista = [...new Set(ids.filter(id => typeof id === 'string' && id !== ''))];
  if (lista.length === 0) return fatos;
  try {
    return withDb(db => {
      for (let inicio = 0; inicio < lista.length; inicio += 500) {
        const lote = lista.slice(inicio, inicio + 500);
        const marcadores = lote.map(() => '?').join(', ');
        const rows = /** @type {any[]} */ (db.prepare(`SELECT t.id, t.amount, a.name AS accountName
          FROM transactions t LEFT JOIN accounts a ON a.id = t.acct
          WHERE t.id IN (${marcadores})`).all(...lote));
        for (const row of rows) {
          fatos.set(row.id, { amountCents: row.amount ?? null,
            currency: accountCurrency(row.accountName) });
        }
      }
      return fatos;
    });
  } catch { return fatos; }
}

module.exports = { fetchRawTransaction, fetchRules, fetchManagedRuleDates, fetchTransactionFacts };
