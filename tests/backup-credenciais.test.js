'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const fs       = require('fs');
const os       = require('os');
const path     = require('path');
const { execFileSync } = require('child_process');
const { secretPaths } = require('../config/config-schema.js');
const { snapshotCacheDir } = require('../lib/backup.js');
const { ultimoBackupSemConfiguracao } = require('../lib/backup-estado.js');
const {
  MARCA, removerSegredos, credenciaisFaltantes, restaurarSegredos,
} = require('../lib/segredos-config.js');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'backup-cred-'));
const HOJE = '2026-12-25';
const copiaDe = dir => path.join(dir, 'backups', HOJE, 'parameters.json');

/** Documento com um valor fictício em CADA campo secreto do schema. */
function documentoCheio() {
  const doc = { actual: { serverUrl: 'https://actual.example.test' }, extra: { n: 1, l: [null, ''] } };
  const valores = [];
  for (const caminho of secretPaths()) {
    const partes = caminho.split('.');
    let no = doc;
    for (const parte of partes.slice(0, -1)) {
      if (parte.endsWith('[]')) {
        const chave = parte.slice(0, -2);
        no[chave] ??= [{ id: 'linha-1' }];
        no = no[chave][0];
      } else no = (no[parte] ??= {});
    }
    const valor = `ficticio-${valores.length}-${caminho}`;
    valores.push(valor);
    // `documentos` é campo de lista: o segredo é cada item.
    no[partes.at(-1)] = caminho === 'autotransferencia.documentos' ? [valor] : valor;
  }
  return { doc, valores };
}

function gravar(dir, conteudo) {
  const texto = typeof conteudo === 'string' ? conteudo : JSON.stringify(conteudo);
  fs.writeFileSync(path.join(dir, 'parameters.json'), texto, { mode: 0o600 });
  return texto;
}

test('nenhum segredo do schema aparece no backup; o resto sai igual e o vivo não muda', async () => {
  const dir = tmpDir();
  const { doc, valores } = documentoCheio();
  const original = gravar(dir, doc);
  const snap = await snapshotCacheDir({ cacheDir: dir, today: HOJE });
  assert.deepEqual(snap.files, ['parameters.json']);
  const texto = fs.readFileSync(copiaDe(dir), 'utf8');
  assert.ok(valores.length >= 10);
  for (const valor of valores) assert.equal(texto.includes(valor), false, valor);

  const { [MARCA]: marca, ...copia } = JSON.parse(texto);
  assert.equal(marca.length, valores.length);
  const esperado = removerSegredos(doc);
  delete esperado[MARCA];
  assert.deepEqual(copia, esperado);
  assert.equal(copia.actual.serverUrl, doc.actual.serverUrl);
  assert.deepEqual(copia.extra, doc.extra);
  assert.equal(fs.readFileSync(path.join(dir, 'parameters.json'), 'utf8'), original);
  assert.equal(fs.statSync(copiaDe(dir)).mode & 0o777, 0o600);
});

test('segredo em linha de lista aninhada é retirado e identificado pelo id da linha', () => {
  const doc = { contas: [{ id: 'a', token: 's1', rotulo: 'A' }, { id: 'b', token: '' }] };
  const copia = removerSegredos(doc, ['contas[].token']);
  assert.deepEqual(copia.contas, [{ id: 'a', rotulo: 'A' }, { id: 'b', token: '' }]);
  assert.deepEqual(copia[MARCA], ['contas[a].token']);
  assert.equal(doc.contas[0].token, 's1');
});

test('segredos legados da Pluggy e chave duplicada no texto não vão para a cópia', async () => {
  const dir = tmpDir();
  gravar(dir, '{"pluggy":{"clientSecret":"velho-1","clientSecret":"novo-2",'
    + '"githubPassword":"legado-3","githubTotpSecret":"legado-4"}}');
  await snapshotCacheDir({ cacheDir: dir, today: HOJE });
  assert.doesNotMatch(fs.readFileSync(copiaDe(dir), 'utf8'), /velho-1|novo-2|legado-/);
});

