'use strict';
// Modo demonstração: senha fixa sem troca obrigatória, integrações externas
// desligadas sem nenhuma chamada de rede, conexão com o orçamento travada e
// faixa de aviso no topo das telas.

const { writeParameters } = require('./_setup');

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = path.join(os.tmpdir(), `demo-modo-${process.pid}`);
process.env.ACTUALPLUS_DEMO = '1';
process.env.ACTUALPLUS_CACHE_DIR = TMP;
delete process.env.FRONTEND_PASSWORD_HASH;
fs.mkdirSync(TMP, { recursive: true });
writeParameters();
// O hash do teste vale para o login; no demo ele não pode exigir troca.
delete process.env.FRONTEND_PASSWORD_HASH;

const demo = require('../lib/demo.js');
const config = require('../config/config.js');
const { startTestServer, req, login } = require('./_http-helpers.js');

/** Conta requisições de rede disparadas durante o teste. */
let networkCalls = 0;
const realFetch = globalThis.fetch;
/** @type {typeof fetch} */
const contarRede = (input, init) => {
  networkCalls++;
  return realFetch(input, init);
};
globalThis.fetch = contarRede;

/** @type {{port: number, stop: () => Promise<void>}} */
let server;

before(async () => {
  // `startTestServer` define o hash do login e sobe o HTTP; no demo o hash não
  // reabre a troca obrigatória de senha.
  server = await startTestServer();
});

after(async () => {
  globalThis.fetch = realFetch;
  if (server) await server.stop();
});

test('o modo só liga pela variável explícita', () => {
  assert.equal(demo.enabled(), true);
  assert.equal(config.demo.enabled, true);
  const anterior = process.env.ACTUALPLUS_DEMO;
  delete process.env.ACTUALPLUS_DEMO;
  assert.equal(demo.enabled(), false);
  process.env.ACTUALPLUS_DEMO = anterior;
  assert.equal(demo.enabled(), true);
});

test('login entra direto, sem passar por /primeira-senha', async () => {
  assert.equal(config.frontend.mustChangePassword, false);
  const res = await req(server.port, '/login', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'password=testpass',
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.location, '/');
  assert.doesNotMatch(String(res.headers.location), /primeira-senha/);
});

test('/primeira-senha não existe no demo: manda para o login', async () => {
  const res = await req(server.port, '/primeira-senha');
  assert.equal(res.status, 302);
  assert.equal(res.headers.location, '/login');
});

test('/api/health se apresenta como demo, sem pedir setup', async () => {
  const res = await req(server.port, '/api/health');
  const body = JSON.parse(res.body);
  assert.equal(body.demo, true);
  assert.ok(!('setupNeeded' in body) || body.setupNeeded === false);
});

test('o login do demo mostra a senha fixa e o botão de preencher', async () => {
  const res = await req(server.port, '/login');
  assert.equal(res.status, 200);
  assert.match(res.body, /class="demo-access"/);
  assert.match(res.body, /class="demo-access-password">actualplus</);
  assert.match(res.body, /id="demo-fill"/);
  assert.match(res.body, /data-password="actualplus"/);
  assert.match(res.body, />Preencher</);
  const localeOriginal = config.localization.locale;
  config.localization.locale = 'en';
  try {
    const en = await req(server.port, '/login');
    assert.match(en.body, /Demo with fictional data/);
    assert.match(en.body, />Fill in</);
  } finally {
    config.localization.locale = localeOriginal;
  }
});

test('sem o modo demo, o login não traz o bloco de acesso', async () => {
  const anterior = process.env.ACTUALPLUS_DEMO;
  delete process.env.ACTUALPLUS_DEMO;
  try {
    const res = await req(server.port, '/login');
    assert.equal(res.status, 200);
    assert.doesNotMatch(res.body, /demo-access|id="demo-fill"/);
    assert.doesNotMatch(res.body, /actualplus/);
  } finally {
    process.env.ACTUALPLUS_DEMO = anterior;
  }
});

