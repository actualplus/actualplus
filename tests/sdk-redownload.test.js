'use strict';
// @ts-check
require('./_setup');

const fs = require('fs');
const os = require('os');
const path = require('path');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-redownload-'));
const dataDir = path.join(tmpRoot, 'actual-budget');
process.env.AB_DATA_DIR = dataDir;
process.env.AB_BUDGET_ID = 'budget-redownload-test';

const sdkPath = require.resolve('../actual/sdk.js');
const configPath = require.resolve('../config/config.js');
const apiPath = require.resolve('@actual-app/api');
const dbPath = require.resolve('../actual/db.js');

/** @type {{initDirs: string[], downloads: string[], loads: string[], shutdownDirs: string[]}} */
const calls = { initDirs: [], downloads: [], loads: [], shutdownDirs: [] };
let currentDir = '';
let mode = 'success';
let activeLocalId = 'old-local';

function writeDb(dir, localId, content) {
  const budgetDir = path.join(dir, localId);
  fs.mkdirSync(budgetDir, { recursive: true });
  fs.writeFileSync(path.join(budgetDir, 'db.sqlite'), content);
}

const mockApi = {
  init: async (/** @type {{dataDir: string}} */ opts) => {
    currentDir = opts.dataDir;
    calls.initDirs.push(opts.dataDir);
    fs.mkdirSync(opts.dataDir, { recursive: true });
  },
  getBudgets: async () => [
    { id: activeLocalId, groupId: 'budget-redownload-test', name: 'Orçamento', state: 'local' },
    { id: 'novo-local', groupId: 'budget-redownload-test', name: 'Orçamento', state: 'local' },
    { id: 'antigo-local', groupId: 'GID-ANTIGO', name: 'Antigo', state: 'local' },
    { id: 'novo-config-local', groupId: 'GID-NOVO', name: 'Novo', state: 'local' },
  ],
  downloadBudget: async (/** @type {string} */ syncId) => {
    calls.downloads.push(syncId);
    if (mode === 'network') throw new Error('network down');
    if (mode === 'invalid') return; // baixou "sem banco local"
    // Carga inicial no dataDir ativo apenas revalida a cópia que já existe;
    // o download novo vai para o staging e cria a pasta do orçamento novo.
    if (currentDir === dataDir && fs.existsSync(path.join(dataDir, 'old-local', 'db.sqlite'))) return;
    const localId = syncId === 'GID-NOVO' ? 'novo-config-local' : 'novo-local';
    writeDb(currentDir, localId, `conteudo-${syncId}`);
    activeLocalId = localId;
  },
  loadBudget: async (/** @type {string} */ budgetId) => {
    calls.loads.push(budgetId);
    if (!fs.existsSync(path.join(currentDir, budgetId, 'db.sqlite'))) {
      throw new Error(`banco ausente para ${budgetId}`);
    }
    if (mode === 'promotion' && budgetId === 'novo-local') {
      mode = 'success';
      throw new Error('falha ao abrir a cópia promovida');
    }
  },
  shutdown: async () => {
    if (currentDir) calls.shutdownDirs.push(currentDir);
    currentDir = '';
  },
};

function loadFreshSdk(configuredDataDir = dataDir) {
  calls.initDirs.length = 0; calls.downloads.length = 0; calls.loads.length = 0; calls.shutdownDirs.length = 0;
  activeLocalId = 'old-local';
  currentDir = '';
  mode = 'success';
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  writeDb(dataDir, 'old-local', 'antigo');
  const prevDataDir = process.env.AB_DATA_DIR;
  process.env.AB_DATA_DIR = configuredDataDir;
  try {
    try { delete require.cache[configPath]; } catch {}
    try { delete require.cache[sdkPath]; } catch {}
    try { delete require.cache[dbPath]; } catch {}
    // @ts-ignore cache de teste
    require.cache[apiPath] = { exports: mockApi };
    return /** @type {any} */ (require('../actual/sdk.js'));
  } finally {
    if (prevDataDir === undefined) delete process.env.AB_DATA_DIR;
    else process.env.AB_DATA_DIR = prevDataDir;
  }
}

function pathList() {
  return {
    active: fs.existsSync(dataDir) ? fs.readdirSync(dataDir).sort() : [],
    staging: fs.existsSync(dataDir + '.staging'),
    backup: fs.existsSync(dataDir + '.backup'),
  };
}

