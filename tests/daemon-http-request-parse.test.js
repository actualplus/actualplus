'use strict';
// @ts-check
require('./_setup');

/**
 * Leitura do pedido cru antes do roteamento (daemon/http.js):
 *  - URL/Host inválido precisa de 400 e conexão encerrada, não de uma rejeição
 *    que ninguém atende (o handler é async e o `createServer` descarta a promessa);
 *  - o corpo chega em blocos e um caractere UTF-8 pode ser cortado entre eles:
 *    decodificar antes de juntar grava "a��ão" no lugar de "ação".
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const { startTestServer, req, login } = require('./_http-helpers.js');

/**
 * Manda bytes crus e devolve a resposta inteira assim que os cabeçalhos chegam.
 * @param {number} port @param {string} payload @param {number} [timeoutMs]
 * @returns {Promise<string>}
 */
function rawResponse(port, payload, timeoutMs = 2_000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let data = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`sem resposta em ${timeoutMs}ms`));
    }, timeoutMs);
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      data += chunk;
      if (!data.includes('\r\n\r\n')) return;
      clearTimeout(timer);
      socket.destroy();
      resolve(data);
    });
    socket.on('error', (error) => { clearTimeout(timer); reject(error); });
    socket.write(payload);
  });
}

/**
 * POST com o corpo dividido em blocos, como o TCP entrega um JSON grande: um
 * respiro entre as escritas garante que cada uma vire um `data` separado.
 * @param {number} port @param {string} pathname
 * @param {Record<string,string>} headers @param {Buffer[]} chunks
 * @returns {Promise<{status: number, body: string}>}
 */
async function postInChunks(port, pathname, headers, chunks) {
  return new Promise((resolve, reject) => {
    const r = http.request({ hostname: '127.0.0.1', port, path: pathname, method: 'POST', headers }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode || 0, body: data }));
    });
    r.on('error', reject);
    (async () => {
      for (const [i, chunk] of chunks.entries()) {
        if (i > 0) await new Promise((ok) => setTimeout(ok, 50));
        r.write(chunk);
      }
      r.end();
    })();
  });
}

test('Host inválido responde 400 e encerra a conexão (sem socket pendurado)', async () => {
  const { port, stop } = await startTestServer();
  try {
    const resposta = await rawResponse(port, 'GET / HTTP/1.1\r\nHost: localhost:99999\r\n\r\n');
    assert.match(resposta.split('\r\n')[0], /^HTTP\/1\.1 400\b/, resposta);
    assert.match(resposta, /"ok":false/);
    // O pedido seguinte na mesma porta continua atendido: o processo não caiu.
    assert.equal((await req(port, '/')).status, 200);
  } finally { await stop(); }
});

test('caractere UTF-8 cortado entre blocos do corpo é decodificado uma vez', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    const texto = 'ação concluída, coração';
    const corpo = Buffer.from(JSON.stringify({ events: [{ tone: 'ok', text: texto }] }));
    // Corta no meio do "ç" (dois bytes em UTF-8): cada metade sozinha é inválida.
    const corte = corpo.indexOf(Buffer.from('ç')) + 1;
    assert.ok(corte > 0, 'o corpo do teste precisa conter "ç"');
    const resposta = await postInChunks(port, '/api/notificacoes/ui',
      { cookie, 'content-type': 'application/json', 'content-length': String(corpo.length) },
      [corpo.subarray(0, corte), corpo.subarray(corte)]);
    assert.equal(resposta.status, 200, resposta.body);
    const lista = await req(port, '/api/notificacoes', { headers: { cookie } });
    const titulos = JSON.parse(lista.body).items.map((/** @type {any} */ item) => item.title);
    assert.ok(titulos.includes(texto), `títulos gravados: ${JSON.stringify(titulos)}`);
  } finally { await stop(); }
});
