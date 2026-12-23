'use strict';
require('./_setup');
const test   = require('node:test');
const assert = require('node:assert/strict');

const {
  planNextWake,
  computeNextWake,
  offlineRetryDelayMs,
  OFFLINE_RETRY_LADDER_MIN,
  _nextWindow,
} = require('../daemon/scheduler.js');

// ─── _nextWindow ──────────────────────────────────────────────────────────────

test('_nextWindow: 06:30 → hoje 07:00', () => {
  const now = new Date(2026, 4, 25, 6, 30);
  const r   = _nextWindow(now);
  assert.equal(r.getDate(), 25);
  assert.equal(r.getHours(), 7);
  assert.equal(r.getMinutes(), 0);
});

test('_nextWindow: 07:00 exato → hoje 13:00', () => {
  const now = new Date(2026, 4, 25, 7, 0);
  const r   = _nextWindow(now);
  assert.equal(r.getDate(), 25);
  assert.equal(r.getHours(), 13);
});

test('_nextWindow: 08:00 → hoje 13:00', () => {
  const now = new Date(2026, 4, 25, 8, 0);
  const r   = _nextWindow(now);
  assert.equal(r.getDate(), 25);
  assert.equal(r.getHours(), 13);
});

test('_nextWindow: 13:00 exato → hoje 19:00', () => {
  const now = new Date(2026, 4, 25, 13, 0);
  const r   = _nextWindow(now);
  assert.equal(r.getDate(), 25);
  assert.equal(r.getHours(), 19);
});

test('_nextWindow: 15:00 → hoje 19:00', () => {
  const now = new Date(2026, 4, 25, 15, 0);
  const r   = _nextWindow(now);
  assert.equal(r.getDate(), 25);
  assert.equal(r.getHours(), 19);
});

test('_nextWindow: 19:00 exato → hoje 22:00', () => {
  const now = new Date(2026, 4, 25, 19, 0);
  const r   = _nextWindow(now);
  assert.equal(r.getDate(), 25);
  assert.equal(r.getHours(), 22);
});

test('_nextWindow: 20:00 → hoje 22:00', () => {
  const now = new Date(2026, 4, 25, 20, 0);
  const r   = _nextWindow(now);
  assert.equal(r.getDate(), 25);
  assert.equal(r.getHours(), 22);
});

test('_nextWindow: 22:00 exato → amanhã 07:00', () => {
  const now = new Date(2026, 4, 25, 22, 0);
  const r   = _nextWindow(now);
  assert.equal(r.getDate(), 26);
  assert.equal(r.getHours(), 7);
});

test('_nextWindow: 22:30 → amanhã 07:00', () => {
  const now = new Date(2026, 4, 25, 22, 30);
  const r   = _nextWindow(now);
  assert.equal(r.getDate(), 26);
  assert.equal(r.getHours(), 7);
  assert.equal(r.getMinutes(), 0);
});

// ─── computeNextWake ─────────────────────────────────────────────────────────

test('computeNextWake: jitter padrão em [1, 9] minutos acima da janela', () => {
  const now       = new Date(2026, 4, 25, 6, 0);
  const windowMs  = new Date(2026, 4, 25, 7, 0).getTime();
  for (let i = 0; i < 30; i++) {
    const r          = computeNextWake(now);
    const offsetMin  = (r.getTime() - windowMs) / 60_000;
    assert.ok(offsetMin >= 1 && offsetMin <= 9, `jitter fora do intervalo: ${offsetMin.toFixed(2)} min`);
  }
});

test('computeNextWake: jitterMinutes=0 — 06:30 → 07:00 exato', () => {
  const now = new Date(2026, 4, 25, 6, 30);
  const r   = computeNextWake(now, { jitterMinutes: 0 });
  assert.equal(r.getHours(), 7);
  assert.equal(r.getMinutes(), 0);
  assert.equal(r.getDate(), 25);
});

test('computeNextWake: jitterMinutes=0 — 08:00 → 13:00 exato', () => {
  const now = new Date(2026, 4, 25, 8, 0);
  const r   = computeNextWake(now, { jitterMinutes: 0 });
  assert.equal(r.getHours(), 13);
  assert.equal(r.getMinutes(), 0);
});

