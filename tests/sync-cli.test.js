'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs   = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const { baseParameters } = require('./_setup');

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

// ─── dry-run com daemon vivo nunca enfileira pedido ─────────────────────────
// `--dry-run` promete não escrever nem enviar nada. Com o daemon no ar, o
// dispatcher antigo enfileirava o trigger ignorando DRY_RUN, e o daemon fazia
// a sincronização ou o envio de verdade. Cada opção de força/importação precisa
// cair no main() em dry-run, não no trigger do daemon.
test('--dry-run com cada opção de força/importação e daemon vivo não enfileira trigger', () => {
  const options = [
    '--force',
    '--import-pluggy',
    '--import-account=abc123',
    '--force-actual-sync',
    '--force-openfinance-extract',
    '--force-morning-email',
    '--force-monthly-email',
    '--force-budget-email',
    '--force-daily-email',
    '--force-weekly-email',
    '--force-big4-email',
    '--force-monthly-spending',
    '--force-annual-review-email',
    '--monthly-email-of=2026-01',
  ];
  const cacheDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'actualplus-dry-run-'));
  const lockFile = path.join(cacheDir, 'daemon.lock');
  const triggerFile = path.join(cacheDir, 'trigger.json');
  fs.writeFileSync(lockFile, String(process.pid));
  try {
    for (const option of options) {
      const child = spawnSync(process.execPath, ['sync.js', '--dry-run', option], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 30_000,
        env: { ...process.env, ACTUALPLUS_CACHE_DIR: cacheDir },
      });
      assert.doesNotMatch(child.stdout, /STATUS:QUEUED/, `${option} não pode enfileirar pedido em dry-run`);
      assert.equal(fs.existsSync(triggerFile), false, `${option} não pode criar trigger.json em dry-run`);
    }
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

// ─── erro fatal em dry-run não envia nem grava o circuito ────────────────────
// _handleFatalError é o último caminho que ainda tocava em Pushover e no estado
// durante --dry-run: enviava o alerta de crash e gravava lastFatalErrorAlertAt.
// A falha vem de assertConfigured (config inválida), antes de qualquer rede;
// o Pushover é substituído por um stub para nenhum teste falar com o serviço.
test('erro fatal em dry-run não envia alerta nem grava o circuit breaker; fora dele envia', () => {
  const Database = require('better-sqlite3');
  const cacheDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'actualplus-fatal-'));
  const alertLog = path.join(cacheDir, 'alertas.log');
  const stub = path.join(cacheDir, 'notify-stub.js');
  fs.writeFileSync(stub, `
    'use strict';
    const fs = require('node:fs');
    const Module = require('node:module');
    const original = Module._load;
    Module._load = function (request, parent, isMain) {
      const loaded = original.apply(this, arguments);
      if (request === './integrations/notify.js' && parent && parent.filename.endsWith('sync.js')) {
        return { ...loaded, sendErrorAlert: async (title, body) => {
          fs.appendFileSync(process.env.AP_TEST_ALERT_LOG, JSON.stringify({ title, body }) + '\\n');
          return true;
        } };
      }
      return loaded;
    };
  `);
  /** @type {Record<string, any>} */
  const params = { ...baseParameters(), pushover: { user: 'u-teste', token: 't-teste' } };
  delete params.actual.serverUrl;
  fs.writeFileSync(path.join(cacheDir, 'parameters.json'), JSON.stringify(params));
  const lastAlert = () => {
    const db = new Database(path.join(cacheDir, 'actualplus.sqlite'), { readonly: true });
    try {
      const row = db.prepare("SELECT conteudo FROM documentos WHERE nome = 'state'").get();
      return row ? JSON.parse(row.conteudo).lastFatalErrorAlertAt ?? null : null;
    } finally { db.close(); }
  };
  const run = (args) => spawnSync(process.execPath, ['--require', stub, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, ACTUALPLUS_CACHE_DIR: cacheDir, AP_TEST_ALERT_LOG: alertLog },
  });
  try {
    const dry = run(['sync.js', '--dry-run']);
    assert.equal(dry.status, 1);
    assert.match(dry.stdout, /STATUS:FAIL:Error/);
    assert.match(dry.stderr, /Aviso de erro fatal omitido em dry-run/);
    assert.equal(fs.existsSync(alertLog), false, 'dry-run não pode chamar sendErrorAlert');
    assert.equal(lastAlert(), null, 'dry-run não pode gravar lastFatalErrorAlertAt');

    const real = run(['sync.js']);
    assert.equal(real.status, 1);
    assert.match(real.stdout, /STATUS:FAIL:Error/);
    assert.ok(lastAlert(), 'fora do dry-run grava o circuit breaker');
    const alerts = fs.readFileSync(alertLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(alerts.length, 1, 'fora do dry-run envia um alerta de erro fatal');
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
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
