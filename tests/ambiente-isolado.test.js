'use strict';
require('./_setup');

// Nenhum processo de teste lê ou grava o cache de produção (~/.cache/actualplus):
// no servidor os testes rodam no mesmo host e usuário da produção. O
// scripts/test-subset.js passa tests/_setup.js com --require a todo processo de
// arquivo; estes testes rodam o `node --test` com o mesmo --require sob um HOME
// falso e conferem o ambiente de cada processo.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SETUP = path.join(__dirname, '_setup.js');

/** @param {string} dir @param {string} file */
const inside = (dir, file) => {
  const rel = path.relative(dir, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * Roda `node --test --require tests/_setup.js` sobre arquivos de teste
 * temporários, com HOME falso e sem ACTUALPLUS_CACHE_DIR herdado.
 * @param {import('node:test').TestContext} t
 * @param {Record<string, string>} files nome → conteúdo
 * @param {(home: string) => Record<string, string>} [extraEnv]
 */
function runIsolated(t, files, extraEnv = () => ({})) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambiente-isolado-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  const childEnv = { ...process.env, HOME: home, OUT_DIR: dir };
  // Sem o contexto deste processo: com ele, o `node --test` de dentro se recusa a
  // rodar arquivos (execução recursiva).
  for (const key of ['ACTUALPLUS_CACHE_DIR', 'ACTUALPLUS_TEST', 'NODE_TEST_CONTEXT']) delete childEnv[key];
  Object.assign(childEnv, extraEnv(home));
  const result = spawnSync(process.execPath,
    ['--test', '--require', SETUP, ...Object.keys(files)], { cwd: dir, env: childEnv, encoding: 'utf8' });
  return { dir, home, result, output: result.stdout + result.stderr };
}

const REPORT = name => `'use strict';
const fs = require('node:fs');
const path = require('node:path');
require('node:test')('${name}', () => {
  fs.writeFileSync(path.join(process.env.OUT_DIR, '${name}.json'), JSON.stringify({
    pid: process.pid, test: process.env.ACTUALPLUS_TEST, cacheDir: process.env.ACTUALPLUS_CACHE_DIR,
  }));
});
`;

test('este processo de teste usa um cache temporário, nunca o de produção', () => {
  const { parametersFile } = require('../lib/parameters.js');
  assert.equal(process.env.ACTUALPLUS_TEST, '1');
  assert.ok(inside(os.tmpdir(), parametersFile()), parametersFile());
  assert.ok(!inside(path.join(os.homedir(), '.cache', 'actualplus'), parametersFile()), parametersFile());
});

test('com --require, cada arquivo ganha o próprio cache temporário e ACTUALPLUS_TEST=1', t => {
  const { dir, home, result, output } = runIsolated(t, { 'a.test.js': REPORT('a'), 'b.test.js': REPORT('b') });
  assert.equal(result.status, 0, output);
  const [a, b] = ['a', 'b'].map(name => JSON.parse(fs.readFileSync(path.join(dir, `${name}.json`), 'utf8')));
  assert.notEqual(a.pid, b.pid, 'cada arquivo roda no próprio processo');
  assert.notEqual(a.cacheDir, b.cacheDir, 'o runner não pode exportar um cache comum aos arquivos');
  for (const report of [a, b]) {
    assert.equal(report.test, '1');
    assert.ok(inside(os.tmpdir(), report.cacheDir), report.cacheDir);
    assert.ok(!inside(home, report.cacheDir), report.cacheDir);
  }
});

test('a guarda reprova o arquivo cujo parameters.json resolve no cache de produção', t => {
  const lib = JSON.stringify(path.join(ROOT, 'lib', 'parameters.js'));
  const late = `'use strict';
delete process.env.ACTUALPLUS_CACHE_DIR;
require(${lib});
require('node:test')('carrega a config sem cache próprio', () => {});
`;
  const { result, output } = runIsolated(t, { 'late.test.js': late });
  assert.notEqual(result.status, 0, output);
  assert.match(output, /cache de produção/);
});

test('a guarda recusa começar com ACTUALPLUS_CACHE_DIR no cache de produção', t => {
  const files = { 'early.test.js': `require('node:test')('nunca roda', () => {});\n` };
  const { result, output } = runIsolated(t, files,
    home => ({ ACTUALPLUS_CACHE_DIR: path.join(home, '.cache', 'actualplus') }));
  assert.notEqual(result.status, 0, output);
  assert.match(output, /cache de produção/);
});

test('o scripts/test-subset.js passa o bootstrap a todo processo e não repassa o cache herdado', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'test-subset.js'), 'utf8');
  assert.match(src, /'--require', path\.join\(ROOT, 'tests', '_setup\.js'\)/);
  assert.match(src, /delete env\.ACTUALPLUS_CACHE_DIR/);
});
