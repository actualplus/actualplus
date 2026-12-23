'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { instantBackoff } = require('./_timers.js');
const http     = require('http');
const crypto   = require('crypto');

const config = require('../config/config.js');
const { request } = require('../lib/utils.js');
const { routePushToLocal } = require('./_push-transport.js');
const { generateVapidKeys } = require('../integrations/webpush/vapid.js');
const { saveSubscriptions, loadSubscriptions } = require('../integrations/webpush/store.js');
const { sendWebPush, broadcastWebPush, isConfigured, _endpointHost } =
  require('../integrations/webpush/index.js');

const VAPID = generateVapidKeys();
// Destino de um push service suportado; o transporte é desviado para o servidor local.
const PUSH = 'https://fcm.googleapis.com';

/**
 * Servidor que registra o que recebeu e responde o status pedido.
 * @param {(req: http.IncomingMessage) => number} statusFor
 */
async function withServer(statusFor, fn) {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      received.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(statusFor(req));
      res.end();
    });
  });
  await new Promise(resolve => { server.listen(0, '127.0.0.1', () => resolve(undefined)); });
  const { port } = /** @type {any} */ (server.address());
  const route = routePushToLocal(port);
  try {
    return await fn({ port, received, base: `http://127.0.0.1:${port}`, push: PUSH });
  } finally {
    route.mock.restore();
    await new Promise(resolve => { server.close(() => resolve(undefined)); });
  }
}

function fakeSub(endpoint) {
  return {
    endpoint,
    keys: {
      p256dh: crypto.createECDH('prime256v1').generateKeys().toString('base64url'),
      auth:   crypto.randomBytes(16).toString('base64url'),
    },
    createdAt: Date.now(),
  };
}

function configureWebPush(overrides = {}) {
  Object.assign(config.webpush, {
    enable: true, publicKey: VAPID.publicKey, privateKey: VAPID.privateKey,
    subject: 'mailto:teste@exemplo.com', detail: 'full', ...overrides,
  });
}

// ─── REGRESSÃO: Buffer no request() ──────────────────────────────────────────
// _requestOnce fazia JSON.stringify em qualquer body não-string, então um
// Buffer virava {"type":"Buffer","data":[…]}. O destino respondia 201 e a
// mensagem chegava corrompida — falha silenciosa, do pior tipo.

test('request(): Buffer chega byte a byte, sem virar JSON', async () => {
  const payload = crypto.randomBytes(256);
  await withServer(() => 200, async ({ base, received }) => {
    await request(base + '/bin', { method: 'POST' }, payload);
    assert.deepEqual(received[0].body, payload);
  });
});

test('request(): Content-Length de Buffer é o tamanho em bytes, não em chars', async () => {
  // 'é' em UTF-8 são 2 bytes. Content-Length errado trunca o corpo no destino.
  const payload = Buffer.from('é'.repeat(50), 'utf8');
  await withServer(() => 200, async ({ base, received }) => {
    await request(base + '/bin', { method: 'POST' }, payload);
    assert.equal(Number(received[0].headers['content-length']), 100);
    assert.equal(received[0].body.length, 100);
  });
});

test('request(): objeto continua virando JSON (comportamento preservado)', async () => {
  await withServer(() => 200, async ({ base, received }) => {
    await request(base + '/json', { method: 'POST' }, { a: 1 });
    assert.equal(received[0].body.toString(), '{"a":1}');
    assert.match(received[0].headers['content-type'], /application\/json/);
  });
});

test('request(): string continua sendo enviada crua', async () => {
  await withServer(() => 200, async ({ base, received }) => {
    await request(base + '/txt', { method: 'POST' }, 'texto puro');
    assert.equal(received[0].body.toString(), 'texto puro');
  });
});

test('request(): sem body não manda Content-Length', async () => {
  await withServer(() => 200, async ({ base, received }) => {
    await request(base + '/get');
    assert.equal(received[0].headers['content-length'], undefined);
  });
});

