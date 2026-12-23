'use strict';
// @ts-check
require('./_setup');

/**
 * O carregador de TRECHO do harness node:vm (tests/_page-vm-harness.js) falha
 * alto quando o código testado sai do lugar: sem isso, um marcador que some
 * faria o teste rodar um trecho vazio — ou outro código — e passar verde.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPage } = require('./_page-vm-harness.js');

const BASE = {
  file: 'web/app.js',
  from: '// ─── SERVICE WORKER',
  to: '// ─── ALCANCE DO SERVIDOR',
  contains: ['function _goToPushTarget'],
};

/** @param {import('node:test').TestContext} t @param {any} slice */
const carrega = (t, slice) => loadPage(t, { scripts: [slice], serviceWorker: true });

test('trecho com marcadores e conteúdo esperado carrega', (t) => {
  assert.doesNotThrow(() => carrega(t, BASE));
});

test('marcador que sumiu do fonte falha alto', (t) => {
  assert.throws(() => carrega(t, { ...BASE, from: '// ─── SERVICE WORKERS' }),
    /marcador "\/\/ ─── SERVICE WORKERS" não existe mais em web\/app\.js/);
  assert.throws(() => carrega(t, { ...BASE, to: '// ─── ALCANCE' + ' DO SERVIDOR (fim)' }),
    /não existe mais em web\/app\.js/);
});

test('marcador repetido no fonte falha alto', (t) => {
  assert.throws(() => carrega(t, { ...BASE, from: 'function ' }), /aparece mais de uma vez em web\/app\.js/);
});

test('marcador final antes do inicial falha alto', (t) => {
  assert.throws(() => carrega(t, { ...BASE, from: BASE.to, to: BASE.from }), /vem antes de/);
});

test('código esperado que saiu do trecho falha alto', (t) => {
  assert.throws(() => carrega(t, { ...BASE, contains: ['function _goToPushTarget', 'function probeServer'] }),
    /não tem mais function probeServer — o código mudou de lugar/);
});

test('trecho sem `contains` é recusado', (t) => {
  assert.throws(() => carrega(t, { ...BASE, contains: [] }), /sem `contains`/);
});

test('seletor fora do subconjunto simples falha alto', (t) => {
  const page = loadPage(t, { scripts: [] });
  const el = page.document.createElement('div');
  assert.throws(() => el.matches('div > span'), /seletor fora do harness/);
});

test('fetch pendurado só termina pelo signal, com AbortError', async (t) => {
  const page = loadPage(t, { scripts: [] });
  page.route(() => new Promise(() => {}));
  const ctrl = new AbortController();
  const pedido = page.window.fetch('/api/health', { signal: ctrl.signal });
  ctrl.abort();
  await assert.rejects(pedido, { name: 'AbortError' });
});
