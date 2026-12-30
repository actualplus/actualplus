'use strict';
require('./_setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openDatabase } = require('../lib/db.js');
const { loadModules, removeModule } = require('../lib/modules.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'modules-test-'));
const tabelas = db => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
  .all().map(r => r.name);
const MIGRACAO = { '001-itens.sql': 'CREATE TABLE mod_exemplo__itens(id INTEGER PRIMARY KEY) STRICT;' };

/** Grava um módulo fictício em `<raiz>/<pasta>`.
 * @param {string} raiz @param {string} pasta
 * @param {{manifest?: object, migrations?: Record<string, string>, index?: string}} [options] */
function fakeModule(raiz, pasta, { manifest = {}, migrations = MIGRACAO, index } = {}) {
  const dir = path.join(raiz, pasta);
  fs.mkdirSync(path.join(dir, 'migrations'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'module.json'),
    JSON.stringify({ name: pasta, version: '1.0.0', contract: 1, ...manifest }));
  for (const [file, body] of Object.entries(migrations)) {
    fs.writeFileSync(path.join(dir, 'migrations', file), body);
  }
  if (index) fs.writeFileSync(path.join(dir, 'index.js'), index);
  return dir;
}

/** Banco novo do núcleo e uma coletora de avisos. */
function ambiente() {
  const raiz = tmp();
  const dbPath = path.join(tmp(), 'actualplus.sqlite');
  const db = openDatabase(dbPath);
  const avisos = [];
  const load = () => loadModules({ dir: raiz, db, onWarning: m => avisos.push(m) });
  return { raiz, dbPath, db, avisos, load };
}

test('sem diretório configurado nada é carregado nem gravado', () => {
  const { db, avisos } = ambiente();
  const antes = tabelas(db);
  for (const dir of [undefined, '']) {
    const host = loadModules({ dir, db, onWarning: m => avisos.push(m) });
    assert.deepEqual(host.modules, []);
    assert.equal(host.nextWakeAt(), null);
  }
  assert.deepEqual(tabelas(db), antes);
  assert.deepEqual(avisos, []);
});

test('diretório inexistente avisa e não carrega nada', () => {
  const { raiz, db, avisos } = ambiente();
  const host = loadModules({ dir: path.join(raiz, 'nao-existe'), db, onWarning: m => avisos.push(m) });
  assert.deepEqual(host.modules, []);
  assert.equal(avisos.length, 1);
});

test('aplica a migração do módulo em trilha própria, uma vez só', () => {
  const { raiz, db, load } = ambiente();
  const nucleo = db.prepare('SELECT * FROM schema_migrations').all();
  fakeModule(raiz, 'exemplo');
  assert.deepEqual(load().modules.map(m => [m.name, m.version]), [['exemplo', '1.0.0']]);
  load();
  assert.ok(tabelas(db).includes('mod_exemplo__itens'));
  assert.deepEqual(db.prepare('SELECT modulo, versao, nome FROM module_migrations').all(),
    [{ modulo: 'exemplo', versao: 1, nome: 'itens' }]);
  assert.deepEqual(db.prepare('SELECT * FROM schema_migrations').all(), nucleo);
});

test('banco com migração de módulo abre num núcleo sem o módulo', () => {
  const { raiz, dbPath, db, load } = ambiente();
  fakeModule(raiz, 'exemplo');
  load();
  db.close();
  const reaberto = openDatabase(dbPath);
  assert.ok(tabelas(reaberto).includes('mod_exemplo__itens'));
  reaberto.close();
});

test('remover o módulo apaga só as tabelas e a trilha dele', () => {
  const { raiz, db, load } = ambiente();
  const nucleo = tabelas(db);
  fakeModule(raiz, 'exemplo', { migrations: {
    '001-itens.sql': `CREATE TABLE mod_exemplo__pai(id INTEGER PRIMARY KEY AUTOINCREMENT);
      CREATE TABLE mod_exemplo__filho(pai INTEGER REFERENCES mod_exemplo__pai(id));
      CREATE VIEW mod_exemplo__visao AS SELECT id FROM mod_exemplo__pai;
      INSERT INTO mod_exemplo__pai VALUES (1); INSERT INTO mod_exemplo__filho VALUES (1);`,
  } });
  fakeModule(raiz, 'exemplo-dois', { migrations: {
    '001-itens.sql': 'CREATE TABLE mod_exemplo_dois__itens(id INTEGER);',
  } });
  load();
  removeModule(db, 'exemplo');
  assert.deepEqual(tabelas(db).filter(t => !nucleo.includes(t) && t !== 'sqlite_sequence'),
    ['mod_exemplo_dois__itens', 'module_migrations']);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'mod_exemplo__visao'").get(), undefined);
  assert.deepEqual(db.prepare('SELECT modulo FROM module_migrations').all(), [{ modulo: 'exemplo-dois' }]);
});

test('remover módulo de nome inválido ou sem trilha não apaga nada', () => {
  const { db } = ambiente();
  const antes = tabelas(db);
  assert.throws(() => removeModule(db, '%'), /nome de módulo/);
  removeModule(db, 'ausente');
  assert.deepEqual(tabelas(db), antes);
});

test('contrato incompatível é recusado com aviso, sem executar código nem migrar', () => {
  const { raiz, db, avisos, load } = ambiente();
  fakeModule(raiz, 'exemplo', { manifest: { contract: 2 }, index: 'throw new Error("executou");' });
  fakeModule(raiz, 'bom', { migrations: {} });
  assert.deepEqual(load().modules.map(m => m.name), ['bom']);
  assert.ok(!tabelas(db).includes('mod_exemplo__itens'));
  assert.equal(avisos.length, 1);
  assert.match(avisos[0], /exemplo.*contrato 2.*aceita 1/);
});

test('manifesto ou código com problema recusa só aquele módulo', () => {
  const { raiz, db, avisos, load } = ambiente();
  fakeModule(raiz, 'sem-versao', { manifest: { version: '' }, migrations: {} });
  fakeModule(raiz, 'nome-ruim', { manifest: { name: 'Nome__ruim' }, migrations: {} });
  fakeModule(raiz, 'quebrado', { index: 'throw new Error("quebrado");' });
  fakeModule(raiz, 'meio', { index: 'module.exports = { nextWakeAt: () => null };' });
  fs.mkdirSync(path.join(raiz, 'sem-manifesto'));
  fakeModule(raiz, 'bom', { migrations: {} });
  fakeModule(raiz, 'copia', { manifest: { name: 'bom' }, migrations: {} });
  fs.writeFileSync(path.join(raiz, 'arquivo.txt'), 'ignorado');
  assert.deepEqual(load().modules.map(m => m.name), ['bom']);
  assert.equal(avisos.length, 6);
  assert.ok(!tabelas(db).some(t => t.startsWith('mod_')));
});

test('migração que sai do próprio prefixo é desfeita inteira e o módulo recusado', () => {
  for (const sql of [
    'CREATE TABLE mod_exemplo__ok(id INTEGER); CREATE TABLE alheia(id INTEGER);',
    'CREATE TABLE mod_exemplo__ok(id INTEGER); ALTER TABLE geracao ADD COLUMN extra TEXT;',
    'CREATE TRIGGER mod_exemplo__t AFTER UPDATE ON geracao BEGIN SELECT 1; END;',
    'DROP TABLE geracao;',
  ]) {
    const { raiz, db, avisos, load } = ambiente();
    const antes = db.prepare('SELECT name, sql FROM sqlite_master ORDER BY name').all();
    fakeModule(raiz, 'exemplo', { migrations: { '001-ruim.sql': sql } });
    assert.deepEqual(load().modules, []);
    assert.match(avisos[0], /exemplo/);
    assert.deepEqual(db.prepare('SELECT name, sql FROM sqlite_master ORDER BY name').all(), antes, sql);
  }
});

/** Migra um módulo que deve ser recusado e confere que nada dele ficou no banco. */
function recusado(sql) {
  const { raiz, db, avisos, load } = ambiente();
  db.prepare("INSERT INTO documentos VALUES ('real', 1, '{}', '2027-01-04')").run();
  fakeModule(raiz, 'exemplo', { migrations: { '001-ruim.sql': sql } });
  assert.deepEqual(load().modules, [], sql);
  assert.match(avisos[0], /exemplo.*recusado/, sql);
  assert.deepEqual(db.prepare('SELECT nome FROM documentos').all(), [{ nome: 'real' }], sql);
  assert.ok(!tabelas(db).includes('module_migrations'), sql);
  assert.deepEqual(db.prepare('SELECT name FROM sqlite_temp_master').all(), [], sql);
  assert.deepEqual(db.pragma('database_list').map(banco => banco.name)
    .filter(nome => nome !== 'temp'), ['main'], sql);
}

test('objeto temporário é desfeito, com ou sem o prefixo do módulo', () => {
  for (const sql of [
    'CREATE TEMP TABLE documentos AS SELECT * FROM main.documentos WHERE 0;',
    'CREATE TEMP VIEW documentos AS SELECT * FROM main.documentos WHERE 0;',
    'CREATE TEMP TRIGGER mod_exemplo__t AFTER UPDATE ON main.geracao BEGIN SELECT 1; END;',
    'CREATE TEMP TABLE mod_exemplo__rascunho(id INTEGER);',
    'CREATE TEMP VIEW mod_exemplo__v AS SELECT 1 AS um;',
    `CREATE TABLE mod_exemplo__itens(id INTEGER);
      CREATE TEMP TABLE mod_exemplo__itens(id INTEGER PRIMARY KEY AUTOINCREMENT);`,
    `CREATE TABLE mod_exemplo__itens(id INTEGER);
      CREATE TEMP TRIGGER mod_exemplo__t AFTER INSERT ON main.mod_exemplo__itens BEGIN SELECT 1; END;`,
  ]) recusado(sql);
});

test('objeto temporário com o mesmo SQL do permanente também é visto', () => {
  const { raiz, db, load } = ambiente();
  const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'documentos'").get();
  fakeModule(raiz, 'exemplo', { migrations: {
    '001-ruim.sql': `${sql.replace('CREATE TABLE', 'CREATE TEMP TABLE')};`,
  } });
  assert.deepEqual(load().modules, []);
  assert.deepEqual(db.prepare('SELECT name FROM sqlite_temp_master').all(), []);
});

test('migração que anexa outro banco é recusada sem anexar nem criar arquivo', () => {
  const arquivo = path.join(tmp(), 'anexo.sqlite');
  for (const sql of [
    "ATTACH ':memory:' AS anexo;",
    "ATTACH ':memory:' AS anexo; CREATE TABLE anexo.documentos(nome TEXT);",
    `ATTACH '${arquivo}' AS "anexo ""x"""; CREATE TABLE "anexo ""x""".t(id INTEGER);`,
    "ATTACH ':memory:' AS anexo; SELECT * FROM nao_existe;",
  ]) recusado(sql);
  assert.equal(fs.existsSync(arquivo), false);
});

test('módulo mais antigo que a própria trilha gravada é recusado', () => {
  const { raiz, avisos, load } = ambiente();
  const dir = fakeModule(raiz, 'exemplo', { migrations: {
    ...MIGRACAO, '002-mais.sql': 'CREATE TABLE mod_exemplo__mais(id INTEGER);',
  } });
  load();
  fs.unlinkSync(path.join(dir, 'migrations', '002-mais.sql'));
  assert.deepEqual(load().modules, []);
  assert.match(avisos[0], /versão 2/);
});

const COM_DESPERTAR = `let due = new Date(2027, 0, 4, 9, 30); const runs = [];
  module.exports = { runs, nextWakeAt: () => due,
    onWake: ({ now }) => { runs.push(now); due = new Date(2027, 0, 5, 9, 30); } };`;

test('despertar do módulo: informa o vencimento e roda só quando vence', async () => {
  const { raiz, load } = ambiente();
  const dir = fakeModule(raiz, 'exemplo', { index: COM_DESPERTAR });
  const host = load();
  const { runs } = require(path.join(dir, 'index.js'));
  const antes = new Date(2027, 0, 4, 9, 0);
  assert.deepEqual(host.nextWakeAt(), new Date(2027, 0, 4, 9, 30));
  await host.runDue(antes);
  assert.equal(runs.length, 0);
  await host.runDue(new Date(2027, 0, 4, 9, 30));
  assert.equal(runs.length, 1);
  assert.deepEqual(host.nextWakeAt(), new Date(2027, 0, 5, 9, 30));
});

test('módulo que falha ou não avança o vencimento não gira em laço nem derruba', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2027, 0, 4, 9, 0).getTime() });
  const { raiz, avisos, load } = ambiente();
  fakeModule(raiz, 'exemplo', { index: `module.exports = {
    nextWakeAt: () => new Date(2027, 0, 1), onWake: async () => { throw new Error('falhou'); } };` });
  fakeModule(raiz, 'torto', { migrations: {}, index: `module.exports = {
    nextWakeAt: () => 'amanhã', onWake: () => {} };` });
  const host = load();
  const now = new Date(2027, 0, 4, 9, 0);
  await host.runDue(now);
  assert.match(avisos.join('\n'), /falhou/);
  assert.deepEqual(host.nextWakeAt(), new Date(now.getTime() + 60_000));
  await host.runDue(new Date(now.getTime() + 1000));
  assert.equal(avisos.filter(a => a.includes('falhou')).length, 1);
});

