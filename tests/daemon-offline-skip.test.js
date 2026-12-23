'use strict';
// Isola CACHE_DIR num diretório temporário ANTES de carregar utils.js.
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const TMP  = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-offline-skip-'));
process.env.ACTUALPLUS_CACHE_DIR = TMP;

require('./_setup');
const test   = require('node:test');
const assert = require('node:assert/strict');

const { saveState, loadState, outputLines } = require('../lib/utils.js');
const { getDb } = require('../lib/db.js');
const { offlineRetryDelayMs } = require('../daemon/scheduler.js');
const { _markTickOffline, _offlineStreak, _setOfflineStreak } = require('../daemon/daemon.js');

const VERDICT = {
  internet:     false,
  actualServer: false,
  probes: [
    { name: 'pushover', ok: false, ms: 4000, error: 'timeout 4000ms' },
    { name: 'pluggy',   ok: false, ms: 4000, error: 'timeout 4000ms' },
    { name: 'actual',   ok: false, ms: 12,   error: 'EHOSTUNREACH' },
  ],
};

function resetStreak() {
  _setOfflineStreak(0);
  outputLines.length = 0;
}

test('_markTickOffline: escada de wake cresce e satura no teto', () => {
  resetStreak();
  const t0 = Date.now();
  for (const streak of [1, 2, 3, 4, 5]) {
    const wake = _markTickOffline(VERDICT);
    assert.equal(_offlineStreak(), streak);
    const delay = wake.getTime() - t0;
    const esperado = offlineRetryDelayMs(streak);
    // Tolerância para o tempo de execução do próprio loop.
    assert.ok(
      Math.abs(delay - esperado) < 5_000,
      `streak ${streak}: esperava ~${esperado}ms, veio ${delay}ms`,
    );
  }
});

test('_markTickOffline: emite STATUS:OFFLINE e a métrica do streak', () => {
  resetStreak();
  _markTickOffline(VERDICT);
  _markTickOffline(VERDICT);

  assert.equal(outputLines.filter(l => l === 'STATUS:OFFLINE').length, 2);
  assert.ok(outputLines.includes('METRIC:offline_skip:1'));
  assert.ok(outputLines.includes('METRIC:offline_skip:2'));
});

// A regra que importa: um tick pulado não pode envenenar estado que os jobs
// agendados leem depois. Se ele gravasse fingerprint, markDayRun ou um gate de
// e-mail, o apagão passaria a *consumir* a janela do dia em vez de só atrasá-la.
test('_markTickOffline: não escreve nada em state.json', () => {
  resetStreak();
  saveState({ date: '2026-08-05', lastDailyEmail: '2026-08-05T22:00:00.000Z' });
  const marca = () => getDb().prepare("SELECT atualizado_em FROM documentos WHERE nome = 'state'").get().atualizado_em;
  const antes = marca();

  for (let i = 0; i < 5; i++) _markTickOffline(VERDICT);

  assert.equal(marca(), antes, 'o state mudou durante ticks pulados por falta de rede');

  const st = loadState();
  assert.equal(st.date, '2026-08-05');
  assert.equal(st.lastDailyEmail, '2026-08-05T22:00:00.000Z');
  assert.equal(st.pluggyFailureCount ?? 0, 0, 'skip offline não pode contar como falha do Pluggy');
  assert.equal(st.llmFailureCount ?? 0, 0, 'skip offline não pode contar como falha do LLM');
});

test('streak zera para o primeiro degrau quando a rede volta', () => {
  resetStreak();
  for (let i = 0; i < 4; i++) _markTickOffline(VERDICT);
  assert.equal(_offlineStreak(), 4);

  _setOfflineStreak(0); // o que o loop faz no primeiro tick com internet
  const wake = _markTickOffline(VERDICT);
  assert.equal(_offlineStreak(), 1);
  assert.ok(wake.getTime() - Date.now() < 3 * 60_000, 'deve voltar ao degrau de 2min');
});
