// @ts-check
'use strict';
// O supervisor da imagem completa, com processos de verdade no lugar do Actual
// Budget e do Actual+: ordem de subida, prefixo dos logs, sinais e queda.
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { DAEMON_LOCK_FILE } = require('../lib/locks.js');
const { supervise, imageOptions } = require('../scripts/docker-supervisor.js');

const SUPERVISOR = require.resolve('../scripts/docker-supervisor.js');
const NO_LOCK = path.join(os.tmpdir(), `sem-lock-${process.pid}`, 'daemon.lock');

/** @returns {Promise<number>} */
function freePort() {
  return new Promise(resolve => {
    const server = http.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
      server.close(() => resolve(port));
    });
  });
}

/** @param {string} code */
const node = code => ({ command: process.execPath, args: ['-e', code] });

/** Servidor falso: responde o health depois de `delayMs`. */
const fakeServer = (port, delayMs = 0, onTerm = 'process.exit(0)') => node(`
  process.on('SIGTERM', () => { console.log('server term'); ${onTerm}; });
  setInterval(() => {}, 1000);
  setTimeout(() => require('node:http').createServer((_, res) => res.end('ok'))
    .listen(${port}, '127.0.0.1', () => console.log('server up')), ${delayMs});
`);

const fakeApp = (onTerm = 'process.exit(0)') => node(`
  process.on('SIGTERM', () => { console.log('app term'); ${onTerm}; });
  console.log('app up');
  console.error('app err');
  setInterval(() => {}, 1000);
`);

/** Roda o supervisor e acumula o que ele escreve. */
function start(options) {
  const signals = new EventEmitter();
  let output = '';
  const sink = { write: chunk => { output += chunk; return true; } };
  const done = supervise({ stdout: sink, stderr: sink, signals, lockFile: NO_LOCK, ...options });
  /** @param {string} text */
  const waitFor = async text => {
    for (let i = 0; i < 200 && !output.includes(text); i++) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.ok(output.includes(text), `não apareceu "${text}" em:\n${output}`);
  };
  return { signals, done, waitFor, output: () => output };
}

/** @param {number} port */
const health = port => `http://127.0.0.1:${port}/health`;