test('computeNextWake: jitterMinutes=0 — 15:00 → 19:00 exato', () => {
  const now = new Date(2026, 4, 25, 15, 0);
  const r   = computeNextWake(now, { jitterMinutes: 0 });
  assert.equal(r.getHours(), 19);
  assert.equal(r.getMinutes(), 0);
});

test('computeNextWake: jitterMinutes=0 — 20:00 → 22:00 exato', () => {
  const now = new Date(2026, 4, 25, 20, 0);
  const r   = computeNextWake(now, { jitterMinutes: 0 });
  assert.equal(r.getHours(), 22);
  assert.equal(r.getMinutes(), 0);
});

test('computeNextWake: jitterMinutes=0 — 22:30 → amanhã 07:00 exato', () => {
  const now = new Date(2026, 4, 25, 22, 30);
  const r   = computeNextWake(now, { jitterMinutes: 0 });
  assert.equal(r.getDate(), 26);
  assert.equal(r.getHours(), 7);
  assert.equal(r.getMinutes(), 0);
});

test('computeNextWake: jitter aplicado sobre o horário da janela, não sobre now', () => {
  // now=08:00, jitter=5min → deve retornar 13:05, não 08:05
  const now = new Date(2026, 4, 25, 8, 0);
  const r   = computeNextWake(now, { jitterMinutes: 5 });
  assert.equal(r.getHours(), 13);
  assert.equal(r.getMinutes(), 5);
});

test('computeNextWake: cap padrão 600min — gap noturno 22:30→07:00 (~8.5h) cabe no cap', () => {
  const now = new Date(2026, 4, 25, 22, 30);
  const r   = computeNextWake(now, { jitterMinutes: 0 });
  const delayMin = (r.getTime() - now.getTime()) / 60_000;
  assert.ok(delayMin < 600, `delay ${delayMin.toFixed(0)}min excede cap 600min`);
  assert.ok(delayMin > 500, `delay ${delayMin.toFixed(0)}min inesperadamente curto`);
});

test('computeNextWake: opts.capMinutes=5 com janela distante → capeado em 5min', () => {
  const now = new Date(2026, 4, 25, 15, 0); // próxima janela: 19h (4h de distância)
  const r   = computeNextWake(now, { capMinutes: 5, jitterMinutes: 0 });
  assert.equal(r.getTime(), now.getTime() + 5 * 60 * 1000);
});

test('computeNextWake: min 10s — janela a 5s → retorna now + 10s', () => {
  const now = new Date(2026, 4, 25, 6, 59, 55); // 5s antes da janela 07:00
  const r   = computeNextWake(now, { jitterMinutes: 0 });
  assert.equal(r.getTime(), now.getTime() + 10 * 1000);
});

test('computeNextWake: now omitido usa Date atual', () => {
  const before = Date.now();
  const r = computeNextWake(undefined, { jitterMinutes: 0 });
  assert.ok(r instanceof Date);
  assert.ok(r.getTime() > before);
});

test('computeNextWake: chamado com 2 args (now, opts) sem _state — 08:00 → 13:00', () => {
  const now = new Date(2026, 4, 25, 8, 0);
  const r   = computeNextWake(now, { jitterMinutes: 0 });
  assert.equal(r.getHours(), 13);
  assert.equal(r.getMinutes(), 0);
  assert.equal(r.getDate(), 25);
});

// ─── janelas customizadas ─────────────────────────────────────────────────────

test('_nextWindow: windows=[7,22] — 06:00 → 07:00', () => {
  const now = new Date(2026, 4, 25, 6, 0);
  const r   = _nextWindow(now, [7, 22]);
  assert.equal(r.getHours(), 7);
});

test('_nextWindow: windows=[7,22] — 08:00 → 22:00 (pula 13h e 19h)', () => {
  const now = new Date(2026, 4, 25, 8, 0);
  const r   = _nextWindow(now, [7, 22]);
  assert.equal(r.getHours(), 22);
});

