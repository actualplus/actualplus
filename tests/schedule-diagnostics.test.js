'use strict';
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const api = require('@actual-app/api');
const actual = require('../actual/index.js');
const { diagnoseSchedule } = require('../actual/schedule-diagnostics.js');
const { scheduleOccurrencesStore: store } = require('../actual/schedule-occurrences.js');

const CUTOFF = '2026-04-01';

function occurrence(dueDate, status, extra = {}) {
  return { key: `s@${dueDate}@${dueDate}`, dueDate, status, effectiveDate: null,
    paidAmount: null, currency: null, delayDays: null, paymentReason: null, ...extra };
}

function paid(dueDate, delayDays = 0, extra = {}) {
  return occurrence(dueDate, 'paga', { effectiveDate: dueDate, delayDays, paidAmount: -10000,
    currency: 'BRL', ...extra });
}

/** @returns {any} histórico sintético, só com o que o diagnóstico lê */
function history(occurrences, extra = {}) {
  return { scheduleId: 's', name: 'Exemplo', completed: false, calendarSource: 'regra-atual',
    dateSource: 'local',
    coverage: { status: 'completa', from: '2026-01-01', to: '2026-12-31', reasons: [] },
    unassignedTransactionIds: [], occurrences, ...extra };
}

const diagnose = (occurrences, extra) => diagnoseSchedule(history(occurrences, extra), CUTOFF);
const EMPTY_STATS = { sample: 0, median: null, min: null, max: null };

test('duas quitadas de duas elegíveis; a sem evidência fica fora do denominador', () => {
  const result = diagnose([paid('2026-01-10', 0), paid('2026-02-10', 2),
    occurrence('2026-03-10', 'desconhecida')]);
  assert.equal(result.total, 3);
  assert.deepEqual(result.byStatus, { paga: 2, pulada: 0, pendente: 0, atrasada: 0,
    'resolvida-manualmente': 0, desconhecida: 1 });
  assert.deepEqual(result.settlement, { paid: 2, eligible: 2, rate: 1, reason: null,
    excluded: { 'vencimento-nao-alcancado': 0, 'pagamento-futuro': 0, pulada: 0, pendente: 0,
      'resolvida-manualmente': 0, desconhecida: 1 } });
  assert.deepEqual(result.delay,
    { sample: 2, median: 1, min: 0, max: 2, early: 0, onTime: 1, late: 1 });
});

test('uma atrasada e uma paga dão taxa 0,5', () => {
  const { settlement } = diagnose([paid('2026-01-10'), occurrence('2026-02-10', 'atrasada')]);
  assert.deepEqual([settlement.paid, settlement.eligible, settlement.rate], [1, 2, 0.5]);
});

test('cada ocorrência fora do denominador tem um só motivo, e o vencimento precede', () => {
  const { settlement, total } = diagnose([
    occurrence('2026-01-10', 'pulada'),
    occurrence('2026-02-10', 'resolvida-manualmente'),
    occurrence('2026-03-10', 'pendente'),
    occurrence(CUTOFF, 'atrasada'),
    paid('2026-05-10', -30),
  ]);
  assert.equal(total, 5);
  assert.deepEqual(settlement, { paid: 0, eligible: 0, rate: null, reason: 'sem-elegiveis',
    excluded: { 'vencimento-nao-alcancado': 2, 'pagamento-futuro': 0, pulada: 1, pendente: 1,
      'resolvida-manualmente': 1, desconhecida: 0 } });
});

test('sem ocorrências, estatísticas são nulas e não zero', () => {
  const result = diagnose([]);
  assert.deepEqual([result.total, result.settlement.rate, result.settlement.reason],
    [0, null, 'sem-elegiveis']);
  assert.deepEqual(result.delay, { ...EMPTY_STATS, early: 0, onTime: 0, late: 0 });
  assert.deepEqual(result.paidAmounts.byCurrency, { BRL: EMPTY_STATS, USD: EMPTY_STATS });
  assert.equal(result.lastEvidence, null);
});

test('antecipação preserva o sinal do atraso, inclusive com vencimento não alcançado', () => {
  const { delay } = diagnose([paid('2026-01-10', -3),
    paid('2026-05-10', -20, { effectiveDate: '2026-03-20' }), paid('2026-02-10', null)]);
  assert.deepEqual(delay,
    { sample: 2, median: -11.5, min: -20, max: -3, early: 2, onTime: 0, late: 0 });
});

