'use strict';
require('./_setup');

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http = require('http');

const { startTestServer, req, login } = require('./_http-helpers.js');
const config = require('../config/config.js');
const { routePushToLocal } = require('./_push-transport.js');
const { saveSubscriptions, loadSubscriptions } = require('../integrations/webpush/store.js');
const { getDb } = require('../lib/db.js');
const { generateVapidKeys } = require('../integrations/webpush/vapid.js');

const VAPID = generateVapidKeys();

/** @type {{port: number, stop: () => Promise<void>}} */ let server;
/** @type {string} */ let cookie;

before(async () => {
  server = await startTestServer();
  cookie = await login(server.port);
  Object.assign(config.webpush, {
    enable: true, publicKey: VAPID.publicKey, privateKey: VAPID.privateKey,
    subject: 'mailto:teste@exemplo.com', detail: 'full',
  });
});

after(async () => { await server.stop(); });

/** @param {string} path @param {object} body */
const post = (path, body, headers = {}) => req(server.port, path, {
  method: 'POST',
  headers: { cookie, 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

const get = (path, headers = {}) => req(server.port, path, { headers: { cookie, ...headers } });

function fakeSub(endpoint = 'https://web.push.apple.com/dispositivo') {
  return {
    endpoint,
    keys: {
      p256dh: crypto.createECDH('prime256v1').generateKeys().toString('base64url'),
      auth:   crypto.randomBytes(16).toString('base64url'),
    },
  };
}

// ─── AUTENTICAÇÃO ────────────────────────────────────────────────────────────

test('todas as rotas de push exigem sessão', async () => {
  const semCookie = { cookie: '' };
  const rotas = [
    ['GET',  '/api/push/config'],
    ['POST', '/api/push/subscribe'],
    ['POST', '/api/push/unsubscribe'],
    ['POST', '/api/push/test'],
  ];
  for (const [method, path] of rotas) {
    const res = await req(server.port, path, {
      method,
      headers: { ...semCookie, 'Content-Type': 'application/json' },
      ...(method === 'POST' ? { body: '{}' } : {}),
    });
    assert.equal(res.status, 401, `${method} ${path} deveria exigir auth`);
  }
});

// ─── CONFIG ──────────────────────────────────────────────────────────────────

test('config entrega a chave PÚBLICA e nunca a privada', async () => {
  const res = await get('/api/push/config');
  const body = JSON.parse(res.body);

  assert.equal(res.status, 200);
  assert.equal(body.enabled, true);
  assert.equal(body.publicKey, VAPID.publicKey);
  assert.ok(!res.body.includes(VAPID.privateKey), 'chave privada vazou na resposta');
});

test('config diz se o endpoint informado já está inscrito', async () => {
  saveSubscriptions([{ ...fakeSub('https://web.push.apple.com/conhecido'), createdAt: Date.now() }]);

  const conhecido = JSON.parse(
    (await get('/api/push/config?endpoint=' + encodeURIComponent('https://web.push.apple.com/conhecido'))).body);
  const outro = JSON.parse(
    (await get('/api/push/config?endpoint=' + encodeURIComponent('https://web.push.apple.com/outro'))).body);

  assert.equal(conhecido.subscribed, true);
  assert.equal(outro.subscribed, false);
});

test('config sem endpoint não afirma inscrição', async () => {
  assert.equal(JSON.parse((await get('/api/push/config')).body).subscribed, false);
});

// ─── SUBSCRIBE ───────────────────────────────────────────────────────────────

test('subscribe grava uma subscription válida', async () => {
  saveSubscriptions([]);
  const res = await post('/api/push/subscribe', fakeSub());

  assert.equal(res.status, 200);
  assert.deepEqual(loadSubscriptions().map(s => s.endpoint), ['https://web.push.apple.com/dispositivo']);
});

test('subscribe do mesmo aparelho não duplica', async () => {
  saveSubscriptions([]);
  await post('/api/push/subscribe', fakeSub());
  await post('/api/push/subscribe', fakeSub());
  assert.equal(loadSubscriptions().length, 1);
});

test('subscribe que espera o corpo não grava se a sessão for revogada nesse meio', async () => {
  saveSubscriptions([]);
  const sessao = await login(server.port);
  const endpoint = 'https://web.push.apple.com/revogado';
  const payload = Buffer.from(JSON.stringify(fakeSub(endpoint)));
  const corte = Math.ceil(payload.length / 2);
  const pendente = new Promise((resolve, reject) => {
    const r = http.request({
      hostname: '127.0.0.1', port: server.port, path: '/api/push/subscribe', method: 'POST',
      headers: { cookie: sessao, 'Content-Type': 'application/json', 'Content-Length': String(payload.length) },
    }, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode || 0, body }));
    });
    r.on('error', reject);
    r.write(payload.subarray(0, corte));
    // Dá tempo de o handler passar pela autenticação e parar na leitura do corpo.
    setTimeout(() => {
      req(server.port, '/api/sessions/revoke-all', { method: 'POST', headers: { cookie: sessao } })
        .then(() => { r.end(payload.subarray(corte)); }, reject);
    }, 100);
  });
  try {
    const res = await pendente;
    assert.equal(res.status, 401, 'a sessão revogada não vale mais no fim do corpo');
    assert.equal(JSON.parse(res.body).error, 'unauthorized');
    assert.deepEqual(loadSubscriptions(), [], 'a inscrição não pode sobreviver à revogação');
  } finally {
    saveSubscriptions([]);
    cookie = await login(server.port);
  }
});

