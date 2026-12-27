'use strict';
// Divergência de agendamento ponta a ponta: o Actual avança o `next_date` sem
// lançamento, a página marca a ocorrência perdida como pendente inferida e a
// timeline/Projeção/MCP a enxergam. O caso real é reproduzido em duas leituras
// (antes e depois do salto), como acontece no daemon.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-divergencia-'));
const dbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.directDbPath = dbPath;

const { fetchSchedulesPage } = require('../actual/agendamentos.js');
const {
  fetchPendingMonthSchedules, fetchScheduleOccurrences, fetchOverdueSchedules, fetchKnownCashEvents,
} = require('../actual/cash-events.js');
const { scheduleOccurrencesStore } = require('../actual/schedule-occurrences.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');

test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const db = new Database(dbPath);
db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
db.prepare('INSERT INTO accounts (id, name, offbudget, closed, sort_order) VALUES (?, ?, ?, ?, 0)')
  .run('conta', 'Conta Exemplo', 0, 0);
db.prepare('INSERT INTO category_groups (id, name, is_income, hidden) VALUES (?, ?, ?, ?)').run('g', 'Casa', 0, 0);
db.prepare('INSERT INTO categories (id, name, cat_group, is_income, hidden) VALUES (?, ?, ?, ?, 0)')
  .run('cat', '🏠 Moradia', 'g', 0);
db.prepare('INSERT INTO category_mapping (id, transferId) VALUES (?, ?)').run('cat', 'cat');

/** @param {string} id @param {number} next @param {string} [start] @param {number} [amount] */
function schedule(id, next, start = '2026-01-15', amount = -10000) {
  db.prepare('INSERT INTO rules (id, stage, conditions, actions) VALUES (?, ?, ?, ?)').run(
    `r_${id}`, null,
    JSON.stringify([
      { field: 'account', op: 'is', value: 'conta' },
      { field: 'amount', op: 'is', value: amount },
      { field: 'date', op: 'isapprox', value: { frequency: 'monthly', interval: 1, start, patterns: [], endMode: 'never' } },
    ]),
    JSON.stringify([{ field: 'category', op: 'set', value: 'cat' }]));
  db.prepare('INSERT INTO schedules (id, rule, active, completed, name) VALUES (?, ?, 1, 0, ?)').run(id, `r_${id}`, id);
  setNext(id, next);
  db.prepare('INSERT INTO schedules_json_paths (schedule_id, payee, account, amount, date) VALUES (?, ?, ?, ?, ?)')
    .run(id, '$[0]', '$[0]', '$[1]', '$[2]');
}
/** @param {string} id @param {number} next */
function setNext(id, next) {
  db.prepare(`INSERT INTO schedules_next_date (id, schedule_id, local_next_date, local_next_date_ts,
    base_next_date, base_next_date_ts) VALUES (?, ?, ?, 0, ?, 0)
    ON CONFLICT(id) DO UPDATE SET local_next_date = excluded.local_next_date,
      base_next_date = excluded.base_next_date`).run(`nd_${id}`, id, next, next);
}
/** @param {string} id @param {string} scheduleId @param {number} date */
function payment(id, scheduleId, date) {
  db.prepare(`INSERT INTO transactions (id, acct, category, amount, date, schedule, isParent, isChild,
    parent_id, sort_order) VALUES (?, ?, ?, ?, ?, ?, 0, 0, NULL, 0)`)
    .run(id, 'conta', 'cat', -10000, date, scheduleId);
}

const NOW = new Date(2026, 11, 1, 12); // 01/12/2026

schedule('real', 20261015);
schedule('emdia', 20261215);
payment('emdia-ok', 'emdia', 20261115);
schedule('pulado', 20261015);
schedule('japaga', 20261015);
// Pagamento atrasado (19/11) da ocorrência de 15/11: a derivação cobre a data,
// mas o lançamento não casa com a regra de FK da ocorrência seguinte.
schedule('coberto', 20261115);

// Primeira leitura: o Actual+ guarda o `next_date` vigente (15/10).
const first = fetchSchedulesPage(undefined, new Date(2026, 9, 20, 12));
assert.equal(first.items.find(item => item.id === 'real').divergences.length, 0);

