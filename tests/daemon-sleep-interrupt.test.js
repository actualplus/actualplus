'use strict';
// Isola CACHE_DIR num diretório temporário ANTES de carregar utils.js.
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const TMP  = fs.mkdtempSync(path.join(os.tmpdir(), 'daemon-sleep-interrupt-'));
process.env.ACTUALPLUS_CACHE_DIR = TMP;

require('./_setup');
const test   = require('node:test');
const assert = require('node:assert/strict');

const { _interruptSleep, _sleepInterruptible } = require('../daemon/daemon.js');
const { enqueueManualAnalysis } = require('../daemon/import-rules-worker.js');

// ─── Premissa do race de trigger ─────────────────────────────────────────────
// `_interruptSleep()` só tem efeito enquanto há um sleep em curso: ele depende
// de `_wakeFromSleep`, que existe apenas dentro de `_sleepInterruptible()`.
// Chegando fora dessa janela — por exemplo, quando watchTrigger dispara durante
// um tick — o aviso some sem deixar rastro.
//
// É por isso que o loop do daemon relê o trigger antes de dormir. Se um dia
// alguém tornar o aviso persistente, estes testes falham e apontam para a
// decisão a revisitar em runDaemon().

test('_interruptSleep durante um sleep encurta o sleep', async () => {
  const t0 = Date.now();
  const sleeping = _sleepInterruptible(Date.now() + 5000);
  setTimeout(_interruptSleep, 20);
  await sleeping;
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 1000, `sleep deveria ter sido interrompido, levou ${elapsed}ms`);
});

test('enqueue manual de análise interrompe sleep em curso', async () => {
  const store = {
    enqueueAnalysis: () => ({ id: 'manual-job', source: 'manual', force: true, status: 'pending' }),
  };
  const t0 = Date.now();
  const sleeping = _sleepInterruptible(Date.now() + 5000);

  enqueueManualAnalysis({ store, interruptSleep: _interruptSleep });
  await sleeping;

  assert.ok(Date.now() - t0 < 1000, 'job manual deveria acordar o loop imediatamente');
});

test('_interruptSleep FORA de um sleep é perdido — não encurta o sleep seguinte', async () => {
  _interruptSleep(); // ninguém dormindo: equivale ao trigger escrito durante o tick
  const t0 = Date.now();
  await _sleepInterruptible(Date.now() + 150);
  const elapsed = Date.now() - t0;
  assert.ok(
    elapsed >= 140,
    `o aviso anterior não deveria ter efeito retroativo, mas o sleep durou só ${elapsed}ms`,
  );
});

test('_sleepInterruptible com prazo no passado retorna na hora', async () => {
  const t0 = Date.now();
  await _sleepInterruptible(Date.now() - 1000);
  assert.ok(Date.now() - t0 < 50, 'prazo vencido não deveria dormir');
});
