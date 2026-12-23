// @ts-check
'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const config = require('../config/config');
const { createLocaleContext } = require('../lib/i18n.js');
const { handleFirstPassword } = require('../daemon/first-password-http.js');

/** Envia um POST ao handler da primeira senha e devolve a resposta renderizada. */
async function submit(fields) {
  const sent = { status: 0, html: '' };
  const helpers = {
    authed: () => true,
    json: () => {},
    redirect: () => {},
    isSecure: () => false,
    readForm: async () => new URLSearchParams(fields),
    send: (_res, html, status) => { sent.html = html; sent.status = status; },
  };
  const req = { method: 'POST', headers: { 'accept-language': 'pt-BR' } };
  config.frontend.mustChangePassword = true;
  await handleFirstPassword(req, {}, new URL('http://x/primeira-senha'), helpers);
  return sent;
}

const t = createLocaleContext('pt-BR').t;
const VALID = 'senha-sintetica-valida-1';

/** @type {[string, Record<string, string>, string][]} */
const CASES = [
  ['confirmação diferente', { password: VALID, confirm: VALID + 'x' }, 'auth:createPassword.mismatch'],
  ['menos de 12 caracteres', { password: 'curta', confirm: 'curta' }, 'auth:createPassword.tooShort'],
  ['mais de 256 caracteres', { password: 'a'.repeat(257), confirm: 'a'.repeat(257) }, 'auth:createPassword.rules'],
];

for (const [name, fields, key] of CASES) {
  test(`primeira senha: ${name} mostra a mensagem própria`, async () => {
    const { status, html } = await submit(fields);
    assert.equal(status, 400);
    const message = t(key).replace(/'/g, '&#39;');
    assert.ok(html.includes(`role="alert" data-locale-text="${key}">${message}</p>`), `esperava ${key}`);
  });
}

test('primeira senha: as três causas usam textos distintos', () => {
  const texts = CASES.map(([, , key]) => t(key));
  assert.equal(new Set(texts).size, texts.length);
  for (const text of texts) assert.notEqual(text, '');
});

test('primeira senha: a tela tem botão de mostrar senha e o script de validação', async () => {
  const sent = { html: '' };
  const helpers = {
    authed: () => true, json: () => {}, redirect: () => {}, isSecure: () => false,
    readForm: async () => new URLSearchParams(),
    send: (_res, html) => { sent.html = html; },
  };
  config.frontend.mustChangePassword = true;
  await handleFirstPassword({ method: 'GET', headers: {} }, {}, new URL('http://x/primeira-senha'), helpers);
  assert.match(sent.html, /id="pw-toggle"/);
  assert.match(sent.html, /\/static\/primeira-senha\.js/);
});

test('primeira senha: envio concorrente recebe a própria página com a mensagem, não JSON', async () => {
  const sent = { status: 0, html: '', json: null };
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise(resolve => { release = () => resolve(undefined); });
  const helpers = {
    authed: () => true,
    json: (_res, status, body) => { sent.status = status; sent.json = body; },
    redirect: () => {}, isSecure: () => false,
    readForm: async () => { await gate; return new URLSearchParams({ password: 'curta', confirm: 'curta' }); },
    send: (_res, html, status) => { sent.html = html; sent.status = status; },
  };
  const req = { method: 'POST', headers: { 'accept-language': 'pt-BR' } };
  config.frontend.mustChangePassword = true;
  const url = new URL('http://x/primeira-senha');
  const firstRequest = handleFirstPassword(req, {}, url, helpers);
  await handleFirstPassword(req, {}, url, helpers);
  assert.equal(sent.json, null, 'sem JSON bruto');
  assert.equal(sent.status, 409);
  const key = 'auth:createPassword.inProgress';
  assert.ok(sent.html.includes(`data-locale-text="${key}"`));
  assert.ok(sent.html.includes(t(key).replace(/'/g, '&#39;')));
  release();
  await firstRequest;
});
