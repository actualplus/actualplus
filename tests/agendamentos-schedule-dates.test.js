'use strict';
// Datas de Agendamentos vindas de `getScheduleDates` do Actual (motor real, sem
// rede) comparadas com a própria API e com o fallback local. Banco sintético
// mínimo no schema real do Actual.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const api = require('@actual-app/api');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-agend-dates-'));
const dbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.directDbPath = dbPath;

const { fetchSchedulesPage, fetchSchedulesPageProjected } = require('../actual/agendamentos.js');
const { projectScheduleDates } = require('../actual/schedule-dates.js');
const { businessDueDate } = require('../actual/schedule-calendar.js');

const NOW = new Date(2026, 9, 20, 12); // 20/10/2026: janela de out/2026 a set/2027
const RULES = {
  dia31: { frequency: 'monthly', interval: 1, start: '2026-01-31', endMode: 'never', patterns: [] },
  dia31Depois: { frequency: 'monthly', interval: 1, start: '2026-01-31', endMode: 'never', patterns: [],
    skipWeekend: true, weekendSolveMode: 'after' },
  dia31Antes: { frequency: 'monthly', interval: 1, start: '2026-01-31', endMode: 'never', patterns: [],
    skipWeekend: true, weekendSolveMode: 'before' },
  quinzenal: { frequency: 'weekly', interval: 2, start: '2026-10-05', endMode: 'never', patterns: [] },
  diarioFds: { frequency: 'daily', interval: 1, start: '2026-11-01', endMode: 'never', patterns: [],
    skipWeekend: true, weekendSolveMode: 'after' },
  ateDezembro: { frequency: 'monthly', interval: 1, start: '2026-01-15', endMode: 'on_date',
    endDate: '2026-12-20', patterns: [] },
  tresVezes: { frequency: 'monthly', interval: 1, start: '2026-08-31', endMode: 'after_n_occurrences',
    endOccurrences: 3, patterns: [] },
  diarioTermina: { frequency: 'daily', interval: 1, start: '2025-01-01', endMode: 'on_date',
    endDate: '2026-12-31', patterns: [] },
  terminaSabado: { frequency: 'monthly', interval: 1, start: '2026-01-31', endMode: 'on_date',
    endDate: '2026-10-31', patterns: [], skipWeekend: true, weekendSolveMode: 'after' },
};
const ONCE = '2026-11-20';
const NEXT = { dia31: 20261031, dia31Depois: 20261102, dia31Antes: 20261030, quinzenal: 20261019,
  diarioFds: 20261102, ateDezembro: 20261115, tresVezes: 20261031, diarioTermina: 20261001,
  terminaSabado: 20261102, unica: 20261120 };

function buildDb() {
  const db = new Database(dbPath);
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  db.prepare('INSERT INTO accounts (id, name, offbudget, closed, sort_order) VALUES (?, ?, 0, 0, 0)')
    .run('corrente', 'Conta Exemplo');
  db.prepare('INSERT INTO payees (id, name, transfer_acct) VALUES (?, ?, NULL)').run('p_loja', 'Loja Exemplo');
  db.prepare('INSERT INTO payee_mapping (id, targetId) VALUES (?, ?)').run('p_loja', 'p_loja');
  const schedules = { ...RULES, unica: ONCE };
  for (const [id, date] of Object.entries(schedules)) {
    const conditions = [
      { field: 'payee', op: 'is', value: 'p_loja' }, { field: 'account', op: 'is', value: 'corrente' },
      { field: 'amount', op: 'is', value: -1000 }, { field: 'date', op: 'isapprox', value: date },
    ];
    db.prepare('INSERT INTO rules (id, stage, conditions, actions) VALUES (?, ?, ?, ?)')
      .run(`r_${id}`, null, JSON.stringify(conditions), '[]');
    db.prepare('INSERT INTO schedules (id, rule, active, completed, name) VALUES (?, ?, 1, 0, ?)')
      .run(id, `r_${id}`, id);
    db.prepare(`INSERT INTO schedules_next_date (id, schedule_id, local_next_date, local_next_date_ts,
      base_next_date, base_next_date_ts) VALUES (?, ?, ?, 0, ?, 0)`).run(`nd_${id}`, id, NEXT[id], NEXT[id]);
    db.prepare('INSERT INTO schedules_json_paths (schedule_id, payee, account, amount, date) VALUES (?, ?, ?, ?, ?)')
      .run(id, '$[0]', '$[1]', '$[2]', '$[3]');
  }
  db.close();
}

