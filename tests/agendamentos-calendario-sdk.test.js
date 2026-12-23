'use strict';
require('./_setup');

// Contrato: o cálculo local dá as mesmas datas de `getScheduleDates` do SDK real.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('@actual-app/api');

const { _occurrencesInWindow, _recurrenceEndDateInt } = require('../actual/cash-events.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calendario-sdk-'));
const DATES_PER_RULE = 30;

test.before(async () => { await api.init({ dataDir: tmpDir }); });
test.after(async () => {
  await api.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const toInt = iso => Number(iso.replaceAll('-', ''));
const shift = (iso, days) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

const rule = (frequency, start, extra = {}) =>
  ({ frequency, start, interval: 1, patterns: [], endMode: 'never', ...extra });
const day = (...values) => values.map(value => ({ type: 'day', value }));
const on = (type, value) => ({ type, value });

/** 2026-01-01 é quinta; 2026-01-31 sábado; 2026-02-01 domingo; 2028 é bissexto. */
const BASES = [
  rule('daily', '2026-01-31'),
  rule('daily', '2028-02-20'),
  rule('weekly', '2026-01-31'),
  rule('weekly', '2026-02-01'),
  rule('weekly', '2026-01-07'),
  ...['2026-01-01', '2026-01-15', '2026-01-28', '2025-01-29', '2025-01-30', '2025-01-31',
    '2026-01-31', '2026-02-01'].map(start => rule('monthly', start)),
  ...[1, 15, 28, 29, 30, 31, -1].map(value => rule('monthly', '2026-01-10', { patterns: day(value) })),
  rule('monthly', '2026-01-31', { patterns: day(31) }),
  ...[on('MO', 1), on('TU', 2), on('FR', 4), on('WE', 5), on('FR', -1), on('SU', -1), on('SA', 1)]
    .map(pattern => rule('monthly', '2026-01-14', { patterns: [pattern] })),
  ...[day(15, 30), day(1, 15), day(30, 31), day(31, -1), day(5, 20),
    [on('TU', 2), on('TH', 4)], [...day(1), on('MO', 2)], [...day(15), on('TH', 3)]]
    .map(patterns => rule('monthly', '2026-01-20', { patterns })),
  rule('yearly', '2026-01-31'),
  rule('yearly', '2028-02-29'),
  rule('yearly', '2026-12-31'),
  rule('yearly', '2026-03-10', { patterns: day(20) }),
  rule('yearly', '2026-03-10', { patterns: [on('MO', 2)] }),
];

const WEEKENDS = [{}, { skipWeekend: true, weekendSolveMode: 'before' },
  { skipWeekend: true, weekendSolveMode: 'after' }];

const sdkDates = (value, options) => api.getScheduleDates(value, options);

/** Datas locais da regra com o `next_date` em `from`, até `to`. */
const localDates = (value, from, to) => _occurrencesInWindow(
  { _date: JSON.stringify(value), next_date: toInt(from) }, toInt(from), toInt(to),
).map(occurrence => occurrence.originalDueDateInt);

/** A regra como está, com término por data e com término por N ocorrências. */
async function endings(value) {
  const sample = await sdkDates({ ...value, skipWeekend: false },
    { start: value.start, count: DATES_PER_RULE });
  const cut = sample.at(-2);
  return [value,
    { ...value, endMode: 'on_date', endDate: cut },
    { ...value, endMode: 'on_date', endDate: shift(cut, -1) },
    { ...value, endMode: 'after_n_occurrences', endOccurrences: DATES_PER_RULE,
      endDate: '2026-02-01' },
    { ...value, endMode: 'after_n_occurrences', endOccurrences: 3 }];
}

async function mismatch(value) {
  const from = shift(value.start, -7);
  const expected = await sdkDates(value, { start: from, count: DATES_PER_RULE });
  const to = expected.at(-1) ?? shift(value.start, 40);
  const windows = [[from, to], [expected[5] ?? from, to]];
  for (const [start, end] of windows) {
    const want = expected.filter(date => date >= start && date <= end).map(toInt);
    const got = localDates(value, start, end);
    if (JSON.stringify(got) !== JSON.stringify(want)) return { rule: value, start, want, got };
  }
  return null;
}

for (const frequency of ['daily', 'weekly', 'monthly', 'yearly']) {
  for (const interval of [1, 2, 3]) {
    test(`contrato ${frequency}, intervalo ${interval}: mesmas datas do SDK`, async () => {
      const failures = [];
      let checked = 0;
      for (const base of BASES.filter(item => item.frequency === frequency)) {
        for (const weekend of WEEKENDS) {
          for (const value of await endings({ ...base, ...weekend, interval })) {
            checked++;
            const found = await mismatch(value);
            if (found) failures.push(found);
          }
        }
      }
      assert.ok(checked > 0);
      assert.equal(failures.length, 0,
        `${failures.length}/${checked} divergem: ${JSON.stringify(failures.slice(0, 3))}`);
    });
  }
}

test('contrato: o término é a última data nominal do SDK', async () => {
  for (const base of BASES) {
    for (const value of (await endings(base)).slice(1)) {
      const nominal = await sdkDates(value, { start: value.start });
      const end = _recurrenceEndDateInt(value);
      if (value.endMode === 'after_n_occurrences') {
        assert.equal(end, toInt(nominal.at(-1)), JSON.stringify(value));
      } else {
        assert.equal(end, toInt(value.endDate), JSON.stringify(value));
      }
    }
  }
});

test('contrato: janela distante do começo mantém a fase da regra', async () => {
  for (const base of BASES) {
    for (const weekend of WEEKENDS) {
      const value = { ...base, ...weekend, interval: 2 };
      const from = shift(value.start, 365 * 7);
      const expected = await sdkDates(value, { start: from, count: 6 });
      assert.deepEqual(localDates(value, from, expected.at(-1)), expected.map(toInt),
        JSON.stringify(value));
    }
  }
});

/** Séries longas: mais de 300 meses, e o dia 31, em que o mês pulado não conta.
 * @type {Array<[string, number]>} */
const LONG = [['2001-06-10', 360], ['2001-06-10', 420], ['2026-01-10', 360],
  ['2026-01-10', 420], ['2026-01-31', 200], ['2001-01-31', 200]];

for (const [start, endOccurrences] of LONG) {
  test(`contrato: ${endOccurrences} vezes desde ${start} vai até a data do SDK`, async () => {
    const value = rule('monthly', start, { endMode: 'after_n_occurrences', endOccurrences });
    const expected = await sdkDates(value, { start });
    assert.equal(expected.length, endOccurrences);
    assert.equal(_recurrenceEndDateInt(value), toInt(expected.at(-1)));
    assert.deepEqual(localDates(value, start, expected.at(-1)), expected.map(toInt));
  });
}
