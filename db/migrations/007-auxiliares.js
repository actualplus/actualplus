'use strict';
// @ts-check
// Absorve os SQLite auxiliares no banco único: o aprendizado de regras
// (`import-rule-learning.sqlite`) e as conexões de Mercado Livre e Amazon
// (`mercado-livre/connection.sqlite`, `amazon/connection.sqlite`).
//
// Cada arquivo antigo é aberto por `ATTACH` só nesta migração e as tabelas são
// copiadas com prefixo (`regras_*`, `meli_*`, `amazon_*`) para não colidirem
// entre si nem com o esquema do banco. O arquivo original fica onde está
// (rollback de deploy ainda o encontra) e não é mais aberto: as chaves
// `mercado-livre.key`/`amazon.key` continuam em arquivo, separadas.
//
// `INSERT OR IGNORE`: o banco aplica cada migração uma vez, mas a cópia não
// pode duplicar linhas se alguém reexecutar o arquivo à mão.

const fs = require('node:fs');
const path = require('node:path');

const PROPOSTAS = `
CREATE TABLE IF NOT EXISTS %PREFIX%proposals(
  order_id TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  slot TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pendente', 'aplicada', 'descartada')),
  suggested INTEGER NOT NULL DEFAULT 0,
  order_title TEXT NOT NULL,
  description TEXT NOT NULL,
  order_date TEXT NOT NULL,
  expected_cents INTEGER NOT NULL,
  tx_date TEXT NOT NULL,
  tx_amount_cents INTEGER NOT NULL,
  tx_label TEXT NOT NULL,
  account_name TEXT NOT NULL DEFAULT '',
  installments INTEGER NOT NULL DEFAULT 0,
  method TEXT NOT NULL DEFAULT '',
  refund INTEGER NOT NULL DEFAULT 0,
  group_orders TEXT NOT NULL DEFAULT '',
  group_key TEXT NOT NULL DEFAULT '',
  tx_signed_cents INTEGER NOT NULL DEFAULT 0,
  account_id TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (order_id, slot, transaction_id)
) STRICT;
CREATE TABLE IF NOT EXISTS %PREFIX%proposal_state(
  key TEXT PRIMARY KEY, value TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS %PREFIX%secrets(
  kind TEXT PRIMARY KEY, payload TEXT NOT NULL
) STRICT;
`;

const AMAZON = `
${PROPOSTAS.replaceAll('%PREFIX%', 'amazon_')}
CREATE TABLE IF NOT EXISTS amazon_coverage(
  order_id TEXT PRIMARY KEY,
  order_date TEXT,
  analyzed_at INTEGER NOT NULL,
  purchase TEXT,
  charges TEXT
) STRICT;
`;

const REGRAS = `
CREATE TABLE IF NOT EXISTS regras_analysis_jobs(
  id TEXT PRIMARY KEY, source TEXT NOT NULL, force INTEGER NOT NULL,
  status TEXT NOT NULL, created_at TEXT NOT NULL, started_at TEXT,
  finished_at TEXT, error TEXT, rerun_requested INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS regras_one_open_analysis_job
  ON regras_analysis_jobs((1)) WHERE status IN ('pending', 'running');
CREATE TABLE IF NOT EXISTS regras_analysis_runs(
  id TEXT PRIMARY KEY, job_id TEXT, source TEXT NOT NULL, force INTEGER NOT NULL,
  status TEXT NOT NULL, snapshot_hash TEXT, transaction_count INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL, completed_at TEXT, error TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS regras_proposals(
  id TEXT PRIMARY KEY, semantic_key TEXT NOT NULL UNIQUE, version INTEGER NOT NULL,
  kind TEXT NOT NULL, origin TEXT NOT NULL, status TEXT NOT NULL,
  confidence TEXT NOT NULL, rule_template_json TEXT NOT NULL,
  predicate_ref_json TEXT NOT NULL, metrics_json TEXT NOT NULL,
  conflicts_json TEXT NOT NULL, dependency_hash TEXT NOT NULL,
  evidence_signature TEXT NOT NULL, analysis_id TEXT NOT NULL,
  first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
  decided_at TEXT, decision_reason TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS regras_proposal_evidence(
  proposal_id TEXT NOT NULL, transaction_id TEXT NOT NULL, role TEXT NOT NULL,
  transaction_hash TEXT NOT NULL,
  PRIMARY KEY (proposal_id, transaction_id, role)
) STRICT;
CREATE TABLE IF NOT EXISTS regras_managed_rules(
  semantic_key TEXT PRIMARY KEY, actual_rule_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL, semantic_hash TEXT NOT NULL, source TEXT NOT NULL,
  adopted_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, rule_json TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS regras_applications(
  id TEXT PRIMARY KEY, status TEXT NOT NULL, proposal_ids_json TEXT NOT NULL,
  backup_path TEXT, backup_sha256 TEXT, manifest_path TEXT,
  started_at TEXT NOT NULL, completed_at TEXT, error TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS regras_ai_categorizations(
  transaction_id TEXT PRIMARY KEY, category_id TEXT NOT NULL, applied_at TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS regras_migracoes(
  versao INTEGER PRIMARY KEY, aplicada_em TEXT NOT NULL
) STRICT;
`;

