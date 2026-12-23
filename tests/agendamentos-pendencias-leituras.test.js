'use strict';
require('./_setup');

// Leituras sucessivas enquanto o Actual avança o `next_date`: um vencimento
// pulado ou pago sem vínculo não pode virar atraso acumulado.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pendencias-leituras-'));
const dbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.directDbPath = dbPath;

const cash = require('../actual/cash-events.js');
const { fetchSchedulesPage } = require('../actual/agendamentos.js');
const { scheduleOccurrencesStore: store } = require('../actual/schedule-occurrences.js');

const SCHEMA = fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8');
test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

function withBudget(run) {
  const db = new Database(dbPath);
  try { return run(db); } finally { db.close(); }
}

withBudget(db => {
  db.exec(SCHEMA);
  db.exec(`INSERT INTO accounts (id, name, offbudget, closed) VALUES ('conta', 'Conta Exemplo', 0, 0)`);
});

const toInt = iso => Number(iso.replaceAll('-', ''));
const noon = (iso, days = 0) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d + days, 12);
};

function create(id, rule, next) {
  withBudget(db => {
    db.exec('DELETE FROM schedules');
    db.prepare(`INSERT INTO rules (id, conditions, actions) VALUES (?, ?, '[]')`).run(`r_${id}`,
      JSON.stringify([{ field: 'account', op: 'is', value: 'conta' },
        { field: 'amount', op: 'is', value: -10000 }, { field: 'date', op: 'isapprox', value: rule },
        { field: 'payee', op: 'is', value: null }]));
    db.prepare('INSERT INTO schedules (id, rule, completed, name) VALUES (?, ?, 0, ?)')
      .run(id, `r_${id}`, id);
    db.prepare(`INSERT INTO schedules_next_date (id, schedule_id, local_next_date,
      local_next_date_ts, base_next_date, base_next_date_ts) VALUES (?, ?, ?, 0, ?, 0)`)
      .run(`n_${id}`, id, toInt(next), toInt(next));
    db.prepare('INSERT INTO schedules_json_paths VALUES (?, ?, ?, ?, ?)')
      .run(id, '$[3]', '$[0]', '$[1]', '$[2]');
  });
}

function advance(id, next, paid) {
  withBudget(db => {
    db.prepare('UPDATE schedules_next_date SET local_next_date = ?, base_next_date = ?'
      + ' WHERE schedule_id = ?').run(toInt(next), toInt(next), id);
    if (!paid) return;
    db.prepare(`INSERT INTO transactions (id, acct, amount, date, schedule, isParent, isChild)
      VALUES (?, 'conta', -10000, ?, ?, 0, 0)`).run(`p_${id}_${paid}`, toInt(paid), id);
  });
}

/** Pendências vistas por caixa e página em `now`. */
function pending(now) {
  return {
    overdue: cash.fetchOverdueSchedules(undefined, now).map(item => item.dueDate),
    divergences: fetchSchedulesPage(undefined, now).items
      .flatMap(item => item.divergences.map(o => o.dueDate)),
  };
}

const rule = (frequency, start, extra = {}) =>
  ({ frequency, start, interval: 1, patterns: [], endMode: 'never', ...extra });
const counted = n => ({ endMode: 'after_n_occurrences', endOccurrences: n });
const monthly10 = ['2025-11-10', '2025-12-10', '2026-01-10', '2026-02-10', '2026-03-10',
  '2026-04-10', '2026-05-10'];

/** @type {Array<[string, object, string[], (due: string) => boolean]>} */
const SCENARIOS = [
  ['dia 10 por 24 vezes, nada vinculado', rule('monthly', '2025-11-10', counted(24)),
    monthly10, () => false],
  ['um único mês sem vínculo entre os pagos', rule('monthly', '2025-11-10', counted(24)),
    monthly10, due => due !== '2025-12-10'],
  ['último dia do mês', rule('monthly', '2025-11-30', { patterns: [{ type: 'day', value: -1 }] }),
    ['2025-11-30', '2025-12-31', '2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'],
    () => false],
  ['semanal por N vezes', rule('weekly', '2026-03-02', counted(20)),
    ['2026-03-02', '2026-03-09', '2026-03-16', '2026-03-23', '2026-03-30', '2026-04-06'],
    () => false],
  ['quinzenal por N vezes', rule('weekly', '2026-02-02', { ...counted(20), interval: 2 }),
    ['2026-02-02', '2026-02-16', '2026-03-02', '2026-03-16', '2026-03-30', '2026-04-13'],
    () => false],
  ['dias 5 e 20', rule('monthly', '2026-01-05',
    { patterns: [{ type: 'day', value: 5 }, { type: 'day', value: 20 }] }),
  ['2026-01-05', '2026-01-20', '2026-02-05', '2026-02-20', '2026-03-05', '2026-03-20'],
  () => false],
  ['fim de semana antecipado com começo no sábado', rule('monthly', '2026-01-10',
    { skipWeekend: true, weekendSolveMode: 'before' }),
  ['2026-01-09', '2026-02-10', '2026-03-10', '2026-04-10'], () => false],
];

for (const [name, value, nexts, isPaid] of SCENARIOS) {
  test(`${name}: leituras sucessivas não deixam pendência`, () => {
    const id = name.replaceAll(/\W+/g, '_');
    create(id, value, nexts[0]);
    pending(noon(nexts[0], -1));
    for (let i = 1; i < nexts.length; i++) {
      advance(id, nexts[i], isPaid(nexts[i - 1]) ? nexts[i - 1] : null);
      pending(noon(nexts[i - 1], 1));
    }
    assert.deepEqual(pending(noon(nexts.at(-1), -1)), { overdue: [], divergences: [] });
  });
}

test('dia 30: atraso seguido de um mês pulado não deixa pendência', () => {
  create('dia30', rule('monthly', '2025-10-30'), '2025-11-30');
  pending(noon('2025-11-29'));
  advance('dia30', '2025-12-30', '2025-12-08');
  pending(noon('2025-12-09'));
  advance('dia30', '2026-01-30', null);
  pending(noon('2025-12-31'));
  assert.deepEqual(pending(noon('2026-01-29')), { overdue: [], divergences: [] });
});

/** @type {Array<[string, {status: 'paga'|'pulada', source: 'manual'|'pular'|'vinculo',
 *   transactionId?: string}]>} */
const OLD_RECORDS = [
  ['já paga', { status: 'paga', source: 'manual' }],
  ['pulada', { status: 'pulada', source: 'pular' }],
  ['vinculada', { status: 'paga', source: 'vinculo', transactionId: 'p_antigo_2026-02-28' }],
];

for (const [name, record] of OLD_RECORDS) {
  test(`registro antigo de mês curto (${name}) é lido sem virar pendência`, () => {
    const id = record.source === 'vinculo' ? 'antigo' : `antigo_${record.source}`;
    create(id, rule('monthly', '2025-12-31'), '2026-01-31');
    pending(noon('2026-01-30'));
    advance(id, '2026-03-31', '2026-01-31');
    if (record.transactionId) advance(id, '2026-03-31', '2026-02-28');
    store.record({ scheduleId: id, date: '2026-02-28', ...record });
    assert.deepEqual(pending(noon('2026-03-15')), { overdue: [], divergences: [] });
    assert.ok(store.read().schedules[id].occurrences['2026-02-28']);
  });
}
