'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs   = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

// ─── C1: --force-monthly-spending enfileira trigger com daemon vivo ─────────
// _anyForceFlag() omitia FORCE_MONTHLY_SPENDING: com o daemon vivo, o comando
// caía em main() e rodava o relatório inline — dois processos escrevendo no
// dataDir do Actual ao mesmo tempo, exatamente o que o desenho de triggers
// existe para evitar. O branch em _writeTriggerForCurrentFlags (e o lado
// daemon, genérico) já existiam — só a CLI estava cega.
//
// Repro sem rede: daemon.lock com PID vivo (este processo) + smtpHost vazio.
// No bug, main() → runMonthlySpendingReport() → exit 1 "email não configurado".
test('--force-monthly-spending enfileira trigger com daemon vivo (não roda inline)', () => {
  const cacheDir    = process.env.ACTUALPLUS_CACHE_DIR;
  const lockFile    = path.join(cacheDir, 'daemon.lock');
  const triggerFile = path.join(cacheDir, 'trigger.json');
  fs.writeFileSync(lockFile, String(process.pid));
  try {
    const child = spawnSync(process.execPath, ['sync.js', '--force-monthly-spending'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(child.status, 0, child.stderr);
    assert.match(child.stdout, /STATUS:QUEUED:force-monthly-spending/);
    const trigger = JSON.parse(fs.readFileSync(triggerFile, 'utf8'));
    assert.equal(trigger.type, 'force-monthly-spending');
  } finally {
    for (const f of [lockFile, triggerFile]) {
      try { fs.unlinkSync(f); } catch {}
    }
  }
});

// ─── C3: --hash-password sai sem rodar sync ─────────────────────────────────
// rl.question é callback assíncrono: sem o `return` no fim do bloco, a
// avaliação do módulo seguia até o dispatcher e main() rodava o sync inteiro
// (bank sync, LLM, e-mails, fingerprint) concorrendo com o prompt — e com o
// SDK do daemon, se vivo. main() loga "Iniciando sync" no stderr antes do
// primeiro await, então a ausência da linha é a prova de que o sync não
// começou.
test('--hash-password gera o hash sem iniciar sync', async () => {
  const child = spawnSync(process.execPath, ['sync.js', '--hash-password'], {
    cwd: ROOT,
    encoding: 'utf8',
    input: 'senha-de-teste-123\nsenha-de-teste-123\n',
    timeout: 30_000,
  });
  assert.equal(child.status, 0, child.stderr);
  assert.doesNotMatch(child.stderr, /Iniciando sync/,
    'main() não pode rodar em paralelo com o prompt');
  assert.equal(child.stdout.includes('senha-de-teste-123'), false, 'a senha não ecoa');
  const match = child.stdout.match(/FRONTEND_PASSWORD_HASH='(\S+)'/);
  assert.ok(match, "hash no formato FRONTEND_PASSWORD_HASH='...' (aspas por causa do $)");
  const { verifyPassword } = require('../daemon/session.js');
  assert.ok(await verifyPassword('senha-de-teste-123', match[1]),
    'hash valida contra a senha digitada');
});

test('--hash-password recusa senha curta e confirmação diferente', () => {
  /** @type {[string, RegExp][]} */
  const casos = [
    ['curta\n', /pelo menos 10 caracteres/],
    ['senha-longa-1\nsenha-longa-2\n', /não conferem/],
  ];
  for (const [input, motivo] of casos) {
    const child = spawnSync(process.execPath, ['sync.js', '--hash-password'], {
      cwd: ROOT, encoding: 'utf8', input, timeout: 30_000,
    });
    assert.equal(child.status, 1);
    assert.match(child.stderr, motivo);
    assert.doesNotMatch(child.stdout, /FRONTEND_PASSWORD_HASH/);
  }
});
