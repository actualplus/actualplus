'use strict';
// Feriado bancário na próxima data e no atraso: a data do Actual segue sendo a
// identidade da ocorrência; o dia útil, na direção da regra de fim de semana, é o
// que decide o estado e o que a tela mostra. 25/12/2026 é sexta-feira.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mock, test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-feriado-'));
const dbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.directDbPath = dbPath;

const { businessDueDate } = require('../actual/schedule-calendar.js');
const { fetchSchedulesPage, fetchSchedulesPageProjected } = require('../actual/agendamentos.js');
const { ruleDates } = require('../actual/schedule-calendar.js');
const { feriadosStore } = require('../lib/feriados.js');

// Data de referência fixa: o texto mostra o ano quando ele difere do corrente.
mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 12) });
const { fetchPendingMonthSchedules, fetchOverdueSchedules, fetchTodaySchedules,
  fetchScheduleOccurrences } = require('../actual/cash-events.js');

function buildDb() {
  const db = new Database(dbPath);
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  db.prepare("INSERT INTO accounts (id, name, offbudget, closed, sort_order) VALUES ('corrente', 'Conta Exemplo', 0, 0, 0)").run();
  db.prepare("INSERT INTO payees (id, name) VALUES ('loja', 'Loja Exemplo')").run();
  db.prepare("INSERT INTO payee_mapping (id, targetId) VALUES ('loja', 'loja')").run();
  const schedule = (id, next, rule) => {
    const conditions = [
      { field: 'payee', op: 'is', value: 'loja' }, { field: 'account', op: 'is', value: 'corrente' },
      { field: 'amount', op: 'is', value: -10000 },
      { field: 'date', op: 'isapprox', value: { frequency: 'monthly', interval: 1, endMode: 'never', patterns: [], ...rule } },
    ];
    db.prepare('INSERT INTO rules (id, conditions, actions) VALUES (?, ?, ?)').run(`r_${id}`, JSON.stringify(conditions), '[]');
    db.prepare('INSERT INTO schedules (id, rule, active, completed, name) VALUES (?, ?, 1, 0, ?)').run(id, `r_${id}`, id);
    db.prepare(`INSERT INTO schedules_next_date (id, schedule_id, local_next_date, local_next_date_ts,
      base_next_date, base_next_date_ts) VALUES (?, ?, ?, 0, ?, 0)`).run(`nd_${id}`, id, next, next);
    db.prepare("INSERT INTO schedules_json_paths (schedule_id, payee, account, amount, date) VALUES (?, '$[0]', '$[1]', '$[2]', '$[3]')").run(id);
  };
  const weekend = mode => ({ start: '2026-01-25', skipWeekend: true, weekendSolveMode: mode });
  schedule('depois', 20261225, weekend('after'));
  schedule('antes', 20261225, weekend('before'));
  schedule('sem-regra', 20261225, { start: '2026-01-25' });
  schedule('virada', 20270101, { start: '2026-01-01', skipWeekend: true, weekendSolveMode: 'before' });
  schedule('diario', 20261225, { ...weekend('after'), frequency: 'daily', start: '2026-12-25' });
  schedule('janela', 20260201, { start: '2026-01-01', skipWeekend: true, weekendSolveMode: 'before' });
  schedule('corpus', 20290731, { start: '2029-05-31', skipWeekend: true, weekendSolveMode: 'after' });
  db.prepare(`INSERT INTO transactions (id, acct, amount, date, schedule, description, sort_order)
    VALUES ('pago', 'corrente', -10000, 20290531, 'corpus', 'loja', 1)`).run();
  db.close();
}

buildDb();
test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const at = (month, day, year = 2026) => new Date(year, month - 1, day, 12);
const item = (now, id) => fetchSchedulesPage(undefined, now).items.find(i => i.id === id);
const events = (now, id) => fetchPendingMonthSchedules(undefined, now).filter(e => e.id === id);

test('dia útil segue a direção da regra e pula feriado e fim de semana', () => {
  const after = { skipWeekend: true, weekendSolveMode: 'after' };
  const before = { skipWeekend: true, weekendSolveMode: 'before' };
  assert.equal(businessDueDate(20261225, after), 20261228);
  assert.equal(businessDueDate(20261225, before), 20261224);
  assert.equal(businessDueDate(20270101, before), 20261231);
  assert.equal(businessDueDate(20261224, after), 20261224);
  assert.equal(businessDueDate(20261225, { skipWeekend: false }), 20261225);
  assert.equal(businessDueDate(20261225, null), 20261225);
});

test('próximo dia útil: o feriado não vence e a data mostrada muda', () => {
  const { next, detail } = item(at(12, 26), 'depois');
  assert.deepEqual(next, { date: '2026-12-28', dueDate: '2026-12-25', adjustedDate: '2026-12-28',
    status: 'upcoming', daysLate: null });
  assert.deepEqual(detail.nextDates[0], { date: '2026-12-28', nominal: '2026-12-25', holiday: true });
});

test('dia útil anterior: atrasado a partir da véspera do feriado', () => {
  const { next } = item(at(12, 26), 'antes');
  assert.equal(next.status, 'overdue');
  assert.equal(next.dueDate, '2026-12-25');
  assert.equal(next.adjustedDate, '2026-12-24');
  assert.equal(next.daysLate, 2);
  assert.equal(item(at(12, 24), 'antes').next.status, 'today');
});