// O pagamento de 19/11 já estava vinculado quando 15/10 ainda era o vencimento vigente.
payment('real-19-11', 'real', 20261119);
fetchSchedulesPage(undefined, new Date(2026, 10, 19, 12));
assert.equal(scheduleOccurrencesStore.read().schedules.real.occurrences['2026-10-15']?.transactionId, 'real-19-11');
setNext('real', 20261215);
payment('coberto-19-11', 'coberto', 20261119);
setNext('coberto', 20261215);
// O usuário pula a ocorrência de 15/11 do outro agendamento e marca "já paga" a do terceiro.
scheduleOccurrencesStore.record({ scheduleId: 'pulado', date: '2026-11-15', status: 'pulada', source: 'pular' });
scheduleOccurrencesStore.record({ scheduleId: 'japaga', date: '2026-11-15', status: 'paga', source: 'manual' });
setNext('pulado', 20261215);
setNext('japaga', 20261215);

const novemberPage = fetchSchedulesPage(undefined, new Date(2026, 10, 25, 12));
const page = fetchSchedulesPage(undefined, NOW);
const byId = id => page.items.find(item => item.id === id);

test('caso real: 15/10 paga e 15/11 pendente inferida, com atraso pela regra única', () => {
  const item = byId('real');
  assert.deepEqual(item.divergences.map(occurrence => occurrence.dueDate), ['2026-11-15']);
  assert.equal(item.divergences[0].status, 'overdue');
  assert.equal(item.divergences[0].divergence, true);
  assert.equal(item.next.divergence, true);
  assert.equal(item.next.dueDate, '2026-11-15');
});

test('agendamento em dia não infere nada', () => {
  assert.deepEqual(byId('emdia').divergences, []);
  assert.equal(byId('emdia').next.divergence, undefined);
});

test('pulada mantém o estado e não entra em pago, pendente nem total', () => {
  const month = novemberPage.months.find(entry => entry.month === '2026-11');
  const occurrence = month.occurrences.find(entry => entry.id === 'pulado');
  assert.deepEqual(occurrence, { id: 'pulado', date: '2026-11-15', status: 'skipped', daysLate: null });
  assert.equal(month.paid, 20000);
  assert.equal(month.pending, 10000);
  assert.equal(month.total, 30000);
});

test('pago com atraso reconhecido pela cobertura entra no mês do vencimento', () => {
  const month = novemberPage.months.find(entry => entry.month === '2026-11');
  assert.equal(month.occurrences.find(entry => entry.id === 'coberto').status, 'paid');
  assert.equal(novemberPage.items.find(item => item.id === 'coberto').next.dueDate, '2026-12-15');
});

test('pular e "já paga" pelo Actual+ resolvem a divergência', () => {
  assert.deepEqual(byId('pulado').divergences, []);
  assert.deepEqual(byId('japaga').divergences, []);
});

test('timeline, atrasados e Projeção incluem a inferida com a mesma marca', () => {
  const pending = fetchPendingMonthSchedules(undefined, NOW);
  const inferred = pending.find(event => event.id === 'real' && event.divergence);
  assert.ok(inferred, 'entra em fetchPendingMonthSchedules');
  assert.equal(inferred.overdue, true);
  assert.equal(inferred.originalDueDate, '2026-11-15');
  assert.equal(inferred.date, '2026-12-01');
  assert.equal(fetchOverdueSchedules(undefined, NOW, pending)
    .some(event => event.id === 'real' && event.divergence && event.dueDate === '2026-11-15'), true);
  assert.equal(fetchScheduleOccurrences('2026-12-31', undefined, NOW)
    .some(event => event.id === 'real' && event.divergence === true), true);
  assert.equal(fetchKnownCashEvents(30, undefined, NOW)
    .some(event => event.id === 'real' && event.divergence === true), true,
  'a Projeção usa a mesma timeline e vê a inferida');
});

test('MCP agendamentos: inferida com overdue e divergence', async () => {
  const result = await runTool({
    today: () => '2026-12-01',
    scheduleOccurrences: async toIso => fetchScheduleOccurrences(toIso, undefined, NOW),
    accounts: async () => [{ id: 'conta', name: 'Conta Exemplo' }],
  }, 'agendamentos', { from: '2026-12-01', to: '2026-12-31' });
  const row = result.rows.find(item => item.id === 'real' && item.date === '2026-12-01');
  assert.ok(row);
  assert.equal(row.overdue, true);
  assert.equal(row.divergence, true);
  assert.equal(row.dueDate, '2026-11-15');
});