test('nextWakeAt e onWake precisam ser as duas funções', () => {
  const { raiz, avisos, load } = ambiente();
  fakeModule(raiz, 'textos', { index: "module.exports = { nextWakeAt: 'a', onWake: 'b' };" });
  fakeModule(raiz, 'objetos', { index: 'module.exports = { nextWakeAt: {}, onWake: {} };' });
  assert.deepEqual(load().modules, []);
  assert.equal(avisos.length, 2);
});

test('migração que não é SQL recusa o módulo antes de executar ou gravar qualquer coisa', t => {
  t.after(() => { delete globalThis.__executou; });
  const marca = 'globalThis.__executou = true;';
  for (const file of ['002.js', '002-mais.js']) {
    const { raiz, db, avisos, load } = ambiente();
    const antes = tabelas(db);
    fakeModule(raiz, 'exemplo', { index: marca, migrations: { ...MIGRACAO, [file]: marca } });
    assert.deepEqual(load().modules, [], file);
    assert.equal(avisos.length, 1);
    assert.match(avisos[0], /exemplo.*recusado.*002.*use NNN-descricao\.sql$/);
    assert.equal(globalThis.__executou, undefined, file);
    assert.deepEqual(tabelas(db), antes, file);
  }
});

test('nome de migração fora do padrão é recusado sem sugerir .js', () => {
  const { raiz, avisos, load } = ambiente();
  fakeModule(raiz, 'exemplo', { migrations: { '1-itens.sql': MIGRACAO['001-itens.sql'] } });
  assert.deepEqual(load().modules, []);
  assert.match(avisos[0], /"1-itens\.sql".*use NNN-descricao\.sql$/);
});