// ─── ENVIO ───────────────────────────────────────────────────────────────────

test('sendWebPush: headers exigidos pelo push service', async () => {
  configureWebPush();
  await withServer(() => 201, async ({ push, received }) => {
    const res = await sendWebPush(fakeSub(push + '/push/dispositivo'), { title: 'oi' });

    assert.equal(res.ok, true);
    assert.equal(res.status, 201);

    const { headers, body } = received[0];
    assert.equal(headers['content-encoding'], 'aes128gcm');
    assert.equal(headers['content-type'], 'application/octet-stream');
    assert.equal(headers['ttl'], String(4 * 60 * 60));
    assert.match(headers['authorization'], /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
    assert.equal(Number(headers['content-length']), body.length);
  });
});

test('sendWebPush: o corpo é o payload cifrado, não JSON em claro', async () => {
  configureWebPush();
  await withServer(() => 201, async ({ push, received }) => {
    await sendWebPush(fakeSub(push + '/push/x'), { title: 'segredo', body: 'R$ 1.234,56' });

    const { body } = received[0];
    assert.ok(!body.toString('utf8').includes('segredo'), 'plaintext vazou no corpo');
    assert.ok(!body.toString('utf8').includes('1.234,56'), 'valor vazou no corpo');
    // Header aes128gcm: salt(16) + rs(4) + idlen(1) + chave pública(65).
    assert.equal(body.readUInt32BE(16), 4096);
    assert.equal(body.readUInt8(20), 65);
  });
});

test('sendWebPush: 4xx que não é 404/410 conta como falha, não como morte', async () => {
  configureWebPush();
  await withServer(() => 429, async ({ push }) => {
    const res = await sendWebPush(fakeSub(push + '/push/x'), { title: 'oi' });
    assert.deepEqual(res, { ok: false, status: 429, gone: false });
  });
});

// ─── BROADCAST E PODA ────────────────────────────────────────────────────────

test('broadcastWebPush: entrega a todos os aparelhos inscritos', async () => {
  configureWebPush();
  await withServer(() => 201, async ({ push, received }) => {
    saveSubscriptions([fakeSub(push + '/iphone'), fakeSub(push + '/ipad')]);
    const result = await broadcastWebPush({ title: 'oi' });

    assert.deepEqual(result, { sent: 2, failed: 0, pruned: 0 });
    assert.deepEqual(received.map(r => r.url).sort(), ['/ipad', '/iphone']);
  });
});

test('broadcastWebPush: cada aparelho recebe cifra própria', async () => {
  // Mesmo payload, chaves diferentes: dois corpos idênticos significariam que
  // a cifra ignorou a subscription.
  configureWebPush();
  await withServer(() => 201, async ({ push, received }) => {
    saveSubscriptions([fakeSub(push + '/a'), fakeSub(push + '/b')]);
    await broadcastWebPush({ title: 'oi' });
    assert.notDeepEqual(received[0].body, received[1].body);
  });
});

test('broadcastWebPush: 410 poda a subscription do arquivo', async () => {
  configureWebPush();
  await withServer(req => (req.url === '/morto' ? 410 : 201), async ({ push }) => {
    saveSubscriptions([fakeSub(push + '/morto'), fakeSub(push + '/vivo')]);
    const result = await broadcastWebPush({ title: 'oi' });

    assert.deepEqual(result, { sent: 1, failed: 0, pruned: 1 });
    assert.deepEqual(loadSubscriptions().map(s => s.endpoint), [push + '/vivo']);
  });
});

test('broadcastWebPush: 404 também poda (endpoint rotacionado)', async () => {
  configureWebPush();
  await withServer(() => 404, async ({ push }) => {
    saveSubscriptions([fakeSub(push + '/sumiu')]);
    assert.equal((await broadcastWebPush({ title: 'oi' })).pruned, 1);
    assert.deepEqual(loadSubscriptions(), []);
  });
});

test('broadcastWebPush: 500 NÃO poda — falha transitória não mata aparelho', async () => {
  configureWebPush();
  await withServer(() => 500, async ({ push }) => {
    const result = await broadcastWebPush({ title: 'oi' });
    saveSubscriptions([fakeSub(push + '/instavel')]);
    void result;

    const again = await broadcastWebPush({ title: 'oi' });
    assert.deepEqual(again, { sent: 0, failed: 1, pruned: 0 });
    assert.equal(loadSubscriptions().length, 1);
  });
});

test('broadcastWebPush: aparelho inalcançável não derruba os demais', async t => {
  // Push é acessório: uma exceção de rede não pode custar o tick nem os outros
  // aparelhos. O endpoint morto vem primeiro de propósito.
  instantBackoff(t); // a conexão recusada retenta com 2s + 4s reais
  configureWebPush();
  await withServer(() => 201, async ({ push, received }) => {
    saveSubscriptions([fakeSub(push + '/off'), fakeSub(push + '/vivo')]);
    const result = await broadcastWebPush({ title: 'oi' });

    assert.equal(result.sent, 1);
    assert.equal(result.failed, 1);
    assert.equal(received.length, 1);
  });
});

test('broadcastWebPush: sem inscritos é no-op silencioso', async () => {
  configureWebPush();
  saveSubscriptions([]);
  assert.deepEqual(await broadcastWebPush({ title: 'oi' }), { sent: 0, failed: 0, pruned: 0 });
});

// ─── DESTINOS NÃO SUPORTADOS ─────────────────────────────────────────────────

test('sendWebPush: destino fora dos push services não recebe requisição', async () => {
  configureWebPush();
  await withServer(() => 201, async ({ received }) => {
    const res = await sendWebPush(fakeSub('https://intranet.exemplo.com/alvo'), { title: 'oi' });

    assert.deepEqual(res, { ok: false, status: 0, gone: true, blocked: true });
    assert.equal(received.length, 0);
  });
});

test('broadcastWebPush: inscrição gravada fora da lista é podada, sem envio', async () => {
  configureWebPush();
  await withServer(() => 201, async ({ push, received }) => {
    saveSubscriptions([fakeSub('https://127.0.0.1/interno'), fakeSub(push + '/vivo')]);
    const result = await broadcastWebPush({ title: 'oi' });

    assert.deepEqual(result, { sent: 1, failed: 0, pruned: 1 });
    assert.deepEqual(received.map(r => r.url), ['/vivo']);
    assert.deepEqual(loadSubscriptions().map(s => s.endpoint), [push + '/vivo']);
  });
});

test('broadcastWebPush: com endpoint, entrega só àquela inscrição', async () => {
  configureWebPush();
  await withServer(() => 201, async ({ push, received }) => {
    saveSubscriptions([fakeSub(push + '/iphone'), fakeSub(push + '/ipad')]);
    const result = await broadcastWebPush({ title: 'oi' }, { endpoint: push + '/ipad' });

    assert.deepEqual(result, { sent: 1, failed: 0, pruned: 0 });
    assert.deepEqual(received.map(r => r.url), ['/ipad']);
  });
});

// ─── CONFIGURAÇÃO ────────────────────────────────────────────────────────────

test('isConfigured: exige enable e o par VAPID completo', () => {
  configureWebPush();
  assert.equal(isConfigured(), true);

  for (const missing of [{ enable: false }, { publicKey: '' }, { privateKey: '' }, { subject: '' }]) {
    configureWebPush(missing);
    assert.equal(isConfigured(), false, `deveria ser false com ${JSON.stringify(missing)}`);
  }
  configureWebPush();
});

test('_endpointHost: log usa só o host — o endpoint inteiro é segredo do aparelho', () => {
  assert.equal(_endpointHost('https://web.push.apple.com/QK9s?token=segredo'), 'web.push.apple.com');
  assert.equal(_endpointHost('nem url'), 'endpoint inválido');
});
