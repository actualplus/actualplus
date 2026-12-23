'use strict';
const fs   = require('fs');
const http = require('http');
const os   = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), `http-tick-corpo-${process.pid}-`));
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { writeParameters, baseParameters } = require('./_setup');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { startTestServer, login } = require('./_http-helpers.js');

/**
 * Rotas de escrita que leem o corpo: o tick pode começar enquanto o corpo ainda
 * chega, então o gate precisa ser consultado depois da leitura.
 */
/** @type {Array<{ metodo: string, rota: string, corpo: () => any }>} */
const ROTAS = [
  { metodo: 'PUT', rota: '/api/config', corpo: () => baseParameters() },
  { metodo: 'POST', rota: '/api/debt-link', corpo: () => ({ actualAccountId: 'a', dividaId: null }) },
  { metodo: 'POST', rota: '/api/investment-link', corpo: () => ({ actualAccountId: 'a', itemId: 'i', action: 'link' }) },
  { metodo: 'POST', rota: '/api/identity-confirm', corpo: () => ({ id: 'x' }) },
  { metodo: 'POST', rota: '/api/identity-dismiss', corpo: () => ({ id: 'x' }) },
];

/** Envia o corpo em dois blocos; `entreBlocos` roda depois do primeiro. */
function enviarEmBlocos(port, cookie, metodo, rota, corpo, entreBlocos) {
  const texto = JSON.stringify(corpo);
  const meio = Math.floor(texto.length / 2);
  return new Promise((resolve, reject) => {
    const r = http.request({
      hostname: '127.0.0.1', port, path: rota, method: metodo,
      headers: {
        Cookie: cookie, 'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(texto)),
      },
    }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    r.on('error', reject);
    r.write(texto.slice(0, meio));
    setTimeout(() => {
      entreBlocos();
      r.end(texto.slice(meio));
    }, 50);
  });
}

for (const { metodo, rota, corpo: montarCorpo } of ROTAS) {
  test(`${metodo} ${rota}: tick iniciado durante a leitura do corpo responde 409 sem gravar`, async () => {
    writeParameters(baseParameters());
    const antes = fs.readFileSync(path.join(TMP, 'parameters.json'), 'utf8');
    const { port, stop } = await startTestServer();
    const daemon = require('../daemon/daemon.js');
    const editor = require('../config/config-editor.js');
    const originalTick = daemon._tickInProgress;
    const originalApply = editor.applyEdit;
    let aplicou = 0;
    let tick = false;
    try {
      const cookie = await login(port);
      daemon._tickInProgress = () => tick;
      editor.applyEdit = (...args) => { aplicou += 1; return originalApply(...args); };

      const r = await enviarEmBlocos(port, cookie, metodo, rota, montarCorpo(), () => { tick = true; });

      assert.equal(r.status, 409);
      assert.equal(JSON.parse(r.body).code, 'syncBusy');
      assert.equal(aplicou, 0, 'applyEdit rodou com tick ativo');
      assert.equal(fs.readFileSync(path.join(TMP, 'parameters.json'), 'utf8'), antes);
    } finally {
      daemon._tickInProgress = originalTick;
      editor.applyEdit = originalApply;
      await stop();
    }
  });
}

/** Envia um corpo cru; falha se o servidor não responder (conexão pendurada). */
function enviarCru(port, cookie, metodo, rota, texto) {
  return new Promise((resolve, reject) => {
    const r = http.request({
      hostname: '127.0.0.1', port, path: rota, method: metodo, timeout: 2000,
      headers: {
        Cookie: cookie, 'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(texto)),
      },
    }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    r.on('timeout', () => r.destroy(new Error(`${metodo} ${rota}: sem resposta`)));
    r.on('error', reject);
    r.end(texto);
  });
}

for (const { metodo, rota } of ROTAS) {
  test(`${metodo} ${rota}: corpo JSON null sem tick é respondido com 400`, async () => {
    writeParameters(baseParameters());
    const { port, stop } = await startTestServer();
    const daemon = require('../daemon/daemon.js');
    const originalTick = daemon._tickInProgress;
    try {
      const cookie = await login(port);
      daemon._tickInProgress = () => false;

      const r = await enviarCru(port, cookie, metodo, rota, 'null');

      assert.equal(r.status, 400);
    } finally {
      daemon._tickInProgress = originalTick;
      await stop();
    }
  });
}