test('migração 000 é recusada em vez de ignorada', () => {
  const { raiz, avisos, load } = ambiente();
  fakeModule(raiz, 'exemplo', { migrations: { '000-zero.sql': 'CREATE TABLE mod_exemplo__z(a);' } });
  assert.deepEqual(load().modules, []);
  assert.match(avisos[0], /000/);
});

test('entrada ilegível do diretório não esconde as demais', () => {
  const { raiz, avisos, load } = ambiente();
  fs.symlinkSync('laco', path.join(raiz, 'laco'));
  fakeModule(raiz, 'bom', { migrations: {} });
  assert.deepEqual(load().modules.map(m => m.name), ['bom']);
  assert.equal(avisos.length, 1);
  assert.match(avisos[0], /laco/);
});

test('falha na 002 mantém só o esquema e o registro da 001', () => {
  const { raiz, db, load } = ambiente();
  fakeModule(raiz, 'exemplo', { migrations: {
    ...MIGRACAO, '002-ruim.sql': 'CREATE TABLE mod_exemplo__mais(id); SELECT * FROM nao_existe;',
  } });
  assert.deepEqual(load().modules, []);
  assert.deepEqual(tabelas(db).filter(t => t.startsWith('mod_')), ['mod_exemplo__itens']);
  assert.deepEqual(db.prepare('SELECT versao FROM module_migrations').all(), [{ versao: 1 }]);
});

