'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SW_PATH = path.join(__dirname, '..', 'web', 'sw.js');

// Carrega o sw.js REAL num `self` falso e devolve os handlers registrados. Um
// stub do handler passaria verde sobre um service worker divergente — que é
// exatamente como o `_savingCopy` sobreviveu (v2.107.1).
function loadServiceWorker({ badgeSupport = true } = {}) {
  const listeners = {};
  const calls = { setAppBadge: [], clearAppBadge: [], notifications: [] };

  const navigatorStub = badgeSupport ? {
    setAppBadge: (n) => { calls.setAppBadge.push(n); return Promise.resolve(); },
    clearAppBadge: () => { calls.clearAppBadge.push(true); return Promise.resolve(); },
  } : {};

  const self = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    navigator: navigatorStub,
    registration: {
      showNotification: (title, options) => {
        calls.notifications.push({ title, options });
        return Promise.resolve();
      },
    },
    clients: { matchAll: () => Promise.resolve([]), openWindow: () => Promise.resolve() },
    skipWaiting: () => {},
  };

  const context = {
    self,
    caches: { open: () => Promise.resolve({ put: () => Promise.resolve() }), keys: () => Promise.resolve([]) },
    fetch: () => Promise.resolve({ ok: true }),
    Promise, console, URL,
  };
  vm.runInNewContext(fs.readFileSync(SW_PATH, 'utf8'), context, { filename: SW_PATH });
  return { listeners, calls };
}

/** Dispara o handler `push` com um payload e espera o waitUntil. */
async function firePush(sw, payload) {
  const waits = [];
  await sw.listeners.push({
    data: { json: () => payload },
    waitUntil: (p) => { waits.push(p); },
  });
  await Promise.all(waits);
}

test('push com badge > 0 escreve o número no ícone', async () => {
  const sw = loadServiceWorker();
  await firePush(sw, { title: 'Conta atrasada', body: 'Aluguel', badge: 3 });

  assert.deepEqual(sw.calls.setAppBadge, [3]);
  assert.deepEqual(sw.calls.clearAppBadge, []);
});

test('push com badge 0 limpa o ícone em vez de escrever zero', async () => {
  // clearAppBadge, não setAppBadge(0): zero é ausência de pendência, e não
  // dependemos de como cada plataforma trata o zero.
  const sw = loadServiceWorker();
  await firePush(sw, { title: 'Cheque especial', body: 'Conta Corrente A em 82%', badge: 0 });

  assert.deepEqual(sw.calls.clearAppBadge, [true]);
  assert.deepEqual(sw.calls.setAppBadge, []);
});

test('push sem campo badge não toca no ícone', async () => {
  // É o caso do push de transações novas: informação, não pendência.
  const sw = loadServiceWorker();
  await firePush(sw, { title: '2 transações novas', body: 'Mercado, Posto' });

  assert.deepEqual(sw.calls.setAppBadge, []);
  assert.deepEqual(sw.calls.clearAppBadge, []);
});

test('sem suporte à Badging API o push ainda entrega a notificação', async () => {
  const sw = loadServiceWorker({ badgeSupport: false });
  await firePush(sw, { title: 'Conta atrasada', body: 'Aluguel', badge: 3 });

  assert.equal(sw.calls.notifications.length, 1, 'a notificação não pode se perder');
});

test('TODO ramo mostra notificação — o iOS cobra userVisibleOnly', async () => {
  // Push recebido que não vira notificação visível pode custar a subscription.
  // Um `return` antecipado em qualquer ramo do handler quebra isso em silêncio,
  // e o sintoma aparece dias depois como "parou de chegar notificação".
  for (const payload of [
    { title: 'A', badge: 3 },
    { title: 'B', badge: 0 },
    { title: 'C' },
    {},
  ]) {
    const sw = loadServiceWorker();
    await firePush(sw, payload);
    assert.equal(sw.calls.notifications.length, 1,
      `payload ${JSON.stringify(payload)} não gerou notificação`);
  }
});

test('payload malformado ainda notifica, sem badge', async () => {
  const sw = loadServiceWorker();
  const waits = [];
  await sw.listeners.push({
    data: { json: () => { throw new SyntaxError('corpo inválido'); } },
    waitUntil: (p) => { waits.push(p); },
  });
  await Promise.all(waits);

  assert.equal(sw.calls.notifications.length, 1);
  assert.deepEqual(sw.calls.setAppBadge, []);
});
