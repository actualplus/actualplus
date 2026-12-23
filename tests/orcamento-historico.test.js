'use strict';
// Histórico de revisões do orçamento: o que cada observação grava, o que nunca vira mudança,
// quando a captura roda e o expurgo por mês do orçamento.

require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { openDatabase } = require('../lib/db.js');
const { capturarHistorico } = require('../actual/orcamento-historico.js');
const { createHistoricoStore } = require('../actual/orcamento-historico-store.js');
const { expurgarAuditoria } = require('../actual/retencao-auditoria.js');
const pipeline = require('../orchestration/pipeline.js');

const AGORA = new Date('2026-06-15T12:00:00.000Z');
const DEPOIS = new Date('2026-06-15T13:00:00.000Z');

/** Orçamento sintético do Actual, só com o que a captura lê. */
function actual(modo = 'tracking', arquivo = ':memory:') {
  const db = new Database(arquivo);
  db.exec(`CREATE TABLE preferences (id TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE reflect_budgets (id TEXT PRIMARY KEY, month INTEGER, category TEXT,
      amount INTEGER);
    CREATE TABLE zero_budgets (id TEXT PRIMARY KEY, month INTEGER, category TEXT,
      amount INTEGER);`);
  db.prepare("INSERT INTO preferences VALUES ('budgetType', ?)").run(modo);
  return db;
}

function orcar(db, category, amount, { month = 202606, tabela = 'reflect_budgets',
  id = `${month}-${category}` } = {}) {
  db.prepare(`INSERT OR REPLACE INTO ${tabela} VALUES (?, ?, ?, ?)`)
    .run(id, month, category, amount);
}

const modoPara = (db, modo) => db.prepare("UPDATE preferences SET value = ?").run(modo);

function banco() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'historico-'));
  const db = openDatabase(path.join(dir, 'actualplus.sqlite'));
  return { dir, db, store: createHistoricoStore({ db }) };
}

function ambiente(modo) {
  const origem = actual(modo);
  const alvo = banco();
  /** @returns {any} */
  const capturar = (extra = {}) => capturarHistorico({ agora: AGORA, orcamento: 'orc-a',
    db: origem, store: alvo.store, ...extra });
  return { origem, ...alvo, capturar };
}

const linhas = db => db.prepare(`SELECT orcamento, modo, mes, categoria_id AS categoria, valor,
  origem FROM orcamento_revisoes ORDER BY sequencia`).all();
const resumo = db => linhas(db).map(l => [l.categoria, l.valor, l.origem]);

test('a migração 018 só cria e aceita zero, nulo e as duas origens', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations',
    '018-orcamento-revisoes.sql'), 'utf8').replace(/--.*$/gm, '');
  assert.doesNotMatch(sql, /\b(ALTER|DROP|DELETE|UPDATE|INSERT)\b/i);
  const { db } = banco();
  const colunas = db.prepare('PRAGMA table_info(orcamento_revisoes)').all().map(c => c.name);
  assert.deepEqual(colunas, ['sequencia', 'orcamento', 'modo', 'mes', 'categoria_id', 'valor',
    'observado_em', 'origem']);
});

test('a primeira captura grava cada par como inicial, com zero distinto de nulo', () => {
  const { origem, db, capturar } = ambiente();
  orcar(origem, 'mercado', 50000);
  orcar(origem, 'lazer', 0);
  orcar(origem, 'casa', null);
  assert.deepEqual(capturar(), { status: 'recorded', gravadas: 3, ambiguos: 0 });
  assert.deepEqual(linhas(db).map(l => [l.orcamento, l.modo, l.mes, l.categoria, l.valor,
    l.origem]), [
    ['orc-a', 'tracking', '2026-06', 'casa', null, 'inicial'],
    ['orc-a', 'tracking', '2026-06', 'lazer', 0, 'inicial'],
    ['orc-a', 'tracking', '2026-06', 'mercado', 50000, 'inicial']]);
});

test('repetir sem mudança não grava', () => {
  const { origem, capturar } = ambiente();
  orcar(origem, 'mercado', 50000);
  capturar();
  assert.equal(capturar({ agora: DEPOIS }).gravadas, 0);
});

test('valor alterado e desfeito gera dois registros', () => {
  const { origem, db, capturar } = ambiente();
  orcar(origem, 'mercado', 50000);
  capturar();
  orcar(origem, 'mercado', 60000);
  capturar();
  orcar(origem, 'mercado', 50000);
  capturar();
  assert.deepEqual(resumo(db), [['mercado', 50000, 'inicial'], ['mercado', 60000, 'alteracao'],
    ['mercado', 50000, 'alteracao']]);
});