for (const [nome, conteudo] of [
  ['JSON inválido', '{"actual":{"password":"segredo-x"'],
  ['topo que não é objeto', '["segredo-x"]'],
  ['ramo de segredo com tipo inesperado', '{"actual":"segredo-x"}'],
]) {
  test(`${nome}: não grava cópia, informa o motivo sem o conteúdo e copia o banco`, async () => {
    const dir = tmpDir();
    gravar(dir, conteudo);
    const Database = require('better-sqlite3');
    new Database(path.join(dir, 'actualplus.sqlite')).exec('CREATE TABLE t (x)').close();
    const snap = await snapshotCacheDir({ cacheDir: dir, today: HOJE });
    assert.deepEqual(snap.files, ['actualplus.sqlite']);
    assert.equal(fs.existsSync(copiaDe(dir)), false);
    assert.match(snap.avisos[0], /parameters\.json fora do backup/);
    assert.doesNotMatch(snap.avisos[0], /segredo-x/);
  });
}

test('arquivo ilegível não é copiado e o backup segue', async () => {
  const dir = tmpDir();
  fs.mkdirSync(path.join(dir, 'parameters.json'));
  const snap = await snapshotCacheDir({ cacheDir: dir, today: HOJE });
  assert.deepEqual(snap.files, []);
  assert.equal(snap.avisos.length, 1);
});

test('faltantes: some ao preencher, persiste num novo backup e ignora entrada estranha', () => {
  const copia = removerSegredos({ actual: { password: 'p' }, email: { smtpPass: 's' } });
  assert.deepEqual(credenciaisFaltantes(copia), ['actual.password', 'email.smtpPass']);
  assert.deepEqual(removerSegredos(copia)[MARCA], ['actual.password', 'email.smtpPass']);
  copia.actual.password = 'nova';
  assert.deepEqual(credenciaisFaltantes(copia), ['email.smtpPass']);
  assert.deepEqual(credenciaisFaltantes({ [MARCA]: ['nao.existe', 3] }), []);
  assert.deepEqual(credenciaisFaltantes({ [MARCA]: 'x' }), []);
  // Estrutura estragada não pode virar "nada falta".
  assert.deepEqual(credenciaisFaltantes({ actual: 'x', [MARCA]: ['actual.password'] }),
    ['actual.password']);
});

test('restaurar mantém o segredo que o arquivo vivo ainda tem e lista o que falta', () => {
  const copia = removerSegredos({
    actual: { password: 'antiga', serverUrl: 'u' }, email: { smtpPass: 's' },
  });
  const { documento, mantidas, faltantes } = restaurarSegredos(copia,
    { actual: { password: 'viva', serverUrl: 'u' }, pushover: { token: 't' } });
  assert.equal(documento.actual.password, 'viva');
  assert.equal(documento.actual.serverUrl, 'u');
  assert.equal(documento.pushover.token, 't');
  assert.deepEqual(mantidas, ['actual.password', 'pushover.token']);
  assert.deepEqual(faltantes, ['email.smtpPass']);
  assert.deepEqual(documento[MARCA], ['email.smtpPass']);
});

test('restaurar casa linhas pelo id e recusa perder segredo sem linha correspondente', () => {
  const paths = ['contas[].token'];
  const copia = { contas: [{ id: 'b' }, { id: 'a' }] };
  const { documento } = restaurarSegredos(copia, { contas: [{ id: 'a', token: 's' }] },
    { caminhos: paths });
  assert.deepEqual(documento.contas, [{ id: 'b' }, { id: 'a', token: 's' }]);
  assert.throws(() => restaurarSegredos(copia, { contas: [{ id: 'z', token: 's' }] },
    { caminhos: paths }),
    /contas\[z\]\.token/);
});

const SCRIPT = path.join(__dirname, '..', 'scripts', 'restaurar-parametros.js');
const rodar = (dir, arquivo) => execFileSync(process.execPath, [SCRIPT, arquivo], {
  env: { ...process.env, ACTUALPLUS_CACHE_DIR: dir }, encoding: 'utf8', stdio: 'pipe',
});

test('script de restauração preserva o segredo vivo e diz o que falta, sem imprimir valores', () => {
  const dir = tmpDir();
  const copia = path.join(tmpDir(), 'parameters.json');
  fs.writeFileSync(copia, JSON.stringify(removerSegredos(
    { actual: { password: 'a', serverUrl: 'u' }, email: { smtpPass: 'b' } })));
  gravar(dir, { actual: { password: 'senha-viva', serverUrl: 'u' } });
  const saida = rodar(dir, copia);
  const vivo = JSON.parse(fs.readFileSync(path.join(dir, 'parameters.json'), 'utf8'));
  assert.equal(vivo.actual.password, 'senha-viva');
  assert.equal(vivo.actual.serverUrl, 'u');
  assert.match(saida, /email\.smtpPass/);
  assert.doesNotMatch(saida, /senha-viva/);
});

