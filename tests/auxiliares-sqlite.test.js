'use strict';
// @ts-check
// Migração dos SQLite auxiliares (aprendizado de regras e conexões das
// integrações) para o banco único, e o contador de geração do cache.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { openDatabase, geracaoAtual } = require('../lib/db.js');
const { createProposalStore } = require('../integrations/mercado-livre-proposals');

function dir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'auxiliares-'));
}

function criarLegadoRegras(cache) {
  const db = new Database(path.join(cache, 'import-rule-learning.sqlite'));
  db.exec(`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
    INSERT INTO schema_migrations VALUES (1,'2026-01-01'),(5,'2026-02-01');
    CREATE TABLE analysis_jobs(
      id TEXT PRIMARY KEY, source TEXT NOT NULL, force INTEGER NOT NULL, status TEXT NOT NULL,
      created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT, error TEXT,
      rerun_requested INTEGER NOT NULL DEFAULT 0);
    INSERT INTO analysis_jobs(id, source, force, status, created_at)
      VALUES ('job-1', 'daily', 0, 'completed', '2026-03-01');
    CREATE TABLE proposals(
      id TEXT PRIMARY KEY, semantic_key TEXT NOT NULL UNIQUE, version INTEGER NOT NULL,
      kind TEXT NOT NULL, origin TEXT NOT NULL, status TEXT NOT NULL,
      confidence TEXT NOT NULL, rule_template_json TEXT NOT NULL, predicate_ref_json TEXT NOT NULL,
      metrics_json TEXT NOT NULL, conflicts_json TEXT NOT NULL, dependency_hash TEXT NOT NULL,
      evidence_signature TEXT NOT NULL, analysis_id TEXT NOT NULL, first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL, decided_at TEXT, decision_reason TEXT);
    INSERT INTO proposals VALUES ('p-1','k-1',1,'regular','detector','new','high','{}','{}','{}','{}',
      'h','e','a','2026-03-01','2026-03-01',NULL,NULL);
    CREATE TABLE managed_rules(
      semantic_key TEXT PRIMARY KEY, actual_rule_id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,
      semantic_hash TEXT NOT NULL, source TEXT NOT NULL, adopted_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL, rule_json TEXT);`);
  db.close();
}

/** @param {string} cache @param {string} integracao @param {string} prefixo */
function criarLegadoConexao(cache, integracao, prefixo) {
  fs.mkdirSync(path.join(cache, integracao), { recursive: true });
  const db = new Database(path.join(cache, integracao, 'connection.sqlite'));
  db.exec(`CREATE TABLE secrets(kind TEXT PRIMARY KEY, payload TEXT NOT NULL);
    INSERT INTO secrets VALUES ('settings','cifrado');
    CREATE TABLE proposals(order_id TEXT NOT NULL, transaction_id TEXT NOT NULL, slot TEXT NOT NULL,
      state TEXT NOT NULL, suggested INTEGER NOT NULL DEFAULT 0, order_title TEXT NOT NULL,
      description TEXT NOT NULL, order_date TEXT NOT NULL, expected_cents INTEGER NOT NULL,
      tx_date TEXT NOT NULL, tx_amount_cents INTEGER NOT NULL, tx_label TEXT NOT NULL,
      PRIMARY KEY(order_id, slot, transaction_id));
    INSERT INTO proposals VALUES ('o-1','t-1','0','pendente',1,'T','D','2026-03-01',100,'2026-03-02',100,'L');
    CREATE TABLE proposal_state(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO proposal_state VALUES ('cursor','{"completedAt":1}');`);
  if (prefixo === 'amazon') {
    db.exec(`CREATE TABLE amazon_coverage(order_id TEXT PRIMARY KEY, order_date TEXT,
      analyzed_at INTEGER NOT NULL, purchase TEXT, charges TEXT);
      INSERT INTO amazon_coverage VALUES ('o-1','2026-03-01',7,NULL,'[]');`);
  }
  db.close();
}

test('sem os SQLite antigos, o banco abre e as tabelas nascem vazias', () => {
  const cache = dir();
  const db = openDatabase(path.join(cache, 'actualplus.sqlite'));
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM regras_proposals').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM meli_proposals').get().n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM amazon_proposals').get().n, 0);
    assert.equal(geracaoAtual(db), 0);
  } finally { db.close(); }
});

