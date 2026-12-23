'use strict';
require('./_setup');

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const { startTestServer, req, login } = require('./_http-helpers.js');
const history = require('../lib/notification-history.js');
const { getDb } = require('../lib/db.js');

/** @type {{port: number, stop: () => Promise<void>}} */ let server;
/** @type {string} */ let cookie;

before(async () => {
  server = await startTestServer();
  cookie = await login(server.port);
});

after(async () => {
  await server.stop();
});

beforeEach(() => {
  const db = getDb();
  db.prepare('DELETE FROM notificacoes').run();
  db.prepare("DELETE FROM importacoes_legado WHERE nome = 'notificacoes'").run();
  fs.rmSync(history.filePath, { force: true });
});

/** @param {string} path @param {object} body */
const post = (path, body, headers = {}) => req(server.port, path, {
  method: 'POST',
  headers: { cookie, 'Content-Type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

const get = (path, headers = {}) => req(server.port, path, { headers: { cookie, ...headers } });

const json = (/** @type {{body: string}} */ res) => JSON.parse(res.body);

test('rotas do histórico exigem sessão', async () => {
  for (const [method, path] of [
    ['GET', '/api/notificacoes'],
    ['POST', '/api/notificacoes/ler'],
    ['POST', '/api/notificacoes/ui'],
  ]) {
    const res = await req(server.port, path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(method === 'POST' ? { body: '{}' } : {}),
    });
    assert.equal(res.status, 401, `${method} ${path} deveria exigir auth`);
  }
});

test('aviso local entra em lote, nasce lido e não guarda link nem finanças', async () => {
  const res = await post('/api/notificacoes/ui', {
    events: [
      { tone: 'ok', text: 'Configuração salva.' },
      { tone: 'error', text: 'Erro ao salvar R$ 1.234,56; fale com fulano@exemplo.com' },
      { tone: 'error', text: 'Erro ao salvar R$ 1.234,56; fale com fulano@exemplo.com' },
    ],
    href: 'javascript:alert(1)',
  });
  assert.equal(res.status, 200);

  const resposta = await get('/api/notificacoes');
  assert.equal(resposta.status, 200);
  const lista = json(resposta);
  assert.equal(lista.ok, true);
  assert.equal(lista.unread, 0, 'confirmação/erro rotineiro nasce lido');
  assert.equal(lista.items.length, 2, 'mensagem repetida no mesmo lote não duplica');
  for (const item of lista.items) {
    assert.equal(item.href, null, 'aviso da interface não aceita link do cliente');
    assert.equal(item.channels[0], 'ui');
    assert.doesNotMatch(item.title, /1\.234,56|fulano@exemplo\.com/);
  }
});

test('lista pagina, marca uma e todas como lidas', async () => {
  for (let i = 0; i < 5; i++) {
    await post('/api/notificacoes/ui', { events: [{ tone: 'ok', text: `Mensagem ${i}` }] });
  }
  const p1 = json(await get('/api/notificacoes?limit=2'));
  assert.equal(p1.items.length, 2);
  assert.ok(p1.nextCursor);

  const p2 = json(await get(`/api/notificacoes?limit=2&cursor=${encodeURIComponent(p1.nextCursor)}`));
  assert.equal(p2.items.length, 2);
  assert.notEqual(p2.items[0].id, p1.items[0].id);

  // Avisos locais nascem lidos; uma entrega real (push/e-mail) é que fica pendente.
  history.record({ key: 'push:teste', kind: 'push', tone: 'warn', title: 'Push de teste', channel: 'push' });
  history.record({ key: 'email:teste', kind: 'report', tone: 'ok', title: 'Relatório de teste', channel: 'email' });
  let lista = json(await get('/api/notificacoes'));
  assert.equal(lista.unread, 2);
  const pendentes = lista.items.filter(item => !item.readAt);
  assert.equal(pendentes.length, 2);

  const um = json(await post('/api/notificacoes/ler', { ids: [pendentes[0].id] }));
  assert.equal(um.ok, true);
  assert.equal(um.unread, 1);

  const todos = json(await post('/api/notificacoes/ler', { all: true }));
  assert.equal(todos.ok, true);
  assert.equal(todos.unread, 0);
  lista = json(await get('/api/notificacoes'));
  assert.equal(lista.unread, 0);
});

test('lote de avisos é limitado e entrada inválida recebe 400', async () => {
  const grande = Array.from({ length: 30 }, (_, i) => ({ tone: 'ok', text: `Aviso ${i}` }));
  const res = await post('/api/notificacoes/ui', { events: grande });
  assert.equal(res.status, 200);
  assert.ok(json(res).recorded <= 20);
  assert.ok(json(await get('/api/notificacoes?limit=50')).items.length <= 20);

  const invalido = await post('/api/notificacoes/ui', { events: 'nope' });
  assert.equal(invalido.status, 400);
  assert.equal(json(invalido).ok, false);

  const idsInvalido = await post('/api/notificacoes/ler', { ids: 'nope' });
  assert.equal(idsInvalido.status, 400);
});

test('limite da paginação é limitado pelo servidor', async () => {
  for (let i = 0; i < 3; i++) {
    history.record({ key: 'p:' + i, kind: 'push', tone: 'warn', title: 'Push ' + i, channel: 'push' });
  }
  assert.equal(json(await get('/api/notificacoes?limit=999')).items.length, 3);
  assert.equal(json(await get('/api/notificacoes?limit=0')).items.length, 3);
  assert.equal(json(await get('/api/notificacoes?limit=abc')).items.length, 3);
});

test('eventos gravados pelo pipeline aparecem com canal, destino e estado', async () => {
  const { createLocaleContext } = require('../lib/i18n.js');
  const events = require('../lib/notification-events.js');
  const context = createLocaleContext('pt-BR');
  history.record({ ...events.reportEvent('daily', { context, date: '2026-11-22' }), channel: 'email' });
  history.record({ ...events.alertEvent('overdue', context), channel: 'push' });

  const lista = json(await get('/api/notificacoes'));
  assert.equal(lista.items.length, 2);
  const push = lista.items.find(item => item.channels.includes('push'));
  const email = lista.items.find(item => item.channels.includes('email'));
  assert.equal(push.key, 'alert:type:overdue');
  assert.equal(push.href, '/');
  assert.equal(email.key, 'report:daily:2026-11-22');
  assert.equal(email.href, '/');
  assert.ok(push.readAt === null);
});
