'use strict';
// @ts-check
require('./_setup');

/**
 * Destino de notificação deixado pelo service worker (web/app.js, bloco
 * SERVICE WORKER), sem navegador. O iOS ignora a URL de `clients.openWindow()`
 * com o PWA encerrado e abre no `start_url` (WebKit 263687); a página é quem lê
 * o destino no Cache Storage. Relógio falso: a validade de 60 s é exata.
 * O contrato real com o Cache Storage e a navegação ficam em
 * pwa-pending-nav-browser.test.js.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPage, fakeResponse } = require('./_page-vm-harness.js');

const AGORA = '2026-08-01T12:00:00-03:00';
const SERVICE_WORKER = {
  file: 'web/app.js',
  from: '// ─── SERVICE WORKER',
  to: '// ─── ALCANCE DO SERVIDOR',
  contains: ['function _goToPushTarget', "'/__pending-nav'", 'PENDING_MAX_AGE_MS'],
};

/**
 * Semeia o destino como o service worker grava, abre o app em `/dashboard` e
 * devolve onde ele parou.
 * @param {import('node:test').TestContext} t @param {unknown} pendente
 * @param {string} [caminho]
 */
async function abreCom(t, pendente, caminho = '/dashboard') {
  const page = loadPage(t, { scripts: [], path: caminho, now: AGORA, serviceWorker: true });
  const cache = await page.window.caches.open('actualplus-nav');
  if (pendente) await cache.put('/__pending-nav', fakeResponse({ body: pendente }));
  page.run(SERVICE_WORKER);
  await page.settle();
  return {
    pathname: page.window.location.pathname,
    navegacoes: page.navigations.map(n => `${n.type} ${n.url}`),
    aindaPendente: Boolean(await cache.match('/__pending-nav')),
  };
}

const agora = () => new Date(AGORA).getTime();

test('PWA: destino pendente de notificação leva a página para a rota certa', async (t) => {
  const r = await abreCom(t, { path: '/transacoes', at: agora() });
  assert.equal(r.pathname, '/transacoes',
    'sem isto o toque na notificação de transação para no /dashboard do start_url');
  assert.deepEqual(r.navegacoes, ['replace /transacoes'],
    'replace, não assign: o /dashboard que o iOS abriu não entra no histórico');
  assert.equal(r.aindaPendente, false, 'o destino é de uso único');
});

test('PWA: destino velho não sequestra uma abertura manual, e some assim mesmo', async (t) => {
  // Dez minutos atrás: o usuário abriu o app pelo ícone, não pela notificação.
  const r = await abreCom(t, { path: '/transacoes', at: agora() - 10 * 60 * 1000 });
  assert.equal(r.pathname, '/dashboard', 'destino expirado não redireciona');
  assert.deepEqual(r.navegacoes, []);
  assert.equal(r.aindaPendente, false,
    'expirado ou não, o registro é consumido — senão ficaria emboscando aberturas futuras');
});

test('PWA: sem destino pendente a abertura normal fica onde está', async (t) => {
  const r = await abreCom(t, null);
  assert.equal(r.pathname, '/dashboard');
  assert.deepEqual(r.navegacoes, []);
});

test('PWA: a validade é de 60 s, contados do instante gravado', async (t) => {
  await t.test('com exatamente 60 s ainda leva ao destino', async (st) => {
    const r = await abreCom(st, { path: '/transacoes', at: agora() - 60 * 1000 });
    assert.equal(r.pathname, '/transacoes');
  });
  await t.test('1 ms depois já não leva', async (st) => {
    const r = await abreCom(st, { path: '/transacoes', at: agora() - 60 * 1000 - 1 });
    assert.equal(r.pathname, '/dashboard');
    assert.equal(r.aindaPendente, false);
  });
});

test('PWA: já na rota do destino, não navega, mas consome o registro', async (t) => {
  const r = await abreCom(t, { path: '/transacoes', at: agora() }, '/transacoes');
  assert.deepEqual(r.navegacoes, []);
  assert.equal(r.aindaPendente, false);
});

test('PWA: destino fora do próprio app é ignorado', async (t) => {
  for (const path of ['//evil.example/transacoes', 'https://evil.example/', 'transacoes']) {
    const r = await abreCom(t, { path, at: agora() });
    assert.deepEqual(r.navegacoes, [], `navegou para ${path}`);
    assert.equal(r.aindaPendente, false);
  }
});

test('PWA: com o app aberto, o destino chega por mensagem do service worker', async (t) => {
  const page = loadPage(t, { scripts: [SERVICE_WORKER], path: '/dashboard', now: AGORA, serviceWorker: true });
  await page.settle();
  const sw = page.window.navigator.serviceWorker;
  sw.dispatchEvent(new MessageEvent('message', { data: { type: 'outra-coisa', path: '/contas' } }));
  sw.dispatchEvent(new MessageEvent('message', { data: { type: 'navigate', path: '/transacoes' } }));
  assert.deepEqual(page.navigations.map(n => `${n.type} ${n.url}`), ['replace /transacoes']);
});