test('_nextWindow: windows=[7,22] — 22:30 → amanhã 07:00', () => {
  const now = new Date(2026, 4, 25, 22, 30);
  const r   = _nextWindow(now, [7, 22]);
  assert.equal(r.getDate(), 26);
  assert.equal(r.getHours(), 7);
});

test('computeNextWake: opts.windows=[7,22] — 08:00 → 22:00 exato (cap 900min)', () => {
  // Gap 08h→22h = 14h (840min). Cap padrão é 600min (config.daemon.tickCapMinutes,
  // constante) — janelas mais espaçadas exigem capMinutes maior. Passamos capMinutes: 900.
  const now = new Date(2026, 4, 25, 8, 0);
  const r   = computeNextWake(now, { jitterMinutes: 0, windows: [7, 22], capMinutes: 900 });
  assert.equal(r.getHours(), 22);
  assert.equal(r.getMinutes(), 0);
});

test('computeNextWake: opts.windows=[7,22] — 22:30 → amanhã 07:00 (cap 900min)', () => {
  const now = new Date(2026, 4, 25, 22, 30);
  const r   = computeNextWake(now, { jitterMinutes: 0, windows: [7, 22], capMinutes: 900 });
  assert.equal(r.getDate(), 26);
  assert.equal(r.getHours(), 7);
});

// ─── RETRY OFFLINE ───────────────────────────────────────────────────────────
// O apagão de 05–06/08: tick offline às 13:03 agendou o wake para 19:08 (a
// janela seguinte) e o daemon não fez nada por 3h40 depois de a rede voltar
// às ~15:30. Com offlineRetryAt o buraco máximo passa a ser o teto da escada.

test('computeNextWake: offlineRetryAt antecipa a janela normal', () => {
  const now = new Date(2026, 7, 6, 13, 3, 0);
  const offlineRetryAt = new Date(now.getTime() + 15 * 60_000);
  const r = computeNextWake(now, { windows: [7, 13, 19, 22], offlineRetryAt, jitterMinutes: 0 });

  assert.equal(r.getTime(), offlineRetryAt.getTime());
  // Sem o retry, o próximo wake seria 19:00 — as 3h40 de silêncio do apagão.
  const semRetry = computeNextWake(now, { windows: [7, 13, 19, 22], jitterMinutes: 0 });
  assert.equal(semRetry.getHours(), 19);
});

// A escada só antecipa. Um retry marcado para depois da janela seguinte não
// pode atrasar um wake que já ia acontecer antes.
test('computeNextWake: offlineRetryAt depois da janela é ignorado', () => {
  const now = new Date(2026, 7, 6, 18, 55, 0);
  const offlineRetryAt = new Date(now.getTime() + 15 * 60_000); // 19:10, depois da janela das 19h
  const r = computeNextWake(now, { windows: [7, 13, 19, 22], offlineRetryAt, jitterMinutes: 0 });

  assert.equal(r.getHours(), 19);
  assert.equal(r.getMinutes(), 0);
});

test('computeNextWake: offlineRetryAt no passado usa o scheduler normal', () => {
  const now = new Date(2026, 7, 6, 13, 3, 0);
  const r = computeNextWake(now, {
    windows: [7, 13, 19, 22], offlineRetryAt: new Date(now.getTime() - 1), jitterMinutes: 0,
  });

  assert.equal(r.getHours(), 19);
});

test('offlineRetryDelayMs: escada 2/5/10/15 com teto', () => {
  assert.deepEqual(OFFLINE_RETRY_LADDER_MIN, [2, 5, 10, 15]);
  assert.equal(offlineRetryDelayMs(1),  2  * 60_000);
  assert.equal(offlineRetryDelayMs(2),  5  * 60_000);
  assert.equal(offlineRetryDelayMs(3),  10 * 60_000);
  assert.equal(offlineRetryDelayMs(4),  15 * 60_000);
  // Apagão de 22h: o teto segura em 15min, não cresce indefinidamente.
  assert.equal(offlineRetryDelayMs(90), 15 * 60_000);
});

