'use strict';
// Isola CACHE_DIR para um diretório temporário ANTES de carregar utils.js.
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const TMP  = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-orc-trigger-'));
process.env.ACTUALPLUS_CACHE_DIR = TMP;

require('./_setup');
const test   = require('node:test');
const assert = require('node:assert/strict');

const {
  TRIGGER_FILE, TRIGGER_DONE_FILE, VALID_TYPES,
  writeTrigger, readTrigger, markTriggerDone, clearTrigger, watchTrigger,
} = require('../daemon/trigger.js');

function _cleanup() {
  try { fs.unlinkSync(TRIGGER_FILE); } catch {}
  try { fs.unlinkSync(TRIGGER_DONE_FILE); } catch {}
}

test('TRIGGER_FILE aponta para o CACHE_DIR isolado', () => {
  assert.ok(TRIGGER_FILE.startsWith(TMP));
});

test('VALID_TYPES inclui todos os force-* CLI conhecidos', () => {
  for (const t of [
    'force-sync', 'import-pluggy', 'account-import', 'force-actual-sync',
    'force-morning-email', 'force-monthly-email', 'force-daily-email',
    'force-weekly-email', 'force-big4-email', 'monthly-email-of',
    'force-monthly-spending', 'force-annual-review-email',
  ]) assert.ok(VALID_TYPES.has(t), `tipo ausente: ${t}`);
});

test('account-import: writeTrigger preserva accountId nos args', () => {
  _cleanup();
  writeTrigger('account-import', { accountId: 'acc-123' });
  const r = readTrigger();
  assert.equal(r.type, 'account-import');
  assert.deepEqual(r.args, { accountId: 'acc-123' });
  _cleanup();
});

test('writeTrigger → readTrigger round-trip', () => {
  _cleanup();
  writeTrigger('force-monthly-email');
  const r = readTrigger();
  assert.equal(r.type, 'force-monthly-email');
  assert.deepEqual(r.args, {});
  assert.ok(r.requestedAt);
  assert.equal(r.requestedBy, process.pid);
  _cleanup();
});

test('writeTrigger preserva args', () => {
  _cleanup();
  writeTrigger('monthly-email-of', { year: 2026, month: 4 });
  const r = readTrigger();
  assert.deepEqual(r.args, { year: 2026, month: 4 });
  _cleanup();
});

test('writeTrigger lança erro para tipo inválido', () => {
  assert.throws(() => writeTrigger('invalid-type'), /Trigger type inválido/);
});

test('readTrigger: arquivo ausente → null', () => {
  _cleanup();
  assert.equal(readTrigger(), null);
});

test('readTrigger: JSON malformado → null (sem crash)', () => {
  _cleanup();
  fs.writeFileSync(TRIGGER_FILE, 'not json');
  assert.equal(readTrigger(), null);
  _cleanup();
});

test('readTrigger: type inválido → null', () => {
  _cleanup();
  fs.writeFileSync(TRIGGER_FILE, JSON.stringify({ type: 'unknown-type' }));
  assert.equal(readTrigger(), null);
  _cleanup();
});

test('markTriggerDone: move trigger.json → trigger-done.json com result', () => {
  _cleanup();
  writeTrigger('force-sync');
  const t = readTrigger();
  markTriggerDone(t.id, { status: 'ok', durationMs: 1234 });
  assert.equal(fs.existsSync(TRIGGER_FILE), false);
  assert.equal(fs.existsSync(TRIGGER_DONE_FILE), true);
  const done = JSON.parse(fs.readFileSync(TRIGGER_DONE_FILE, 'utf-8'));
  assert.equal(done.type, 'force-sync');
  assert.equal(done.id, t.id);
  assert.equal(done.result.status, 'ok');
  assert.equal(done.result.durationMs, 1234);
  assert.ok(done.completedAt);
  _cleanup();
});

test('markTriggerDone: trigger ausente → no-op', () => {
  _cleanup();
  // Não lança erro.
  markTriggerDone('qualquer-id', { status: 'ok', durationMs: 0 });
  assert.equal(fs.existsSync(TRIGGER_DONE_FILE), false);
});

test('clearTrigger: remove trigger pendente sem processar', () => {
  _cleanup();
  writeTrigger('force-sync');
  assert.equal(fs.existsSync(TRIGGER_FILE), true);
  clearTrigger();
  assert.equal(fs.existsSync(TRIGGER_FILE), false);
  // Idempotente — chamar de novo não lança.
  clearTrigger();
});

test('watchTrigger: dispara callback quando trigger é escrito', async () => {
  _cleanup();
  let fired = 0;
  const stop = watchTrigger(() => { fired++; });
  // No macOS o fs.watch (FSEvents) começa a observar de forma assíncrona: a
  // escrita feita antes disso se perde, e sob carga a janela passa de 80 ms.
  // Reescreve o trigger até o primeiro disparo, com teto para a falha ter mensagem.
  const deadline = Date.now() + 5000;
  while (fired === 0 && Date.now() < deadline) {
    writeTrigger('force-sync');
    await new Promise(r => setTimeout(r, 100));
  }
  stop();
  assert.ok(fired >= 1, `callback não disparou (fired=${fired})`);
  _cleanup();
});