test('valores separados por moeda; os desconhecidos contam como quitados', () => {
  const unpriced = paymentReason => ({ paidAmount: null, currency: null, paymentReason });
  const result = diagnose([
    paid('2026-01-10', 0, { paidAmount: -5000 }),
    paid('2026-01-11', 0, { paidAmount: 2000 }),
    paid('2026-01-12', 0, { paidAmount: -999, currency: 'USD' }),
    paid('2026-01-13', 0, unpriced('moedas-diferentes')),
    paid('2026-01-14', 0, { ...unpriced('valor-ausente'), currency: 'BRL' }),
    paid('2026-01-15', 0, { currency: null, paymentReason: 'moeda-desconhecida' }),
  ]);
  assert.deepEqual(result.paidAmounts, {
    byCurrency: { BRL: { sample: 2, median: -1500, min: -5000, max: 2000 },
      USD: { sample: 1, median: -999, min: -999, max: -999 } },
    excluded: { 'moedas-diferentes': 1, 'valor-ausente': 1, 'moeda-desconhecida': 1 },
  });
  assert.deepEqual([result.settlement.paid, result.settlement.eligible], [6, 6]);
});

test('quantidade par de valores tem mediana em centavos inteiros', () => {
  const { paidAmounts } = diagnose([paid('2026-01-10', 0, { paidAmount: -10000 }),
    paid('2026-02-10', 0, { paidAmount: -10003 })]);
  assert.equal(paidAmounts.byCurrency.BRL.median, -10001);
});

test('última evidência é a data efetiva mais recente, com desempate pelo vencimento', () => {
  const rows = [paid('2026-01-10', 0, { effectiveDate: '2026-03-05' }),
    paid('2026-02-10', 0, { effectiveDate: '2026-03-05' }), paid('2026-03-01')];
  const expected = { key: 's@2026-02-10@2026-02-10', dueDate: '2026-02-10',
    effectiveDate: '2026-03-05' };
  assert.deepEqual(diagnose(rows).lastEvidence, expected);
  assert.deepEqual(diagnose([...rows].reverse()).lastEvidence, expected);
});

test('cobertura, não atribuídos e ausência de fonte do previsto são repassados', () => {
  const coverage = { status: 'parcial', from: '2026-01-01', to: '2026-03-31',
    reasons: ['pagamento-nao-atribuido'] };
  const result = diagnose([paid('2026-01-10')],
    { coverage, unassignedTransactionIds: ['a', 'b'] });
  assert.deepEqual(result.coverage, coverage);
  assert.equal(result.unassignedCount, 2);
  assert.deepEqual([result.scheduleId, result.name, result.completed, result.cutoffDate],
    ['s', 'Exemplo', false, CUTOFF]);
  assert.deepEqual([result.expectedDifference, result.expectedDifferenceReason],
    [null, 'sem-fonte-historica']);
});

test('vencida com pagamento futuro sai da taxa, do atraso, do valor e da evidência', () => {
  const future = paid('2026-03-10', 27, { effectiveDate: '2026-04-06', paidAmount: -77000 });
  const result = diagnose([paid('2026-01-10'), future]);
  assert.deepEqual([result.settlement.paid, result.settlement.eligible], [1, 1]);
  assert.equal(result.settlement.excluded['pagamento-futuro'], 1);
  assert.equal(result.futurePaymentCount, 1);
  assert.equal(result.byStatus.paga, 2);
  assert.deepEqual([result.delay.sample, result.delay.max], [1, 0]);
  assert.deepEqual(result.paidAmounts.byCurrency.BRL,
    { sample: 1, median: -10000, min: -10000, max: -10000 });
  assert.equal(result.lastEvidence.dueDate, '2026-01-10');
});

test('pagamento na data de corte conta como pago', () => {
  const result = diagnose([paid('2026-03-10', 22, { effectiveDate: CUTOFF })]);
  assert.deepEqual([result.settlement.paid, result.settlement.eligible], [1, 1]);
  assert.deepEqual([result.futurePaymentCount, result.delay.sample], [0, 1]);
  assert.equal(result.lastEvidence.effectiveDate, CUTOFF);
});