test('saúde: lista as divergências abertas com agendamento e datas', () => {
  const { fetchOpenScheduleDivergences } = require('../actual/schedule-occurrences-service.js');
  const open = fetchOpenScheduleDivergences(undefined, NOW);
  assert.deepEqual(open, [{ id: 'real', name: 'real', dates: ['2026-11-15'] }]);
});

test('serviço: "Já paga" e Pular numa ocorrência passada resolvem a divergência', async () => {
  const {
    fetchOpenScheduleDivergences, markScheduleOccurrencePaid, skipScheduleOccurrence,
  } = require('../actual/schedule-occurrences-service.js');
  markScheduleOccurrencePaid('real', '2026-11-15');
  assert.deepEqual(fetchOpenScheduleDivergences(undefined, NOW), []);
  schedule('passada', 20261015);
  fetchSchedulesPage(undefined, new Date(2026, 9, 20, 12));
  setNext('passada', 20261215);
  const result = await skipScheduleOccurrence('passada', '2026-11-15');
  assert.equal(result.previousDate, '2026-11-15');
  assert.deepEqual(fetchOpenScheduleDivergences(undefined, NOW), []);
  assert.equal(scheduleOccurrencesStore.read().schedules.passada.occurrences['2026-11-15'].status, 'pulada');
});

test('serviço: candidatos a pagamento são lançamentos da conta perto do vencimento', () => {
  const { fetchSchedulePaymentCandidates } = require('../actual/schedule-occurrences-service.js');
  payment('candidato-1', null, 20261116);
  const candidates = fetchSchedulePaymentCandidates('passada', '2026-11-15');
  assert.ok(candidates.some(candidate => candidate.id === 'candidato-1'));
  assert.ok(candidates.every(candidate => candidate.date >= '2026-10-01' && candidate.date <= '2026-12-30'));
});

test('serviço: filho de split não é candidato e o vínculo é recusado sem escrita', async () => {
  const { fetchSchedulePaymentCandidates, linkScheduleOccurrence } = require('../actual/schedule-occurrences-service.js');
  const sdk = require('../actual/sdk.js');
  const insert = db.prepare(`INSERT INTO transactions (id, acct, category, amount, date, schedule,
    isParent, isChild, parent_id, sort_order) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, 0)`);
  insert.run('split-pai', 'conta', 'cat', -10000, 20261116, 1, 0, null);
  insert.run('split-filho', 'conta', 'cat', -10000, 20261116, 0, 1, 'split-pai');

  const candidates = fetchSchedulePaymentCandidates('passada', '2026-11-15');
  assert.equal(candidates.some(candidate => candidate.id === 'split-filho'), false,
    'o filho do split não pode ser oferecido como pagamento');

  let calls = 0;
  const original = sdk.linkSchedulePayment;
  sdk.linkSchedulePayment = async () => { calls++; return { dryRun: false }; };
  try {
    await assert.rejects(linkScheduleOccurrence('passada', '2026-11-15', 'split-filho'),
      error => /** @type {{code?: string}} */ (error).code === 'SCHEDULE_TRANSACTION_INVALID');
  } finally {
    sdk.linkSchedulePayment = original;
  }
  assert.equal(calls, 0, 'a validação recusa antes de chamar o SDK');
});

test('serviço: candidatos ordenam pela distância em dias corridos antes do limite de 20', () => {
  const { fetchSchedulePaymentCandidates } = require('../actual/schedule-occurrences-service.js');
  schedule('virada', 20261101, '2026-01-01', -77777);
  const insert = db.prepare(`INSERT INTO transactions (id, acct, category, amount, date, schedule,
    isParent, isChild, parent_id, sort_order) VALUES (?, 'conta', 'cat', ?, ?, NULL, 0, 0, NULL, 0)`);
  // Véspera (31/10) fica a 1 dia do vencimento (01/11); em AAAAMMDD a diferença é 70.
  insert.run('virada-vespera', -77777, 20261031);
  for (let day = 2; day <= 21; day++) insert.run(`virada-${day}`, -77777, 20261100 + day);

  const candidates = fetchSchedulePaymentCandidates('virada', '2026-11-01');
  assert.equal(candidates.length, 20);
  assert.equal(candidates.some(candidate => candidate.id === 'virada-vespera'), true,
    'a véspera do mês anterior está entre as 20 mais próximas');
  assert.equal(candidates.some(candidate => candidate.id === 'virada-21'), false,
    'o candidato a 20 dias fica de fora do limite');
});
