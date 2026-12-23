'use strict';
require('./_setup');

const { test } = require('node:test');
const assert   = require('node:assert/strict');
const { skipScheduleNextDate } = require('../actual/schedule-skip.js');

/** API falsa do Actual: `schedule/skip-next-date` avança `next_date` como o handler real. */
function fakeApi(schedules, { advance = id => schedules.find(s => s.id === id).next_date } = {}) {
  const sent = [];
  return {
    sent, synced: 0,
    getSchedules: async () => schedules.map(s => ({ ...s })),
    internal: { send: async (name, args) => {
      sent.push([name, args]);
      const schedule = schedules.find(s => s.id === args.id);
      schedule.next_date = advance(args.id);
    } },
    sync: async function () { this.synced++; },
  };
}

const monthly = { id: 's1', name: 'Aluguel', completed: false, next_date: '2026-11-05',
  date: { frequency: 'monthly', interval: 1, start: '2026-01-05', endMode: 'never' } };

test('skipScheduleNextDate avança o agendamento recorrente e sincroniza', async () => {
  const api = fakeApi([{ ...monthly }], { advance: () => '2026-12-05' });
  const result = await skipScheduleNextDate(api, 's1', '2026-11-05');
  assert.deepEqual(api.sent, [['schedule/skip-next-date', { id: 's1' }]]);
  assert.equal(api.synced, 1);
  assert.deepEqual(result, { previousDate: '2026-11-05', nextDate: '2026-12-05' });
});

test('skipScheduleNextDate recusa id inexistente sem escrever', async () => {
  const api = fakeApi([{ ...monthly }]);
  await assert.rejects(() => skipScheduleNextDate(api, 'nope', '2026-11-05'), { code: 'SCHEDULE_NOT_FOUND' });
  assert.equal(api.sent.length, 0);
  assert.equal(api.synced, 0);
});

test('skipScheduleNextDate recusa agendamento concluído sem escrever', async () => {
  const api = fakeApi([{ ...monthly, completed: true }]);
  await assert.rejects(() => skipScheduleNextDate(api, 's1', '2026-11-05'), { code: 'SCHEDULE_COMPLETED' });
  assert.equal(api.sent.length, 0);
});

test('skipScheduleNextDate recusa data única (sem próxima ocorrência) sem escrever', async () => {
  for (const date of ['2026-11-05', { start: '2026-11-05', endMode: 'never' }]) {
    const api = fakeApi([{ ...monthly, date }]);
    await assert.rejects(() => skipScheduleNextDate(api, 's1', '2026-11-05'), { code: 'SCHEDULE_NO_NEXT_DATE' });
    assert.equal(api.sent.length, 0);
  }
});

test('skipScheduleNextDate recusa id fora do formato', async () => {
  const api = fakeApi([{ ...monthly }]);
  for (const id of ['', null, 42, undefined]) {
    await assert.rejects(() => skipScheduleNextDate(api, /** @type {any} */ (id), '2026-11-05'), { code: 'SCHEDULE_NOT_FOUND' });
  }
  assert.equal(api.sent.length, 0);
});

test('skipScheduleNextDate sem SDK interno falha com erro claro', async () => {
  const api = { getSchedules: async () => [{ ...monthly }], sync: async () => {} };
  await assert.rejects(() => skipScheduleNextDate(api, 's1', '2026-11-05'), /internal/);
});

test('skipScheduleNextDate com término de recorrência devolve nextDate nulo quando conclui', async () => {
  const api = fakeApi([{ ...monthly, date: { ...monthly.date, endMode: 'after_n_occurrences', endOccurrences: 3 } }],
    { advance: () => null });
  const result = await skipScheduleNextDate(api, 's1', '2026-11-05');
  assert.equal(result.nextDate, null);
  assert.equal(api.synced, 1);
});

test('skipScheduleNextDate recusa data exibida diferente do next_date vigente, sem escrever', async () => {
  for (const shown of ['2026-12-05', '2026-11-04', '', null, undefined, 20261105]) {
    const api = fakeApi([{ ...monthly }]);
    await assert.rejects(() => skipScheduleNextDate(api, 's1', /** @type {any} */ (shown)), { code: 'SCHEDULE_DATE_MISMATCH' });
    assert.equal(api.sent.length, 0, `data ${shown}`);
    assert.equal(api.synced, 0);
  }
});

test('skipScheduleNextDate: sync que falha depois do pulo não é falha; devolve syncPending', async () => {
  const api = fakeApi([{ ...monthly }], { advance: () => '2026-12-05' });
  api.sync = async () => { throw new Error('rede indisponível'); };
  const result = await skipScheduleNextDate(api, 's1', '2026-11-05');
  assert.deepEqual(api.sent, [['schedule/skip-next-date', { id: 's1' }]]);
  assert.deepEqual(result, { previousDate: '2026-11-05', nextDate: '2026-12-05', syncPending: true });
});

test('skipScheduleNextDate: falha no pulo em si continua sendo erro (sem syncPending)', async () => {
  const api = fakeApi([{ ...monthly }]);
  api.internal.send = async () => { throw new Error('falha ao gravar'); };
  await assert.rejects(() => skipScheduleNextDate(api, 's1', '2026-11-05'), /falha ao gravar/);
});