const CRIA = 'CREATE TABLE mod_exemplo__a(id INTEGER);';
const OUTRA = 'CREATE TABLE mod_exemplo__b(id INTEGER);';

test('migração que encerra a transação é recusada sem deixar nada', () => {
  for (const fim of ['COMMIT', 'END', 'END TRANSACTION', 'commit transaction', 'ROLLBACK',
    '/* x */ Rollback Transaction', "SELECT ';'; -- fim\n ROLLBACK"]) {
    const { raiz, db, avisos, load } = ambiente();
    fakeModule(raiz, 'exemplo', { migrations: { '001-ruim.sql': `${CRIA} ${fim}; ${OUTRA}` } });
    assert.deepEqual(load().modules, [], fim);
    assert.match(avisos[0], /recusado/);
    assert.ok(!tabelas(db).some(t => t.startsWith('mod')), fim);
    assert.equal(db.inTransaction, false);
  }
});

test('gatilho, RAISE(ROLLBACK) e ROLLBACK TO continuam aceitos', () => {
  const { raiz, db, avisos, load } = ambiente();
  fakeModule(raiz, 'exemplo', { migrations: { '001-ok.sql': `${CRIA}
    CREATE TRIGGER mod_exemplo__t AFTER INSERT ON mod_exemplo__a BEGIN
      SELECT RAISE(ROLLBACK, 'commit; rollback') WHERE new.id < 0; END;
    SAVEPOINT s; ROLLBACK TO s; RELEASE s;` } });
  assert.deepEqual(load().modules.map(m => m.name), ['exemplo'], avisos[0]);
  assert.deepEqual(db.prepare('SELECT name FROM sqlite_temp_master').all(), []);
});

