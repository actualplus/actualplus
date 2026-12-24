'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { parseArgs, captureScreens, LOADING_CLASSES } = require('../tools/demo/servir.js');

const SCRIPT = path.join(__dirname, '..', 'tools', 'demo', 'servir.js');

/** Roda o servir.js com TMPDIR próprio e um cache "de verdade" que não pode ser tocado. */
function run(args, extraEnv = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-servir-'));
  const tmp = path.join(base, 'tmp');
  const real = path.join(base, 'cache-real');
  const out = path.join(base, 'saida');
  fs.mkdirSync(tmp);
  fs.mkdirSync(real);
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8', timeout: 120000,
    env: { ...process.env, TMPDIR: tmp, VERIFY_OUT: out, ACTUALPLUS_CACHE_DIR: real,
      AB_DATA_DIR: real, ...extraEnv },
  });
  const left = { tmp: fs.readdirSync(tmp), real: fs.readdirSync(real) };
  fs.rmSync(base, { recursive: true });
  return { ...result, left };
}

/** @param {string} stdout @param {string} rota */
function body(stdout, rota) {
  const lines = stdout.split('\n');
  return JSON.parse(lines[lines.indexOf(`ROTA ${rota}: HTTP 200`) + 1]);
}

test('argumentos: telas, rotas e o comando depois de --', () => {
  const args = parseArgs(['--vazio', '--tela=/plano', '--rota=/api/plano', '--', 'curl', '--vazio']);
  assert.equal(args.vazio, true);
  assert.deepEqual(args.telas, ['/plano']);
  assert.deepEqual(args.rotas, ['/api/plano']);
  assert.deepEqual(args.command, ['curl', '--vazio']);
});

test('argumento desconhecido falha em vez de ser ignorado', () => {
  assert.throws(() => parseArgs(['--vasio']), /desconhecido/);
  assert.throws(() => parseArgs(['--max=0']), /desconhecido/);
});

test('cenário cheio: a rota de cálculo real responde com os dados fictícios', () => {
  const { status, stdout, stderr, left } = run(['--rota=/api/plano']);
  assert.equal(status, 0, stderr);
  assert.ok(body(stdout, '/api/plano').allocation.incomeBasis > 0);
  assert.doesNotMatch(stdout + stderr, /contexto de orçamento indisponível/);
  assert.deepEqual(left, { tmp: [], real: [] });
});

test('cenário vazio: sobe sem lançamentos', () => {
  const { status, stdout, stderr, left } = run(['--vazio', '--rota=/api/plano']);
  assert.equal(status, 0, stderr);
  assert.equal(body(stdout, '/api/plano').allocation.expenses.total, 0);
  assert.deepEqual(left, { tmp: [], real: [] });
});

test('comando que falha: o código dele volta e nada sobra', () => {
  const probe = 'process.exit(process.env.VERIFY_URL && process.env.VERIFY_DB ? 7 : 1)';
  const { status, stderr, left } = run(['--vazio', '--', process.execPath, '-e', probe]);
  assert.equal(status, 7, stderr);
  assert.deepEqual(left, { tmp: [], real: [] });
});

test('rota inexistente faz o roteiro falhar', () => {
  const { status } = run(['--vazio', '--rota=/api/nao-existe']);
  assert.equal(status, 1);
});

test('rota com falha e comando que termina bem faz o roteiro falhar', () => {
  const { status, stderr, left } = run(
    ['--vazio', '--rota=/api/nao-existe', '--', process.execPath, '-e', 'process.exit(0)']);
  assert.equal(status, 1, stderr);
  assert.deepEqual(left, { tmp: [], real: [] });
});

/** Serve `html` em qualquer caminho e devolve quantas falhas a captura achou nele. */
async function failuresFor(html) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(req.url === '/favicon.ico' ? '' : html);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-tela-'));
  try {
    return await captureScreens(`http://127.0.0.1:${port}`, 'sessao=x', ['/x'], out);
  } finally {
    server.close();
    fs.rmSync(out, { recursive: true });
  }
}

const BROKEN = {
  'aviso de erro sem botão de tentar de novo':
    '<p id="e"></p><script>try { null.x; } catch { e.textContent = "Não foi possível ler"; }</script>',
  'falha engolida num card':
    '<h1>ok</h1><script>Promise.resolve().then(() => null.x).catch(() => {});</script>',
  'esqueleto que nunca sai': '<div class="skel" style="height:20px"></div>',
  'tradução ausente fora do texto opcional':
    '<script>function t() { throw new Error("Missing translation: a"); }'
    + 'try { t(); } catch {}</script>',
};

for (const [name, html] of Object.entries(BROKEN)) {
  test(`tela quebrada conta como falha: ${name}`, async () => {
    assert.ok(await failuresFor(html) > 0);
  });
}

test('tela sã: texto opcional ausente e integração desligada na demonstração não contam', async () => {
  const html = '<h1>ok</h1><script>'
    + 'function t() { throw new Error("Missing translation: a"); }'
    + 'function optional() { try { return t(); } catch { return ""; } }'
    + 'optional(); Promise.reject(new Error("demo_unavailable")).catch(() => {});</script>';
  assert.equal(await failuresFor(html), 0);
});

test('todo bloco de carregamento das telas usa uma classe que a captura reconhece', () => {
  const dir = path.join(__dirname, '..', 'web', 'partials');
  const known = new RegExp(`class="[^"]*\\b(${LOADING_CLASSES.join('|')})\\b`);
  for (const file of fs.readdirSync(dir)) {
    const html = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const match of html.matchAll(/id="[\w-]+-loading"/g)) {
      assert.match(html.slice(match.index, match.index + 300), known, `${file}: ${match[0]}`);
    }
  }
});

test('comando que apaga a pasta de saída: a limpeza termina', () => {
  const probe = "const fs = require('node:fs'); const { spawn } = require('node:child_process');"
    + "const bg = spawn('sleep', ['60'], { stdio: 'ignore' }); bg.unref();"
    + "console.log('BG=' + bg.pid);"
    + 'fs.rmSync(process.env.VERIFY_OUT, { recursive: true }); process.exit(7);';
  const { status, stdout, stderr, left } = run(['--vazio', '--', process.execPath, '-e', probe],
    { VERIFY_OUT: '' });
  assert.equal(status, 7, stderr);
  assert.deepEqual(left, { tmp: [], real: [] });
  const pid = Number(/BG=(\d+)/.exec(stdout)?.[1]);
  assert.ok(pid > 0);
  // SIGKILL é assíncrono: o processo pode levar um instante para sumir.
  spawnSync('sleep', ['1']);
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
});