test('zero e ausente são valores diferentes', () => {
  const { origem, db, capturar } = ambiente();
  orcar(origem, 'mercado', 0);
  capturar();
  orcar(origem, 'mercado', null);
  capturar();
  orcar(origem, 'mercado', 0);
  capturar();
  assert.deepEqual(resumo(db).map(l => l[1]), [0, null, 0]);
});

test('linha removida vira nulo uma vez e recriada volta como alteração', () => {
  const { origem, db, capturar } = ambiente();
  orcar(origem, 'mercado', 50000);
  orcar(origem, 'lazer', 100);
  capturar();
  origem.prepare("DELETE FROM reflect_budgets WHERE category = 'mercado'").run();
  capturar();
  capturar();
  orcar(origem, 'mercado', 50000);
  capturar();
  assert.deepEqual(resumo(db).slice(2), [['mercado', null, 'alteracao'],
    ['mercado', 50000, 'alteracao']]);
});

test('par novo depois da primeira captura é alteração a partir de nulo', () => {
  const { origem, db, capturar } = ambiente();
  orcar(origem, 'mercado', 50000);
  capturar();
  orcar(origem, 'lazer', 100);
  orcar(origem, 'casa', null);
  orcar(origem, 'mercado', 50000, { month: 202701 });
  capturar();
  assert.deepEqual(resumo(db).slice(1), [['lazer', 100, 'alteracao'],
    ['mercado', 50000, 'alteracao']]);
});

test('primeira captura com a tabela vazia ainda conta como primeira', () => {
  const { origem, db, store, capturar } = ambiente();
  assert.deepEqual(capturar(), { status: 'recorded', gravadas: 0, ambiguos: 0 });
  orcar(origem, 'mercado', 50000);
  capturar({ agora: DEPOIS });
  assert.deepEqual(resumo(db), [['mercado', 50000, 'alteracao']]);
  assert.equal(store.serie('orc-a', 'tracking', '2026-06').primeiraCaptura, AGORA.toISOString());
});

test('dois orçamentos ficam isolados', () => {
  const { origem, db, capturar } = ambiente();
  orcar(origem, 'mercado', 50000);
  capturar();
  capturar({ orcamento: 'orc-b' });
  assert.deepEqual(linhas(db).map(l => [l.orcamento, l.origem]),
    [['orc-a', 'inicial'], ['orc-b', 'inicial']]);
});

test('troca de modo começa série própria e a volta continua a anterior', () => {
  const { origem, db, capturar } = ambiente();
  orcar(origem, 'mercado', 50000);
  capturar();
  modoPara(origem, 'envelope');
  orcar(origem, 'mercado', 700, { tabela: 'zero_budgets' });
  capturar();
  modoPara(origem, 'tracking');
  assert.equal(capturar().gravadas, 0);
  assert.deepEqual(linhas(db).map(l => [l.modo, l.valor, l.origem]),
    [['tracking', 50000, 'inicial'], ['envelope', 700, 'inicial']]);
});

test('linhas repetidas com o mesmo valor valem uma; divergentes não são registradas', () => {
  const { origem, db, capturar } = ambiente();
  orcar(origem, 'mercado', 100);
  orcar(origem, 'mercado', 100, { id: 'copia-1' });
  orcar(origem, 'lazer', 100);
  capturar();
  orcar(origem, 'lazer', 200, { id: 'copia-2' });
  assert.deepEqual(capturar(), { status: 'recorded', gravadas: 0, ambiguos: 1 });
  assert.deepEqual(resumo(db), [['lazer', 100, 'inicial'], ['mercado', 100, 'inicial']]);
});

test('linha sem mês ou sem categoria é ignorada, como no motor do Actual', () => {
  const { origem, db, capturar } = ambiente();
  orcar(origem, null, 100, { id: 'sem-categoria' });
  orcar(origem, 'mercado', 100, { month: null, id: 'sem-mes' });
  orcar(origem, 'lazer', 5);
  capturar();
  assert.deepEqual(resumo(db), [['lazer', 5, 'inicial']]);
});