test('copia regras, conexões e histórico antigo, sem apagar os arquivos', () => {
  const cache = dir();
  criarLegadoRegras(cache);
  criarLegadoConexao(cache, 'mercado-livre', 'meli');
  criarLegadoConexao(cache, 'amazon', 'amazon');
  const db = openDatabase(path.join(cache, 'actualplus.sqlite'));
  try {
    assert.deepEqual(db.prepare('SELECT id, status FROM regras_analysis_jobs').all(),
      [{ id: 'job-1', status: 'completed' }]);
    assert.deepEqual(db.prepare('SELECT id, semantic_key FROM regras_proposals').all(),
      [{ id: 'p-1', semantic_key: 'k-1' }]);
    assert.deepEqual(db.prepare('SELECT versao FROM regras_migracoes ORDER BY versao').all(),
      [{ versao: 1 }, { versao: 5 }]);
    assert.deepEqual(db.prepare('SELECT order_id, account_name, group_key FROM meli_proposals').all(),
      [{ order_id: 'o-1', account_name: '', group_key: '' }]);
    assert.deepEqual(db.prepare('SELECT payload FROM meli_secrets').all(), [{ payload: 'cifrado' }]);
    assert.deepEqual(db.prepare('SELECT value FROM meli_proposal_state').all(), [{ value: '{"completedAt":1}' }]);
    assert.deepEqual(db.prepare('SELECT order_id FROM amazon_coverage').all(), [{ order_id: 'o-1' }]);
    assert.deepEqual(db.prepare('SELECT kind FROM amazon_secrets').all(), [{ kind: 'settings' }]);
  } finally { db.close(); }
  for (const file of [path.join(cache, 'import-rule-learning.sqlite'),
    path.join(cache, 'mercado-livre', 'connection.sqlite'),
    path.join(cache, 'amazon', 'connection.sqlite')]) {
    assert.ok(fs.existsSync(file), file);
  }
});

test('descarta só as propostas pendentes de grupos sintéticos legados', () => {
  const cache = dir();
  criarLegadoConexao(cache, 'mercado-livre', 'meli');
  const legado = new Database(path.join(cache, 'mercado-livre', 'connection.sqlite'));
  legado.exec(`INSERT INTO proposals(order_id, transaction_id, slot, state, suggested, order_title,
    description, order_date, expected_cents, tx_date, tx_amount_cents, tx_label) VALUES
    ('pack:9001','t-9','group','pendente',1,'P','D','2026-03-01',300,'2026-03-02',300,'L'),
    ('pack:9002','t-8','group','aplicada',1,'P','D','2026-03-01',300,'2026-03-02',300,'L')`);
  legado.close();
  const db = openDatabase(path.join(cache, 'actualplus.sqlite'));
  try {
    assert.deepEqual(db.prepare('SELECT order_id, state FROM meli_proposals ORDER BY order_id').all(),
      [{ order_id: 'o-1', state: 'pendente' },
        { order_id: 'pack:9001', state: 'descartada' },
        { order_id: 'pack:9002', state: 'aplicada' }]);
  } finally { db.close(); }
  const store = createProposalStore(cache);
  assert.deepEqual(store.pending().map(row => row.orderId), ['o-1']);
  assert.deepEqual([...store.exclusions().applied].sort(), ['t-8']);
});

test('reabrir o banco não duplica o que veio dos auxiliares', () => {
  const cache = dir();
  criarLegadoRegras(cache);
  criarLegadoConexao(cache, 'mercado-livre', 'meli');
  openDatabase(path.join(cache, 'actualplus.sqlite')).close();
  const db = openDatabase(path.join(cache, 'actualplus.sqlite'));
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM regras_proposals').get().n, 1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM regras_migracoes').get().n, 2);
    assert.equal(db.prepare('SELECT count(*) AS n FROM meli_proposals').get().n, 1);
  } finally { db.close(); }
});

test('escrita de dado sobe a geração; telemetria e sessão não', () => {
  const cache = dir();
  const db = openDatabase(path.join(cache, 'actualplus.sqlite'));
  try {
    const inicial = geracaoAtual(db);
    db.prepare("INSERT INTO documentos VALUES ('d', 1, '{}', '2026-03-01')").run();
    assert.equal(geracaoAtual(db), inicial + 1);
    db.prepare(`INSERT INTO telemetria_hist(dia, aparelho, categoria, rota, n, soma_ms, max_ms, histograma, bytes)
      VALUES ('2026-03-01', '', 'servidor', '/api/x', 1, 1, 1, '[]', 1)`).run();
    db.prepare(`INSERT INTO sessoes(chave, criada_em, renovada_em, expira_em, epoca)
      VALUES ('abc', 1, 1, 9e15, 'e')`).run();
    assert.equal(geracaoAtual(db), inicial + 1, 'evento não muda tela');
  } finally { db.close(); }
});
