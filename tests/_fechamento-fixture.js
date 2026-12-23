'use strict';
// Orçamento sintético (mesmas tabelas do Actual) e banco do Actual+ temporário para os testes
// do fechamento de mês. Nomes e valores são fictícios; dinheiro em centavos.

require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { openDatabase } = require('../lib/db.js');
const { createFechamentoStore } = require('../actual/fechamento-mes-store.js');

const ORCAMENTO = 'orcamento-sintetico';

const SCHEMA = `
  CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, offbudget INTEGER DEFAULT 0,
    closed INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
  CREATE TABLE category_groups (id TEXT PRIMARY KEY, name TEXT, is_income INTEGER DEFAULT 0,
    hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
  CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT, cat_group TEXT,
    hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
  CREATE TABLE payees (id TEXT PRIMARY KEY, name TEXT, transfer_acct TEXT,
    tombstone INTEGER DEFAULT 0);
  CREATE TABLE category_mapping (id TEXT PRIMARY KEY, transferId TEXT);
  CREATE TABLE transactions (id TEXT PRIMARY KEY, acct TEXT, category TEXT, amount INTEGER,
    date INTEGER, description TEXT, notes TEXT, transferred_id TEXT, isParent INTEGER DEFAULT 0,
    isChild INTEGER DEFAULT 0, parent_id TEXT, starting_balance_flag INTEGER DEFAULT 0,
    tombstone INTEGER DEFAULT 0);
  INSERT INTO payees(id, name, transfer_acct) VALUES ('loja', 'Loja Exemplo', NULL),
    ('feira', 'Feira Exemplo', NULL), ('para-reserva', '', 'poupanca');
  INSERT INTO accounts(id, name, offbudget) VALUES ('conta', 'Conta Exemplo', 0),
    ('poupanca', 'Reserva Exemplo', 0), ('fora', 'Bem Exemplo', 1), ('dolar', 'Conta Exemplo USD', 0);
  INSERT INTO category_groups(id, name, is_income) VALUES ('gastos', 'Gastos', 0),
    ('receitas', 'Receitas', 1), ('xfers', 'Xfers', 0);
  INSERT INTO categories(id, name, cat_group) VALUES ('mercado', 'Mercado', 'gastos'),
    ('lazer', 'Lazer', 'gastos'), ('salario', 'Salário', 'receitas'), ('interno', 'Interno', 'xfers');
`;

/** Insere um lançamento; só o que o teste precisa dizer. */
function lancar(db, id, amount, extra = {}) {
  const linha = { id, acct: 'conta', category: 'mercado', amount, date: 20260510,
    transferred_id: null, isParent: 0, isChild: 0, parent_id: null, notes: 'nota sigilosa',
    description: 'favorecido-sigiloso', ...extra };
  const campos = Object.keys(linha);
  db.prepare(`INSERT INTO transactions(${campos}) VALUES (${campos.map(c => `@${c}`)})`).run(linha);
}

/** Muda colunas de uma linha, como faria outro cliente do Actual (sem evento). */
function editar(db, id, campos, tabela = 'transactions') {
  const nomes = Object.keys(campos);
  db.prepare(`UPDATE ${tabela} SET ${nomes.map(n => `${n} = @${n}`)} WHERE id = @alvo`)
    .run({ ...campos, alvo: id });
}

function orcamento(file = ':memory:') {
  const db = new Database(file);
  db.exec(SCHEMA);
  return db;
}

function bancoActualPlus() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fechamento-'));
  const db = openDatabase(path.join(dir, 'actualplus.sqlite'));
  return { dir, db, store: createFechamentoStore({ db }) };
}

module.exports = { ORCAMENTO, lancar, editar, orcamento, bancoActualPlus };
