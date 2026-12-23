'use strict';
require('./_setup');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createProposalStore } = require('../actual/import-rules/store.js');
const { pruneApplicationBackups } = require('../actual/import-rules/backup.js');

const NOW = new Date('2026-09-26T12:00:00.000Z');
const OLD = '2026-08-01T12:00:00.000Z';
const RECENT = '2026-09-20T12:00:00.000Z';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-import-rules-backup-'));
  const backupDir = path.join(dir, 'backups');
  fs.mkdirSync(backupDir);
  const store = createProposalStore({ dbPath: path.join(dir, 'learning.sqlite') });
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  /** Grava uma aplicação com status e data fixos e os arquivos que ela deixaria. */
  function application(id, status, completedAt, { tag = 'pre-import-rules', manifestKind = 'apply' } = {}) {
    const backupPath = path.join(backupDir, `db.sqlite.${tag}-${id}.2026-08-01T12-00-00-000Z.bak`);
    const manifestPath = `${backupPath}.manifest.json`;
    fs.writeFileSync(backupPath, 'copia do orcamento');
    fs.writeFileSync(manifestPath, JSON.stringify({ kind: manifestKind }));
    const db = new Database(store.dbPath);
    try {
      db.prepare(`INSERT INTO regras_applications(id, status, proposal_ids_json, backup_path, backup_sha256, manifest_path, started_at, completed_at)
        VALUES (?, ?, '[]', ?, ?, ?, ?, ?)`).run(id, status, backupPath, 'a'.repeat(64), manifestPath, completedAt, completedAt);
    } finally { db.close(); }
    return path.basename(backupPath);
  }
  return { store, backupDir, application };
}

test('retenção apaga só o que nada mais usa, depois de 30 dias', t => {
  // Fails if a still-rollbackable backup is deleted, or if dead backups pile up forever.
  const { store, backupDir, application } = setup(t);
  const ids = {
    completed: 'a1111111-1111-4111-8111-111111111111',
    recentCompleted: 'a7777777-7777-4777-8777-777777777777',
    failed: 'a2222222-2222-4222-8222-222222222222',
    rolledBack: 'a3333333-3333-4333-8333-333333333333',
    rollbackRecord: 'a4444444-4444-4444-8444-444444444444',
    rollbackFailed: 'a5555555-5555-4555-8555-555555555555',
    recentFailed: 'a6666666-6666-4666-8666-666666666666',
  };
  const kept = [
    application(ids.recentCompleted, 'completed', RECENT),
    application(ids.rollbackFailed, 'rollback_failed', OLD),
    application(ids.recentFailed, 'failed', RECENT),
  ];
  application(ids.completed, 'completed', OLD);
  application(ids.failed, 'failed', OLD);
  application(ids.rolledBack, 'rolled_back', OLD);
  application(ids.rollbackRecord, 'completed', OLD, { tag: 'pre-import-rules-rollback', manifestKind: 'rollback' });
  // Backup que uma operação posterior deixou de apontar: sai junto, pelo ID no nome.
  fs.writeFileSync(path.join(backupDir, `db.sqlite.pre-import-rules-${ids.rolledBack}.2026-07-30T00-00-00-000Z.bak`), 'orfao');
  fs.writeFileSync(path.join(backupDir, 'db.sqlite.pre-onbudget-rules.2026-08-01T00-00-00-000Z.bak'), 'outro script');

  const result = pruneApplicationBackups({ store, backupDir, now: NOW });

  assert.deepEqual(result, { applications: 4, files: 9 });
  const remaining = fs.readdirSync(backupDir).sort();
  assert.deepEqual(remaining, [
    ...kept.flatMap(name => [name, `${name}.manifest.json`]),
    'db.sqlite.pre-onbudget-rules.2026-08-01T00-00-00-000Z.bak',
  ].sort());
  assert.equal(store.getApplication(ids.failed).backupPath, null);
  assert.equal(store.getApplication(ids.failed).manifestPath, null);
  assert.equal(store.getApplication(ids.failed).backupSha256, 'a'.repeat(64), 'o hash fica como auditoria');
  assert.equal(store.getApplication(ids.failed).completedAt, OLD, 'esquecer arquivos não reescreve a data');
  assert.equal(store.getApplication(ids.completed).backupPath, null, 'concluída antiga é podada');
  assert.equal(store.getApplication(ids.completed).manifestPath, null);
  assert.ok(store.getApplication(ids.recentCompleted).backupPath);
  assert.ok(store.getApplication(ids.rollbackFailed).backupPath);

  assert.deepEqual(pruneApplicationBackups({ store, backupDir, now: NOW }), { applications: 0, files: 0 });
});

test('retenção sem pasta de backups não faz nada', t => {
  const { store, backupDir } = setup(t);
  fs.rmSync(backupDir, { recursive: true });
  assert.deepEqual(pruneApplicationBackups({ store, backupDir, now: NOW }), { applications: 0, files: 0 });
});

test('retenção conta os 30 dias a partir da conclusão, não do início', t => {
  const { store, backupDir, application } = setup(t);
  const id = 'a8888888-8888-4888-8888-888888888888';
  application(id, 'completed', RECENT);
  const db = new Database(store.dbPath);
  try { db.prepare('UPDATE regras_applications SET started_at = ? WHERE id = ?').run(OLD, id); } finally { db.close(); }
  assert.deepEqual(pruneApplicationBackups({ store, backupDir, now: NOW }), { applications: 0, files: 0 });
});

test('WAL do banco de aprendizado tem limite de tamanho', t => {
  // Falha se o WAL voltar a crescer sem encolher depois do checkpoint. O limite
  // vale por conexão, então só dá para observá-lo na abertura.
  const pragma = t.mock.method(Database.prototype, 'pragma');
  setup(t);
  assert.ok(pragma.mock.calls.some(call => call.arguments[0] === 'journal_size_limit = 4194304'));
});
