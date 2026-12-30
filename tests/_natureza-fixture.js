'use strict';
// Orçamento fictício mínimo sobre o schema real do Actual, para os testes de natureza.

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

/** Contas, grupos, categorias e favorecidos; os lançamentos quem põe é `add`/`transfer`. */
function criarOrcamento(dbPath) {
  const db = new Database(dbPath);
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  db.prepare("INSERT INTO preferences (id, value) VALUES ('budgetType', 'tracking')").run();
  const account = db.prepare(
    'INSERT INTO accounts (id, name, offbudget, closed, sort_order) VALUES (?, ?, ?, ?, 0)');
  for (const [id, name, offbudget, closed] of [['cc', 'Conta', 0, 0], ['cartao', 'Cartão', 0, 0],
    ['antiga', 'Conta Antiga', 0, 1], ['usd', 'Conta (USD)', 0, 0], ['inv', 'Investimentos', 1, 0],
    ['fora', 'Bem', 1, 0], ['emp', 'Empréstimo', 1, 0]]) account.run(id, name, offbudget, closed);
  const group = db.prepare(
    'INSERT INTO category_groups (id, name, is_income, hidden) VALUES (?, ?, ?, ?)');
  for (const row of [['g_rec', 'Receitas', 1, 0], ['g_casa', 'Moradia', 0, 0],
    ['g_oculto', 'Oculto', 0, 1], ['g_xfer', '🔄 Xfers', 0, 0],
    ['g_guardar', 'Guardar', 0, 0]]) group.run(...row);
  const category = db.prepare(
    'INSERT INTO categories (id, name, cat_group, is_income, hidden) VALUES (?, ?, ?, ?, 0)');
  const mapping = db.prepare('INSERT INTO category_mapping (id, transferId) VALUES (?, ?)');
  for (const [id, name, groupId] of [['c_sal', 'Salário', 'g_rec'], ['c_casa', 'Aluguel', 'g_casa'],
    ['c_oculta', 'Esquecida', 'g_oculto'], ['c_emprestimo', 'Empréstimos', 'g_xfer'],
    ['c_invest', 'Investimentos', 'g_guardar'], ['c_reserva', 'Economias', 'g_guardar']]) {
    category.run(id, name, groupId, groupId === 'g_rec' ? 1 : 0);
    mapping.run(id, id);
  }
  mapping.run('c_casa_antiga', 'c_casa');
  const payee = db.prepare('INSERT INTO payees (id, name, transfer_acct) VALUES (?, ?, ?)');
  const payeeMapping = db.prepare('INSERT INTO payee_mapping (id, targetId) VALUES (?, ?)');
  for (const id of ['cc', 'cartao', 'antiga', 'usd', 'inv', 'fora', 'emp']) {
    payee.run(`p_${id}`, null, id);
    payeeMapping.run(`p_${id}`, `p_${id}`);
  }
  const txn = db.prepare(`
    INSERT INTO transactions (id, acct, category, amount, description, date, transferred_id,
      starting_balance_flag, isParent, isChild, parent_id, sort_order)
    VALUES (@id, @acct, @category, @amount, @payee, @date, @link, @flag, @isParent, @isChild,
      @parent, 0)`);
  const add = (id, acct, amount, date, extra = {}) => txn.run({ id, acct, amount, date,
    category: null, payee: null, link: null, flag: 0, isParent: 0, isChild: 0, parent: null,
    ...extra });
  const transfer = (id, from, to, amount, date, category = null) => {
    add(id, from, amount, date, { payee: `p_${to}`, link: `${id}-par`, category });
    add(`${id}-par`, to, -amount, date, { payee: `p_${from}`, link: id });
  };
  return { db, add, transfer };
}

module.exports = { criarOrcamento };