test('vencimento não alcançado precede o pagamento futuro, com um motivo só', () => {
  const result = diagnose([paid('2026-05-10', 0)]);
  assert.equal(result.settlement.excluded['vencimento-nao-alcancado'], 1);
  assert.equal(result.settlement.excluded['pagamento-futuro'], 0);
  assert.deepEqual([result.futurePaymentCount, result.delay.sample, result.lastEvidence],
    [1, 0, null]);
});

test('data de corte inválida falha', () => {
  assert.throws(() => diagnoseSchedule(history([]), 'hoje'), TypeError);
});

const SCHEMA = fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8');

function addSchedule(db, id, payee = null) {
  const date = { frequency: 'monthly', interval: 1, start: '2026-01-10', patterns: [],
    endMode: 'never' };
  db.prepare('INSERT INTO rules (id, conditions, actions) VALUES (?, ?, ?)').run(`r_${id}`,
    JSON.stringify([{ field: 'account', op: 'is', value: 'conta' },
      { field: 'amount', op: 'is', value: -10000 }, { field: 'date', op: 'isapprox', value: date },
      { field: 'payee', op: 'is', value: payee }]), '[]');
  db.prepare('INSERT INTO schedules (id, rule, completed, name, tombstone) VALUES (?, ?, 0, ?, 0)')
    .run(id, `r_${id}`, id);
  db.prepare(`INSERT INTO schedules_next_date (id, schedule_id, local_next_date, local_next_date_ts,
    base_next_date, base_next_date_ts) VALUES (?, ?, 20260210, 0, 20260210, 0)`).run(`n_${id}`, id);
  db.prepare('INSERT INTO schedules_json_paths VALUES (?, ?, ?, ?, ?)')
    .run(id, '$[3]', '$[0]', '$[1]', '$[2]');
}

function syntheticBudget(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'diagnostico-'));
  const db = new Database(path.join(dir, 'db.sqlite'));
  t.after(() => db.close());
  db.exec(SCHEMA);
  db.exec(`
    INSERT INTO accounts (id, name, offbudget, closed) VALUES ('conta', 'Conta Exemplo', 0, 0),
      ('poupanca', 'Poupança Exemplo', 1, 0);
    INSERT INTO payees (id, name, transfer_acct) VALUES ('para-poupanca', '', 'poupanca');
    INSERT INTO payee_mapping VALUES ('para-poupanca', 'para-poupanca');
  `);
  addSchedule(db, 'b-transferencia', 'para-poupanca');
  addSchedule(db, 'a-split');
  db.exec(`
    INSERT INTO transactions (id, acct, amount, date, schedule, isParent, isChild, parent_id,
      transferred_id) VALUES
      ('pai', 'conta', -10000, 20260110, 'a-split', 1, 0, NULL, NULL),
      ('filho-1', 'conta', -6000, 20260110, 'a-split', 0, 1, 'pai', NULL),
      ('filho-2', 'conta', -4000, 20260110, 'a-split', 0, 1, 'pai', NULL),
      ('saida', 'conta', -10000, 20260110, 'b-transferencia', 0, 0, NULL, 'entrada'),
      ('entrada', 'poupanca', 10000, 20260110, 'b-transferencia', 0, 0, NULL, 'saida');
  `);
  return db;
}

test('leitura completa conta split e transferência uma vez e não grava nada', async t => {
  const db = syntheticBudget(t);
  db.pragma('query_only = ON');
  const before = [store.stamp(), structuredClone(store.read()), db.serialize()];
  await api.init({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'diagnostico-sdk-')) });
  t.after(() => api.shutdown());

  const result = await actual.fetchScheduleDiagnostics(
    { from: '2026-01-01', to: '2026-01-31' }, db, new Date(2026, 3, 1, 12),
    (date, options) => api.getScheduleDates(date, options));

  assert.deepEqual(result.map(item => item.scheduleId), ['a-split', 'b-transferencia']);
  for (const item of result) {
    assert.equal(item.cutoffDate, CUTOFF);
    assert.deepEqual([item.total, item.byStatus.paga, item.unassignedCount], [1, 1, 0]);
    assert.deepEqual(item.paidAmounts.byCurrency.BRL,
      { sample: 1, median: -10000, min: -10000, max: -10000 });
  }
  assert.deepEqual([store.stamp(), store.read(), db.serialize()], before);
});
