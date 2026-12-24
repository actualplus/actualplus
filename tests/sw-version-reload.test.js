'use strict';
require('./_setup');

// Guardas das correções dos dois reloads silenciosos de versão nova:
//  1. o check de versão de `web/boot.js` não pode fazer `unregister()` do
//     service worker — só o `activate` do SW novo deve mexer em cache, e
//     `unregister` apagaria o precache inteiro;
//  2. o `controllerchange` em `web/app.js` não pode recarregar a página no ato
//     com a aba visível (descarta formulário em edição) — tem de adiar via
//     `window.__swUpdatePending`;
//  3. `_navigate` de `web/lib/router.js` tem de fazer carga completa quando há
//     um SW novo pendente, em vez de swap SPA sobre HTML de outra versão.

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const fs       = require('node:fs');
const path     = require('node:path');

const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('web/boot.js: check de versão não faz unregister do service worker', () => {
  const src = read('web/boot.js');
  // O bloco vai da leitura da versão do <meta> até o fim daquela IIFE.
  const start = src.indexOf('meta[name="app-version"]');
  assert.ok(start !== -1, 'bloco de checagem de versão sumiu do boot.js');
  assert.ok(read('daemon/chrome.js').includes('<meta name="app-version" content="__APP_VERSION__">'),
    'o <head> precisa declarar a versão que o boot.js compara');
  const block = src.slice(start, src.indexOf('})();', start));
  assert.ok(!/\.unregister\(/.test(block) && !block.includes('getRegistration'),
    'unregister() aqui apaga o precache; o activate do SW novo já limpa cache de versão');
  assert.ok(block.includes("'/api/bootstrap'"), 'ainda consulta a versão');
  assert.ok(block.includes('location.reload()'), 'ainda recarrega no mismatch');
});

test('web/app.js: controllerchange adia o reload quando a aba está visível', () => {
  const src = read('web/app.js');
  const start = src.indexOf("addEventListener('controllerchange'");
  assert.ok(start !== -1, 'handler de controllerchange sumiu');
  const block = src.slice(start, start + 700);
  assert.ok(block.includes("document.visibilityState"),
    'reload incondicional recarrega por cima de formulário em edição');
  assert.ok(block.includes('window.__swUpdatePending'),
    'a próxima navegação precisa de um sinal para forçar carga completa');
  assert.ok(block.includes("'pagehide'") && block.includes("'visibilitychange'"),
    'aba visível: recarrega ao ocultar / no pagehide');
});

test('web/lib/router.js: _navigate faz carga completa com SW novo pendente', () => {
  const src = read('web/lib/router.js');
  const start = src.indexOf('async function _navigate(');
  assert.ok(start !== -1);
  const block = src.slice(start, start + 600);
  assert.ok(block.includes('window.__swUpdatePending'),
    'sessão longa e visível continuaria servindo HTML velho com JS/CSS novo');
  assert.ok(block.includes('_loadDocument(href, push)'), 'a saída é carga completa, não swap SPA');
  assert.match(src, /function _loadDocument\([^)]*\) \{\s*if \(push\) location\.assign\(href\); else location\.reload\(\);/);
});
