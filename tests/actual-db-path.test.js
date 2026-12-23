'use strict';
// Regressão do incidente de 03/11: com AB_DIRECT_DB_PATH apontando para dentro
// do dataDir, um out-of-sync limpou o cache e o re-download criou a pasta com
// outro nome. O caminho direto fixo deixou de existir e toda leitura direta
// (dashboard, insights, /api/health) ficou presa ao caminho memorizado.
require('./_setup');

const fs     = require('node:fs');
const os     = require('node:os');
const path   = require('node:path');
const { test } = require('node:test');
const assert   = require('node:assert/strict');

const config = require('../config/config.js');
const {
  findBudgetDbPath,
  invalidateBudgetDbPathCache,
} = require('../actual/db.js');
const { clearBudgetCache } = require('../actual/sdk.js');

/** Cria `<dataDir>/<nome>/db.sqlite` e devolve o caminho do banco. */
function createBudgetDir(dataDir, name) {
  const dir = path.join(dataDir, name);
  fs.mkdirSync(dir, { recursive: true });
  const db = path.join(dir, 'db.sqlite');
  fs.writeFileSync(db, 'fake db');
  return db;
}

/** Isola config e cache do módulo, e apaga o temporário ao fim do teste. */
function isolate(t, tmp, { dataDir, directDbPath = '' }) {
  const origDataDir = config.actualBudget.dataDir;
  const origDirect = config.actualBudget.directDbPath;
  config.actualBudget.dataDir = dataDir;
  config.actualBudget.directDbPath = directDbPath;
  invalidateBudgetDbPathCache();
  t.after(() => {
    config.actualBudget.dataDir = origDataDir;
    config.actualBudget.directDbPath = origDirect;
    invalidateBudgetDbPathCache();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
}

test('findBudgetDbPath: directDbPath inexistente cai na descoberta dentro do dataDir', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-direct-missing-'));
  const dataDir = path.join(tmp, 'actual-budget');
  const expected = createBudgetDir(dataDir, '0f3d2a1c-uuid-novo');
  // O caminho fixo de antes do re-download: a pasta não existe mais.
  const missingDirect = path.join(dataDir, 'My-Finances-8397b5e', 'db.sqlite');
  isolate(t, tmp, { dataDir, directDbPath: missingDirect });

  assert.equal(findBudgetDbPath(), expected);
});

test('findBudgetDbPath: clearBudgetCache invalida o caminho memorizado e acha o novo', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-re-download-'));
  const dataDir = path.join(tmp, 'actual-budget');
  createBudgetDir(dataDir, 'My-Finances-8397b5e');
  isolate(t, tmp, { dataDir });

  const first = findBudgetDbPath();
  assert.match(first, /My-Finances-8397b5e\/db\.sqlite$/);

  // Out-of-sync: cache limpo e re-download com outra pasta.
  clearBudgetCache();
  const expected = createBudgetDir(dataDir, '0f3d2a1c-uuid-novo');

  assert.equal(findBudgetDbPath(), expected);
});

test('findBudgetDbPath: directDbPath válido continua tendo prioridade', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-direct-valid-'));
  const dataDir = path.join(tmp, 'actual-budget');
  createBudgetDir(dataDir, 'My-Finances-8397b5e');
  const direct = path.join(tmp, 'fora-do-data-dir', 'db.sqlite');
  fs.mkdirSync(path.dirname(direct), { recursive: true });
  fs.writeFileSync(direct, 'fake db');
  isolate(t, tmp, { dataDir, directDbPath: direct });

  assert.equal(findBudgetDbPath(), direct);
});

test('findBudgetDbPath: caminho memorizado que sumiu é redescoberto', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-stale-cache-'));
  const dataDir = path.join(tmp, 'actual-budget');
  const first = createBudgetDir(dataDir, 'My-Finances-8397b5e');
  isolate(t, tmp, { dataDir });

  assert.equal(findBudgetDbPath(), first);
  fs.rmSync(path.dirname(first), { recursive: true, force: true });
  const expected = createBudgetDir(dataDir, 'outro-nome');

  assert.equal(findBudgetDbPath(), expected);
});