test('script de restauração não sobrescreve arquivo vivo ilegível', () => {
  const dir = tmpDir();
  const copia = path.join(tmpDir(), 'parameters.json');
  fs.writeFileSync(copia, '{}');
  const original = gravar(dir, '{"actual":{"password":"senha-viva"');
  assert.throws(() => rodar(dir, copia), (/** @type {any} */ e) => !String(e.stderr).includes('senha-viva'));
  assert.equal(fs.readFileSync(path.join(dir, 'parameters.json'), 'utf8'), original);
});

const BOM = JSON.stringify({ actual: { serverUrl: 'u', password: 'p' } });
const dia = n => `2026-12-${String(n).padStart(2, '0')}`;
const dias = dir => fs.readdirSync(path.join(dir, 'backups')).sort();
const temConfig = (dir, d) => fs.existsSync(path.join(dir, 'backups', d, 'parameters.json'));

test('poda: a última cópia da configuração fica enquanto nenhuma mantida a tiver', async () => {
  const dir = tmpDir();
  gravar(dir, BOM);
  await snapshotCacheDir({ cacheDir: dir, today: dia(1) });
  await snapshotCacheDir({ cacheDir: dir, today: dia(2) });
  gravar(dir, '{quebrado');
  for (let n = 3; n <= 12; n++) await snapshotCacheDir({ cacheDir: dir, today: dia(n) });
  assert.deepEqual(dias(dir), [2, 6, 7, 8, 9, 10, 11, 12].map(dia));
  assert.ok(temConfig(dir, dia(2)));

  gravar(dir, BOM);
  await snapshotCacheDir({ cacheDir: dir, today: dia(13) });
  assert.deepEqual(dias(dir), [7, 8, 9, 10, 11, 12, 13].map(dia));
});

test('mesmo dia: arquivo corrigido completa o backup sem refazer o banco', async () => {
  const dir = tmpDir();
  const Database = require('better-sqlite3');
  new Database(path.join(dir, 'actualplus.sqlite')).exec('CREATE TABLE t (x)').close();
  gravar(dir, '{quebrado');
  await snapshotCacheDir({ cacheDir: dir, today: HOJE });
  const pasta = path.join(dir, 'backups', HOJE);
  const banco = fs.statSync(path.join(pasta, 'actualplus.sqlite'));
  assert.equal(await snapshotCacheDir({ cacheDir: dir, today: HOJE }), null);
  assert.deepEqual(ultimoBackupSemConfiguracao(dir), { motivo: 'json' });

  gravar(dir, BOM);
  const snap = await snapshotCacheDir({ cacheDir: dir, today: HOJE });
  assert.deepEqual(snap.files, ['parameters.json']);
  assert.deepEqual(fs.readdirSync(pasta).sort(), ['actualplus.sqlite', 'parameters.json']);
  const depois = fs.statSync(path.join(pasta, 'actualplus.sqlite'));
  assert.deepEqual([depois.ino, depois.mtimeMs], [banco.ino, banco.mtimeMs]);
  assert.equal(fs.statSync(copiaDe(dir)).mode & 0o777, 0o600);
  assert.equal(ultimoBackupSemConfiguracao(dir), null);
});

for (const [motivo, conteudo] of [
  ['json', '{"actual":'], ['estrutura', '{"actual":"x"}'], ['leitura', null],
]) {
  test(`último backup sem a configuração: motivo ${motivo}`, async () => {
    const dir = tmpDir();
    if (conteudo === null) fs.mkdirSync(path.join(dir, 'parameters.json'));
    else gravar(dir, conteudo);
    await snapshotCacheDir({ cacheDir: dir, today: HOJE });
    assert.deepEqual(ultimoBackupSemConfiguracao(dir), { motivo });
  });
}

test('sem backup, ou com o último completo, não há aviso', async () => {
  const dir = tmpDir();
  assert.equal(ultimoBackupSemConfiguracao(dir), null);
  gravar(dir, '{quebrado');
  await snapshotCacheDir({ cacheDir: dir, today: dia(1) });
  gravar(dir, BOM);
  await snapshotCacheDir({ cacheDir: dir, today: dia(2) });
  assert.equal(ultimoBackupSemConfiguracao(dir), null);
});
