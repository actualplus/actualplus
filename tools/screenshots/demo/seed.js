'use strict';
// @ts-check
// Grava o livro de `ledger.js` num banco SQLite com o schema real do Actual
// (`tests/fixtures/actual-schema.sql`): contas, categorias, favorecidos,
// lançamentos (transferência com o par vinculado), agendamentos e orçamento
// Tracking. É o mesmo banco que as funções de produção leem em `build.js`.

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { TODAY, ACCOUNTS, GROUPS, CATEGORIES } = require('./catalog.js');
const { SCHEDULES, budgets } = require('./agenda.js');
const { budgetTableForMode } = require('../../../actual/budget-semantics.js');

const SCHEMA = path.join(__dirname, '..', '..', '..', 'tests', 'fixtures', 'actual-schema.sql');
const OFF_BUDGET = new Set(ACCOUNTS.filter(a => a[2] === 1).map(a => String(a[0])));

/** @param {string} iso */
const dateInt = iso => Number(iso.replace(/-/g, ''));
/** Favorecido de transferência: o Actual cria um por conta. @param {string} acct */
const transferPayee = acct => `tp_${acct}`;

/** @param {any} db @param {import('./ledger.js').Entry[]} entries */
function _seedCatalog(db, entries) {
  db.prepare("INSERT INTO preferences (id, value) VALUES ('budgetType', 'tracking')").run();
  const account = db.prepare('INSERT INTO accounts (id, name, offbudget, closed, sort_order) VALUES (?, ?, ?, 0, ?)');
  ACCOUNTS.forEach(([id, name, offbudget], i) => account.run(id, name, offbudget, i + 1));
  const group = db.prepare('INSERT INTO category_groups (id, name, is_income, hidden, sort_order) VALUES (?, ?, ?, 0, ?)');
  GROUPS.forEach(([id, name, income], i) => group.run(id, name, income, i + 1));
  const income = new Set(GROUPS.filter(g => g[2] === 1).map(g => g[0]));
  const category = db.prepare('INSERT INTO categories (id, name, cat_group, is_income, hidden, sort_order) VALUES (?, ?, ?, ?, 0, ?)');
  const mapping = db.prepare('INSERT INTO category_mapping (id, transferId) VALUES (?, ?)');
  CATEGORIES.forEach(([id, name, grp], i) => {
    category.run(id, name, grp, income.has(grp) ? 1 : 0, i + 1);
    mapping.run(id, id);
  });
  const payee = db.prepare('INSERT INTO payees (id, name, transfer_acct) VALUES (?, ?, ?)');
  const payeeMapping = db.prepare('INSERT INTO payee_mapping (id, targetId) VALUES (?, ?)');
  for (const [id] of ACCOUNTS) {
    payee.run(transferPayee(String(id)), null, id);
    payeeMapping.run(transferPayee(String(id)), transferPayee(String(id)));
  }
  const names = new Set([
    ...entries.map(e => e.payee).filter(Boolean),
    ...SCHEDULES.map(s => s[6]?.payee).filter(Boolean),
  ]);
  /** @type {Map<string, string>} */
  const ids = new Map();
  [...names].sort().forEach((name, i) => {
    const id = `p${String(i + 1).padStart(3, '0')}`;
    ids.set(String(name), id);
    payee.run(id, name, null);
    payeeMapping.run(id, id);
  });
  return ids;
}

/** @param {any} db @param {import('./ledger.js').Entry[]} entries @param {Map<string, string>} payees */
function _seedTransactions(db, entries, payees) {
  const statement = db.prepare(`INSERT INTO transactions (id, acct, category, amount, description, notes, date,
    imported_description, transferred_id, starting_balance_flag, schedule, sort_order, cleared, isParent, isChild, parent_id)
    VALUES (@id, @acct, @category, @amount, @payee, @notes, @date, @imported, @link, @opening, @schedule, @sort, 1,
      @isParent, @isChild, @parent)`);
  const insert = (/** @type {Record<string, any>} */ row) =>
    statement.run({ imported: null, link: null, opening: 0, schedule: null, isParent: 0, isChild: 0, parent: null, ...row });
  entries.forEach((e, i) => {
    const row = {
      id: e.id, acct: e.acct, category: e.category ?? null, amount: e.amount, notes: e.notes ?? null,
      date: dateInt(e.date), opening: e.opening ? 1 : 0, schedule: e.schedule ?? null, sort: i + 1,
      payee: e.payee ? payees.get(e.payee) : null,
    };
    if (e.split) {
      insert({ ...row, category: null, isParent: 1 });
      e.split.forEach((part, n) => {
        const child = { ...row, id: `${e.id}-${n + 1}`, amount: part.amount, notes: part.notes ?? null, schedule: null,
          isChild: 1, parent: e.id, category: part.category ?? null, sort: i + 1 + (n + 1) / 10 };
        if (!part.transfer) { insert(child); return; }
        insert({ ...child, payee: transferPayee(part.transfer), link: `${child.id}-par` });
        insert({ ...child, id: `${child.id}-par`, acct: part.transfer, amount: -part.amount, payee: transferPayee(e.acct),
          link: child.id, isChild: 0, parent: null });
      });
      return;
    }
    if (!e.transfer) {
      insert({ ...row, imported: e.payee && !e.opening && !OFF_BUDGET.has(e.acct) ? e.payee.toUpperCase() : null });
      return;
    }
    // Categoria só do lado do orçamento, e só quando o outro lado é fora dele
    // (aporte, resgate); entre duas contas do orçamento a transferência não tem categoria.
    const crosses = OFF_BUDGET.has(e.acct) !== OFF_BUDGET.has(e.transfer);
    const pair = `${e.id}-par`;
    insert({ ...row, payee: transferPayee(e.transfer), link: pair,
      category: crosses && !OFF_BUDGET.has(e.acct) ? row.category : null });
    insert({ ...row, id: pair, acct: e.transfer, amount: -e.amount, payee: transferPayee(e.acct), link: e.id,
      category: crosses && OFF_BUDGET.has(e.acct) ? row.category : null, schedule: null, sort: i + 0.5 });
  });
}

