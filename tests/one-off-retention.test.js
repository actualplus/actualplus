'use strict';
require('./_setup');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pruneOneOffBackups } = require('../scripts/one-off-safety.js');

const NOW = new Date('2026-09-26T12:00:00.000Z');

function setup(t, names) {
  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-one-off-'));
  t.after(() => fs.rmSync(backupDir, { recursive: true, force: true }));
  for (const name of names) fs.writeFileSync(path.join(backupDir, name), 'x');
  return backupDir;
}

const stamp = day => `2026-${day}T10-00-00-000Z`;

test('retenção apaga backups antigos e o manifesto, mantendo os 3 mais novos de cada origem', t => {
  // Falha se a poda deixar menos de 3 pontos de restauração ou misturar orçamento e estado.
  const budget = ['06-01', '06-02', '07-01', '07-02', '08-01'].map(day => `db.sqlite.cleanup-consistency.${stamp(day)}.bak`);
  const state = ['05-01', '05-02', '05-03', '05-04'].map(day => `state.json.pre-backfill-conta.${stamp(day)}.bak`);
  const backupDir = setup(t, [...budget, `${budget[0]}.manifest.json`, `${budget[4]}.manifest.json`, ...state]);

  assert.deepEqual(pruneOneOffBackups({ backupDir, now: NOW }), { files: 4 });

  assert.deepEqual(fs.readdirSync(backupDir).sort(),
    [...budget.slice(2), `${budget[4]}.manifest.json`, ...state.slice(1)].sort());
});

test('retenção não apaga backup com menos de 30 dias', t => {
  const names = ['09-01', '09-02', '09-03', '09-04', '09-05'].map(day => `db.sqlite.import-integrity-x.${stamp(day)}.bak`);
  const backupDir = setup(t, names);
  assert.deepEqual(pruneOneOffBackups({ backupDir, now: NOW }), { files: 0 });
});

test('retenção ignora nomes fora do padrão e os backups das aplicações de regras', t => {
  // Os das aplicações têm retenção própria, que preserva rollback_failed.
  const newest = ['08-01', '08-02', '08-03'].map(day => `db.sqlite.tag.${stamp(day)}.bak`);
  const untouched = [
    'db.sqlite.bak',
    'db.sqlite.antes-da-faxina.bak',
    `outro.sqlite.tag.${stamp('01-01')}.bak`,
    `db.sqlite.tag.${stamp('01-01')}.bak.gz`,
    `db.sqlite.pre-import-rules-a1111111.${stamp('01-01')}.bak`,
    `db.sqlite.pre-import-rules-rollback-a1111111.${stamp('01-01')}.bak`,
    `db.sqlite.tag.${stamp('01-01')}.manifest.json`,
  ];
  const backupDir = setup(t, [...newest, ...untouched]);
  fs.mkdirSync(path.join(backupDir, '2026-01-01'));

  assert.deepEqual(pruneOneOffBackups({ backupDir, now: NOW }), { files: 0 });
  assert.equal(fs.readdirSync(backupDir).length, newest.length + untouched.length + 1);
});

test('retenção sem pasta de backups não faz nada', t => {
  const backupDir = path.join(setup(t, []), 'ausente');
  assert.deepEqual(pruneOneOffBackups({ backupDir, now: NOW }), { files: 0 });
});