test('tabela vazia com registros, ausente e leitura com erro não gravam nada', () => {
  const { origem, db, capturar } = ambiente();
  orcar(origem, 'mercado', 50000);
  capturar();
  origem.exec('DELETE FROM reflect_budgets');
  assert.match(capturar().motivo, /vazia/);
  origem.exec('DROP TABLE reflect_budgets');
  assert.match(capturar().motivo, /reflect_budgets/);
  origem.close();
  assert.equal(capturar().status, 'failed');
  assert.equal(linhas(db).length, 1);
});

test('valor ou mês inválido falha a leitura inteira e diz o mês e a categoria', () => {
  const { origem, db, capturar } = ambiente();
  orcar(origem, 'mercado', 1.5);
  orcar(origem, 'lazer', 5);
  assert.equal(capturar().motivo,
    'valor de orçamento não é inteiro (mês 202606, categoria mercado)');
  orcar(origem, 'mercado', 1);
  orcar(origem, 'casa', 1, { month: 202613 });
  assert.equal(capturar().motivo, 'mês de orçamento inválido (mês 202613, categoria casa)');
  assert.equal(linhas(db).length, 0);
});

test('falha no meio da gravação não deixa parte', () => {
  const { origem, db, store, capturar } = ambiente();
  orcar(origem, 'a', 1);
  orcar(origem, 'b', 2);
  db.exec(`CREATE TRIGGER falha BEFORE INSERT ON orcamento_revisoes WHEN NEW.categoria_id = 'b'
    BEGIN SELECT RAISE(ABORT, 'falha simulada'); END`);
  assert.throws(() => capturar(), /falha simulada/);
  assert.equal(linhas(db).length, 0);
  assert.equal(store.serie('orc-a', 'tracking', '2026-06').primeiraCaptura, null);
});

test('a série do mês vem por categoria, em ordem, com o instante da primeira captura', () => {
  const { origem, store, capturar } = ambiente();
  orcar(origem, 'mercado', 1);
  orcar(origem, 'lazer', 2);
  capturar();
  orcar(origem, 'mercado', 3);
  capturar({ agora: DEPOIS });
  const serie = store.serie('orc-a', 'tracking', '2026-06');
  assert.equal(serie.primeiraCaptura, AGORA.toISOString());
  assert.deepEqual(serie.categorias.map(c => [c.categoriaId, c.revisoes.map(r => r.valor)]),
    [['lazer', [2]], ['mercado', [1, 3]]]);
  assert.deepEqual(serie.categorias[1].revisoes[1], { sequencia: 3, valor: 3,
    observadoEm: DEPOIS.toISOString(), origem: 'alteracao' });
});

test('o banco do Actual não é alterado', () => {
  const { origem, capturar } = ambiente();
  orcar(origem, 'mercado', 1);
  const antes = origem.serialize();
  capturar();
  assert.ok(antes.equals(origem.serialize()));
});

test('expurgo por mês do orçamento, sem recapturar o mês vencido', () => {
  const { origem, db, dir, capturar } = ambiente();
  orcar(origem, 'mercado', 1, { month: 201912 });
  orcar(origem, 'mercado', 2, { month: 202001 });
  capturar({ agora: new Date('2025-06-15T12:00:00.000Z') });
  const hoje = path.join(dir, 'backups', '2026-06-15');
  fs.mkdirSync(hoje, { recursive: true });
  fs.writeFileSync(path.join(hoje, 'actualplus.sqlite'), '');
  const expurgo = expurgarAuditoria({ db, cacheDir: dir, agora: AGORA, dia: '2026-06-15' });
  assert.equal(expurgo.expurgados.revisoesOrcamento, 1);
  assert.equal(capturar().gravadas, 0);
  assert.deepEqual(linhas(db).map(l => l.mes), ['2020-01']);
});

// ─── Ciclo ───────────────────────────────────────────────────────────────────

test('a captura roda depois do bank sync, no ciclo completo e no tick leve', () => {
  for (const fases of [pipeline.PHASES, pipeline.LIGHT_PHASES]) {
    const sync = fases === pipeline.PHASES ? 'bankSync' : 'lightBankSync';
    const nomes = fases.map(f => f.name);
    assert.ok(nomes.indexOf('historicoOrcamento') > nomes.indexOf(sync));
    assert.deepEqual(fases[nomes.indexOf('historicoOrcamento')].requires, []);
  }
});

