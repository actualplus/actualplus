'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildPushPayload } = require('../integrations/webpush/index.js');

// Declarative Web Push (WebKit, iOS 18.4+). O envelope tem que casar com o
// formato PUBLICADO — se o `web_push` mágico ou o `navigate` obrigatório
// saírem errados, o browser simplesmente não reconhece a mensagem como
// declarativa e cai no caminho antigo, sem nada avisando.
// https://webkit.org/blog/16535/meet-declarative-web-push/
const PUBLIC_URL = 'https://actual.example.com';

function payload(notification, opts) {
  return buildPushPayload(notification, { publicUrl: PUBLIC_URL, ...opts });
}

test('envelope declarativo: valor mágico, título e navigate absoluto', () => {
  const out = payload({
    title: '🆕 1 transação nova · −R$ 18,50',
    body: 'Padaria Santa Cecília · Conta Corrente A',
    path: '/transacoes',
    tag: 'actualplus-new-txns',
  });

  // 8030 é homenagem à RFC 8030 e é o que opta a mensagem pelo parsing
  // declarativo. Número, não string.
  assert.equal(out.web_push, 8030);
  assert.equal(out.notification.title, '🆕 1 transação nova · −R$ 18,50');
  assert.equal(out.notification.body, 'Padaria Santa Cecília · Conta Corrente A');
  // `navigate` é OBRIGATÓRIO e absoluto: é ele que o browser abre sozinho, sem
  // passar por `clients.openWindow()` — que o iOS ignora com o PWA encerrado.
  assert.equal(out.notification.navigate, 'https://actual.example.com/transacoes');
  assert.equal(out.notification.tag, 'actualplus-new-txns');
});

test('badge só existe quando é pendência — transação nova não leva', () => {
  const semBadge = payload({ title: 'T', body: 'B', path: '/transacoes' });
  assert.equal('app_badge' in semBadge.notification, false,
    'app_badge ausente deixa o ícone como está; zero o limparia');

  const comBadge = payload({ title: 'T', body: 'B', path: '/dashboard', badge: 3 });
  assert.equal(comBadge.notification.app_badge, 3);

  const zerado = payload({ title: 'T', body: 'B', path: '/dashboard', badge: 0 });
  assert.equal(zerado.notification.app_badge, 0,
    'zero é uma afirmação — limpa o ícone quando o atrasado foi pago');
});

// Sem a URL pública não dá para montar um `navigate` absoluto, e um envelope
// declarativo sem ele é inválido. Melhor mandar o formato antigo, que funciona,
// do que um declarativo quebrado.
test('sem FRONTEND_PUBLIC_URL não finge ser declarativo', () => {
  const out = buildPushPayload({ title: 'T', body: 'B', path: '/transacoes' }, { publicUrl: '' });
  assert.equal('web_push' in out, false);
  assert.equal(out.title, 'T');
  assert.equal(out.path, '/transacoes');
});

// Durante a virada, um aparelho com o service worker ANTIGO recebe o payload
// novo. Se o SW antigo não achar os campos que conhece, ele mostra a
// notificação genérica — e, pior, essa notificação genérica VENCE a proposta
// declarativa do browser. O espelho legado evita a janela quebrada.
test('espelho legado convive com o envelope, para o SW antigo não regredir', () => {
  const out = payload({ title: 'T', body: 'B', path: '/contas', tag: 'x', badge: 2 });
  assert.equal(out.title, 'T');
  assert.equal(out.body, 'B');
  assert.equal(out.path, '/contas');
  assert.equal(out.tag, 'x');
  assert.equal(out.badge, 2);
});

test('barra final da URL pública não vira caminho duplicado', () => {
  const out = buildPushPayload({ title: 'T', body: 'B', path: '/transacoes' },
    { publicUrl: 'https://actual.example.com/' });
  assert.equal(out.notification.navigate, 'https://actual.example.com/transacoes');
});

test('sem path o destino é a página inicial — navigate não pode faltar', () => {
  const out = payload({ title: 'T', body: 'B' });
  assert.equal(out.notification.navigate, 'https://actual.example.com/');
});
