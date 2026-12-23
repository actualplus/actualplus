'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const ui = require('../web/mercado-livre-config-model');

test('cartão explica aplicação própria e não inclui segredo em HTML ou resposta antiga', () => {
  const html = ui.cardHtml({ configured: true, clientId: '123', redirectUri: 'https://example/callback',
    secretConfigured: true, clientSecret: 'NEVER-RETURN', editable: true });
  assert.match(html, /Mercado Livre/);
  assert.match(html, /type="password"/);
  assert.match(html, /developers\.mercadolivre/);
  assert.ok(!html.includes('NEVER-RETURN'));
  assert.match(html, /meli-save/);
});

test('conteúdo externo dos pedidos é escapado e a parcela usa o valor do pagamento', () => {
  const html = ui.detailHtml({ order: { currency: 'BRL' }, payments: [{ status: 'approved', currency: 'BRL',
    method: '<img src=x onerror=alert(1)>', totalPaidCents: 65900, installmentCents: 32950, installments: 2,
    couponCents: 4000 }], discounts: { available: true, entries: [{ type: 'cashback', items: [{ amountCents: 330 }] }] } });
  assert.match(html, /329,50/);
  assert.match(html, /659,00/);
  assert.match(html, /Cashback/);
  assert.doesNotMatch(html, /<img/);
});

test('cada código de erro do Mercado Livre tem mensagem própria; só interno e desconhecido caem na genérica', () => {
  const generic = ui.errorMessage('MELI_INTERNAL_ERROR');
  assert.equal(ui.errorMessage('QUALQUER'), generic);
  assert.match(ui.errorMessage('MELI_OFFLINE_ACCESS_REQUIRED'), /Refresh token.*DevCenter.*de novo/);
  const codes = ['MELI_OFFLINE_ACCESS_REQUIRED', 'MELI_UPSTREAM_ERROR', 'MELI_UPSTREAM_INVALID', 'MELI_DISABLED', 'MELI_BUSY'];
  const messages = codes.map(code => ui.errorMessage(code));
  assert.equal(new Set([...messages, generic]).size, codes.length + 1);
  assert.match(ui.errorMessage('MELI_UPSTREAM_ERROR'), /indisponível/);
  assert.match(ui.errorMessage('MELI_UPSTREAM_INVALID'), /inesperada/);
  assert.match(ui.errorMessage('MELI_DISABLED'), /Configure/);
});

const SUGGESTED = 'https://dash.example/api/integrations/mercado-livre/callback';
const callbackInput = html => html.match(/<input[^>]*id="meli-callback"[^>]*>/)[0];

test('URL de retorno vem bloqueada (readonly, não disabled) com a sugerida quando nada foi salvo', () => {
  const html = ui.cardHtml({ suggestedRedirectUri: SUGGESTED });
  const input = callbackInput(html);
  assert.match(input, /readonly/);
  assert.doesNotMatch(input, /disabled/);
  assert.ok(input.includes(`value="${SUGGESTED}"`));
  assert.match(html, /data-meli="unlock"/);
  assert.match(html, /data-meli="copy"/);
  assert.doesNotMatch(html, /data-meli="use-suggested"/);
});

test('URL salva igual à sugerida continua bloqueada', () => {
  assert.match(callbackInput(ui.cardHtml({ suggestedRedirectUri: SUGGESTED, redirectUri: SUGGESTED })), /readonly/);
});

test('URL salva diferente abre liberada com nota e botão Usar a sugerida', () => {
  const html = ui.cardHtml({ suggestedRedirectUri: SUGGESTED, redirectUri: 'https://outra.example/api/integrations/mercado-livre/callback' });
  assert.doesNotMatch(callbackInput(html), /readonly/);
  assert.match(html, /data-meli="use-suggested"/);
  assert.doesNotMatch(html, /data-meli="unlock"/);
  assert.match(html, /difere da URL base/);
});

test('liberar explicitamente mostra Usar a sugerida sem nota de diferença', () => {
  const html = ui.cardHtml({ suggestedRedirectUri: SUGGESTED }, { unlocked: true });
  assert.doesNotMatch(callbackInput(html), /readonly/);
  assert.match(html, /data-meli="use-suggested"/);
  assert.doesNotMatch(html, /difere da URL base/);
});

test('base sem HTTPS avisa sobre HTTPS e libera o campo', () => {
  const html = ui.cardHtml({ suggestedRedirectUri: 'http://192.168.1.5/api/integrations/mercado-livre/callback' });
  assert.doesNotMatch(callbackInput(html), /readonly/);
  assert.match(html, /exige HTTPS/);
});

test('rascunho preserva o valor digitado ao redesenhar', () => {
  const html = ui.cardHtml({ suggestedRedirectUri: SUGGESTED }, { unlocked: true, value: 'https://x.example/cb' });
  assert.ok(callbackInput(html).includes('value="https://x.example/cb"'));
});
