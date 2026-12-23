'use strict';
// @ts-check
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');

const { _bucketizeRow, _bucketSets } = require('../actual/insights.js');
const config = require('../config/config.js');

test('_bucketSets: normaliza (trim) FIXED_CATEGORIES/GUILT_FREE_CATEGORIES da config', () => {
  const origFixed = config.actualBudget.fixedCategories;
  const origGf    = config.actualBudget.guiltFreeCategories;
  try {
    config.actualBudget.fixedCategories     = [' Moradia ', 'Saúde'];
    config.actualBudget.guiltFreeCategories = ['Lazer '];
    const { fixedSet, guiltFreeSet } = _bucketSets();
    assert.ok(fixedSet.has('Moradia') && fixedSet.has('Saúde'));
    assert.ok(guiltFreeSet.has('Lazer'));
    assert.equal(_bucketizeRow({ grp: 'Moradia', cat: 'Aluguel' }, fixedSet, guiltFreeSet), 'fixed');
  } finally {
    config.actualBudget.fixedCategories     = origFixed;
    config.actualBudget.guiltFreeCategories = origGf;
  }
});

test('_bucketSets: referência por ID resolve contra o banco vivo (renomeação incluída)', () => {
  const fs       = require('fs');
  const os       = require('os');
  const path     = require('path');
  const Database = require('better-sqlite3');

  const tmpDir    = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-bucketsets-'));
  const budgetDir = path.join(tmpDir, 'test-budget-id');
  fs.mkdirSync(budgetDir);
  const db = new Database(path.join(budgetDir, 'db.sqlite'));
  db.exec(`
    CREATE TABLE category_groups (id TEXT, name TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0);
  `);
  db.prepare('INSERT INTO category_groups (id, name) VALUES (?,?)').run('g-moradia', '🏠 Moradia');
  db.prepare('INSERT INTO categories (id, name, cat_group) VALUES (?,?,?)').run('c-alu', 'Aluguel', 'g-moradia');
  db.prepare("UPDATE category_groups SET name = '🏠 Casa' WHERE id = 'g-moradia'").run();
  db.close();

  const origDataDir = config.actualBudget.dataDir;
  const origFixed   = config.actualBudget.fixedCategories;
  config.actualBudget.dataDir = tmpDir;
  config.actualBudget.fixedCategories = [{ id: 'g-moradia', rotulo: '🏠 Moradia', tipo: 'grupo' }];
  for (const m of ['../actual/db.js', '../actual/insights.js']) {
    delete require.cache[require.resolve(m)];
  }
  try {
    const { _bucketSets } = require('../actual/insights.js');
    const { fixedSet } = _bucketSets();
    assert.ok(fixedSet.has('🏠 Casa'), 'a referência precisa casar o nome AGORA do grupo');
    assert.ok(!fixedSet.has('🏠 Moradia'), 'o rótulo guardado não vale como nome vivo');
  } finally {
    config.actualBudget.dataDir = origDataDir;
    config.actualBudget.fixedCategories = origFixed;
    fs.rmSync(tmpDir, { recursive: true, force: true });
    for (const m of ['../actual/db.js', '../actual/insights.js']) {
      delete require.cache[require.resolve(m)];
    }
  }
});

test('_bucketizeRow: matches by group name (regression)', () => {
  const fixed = new Set(['Moradia']);
  const gf    = new Set();
  const row   = { grp: 'Moradia', cat: 'Aluguel' };
  assert.equal(_bucketizeRow(row, fixed, gf), 'fixed');
});

test('_bucketizeRow: matches by category name when group does not match (bug fix)', () => {
  const fixed = new Set(['Aluguel']);
  const gf    = new Set();
  const row   = { grp: 'Moradia', cat: 'Aluguel' };
  assert.equal(_bucketizeRow(row, fixed, gf), 'fixed');
});

test('_bucketizeRow: matches guilt-free by group name', () => {
  const fixed = new Set();
  const gf    = new Set(['Restaurantes']);
  const row   = { grp: 'Restaurantes', cat: 'Almoço' };
  assert.equal(_bucketizeRow(row, fixed, gf), 'guiltFree');
});

test('_bucketizeRow: matches guilt-free by category name when group does not match (bug fix)', () => {
  const fixed = new Set();
  const gf    = new Set(['Almoço']);
  const row   = { grp: 'Lazer', cat: 'Almoço' };
  assert.equal(_bucketizeRow(row, fixed, gf), 'guiltFree');
});

test('_bucketizeRow: returns "other" when nothing matches', () => {
  const row = { grp: 'Lazer', cat: 'Cinema' };
  assert.equal(_bucketizeRow(row, new Set(['Moradia']), new Set(['Restaurantes'])), 'other');
});

test('_bucketizeRow: fixed takes priority over guiltFree when both sets contain the name', () => {
  const fixed = new Set(['Internet']);
  const gf    = new Set(['Internet']);
  const row   = { grp: 'Casa', cat: 'Internet' };
  assert.equal(_bucketizeRow(row, fixed, gf), 'fixed');
});

test('_bucketizeRow: empty sets → every row is "other"', () => {
  const fixed = new Set();
  const gf    = new Set();
  const rows  = [
    { grp: 'Moradia',      cat: 'Aluguel' },
    { grp: 'Restaurantes', cat: 'Almoço'  },
    { grp: 'Lazer',        cat: 'Cinema'  },
  ];
  for (const row of rows) assert.equal(_bucketizeRow(row, fixed, gf), 'other');
});

test('_bucketizeRow: trimmed-string sets (matching real config build) work correctly', () => {
  // Replica do padrão real:
  //   new Set((config.actualBudget.fixedCategories || []).map(s => s.trim()))
  const rawFixed = ['  Aluguel  ', 'Internet\t', '\nLuz'];
  const rawGf    = [' Restaurantes ', 'Cinema '];
  const fixed = new Set(rawFixed.map(s => s.trim()));
  const gf    = new Set(rawGf.map(s => s.trim()));

  assert.equal(_bucketizeRow({ grp: 'Moradia',      cat: 'Aluguel'      }, fixed, gf), 'fixed');
  assert.equal(_bucketizeRow({ grp: 'Casa',         cat: 'Internet'     }, fixed, gf), 'fixed');
  assert.equal(_bucketizeRow({ grp: 'Contas',       cat: 'Luz'          }, fixed, gf), 'fixed');
  assert.equal(_bucketizeRow({ grp: 'Restaurantes', cat: 'Almoço'       }, fixed, gf), 'guiltFree');
  assert.equal(_bucketizeRow({ grp: 'Lazer',        cat: 'Cinema'       }, fixed, gf), 'guiltFree');
  assert.equal(_bucketizeRow({ grp: 'Outros',       cat: 'Não-mapeado'  }, fixed, gf), 'other');
});
