#!/usr/bin/env node
'use strict';
// @ts-check
// =============================================================
//  SUPERVISOR DA IMAGEM COMPLETA — Actual Budget + Actual+
// =============================================================
//
// Sobe o Actual Budget embutido, espera o health dele e só então sobe o
// Actual+. SIGTERM/SIGINT desligam o Actual+ primeiro (o SDK fecha o orçamento
// com o servidor ainda de pé). Se um dos dois cair, o outro é encerrado e o
// processo sai com erro: quem reinicia o conjunto é o Docker.
//
// Cada filho tem o próprio grupo de processos: os descendentes (os triggers do
// daemon herdam o stdout) recebem SIGKILL junto, sem segurar a saída.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

/** @typedef {{command: string, args: string[], cwd?: string, env?: NodeJS.ProcessEnv}} Command */
/** @typedef {{write: (chunk: string) => unknown}} Sink */

/** @param {number} ms */
const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms); });

/** Prazo para a saída de um filho que já saiu terminar de chegar. */
const DRAIN_MS = 500;

/** Espera `promise` por no máximo `ms`. @param {Promise<unknown>} promise @param {number} ms */
async function within(promise, ms) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  await Promise.race([promise, new Promise(resolve => { timer = setTimeout(resolve, ms); })]);
  clearTimeout(timer);
}

/** Sinal ao grupo inteiro do filho. @param {number | undefined} pid @param {NodeJS.Signals} signal */
function signalGroup(pid, signal) {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch (error) {
    // Grupo vazio (ESRCH; no macOS, EPERM quando só restam zumbis).
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code !== 'ESRCH' && code !== 'EPERM') throw error;
  }
}

/**
 * Sobe um filho com cada linha da saída prefixada. `exited` resolve na saída do
 * próprio filho, com o código (1 quando morto por sinal ou quando nem chegou a
 * subir); `done`, depois de drenar a saída e matar o que sobrou do grupo.
 * @param {string} name @param {Command} spec @param {Sink} stdout @param {Sink} stderr
 */
function launch(name, spec, stdout, stderr) {
  const child = spawn(spec.command, spec.args, {
    cwd: spec.cwd, env: spec.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
  });
  for (const [input, sink] of /** @type {const} */ ([[child.stdout, stdout], [child.stderr, stderr]])) {
    readline.createInterface({ input }).on('line', line => sink.write(`[${name}] ${line}\n`));
  }
  let running = true;
  const drained = new Promise(resolve => { child.on('close', resolve); });
  /** @type {Promise<number>} */
  const exited = new Promise(resolve => {
    child.on('error', error => {
      stderr.write(`[${name}] erro no processo: ${error.message}\n`);
      if (!child.pid) resolve(1); // nem subiu: não haverá `exit`
    });
    child.on('exit', code => resolve(code ?? 1));
  });
  const done = exited.then(async code => {
    running = false;
    signalGroup(child.pid, 'SIGTERM');
    await within(drained, DRAIN_MS);
    signalGroup(child.pid, 'SIGKILL');
    child.stdout.destroy();
    child.stderr.destroy();
    return code;
  });
  /** SIGTERM no filho e, passado o prazo, SIGKILL no grupo. @param {number} graceMs */
  const stop = async graceMs => {
    let timer;
    if (running) {
      child.kill('SIGTERM');
      timer = setTimeout(() => signalGroup(child.pid, 'SIGKILL'), graceMs);
    }
    await done;
    clearTimeout(timer);
  };
  return { name, exited, stop };
}

/** @param {string} url */
async function healthy(url) {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false; // ainda subindo: a espera tem prazo próprio
  }
}

/** @param {string} url @param {number} timeoutMs @param {() => boolean} giveUp */
async function waitForHealth(url, timeoutMs, giveUp) {
  const deadline = Date.now() + timeoutMs;
  while (!giveUp() && Date.now() < deadline) {
    if (await healthy(url)) return true;
    await sleep(250);
  }
  return false;
}