test('subscribe recusa corpo malformado com 400', async () => {
  saveSubscriptions([]);
  const ruins = [
    {},
    { endpoint: 'http://inseguro.example/a', keys: fakeSub().keys },
    { endpoint: 'https://web.push.apple.com/a' },
    { endpoint: 'https://web.push.apple.com/a', keys: { p256dh: 'curto', auth: 'curto' } },
    fakeSub('https://127.0.0.1:8765/api/force-sync'),
    fakeSub('https://intranet.exemplo.com/a'),
  ];
  for (const corpo of ruins) {
    const res = await post('/api/push/subscribe', corpo);
    assert.equal(res.status, 400, `deveria recusar: ${JSON.stringify(corpo)}`);
  }
  assert.deepEqual(loadSubscriptions(), []);
});

// ─── UNSUBSCRIBE ─────────────────────────────────────────────────────────────

test('unsubscribe remove o aparelho', async () => {
  saveSubscriptions([]);
  await post('/api/push/subscribe', fakeSub());

  const res = await post('/api/push/unsubscribe', { endpoint: 'https://web.push.apple.com/dispositivo' });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).removed, true);
  assert.deepEqual(loadSubscriptions(), []);
});

test('unsubscribe de endpoint desconhecido responde 200 com removed:false', async () => {
  saveSubscriptions([]);
  const res = await post('/api/push/unsubscribe', { endpoint: 'https://web.push.apple.com/nunca' });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(res.body).removed, false);
});

test('unsubscribe sem endpoint responde 400', async () => {
  assert.equal((await post('/api/push/unsubscribe', {})).status, 400);
});

test('corpo JSON null responde 400 em unsubscribe e test', async () => {
  for (const path of ['/api/push/unsubscribe', '/api/push/test']) {
    assert.equal((await post(path, null)).status, 400, path);
  }
});

// ─── TESTE DE ENVIO ──────────────────────────────────────────────────────────

test('push/test sem Web Push configurado responde 400 explicando', async () => {
  const original = { ...config.webpush };
  Object.assign(config.webpush, { enable: false });
  try {
    const res = await post('/api/push/test', {});
    assert.equal(res.status, 400);
    assert.match(JSON.parse(res.body).error, /WEBPUSH_/);
  } finally {
    Object.assign(config.webpush, original);
  }
});

test('push/test sem aparelhos inscritos responde 200 com sent:0', async () => {
  saveSubscriptions([]);
  const res = await post('/api/push/test', { endpoint: 'https://web.push.apple.com/nunca' });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, sent: 0, failed: 0, pruned: 0 });
});

