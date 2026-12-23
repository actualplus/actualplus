'use strict';
// Dívida sem Pluggy só anda por lançamento manual: o razão fica velho em silêncio
// (prestações não lançadas não geram aviso). Fixture com o schema REAL do Actual.
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readManualDebtFreshness } = require('../actual/dividas-desatualizadas.js');

const TODAY = '2026-09-16';

function fixture() {
  const db = new Database(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  return db;
}

/** @param {import('better-sqlite3').Database} db */
function account(db, id, { offbudget = 1, closed = 0, sync = null } = {}) {
  db.prepare('INSERT INTO accounts (id, name, offbudget, closed, account_sync_source) VALUES (?, ?, ?, ?, ?)')
    .run(id, `Nome vivo ${id}`, offbudget, closed, sync);
}

let seq = 0;
/** @param {import('better-sqlite3').Database} db */
function txn(db, acct, date, { amount = 100, tombstone = 0, isParent = 0 } = {}) {
  seq++;
  db.prepare('INSERT INTO transactions (id, acct, date, amount, tombstone, isParent) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`t${seq}`, acct, Number(date.replace(/-/g, '')), amount, tombstone, isParent);
}

const FIN = { id: 'fin', rotulo: 'Dívida Imóvel', papel: 'emprestimo' };

test('último lançamento há 36 dias é desatualizado; há 35, não', () => {
  const db = fixture();
  account(db, 'fin');
  account(db, 'credora');
  txn(db, 'fin', '2026-08-11');
  txn(db, 'credora', '2026-08-12');
  const contas = [FIN, { id: 'credora', rotulo: 'Empréstimo B', papel: 'emprestimo' }];

  assert.deepEqual(readManualDebtFreshness(db, contas, TODAY), [
    { id: 'fin', rotulo: 'Dívida Imóvel', lastEntryDate: '2026-08-11', daysSince: 36, stale: true },
    { id: 'credora', rotulo: 'Empréstimo B', lastEntryDate: '2026-08-12', daysSince: 35, stale: false },
  ]);
});

test('conta sem lançamento nenhum é desatualizada, sem data', () => {
  const db = fixture();
  account(db, 'fin');
  assert.deepEqual(readManualDebtFreshness(db, [FIN], TODAY), [
    { id: 'fin', rotulo: 'Dívida Imóvel', lastEntryDate: null, daysSince: null, stale: true },
  ]);
});

test('lançamento futuro, apagado ou pai de split não conta como atualização', () => {
  const db = fixture();
  account(db, 'fin');
  txn(db, 'fin', '2026-07-01');
  txn(db, 'fin', '2026-10-01');
  txn(db, 'fin', '2026-09-01', { tombstone: 1 });
  txn(db, 'fin', '2026-09-02', { isParent: 1 });

  const [row] = readManualDebtFreshness(db, [FIN], TODAY);
  assert.equal(row.lastEntryDate, '2026-07-01');
  assert.equal(row.stale, true);
});

test('fica de fora: conta sincronizada pela Pluggy, conta encerrada, outro papel e conta ausente', () => {
  const db = fixture();
  account(db, 'mp', { sync: 'pluggyai' });
  account(db, 'velho', { closed: 1 });
  account(db, 'cc', { offbudget: 0 });
  txn(db, 'mp', '2026-01-01');
  txn(db, 'velho', '2026-01-01');
  txn(db, 'cc', '2026-01-01');
  const contas = [
    { id: 'mp', rotulo: 'Empréstimo A', papel: 'emprestimo' },
    { id: 'velho', rotulo: 'Antigo', papel: 'emprestimo' },
    { id: 'cc', rotulo: 'Conta', papel: 'corrente' },
    { id: 'apagada', rotulo: 'Apagada', papel: 'emprestimo' },
  ];
  assert.deepEqual(readManualDebtFreshness(db, contas, TODAY), []);
});

test('conta com condições "sem correção" não é marcada desatualizada; as demais continuam', () => {
  const db = fixture();
  account(db, 'fin');
  account(db, 'credora');
  txn(db, 'fin', '2026-06-01');
  txn(db, 'credora', '2026-06-01');
  const contas = [FIN, { id: 'credora', rotulo: 'Empréstimo B', papel: 'emprestimo' }];

  const result = readManualDebtFreshness(db, contas, TODAY, new Set(['fin']));
  assert.deepEqual(result.map(r => [r.id, r.stale]), [['fin', false], ['credora', true]]);
  assert.equal(result[0].daysSince, 107, 'a data do último lançamento continua informada');
});