/**
 * Os prazos de desligamento, com o dreno de cada filho, somam 9 s: menos que os
 * 10 s do `docker stop`.
 *
 * @param {{server: Command, app: Command, healthUrl: string, lockFile: string,
 *   stdout: Sink, stderr: Sink, signals: import('node:events').EventEmitter, healthTimeoutMs?: number,
 *   appGraceMs?: number, serverGraceMs?: number}} options
 * @returns {Promise<number>} código de saída do container
 */
async function supervise({
  server, app, healthUrl, lockFile, stdout, stderr, signals,
  healthTimeoutMs = 90_000, appGraceMs = 6000, serverGraceMs = 2000,
}) {
  let signalled = false;
  /** @type {(value: null) => void} */
  let onStop = () => {};
  const stopRequested = new Promise(resolve => { onStop = resolve; });
  for (const signal of ['SIGTERM', 'SIGINT']) {
    signals.on(signal, () => { signalled = true; onStop(null); });
  }

  /** @type {{name: string, code: number} | null} */
  let fallen = null;
  /** @type {ReturnType<typeof launch>[]} */
  const children = [];
  const start = (/** @type {string} */ name, /** @type {Command} */ spec) => {
    const child = launch(name, spec, stdout, stderr);
    children.unshift(child);
    child.exited.then(code => { fallen ??= { name, code }; onStop(null); });
  };

  start('actual', server);
  const ready = await waitForHealth(healthUrl, healthTimeoutMs, () => signalled || fallen !== null);
  if (ready && !signalled && !fallen) {
    // Só há este container no volume: um lock aqui é resto de queda, e o PID
    // dele pode coincidir com o de uma thread viva (ver lib/locks.js).
    fs.rmSync(lockFile, { force: true });
    start('actualplus', app);
    await stopRequested;
  }

  // Lido antes de parar os filhos: o que cair daqui em diante é o desligamento.
  const cause = /** @type {{name: string, code: number} | null} */ (fallen);
  const expected = signalled;
  if (!expected) {
    stderr.write(cause
      ? `[supervisor] ${cause.name} encerrou (código ${cause.code}); desligando o container.\n`
      : `[supervisor] o Actual Budget não respondeu em ${healthUrl}; desligando o container.\n`);
  }
  for (const child of children) {
    await child.stop(child.name === 'actual' ? serverGraceMs : appGraceMs);
  }
  if (expected) return 0;
  return cause?.code || 1;
}

/** Comandos e ambiente dentro da imagem completa. @param {string[]} argv */
function imageOptions(argv) {
  return {
    server: {
      command: process.execPath, args: ['app.js'], cwd: '/opt/actual-server',
      env: { ...process.env, ACTUAL_DATA_DIR: '/data/actual', ACTUAL_PORT: '5006' },
    },
    app: {
      command: process.execPath,
      args: [path.join(__dirname, '..', 'sync.js'), ...argv],
    },
    healthUrl: 'http://127.0.0.1:5006/health',
    // Mesmo diretório e nome de lib/locks.js, sem carregar a config aqui.
    lockFile: path.join(
      process.env.ACTUALPLUS_CACHE_DIR || path.join(os.homedir(), '.cache', 'actualplus'),
      'daemon.lock'),
  };
}

if (require.main === module) {
  // No volume já existente ou num bind mount os subdiretórios podem faltar.
  for (const dir of ['/data/actual', '/data/actualplus/openfinance']) {
    fs.mkdirSync(dir, { recursive: true });
  }
  supervise({
    ...imageOptions(process.argv.slice(2)),
    stdout: process.stdout, stderr: process.stderr, signals: process,
  }).then(code => { process.exitCode = code; }, error => {
    process.stderr.write(`[supervisor] ${error?.stack || error}\n`);
    process.exit(1);
  });
}

module.exports = { supervise, imageOptions };