test('sincronização falha e DRY_RUN não capturam; falha da captura só avisa', async (t) => {
  const historico = require('../actual/orcamento-historico.js');
  const captura = t.mock.method(historico, 'capturarHistoricoDoApp',
    () => ({ status: 'failed', motivo: 'tabela vazia' }));
  const fase = pipeline.PHASES.find(f => f.name === 'historicoOrcamento');
  const ctx = { warnings: [] };
  await fase.fn(ctx);
  pipeline.setFlags({ DRY_RUN: true });
  t.after(() => pipeline.setFlags({ DRY_RUN: false }));
  await fase.fn({ ...ctx, orcamentoSincronizado: true });
  assert.equal(captura.mock.callCount(), 0);
  pipeline.setFlags({ DRY_RUN: false });
  await fase.fn({ ...ctx, orcamentoSincronizado: true });
  assert.equal(captura.mock.callCount(), 1);
  assert.deepEqual(ctx.warnings, [{ phase: 'historicoOrcamento', msg: 'tabela vazia' }]);
});

// ─── Identidade do orçamento lido ────────────────────────────────────────────

const DIVERGENTE = 'o orçamento lido não é o configurado; baixe o orçamento de novo';

/** Pasta local de um orçamento; `metadata` em texto é gravado cru e `null` não grava. */
function pasta(dataDir, nome, valor, metadata) {
  const dir = path.join(dataDir, nome);
  fs.mkdirSync(dir, { recursive: true });
  const db = actual('tracking', path.join(dir, 'db.sqlite'));
  orcar(db, `cat-${nome}`, valor);
  db.close();
  if (metadata === null) return dir;
  fs.writeFileSync(path.join(dir, 'metadata.json'),
    typeof metadata === 'string' ? metadata : JSON.stringify(metadata));
  return dir;
}

/** Configura o orçamento do app para o teste e captura pela leitura real do disco. */
function app(t, configurado) {
  const config = require('../config/config.js');
  const banco = require('../actual/db.js');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'historico-app-'));
  const antes = { ...config.actualBudget };
  Object.assign(config.actualBudget,
    { dataDir, budgetId: '', budgetName: '', directDbPath: '', ...configurado });
  banco.invalidateBudgetDbPathCache();
  t.after(() => {
    Object.assign(config.actualBudget, antes);
    banco.invalidateBudgetDbPathCache();
  });
  const { capturarHistoricoDoApp } = require('../actual/orcamento-historico.js');
  /** @returns {any} */
  const capturar = () => {
    banco.invalidateBudgetDbPathCache();
    return capturarHistoricoDoApp(AGORA);
  };
  return { dataDir, config: config.actualBudget, capturar };
}

const serieDoApp = orcamento => require('../lib/db.js').getDb().prepare(`SELECT
  categoria_id AS categoria, valor, origem FROM orcamento_revisoes WHERE orcamento = ?
  ORDER BY sequencia`).all(orcamento).map(l => [l.categoria, l.valor, l.origem]);

test('leitura na pasta antiga não grava; na certa, a primeira captura é inicial', (t) => {
  const { dataDir, capturar } = app(t, { budgetId: 'grupo-novo' });
  const antiga = pasta(dataDir, 'a-antiga', 100, { groupId: 'grupo-antigo' });
  pasta(dataDir, 'b-nova', 900, { groupId: 'grupo-novo' });
  assert.deepEqual(capturar(), { status: 'failed', motivo: DIVERGENTE });
  assert.deepEqual(serieDoApp('grupo-novo'), []);
  fs.renameSync(path.join(antiga, 'db.sqlite'), path.join(antiga, 'db.sqlite.fora'));
  assert.equal(capturar().gravadas, 1);
  assert.deepEqual(serieDoApp('grupo-novo'), [['cat-b-nova', 900, 'inicial']]);
});

test('por nome, grava o orçamento de nome igual e recusa o divergente', (t) => {
  const { dataDir, config, capturar } = app(t, { budgetName: 'Casa' });
  pasta(dataDir, 'unica', 1, { groupId: 'g-casa', budgetName: 'Casa' });
  assert.equal(capturar().gravadas, 1);
  config.budgetName = 'Empresa';
  assert.equal(capturar().motivo, DIVERGENTE);
  assert.deepEqual(serieDoApp('g-casa'), [['cat-unica', 1, 'inicial']]);
  assert.deepEqual(serieDoApp('Casa'), []);
});

test('sem metadata.json legível a captura não grava e diz o motivo', (t) => {
  const { dataDir, capturar } = app(t, { budgetId: 'g-sem-metadata' });
  const dir = pasta(dataDir, 'unica', 1, null);
  assert.match(capturar().motivo, /sem metadata\.json legível/);
  for (const texto of ['{quebrado', 'null']) {
    fs.writeFileSync(path.join(dir, 'metadata.json'), texto);
    assert.equal(capturar().status, 'failed');
  }
  assert.deepEqual(serieDoApp('g-sem-metadata'), []);
});

