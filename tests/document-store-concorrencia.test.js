'use strict';
// @ts-check
require('./_setup');

/** Daemon e `sync.js` filho gravam no mesmo CACHE_DIR: nenhuma atualização pode se perder. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createDocumentStore } = require('../lib/document-store.js');

const ROOT = path.join(__dirname, '..');
const N = 200;
const PROCESSOS = ['a', 'b'];

const SCRIPT = `
const { createDocumentStore } = require(${JSON.stringify(path.join(ROOT, 'lib', 'document-store.js'))});
const store = createDocumentStore({ nome: 'concorrencia', versao: 1, padrao: () => ({ ids: [] }) });
const pausa = new Int32Array(new SharedArrayBuffer(4));
process.once('message', () => {
  for (let i = 0; i < ${N}; i++) {
    store.atualizar(doc => {
      // Alarga a janela entre ler e gravar: sem a trava, os dois se sobrepõem sempre.
      Atomics.wait(pausa, 0, 0, 2);
      return { ids: [...doc.ids, process.argv[1] + i] };
    });
  }
  process.disconnect();
});
process.send('pronto');
`;

/** @param {string} id */
function processo(id) {
  const child = spawn(process.execPath, ['-e', SCRIPT, id], { stdio: ['ignore', 'inherit', 'pipe', 'ipc'] });
  let stderr = '';
  child.stderr?.on('data', chunk => { stderr += chunk; });
  const pronto = new Promise(resolve => child.once('message', resolve));
  const fim = new Promise((resolve, reject) => child.once('exit', code => (
    code === 0 ? resolve(undefined) : reject(new Error(`processo ${id} saiu ${code}: ${stderr}`)))));
  return { child, pronto, fim };
}

test(`dois processos fazendo ${N} atualizar cada não perdem nenhuma alteração`, async () => {
  const filhos = PROCESSOS.map(processo);
  await Promise.all(filhos.map(f => f.pronto));
  // O banco ainda não existe: os dois disputam também a abertura e a migração.
  for (const f of filhos) f.child.send('já');
  await Promise.all(filhos.map(f => f.fim));
  const store = createDocumentStore({ nome: 'concorrencia', versao: 1, padrao: () => ({ ids: [] }) });
  const { ids } = store.ler();
  assert.equal(ids.length, N * PROCESSOS.length);
  assert.equal(new Set(ids).size, N * PROCESSOS.length);
});