test('redownloadBudget baixa em staging, valida e só então promove a cópia nova', async () => {
  const sdk = loadFreshSdk();
  const antiga = await sdk.loadActualAPI();
  assert.equal(antiga, mockApi);
  const downloadInicial = calls.downloads.length;

  const nova = await sdk.redownloadBudget();
  assert.equal(nova, mockApi);
  assert.equal(calls.downloads.length, downloadInicial + 1);
  const stagingUsed = calls.initDirs.find(dir => dir.endsWith('.staging'));
  assert.ok(stagingUsed, 'o download novo precisa ir para diretório isolado');
  assert.ok(calls.shutdownDirs.includes(stagingUsed), 'o SDK do staging é encerrado antes da promoção');
  assert.deepEqual(pathList().active, ['novo-local']);
  assert.equal(fs.readFileSync(path.join(dataDir, 'novo-local', 'db.sqlite'), 'utf8'), 'conteudo-test-budget-id');
  assert.equal(pathList().staging, false, 'staging removido');
  assert.equal(pathList().backup, false, 'backup antigo removido após sucesso');
  assert.ok(calls.loads.includes('novo-local'), 'a cópia promovida é aberta no SDK');
  assert.equal(await sdk.loadActualAPI(), mockApi, 'o orçamento novo fica ativo');
  const freshDb = require('../actual/db.js');
  assert.match(freshDb.findBudgetDbPath(), /novo-local/);
});

test('redownloadBudget preserva a cópia e o acesso ativo quando o download falha; retry funciona', async () => {
  const sdk = loadFreshSdk();
  await sdk.loadActualAPI();
  mode = 'network';

  await assert.rejects(() => sdk.redownloadBudget(), /network down/);
  assert.deepEqual(pathList().active, ['old-local']);
  assert.equal(fs.readFileSync(path.join(dataDir, 'old-local', 'db.sqlite'), 'utf8'), 'antigo');
  assert.equal(pathList().staging, false);
  assert.equal(pathList().backup, false);
  assert.equal(await sdk.loadActualAPI(), mockApi, 'o acesso ao orçamento anterior continua ativo');
  assert.equal(calls.loads.at(-1), 'old-local');
  const db = require('../actual/db.js');
  assert.match(db.findBudgetDbPath(), /old-local/);

  mode = 'success';
  await sdk.redownloadBudget();
  assert.deepEqual(pathList().active, ['novo-local']);
  assert.equal(await sdk.loadActualAPI(), mockApi);
});

test('redownloadBudget preserva a cópia ativa quando a validação do baixado falha', async () => {
  const sdk = loadFreshSdk();
  await sdk.loadActualAPI();
  mode = 'invalid';

  await assert.rejects(() => sdk.redownloadBudget(), /inválido|banco local ausente/i);
  assert.deepEqual(pathList().active, ['old-local']);
  assert.equal(fs.readFileSync(path.join(dataDir, 'old-local', 'db.sqlite'), 'utf8'), 'antigo');
  assert.equal(pathList().staging, false);
  assert.equal(await sdk.loadActualAPI(), mockApi);

  mode = 'success';
  await sdk.redownloadBudget();
  assert.deepEqual(pathList().active, ['novo-local']);
});

test('redownloadBudget restaura a cópia e o SDK anteriores se a promoção falhar', async () => {
  const sdk = loadFreshSdk();
  await sdk.loadActualAPI();
  mode = 'promotion';

  await assert.rejects(() => sdk.redownloadBudget(), /falha ao abrir a cópia promovida/);
  assert.deepEqual(pathList().active, ['old-local']);
  assert.equal(fs.readFileSync(path.join(dataDir, 'old-local', 'db.sqlite'), 'utf8'), 'antigo');
  assert.equal(pathList().staging, false);
  assert.equal(pathList().backup, false);
  assert.equal(await sdk.loadActualAPI(), mockApi);
  assert.equal(calls.loads.at(-1), 'old-local', 'o SDK volta para a cópia anterior');

  await sdk.redownloadBudget();
  assert.deepEqual(pathList().active, ['novo-local']);
  assert.equal(calls.loads.at(-1), 'novo-local');
});