test('caminho direto configurado é conferido pela pasta dele', (t) => {
  const { dataDir, config, capturar } = app(t, { budgetId: 'g-direto' });
  pasta(dataDir, 'a-certa', 1, { groupId: 'g-direto' });
  const outra = pasta(fs.mkdtempSync(path.join(os.tmpdir(), 'direto-')), 'fora', 7,
    { groupId: 'g-outro' });
  config.directDbPath = path.join(outra, 'db.sqlite');
  assert.equal(capturar().status, 'failed');
  fs.writeFileSync(path.join(outra, 'metadata.json'), JSON.stringify({ groupId: 'g-direto' }));
  assert.equal(capturar().gravadas, 1);
  assert.deepEqual(serieDoApp('g-direto'), [['cat-fora', 7, 'inicial']]);
});

test('sem orçamento configurado não há o que conferir; falha do banco não lança', (t) => {
  const { dataDir, capturar } = app(t, {});
  assert.match(capturar().motivo, /db\.sqlite não encontrado/);
  pasta(dataDir, 'unica', 3, null);
  assert.deepEqual(capturar(), { status: 'recorded', gravadas: 1, ambiguos: 0 });
  assert.deepEqual(serieDoApp('local'), [['cat-unica', 3, 'inicial']]);
});

test('por nome, um orçamento recriado começa série própria, sem mudança falsa', (t) => {
  const { dataDir, capturar } = app(t, { budgetName: 'Recriado' });
  const antigo = pasta(dataDir, 'antigo', 100, { groupId: 'g-antes', budgetName: 'Recriado' });
  assert.equal(capturar().gravadas, 1);
  fs.renameSync(antigo, path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fora-')), 'antigo'));
  pasta(dataDir, 'novo', 900, { groupId: 'g-depois', budgetName: 'Recriado' });
  assert.equal(capturar().gravadas, 1);
  assert.deepEqual(serieDoApp('g-antes'), [['cat-antigo', 100, 'inicial']]);
  assert.deepEqual(serieDoApp('g-depois'), [['cat-novo', 900, 'inicial']]);
  assert.deepEqual(serieDoApp('Recriado'), []);
});

test('trocar o nome pelo budgetId e renomear o orçamento continuam a mesma série', (t) => {
  const { dataDir, config, capturar } = app(t, { budgetName: 'Lar' });
  const dir = pasta(dataDir, 'unica', 5, { groupId: 'g-lar', budgetName: 'Lar' });
  assert.equal(capturar().gravadas, 1);
  Object.assign(config, { budgetName: '', budgetId: 'g-lar' });
  assert.equal(capturar().gravadas, 0);
  Object.assign(config, { budgetName: 'Lar novo', budgetId: '' });
  fs.writeFileSync(path.join(dir, 'metadata.json'),
    JSON.stringify({ groupId: 'g-lar', budgetName: 'Lar novo' }));
  assert.equal(capturar().gravadas, 0);
  assert.deepEqual(serieDoApp('g-lar'), [['cat-unica', 5, 'inicial']]);
});

test('por nome, sem groupId no metadata.json não grava e avisa', (t) => {
  const { dataDir, capturar } = app(t, { budgetName: 'Sem grupo' });
  const dir = pasta(dataDir, 'unica', 1, { budgetName: 'Sem grupo' });
  for (const groupId of [undefined, '', '  ']) {
    fs.writeFileSync(path.join(dir, 'metadata.json'),
      JSON.stringify({ groupId, budgetName: 'Sem grupo' }));
    assert.deepEqual(capturar(), { status: 'failed',
      motivo: 'o orçamento lido está sem groupId; baixe o orçamento de novo' });
  }
  assert.deepEqual(serieDoApp('Sem grupo'), []);
});

test('link simbólico no caminho direto é conferido pela pasta do arquivo real', (t) => {
  const { dataDir, config, capturar } = app(t, { budgetId: 'g-link' });
  const real = pasta(dataDir, 'real', 4, { groupId: 'g-link' });
  const link = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'link-')), 'db.sqlite');
  fs.symlinkSync(path.join(real, 'db.sqlite'), link);
  config.directDbPath = link;
  assert.equal(capturar().gravadas, 1);
  assert.deepEqual(serieDoApp('g-link'), [['cat-real', 4, 'inicial']]);
});
