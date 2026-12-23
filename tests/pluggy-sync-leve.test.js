'use strict';
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
const config = require('../config/config.js');
const { loadParameters, parametersFile } = require('../lib/parameters.js');
const { writeParameters, baseParameters } = require('./_setup');
const { tamper, stored } = require('./_documentos.js');
const { getDb, openDatabase } = require('../lib/db.js');

function legacyState(doc) {
  tamper('state', JSON.stringify(doc));
  getDb().prepare("UPDATE documentos SET versao = 1 WHERE nome = 'state'").run();
}

test.afterEach(() => { writeParameters(); });

test('migração de config: credenciais antigas da Pluggy saem da leitura e do disco sem invalidar a configuração', () => {
  const p = baseParameters();
  p.pluggy = {
    githubUser: 'eu', githubPassword: 'segredo-gh', githubTotpSecret: 'totp-segredo',
    connections: ['Conta Corrente A'], clientId: 'id-app', clientSecret: 'segredo-app',
  };
  const file = parametersFile();
  fs.writeFileSync(file, JSON.stringify(p, null, 2), { mode: 0o600 });

  const loaded = loadParameters();
  assert.equal(loaded.migrated, true);
  assert.deepEqual(Object.keys(loaded.data.pluggy).sort(), ['clientId', 'clientSecret']);
  assert.equal(JSON.stringify(loaded.data).includes('segredo-gh'), false);
  assert.equal(JSON.stringify(loaded.data).includes('totp-segredo'), false);

  config.reloadParameters();
  assert.equal(config.setupNeeded, false);
  assert.equal(config.pluggy.clientId, 'id-app');
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(JSON.stringify(onDisk).includes('githubPassword'), false);
  assert.equal(JSON.stringify(onDisk).includes('connections'), false);
  assert.equal(onDisk.pluggy.clientSecret, 'segredo-app');
});

test('migração de estado: limpa pedidos/falhas do navegador e preserva catálogo e falhas reais', () => {
  const catalog = { items: [{ id: 'item-1', institutionName: 'Banco Exemplo' }], discoveredAt: '2026-12-01T00:00:00.000Z' };
  legacyState({
    pluggyRefresh: { items: { a: { requestedAt: '2026-12-01T00:00:00.000Z' } }, authAlerted: { a: 'x' } },
    pluggyCriticalRetry: { startedAt: '2026-12-01T00:00:00.000Z', pending: [{ itemId: 'a' }] },
    pluggyLastFailed: [{ name: 'Banco', error: 'pluggy-runner fora' }],
    pluggyNextRetry: '2026-12-02T00:00:00.000Z', pluggyFailureCount: 2,
    pluggyLastError: 'page.waitForURL timeout', pluggyLastErrorAt: '2026-12-01T00:00:00.000Z',
    pluggyItemsCatalog: catalog,
    lastPluggySync: '2026-12-01T10:00:00.000Z',
    pluggyOutage: {
      startedAt: '2026-12-01T00:00:00.000Z', notified: true, notifiedAt: '2026-12-01T00:00:00.000Z',
      failures: {
        sync: [{ key: 'Pluggy', label: 'Pluggy', confirmedAt: '2026-12-01T00:00:00.000Z' }],
        accounts: [{ key: 'Conta', label: 'Conta', confirmedAt: '2026-12-01T00:00:00.000Z' }],
        openFinance: [],
      },
    },
  });
  const state = require('../lib/state.js');
  const loaded = state.loadState();
  for (const key of ['pluggyRefresh', 'pluggyCriticalRetry', 'pluggyLastFailed',
    'pluggyNextRetry', 'pluggyFailureCount', 'pluggyLastError', 'pluggyLastErrorAt']) {
    assert.equal(key in loaded, false, key);
  }
  assert.deepEqual(loaded.pluggyItemsCatalog, catalog);
  assert.equal(loaded.lastPluggySync, '2026-12-01T10:00:00.000Z');
  assert.equal(loaded.pluggyOutage.failures.sync, undefined);
  assert.deepEqual(loaded.pluggyOutage.failures.accounts.map(e => e.label), ['Conta']);
  state.saveState({ lastActualSync: '2026-12-02T00:00:00.000Z' });
  assert.equal(stored('state').pluggyRefresh, undefined);
});

test('migração de estado: queda só da origem removida vira null, sem alerta falso', () => {
  legacyState({
    pluggyOutage: {
      startedAt: '2026-12-01T00:00:00.000Z', notified: true, notifiedAt: '2026-12-01T00:00:00.000Z',
      failures: { sync: [{ key: 'Pluggy', label: 'Pluggy', confirmedAt: '2026-12-01T00:00:00.000Z' }], accounts: [], openFinance: [] },
    },
  });
  const state = require('../lib/state.js');
  assert.equal(state.loadState().pluggyOutage, null);
});

test('runner, automação web e sessão do navegador não existem mais; Playwright segue para gráficos', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts', 'pluggy-runner.js')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'pluggy', 'sync.js')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'scripts', 'chart-runner.js')), true);
  assert.equal(require.resolve('playwright'), require.resolve('playwright'));
});

