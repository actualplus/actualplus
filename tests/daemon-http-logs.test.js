'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const os       = require('os');
const path     = require('path');
const fs       = require('fs');

const TMP = path.join(os.tmpdir(), `http-logs-test-${process.pid}`);
fs.mkdirSync(TMP, { recursive: true });
process.env.ACTUALPLUS_CACHE_DIR = TMP;

const { startTestServer, req, login } = require('./_http-helpers.js');
const journal = require('../daemon/journal.js');

const CURSOR = 's=89c613c986394e129a461adc4bcadc90;i=aa880;b=f67f168b2782447d88d297e6d2b33a0e;'
  + 'm=4637a01e82d;t=65c8fb0d0fbf3;x=d2dfac1ab941d2fc';

async function comJournal(over, fn) {
  const antes = { journalUnit: journal.journalUnit, readJournal: journal.readJournal };
  Object.assign(journal, over);
  try { return await fn(); } finally { Object.assign(journal, antes); }
}

test('GET /api/logs: 401 sem sessão', async () => {
  const { port, stop } = await startTestServer();
  try {
    assert.equal((await req(port, '/api/logs')).status, 401);
  } finally { await stop(); }
});

test('GET /api/logs: 400 para parâmetro inválido, sem tocar o journal', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    let chamou = false;
    await comJournal({ readJournal: async () => { chamou = true; return {}; } }, async () => {
      for (const qs of ['?limit=0', '?level=x', '?before=--grep%3Dx']) {
        const r = await req(port, `/api/logs${qs}`, { headers: { Cookie: cookie } });
        assert.equal(r.status, 400, qs);
        const b = JSON.parse(r.body);
        assert.equal(b.ok, false);
        assert.equal(typeof b.error, 'string');
      }
    });
    assert.equal(chamou, false);
  } finally { await stop(); }
});

test('GET /api/logs: 200 repassa os parâmetros validados e a forma do resultado', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    let recebido;
    const entries = [{ cursor: CURSOR, message: 'ok' }];
    await comJournal({
      journalUnit: () => 'actualplus.service',
      readJournal: async (p) => { recebido = p; return { available: true, entries, hasMore: true }; },
    }, async () => {
      const r = await req(port, `/api/logs?limit=50&level=avisos&q=erro&before=${encodeURIComponent(CURSOR)}`,
        { headers: { Cookie: cookie } });
      assert.equal(r.status, 200);
      assert.deepEqual(JSON.parse(r.body), { ok: true, available: true, entries, hasMore: true });
    });
    assert.deepEqual(recebido, {
      unit: 'actualplus.service', limit: 50, level: 'avisos', before: CURSOR, q: 'erro', query: 'erro',
    });
  } finally { await stop(); }
});

test('GET /api/logs: fora do systemd responde 200 available:false', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    await comJournal({ journalUnit: () => null }, async () => {
      const r = await req(port, '/api/logs', {
        headers: { Cookie: cookie, 'accept-language': 'pt-BR' },
      });
      assert.equal(r.status, 200);
      assert.deepEqual(JSON.parse(r.body), {
        ok: true, available: false,
        reason: 'O daemon não roda sob o systemd.',
        reasonCode: 'noSystemd',
        reasonKey: 'sobre:logs.reason.noSystemd',
      });
    });
  } finally { await stop(); }
});

test('GET /api/logs: respostas não entram no cache HTTP', async () => {
  // Falha enquanto registros operacionais saem sem Cache-Control e o service worker repassa a resposta.
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    await comJournal({
      journalUnit: () => 'actualplus.service',
      readJournal: async () => ({ available: true, entries: [], hasMore: false }),
    }, async () => {
      const ok = await req(port, '/api/logs', { headers: { Cookie: cookie } });
      assert.equal(ok.status, 200);
      assert.equal(ok.headers['cache-control'], 'no-store');
    });
    await comJournal({
      journalUnit: () => 'actualplus.service',
      readJournal: async () => { throw new Error('falhou'); },
    }, async () => {
      const erro = await req(port, '/api/logs', { headers: { Cookie: cookie } });
      assert.equal(erro.status, 502);
      assert.equal(erro.headers['cache-control'], 'no-store');
    });
  } finally { await stop(); }
});

test('GET /api/logs: falha de leitura vira 502 com mensagem curta, sem vazar detalhe', async () => {
  const { port, stop } = await startTestServer();
  try {
    const cookie = await login(port);
    await comJournal({
      journalUnit: () => 'x.service',
      readJournal: async () => { throw new Error('journalctl saiu com código 1: /caminho/secreto'); },
    }, async () => {
      const r = await req(port, '/api/logs', { headers: { Cookie: cookie } });
      assert.equal(r.status, 502);
      const b = JSON.parse(r.body);
      assert.equal(b.ok, false);
      assert.ok(!b.error.includes('/caminho/secreto'));
    });
  } finally { await stop(); }
});