test('remoção recusada por referência alheia preserva tabelas, linhas e trilha', () => {
  const { raiz, db, load } = ambiente();
  fakeModule(raiz, 'exemplo');
  load();
  db.exec(`CREATE TABLE alheia(item INTEGER REFERENCES mod_exemplo__itens(id) ON DELETE CASCADE);
    INSERT INTO mod_exemplo__itens VALUES (1); INSERT INTO alheia VALUES (1);`);
  assert.throws(() => removeModule(db, 'exemplo'), /alheia/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM alheia').get().n, 1);
  assert.ok(tabelas(db).includes('mod_exemplo__itens'));
  assert.equal(db.prepare('SELECT count(*) AS n FROM module_migrations').get().n, 1);
});

test('remove módulo com tabela FTS5 e não toca homônimo temporário', () => {
  const { raiz, db, load } = ambiente();
  fakeModule(raiz, 'exemplo', { migrations: { '001-busca.sql':
    `CREATE VIRTUAL TABLE mod_exemplo__busca USING fts5(texto);
     INSERT INTO mod_exemplo__busca VALUES ('abc');` } });
  assert.equal(load().modules.length, 1);
  db.exec('CREATE TEMP TABLE mod_exemplo__busca(texto TEXT)');
  removeModule(db, 'exemplo');
  assert.deepEqual(tabelas(db).filter(t => t.startsWith('mod_')), []);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sqlite_temp_master').get().n, 1);
});

test('o respiro de 60 s conta do fim do onWake, mesmo com erro, um módulo por chamada', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2027, 0, 4, 9, 0).getTime() });
  globalThis.__advance = () => t.mock.timers.setTime(Date.now() + 200_000);
  t.after(() => { delete globalThis.__advance; });
  const { raiz, load } = ambiente();
  for (const name of ['um', 'dois']) {
    fakeModule(raiz, name, { migrations: {}, index: `module.exports = {
      nextWakeAt: () => new Date(2027, 0, 1),
      onWake: async () => { globalThis.__advance(); throw new Error('falhou'); } };` });
  }
  const host = load();
  assert.equal(await host.runDue(new Date()), true);
  const fimDoPrimeiro = Date.now();
  assert.equal(await host.runDue(new Date()), true);
  const fimDoSegundo = Date.now();
  assert.equal(host.nextWakeAt().getTime(), fimDoPrimeiro + 60_000);
  t.mock.timers.setTime(fimDoPrimeiro + 59_000);
  assert.equal(await host.runDue(new Date()), false);
  assert.ok(fimDoSegundo > fimDoPrimeiro);
});

test('sem módulos, loadModules não abre o banco nem cria module_migrations', async () => {
  const db = /** @type {any} */ (new Proxy({}, {
    get: (_target, key) => assert.fail(`o banco foi usado: ${String(key)}`),
  }));
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'modules-empty-'));
  for (const dir of [undefined, '', empty]) {
    const host = loadModules({ dir, db, onWarning: assert.fail });
    assert.equal(host.nextWakeAt(), null);
    assert.equal(await host.runDue(), false);
  }
});
