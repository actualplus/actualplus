'use strict';
// @ts-check
require('./_setup');

// Server-Timing de /api/agendamentos: a projeção e o payload síncrono saem em
// métricas separadas, só com nomes e durações (sem nomes ou valores do banco).

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, req, login } = require('./_http-helpers.js');

test('GET /api/agendamentos informa projeção e payload separados no Server-Timing', async (t) => {
  const agendamentos = require('../actual/agendamentos.js');
  const original = agendamentos.fetchSchedulesPageProjected;
  let builds = 0;
  agendamentos.fetchSchedulesPageProjected = async (_now, _getDates, timings) => {
    builds++;
    if (timings) { timings.projectionMs = 12.3; timings.payloadMs = 4.5; }
    const fixture = {
      asOf: '2026-10-20',
      monthlyCost: 0,
      monthlyIncome: 0,
      byPillar: { fixed: 0, guiltFree: 0, other: 0 },
      months: [],
      items: [{ id: 'secreto', name: 'Nome Pessoal Secreto', direction: 'out', pillar: 'fixed' }],
      completed: [],
    };
    // Este stub só exercita os cabeçalhos, sem projetar ocorrências.
    return /** @type {Awaited<ReturnType<typeof original>>} */ (/** @type {unknown} */ (fixture));
  };
  t.after(() => { agendamentos.fetchSchedulesPageProjected = original; });

  const server = await startTestServer();
  t.after(server.stop);
  const cookie = await login(server.port);
  const primeira = await req(server.port, '/api/agendamentos', { headers: { cookie } });
  assert.equal(primeira.status, 200);
  const timing = String(primeira.headers['server-timing']);
  assert.match(timing, /^app;dur=\d+(\.\d+)?, projection;dur=12\.3, payload;dur=4\.5$/);
  assert.doesNotMatch(timing, /secreto|Nome Pessoal/i, 'o cabeçalho não leva dado pessoal');
  assert.equal(builds, 1);

  const segunda = await req(server.port, '/api/agendamentos', { headers: { cookie } });
  assert.equal(segunda.status, 200);
  assert.match(String(segunda.headers['server-timing']),
    /^app;dur=\d+(\.\d+)?, projection;dur=0\.0, payload;dur=0\.0$/, 'resposta guardada não refaz as etapas');
  assert.equal(builds, 1);
});