/** Orçado Tracking, na tabela que a fronteira semântica escolhe para o modo. @param {any} db */
function _seedBudgets(db) {
  const table = budgetTableForMode('tracking');
  const insert = db.prepare(`INSERT INTO ${table} (id, month, category, amount, carryover) VALUES (?, ?, ?, ?, 0)`);
  for (const [month, cells] of Object.entries(budgets())) {
    const monthInt = Number(month.replace('-', ''));
    for (const [category, amount] of Object.entries(cells)) insert.run(`${monthInt}-${category}`, monthInt, category, amount);
  }
}

/** Próxima ocorrência depois de hoje: o livro paga tudo o que venceu até hoje.
 * @param {any} rule @param {(row: any, from: number, to: number) => any[]} occurrences */
function _nextDate(rule, occurrences) {
  const row = { _date: JSON.stringify(rule), next_date: dateInt(rule.start) };
  const [next] = occurrences(row, dateInt(TODAY) + 1, 20991231);
  return next ? next.next_date : 20991231;
}

/** @param {any} db @param {Map<string, string>} payees */
function _seedSchedules(db, payees) {
  const { _occurrencesInWindow } = require('../../../actual/cash-events.js');
  const rule = db.prepare('INSERT INTO rules (id, stage, conditions, actions) VALUES (?, NULL, ?, ?)');
  const schedule = db.prepare('INSERT INTO schedules (id, rule, active, completed, name) VALUES (?, ?, 1, 0, ?)');
  const next = db.prepare(`INSERT INTO schedules_next_date (id, schedule_id, local_next_date, local_next_date_ts,
    base_next_date, base_next_date_ts) VALUES (?, ?, ?, 0, ?, 0)`);
  const paths = db.prepare('INSERT INTO schedules_json_paths (schedule_id, payee, account, amount, date) VALUES (?, ?, ?, ?, ?)');
  for (const [id, name, category, acct, amount, date, extra = {}] of SCHEDULES) {
    const payee = extra.transfer ? transferPayee(extra.transfer) : payees.get(extra.payee);
    const conditions = [
      { field: 'payee', op: 'is', value: payee },
      { field: 'account', op: 'is', value: acct },
      { field: 'amount', op: extra.approx ? 'isapprox' : 'is', value: amount },
      { field: 'date', op: 'isapprox', value: date },
    ];
    const actions = category ? [{ field: 'category', op: 'set', value: category }] : [];
    rule.run(`r_${id}`, JSON.stringify(conditions), JSON.stringify(actions));
    schedule.run(id, `r_${id}`, name);
    const nextInt = _nextDate(date, _occurrencesInWindow);
    next.run(`nd_${id}`, id, nextInt, nextInt);
    paths.run(id, '$[0]', '$[1]', '$[2]', '$[3]');
  }
}

/** Cria o banco em `dbPath` com o livro inteiro. @param {string} dbPath
 * @param {import('./ledger.js').Entry[]} entries */
function seedDatabase(dbPath, entries) {
  const db = new Database(dbPath);
  try {
    db.exec(fs.readFileSync(SCHEMA, 'utf8'));
    db.transaction(() => {
      const payees = _seedCatalog(db, entries);
      _seedTransactions(db, entries, payees);
      _seedBudgets(db);
      _seedSchedules(db, payees);
    })();
  } finally {
    db.close();
  }
}

module.exports = { seedDatabase, OFF_BUDGET };
