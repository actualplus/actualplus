'use strict';

require('./_setup');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const config = require('../config/config.js');
const sdk = require('../actual/sdk.js');
const { buildFixture, payslipDocFixture } = require('./_um-numero-fixture.js');

const CLOSED = '2026-08';
const CURRENT = '2026-09';
const MONTHS = ['2026-06', '2026-07', CLOSED, CURRENT, '2026-10'];
const NOW = new Date(2026, 8, 15, 12);
const sum = (rows, read) => rows.reduce((total, row) => total + read(row), 0);

function snapshot(db, month, mode) {
  const ym = Number(month.replace('-', ''));
  const table = mode === 'envelope' ? 'zero_budgets' : 'reflect_budgets';
  const activity = db.prepare(`
    SELECT c.id, c.name, c.hidden, b.amount AS allocation, SUM(t.amount) AS activity
    FROM categories c
    LEFT JOIN ${table} b ON b.category = c.id AND b.month = @ym
    LEFT JOIN category_mapping m ON m.transferId = c.id
    LEFT JOIN transactions t ON t.category = m.id AND t.date / 100 = @ym
      AND t.isParent = 0 AND t.acct IN ('abc123', 'cartao', 'antiga')
    WHERE c.cat_group = @group
    GROUP BY c.id
  `);
  const categoryGroups = db.prepare('SELECT id, name, is_income, hidden FROM category_groups').all().map(group => {
    const categories = activity.all({ group: group.id, ym }).map(row => {
      const budgeted = row.allocation ?? 0;
      const amount = row.activity ?? 0;
      return {
        id: row.id, name: row.name, hidden: Boolean(row.hidden), budgeted,
        ...(group.is_income ? { received: amount } : { spent: amount }),
        balance: budgeted + amount + (mode === 'envelope' && row.id === 'c_mercado' ? 9000 : 0),
        carryover: false,
      };
    });
    return {
      ...group, is_income: Boolean(group.is_income), hidden: Boolean(group.hidden), categories,
      budgeted: sum(categories, category => category.budgeted),
      balance: sum(categories, category => category.balance),
      ...(group.is_income ? { received: sum(categories, category => category.received) }
        : { spent: sum(categories, category => category.spent) }),
    };
  });
  const expenses = categoryGroups.filter(group => !group.is_income);
  const totalIncome = sum(categoryGroups.filter(group => group.is_income), group => group.received);
  const allocated = sum(expenses, group => group.budgeted);
  return {
    month, categoryGroups, totalIncome,
    totalBudgeted: mode === 'envelope' ? -allocated : allocated,
    totalSpent: sum(expenses, group => group.spent),
    totalBalance: sum(expenses, group => group.balance),
    incomeAvailable: totalIncome, toBudget: totalIncome - allocated,
    fromLastMonth: 0, lastMonthOverspent: 0, forNextMonth: 0,
  };
}

function seed(db, mode) {
  const table = mode === 'envelope' ? 'zero_budgets' : 'reflect_budgets';
  const insert = db.prepare(`INSERT INTO ${table} (id, month, category, amount) VALUES (?, ?, ?, ?)`);
  for (const month of MONTHS) {
    const ym = Number(month.replace('-', ''));
    for (const [id, amount] of [['c_aluguel', 260000], ['c_mercado', 50000], ['c_plano', -4000], ['c_invest', 42000]]) {
      insert.run(`${ym}-${id}`, ym, id, amount);
    }
    if (mode === 'tracking') insert.run(`${ym}-c_salario`, ym, 'c_salario', 520000);
  }
}