test('o Actual+ só sobe depois do health e os logs saem com prefixo', async () => {
  const port = await freePort();
  const run = start({ server: fakeServer(port, 300), app: fakeApp(), healthUrl: health(port) });
  await run.waitFor('[actualplus] app err');
  const output = run.output();
  assert.ok(output.indexOf('[actual] server up') >= 0, output);
  assert.ok(output.indexOf('[actual] server up') < output.indexOf('[actualplus] app up'), output);
  run.signals.emit('SIGTERM');
  assert.equal(await run.done, 0);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  test(`${signal} desliga os dois, o Actual+ primeiro, com código 0`, async () => {
    const port = await freePort();
    const run = start({ server: fakeServer(port), app: fakeApp(), healthUrl: health(port) });
    await run.waitFor('app up');
    run.signals.emit(signal);
    assert.equal(await run.done, 0);
    const output = run.output();
    assert.ok(output.includes('[actualplus] app term'), output);
    assert.ok(output.indexOf('app term') < output.indexOf('server term'), output);
  });
}

test('filho que ignora o SIGTERM é morto dentro do prazo', async () => {
  const port = await freePort();
  const run = start({
    server: fakeServer(port, 0, ''), app: fakeApp(''), healthUrl: health(port),
    appGraceMs: 200, serverGraceMs: 200,
  });
  await run.waitFor('app up');
  const began = Date.now();
  run.signals.emit('SIGTERM');
  assert.equal(await run.done, 0);
  assert.ok(Date.now() - began < 3000);
});

test('queda do Actual+ encerra o Actual Budget e o container', async () => {
  const port = await freePort();
  const run = start({
    server: fakeServer(port), app: node('setTimeout(() => process.exit(0), 100)'),
    healthUrl: health(port),
  });
  assert.equal(await run.done, 1);
  assert.match(run.output(), /server term/);
});

test('queda do Actual Budget encerra o Actual+ e repassa o código', async () => {
  const port = await freePort();
  const server = node(`
    require('node:http').createServer((_, res) => res.end('ok')).listen(${port}, '127.0.0.1');
    setTimeout(() => process.exit(7), 600);
  `);
  const run = start({ server, app: fakeApp(), healthUrl: health(port) });
  await run.waitFor('app up');
  assert.equal(await run.done, 7);
  assert.match(run.output(), /app term/);
});

test('health que nunca responde não sobe o Actual+', async () => {
  const port = await freePort();
  const run = start({
    server: node('setInterval(() => {}, 1000)'), app: fakeApp(), healthUrl: health(port),
    healthTimeoutMs: 300,
  });
  assert.equal(await run.done, 1);
  assert.doesNotMatch(run.output(), /app up/);
});

test('sinal durante a espera do health desliga sem subir o Actual+', async () => {
  const port = await freePort();
  const run = start({ server: fakeServer(port, 60_000), app: fakeApp(), healthUrl: health(port) });
  setTimeout(() => run.signals.emit('SIGTERM'), 300);
  assert.equal(await run.done, 0);
  assert.doesNotMatch(run.output(), /app up/);
});

test('comando que não existe falha o container', async () => {
  const port = await freePort();
  const run = start({
    server: { command: '/nao/existe', args: [] }, app: fakeApp(), healthUrl: health(port),
  });
  assert.equal(await run.done, 1);
  assert.match(run.output(), /nao\/existe/);
});

/** App falso com um neto que herda o stdout e ignora o SIGTERM. */
const appWithGrandchild = (onTerm = 'process.exit(0)') => node(`
  const grandchild = require('node:child_process').spawn(process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); console.log('neto up'); setTimeout(() => {}, 20000)"],
    { stdio: 'inherit' });
  process.on('SIGTERM', () => { ${onTerm}; });
  console.log('pids ' + process.pid + ' ' + grandchild.pid);
  setInterval(() => {}, 1000);
`);

/** @param {number} pid */
function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** Sobe o par com neto e devolve os PIDs; mata o que sobrar no fim do teste. */
async function startWithGrandchild(t, onTerm) {
  const port = await freePort();
  const run = start({
    server: fakeServer(port), app: appWithGrandchild(onTerm), healthUrl: health(port),
    appGraceMs: 300, serverGraceMs: 300,
  });
  await run.waitFor('neto up');
  const [, app, grandchild] = run.output().match(/pids (\d+) (\d+)/).map(Number);
  t.after(() => { for (const pid of [app, grandchild]) if (alive(pid)) process.kill(pid, 'SIGKILL'); });
  return { run, app, grandchild };
}

/** @param {number} pid */
async function assertGone(pid) {
  for (let i = 0; i < 100 && alive(pid); i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(alive(pid), false, `processo ${pid} sobrou`);
}

test('app morto por SIGKILL é notado mesmo com um neto segurando o stdout', async t => {
  const { run, app, grandchild } = await startWithGrandchild(t);
  const began = Date.now();
  process.kill(app, 'SIGKILL');
  assert.equal(await run.done, 1);
  assert.ok(Date.now() - began < 3000, `levou ${Date.now() - began} ms`);
  assert.match(run.output(), /actualplus encerrou/);
  await assertGone(grandchild);
});

for (const [caso, onTerm] of [['sai no sinal', 'process.exit(0)'], ['ignora o sinal', '']]) {
  test(`SIGTERM com neto vivo e filho que ${caso} não deixa processo`, async t => {
    const { run, app, grandchild } = await startWithGrandchild(t, onTerm);
    const began = Date.now();
    run.signals.emit('SIGTERM');
    assert.equal(await run.done, 0);
    assert.ok(Date.now() - began < 3000, `levou ${Date.now() - began} ms`);
    await assertGone(app);
    await assertGone(grandchild);
  });
}

test('servidor que cai durante a espera do health sai com o código dele e a mensagem', async () => {
  const port = await freePort();
  const script = `
    const { supervise } = require(${JSON.stringify(SUPERVISOR)});
    const node = code => ({ command: process.execPath, args: ['-e', code] });
    supervise({
      server: node('setTimeout(() => process.exit(3), 300)'), app: node(''),
      healthUrl: '${health(port)}', lockFile: ${JSON.stringify(NO_LOCK)},
      stdout: process.stdout, stderr: process.stderr, signals: process,
    }).then(code => { process.exitCode = code; });
  `;
  const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(result.status, 3, result.stderr);
  assert.match(result.stderr, /\[supervisor\] actual encerrou \(código 3\)/);
});

test('o lock que sobrou é apagado antes de o Actual+ subir, e só ele', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supervisor-lock-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const lockFile = path.join(dir, 'daemon.lock');
  fs.writeFileSync(lockFile, '42');
  fs.writeFileSync(path.join(dir, 'sync.lock'), '42');
  const port = await freePort();
  const app = node(`
    console.log('arquivos ' + require('node:fs').readdirSync(${JSON.stringify(dir)}).join(','));
    setInterval(() => {}, 1000);
  `);
  const run = start({ server: fakeServer(port), app, healthUrl: health(port), lockFile });
  await run.waitFor('arquivos ');
  run.signals.emit('SIGTERM');
  await run.done;
  assert.match(run.output(), /arquivos sync\.lock\n/);
});

test('o lock apagado na imagem é o mesmo que o daemon grava', () => {
  assert.equal(imageOptions([]).lockFile, DAEMON_LOCK_FILE);
});