/** Datas ISO de um agendamento na página, como a lista mensal as mostra (sem as passadas). */
function datesOf(page, id) {
  return page.months.flatMap(month => month.occurrences.filter(o => o.id === id).map(o => o.date));
}

let getDates;
buildDb();
test.before(async () => {
  await api.init({ dataDir: path.join(tmpDir, 'engine') });
  getDates = (date, options) => api.getScheduleDates(date, options);
});
test.after(async () => {
  await api.shutdown();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const START = '2026-10-01';
const END = '2027-09-30';

test('mensal no dia 31: os meses curtos ficam de fora, como na UI do Actual', async () => {
  const page = await fetchSchedulesPageProjected(NOW, getDates);
  const expected = await api.getScheduleDates(RULES.dia31, { start: START, end: END });
  assert.deepEqual(datesOf(page, 'dia31'), expected);
  assert.deepEqual(expected, ['2026-10-31', '2026-12-31', '2027-01-31', '2027-03-31', '2027-05-31',
    '2027-07-31', '2027-08-31']);
  const local = fetchSchedulesPage(undefined, NOW);
  assert.deepEqual(datesOf(local, 'dia31'), expected, 'o cálculo local segue o SDK');
});

test('fim de semana depois: sáb 31/10 vai a ter 03/11 (02/11 é feriado) e nov/30 (mês curto) não existe', async () => {
  const page = await fetchSchedulesPageProjected(NOW, getDates);
  assert.deepEqual(datesOf(page, 'dia31Depois').slice(0, 3), ['2026-11-03', '2026-12-31', '2027-02-01']);
  const item = page.items.find(i => i.id === 'dia31Depois');
  assert.deepEqual(item.detail.nextDates[0], { date: '2026-11-03', nominal: '2026-10-31' });
  assert.equal(item.detail.nextDates[1].date, '2026-12-31');
});

test('fim de semana antes: sáb 31/10 vai a sex 30/10, dentro da janela', async () => {
  const page = await fetchSchedulesPageProjected(NOW, getDates);
  assert.deepEqual(datesOf(page, 'dia31Antes'), await api.getScheduleDates(RULES.dia31Antes,
    { start: START, end: END }));
  assert.equal(datesOf(page, 'dia31Antes')[0], '2026-10-30');
  const item = page.items.find(i => i.id === 'dia31Antes');
  assert.deepEqual(item.detail.nextDates[0], { date: '2026-10-30', nominal: '2026-10-31' });
});

test('semanal com intervalo: de 14 em 14 dias', async () => {
  const page = await fetchSchedulesPageProjected(NOW, getDates);
  const found = datesOf(page, 'quinzenal');
  const expected = await api.getScheduleDates(RULES.quinzenal, { start: '2026-10-19', end: END });
  assert.deepEqual(found, expected);
  assert.deepEqual(found.slice(0, 3), ['2026-10-19', '2026-11-02', '2026-11-16']);
});

test('diário com fim de semana: sáb, dom e seg viram uma única segunda', async () => {
  const page = await fetchSchedulesPageProjected(NOW, getDates);
  const found = datesOf(page, 'diarioFds');
  // O Actual só conhece o fim de semana; o feriado leva a ocorrência ao dia útil, sem apagá-la.
  const sdk = await api.getScheduleDates(RULES.diarioFds, { start: START, end: END });
  const shifted = sdk.map(iso => businessDueDate(Number(iso.replaceAll('-', '')), RULES.diarioFds));
  assert.deepEqual(found.map(iso => Number(iso.replaceAll('-', ''))), shifted);
  assert.equal(found.filter(date => date === '2026-11-09').length, 1);
  assert.deepEqual(found.slice(0, 4), ['2026-11-03', '2026-11-03', '2026-11-04', '2026-11-05']);
});

test('término por data: nenhuma ocorrência depois do fim', async () => {
  const page = await fetchSchedulesPageProjected(NOW, getDates);
  assert.deepEqual(datesOf(page, 'ateDezembro'), ['2026-11-15', '2026-12-15']);
});

test('término após N ocorrências: o fim segue as datas projetadas (mês curto pulado)', async () => {
  const page = await fetchSchedulesPageProjected(NOW, getDates);
  const item = page.items.find(i => i.id === 'tresVezes');
  assert.deepEqual(datesOf(page, 'tresVezes'), ['2026-10-31', '2026-12-31']);
  assert.equal(item.recurrence.lastDate, '2026-12-31');
  assert.equal(item.endsThisMonth, false);
  assert.equal(item.countsMonthly, true);
  const local = fetchSchedulesPage(undefined, NOW).items.find(i => i.id === 'tresVezes');
  assert.equal(local.recurrence.lastDate, '2026-12-31', 'o fim local segue o SDK');
});

test('término por data: lastDate é a última data projetada, mesmo depois da janela', async () => {
  const page = await fetchSchedulesPageProjected(NOW, getDates);
  assert.equal(page.items.find(i => i.id === 'ateDezembro').recurrence.lastDate, '2026-12-15');
});

test('término no sábado 31/10 com ajuste para 03/11 preserva a última ocorrência e o custo do mês', async () => {
  const page = await fetchSchedulesPageProjected(NOW, getDates);
  assert.deepEqual(datesOf(page, 'terminaSabado'), ['2026-11-03']);
  const item = page.items.find(i => i.id === 'terminaSabado');
  assert.equal(item.recurrence.lastDate, '2026-11-03');
  assert.equal(item.endsThisMonth, false);
  assert.equal(item.countsMonthly, true);
  // Sem a API, o cálculo local vê a mesma ocorrência e o mesmo término ajustado.
  const localPage = fetchSchedulesPage(undefined, NOW);
  assert.deepEqual(datesOf(localPage, 'terminaSabado'), ['2026-11-03']);
  const local = localPage.items.find(i => i.id === 'terminaSabado');
  assert.equal(local.recurrence.lastDate, '2026-11-03');
  assert.equal(local.endsThisMonth, false);
  assert.equal(local.countsMonthly, true);
});

test('data única: uma ocorrência, a própria data', async () => {
  const page = await fetchSchedulesPageProjected(NOW, getDates);
  assert.deepEqual(datesOf(page, 'unica'), [ONCE]);
});

test('sem a API: o fallback local entrega a mesma página síncrona', async () => {
  const failing = async () => { throw new Error('API fora do ar'); };
  const page = await fetchSchedulesPageProjected(NOW, failing);
  assert.deepEqual(page, fetchSchedulesPage(undefined, NOW));
});

test('projectScheduleDates: a chave que a API recusa fica de fora, as outras seguem', async () => {
  const projected = await projectScheduleDates([
    { key: 'ok', date: ONCE, options: { start: START, end: END } },
    { key: 'invalida', date: 'não é data', options: { start: START, end: END } },
  ], getDates);
  assert.deepEqual([...projected.keys()], ['ok']);
});

test('projectScheduleDates: a mesma regra e as mesmas opções chamam a API uma vez', async () => {
  let calls = 0;
  const projected = await projectScheduleDates([
    { key: 'a', date: RULES.tresVezes, options: { start: '2026-08-31', count: 3 } },
    { key: 'b', date: RULES.tresVezes, options: { start: '2026-08-31', count: 3 } },
  ], async () => { calls++; return ['2026-08-31', '2026-10-31', '2026-12-31']; });
  assert.equal(calls, 1);
  assert.deepEqual(projected.get('a'), projected.get('b'));
});

test('término efetivo limita a projeção da última ocorrência', async () => {
  const calls = [];
  const spy = async (/** @type {any} */ date, /** @type {any} */ options) => {
    calls.push({ date, options });
    return getDates(date, options);
  };
  await fetchSchedulesPageProjected(NOW, spy);
  const diario = calls.filter(call => call.date.frequency === 'daily' && call.date.endMode === 'on_date');
  assert.ok(diario.some(call => call.options.start === '2025-01-01' && call.options.end === '2026-12-31'));
  assert.equal(diario.some(call => call.options.end === '2100-12-31'), false);
  const tres = calls.filter(call => call.date.frequency === 'monthly' && call.date.endOccurrences === 3);
  const tresCount = tres.filter(call => call.options.count === 3);
  assert.ok(tresCount.some(call => call.options.start === '2026-08-31'));
  assert.equal(tresCount.some(call => 'end' in call.options), false);
});

test('página projetada carrega o catálogo uma única vez', async ({ mock }) => {
  const prepare = Database.prototype.prepare;
  let reads = 0;
  mock.method(Database.prototype, 'prepare', function (sql) {
    if (sql.includes('FROM v_schedules s') && sql.includes('ORDER BY s.next_date')) reads++;
    return prepare.call(this, sql);
  });
  const page = await fetchSchedulesPageProjected(NOW, getDates);
  assert.equal(page.items.length, Object.keys(NEXT).length);
  assert.equal(reads, 1);
});
