'use strict';
require('./_setup');

const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readRawAllocations, readAllocationStats } = require('../actual/budget-semantics.js');

test('readRawAllocations: escolhe tabela por modo e limita o intervalo', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE reflect_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER, carryover INTEGER);
    CREATE TABLE zero_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER, carryover INTEGER);
  `);
  db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?,?)').run('r1', 202608, 'c1', 100, 0);
  db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?,?)').run('r2', 202609, 'c1', 200, 1);
  db.prepare('INSERT INTO zero_budgets VALUES (?,?,?,?,?)').run('z1', 202608, 'c1', 500, 1);
  assert.deepEqual(readRawAllocations(db, 'tracking', '2026-08', '2026-08'), [{
    id: 'r1', month: 202608, category: 'c1', amount: 100, carryover: 0, goal: null, long_goal: null,
  }]);
  assert.deepEqual(readRawAllocations(db, 'envelope', '2026-08', '2026-08'), [{
    id: 'z1', month: 202608, category: 'c1', amount: 500, carryover: 1, goal: null, long_goal: null,
  }]);
  db.close();
});

test('readRawAllocations e readAllocationStats: Envelope não lê antes da fronteira', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE reflect_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER, carryover INTEGER);
    CREATE TABLE zero_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER, carryover INTEGER);
  `);
  db.prepare('INSERT INTO zero_budgets VALUES (?,?,?,?,?)').run('z-reset', 202612, 'c1', 900, 0);
  db.prepare('INSERT INTO zero_budgets VALUES (?,?,?,?,?)').run('z-open', 202701, 'c1', 500, 0);
  db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?,?)').run('r1', 202612, 'c1', 100, 0);
  const boundary = { envelopeStart: '2027-01' };

  assert.deepEqual(readRawAllocations(db, 'envelope', '2026-12', '2027-01', boundary).map(row => row.id),
    ['z-open']);
  assert.deepEqual(readRawAllocations(db, 'envelope', '2026-12', '2026-12', boundary), []);
  assert.deepEqual(readRawAllocations(db, 'envelope', '2026-12', '2027-01', { envelopeStart: '' })
    .map(row => row.id), ['z-reset', 'z-open']);
  assert.deepEqual(readRawAllocations(db, 'tracking', '2026-12', '2026-12', boundary).map(row => row.id),
    ['r1']);
  assert.deepEqual(readAllocationStats(db, 'envelope', 202601, 202712, boundary), {
    exists: true, rows: 1, months: 1, firstMonth: 202701, lastMonth: 202701,
  });
  db.close();
});

test('readRawAllocations: não interpola entrada livre no nome da tabela', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE reflect_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER)');
  assert.throws(() => readRawAllocations(db, 'tracking; DROP TABLE reflect_budgets', '2026-08'));
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='reflect_budgets'").get().name, 'reflect_budgets');
  db.close();
});

test('readAllocationStats: resume cobertura e tolera a tabela do outro modo ausente', () => {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE reflect_budgets (id TEXT, month INTEGER, category TEXT, amount INTEGER)');
  db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?)').run('r1', 202701, 'c1', 100);
  db.prepare('INSERT INTO reflect_budgets VALUES (?,?,?,?)').run('r2', 202708, 'c1', 200);
  assert.deepEqual(readAllocationStats(db, 'tracking', 202701, 202712), {
    exists: true, rows: 2, months: 2, firstMonth: 202701, lastMonth: 202708,
  });
  assert.deepEqual(readAllocationStats(db, 'envelope', 202701, 202712), {
    exists: false, rows: 0, months: 0, firstMonth: null, lastMonth: null,
  });
  db.close();
});

test('budget table boundary: tabelas não aparecem em código produtivo fora da camada', () => {
  const actualDir = path.join(__dirname, '..', 'actual');
  const offenders = fs.readdirSync(actualDir)
    .filter(file => file.endsWith('.js') && file !== 'budget-semantics.js')
    .filter(file => {
      const source = fs.readFileSync(path.join(actualDir, file), 'utf8')
        .replace(/\/\/.*$/gm, '')
        .replace(/\/\*[\s\S]*?\*\//g, '');
      return /(?:reflect_budgets|zero_budgets)/.test(source);
    });
  assert.deepEqual(offenders, [], `acesso direto às tabelas fora da camada: ${offenders.join(', ')}`);
});