test('sem regra de fim de semana a data não muda', () => {
  const { next, detail } = item(at(12, 26), 'sem-regra');
  assert.equal(next.status, 'upcoming');
  assert.equal(next.dueDate, '2026-12-25');
  assert.equal(next.adjustedDate, undefined);
  assert.deepEqual(detail.nextDates[0], { date: '2026-12-25', nominal: null });
});

test('o mês conta a ocorrência na data ajustada', () => {
  const months = fetchSchedulesPage(undefined, at(12, 26)).months;
  const december = months[0].occurrences.map(o => [o.id, o.date]);
  assert.deepEqual(december.filter(([id]) => id === 'virada'), [['virada', '2026-12-31']]);
  assert.deepEqual(december.filter(([id]) => id === 'depois'), [['depois', '2026-12-28']]);
});

test('timeline: mesma data ajustada, identidade preservada', () => {
  const [after] = events(at(12, 26), 'depois');
  assert.equal(after.date, '2026-12-28');
  assert.equal(after.originalDueDate, '2026-12-25');
  assert.equal(after.adjustedDueDate, '2026-12-28');
  assert.equal(after.overdue, false);
});

test('atrasados: dias contados da data ajustada e vencimento original para as ações', () => {
  const overdue = fetchOverdueSchedules(undefined, at(12, 26)).find(o => o.id === 'antes');
  assert.equal(overdue.dueDate, '2026-12-25');
  assert.equal(overdue.adjustedDate, '2026-12-24');
  assert.equal(overdue.daysLate, 2);
});

test('hoje: véspera do feriado e dia útil seguinte', () => {
  const today = now => fetchTodaySchedules(undefined, now).map(s => [s.id, s.originalDueDate]);
  assert.ok(today(at(12, 24)).some(([id, due]) => id === 'antes' && due === '2026-12-25'));
  assert.ok(today(at(12, 28)).some(([id, due]) => id === 'depois' && due === '2026-12-25'));
  assert.ok(!today(at(12, 25)).some(([id]) => id === 'antes'));
});

test('virada de ano: 01/01 antecipado entra no saldo projetado de dezembro', () => {
  const found = fetchScheduleOccurrences('2026-12-31', undefined, at(12, 26))
    .filter(e => e.id === 'virada');
  assert.deepEqual(found.map(e => [e.date, e.originalDueDate]), [['2026-12-31', '2027-01-01']]);
  assert.deepEqual(events(at(12, 31), 'virada').map(e => [e.date, e.overdue]), [['2026-12-31', false]]);
});

test('ficha: diz que a nominal é feriado e a lista mostra o dia útil', () => {
  const Model = require('../web/agendamentos-model.js');
  const depois = item(at(12, 26), 'depois');
  assert.equal(Model.dateNote(depois.detail.nextDates[0]), 'segunda · 25/12 é feriado');
  assert.equal(Model.dueShown(depois.next), '2026-12-28');
  assert.match(Model.ruleText(depois), /fim de semana ou feriado bancário, vai para o dia útil seguinte/);
});

test('histórico: o vencimento antecipado conta como atrasado a partir do dia útil', () => {
  const { _placePastDue } = require('../actual/cash-events.js');
  const rule = JSON.stringify({ skipWeekend: true, weekendSolveMode: 'before' });
  assert.equal(_placePastDue({ next_date: 20261225, _date: rule }, 20261226).overdue, true);
});

test('salário adiado pelo feriado: a folga fecha na véspera do dia útil, não antes do feriado', () => {
  const { folgaEnd } = require('../actual/budget.js');
  const salary = { date: '2026-12-28', originalDueDate: '2026-12-25', adjustedDueDate: '2026-12-28' };
  assert.equal(folgaEnd({ asOf: '2026-12-21', end: '2027-01-20', salary }), '2026-12-27');
});

test('hoje: ocorrência do feriado e a do dia útil ficam em linhas separadas', () => {
  const rows = fetchTodaySchedules(undefined, at(12, 28)).filter(s => s.id === 'diario');
  assert.deepEqual(rows.map(s => [s.originalDueDate, s.amount, s.paid]),
    [['2026-12-25', -10000, false], ['2026-12-28', -10000, false]]);
});

/** Como o SDK: só devolve o que cai dentro da janela pedida. */
const sdkDates = async (rule, { start, end }) => {
  const toInt = iso => Number(iso.replace(/-/g, ''));
  return ruleDates(rule, toInt(start), end ? toInt(end) : 20301231)
    .map(int => String(int).replace(/(\d{4})(\d\d)(\d\d)/, '$1-$2-$3'));
};

/** @type {Array<[string, (now: Date) => any]>} */
const sources = [
  ['cálculo local', now => fetchSchedulesPage(undefined, now)],
  ['projeção do SDK', now => fetchSchedulesPageProjected(now, sdkDates)],
];
for (const [source, read] of sources) {
  test(`fim da janela (${source}): 01/01 antecipado entra em dezembro`, async () => {
    const december = (await read(at(1, 15))).months.at(-1);
    assert.equal(december.month, '2026-12');
    assert.deepEqual(december.occurrences.filter(o => o.id === 'janela').map(o => o.date),
      ['2026-12-01', '2026-12-31']);
  });

  test(`início da janela (${source}): pago no feriado adiado para o mês entra nele`, async t => {
    t.mock.method(feriadosStore, 'officialHolidays', year => (year === 2029 ? new Set(['2029-05-31']) : null));
    const june = (await read(at(6, 15, 2029))).months[0];
    assert.deepEqual(june.occurrences.filter(o => o.id === 'corpus').map(o => [o.date, o.status]),
      [['2029-06-01', 'paid']]);
  });
}
