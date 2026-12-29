'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');

const root = path.join(__dirname, '..');

test('a fronteira detecta any de rota e global e só permite baixar a linha de base', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'typecheck-boundary-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const script = path.join(dir, 'scripts', 'typecheck-boundary.js');
  const baseline = path.join(dir, 'qa', 'typecheck-boundary-baseline.json');
  const write = (file, content) => fs.writeFileSync(path.join(dir, file), content);
  for (const subdir of ['qa', 'scripts', 'web']) fs.mkdirSync(path.join(dir, subdir));
  fs.copyFileSync(path.join(root, 'scripts', 'typecheck-boundary.js'), script);
  fs.symlinkSync(fs.realpathSync(path.join(root, 'node_modules')), path.join(dir, 'node_modules'), 'junction');
  write('jsconfig.web.json', JSON.stringify({
    compilerOptions: { strict: true, checkJs: true, skipLibCheck: true, types: [] },
    include: ['web/*.d.ts', 'web/*.js'],
  }));
  write('source.d.ts', [
    'export type Old = any;',
    'export type Route = any;',
    'export type Global = any;',
  ].join('\n'));
  const routes = (legacy, fresh) => write('web/data-contract.d.ts', [
    "import { Old, Route } from '../source';",
    'export interface DataRoutes {',
    `  '/api/example': { rows: { legacy: ${legacy}; fresh: ${fresh} }[] };`,
    '}',
  ].join('\n'));
  const globals = type => write('web/globals.d.ts', [
    `interface Window { example: ${type}; }`,
  ].join('\n'));
  const run = (code, args = [], errors = []) => {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.equal(result.status, code, result.error?.message || result.stderr);
    for (const error of errors) assert.ok(result.stderr.includes(error), result.stderr);
  };

  routes('Old', 'string');
  globals('string');
  run(0, ['--init']);
  const original = fs.readFileSync(baseline, 'utf8');
  assert.deepEqual(JSON.parse(original).payloads, ['/api/example.rows[].legacy']);
  run(0);

  routes('string', 'Route');
  globals("import('../source').Global");
  const newFields = ['any novo: /api/example.rows[].fresh', 'any novo: Window.example'];
  run(1, [], newFields);
  run(1, ['--init'], newFields);
  run(1, ['--update'], newFields);
  assert.equal(fs.readFileSync(baseline, 'utf8'), original);

  routes('string', 'string');
  globals('string');
  write('web/alias.d.ts', 'type Unused = any;\n');
  run(1, ['--update'], ['web/alias.d.ts: any explícito 0 → 1']);
  assert.equal(fs.readFileSync(baseline, 'utf8'), original);

  write('web/alias.d.ts', 'type Unused = unknown;\n');
  write('web/probe.js', '/** @type {*} */ (0);\n');
  run(1, ['--update'], ['web/probe.js: any explícito 0 → 1']);
  assert.equal(fs.readFileSync(baseline, 'utf8'), original);

  write('web/probe.js', [
    'export {};',
    '/** @typedef {any} Alias */',
    '/** @type {?} */ (0);',
    '/** @type {Alias} */ (0);',
    '/** @type {{ cb: function(): * }} */ ({ cb: () => 0 });',
  ].join('\n'));
  run(1, [], ['web/probe.js: any explícito 0 → 4']);

  write('web/probe.js', '/** @type {{ obj: Object, cb: Function }} */ ({});\n');
  run(1, [], ['Remova do baseline: /api/example.rows[].legacy']);
  run(0, ['--update']);
  assert.deepEqual(JSON.parse(fs.readFileSync(baseline, 'utf8')), { payloads: [], annotations: {} });
  run(0);
});

test('cachedFetch exige uma rota reconhecida e preserva o contrato da resposta', () => {
  const probe = path.join(os.tmpdir(), 'typecheck-cache-probe.js');
  const config = ts.readConfigFile(path.join(root, 'jsconfig.web.json'), ts.sys.readFile);
  const { fileNames, options } = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (file, ...args) => file === probe ? ts.createSourceFile(file, [
    '/** @param {string} opaque @param {`/api/transacoes?${string}`} route */',
    'async function readTransactionData(opaque, route) {',
    '  await cachedFetch(opaque);',
    "  await cachedFetch('/api/nao-registrada');",
    '  const { data } = await cachedFetch(route);',
    '  if (!data?.ok) return;',
    '  data.transactions;',
    '  data.campoInexistente.x;',
    '}',
  ].join('\n'), ts.ScriptTarget.ES2022, true) : getSourceFile(file, ...args);
  const program = ts.createProgram([...fileNames, probe], options, host);
  const source = program.getSourceFile(probe);
  assert.ok(source);
  const diagnostics = program.getSemanticDiagnostics(source);
  assert.deepEqual(diagnostics.map(({ code, start }) => [
    code, source.getLineAndCharacterOfPosition(start ?? 0).line + 1,
  ]), [[2345, 3], [2345, 4], [2339, 8]], ts.formatDiagnostics(diagnostics, host));
});
