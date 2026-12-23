'use strict';
require('./_setup');

// O cálculo local e a projeção do SDK dão as mesmas datas, então o pareamento
// quita o mesmo vencimento qualquer que seja a tela que leia primeiro.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const api = require('@actual-app/api');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pareamento-sdk-'));
const dbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.directDbPath = dbPath;

const actual = require('../actual/index.js');
const { fetchSchedulesPage, fetchSchedulesPageProjected } = require('../actual/agendamentos.js');
const { scheduleOccurrencesStore: store } = require('../actual/schedule-occurrences.js');

const SCHEMA = fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8');
const NOW = new Date(2026, 3, 1, 12);
const day31 = (start, extra = {}) => ({
  frequency: 'monthly', interval: 1, start, patterns: [], endMode: 'never', ...extra,
});

let getDates;
test.before(async () => {
  await api.init({ dataDir: path.join(tmpDir, 'engine') });
  getDates = (date, options) => api.getScheduleDates(date, options);
});
test.after(async () => {
  await api.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function withBudget(run) {
  const db = new Database(dbPath);
  try { return run(db); } finally { db.close(); }
}

/** Agendamento observado em `observed` que o Actual depois levou até `next`. */
function advanced(id, rule, { observed, next, paid }) {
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
      .run(`n_${id}`, id, observed, observed);
    db.prepare('INSERT INTO schedules_json_paths VALUES (?, ?, ?, ?, ?)')
      .run(id, '$[3]', '$[0]', '$[1]', '$[2]');
  });
  const seen = String(observed).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
  fetchSchedulesPage(undefined, new Date(`${seen}T12:00:00`));
  withBudget(db => {
    db.prepare('UPDATE schedules_next_date SET local_next_date = ?, base_next_date = ?'
      + ' WHERE schedule_id = ?').run(next, next, id);
    db.prepare(`INSERT INTO transactions (id, acct, amount, date, schedule, isParent, isChild)
      VALUES (?, 'conta', -10000, ?, ?, 0, 0)`).run(`p_${id}`, paid, id);
  });
}

const records = id => store.read().schedules[id]?.occurrences ?? {};

withBudget(db => {
  db.exec(SCHEMA);
  db.exec(`INSERT INTO accounts (id, name, offbudget, closed) VALUES ('conta', 'Conta Exemplo', 0, 0)`);
});

test('página: atrasado quita o vencimento que o SDK conhece, não o inventado', async () => {
  advanced('atraso', day31('2025-01-31'), { observed: 20260131, next: 20260331, paid: 20260305 });
  const page = await fetchSchedulesPageProjected(NOW, getDates);
  assert.deepEqual(records('atraso'), {
    '2026-01-31': { status: 'paga', source: 'vinculo', transactionId: 'p_atraso' },
  });
  assert.deepEqual(page.items[0].divergences, []);
});

test('página: âncora anterior à janela de reconciliação também segue o SDK', async () => {
  advanced('antiga', day31('2022-01-31'), { observed: 20230131, next: 20260331, paid: 20230305 });
  await fetchSchedulesPageProjected(NOW, getDates);
  assert.equal(records('antiga')['2023-01-31']?.transactionId, 'p_antiga');
});

test('histórico: 1ª ocorrência antecipada para antes do começo recebe o atrasado', async () => {
  const rule = day31('2026-01-31', { skipWeekend: true, weekendSolveMode: 'before' });
  advanced('antecipada', rule, { observed: 20260130, next: 20260331, paid: 20260305 });
  const [item] = await actual.fetchScheduleHistoryProjected(
    { from: '2026-01-01', to: '2026-03-31' }, undefined, NOW, getDates);
  assert.deepEqual(item.unassignedTransactionIds, []);
  assert.deepEqual(item.occurrences.map(o => [o.dueDate, o.status, o.delayDays]),
    [['2026-01-30', 'paga', 34], ['2026-03-31', 'atrasada', null]]);
});

