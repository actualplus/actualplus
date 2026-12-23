'use strict';
// Isola CACHE_DIR para um diretório temporário ANTES de carregar utils.js.
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const TMP  = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-orc-trigger-race-'));
process.env.ACTUALPLUS_CACHE_DIR = TMP;

require('./_setup');
const test   = require('node:test');
const assert = require('node:assert/strict');

const {
  TRIGGER_FILE, TRIGGER_DONE_FILE,
  writeTrigger, readTrigger, markTriggerDone,
} = require('../daemon/trigger.js');

function _cleanup() {
  try { fs.unlinkSync(TRIGGER_FILE); } catch {}
  try { fs.unlinkSync(TRIGGER_DONE_FILE); } catch {}
}

test('writeTrigger embeds id; readTrigger returns 16-char hex id', () => {
  _cleanup();
  writeTrigger('force-daily-email');
  const r = readTrigger();
  assert.ok(r, 'readTrigger retornou null');
  assert.equal(typeof r.id, 'string', 'id deve ser string');
  assert.equal(r.id.length, 16, `id deve ter 16 chars hex, got ${r.id.length}: ${r.id}`);
  assert.match(r.id, /^[0-9a-f]{16}$/, `id deve ser hex: ${r.id}`);
  _cleanup();
});

test('ids consecutivos são diferentes', () => {
  _cleanup();
  writeTrigger('force-daily-email');
  const a = readTrigger();
  writeTrigger('force-weekly-email');
  const b = readTrigger();
  assert.notEqual(a.id, b.id, 'ids devem diferir entre escritas');
  _cleanup();
});

test('markTriggerDone: id matching → unlink + escreve trigger-done.json', () => {
  _cleanup();
  writeTrigger('force-sync');
  const t = readTrigger();
  markTriggerDone(t.id, { status: 'ok', durationMs: 1234 });
  assert.equal(fs.existsSync(TRIGGER_FILE), false, 'trigger.json deveria ter sido removido');
  assert.equal(fs.existsSync(TRIGGER_DONE_FILE), true, 'trigger-done.json deveria existir');
  const done = JSON.parse(fs.readFileSync(TRIGGER_DONE_FILE, 'utf-8'));
  assert.equal(done.id, t.id, 'trigger-done deve preservar id');
  assert.equal(done.result.status, 'ok');
  assert.equal(done.result.durationMs, 1234);
  _cleanup();
});

test('markTriggerDone: id MISMATCHED → NÃO unlink (proteção contra clobber race)', () => {
  _cleanup();
  // Cenário: daemon lê trigger A, começa a processar; CLI B sobrescreve trigger.json
  // com um novo trigger. Quando o daemon termina e chama markTriggerDone com id de A,
  // não deve destruir o slot de B.
  writeTrigger('force-daily-email');
  const a = readTrigger();
  assert.ok(a && a.id, 'precondição: A deve ter id');

  // B chega e sobrescreve o slot com novo id.
  const bId = 'b'.repeat(16);
  fs.writeFileSync(TRIGGER_FILE, JSON.stringify({
    type: 'force-weekly-email',
    args: {},
    id: bId,
    requestedAt: new Date().toISOString(),
    requestedBy: 99999,
  }));

  // Daemon termina A e tenta marcar como done. Como o id não bate, deve preservar B.
  markTriggerDone(a.id, { status: 'ok', durationMs: 500 });

  // trigger.json DEVE continuar existindo — é o slot de B.
  assert.equal(fs.existsSync(TRIGGER_FILE), true, 'trigger.json NÃO deveria ter sido removido (proteção contra race)');
  // trigger-done.json NÃO deveria ter sido escrito — o done é de A, não de B.
  assert.equal(fs.existsSync(TRIGGER_DONE_FILE), false, 'trigger-done.json NÃO deveria existir (id mismatch)');

  // E readTrigger() agora retorna o trigger de B intacto.
  const after = readTrigger();
  assert.ok(after, 'readTrigger deveria retornar B');
  assert.equal(after.id, bId, 'id retornado deve ser o de B');
  assert.equal(after.type, 'force-weekly-email', 'type deve ser o de B');
  _cleanup();
});

test('markTriggerDone: processedId undefined → no-op seguro (não unlink)', () => {
  _cleanup();
  writeTrigger('force-sync');
  markTriggerDone(undefined, { status: 'ok', durationMs: 0 });
  // Sem id, a comparação original.id !== undefined sempre será true → não unlink.
  assert.equal(fs.existsSync(TRIGGER_FILE), true, 'trigger.json deveria continuar existindo');
  assert.equal(fs.existsSync(TRIGGER_DONE_FILE), false, 'trigger-done.json NÃO deveria existir');
  _cleanup();
});

test('markTriggerDone: processedId vazio → no-op seguro (não unlink)', () => {
  _cleanup();
  writeTrigger('force-sync');
  markTriggerDone('', { status: 'ok', durationMs: 0 });
  assert.equal(fs.existsSync(TRIGGER_FILE), true, 'trigger.json deveria continuar existindo');
  assert.equal(fs.existsSync(TRIGGER_DONE_FILE), false, 'trigger-done.json NÃO deveria existir');
  _cleanup();
});

test('markTriggerDone: trigger.json corrompido → não unlink, não crasha', () => {
  _cleanup();
  fs.writeFileSync(TRIGGER_FILE, '{ not valid json ::: ');
  // Não deve lançar.
  assert.doesNotThrow(() => markTriggerDone('qualquer-id', { status: 'ok', durationMs: 0 }));
  // Sem ter como comparar id (corrompido), default é não unlink.
  assert.equal(fs.existsSync(TRIGGER_FILE), true, 'trigger.json corrompido NÃO deveria ser removido');
  assert.equal(fs.existsSync(TRIGGER_DONE_FILE), false, 'trigger-done.json NÃO deveria existir');
  _cleanup();
});

test('markTriggerDone: trigger ausente → no-op silencioso', () => {
  _cleanup();
  // Não lança.
  assert.doesNotThrow(() => markTriggerDone('any-id', { status: 'ok', durationMs: 0 }));
  assert.equal(fs.existsSync(TRIGGER_DONE_FILE), false);
});