test('offlineRetryDelayMs: streak 0 ou negativo cai no primeiro degrau', () => {
  assert.equal(offlineRetryDelayMs(0),  2 * 60_000);
  assert.equal(offlineRetryDelayMs(-3), 2 * 60_000);
});

// ─── planNextWake: bank sync leve horário ────────────────────────────────────
// A regra central: o TIPO do tick sai do agendamento, nunca da hora do relógio
// no momento em que o daemon acorda. Retry (offline e crítico) acorda em
// horários arbitrários, e classificar por hora transformaria um wake de
// recuperação em tick leve — adiando para as 13h um e-mail da manhã que o
// isLateSend recuperaria no mesmo dia.

const LEVES = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];

test('planNextWake: sem lightWindows nada é leve (recurso desligado)', () => {
  const now = new Date(2026, 7, 12, 9, 30);
  const r = planNextWake(now, { windows: [7, 13, 19, 22], jitterMinutes: 0 });
  assert.equal(r.light, false);
  assert.equal(r.at.getHours(), 13);
});

test('planNextWake: entre janelas, a próxima hora leve vence', () => {
  const now = new Date(2026, 7, 12, 9, 30);
  const r = planNextWake(now, {
    windows: [7, 13, 19, 22], lightWindows: LEVES, jitterMinutes: 0,
  });
  assert.equal(r.light, true);
  assert.equal(r.at.getHours(), 10);
});

test('planNextWake: empate entre janela cheia e hora leve → completo', () => {
  // 13h está nas duas listas. Sem a regra do empate a janela das 13h viraria um
  // tick leve e o dia inteiro ficaria sem digest, sem e-mail e sem LLM.
  const now = new Date(2026, 7, 12, 12, 30);
  const r = planNextWake(now, {
    windows: [7, 13, 19, 22], lightWindows: LEVES, jitterMinutes: 0,
  });
  assert.equal(r.at.getHours(), 13);
  assert.equal(r.light, false, '13h é janela cheia — não pode degradar para leve');
});

test('planNextWake: depois da última hora leve volta a janela cheia', () => {
  const now = new Date(2026, 7, 12, 18, 30);
  const r = planNextWake(now, {
    windows: [7, 13, 19, 22], lightWindows: LEVES, jitterMinutes: 0,
  });
  assert.equal(r.at.getHours(), 19);
  assert.equal(r.light, false);
});

test('planNextWake: retry offline vence a hora leve E força tick completo', () => {
  // O caso do apagão: rede caiu na janela das 7h, a escada marca retry para
  // 08:15. Se o tick virasse leve por cair na faixa 8–18, o e-mail da manhã só
  // sairia às 13h.
  const now = new Date(2026, 7, 12, 8, 5);
  const r = planNextWake(now, {
    windows: [7, 13, 19, 22], lightWindows: LEVES, jitterMinutes: 0,
    offlineRetryAt: new Date(2026, 7, 12, 8, 15),
  });
  assert.equal(r.at.getHours(), 8);
  assert.equal(r.at.getMinutes(), 15);
  assert.equal(r.light, false, 'wake de recuperação é sempre completo');
});

test('planNextWake: wake truncado pelo cap não é leve', () => {
  // O cap devolve um horário que não é janela nenhuma; rodar o tick leve ali
  // gastaria o wake sem fazer o trabalho da janela que ainda vem.
  const now = new Date(2026, 7, 12, 19, 30);
  const r = planNextWake(now, {
    windows: [7], lightWindows: [8], jitterMinutes: 0, capMinutes: 60,
  });
  assert.equal(r.light, false);
  assert.equal(Math.round((r.at.getTime() - now.getTime()) / 60000), 60);
});

test('computeNextWake continua devolvendo só a Date (mesma fonte de verdade)', () => {
  const now  = new Date(2026, 7, 12, 9, 30);
  const opts = { windows: [7, 13, 19, 22], lightWindows: LEVES, jitterMinutes: 0 };
  assert.deepEqual(computeNextWake(now, opts), planNextWake(now, opts).at);
});