test('página: onde os calendários concordam, a projeção não muda o resultado', async () => {
  const rule = day31('2025-01-10');
  advanced('local', rule, { observed: 20260110, next: 20260410, paid: 20260115 });
  const local = fetchSchedulesPage(undefined, NOW);
  const localRecords = records('local');
  advanced('sdk', rule, { observed: 20260110, next: 20260410, paid: 20260115 });
  const projected = await fetchSchedulesPageProjected(NOW, getDates);
  const comparable = page => JSON.parse(JSON.stringify(page).replaceAll(/\b(p_)?sdk\b/g, '$1local'));
  assert.deepEqual(comparable(projected), comparable(local));
  assert.equal(records('sdk')['2026-01-10']?.transactionId, 'p_sdk');
  assert.equal(localRecords['2026-01-10']?.transactionId, 'p_local');
});

const actions = require('../actual/schedule-occurrences-service.js');
const sdk = require('../actual/sdk.js');
const cash = require('../actual/cash-events.js');
let sequence = 0;

const secondTuesday = {
  frequency: 'monthly', interval: 1, start: '2025-01-14',
  patterns: [{ type: 'TU', value: 2 }], endMode: 'never',
};

/** @typedef {{observed: number, next: number, paid: number}} State */

/** Atrasos em padrões de mês curto, dia da semana e fim de semana antecipado.
 * @type {Array<[string, object, State, string]>} */
const LATE = [
  ['2ª terça', secondTuesday,
    { observed: 20260113, next: 20260210, paid: 20260114 }, '2026-01-13'],
  ['dia 31', day31('2025-01-31'),
    { observed: 20260131, next: 20260331, paid: 20260227 }, '2026-01-31'],
  ['1ª data antecipada para antes do começo',
    day31('2026-01-10', { skipWeekend: true, weekendSolveMode: 'before' }),
    { observed: 20260109, next: 20260210, paid: 20260114 }, '2026-01-09'],
];
const READERS = {
  caixa: () => cash.fetchOverdueSchedules(undefined, NOW),
  hoje: () => cash.fetchTodaySchedules(undefined, NOW),
  'página': () => fetchSchedulesPageProjected(NOW, getDates),
};

for (const [name, rule, state, due] of LATE) {
  for (const order of [['caixa', 'página'], ['hoje', 'página'], ['página', 'caixa']]) {
    test(`${name}: ${order.join(' antes de ')} quita o vencimento do SDK`, async () => {
      const id = `ordem_${order[0]}_${state.observed}_${state.paid}`;
      advanced(id, rule, state);
      for (const reader of order) await READERS[reader]();
      const page = await fetchSchedulesPageProjected(NOW, getDates);
      assert.deepEqual(page.items[0].divergences, []);
      assert.equal(records(id)[due]?.transactionId, `p_${id}`);
      const [item] = await actual.fetchScheduleHistoryProjected(
        { from: '2026-01-01', to: '2026-01-31' }, undefined, NOW, getDates);
      assert.deepEqual(item.unassignedTransactionIds, []);
      assert.equal(item.occurrences.find(o => o.dueDate === due)?.status, 'paga');
    });
  }

  test(`${name}: sem SDK, a leitura local quita o vencimento do SDK`, () => {
    const id = `semSdk_${state.observed}_${state.paid}`;
    advanced(id, rule, state);
    READERS.caixa();
    fetchSchedulesPage(undefined, NOW);
    assert.equal(store.read().schedules[id].nextDate?.replaceAll('-', ''), String(state.next));
    assert.equal(records(id)[due]?.transactionId, `p_${id}`);
  });
}

test('caixa antes da página: a observação avança', () => {
  advanced('concorda', day31('2025-01-10'),
    { observed: 20260110, next: 20260210, paid: 20260115 });
  READERS.caixa();
  assert.equal(store.read().schedules.concorda.nextDate, '2026-02-10');
  assert.equal(records('concorda')['2026-01-10']?.transactionId, 'p_concorda');
});

const ACTIONS = {
  'já paga': (id, date) => actions.markScheduleOccurrencePaid(id, date),
  pular: (id, date) => actions.skipScheduleOccurrence(id, date),
  vincular: async (id, date) => {
    const original = sdk.linkSchedulePayment;
    sdk.linkSchedulePayment = async () => ({ dryRun: false });
    withBudget(db => db.prepare(`INSERT OR REPLACE INTO transactions
      (id, acct, amount, date, isParent, isChild) VALUES (?, 'conta', -10000, ?, 0, 0)`)
      .run(`livre_${id}`, Number(date.replaceAll('-', ''))));
    try { return await actions.linkScheduleOccurrence(id, date, `livre_${id}`); }
    finally { sdk.linkSchedulePayment = original; }
  },
};