test('a faixa "Demonstração" aparece no topo das telas', async () => {
  const cookie = await login(server.port);
  const res = await req(server.port, '/contas', { headers: { Cookie: cookie } });
  assert.equal(res.status, 200);
  assert.match(res.body, /class="demo-banner"/);
  assert.match(res.body, /Demonstração — dados fictícios, redefinidos diariamente/);
  assert.match(res.body, /data-locale-text="demo:banner"/);
});

test('a Configuração mostra o aviso de função indisponível', async () => {
  const cookie = await login(server.port);
  const res = await req(server.port, '/configuracao', { headers: { Cookie: cookie } });
  assert.match(res.body, /class="demo-notice"/);
  assert.match(res.body, /Indisponível na demonstração/);
});

test('alterar o endereço do Actual Budget é recusado', async () => {
  const cookie = await login(server.port);
  const { loadParameters } = require('../lib/parameters.js');
  const atual = loadParameters().data;
  const enviado = { ...atual, actual: { ...atual.actual, serverUrl: 'http://outro:5006' } };
  const res = await req(server.port, '/api/config', {
    method: 'PUT',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify(enviado),
  });
  assert.equal(res.status, 400);
  const body = JSON.parse(res.body);
  assert.equal(body.ok, false);
  assert.match(JSON.stringify(body.errors), /demonstração/);
  // Nada foi gravado.
  assert.equal(loadParameters().data.actual.serverUrl, atual.actual.serverUrl);
});

test('nenhuma integração externa faz chamada de rede', async () => {
  const antes = networkCalls;
  const pluggy = require('../pluggy/api.js');
  await assert.rejects(() => pluggy._ensureApiKey(), /indisponível na demonstração/);
  await assert.rejects(
    () => require('../integrations/llm/index.js').llmRequest({ task: 'extract', system: 'x' }),
    /indisponível na demonstração/);
  await assert.rejects(
    () => require('../email/transport.js').send({ smtpHost: 'smtp.exemplo.com' }, { subject: 'x', html: '<p>x</p>', text: 'x' }),
    /indisponível na demonstração/);
  await assert.rejects(
    () => require('../integrations/webpush/index.js').sendWebPush(
      /** @type {any} */ ({ endpoint: 'https://push.exemplo.com/x', keys: { p256dh: 'a', auth: 'b' } }), {}),
    /indisponível na demonstração/);
  const broadcast = await require('../integrations/webpush/index.js').broadcastWebPush({ title: 'x' });
  assert.deepEqual(broadcast, { sent: 0, failed: 0, pruned: 0 });
  assert.equal(networkCalls, antes, 'modo demo disparou requisição de rede');
});

test('as rotas de Amazon e Mercado Livre respondem 503 de demonstração', async () => {
  const cookie = await login(server.port);
  for (const rota of ['/api/integrations/amazon/status', '/api/integrations/mercado-livre/status']) {
    const res = await req(server.port, rota, { headers: { Cookie: cookie } });
    assert.equal(res.status, 503, rota);
    assert.equal(JSON.parse(res.body).error, 'demo_unavailable', rota);
  }
});

test('o Pergunte se anuncia indisponível em vez de pedir chave', async () => {
  const cookie = await login(server.port);
  const res = await req(server.port, '/api/pergunte/status', { headers: { Cookie: cookie } });
  const body = JSON.parse(res.body);
  assert.equal(body.ok, true);
  assert.equal(body.demo, true);
  assert.equal(body.configured, false);
});

test('sem a variável, nada do modo demo aparece', async () => {
  const anterior = process.env.ACTUALPLUS_DEMO;
  delete process.env.ACTUALPLUS_DEMO;
  try {
    const chrome = require('../daemon/chrome.js');
    const html = chrome.renderChrome({
      pageKey: 'contas', title: 'Actual+', pageTitle: 'Contas', scripts: [], content: '<div></div>',
    });
    assert.doesNotMatch(html, /demo-banner|demo-notice/);
  } finally {
    process.env.ACTUALPLUS_DEMO = anterior;
  }
});