/** @param {import('better-sqlite3').Database} db */
function criarTabelas(db) {
  db.exec(REGRAS);
  db.exec(PROPOSTAS.replaceAll('%PREFIX%', 'meli_'));
  db.exec(AMAZON);
}

/** @param {import('better-sqlite3').Database} db @param {string} file @param {string} alias */
function anexar(db, file, alias) {
  if (!fs.existsSync(file)) return false;
  try {
    db.prepare(`ATTACH DATABASE ? AS ${alias}`).run(file);
    return true;
  } catch (error) {
    console.warn(`⚠️  banco auxiliar ilegível, mantido no lugar: ${file} `
      + `(${/** @type {Error} */ (error).message})`);
    return false;
  }
}

/** @param {string} value */
const citar = value => `"${value.replaceAll('"', '""')}"`;

/**
 * Copia as colunas que existem nos dois lados: o banco antigo pode estar numa
 * versão anterior do esquema (coluna nova fica com o padrão da tabela nova).
 * @param {import('better-sqlite3').Database} db
 * @param {string} alias @param {string} origem @param {string} destino @param {string[]} colunas
 */
function copiar(db, alias, origem, destino, colunas) {
  const presentes = new Set(/** @type {{name: string}[]} */ (db
    .prepare('SELECT name FROM pragma_table_info(?, ?)').all(origem, alias)).map(row => row.name));
  const usar = colunas.filter(coluna => presentes.has(coluna));
  if (!usar.length) return;
  const lista = usar.map(citar).join(', ');
  db.exec(`INSERT OR IGNORE INTO ${citar(destino)}(${lista})
    SELECT ${lista} FROM ${alias}.${citar(origem)}`);
}

/** Colunas de cada tabela do aprendizado de regras, na versão atual. */
const TABELAS_REGRAS = {
  analysis_jobs: ['id', 'source', 'force', 'status', 'created_at', 'started_at', 'finished_at', 'error', 'rerun_requested'],
  analysis_runs: ['id', 'job_id', 'source', 'force', 'status', 'snapshot_hash', 'transaction_count',
    'started_at', 'completed_at', 'error'],
  proposals: ['id', 'semantic_key', 'version', 'kind', 'origin', 'status', 'confidence', 'rule_template_json',
    'predicate_ref_json', 'metrics_json', 'conflicts_json', 'dependency_hash', 'evidence_signature', 'analysis_id',
    'first_seen_at', 'last_seen_at', 'decided_at', 'decision_reason'],
  proposal_evidence: ['proposal_id', 'transaction_id', 'role', 'transaction_hash'],
  managed_rules: ['semantic_key', 'actual_rule_id', 'kind', 'semantic_hash', 'source', 'adopted_at', 'last_seen_at',
    'rule_json'],
  applications: ['id', 'status', 'proposal_ids_json', 'backup_path', 'backup_sha256', 'manifest_path',
    'started_at', 'completed_at', 'error'],
  ai_categorizations: ['transaction_id', 'category_id', 'applied_at'],
};