/** Data que a regra tem e datas que ela não tem.
 * @type {Array<[string, object, State, {real: string, none: string[]}]>} */
const RECOGNIZED = [
  ['2ª terça', secondTuesday, { observed: 20260113, next: 20260310, paid: 20260113 },
    { real: '2026-02-10', none: ['2026-02-14', '2026-02-12'] }],
  ['dia 31', day31('2025-01-31'), { observed: 20260131, next: 20260331, paid: 20260131 },
    { real: '2026-01-31', none: ['2026-02-28', '2026-02-27'] }],
];

for (const [name, rule, state, date] of RECOGNIZED) {
  for (const [action, run] of Object.entries(ACTIONS)) {
    const prepare = () => {
      const id = `acao_${sequence++}`;
      advanced(id, rule, state);
      return id;
    };

    test(`${name}: ${action} aceita a data passada da regra`, async () => {
      const id = prepare();
      await run(id, date.real);
      assert.ok(records(id)[date.real]);
    });

    test(`${name}: ${action} recusa data que a regra não tem, antes de gravar`, async () => {
      const id = prepare();
      for (const none of date.none) {
        await assert.rejects(async () => run(id, none), { code: 'SCHEDULE_DATE_MISMATCH' });
        assert.equal(records(id)[none], undefined);
      }
    });
  }
}

/** O que a versão anterior gravou: pagamentos vinculados no dia (ou com atraso) e
 * registros em datas que o calendário atual não tem. */
const LEGACY = [
  { name: '2ª terça',
    rule: { ...secondTuesday, start: '2025-12-14' }, now: new Date(2026, 3, 1, 12),
    observed: 20260113, next: 20260414, payments: [20260113, 20260210, 20260310],
    records: { '2026-01-14': 20260210, '2026-02-14': 20260310 },
    paid: ['2026-01-13', '2026-02-10', '2026-03-10'] },
  { name: 'dia 31',
    rule: day31('2025-12-31'), now: new Date(2026, 4, 3, 12),
    observed: 20260131, next: 20260531, payments: [20260131, 20260502],
    records: { '2026-04-30': 20260502 },
    paid: ['2026-01-31', '2026-03-31'] },
];

function seedLegacy(id, { rule, observed, next, payments, records: old }) {
  const [first, ...others] = payments;
  advanced(id, rule, { observed, next, paid: first });
  withBudget(db => {
    for (const paid of others) {
      db.prepare(`INSERT INTO transactions (id, acct, amount, date, schedule, isParent, isChild)
        VALUES (?, 'conta', -10000, ?, ?, 0, 0)`).run(`p_${id}_${paid}`, paid, id);
    }
  });
  for (const [date, paid] of Object.entries(old)) {
    const transactionId = paid === first ? `p_${id}` : `p_${id}_${paid}`;
    store.record({ scheduleId: id, date, status: 'paga', source: 'vinculo', transactionId });
  }
}

/** Tudo o que as telas mostram do agendamento em `now`. */
async function readEverything({ now }) {
  const overdue = cash.fetchOverdueSchedules(undefined, now).map(item => item.dueDate);
  const pages = [fetchSchedulesPage(undefined, now), await fetchSchedulesPageProjected(now, getDates)];
  const [history] = await actual.fetchScheduleHistoryProjected(
    { from: '2026-01-01', to: '2026-03-31' }, undefined, now, getDates);
  return {
    overdue,
    divergences: pages.map(page => page.items[0].divergences.map(o => o.dueDate)),
    history: history.occurrences.map(o => [o.dueDate, o.status]),
    reasons: history.coverage.reasons,
    unassigned: history.unassignedTransactionIds,
  };
}

for (const legacy of LEGACY) {
  test(`${legacy.name}: registro antigo fora do calendário não prende o pagamento`, async () => {
    const id = `legado_${legacy.payments.length}`;
    seedLegacy(id, legacy);
    const first = await readEverything(legacy);
    assert.deepEqual(first, {
      overdue: [], divergences: [[], []], reasons: [], unassigned: [],
      history: legacy.paid.map(date => [date, 'paga']),
    });
    assert.deepEqual(await readEverything(legacy), first);
    for (const date of Object.keys(legacy.records)) assert.ok(records(id)[date], date);
  });
}
