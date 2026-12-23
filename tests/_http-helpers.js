'use strict';
// Helpers compartilhados pelos testes do daemon HTTP. Extraídos de
// tests/daemon-http.test.js para reuso em tests/daemon-http-tick.test.js.

const http = require('http');

/** @type {string|undefined} Um hash por processo: o scrypt custa ~300ms. */
let _testHash;

/**
 * Inicia o servidor HTTP do daemon em porta aleatória.
 * @returns {Promise<{port: number, stop: () => Promise<void>}>}
 */
async function startTestServer() {
  const { hashPassword } = require('../daemon/session.js');
  const config = require('../config/config.js');
  _testHash ??= await hashPassword('testpass');
  const hash = _testHash;
  // No env também: salvar a config chama reloadParameters(), que relê o hash de lá,
  // e a sessão só vale sob a senha em que foi criada.
  process.env.FRONTEND_PASSWORD_HASH = hash;
  config.frontend.passwordHash = hash;
  config.frontend.sessionDays  = 1;

  const { startHttpServer } = require('../daemon/http.js');
  return new Promise((resolve) => {
    const server = http.createServer();
    server.listen(0, '127.0.0.1', async () => {
      const { port } = /** @type {any} */ (server.address());
      server.close();
      const stop = /** @type {() => Promise<void>} */ (startHttpServer({ port, host: '127.0.0.1' }));
      resolve({ port, stop });
    });
  });
}

/**
 * @param {number} port
 * @param {string} pathname
 * @param {{ method?: string, headers?: Record<string,string>, body?: string }} [opts]
 * @returns {Promise<{status: number, headers: any, body: string}>}
 */
function req(port, pathname, opts = {}) {
  return new Promise((resolve, reject) => {
    const { method = 'GET', headers = {}, body } = opts;
    const r = http.request({ hostname: '127.0.0.1', port, path: pathname, method, headers }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: data }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

/**
 * Como `req`, mas devolve o corpo como Buffer — para downloads binários, que a
 * decodificação utf8 de `req` corromperia.
 * @param {number} port
 * @param {string} pathname
 * @param {{ method?: string, headers?: Record<string,string> }} [opts]
 * @returns {Promise<{status: number, headers: any, body: Buffer}>}
 */
function reqBuffer(port, pathname, opts = {}) {
  return new Promise((resolve, reject) => {
    const { method = 'GET', headers = {} } = opts;
    const r = http.request({ hostname: '127.0.0.1', port, path: pathname, method, headers }, res => {
      const chunks = [];
      res.on('data', c => { chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    r.end();
  });
}

/**
 * Autentica com a senha que `startTestServer` configurou e devolve o header
 * Cookie pronto para as rotas autenticadas.
 * @param {number} port
 * @returns {Promise<string>}
 */
async function login(port) {
  const res = await req(port, '/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'password=testpass',
  });
  const raw = res.headers['set-cookie'];
  const match = /session=([^;]+)/.exec(Array.isArray(raw) ? raw.join(';') : String(raw ?? ''));
  if (!match) throw new Error(`login falhou: HTTP ${res.status}, sem cookie de sessão`);
  return `session=${match[1]}`;
}

let _mudancas = 0;

/**
 * Os dados mudaram: um arquivo novo no CACHE_DIR, como um store gravado por um
 * tick. Teste que troca o montador em memória e espera outra resposta precisa
 * disto — a resposta da rota fica guardada até os dados mudarem
 * (daemon/response-cache.js).
 */
function dadosMudaram() {
  const { getDb } = require('../lib/db.js');
  getDb().prepare(`INSERT INTO documentos(nome, versao, conteudo, atualizado_em) VALUES ('teste-dados', 1, ?, ?)
    ON CONFLICT(nome) DO UPDATE SET conteudo = excluded.conteudo, atualizado_em = excluded.atualizado_em`)
    .run(JSON.stringify({ n: ++_mudancas }), new Date().toISOString());
}

module.exports = { startTestServer, req, reqBuffer, login, dadosMudaram };
