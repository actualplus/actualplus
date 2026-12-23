'use strict';
require('./_setup');

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  inventoryTree,
  auditMigration,
  applyMigration,
  _pathHash8,
} = require('../pluggy/migrate-folders.js');

let tmpDir;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pluggy-migration-test-'));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function _writeJson(relativePath, value) {
  const filePath = path.join(tmpDir, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value));
}

function _planFor(rows) {
  return {
    version: 1,
    treeMappings: rows.map(
      ([source, institutionName, itemIdPrefix, canonical]) => ({
        source,
        institutionName,
        itemIdPrefix,
        canonical,
      }),
    ),
    aliasMappings: [],
  };
}

function _singleTreePlan() {
  return _planFor([
    ['Mercado_Pago_a1b2c3d4', 'Mercado Pago', 'a1b2c3d4', true],
  ]);
}

test('auditMigration inventaria sem criar staging nem remover origem', () => {
  _writeJson('Mercado_Pago_a1b2c3d4/2026-06/accounts.json', { old: true });
  const before = inventoryTree(tmpDir);
  const audit = auditMigration({
    baseDir: tmpDir,
    migrationPlan: _singleTreePlan(),
  });

  assert.equal(audit.safeToApply, true);
  assert.equal(audit.sourceFileCount, 1);
  assert.equal(audit.representedFileCount, 1);
  assert.deepEqual(inventoryTree(tmpDir), before);
  assert.equal(fs.existsSync(path.join(tmpDir, '.pluggy-migration-stage')), false);
});

test('árvores conflitantes recebem chaves de conexão distintas', () => {
  _writeJson('Banco_Santander_e5f6a7b8/2026-06/accounts.json', { balance: 1 });
  _writeJson('MeuPluggy_e5f6a7b8/2026-06/accounts.json', { balance: 2 });
  const audit = auditMigration({
    baseDir: tmpDir,
    migrationPlan: _planFor([
      ['Banco_Santander_e5f6a7b8', 'Santander', 'e5f6a7b8', true],
      ['MeuPluggy_e5f6a7b8', 'Santander', 'e5f6a7b8', false],
    ]),
  });

  assert.deepEqual(audit.operations.map(op => op.connectionKey).sort(), [
    'e5f6a7b8',
    `e5f6a7b8-legacy-${_pathHash8('MeuPluggy_e5f6a7b8')}`,
  ]);
  assert.equal(audit.safeToApply, true);
});

test('pasta mista exige contraparte SHA-256 para cada arquivo', () => {
  _writeJson('Mercado_Pago_a1b2c3d4/2026-06/accounts.json', { represented: true });
  _writeJson('.trash-20260717/MeuPluggy/accounts.json', { represented: true });
  _writeJson('.trash-20260717/MeuPluggy/orphan.json', { represented: false });
  const migrationPlan = {
    version: 1,
    treeMappings: [{
      source: 'Mercado_Pago_a1b2c3d4',
      institutionName: 'Mercado Pago',
      itemIdPrefix: 'a1b2c3d4',
      canonical: true,
    }],
    aliasMappings: [{
      source: '.trash-20260717/MeuPluggy',
      match: 'sha256',
    }],
  };
  const before = inventoryTree(tmpDir);
  const audit = auditMigration({ baseDir: tmpDir, migrationPlan });

  assert.equal(audit.safeToApply, false);
  assert.deepEqual(
    audit.hashMismatches.map(item => item.relativePath),
    ['orphan.json'],
  );
  assert.throws(
    () => applyMigration({
      baseDir: tmpDir,
      migrationPlan,
      assertDaemonStopped: () => true,
    }),
    /auditoria bloqueou a migração/,
  );
  assert.deepEqual(inventoryTree(tmpDir), before);
});

test('raiz de dados não mapeada bloqueia a aplicação', () => {
  _writeJson('Mercado_Pago_a1b2c3d4/2026-06/accounts.json', { balance: 1 });
  _writeJson('Pasta_Esquecida/2026-06/accounts.json', { balance: 2 });

  const audit = auditMigration({
    baseDir: tmpDir,
    migrationPlan: _singleTreePlan(),
  });

  assert.equal(audit.safeToApply, false);
  assert.deepEqual(audit.unmappedRoots, ['Pasta_Esquecida']);
});

test('fonte planejada ausente bloqueia uma migração vazia ou parcial', () => {
  const audit = auditMigration({
    baseDir: tmpDir,
    migrationPlan: _singleTreePlan(),
  });

  assert.equal(audit.safeToApply, false);
  assert.deepEqual(audit.missingSources, ['Mercado_Pago_a1b2c3d4']);
});

test('alias representado é removido junto com a lixeira vazia', () => {
  _writeJson('Mercado_Pago_a1b2c3d4/2026-06/accounts.json', { balance: 68.12 });
  _writeJson('.trash-20260717/MeuPluggy/accounts.json', { balance: 68.12 });
  const migrationPlan = {
    ..._singleTreePlan(),
    aliasMappings: [{
      source: '.trash-20260717/MeuPluggy',
      match: 'sha256',
    }],
  };

  const result = applyMigration({
    baseDir: tmpDir,
    migrationPlan,
    assertDaemonStopped: () => true,
  });

  assert.equal(result.sourceFileCount, 2);
  assert.equal(result.representedFileCount, 2);
  assert.equal(result.aliases.length, 1);
  assert.equal(fs.existsSync(path.join(tmpDir, '.trash-20260717')), false);
});

test('applyMigration publica hashes verificados e remove raízes antigas', () => {
  _writeJson('Mercado_Pago_a1b2c3d4/2026-06/accounts.json', { balance: 68.12 });
  const result = applyMigration({
    baseDir: tmpDir,
    migrationPlan: _singleTreePlan(),
    assertDaemonStopped: () => true,
  });

  assert.equal(result.safeToApply, true);
  assert.equal(fs.existsSync(path.join(
    tmpDir,
    'Mercado_Pago',
    'a1b2c3d4',
    '2026-06',
    'accounts.json',
  )), true);
  assert.equal(
    fs.existsSync(path.join(tmpDir, 'Mercado_Pago_a1b2c3d4')),
    false,
  );
  assert.equal(fs.readdirSync(tmpDir).some(name =>
    name.startsWith('.pluggy-migration-stage') ||
    name.startsWith('.pluggy-migration-backup')), false);
});

test('applyMigration exige confirmação de daemon parado antes de escrever', () => {
  _writeJson('Mercado_Pago_a1b2c3d4/2026-06/accounts.json', { balance: 68.12 });
  const before = inventoryTree(tmpDir);

  assert.throws(
    () => applyMigration({
      baseDir: tmpDir,
      migrationPlan: _singleTreePlan(),
      assertDaemonStopped: () => false,
    }),
    /daemon actualplus precisa estar parado/,
  );
  assert.deepEqual(inventoryTree(tmpDir), before);
});

test('segunda aplicação é no-op verificado', () => {
  _writeJson('Mercado_Pago_a1b2c3d4/2026-06/accounts.json', { balance: 68.12 });
  const options = {
    baseDir: tmpDir,
    migrationPlan: _singleTreePlan(),
    assertDaemonStopped: () => true,
  };
  applyMigration(options);
  const before = inventoryTree(tmpDir);
  const second = applyMigration(options);

  assert.equal(second.alreadyApplied, true);
  assert.deepEqual(inventoryTree(tmpDir), before);
});
