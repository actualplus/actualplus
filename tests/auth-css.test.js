'use strict';
require('./_setup');

// /login e /primeira-senha carregam web/auth.css (poucos KiB) em vez do app.css
// inteiro. O auth.css repete tokens e regras do app.css: aqui se garante que a
// cópia não diverge e que todo token que as duas telas usam está declarado.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startTestServer, req } = require('./_http-helpers.js');

const WEB = path.join(__dirname, '..', 'web');
const read = name => fs.readFileSync(path.join(WEB, name), 'utf8');
const stripComments = css => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Primeira declaração de cada propriedade custom (a do :root base). */
function tokens(css) {
  const found = new Map();
  for (const match of stripComments(css).matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    if (!found.has(match[1])) found.set(match[1], match[2].trim());
  }
  return found;
}

test('as telas de autenticação não carregam o app.css', () => {
  for (const page of ['login.html', 'primeira-senha.html']) {
    const html = read(page);
    assert.ok(html.includes('href="/static/auth.css"'), `${page} sem auth.css`);
    assert.equal(html.includes('/static/app.css'), false, `${page} ainda carrega app.css`);
  }
  assert.ok(fs.statSync(path.join(WEB, 'auth.css')).size < 20 * 1024, 'auth.css deve ser enxuto');
});

test('todo token usado pelas telas de autenticação está declarado e igual ao app.css', () => {
  const auth = read('auth.css');
  const app = tokens(read('app.css'));
  const declared = tokens(auth);
  const used = new Set();
  for (const css of [auth, read('login.css'), read('primeira-senha.css')]) {
    for (const match of stripComments(css).matchAll(/var\((--[\w-]+)/g)) used.add(match[1]);
  }
  for (const name of used) assert.ok(declared.has(name), `token ${name} não declarado em auth.css`);
  for (const [name, value] of declared) {
    assert.equal(value, app.get(name), `token ${name} diverge do app.css`);
  }
});

test('GET /static/auth.css é servido como CSS', async () => {
  const { port, stop } = await startTestServer();
  try {
    const response = await req(port, '/static/auth.css');
    assert.equal(response.status, 200);
    assert.match(String(response.headers['content-type']), /text\/css/);
  } finally { await stop(); }
});
