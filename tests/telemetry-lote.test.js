'use strict';
// @ts-check
require('./_setup');

/**
 * Telemetria do aparelho (web/lib/telemetry.js) sem navegador: o que entra no
 * lote, quando ele sai e o que acontece com ele com o servidor fora.
 *
 * As medições de recurso são entregues pelo teste (`resourceTiming`), o estado
 * de alcance é anunciado como o web/app.js anuncia (`app:server`) e o relógio
 * é falso: a duração da queda é exata, não "pelo menos". A medição real do
 * navegador (Server-Timing, conexão, protocolo) fica em telemetry-browser.
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const T = require('../daemon/telemetry.js');
const { loadPage, ORIGIN } = require('./_page-vm-harness.js');

/**
 * Entrada de recurso como a do navegador.
 * @param {string} path
 * @param {{ms?: number, servidorMs?: number|null, nova?: boolean, respondeu?: boolean}} [o]
 */
function recurso(path, { ms = 120, servidorMs = 40, nova = false, respondeu = true } = {}) {
  return {
    name: ORIGIN + path, duration: ms, responseStart: respondeu ? 5 : 0,
    connectStart: nova ? 10 : 0, connectEnd: nova ? 32 : 0, nextHopProtocol: 'h2',
    serverTiming: servidorMs === null ? [] : [{ name: 'app', duration: servidorMs }],
  };
}

/** Sonda de alcance (`/api/health`): sem Server-Timing. @param {{nova?: boolean, respondeu?: boolean}} [o] */
const sonda = (o = {}) => recurso('/api/health', { ms: 50, servidorMs: null, ...o });

/** @param {import('node:test').TestContext} t */
function monta(t) {
  const alcance = { online: true };
  const page = loadPage(t, {
    shared: true,
    scripts: ['web/lib/telemetry.js'],
    now: '2026-08-01T12:00:00-03:00',
    globals: { serverReachable: () => alcance.online },
  });
  page.route(() => ({ status: 200, body: { ok: true } }));
  return {
    page,
    /** Lotes que saíram para o servidor. */
    lotes: () => page.requests.filter(r => r.url === '/api/telemetry').map(r => JSON.parse(r.body || 'null')),
    /** O web/app.js anuncia o estado de alcance. @param {'online'|'unreachable'|'no-network'} state */
    servidor(state) {
      alcance.online = state === 'online';
      page.window.dispatchEvent(new CustomEvent('app:server', { detail: { state } }));
    },
    /** Sondas que entraram no lote como conexão. */
    sondasContadas: () => page.window._telBatch.probe.newConn + page.window._telBatch.probe.reused,
  };
}

test('ao esconder o app sai um lote com rede × servidor, conexões, sonda, cache e tela', async (t) => {
  const { page, lotes } = monta(t);
  page.resourceTiming(
    recurso('/api/dashboard', { ms: 120, nova: true }),
    recurso('/api/dashboard', { ms: 200 }),
    sonda({ nova: true }),
  );
  page.window.telemetryNoteCache('/api/dashboard', true);
  page.window.location.pathname = '/dashboard';
  page.window.telemetryNotePaint(300, false);

  page.setVisibility('hidden');
  await page.settle();

  const enviados = lotes();
  assert.equal(enviados.length, 1, 'um lote ao esconder');
  const lote = enviados[0];
  assert.equal(lote.device, 'desktop');
  const dash = lote.client['/api/dashboard'];
  assert.equal(dash.total.n, 2);
  assert.equal(dash.net.n, dash.total.n);
  // O servidor declarou 40 ms em cada resposta: a rede é o total menos isso.
  assert.equal(dash.total.sumMs - dash.net.sumMs, 40 * dash.total.n);
  assert.deepEqual([dash.newConn, dash.reused], [1, 1]);
  assert.deepEqual(dash.protocols, { h2: 2 });
  assert.equal(lote.client['/api/health'], undefined, 'a sonda de alcance fica fora das rotas');
  assert.equal(lote.probe.newConn + lote.probe.reused, 1, 'a sonda entra como conexão');
  assert.equal(lote.probe.connect.n, lote.probe.newConn, 'handshake só das conexões novas');
  assert.deepEqual(lote.cache['/api/dashboard'], { hit: 1, miss: 0 }, 'acerto/erro de cache do Dashboard');
  assert.equal(lote.paint['/dashboard'].net.n, 1, 'tempo até a tela do Dashboard');
  assert.equal(page.localStorage.getItem('actualplus-telemetry'),
    JSON.stringify({
      client: {}, cache: {}, paint: {}, reach: { outages: 0, outageMs: 0, maxOutageMs: 0 },
      probe: { newConn: 0, reused: 0, connect: T.emptyHist() },
    }),
    'lote enviado sai do aparelho');
});

test('servidor fora guarda o lote, que sai na volta com a queda', async (t) => {
  const { page, lotes, servidor, sondasContadas } = monta(t);
  page.resourceTiming(sonda({ nova: true }));
  assert.equal(sondasContadas(), 1, 'a sonda que respondeu contou');
  page.resourceTiming(sonda());
  assert.equal(sondasContadas(), 2, 'cada sonda que respondeu conta uma vez');

  servidor('unreachable');
  page.resourceTiming(sonda({ respondeu: false }));
  assert.equal(sondasContadas(), 2, 'sonda que falhou não conta conexão');
  // Fora de alcance e depois sem rede no aparelho: continua a mesma queda.
  servidor('no-network');

  // A queda dura 250 ms com o app à vista; os 10 s escondido não contam.
  await page.tick(250);
  page.setVisibility('hidden');
  await page.settle();
  assert.deepEqual(lotes(), [], 'nada sai com o servidor fora');
  const guardado = JSON.parse(page.localStorage.getItem('actualplus-telemetry') || '{}');
  assert.equal(guardado.reach.outages, 1);
  assert.equal(guardado.reach.outageMs, 250);
  await page.tick(10_000);

  page.setVisibility('visible');
  await page.tick(100);
  servidor('online');
  await page.settle();
  const enviados = lotes();
  assert.equal(enviados.length, 1, 'o lote sai quando o servidor volta');
  assert.equal(enviados[0].reach.outages, 1, 'a queda é contada uma vez, apesar do app escondido no meio');
  assert.equal(enviados[0].reach.outageMs, 350, 'à vista antes e depois de esconder; escondido, não');
});