/** Push service local: registra os caminhos e responde o status por caminho. */
async function withPushService(statusFor, fn) {
  const paths = [];
  const service = http.createServer((request, response) => {
    paths.push(request.url);
    request.resume();
    request.on('end', () => { response.writeHead(statusFor(request.url)); response.end(); });
  });
  await new Promise(resolve => { service.listen(0, '127.0.0.1', () => resolve(undefined)); });
  const route = routePushToLocal(/** @type {any} */ (service.address()).port);
  try {
    await fn(paths);
  } finally {
    route.mock.restore();
    await new Promise(resolve => { service.close(() => resolve(undefined)); });
  }
}

const stored = (...endpoints) => endpoints.map(e => ({ ...fakeSub(e), createdAt: Date.now() }));

test('push/test envia só para a inscrição do aparelho que pediu', async () => {
  const mine = 'https://web.push.apple.com/meu';
  saveSubscriptions(stored('https://web.push.apple.com/alheio', mine));
  await withPushService(() => 201, async paths => {
    const res = await post('/api/push/test', { endpoint: mine });

    assert.deepEqual(JSON.parse(res.body), { ok: true, sent: 1, failed: 0, pruned: 0 });
    assert.deepEqual(paths, ['/meu']);
  });
});

test('push/test reporta a falha do aparelho atual mesmo que os outros entregassem', async () => {
  const mine = 'https://web.push.apple.com/meu';
  saveSubscriptions(stored('https://web.push.apple.com/alheio', mine));
  await withPushService(path => (path === '/meu' ? 403 : 201), async () => {
    const res = await post('/api/push/test', { endpoint: mine });
    assert.deepEqual(JSON.parse(res.body), { ok: true, sent: 0, failed: 1, pruned: 0 });
  });
});

test('push/test com endpoint não inscrito não envia nada', async () => {
  saveSubscriptions(stored('https://web.push.apple.com/alheio'));
  await withPushService(() => 201, async paths => {
    const res = await post('/api/push/test', { endpoint: 'https://web.push.apple.com/estranho' });

    assert.equal(JSON.parse(res.body).sent, 0);
    assert.deepEqual(paths, []);
  });
});

test('push/test sem endpoint responde 400', async () => {
  assert.equal((await post('/api/push/test', {})).status, 400);
  assert.equal((await post('/api/push/test', { endpoint: '' })).status, 400);
});

// ─── REVOGAR SESSÕES ─────────────────────────────────────────────────────────

test('revoke-all apaga também as inscrições Web Push (aparelho perdido)', async () => {
  saveSubscriptions([fakeSub('https://web.push.apple.com/perdido'), fakeSub('https://web.push.apple.com/outro')].map(s => ({ ...s, createdAt: Date.now() })));
  assert.equal(loadSubscriptions().length, 2);
  const res = await req(server.port, '/api/sessions/revoke-all', { method: 'POST', headers: { cookie } });
  assert.equal(res.status, 200);
  assert.deepEqual(loadSubscriptions(), []);
  cookie = await login(server.port);
});

test('revoke-all: falha ao limpar o push é reportada e permite tentar de novo', async () => {
  saveSubscriptions(stored('https://web.push.apple.com/perdido'));
  const outro = await login(server.port);
  // Um gatilho faz a gravação no banco falhar de verdade.
  getDb().exec(`CREATE TRIGGER falha_push BEFORE UPDATE ON documentos
    WHEN new.nome = 'push-subscriptions' BEGIN SELECT RAISE(ABORT, 'falha'); END`);
  let res;
  try {
    res = await req(server.port, '/api/sessions/revoke-all', { method: 'POST', headers: { cookie } });
  } finally {
    getDb().exec('DROP TRIGGER falha_push');
  }

  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, pushCleared: false });
  assert.equal(res.headers['clear-site-data'], undefined);
  for (const antigo of [cookie, outro]) {
    assert.equal((await get('/api/push/config', { cookie: antigo })).status, 401);
  }

  cookie = String(res.headers['set-cookie']).split(';')[0];
  const retry = await req(server.port, '/api/sessions/revoke-all', { method: 'POST', headers: { cookie } });
  assert.deepEqual(JSON.parse(retry.body), { ok: true, pushCleared: true });
  assert.deepEqual(loadSubscriptions(), []);
  assert.equal((await get('/api/push/config')).status, 401);
  cookie = await login(server.port);
});
