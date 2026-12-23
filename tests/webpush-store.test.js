'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const fs       = require('fs');
const crypto   = require('crypto');
const { forget, tamper } = require('./_documentos');
const { getDb } = require('../lib/db.js');

const {
  SUBSCRIPTIONS_FILE,
  loadSubscriptions, saveSubscriptions, normalizeSubscription,
  addSubscription, removeSubscription, hasSubscription, clearSubscriptions,
} = require('../integrations/webpush/store.js');

/** Subscription plausível: chaves com os tamanhos que o browser produz. */
function fakeSub(endpoint = 'https://web.push.apple.com/aaa') {
  return {
    endpoint,
    keys: {
      p256dh: crypto.createECDH('prime256v1').generateKeys().toString('base64url'),
      auth:   crypto.randomBytes(16).toString('base64url'),
    },
  };
}

function reset() {
  fs.rmSync(SUBSCRIPTIONS_FILE, { force: true });
  forget('push-subscriptions');
}

// ─── PERSISTÊNCIA ────────────────────────────────────────────────────────────

test('arquivo ausente devolve lista vazia', () => {
  reset();
  assert.deepEqual(loadSubscriptions(), []);
});

test('arquivo corrompido devolve lista vazia em vez de derrubar o tick', () => {
  // Push é acessório: JSON quebrado não pode custar o sync.
  reset();
  fs.writeFileSync(SUBSCRIPTIONS_FILE, '{isso não é json');
  assert.deepEqual(loadSubscriptions(), []);
});

test('JSON válido mas do tipo errado devolve lista vazia', () => {
  reset();
  tamper('push-subscriptions', '{"endpoint":"https://x"}');
  assert.deepEqual(loadSubscriptions(), []);
});

test('entradas sem endpoint são descartadas na leitura', () => {
  reset();
  tamper('push-subscriptions', JSON.stringify([{ keys: {} }, fakeSub()]));
  assert.equal(loadSubscriptions().length, 1);
});

test('o banco é gravado com modo 0600', () => {
  reset();
  saveSubscriptions([normalizeSubscription(fakeSub())]);
  assert.equal(fs.statSync(getDb().name).mode & 0o777, 0o600);
});

// ─── VALIDAÇÃO ───────────────────────────────────────────────────────────────

test('normalizeSubscription: aceita uma subscription bem formada', () => {
  const normalized = normalizeSubscription(fakeSub());
  assert.equal(normalized.endpoint, 'https://web.push.apple.com/aaa');
  assert.equal(typeof normalized.createdAt, 'number');
});

test('normalizeSubscription: recusa endpoint não-https', () => {
  assert.equal(normalizeSubscription({ ...fakeSub('http://web.push.apple.com/a') }), null);
});

test('normalizeSubscription: recusa endpoint que nem é URL', () => {
  assert.equal(normalizeSubscription({ ...fakeSub(), endpoint: 'não é url' }), null);
});

test('normalizeSubscription: recusa corpo vazio ou sem chaves', () => {
  assert.equal(normalizeSubscription(null), null);
  assert.equal(normalizeSubscription({}), null);
  assert.equal(normalizeSubscription({ endpoint: 'https://x.com/a' }), null);
});

test('normalizeSubscription: recusa p256dh de tamanho errado', () => {
  // Erro de tamanho aqui só apareceria muito depois, na cifra, dentro de um tick.
  const sub = fakeSub();
  sub.keys.p256dh = crypto.randomBytes(32).toString('base64url');
  assert.equal(normalizeSubscription(sub), null);
});

test('normalizeSubscription: recusa auth de tamanho errado', () => {
  const sub = fakeSub();
  sub.keys.auth = crypto.randomBytes(8).toString('base64url');
  assert.equal(normalizeSubscription(sub), null);
});

// ─── CRUD ────────────────────────────────────────────────────────────────────

test('addSubscription grava e hasSubscription confirma', () => {
  reset();
  addSubscription(normalizeSubscription(fakeSub()));
  assert.ok(hasSubscription('https://web.push.apple.com/aaa'));
  assert.equal(loadSubscriptions().length, 1);
});

test('reinscrever o mesmo aparelho substitui em vez de duplicar', () => {
  // Sem isto, cada abertura do app somaria uma cópia e o aparelho receberia
  // N notificações iguais por sync.
  reset();
  const first = normalizeSubscription(fakeSub());
  addSubscription(first);
  const second = normalizeSubscription(fakeSub());
  addSubscription(second);

  const stored = loadSubscriptions();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].keys.p256dh, second.keys.p256dh);
});

test('aparelhos diferentes coexistem', () => {
  reset();
  addSubscription(normalizeSubscription(fakeSub('https://web.push.apple.com/iphone')));
  addSubscription(normalizeSubscription(fakeSub('https://fcm.googleapis.com/fcm/send/android')));
  assert.equal(loadSubscriptions().length, 2);
});

test('removeSubscription apaga só o endpoint pedido', () => {
  reset();
  addSubscription(normalizeSubscription(fakeSub('https://web.push.apple.com/iphone')));
  addSubscription(normalizeSubscription(fakeSub('https://fcm.googleapis.com/fcm/send/android')));

  assert.equal(removeSubscription('https://web.push.apple.com/iphone'), true);
  const stored = loadSubscriptions();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].endpoint, 'https://fcm.googleapis.com/fcm/send/android');
});

test('removeSubscription de endpoint ausente devolve false e não mexe no arquivo', () => {
  reset();
  addSubscription(normalizeSubscription(fakeSub()));
  assert.equal(removeSubscription('https://web.push.apple.com/inexistente'), false);
  assert.equal(loadSubscriptions().length, 1);
});

test('clearSubscriptions apaga todas e devolve quantas eram', () => {
  reset();
  addSubscription({ ...fakeSub('https://web.push.apple.com/a'), createdAt: Date.now() });
  addSubscription({ ...fakeSub('https://web.push.apple.com/b'), createdAt: Date.now() });
  assert.equal(clearSubscriptions(), 2);
  assert.deepEqual(loadSubscriptions(), []);
  assert.equal(clearSubscriptions(), 0);
});

// ─── DESTINOS ────────────────────────────────────────────────────────────────

test('normalizeSubscription: aceita os push services suportados', () => {
  for (const endpoint of [
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/abc',
    'https://wns2-bl2p.notify.windows.com/w/?token=abc',
  ]) {
    assert.equal(normalizeSubscription(fakeSub(endpoint))?.endpoint, endpoint);
  }
});

test('normalizeSubscription: recusa destino fora da lista, mesmo em https', () => {
  for (const endpoint of [
    'https://intranet.exemplo.com/a',
    'https://127.0.0.1/a',
    'https://[::1]/a',
    'https://169.254.169.254/latest',
    'https://fcm.googleapis.com.exemplo.com/a',
    'https://falsopush.apple.com/a',
    'https://outro.googleapis.com/a',
    'https://web.push.apple.com:8443/a',
    'https://usuario:senha@web.push.apple.com/a',
  ]) {
    assert.equal(normalizeSubscription(fakeSub(endpoint)), null, endpoint);
  }
});

test('clearSubscriptions: legado ilegível não volta a valer depois de apagar', () => {
  reset();
  fs.writeFileSync(SUBSCRIPTIONS_FILE, '{isso não é json');
  clearSubscriptions();
  fs.writeFileSync(SUBSCRIPTIONS_FILE, JSON.stringify([fakeSub('https://web.push.apple.com/perdido')]));
  assert.deepEqual(loadSubscriptions(), []);
});
