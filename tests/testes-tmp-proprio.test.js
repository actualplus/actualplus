'use strict';
// Cada execução da suíte ganha um diretório temporário próprio: os testes usam
// `os.tmpdir()` normalmente e o scripts/test-subset.js aponta TMPDIR/TMP/TEMP para
// ele, apagando-o no fim (sucesso, falha e interrupção). Monta um repositório
// mínimo — scripts + um teste que cria temporário — e roda o runner de verdade.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PREFIXO_RUNNER = 'actualplus-testes-';
const PREFIXO_FIXTURE = 'tmp-runner-fixture-';
const PREFIXOS = [PREFIXO_RUNNER, 'tmp-runner-'];

/**
 * Repositório mínimo visto pelo runner: os scripts de seleção/fatia e um teste.
 * @param {import('node:test').TestContext} t
 * @param {{falhar?: boolean, demorar?: boolean}} [opcoes]
 */
function fixture(t, { falhar = false, demorar = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), PREFIXO_FIXTURE));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.mkdirSync(path.join(dir, 'tests'));
  for (const arquivo of ['test-subset.js', 'test-selection.js', 'test-selection-analise.js', 'test-fatia.js']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', arquivo), path.join(dir, 'scripts', arquivo));
  }
  fs.writeFileSync(path.join(dir, 'tests', '_setup.js'), '');
  const relatorio = path.join(dir, 'relatorio.json');
  const marcador = path.join(dir, 'pronto');
  const corpo = demorar
    ? `
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('node:test')('demora', async () => {
  const criado = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-runner-dentro-'));
  fs.writeFileSync(${JSON.stringify(marcador)}, criado);
  await new Promise(resolve => setTimeout(resolve, 60000));
});
`
    : `
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
require('node:test')('cria temporário', () => {
  const criado = fs.mkdtempSync(path.join(os.tmpdir(), 'tmp-runner-dentro-'));
  fs.writeFileSync(${JSON.stringify(relatorio)}, JSON.stringify({
    tmp: os.tmpdir(), criado,
    TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP,
  }));
  ${falhar ? "throw new Error('falha forçada');" : ''}
});
`;
  fs.writeFileSync(path.join(dir, 'tests', 'cria-tmp.test.js'), corpo);
  return { dir, relatorio, marcador };
}

/** Ambiente sem resíduos da rodada de fora (quarentena, durações, contexto de teste). */
function ambiente(extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([chave]) => !chave.startsWith('TEST_')
      && !['ACTUALPLUS_CACHE_DIR', 'ACTUALPLUS_TEST', 'ACTUALPLUS_TESTES_MANTER_TMP', 'NODE_TEST_CONTEXT'].includes(chave)));
  return { ...env, ...extra };
}

/** Entradas que a execução (runner + teste da fixture) poderia deixar no tmpdir. */
const sobras = antes => fs.readdirSync(os.tmpdir())
  .filter(nome => !antes.has(nome) && PREFIXOS.some(prefixo => nome.startsWith(prefixo)));

test('runner: sucesso limpa o diretório da execução e os temporários dos testes', t => {
  const { dir, relatorio } = fixture(t);
  const antes = new Set(fs.readdirSync(os.tmpdir()));
  const r = spawnSync(process.execPath, [path.join(dir, 'scripts', 'test-subset.js'), 'fast'], {
    cwd: dir, encoding: 'utf8', timeout: 120_000, env: ambiente(),
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(sobras(antes), [], 'nada novo no tmpdir original');

  const visto = JSON.parse(fs.readFileSync(relatorio, 'utf8'));
  assert.ok(path.basename(visto.tmp).startsWith(PREFIXO_RUNNER), visto.tmp);
  for (const chave of ['TMPDIR', 'TMP', 'TEMP']) assert.equal(visto[chave], visto.tmp, chave);
  assert.ok(visto.criado.startsWith(visto.tmp + path.sep), visto.criado);
  assert.equal(fs.existsSync(visto.tmp), false, 'diretório da execução apagado');
});

test('runner: falha do teste também limpa e devolve código de saída diferente de zero', t => {
  const { dir } = fixture(t, { falhar: true });
  const antes = new Set(fs.readdirSync(os.tmpdir()));
  const r = spawnSync(process.execPath, [path.join(dir, 'scripts', 'test-subset.js'), 'fast'], {
    cwd: dir, encoding: 'utf8', timeout: 120_000, env: ambiente(),
  });
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /falha forçada/);
  assert.deepEqual(sobras(antes), [], 'nada novo no tmpdir original');
});

test('runner: SIGTERM limpa o diretório da execução', async t => {
  const { dir, marcador } = fixture(t, { demorar: true });
  const antes = new Set(fs.readdirSync(os.tmpdir()));
  const filho = spawn(process.execPath, [path.join(dir, 'scripts', 'test-subset.js'), 'fast'], {
    cwd: dir, env: ambiente(), stdio: 'ignore', detached: true,
  });
  t.after(() => {
    try { process.kill(-/** @type {number} */ (filho.pid), 'SIGKILL'); } catch { /* já saiu */ }
  });
  const fim = Date.now() + 15_000;
  while (!fs.existsSync(marcador) && Date.now() < fim) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(fs.existsSync(marcador), 'o teste da fixture começou');
  process.kill(-/** @type {number} */ (filho.pid), 'SIGTERM');
  const codigo = await new Promise(resolve => filho.once('exit', resolve));
  assert.notEqual(codigo, 0);
  assert.deepEqual(sobras(antes), [], 'nada novo no tmpdir original');
});

test('runner: ACTUALPLUS_TESTES_MANTER_TMP=1 preserva e imprime o caminho', t => {
  const { dir } = fixture(t);
  const antes = new Set(fs.readdirSync(os.tmpdir()));
  const r = spawnSync(process.execPath, [path.join(dir, 'scripts', 'test-subset.js'), 'fast'], {
    cwd: dir, encoding: 'utf8', timeout: 120_000,
    env: ambiente({ ACTUALPLUS_TESTES_MANTER_TMP: '1' }),
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const novos = sobras(antes);
  assert.equal(novos.length, 1, `esperava um diretório preservado, veio ${JSON.stringify(novos)}`);
  const preservado = path.join(os.tmpdir(), novos[0]);
  assert.match(r.stdout, new RegExp(`temporários preservados em ${preservado.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  fs.rmSync(preservado, { recursive: true, force: true });
});
