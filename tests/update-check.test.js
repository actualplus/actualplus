'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { createNotificationHistory } = require('../lib/notification-history.js');
const { loadState, saveState } = require('../lib/state.js');
const { setUpdateNotice } = require('../lib/preferences.js');
const { forget, tamper } = require('./_documentos');
const update = require('../lib/update-check.js');

const DAY = 24 * 60 * 60 * 1000;
const START = new Date('2026-12-24T12:00:00Z');
const after = days => new Date(START.getTime() + days * DAY);

function newHistory() {
  const db = new Database(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations', '002-notificacoes.sql'), 'utf8'));
  return createNotificationHistory({
    db, filePath: path.join(os.tmpdir(), 'sem-historico-legado.json'), now: () => START,
  });
}

/** GitHub simulado: `reply.tag` pode mudar entre chamadas. */
function fakeGitHub(tag) {
  const reply = { tag, calls: 0, status: 200, error: /** @type {Error|null} */ (null) };
  const fetchImpl = /** @type {any} */ (async () => {
    reply.calls++;
    if (reply.error) throw reply.error;
    return {
      ok: reply.status === 200,
      status: reply.status,
      json: async () => ({
        tag_name: reply.tag,
        html_url: `https://github.com/actualplus/actualplus/releases/tag/${reply.tag}`,
      }),
    };
  });
  return { reply, fetchImpl };
}

function setup(tag, current = '2026.12.23') {
  saveState({ updateCheck: undefined });
  forget('preferences');
  const history = newHistory();
  const github = fakeGitHub(tag);
  const warnings = [];
  const run = (days = 0, version = current) => update.checkForUpdate({
    now: after(days), current: version, history, fetchImpl: github.fetchImpl,
    onWarning: message => warnings.push(message),
  });
  return { history, reply: github.reply, warnings, run };
}

test('compara versões pelos componentes numéricos', () => {
  assert.equal(update.compareVersions('2026.12.23.2', '2026.12.23'), 1);
  assert.equal(update.compareVersions('2026.12.23', '2026.12.9'), 1);
  assert.equal(update.compareVersions('v2026.12.23', '2026.12.23'), 0);
  assert.equal(update.compareVersions('2026.12.23', '2027.01.01'), -1);
  assert.equal(update.compareVersions('2026.12.23', '1.0.0'), null);
});

test('um aviso por tag, sem repetir a cada consulta, informativo e apontando para o Sobre', async () => {
  const { history, run } = setup('v2026.12.24');
  await run(0);
  const [first] = history.list().items;
  history.markRead([first.id]);
  await run(1);
  await run(2);
  const { items, unread } = history.list();
  assert.equal(items.length, 1);
  assert.equal(unread, 0);
  assert.equal(items[0].tone, 'info');
  assert.equal(items[0].href, '/sobre');
  assert.match(items[0].title, /v2026\.12\.24/);
  assert.deepEqual(items[0].channels, []);
});

test('versão que supera outra não lida substitui o aviso; a lida permanece', async () => {
  const { history, reply, run } = setup('v2026.12.24');
  await run(0);
  reply.tag = 'v2026.12.25';
  await run(1);
  assert.deepEqual(history.list().items.map(item => item.key), ['update:available:2026.12.25']);
  history.markAllRead();
  reply.tag = 'v2026.12.26';
  await run(2);
  assert.equal(history.list().total, 2);
  assert.equal(history.list().unread, 1);
});

test('depois de atualizar, o aviso não lido fica lido e resolvido', async () => {
  const { history, run } = setup('v2026.12.24');
  await run(0);
  await run(0, '2026.12.24');
  const { items, unread } = history.list();
  assert.equal(unread, 0);
  assert.ok(items[0].resolvedAt);
});

for (const [name, tag, current] of [
  ['igual', 'v2026.12.23', '2026.12.23'],
  ['antiga', 'v2026.12.22', '2026.12.23'],
  ['instalada fora do formato', 'v2026.12.24', '1.0.0'],
]) {
  test(`sem aviso com versão ${name}`, async () => {
    const { history, run } = setup(tag, current);
    await run(0);
    assert.equal(history.list().total, 0);
  });
}

test('falha de rede, limite e resposta inesperada só geram log e esperam o dia seguinte', async () => {
  const { history, reply, warnings, run } = setup('v2026.12.24');
  reply.error = new Error('rede fora');
  await run(0);
  reply.error = null;
  await run(0.5);
  assert.equal(reply.calls, 1);
  reply.status = 403;
  await run(1);
  reply.status = 200;
  reply.tag = 'nightly';
  await run(2);
  assert.equal(warnings.length, 3);
  assert.equal(history.list().total, 0);
  assert.equal(update.updateStatus('2026.12.23').available, null);
});

test('no máximo uma consulta por dia, inclusive após reinício (estado persistido)', async () => {
  const { reply, run } = setup('v2026.12.24');
  await run(0);
  await run(0.99);
  assert.equal(reply.calls, 1);
  assert.equal(loadState().updateCheck.attemptedAt, START.toISOString());
  await run(1);
  assert.equal(reply.calls, 2);
});

test('sem preferência gravada a consulta vem ligada', async () => {
  const { reply, run } = setup('v2026.12.24');
  await run(0);
  assert.equal(reply.calls, 1);
  assert.equal(update.updateStatus('2026.12.23').enabled, true);
});

test('preferência inválida deixa a consulta ligada', async () => {
  for (const value of [null, 0, '', 'false', 'off', {}]) {
    const { reply, run } = setup('v2026.12.24');
    tamper('preferences', JSON.stringify({ avisarVersaoNova: value }));
    await run(0);
    assert.equal(reply.calls, 1, `valor ${JSON.stringify(value)}`);
  }
});

test('desligada não chama a rede e o dado do Sobre diz isso; religar volta a consultar', async () => {
  const { history, reply, run } = setup('v2026.12.24');
  setUpdateNotice(false);
  await run(0);
  assert.equal(reply.calls, 0);
  assert.equal(history.list().total, 0);
  assert.deepEqual(update.updateStatus('2026.12.23'), {
    enabled: false, current: '2026.12.23', latest: null, url: null,
    checkedAt: null, available: null,
  });
  setUpdateNotice(true);
  await run(0);
  assert.equal(reply.calls, 1);
  assert.equal(history.list().total, 1);
});

test('o dado do Sobre traz versões, link das notas e horário da consulta', async () => {
  const { run } = setup('v2026.12.24');
  await run(0);
  assert.deepEqual(update.updateStatus('2026.12.23'), {
    enabled: true,
    current: '2026.12.23',
    latest: '2026.12.24',
    url: 'https://github.com/actualplus/actualplus/releases/tag/v2026.12.24',
    checkedAt: START.toISOString(),
    available: true,
  });
});