test('redownloadBudget resolve o orçamento trocado na configuração', async () => {
  const sdk = loadFreshSdk();
  const cfg = require('../config/config.js');
  const prev = { id: cfg.actualBudget.budgetId, name: cfg.actualBudget.budgetName };
  cfg.actualBudget.budgetId = '';
  cfg.actualBudget.budgetName = 'Antigo';
  try {
    await sdk.loadActualAPI();
    assert.equal(calls.downloads.at(-1), 'GID-ANTIGO');
    cfg.actualBudget.budgetName = 'Novo';
    await sdk.redownloadBudget();
    assert.equal(calls.downloads.at(-1), 'GID-NOVO');
    assert.deepEqual(pathList().active, ['novo-config-local']);
  } finally {
    cfg.actualBudget.budgetId = prev.id;
    cfg.actualBudget.budgetName = prev.name;
  }
});

test('redownloadBudget recupera cópia antiga de promoção interrompida e remove staging órfão', async () => {
  const sdk = loadFreshSdk();
  const backup = dataDir + '.backup';
  const staging = dataDir + '.staging';
  fs.renameSync(dataDir, backup);
  writeDb(staging, 'parcial', 'lixo');
  mode = 'network';

  await assert.rejects(() => sdk.redownloadBudget(), /network down/);
  assert.deepEqual(pathList().active, ['old-local']);
  assert.equal(fs.readFileSync(path.join(dataDir, 'old-local', 'db.sqlite'), 'utf8'), 'antigo');
  assert.equal(pathList().staging, false);
  assert.equal(pathList().backup, false);

  mode = 'success';
  await sdk.redownloadBudget();
  assert.deepEqual(pathList().active, ['novo-local']);
});

test('redownloadBudget aceita AB_DATA_DIR com barra final no sucesso', async () => {
  const sdk = loadFreshSdk(dataDir + path.sep);
  await sdk.loadActualAPI();

  const nova = await sdk.redownloadBudget();
  assert.equal(nova, mockApi);
  const stagingUsed = calls.initDirs.find(dir => dir.endsWith('.staging'));
  assert.equal(stagingUsed, dataDir + '.staging', 'staging é irmão do dataDir normalizado');
  assert.deepEqual(pathList().active, ['novo-local']);
  assert.equal(fs.readFileSync(path.join(dataDir, 'novo-local', 'db.sqlite'), 'utf8'), 'conteudo-test-budget-id');
  assert.equal(pathList().staging, false, 'staging irmão removido');
  assert.equal(pathList().backup, false, 'backup irmão removido');
  assert.equal(fs.existsSync(path.join(dataDir, '.staging')), false, 'nada de staging dentro da pasta ativa');
  assert.equal(fs.existsSync(path.join(dataDir, '.backup')), false, 'nada de backup dentro da pasta ativa');
  assert.equal(await sdk.loadActualAPI(), mockApi);
});

test('redownloadBudget recupera promoção interrompida com barra final em AB_DATA_DIR', async () => {
  const sdk = loadFreshSdk(dataDir + path.sep);
  const backup = dataDir + '.backup';
  const staging = dataDir + '.staging';
  fs.renameSync(dataDir, backup);
  writeDb(staging, 'parcial', 'lixo');
  mode = 'network';

  await assert.rejects(() => sdk.redownloadBudget(), /network down/);
  assert.deepEqual(pathList().active, ['old-local']);
  assert.equal(fs.readFileSync(path.join(dataDir, 'old-local', 'db.sqlite'), 'utf8'), 'antigo');
  assert.equal(pathList().staging, false);
  assert.equal(pathList().backup, false);
  assert.equal(fs.existsSync(path.join(dataDir, '.staging')), false);
  assert.equal(fs.existsSync(path.join(dataDir, '.backup')), false);

  mode = 'success';
  await sdk.redownloadBudget();
  assert.deepEqual(pathList().active, ['novo-local']);
  assert.equal(pathList().staging, false);
  assert.equal(pathList().backup, false);
});

test('cleanup', () => {
  try { delete require.cache[apiPath]; } catch {}
  try { delete require.cache[configPath]; } catch {}
  try { delete require.cache[sdkPath]; } catch {}
  try { delete require.cache[dbPath]; } catch {}
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});