test('comandos antigos de coleta falham explicitamente sem cair no sync normal', () => {
  for (const flag of ['--setup-pluggy', '--force-pluggy-sync', '--sync-account=abc']) {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'sync.js'), flag], {
      cwd: ROOT, encoding: 'utf8',
      env: { ...process.env, ACTUALPLUS_TEST: '1', ACTUALPLUS_CACHE_DIR: path.dirname(parametersFile()) },
    });
    assert.equal(r.status, 1, flag);
    assert.match(r.stdout, /STATUS:FAIL:COLETA_FORCADA_REMOVIDA/, flag);
    assert.match(r.stderr, /removido/, flag);
  }
  const help = spawnSync(process.execPath, [path.join(ROOT, 'sync.js'), '--help'], {
    cwd: ROOT, encoding: 'utf8',
    env: { ...process.env, ACTUALPLUS_TEST: '1', ACTUALPLUS_CACHE_DIR: path.dirname(parametersFile()) },
  });
  assert.equal(help.status, 0);
  assert.doesNotMatch(help.stdout, /--setup-pluggy|--force-pluggy-sync|--sync-account/);
  assert.match(help.stdout, /--import-pluggy/);
  assert.match(help.stdout, /--import-account=<id>/);
});


test('rollback só de código: o esquema do banco e o documento state continuam legíveis pela versão anterior', (t) => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-rollback-pluggy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const migracoes = fs.readdirSync(path.join(ROOT, 'db', 'migrations'));
  assert.deepEqual(migracoes.filter(f => /pluggy-navegador/.test(f)), [],
    'migração de esquema levaria o banco acima do que a versão anterior abre');
  const { STATE_DOCUMENT } = require('../lib/state.js');
  assert.equal(STATE_DOCUMENT.versao, 1, 'versão do documento que o document-store anterior aceita gravar');
  const db = openDatabase(path.join(dir, 'actualplus.sqlite'));
  t.after(() => db.close());
  // Teto fixo de propósito: a versão anterior recusa banco mais novo, então subir o número
  // tem de ser decisão consciente de quem cria a migração.
  assert.ok(db.prepare('SELECT max(versao) AS v FROM schema_migrations').get().v <= 18);
});

test('migração de estado: falha de importação gravada depois sobrevive às leituras seguintes', () => {
  legacyState({ pluggyLastError: 'navegador caiu', pluggyLastErrorAt: '2026-12-01T00:00:00.000Z' });
  const state = require('../lib/state.js');
  const { markPluggyConnectionFailure } = require('../lib/gates.js');
  assert.equal(state.loadState().pluggyLastError, undefined);
  markPluggyConnectionFailure('importação falhou');
  const row = getDb().prepare("SELECT versao FROM documentos WHERE nome = 'state'").get();
  assert.equal(row.versao, 1, 'o documento continua na versão que o código anterior lê e grava');
  assert.equal(state.loadState().pluggyImportError, 'importação falhou');
  assert.equal(state.loadState().pluggyImportError, 'importação falhou', 'segunda leitura não apaga');
  assert.equal(stored('state').pluggyImportError, 'importação falhou');
});

test('sessão do portal Pluggy é removida do banco uma vez, sem tocar nos demais documentos', () => {
  const db = getDb();
  db.prepare("INSERT OR REPLACE INTO documentos VALUES ('pluggy-state', 1, ?, ?)").run('{"cookies":[1]}', '2026-12-01T00:00:00.000Z');
  const state = require('../lib/state.js');
  state.purgeLegacyPluggySession();
  assert.equal(db.prepare("SELECT 1 FROM documentos WHERE nome = 'pluggy-state'").get(), undefined);
  assert.doesNotThrow(() => state.purgeLegacyPluggySession());
});

test('horário de importação nasce de importação bem-sucedida, nunca do valor legado de coleta', () => {
  legacyState({ lastPluggySync: '2026-12-01T10:00:00.000Z' });
  const state = require('../lib/state.js');
  const { markPluggySyncSuccess } = require('../lib/gates.js');
  assert.equal(state.loadState().lastPluggyImport, undefined);
  assert.equal(state.loadState().lastPluggySync, '2026-12-01T10:00:00.000Z', 'legado preservado para rollback');
  markPluggySyncSuccess();
  const loaded = state.loadState();
  assert.ok(Date.now() - new Date(loaded.lastPluggyImport).getTime() < 10_000);
  assert.equal(loaded.lastPluggySync, '2026-12-01T10:00:00.000Z', 'importação não regrava o campo legado');
});

test('estado antigo só com falha sync removida não gera aviso falso de recuperação', () => {
  const { evaluateOutage } = require('../orchestration/pluggy-outage.js');
  const now = new Date('2026-12-02T12:00:00.000Z');
  const result = evaluateOutage({
    previous: /** @type {any} */ ({
      startedAt: '2026-12-01T00:00:00.000Z', notified: true, notifiedAt: '2026-12-01T01:00:00.000Z',
      failures: { sync: [{ key: 'Pluggy', label: 'Pluggy', confirmedAt: '2026-12-01T00:00:00.000Z' }], accounts: [], openFinance: [] },
    }),
    observed: {}, now,
  });
  assert.equal(result.action, 'none');
  assert.equal(result.outage, null);
});