function harness(t, mode, fixture = `fechamento-${mode}`) {
  const file = path.join(config.CACHE_DIR, fixture + '.sqlite');
  buildFixture(file, { budgetType: mode });
  const db = new Database(file);
  t.after(() => db.close());
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  useLedger(db);
  config.actualBudget.fixedCategories = ['Moradia', 'Encargos'];
  config.actualBudget.guiltFreeCategories = ['Pessoal'];
  const card = { id: 'cartao', rotulo: 'Cartão', papel: 'cartao' };
  if (!config.actualBudget.contas.some(account => account.id === card.id)) {
    config.actualBudget.contas.push(card);
    config.actualBudget.accounts.push({ id: card.id, name: card.rotulo });
  }
  seed(db, mode);
  const credit = db.prepare("INSERT INTO transactions (id, acct, category, amount, date) VALUES (?, 'abc123', 'c_salario', ?, ?)");
  for (const [key, slip] of Object.entries(payslips().holerites).slice(2)) {
    credit.run(key, slip.liquido, Number(slip.disponibilidade.replaceAll('-', '')));
  }
  db.exec('INSERT OR IGNORE INTO payee_mapping (id, targetId) SELECT id, id FROM payees');
  return db;
}

const boundary = {
  db: null, mode: null, alter: raw => raw, months: MONTHS,
  unreadAccount: null, getScheduleDates: null, alterPayslips: raw => raw,
};
function install(t) {
  const fetchTransactions = sdk.fetchTransactions;
  t.mock.method(sdk, 'fetchTransactions', async (accountId, from, to) => {
    if (accountId === boundary.unreadAccount) throw new Error('conta sem leitura no razão sintético');
    return fetchTransactions(accountId, from, to);
  });
  t.mock.method(sdk, 'loadActualAPI', async () => ({
    getBudgetMonths: async () => boundary.months,
    ...(boundary.getScheduleDates ? { getScheduleDates: boundary.getScheduleDates } : {}),
    getBudgetMonth: async month => boundary.alter(snapshot(boundary.db, month, boundary.mode)),
  }));
  t.mock.method(require('../actual/holerite.js').payslipStore, 'read', () => boundary.alterPayslips(payslips()));
}

function payslips() {
  const doc = payslipDocFixture();
  for (const [type, day, net, label] of [
    ['ferias', 16, 71000, 'Férias'], ['decimoTerceiro', 18, 53000, '13º'], ['outro', 20, 29000, 'Abono'],
  ]) {
    doc.holerites[`2026-06:${type}`] = {
      ...doc.holerites['2026-06:plr'], tipo: type, parcela: type === 'decimoTerceiro' ? 2 : null, disponibilidade: `2026-06-${day}`,
      totalVencimentos: net, totalDescontos: 0, liquido: net,
      rubricas: [{ codigo: '1', descricao: label, tipo: 'vencimento', valor: net, natureza: 'provento' }],
    };
  }
  return doc;
}

function useLedger(db) {
  config.actualBudget.directDbPath = db.name;
  require('../actual/db.js').invalidateBudgetDbPathCache();
  boundary.db = db;
}

async function variant(db, edit, read) {
  const dir = fs.mkdtempSync(path.join(config.CACHE_DIR, 'variante-'));
  const file = path.join(dir, 'db.sqlite');
  await db.backup(file);
  const changed = new Database(file);
  try {
    changed.transaction(() => edit(changed))();
    useLedger(changed);
    return await read();
  } finally {
    useLedger(db);
    changed.close();
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
}

/** @param {string} month @param {(route: string) => boolean} [accept] */
async function readRoutes(month, accept = () => true) {
  const { ROUTES, dataChanged } = require('../daemon/http.js');
  await dataChanged();
  const payloads = {};
  for (const [route, entry] of Object.entries(ROUTES)) {
    if (!('cached' in entry) || !entry.cached || !accept(route)) continue;
    const cached = /** @type {{month: boolean, variants: string[][],
      get: (pathname: string, args: string[]) => Promise<{body: string}>}} */ (entry.cached);
    const requests = cached.month ? [[month]] : [[], ...cached.variants];
    for (const args of requests) {
      const key = !cached.month && args.length ? `${route} (${args.join(',')})` : route;
      const { body } = await cached.get(route.slice(4), args);
      const payload = JSON.parse(body);
      assert.equal(payload.ok, true, key);
      payloads[key] = payload;
    }
  }
  return payloads;
}

module.exports = { variant, boundary, CLOSED, CURRENT, harness, install, readRoutes, sum };