/** @param {import('better-sqlite3').Database} db @param {string} alias */
function copiarRegras(db, alias) {
  for (const [tabela, colunas] of Object.entries(TABELAS_REGRAS)) {
    copiar(db, alias, tabela, `regras_${tabela}`, colunas);
  }
  // Histórico de migrações antigo, com nomes próprios: não pode dividir a
  // tabela `schema_migrations` do banco único.
  const antigas = new Set(/** @type {{name: string}[]} */ (db
    .prepare('SELECT name FROM pragma_table_info(?, ?)').all('schema_migrations', alias)).map(row => row.name));
  if (antigas.has('version')) {
    const aplicada = antigas.has('applied_at') ? 'applied_at' : null;
    db.exec(`INSERT OR IGNORE INTO regras_migracoes(versao, aplicada_em)
      SELECT version, ${aplicada ? citar(aplicada) : "'desconhecido'"} FROM ${alias}.schema_migrations`);
  }
}

/**
 * Copia as tabelas da conexão da integração para `meli_*`/`amazon_*`.
 * @param {import('better-sqlite3').Database} db @param {string} alias @param {string} prefixo
 */
function copiarConexao(db, alias, prefixo) {
  const propostas = ['order_id', 'transaction_id', 'slot', 'state', 'suggested', 'order_title', 'description',
    'order_date', 'expected_cents', 'tx_date', 'tx_amount_cents', 'tx_label', 'account_name', 'installments',
    'method', 'refund', 'group_orders', 'group_key', 'tx_signed_cents', 'account_id'];
  copiar(db, alias, 'proposals', `${prefixo}_proposals`, propostas);
  copiar(db, alias, 'proposal_state', `${prefixo}_proposal_state`, ['key', 'value']);
  copiar(db, alias, 'secrets', `${prefixo}_secrets`, ['kind', 'payload']);
  if (prefixo === 'amazon') {
    copiar(db, alias, 'amazon_coverage', 'amazon_coverage',
      ['order_id', 'order_date', 'analyzed_at', 'purchase', 'charges']);
  }
}

/**
 * A proposta de grupo antiga usava um pedido sintético `pack:<id>`; a versão
 * pendente é descartada e recalculada pelas vagas reais dos pedidos. As já
 * aplicadas continuam no histórico. Mesma limpeza que o `ensureSchema()`
 * removido fazia ao abrir a conexão legada.
 * @param {import('better-sqlite3').Database} db @param {string} tabela
 */
function descartarGruposLegados(db, tabela) {
  db.prepare(`UPDATE ${citar(tabela)} SET state = 'descartada'
    WHERE state = 'pendente' AND order_id LIKE 'pack:%'`).run();
}

/** @param {import('better-sqlite3').Database} db */
module.exports = function absorverAuxiliares(db) {
  criarTabelas(db);
  const dir = path.dirname(db.name);
  const arquivos = [
    { file: path.join(dir, 'import-rule-learning.sqlite'), alias: 'legado_regras', copiar: copiarRegras },
    { file: path.join(dir, 'mercado-livre', 'connection.sqlite'), alias: 'legado_meli', prefixo: 'meli',
      copiar: /** @param {any} handle @param {string} alias */ (handle, alias) => copiarConexao(handle, alias, 'meli') },
    { file: path.join(dir, 'amazon', 'connection.sqlite'), alias: 'legado_amazon', prefixo: 'amazon',
      copiar: /** @param {any} handle @param {string} alias */ (handle, alias) => copiarConexao(handle, alias, 'amazon') },
  ];
  for (const { file, alias, prefixo, copiar: copiarArquivo } of arquivos) {
    if (!anexar(db, file, alias)) continue;
    copiarArquivo(db, alias);
    if (prefixo) descartarGruposLegados(db, `${prefixo}_proposals`);
  }
};
