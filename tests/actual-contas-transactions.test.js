'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const {
  _mergeAccountTransactions,
} = require('../actual/insights.js');

test('_mergeAccountTransactions: attaches transactions to matching accounts', () => {
  const accounts = [
    { id: 'acct-1', name: 'Conta B', offbudget: 0, balance: 320000 },
    { id: 'acct-2', name: 'Itaú',   offbudget: 0, balance: 50000 },
  ];
  const txns = [
    { id: 't1', amount: -4590, date: 20260614, notes: 'Ifood', imported_payee: '', category: 'cat-food', account: 'acct-1' },
    { id: 't2', amount: 1850000, date: 20260610, notes: 'Salário', imported_payee: '', category: 'cat-income', account: 'acct-1' },
    { id: 't3', amount: -2000, date: 20260613, notes: '', imported_payee: 'Café', category: null, account: 'acct-2' },
  ];
  // budgetedRows with category name map
  const budgetedRows = [
    { id: 'cat-food',   cat: 'Alimentação', grp: 'Essenciais' },
    { id: 'cat-income', cat: 'Receita',        grp: 'Receitas' },
  ];

  const merged = _mergeAccountTransactions(accounts, txns, budgetedRows);

  assert.equal(merged.length, 2);

  const nubank = merged.find(a => a.id === 'acct-1');
  assert.ok(nubank);
  assert.equal(nubank.transactions.length, 2);
  assert.equal(nubank.transactions[0].id, 't1');
  assert.equal(nubank.transactions[0].amount, -4590);
  assert.equal(nubank.transactions[0].description, 'Ifood');
  assert.equal(nubank.transactions[0].categoryName, 'Alimentação');
  assert.equal(nubank.transactions[0].date, '2026-06-14');

  const itau = merged.find(a => a.id === 'acct-2');
  assert.ok(itau);
  assert.equal(itau.transactions.length, 1);
  assert.equal(itau.transactions[0].description, 'Café');
  assert.equal(itau.transactions[0].categoryName, null);
});

test('_mergeAccountTransactions: account with no transactions gets empty array', () => {
  const accounts = [{ id: 'acct-empty', name: 'Vazia', offbudget: 0, balance: 0 }];
  const merged = _mergeAccountTransactions(accounts, [], []);
  assert.equal(merged[0].transactions.length, 0);
});

test('_mergeAccountTransactions: transactions sorted by date DESC, id DESC', () => {
  const accounts = [{ id: 'a1', name: 'Test', offbudget: 0, balance: 0 }];
  const txns = [
    { id: 't-old', amount: -100, date: 20260601, notes: 'Old', imported_payee: '', category: null, account: 'a1' },
    { id: 't-new', amount: -200, date: 20260614, notes: 'New', imported_payee: '', category: null, account: 'a1' },
  ];
  const merged = _mergeAccountTransactions(accounts, txns, []);
  assert.equal(merged[0].transactions[0].id, 't-new');
  assert.equal(merged[0].transactions[1].id, 't-old');
});

test('_mergeAccountTransactions: preserves existing account properties', () => {
  const accounts = [{ id: 'a1', name: 'Conta B', offbudget: 0, balance: 320000, extra: 'keep' }];
  const merged = _mergeAccountTransactions(accounts, [], []);
  const a = merged[0];
  assert.equal(a.id, 'a1');
  assert.equal(a.name, 'Conta B');
  assert.equal(a.balance, 320000);
  assert.equal(a.extra, 'keep');
  assert.deepEqual(a.transactions, []);
});

test('_mergeAccountTransactions: transfer transaction has transferAccount set', () => {
  const accounts = [
    { id: 'acct-1', name: 'Conta B', offbudget: 0, balance: 320000 },
    { id: 'acct-2', name: 'Investimentos', offbudget: 0, balance: 50000 },
  ];
  const txns = [
    { id: 't1', amount: -50000, date: 20260614, notes: '', imported_payee: '', category: null, account: 'acct-1', transfer_id: 't1-pair', transfer_account: 'Investimentos' },
  ];
  const merged = _mergeAccountTransactions(accounts, txns, []);

  const nubank = merged.find(a => a.id === 'acct-1');
  assert.ok(nubank);
  assert.equal(nubank.transactions.length, 1);
  assert.equal(nubank.transactions[0].transferAccount, 'Investimentos');
  assert.equal(nubank.transactions[0].categoryName, null);
});

test('_mergeAccountTransactions: non-transfer has transferAccount null', () => {
  const accounts = [{ id: 'a1', name: 'Conta B', offbudget: 0, balance: 100000 }];
  const txns = [
    { id: 't1', amount: -4590, date: 20260614, notes: 'Ifood', imported_payee: '', category: 'cat-food', account: 'a1', transfer_id: null, transfer_account: null },
  ];
  const budgetedRows = [{ id: 'cat-food', cat: 'Alimentação', grp: 'Essenciais' }];
  const merged = _mergeAccountTransactions(accounts, txns, budgetedRows);

  assert.equal(merged[0].transactions[0].transferAccount, null);
  assert.equal(merged[0].transactions[0].categoryName, 'Alimentação');
});
