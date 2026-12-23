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
const { scheduleOccurrencesStore: store } = require('../actual/schedule-occurrences.js');

const SCHEMA = fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8');
const NOW = new Date(2026, 3, 1, 12);
const monthly = (extra = {}) => ({
  frequency: 'monthly', interval: 1, start: '2026-01-10', patterns: [], endMode: 'never', ...extra,
});

function budget(t, file = ':memory:') {
  const db = new Database(file);
  t.after(() => db.close());
  db.exec(SCHEMA);
  db.exec(`
    INSERT INTO accounts (id, name, offbudget, closed) VALUES ('conta', 'Conta Exemplo', 0, 0),
      ('poupanca', 'Poupança Exemplo', 1, 0), ('dolar', 'Reserva (USD)', 1, 0);
    INSERT INTO payees (id, name, transfer_acct) VALUES ('para-poupanca', '', 'poupanca');
    INSERT INTO payee_mapping VALUES ('para-poupanca', 'para-poupanca');
  `);
  return db;
}

function schedule(db, id, next, options = {}) {
  const { date = monthly(), op = 'isapprox', account = 'conta', amount = -10000,
    payee = null, completed = 0, deleted = 0 } = options;
  db.prepare('INSERT INTO rules (id, conditions, actions) VALUES (?, ?, ?)').run(`r_${id}`,
    JSON.stringify([{ field: 'account', op: 'is', value: account },
      { field: 'amount', op: 'is', value: amount }, { field: 'date', op, value: date },
      { field: 'payee', op: 'is', value: payee }]), '[]');
  db.prepare('INSERT INTO schedules (id, rule, completed, name, tombstone) VALUES (?, ?, ?, ?, ?)')
    .run(id, `r_${id}`, completed, id, deleted);
  db.prepare(`INSERT INTO schedules_next_date (id, schedule_id, local_next_date, local_next_date_ts,
    base_next_date, base_next_date_ts) VALUES (?, ?, ?, 0, ?, 0)`).run(`n_${id}`, id, next, next);
  db.prepare('INSERT INTO schedules_json_paths VALUES (?, ?, ?, ?, ?)')
    .run(id, '$[3]', '$[0]', '$[1]', '$[2]');
}

function pay(db, id, scheduleId, date, extra = {}) {
  const row = { amount: -10000, acct: 'conta', isParent: 0, isChild: 0, parent: null, peer: null,
    ...extra };
  db.prepare(`INSERT INTO transactions (id, acct, amount, date, schedule, isParent, isChild,
    parent_id, transferred_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, row.acct, row.amount,
    date, scheduleId, row.isParent, row.isChild, row.parent, row.peer);
}

function history(db, id, from = '2026-01-01', to = '2026-03-31', now = NOW) {
  return actual.fetchScheduleHistory({ from, to }, db, now).find(item => item.scheduleId === id);
}
async function startSdk(t) {
  await api.init({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'historico-sdk-')) });
  t.after(() => api.shutdown());
  return (date, options) => api.getScheduleDates(date, options);
}
async function projectedHistory(t, db, range, now) {
  return actual.fetchScheduleHistoryProjected(range, db, now, await startSdk(t));
}
const summary = item => item.occurrences.map(o => [o.dueDate, o.status, o.delayDays]);

test('mensal: pago em dia, pago com 2 dias de atraso e terceiro sem fonte', t => {
  const db = budget(t);
  schedule(db, 'base', 20260410);
  pay(db, 'jan', 'base', 20260110);
  pay(db, 'fev', 'base', 20260212);
  store.record({ scheduleId: 'base', date: '2026-02-10', status: 'paga', source: 'vinculo',
    transactionId: 'fev' });
  const item = history(db, 'base', '2026-01-10');
  assert.deepEqual(summary(item), [['2026-01-10', 'paga', 0], ['2026-02-10', 'paga', 2],
    ['2026-03-10', 'desconhecida', null]]);
  assert.deepEqual(item.coverage, { status: 'parcial', from: '2026-01-10', to: '2026-03-31',
    reasons: ['ocorrencia-sem-evidencia'] });
  assert.deepEqual(item.occurrences[1], {
    key: 'base@2026-02-10@2026-02-10', scheduleId: 'base', nominalDate: '2026-02-10',
    dueDate: '2026-02-10', status: 'paga', evidence: 'vinculo', reason: null,
    transactions: [{ id: 'fev', date: '2026-02-12', amount: -10000, currency: 'BRL' }],
    effectiveDate: '2026-02-12', paidAmount: -10000, currency: 'BRL', delayDays: 2,
    paymentReason: null, expectedAmount: null, expectedAmountReason: 'sem-fonte-historica',
  });
  assert.equal(item.occurrences[2].paidAmount, null);
  assert.equal(item.occurrences[2].paymentReason, 'sem-evidencia');
});

test('pagamento atrasado sem vínculo observado não é adivinhado', t => {
  const db = budget(t);
  schedule(db, 'sem-registro', 20260310);
  pay(db, 'atrasado', 'sem-registro', 20260213);
  const item = history(db, 'sem-registro', '2026-02-01', '2026-02-28');
  assert.deepEqual(summary(item), [['2026-02-10', 'desconhecida', null]]);
  assert.deepEqual(item.unassignedTransactionIds, ['atrasado']);
  assert.ok(item.coverage.reasons.includes('pagamento-nao-atribuido'));
});

test('pulada, antecipada, "Já paga" e próxima data vencida ou futura', t => {
  const db = budget(t);
  schedule(db, 'estados', 20260410);
  pay(db, 'antes', 'estados', 20260108);
  store.record({ scheduleId: 'estados', date: '2026-02-10', status: 'pulada', source: 'pular' });
  store.record({ scheduleId: 'estados', date: '2026-03-10', status: 'paga', source: 'manual' });
  const item = history(db, 'estados', '2026-01-10', '2026-05-31', new Date(2026, 3, 20, 12));
  assert.deepEqual(summary(item), [['2026-01-10', 'paga', -2], ['2026-02-10', 'pulada', null],
    ['2026-03-10', 'resolvida-manualmente', null], ['2026-04-10', 'atrasada', null],
    ['2026-05-10', 'pendente', null]]);
  assert.deepEqual(item.occurrences.map(o => o.evidence),
    ['vinculo', 'pular', 'manual', 'proxima-data', 'proxima-data']);
  assert.equal(item.occurrences[2].paidAmount, null);
  assert.equal(item.occurrences[2].paymentReason, 'sem-comprovacao');
  assert.equal(item.coverage.status, 'completa');
});

test('lacuna observada vira atrasada com origem inferida', t => {
  const db = budget(t);
  schedule(db, 'lacuna', 20260410);
  store.record({ scheduleId: 'lacuna', date: '2026-03-10', status: 'pendente', source: 'inferida' });
  const [row] = history(db, 'lacuna', '2026-03-01', '2026-03-31').occurrences;
  assert.deepEqual([row.status, row.evidence], ['atrasada', 'inferida']);
});

test('registro cujo lançamento sumiu não comprova pagamento', t => {
  const db = budget(t);
  schedule(db, 'sumiu', 20260410);
  store.record({ scheduleId: 'sumiu', date: '2026-03-10', status: 'paga', source: 'vinculo',
    transactionId: 'apagado' });
  const [row] = history(db, 'sumiu', '2026-03-01', '2026-03-31').occurrences;
  assert.deepEqual([row.status, row.reason], ['desconhecida', 'lancamento-do-registro-ausente']);
});

test('split conta como um pagamento, com o total do pai', t => {
  const db = budget(t);
  schedule(db, 'split', 20260210);
  pay(db, 'pai', 'split', 20260110, { isParent: 1 });
  pay(db, 'filho-1', 'split', 20260110, { isChild: 1, parent: 'pai', amount: -6000 });
  pay(db, 'filho-2', 'split', 20260110, { isChild: 1, parent: 'pai', amount: -4000 });
  const [row] = history(db, 'split', '2026-01-01', '2026-01-31').occurrences;
  assert.deepEqual(row.transactions.map(x => x.id), ['pai']);
  assert.equal(row.paidAmount, -10000);
});

test('split vinculado só nos filhos soma os filhos deste agendamento', t => {
  const db = budget(t);
  schedule(db, 'filhos', 20260210);
  pay(db, 'pai-sem-fk', null, 20260110, { isParent: 1 });
  pay(db, 'f1', 'filhos', 20260110, { isChild: 1, parent: 'pai-sem-fk', amount: -6000 });
  pay(db, 'f2', 'filhos', 20260110, { isChild: 1, parent: 'pai-sem-fk', amount: -1000 });
  const [row] = history(db, 'filhos', '2026-01-01', '2026-01-31').occurrences;
  assert.deepEqual(row.transactions.map(x => x.id), ['f1', 'f2']);
  assert.equal(row.paidAmount, -7000);
});

test('fim de recorrência e ajuste de fim de semana', t => {
  const db = budget(t);
  schedule(db, 'fim', 20260412, { date: monthly({ start: '2026-01-10', endMode: 'on_date',
    endDate: '2026-02-10' }) });
  schedule(db, 'semana', 20260410, { date: monthly({ start: '2026-01-10', skipWeekend: true,
    weekendSolveMode: 'after' }) });
  pay(db, 'seg', 'semana', 20260112);
  assert.deepEqual(history(db, 'fim').occurrences.map(o => o.dueDate), ['2026-01-10', '2026-02-10']);
  const [first] = history(db, 'semana').occurrences;
  assert.deepEqual([first.nominalDate, first.dueDate, first.delayDays],
    ['2026-01-10', '2026-01-12', 0]);
});

test('nominais na mesma data ajustada são um vencimento só, como no SDK', t => {
  const db = budget(t);
  schedule(db, 'diario', 20260112, { op: 'is', date: { frequency: 'daily', interval: 1,
    start: '2026-01-10', patterns: [], endMode: 'never', skipWeekend: true,
    weekendSolveMode: 'after' } });
  pay(db, 'um', 'diario', 20260112);
  const rows = history(db, 'diario', '2026-01-12', '2026-01-12').occurrences;
  assert.deepEqual(rows.map(o => [o.nominalDate, o.status, o.transactions.length]),
    [['2026-01-10', 'paga', 1]]);
});

test('dois pagamentos iguais próximos não quitam duas vezes o mesmo vencimento', t => {
  const db = budget(t);
  schedule(db, 'iguais', 20260210);
  pay(db, 'a', 'iguais', 20260110);
  pay(db, 'b', 'iguais', 20260110);
  const item = history(db, 'iguais', '2026-01-01', '2026-01-31');
  assert.deepEqual(item.occurrences.map(o => o.transactions.map(x => x.id)), [['a']]);
  assert.deepEqual(item.unassignedTransactionIds, ['b']);
});

test('transferência com os dois lados vinculados é um pagamento só', t => {
  const db = budget(t);
  schedule(db, 'transf', 20260110, { payee: 'para-poupanca' });
  pay(db, 'saida', 'transf', 20260110, { peer: 'entrada' });
  pay(db, 'entrada', 'transf', 20260110, { peer: 'saida', acct: 'poupanca', amount: 10000 });
  const item = history(db, 'transf', '2026-01-01', '2026-02-28');
  assert.deepEqual(item.occurrences.map(o => [o.status, o.paidAmount]),
    [['paga', -10000], ['atrasada', null]]);
  assert.deepEqual(item.unassignedTransactionIds, []);
});

test('conta em USD devolve centavos na moeda nativa; concluído entra e apagado não', t => {
  const db = budget(t);
  schedule(db, 'usd', 20260110, { account: 'dolar', date: '2026-01-10', completed: 1,
    amount: -999 });
  schedule(db, 'morto', 20260110, { deleted: 1 });
  pay(db, 'd', 'usd', 20260110, { acct: 'dolar', amount: -1234 });
  const [only, ...others] = actual.fetchScheduleHistory(
    { from: '2026-01-01', to: '2026-03-31' }, db, NOW);
  assert.equal(others.length, 0);
  assert.equal(only.completed, true);
  assert.deepEqual([only.occurrences[0].currency, only.occurrences[0].paidAmount], ['USD', -1234]);
});

test('mudar o valor configurado não reescreve o passado', t => {
  const db = budget(t);
  schedule(db, 'valor', 20260210);
  pay(db, 'v', 'valor', 20260110);
  const before = history(db, 'valor', '2026-01-01', '2026-01-31');
  db.prepare("UPDATE rules SET conditions = replace(conditions, '-10000', '-99999')").run();
  const after = history(db, 'valor', '2026-01-01', '2026-01-31');
  assert.deepEqual(after, before);
  assert.equal(after.occurrences[0].expectedAmount, null);
});

test('intervalo sem vencimento devolve lista vazia; intervalo inválido falha', t => {
  const db = budget(t);
  schedule(db, 'vazio', 20260410);
  const item = history(db, 'vazio', '2026-01-11', '2026-01-20');
  assert.deepEqual(item.occurrences, []);
  assert.deepEqual(item.coverage.reasons, ['sem-evidencia-historica']);
  assert.equal(history(db, 'vazio', '2026-04-11', '2026-04-20').coverage.status, 'completa');
  for (const [from, to] of [['2026-02-01', '2026-01-01'], ['ontem', '2026-01-01'],
    ['2000-01-01', '2026-01-01']]) {
    assert.throws(() => history(db, 'vazio', from, to), TypeError);
  }
});

test('ordena por agendamento e vencimento', t => {
  const db = budget(t);
  schedule(db, 'z-ordem', 20260210);
  schedule(db, 'a-ordem', 20260210);
  const rows = actual.fetchScheduleHistory({ from: '2026-01-01', to: '2026-02-28' }, db, NOW);
  assert.deepEqual(rows.map(r => r.scheduleId), ['a-ordem', 'z-ordem']);
  assert.deepEqual(rows[0].occurrences.map(o => o.dueDate), ['2026-01-10', '2026-02-10']);
});

test('não escreve no orçamento nem no registro, e isola os bancos', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'historico-'));
  const first = budget(t, path.join(dir, 'um.sqlite'));
  const second = budget(t, path.join(dir, 'dois.sqlite'));
  for (const db of [first, second]) schedule(db, 'isolado', 20260410);
  pay(first, 'so-no-primeiro', 'isolado', 20260110);
  first.pragma('query_only = ON');
  second.pragma('query_only = ON');
  const before = [store.stamp(), structuredClone(store.read())];
  assert.equal(history(first, 'isolado').occurrences[0].status, 'paga');
  assert.equal(history(second, 'isolado').occurrences[0].status, 'desconhecida');
  assert.equal(history(first, 'isolado').occurrences[0].status, 'paga');
  assert.deepEqual([store.stamp(), store.read()], before);
});

test('valor ausente no lançamento não vira zero', t => {
  const db = budget(t);
  schedule(db, 'sem-valor', 20260210);
  pay(db, 'nulo', 'sem-valor', 20260110, { amount: null });
  const [row] = history(db, 'sem-valor', '2026-01-01', '2026-01-31').occurrences;
  assert.deepEqual([row.status, row.paidAmount, row.paymentReason, row.transactions[0].amount],
    ['paga', null, 'valor-ausente', null]);
});

test('concluído, sem próxima data ou sem calendário não afirma pendência', t => {
  const db = budget(t);
  schedule(db, 'encerrado', 20260110, { completed: 1 });
  schedule(db, 'sem-proxima', null);
  schedule(db, 'sem-calendario', 20260110, { date: { frequency: 'monthly' } });
  const done = history(db, 'encerrado', '2026-03-01', '2026-03-31');
  assert.deepEqual(summary(done), [['2026-03-10', 'desconhecida', null]]);
  const noNext = history(db, 'sem-proxima', '2026-03-01', '2026-03-31');
  assert.deepEqual(summary(noNext), [['2026-03-10', 'desconhecida', null]]);
  assert.ok(noNext.coverage.reasons.includes('sem-proxima-data'));
  const broken = history(db, 'sem-calendario', '2026-03-01', '2026-03-31');
  assert.deepEqual(broken.occurrences, []);
  assert.deepEqual(broken.coverage.reasons, ['calendario-indisponivel']);
});

const SECOND_FRIDAY = { frequency: 'monthly', interval: 1, start: '2026-01-09',
  patterns: [{ type: 'FR', value: 2 }], endMode: 'never' };

function secondFriday(t) {
  const db = budget(t);
  schedule(db, 'sexta', 20260410, { date: SECOND_FRIDAY });
  pay(db, 'fev', 'sexta', 20260213);
  pay(db, 'mar', 'sexta', 20260313);
  return db;
}

test('padrão por dia da semana sem projeção fica indisponível, sem datas inventadas', t => {
  const item = history(secondFriday(t), 'sexta', '2026-01-01', '2026-05-31');
  assert.deepEqual(item.occurrences, []);
  assert.deepEqual(item.coverage.reasons, ['calendario-indisponivel', 'pagamento-nao-atribuido']);
  assert.equal(item.calendarSource, null);
});

test('padrão por dia da semana usa o calendário do SDK', async t => {
  const db = secondFriday(t);
  const [item] = await projectedHistory(t, db, { from: '2026-01-09', to: '2026-05-31' },
    new Date(2026, 4, 14, 12));
  assert.deepEqual(item.occurrences.map(o => [o.dueDate, o.status]), [
    ['2026-01-09', 'desconhecida'], ['2026-02-13', 'paga'], ['2026-03-13', 'paga'],
    ['2026-04-10', 'atrasada'], ['2026-05-08', 'atrasada']]);
  assert.deepEqual(item.unassignedTransactionIds, []);
});

test('primeira ocorrência antecipada pelo fim de semana não some', t => {
  const date = monthly({ skipWeekend: true, weekendSolveMode: 'before' });
  const now = new Date(2026, 0, 20, 12);
  const db = budget(t);
  schedule(db, 'aberta', 20260109, { date });
  schedule(db, 'quitada', 20260109, { date });
  pay(db, 'pg', 'quitada', 20260109);
  const read = id => history(db, id, '2026-01-01', '2026-01-31', now);
  assert.deepEqual(summary(read('aberta')), [['2026-01-09', 'atrasada', null]]);
  assert.equal(read('aberta').occurrences[0].nominalDate, '2026-01-10');
  assert.deepEqual(summary(read('quitada')), [['2026-01-09', 'paga', 0]]);
  assert.deepEqual(read('quitada').unassignedTransactionIds, []);
});

/** Vencimento quitado por cada transação, para cada intervalo consultado. */
function attributions(db, id, ranges) {
  return ranges.map(([from, to]) => {
    const item = history(db, id, from, to);
    return { unassigned: item.unassignedTransactionIds,
      paid: item.occurrences.flatMap(o => o.transactions.map(x => [x.id, o.dueDate])) };
  });
}
const FROM_JAN_AND_FEB = [['2026-01-10', '2026-03-31'], ['2026-02-10', '2026-03-31']];

test('sem próxima data, pagamento sem evidência não quita vencimento algum', t => {
  const db = budget(t);
  schedule(db, 'sem-next', null);
  pay(db, 'tarde', 'sem-next', 20260325);
  const none = { unassigned: ['tarde'], paid: [] };
  assert.deepEqual(attributions(db, 'sem-next', FROM_JAN_AND_FEB), [none, none]);
});

test('o mesmo pagamento tem a mesma atribuição em qualquer intervalo', t => {
  const db = budget(t);
  schedule(db, 'estavel', 20260210);
  pay(db, 'tarde', 'estavel', 20260325);
  const [wide, narrow, march] = attributions(db, 'estavel',
    [...FROM_JAN_AND_FEB, ['2026-03-01', '2026-03-31']]);
  assert.deepEqual(wide, { unassigned: [], paid: [['tarde', '2026-02-10']] });
  assert.deepEqual(narrow, wide);
  assert.deepEqual(march, { unassigned: [], paid: [] });
});

test('data única paga na véspera não fica solta na borda do intervalo', t => {
  const db = budget(t);
  schedule(db, 'unica', 20260201, { date: '2026-02-01' });
  pay(db, 'vespera', 'unica', 20260131);
  assert.deepEqual(history(db, 'unica', '2026-01-01', '2026-01-31').unassignedTransactionIds, []);
  assert.deepEqual(summary(history(db, 'unica', '2026-01-01', '2026-02-28')),
    [['2026-02-01', 'paga', -1]]);
});

test('registro fora do calendário atual aparece com a origem e torna a cobertura parcial', t => {
  const db = budget(t);
  schedule(db, 'mudou', 20260415, { date: monthly({ start: '2026-01-15' }) });
  const save = (date, status, source, transactionId) => store.record(
    { scheduleId: 'mudou', date, status, source, transactionId });
  save('2026-01-10', 'paga', 'vinculo', 'apagado');
  save('2026-02-10', 'paga', 'manual');
  save('2026-03-10', 'pendente', 'inferida');
  const item = history(db, 'mudou', '2026-01-10', '2026-03-12');
  assert.deepEqual(item.occurrences.filter(o => o.dueDate.endsWith('-10'))
    .map(o => [o.dueDate, o.status, o.evidence, o.nominalDate]), [
    ['2026-01-10', 'desconhecida', 'vinculo', null],
    ['2026-02-10', 'resolvida-manualmente', 'manual', null],
    ['2026-03-10', 'atrasada', 'inferida', null]]);
  assert.ok(item.coverage.reasons.includes('registro-fora-do-calendario'));
});

test('passado anterior à regra atual não sai como cobertura completa', t => {
  const db = budget(t);
  schedule(db, 'editada', 20260410, { date: monthly({ start: '2026-04-10' }) });
  const item = history(db, 'editada', '2026-01-01', '2026-03-31');
  assert.equal(item.calendarSource, 'regra-atual');
  assert.deepEqual(item.occurrences, []);
  assert.deepEqual(item.coverage.reasons, ['sem-evidencia-historica']);
});

const DIVERGENT = {
  'dia 31': { start: '2026-01-31' },
  'dia 29': { start: '2026-01-29' },
  'padrão dia 30': { patterns: [{ type: 'day', value: 30 }] },
  'último dia': { patterns: [{ type: 'day', value: -1 }] },
  'vários dias no mês': { patterns: [{ type: 'day', value: 10 }, { type: 'day', value: 25 }],
    skipWeekend: true, weekendSolveMode: 'before' },
  'término por contagem': { start: '2026-01-20', patterns: [{ type: 'day', value: 10 }],
    endMode: 'after_n_occurrences', endOccurrences: 3 },
  'término por data sem a data': { endMode: 'on_date' },
  'anual em 29 de fevereiro': { frequency: 'yearly', start: '2024-02-29' },
};

for (const [name, extra] of Object.entries(DIVERGENT)) {
  test(`sem projeção, ${name} fica indisponível, sem datas inventadas`, t => {
    const db = budget(t);
    schedule(db, 'fora', 20260510, { date: monthly(extra) });
    pay(db, 'pg', 'fora', 20260410);
    const item = history(db, 'fora', '2026-01-01', '2026-05-31', new Date(2026, 4, 14, 12));
    assert.equal(item.calendarSource, null);
    assert.deepEqual(item.occurrences, []);
    assert.deepEqual(item.coverage.reasons, ['calendario-indisponivel', 'pagamento-nao-atribuido']);
  });
}

test('limite de períodos do cálculo local torna a cobertura parcial', t => {
  const db = budget(t);
  schedule(db, 'antiga', 20260410, { date: monthly({ start: '2000-01-10' }) });
  schedule(db, 'no-limite', 20260410, { date: monthly({ start: '2001-05-10' }) });
  pay(db, 'mar', 'antiga', 20260310);
  const item = history(db, 'antiga', '2026-01-01', '2026-04-30');
  assert.equal(item.coverage.status, 'parcial');
  assert.ok(item.coverage.reasons.includes('calendario-truncado'));
  const within = history(db, 'no-limite', '2026-01-01', '2026-04-09');
  assert.equal(within.occurrences.length, 3);
  assert.ok(!within.coverage.reasons.includes('calendario-truncado'));
});

test('split não atribuído lista todos os filhos, uma vez cada', t => {
  const db = budget(t);
  schedule(db, 'soltos', 20260310);
  pay(db, 'pai-sem-fk', null, 20260213, { isParent: 1 });
  pay(db, 'f1', 'soltos', 20260213, { isChild: 1, parent: 'pai-sem-fk', amount: -6000 });
  pay(db, 'f2', 'soltos', 20260213, { isChild: 1, parent: 'pai-sem-fk', amount: -4000 });
  schedule(db, 'com-pai', 20260310);
  pay(db, 'pai', 'com-pai', 20260213, { isParent: 1 });
  pay(db, 'c1', 'com-pai', 20260213, { isChild: 1, parent: 'pai' });
  const read = id => history(db, id, '2026-02-01', '2026-02-28').unassignedTransactionIds;
  assert.deepEqual(read('soltos'), ['f1', 'f2']);
  assert.deepEqual(read('com-pai'), ['pai']);
});

// A interface mantém `patterns` na troca de mensal para anual; o SDK os ignora fora da mensal.
const YEARLY_WITH_PATTERNS = { frequency: 'yearly', start: '2024-03-15',
  patterns: [{ type: 'day', value: 10 }] };

test('anual com `patterns` guardado vence no dia do começo da regra', t => {
  const db = budget(t);
  schedule(db, 'anuidade', 20260315, { date: monthly(YEARLY_WITH_PATTERNS) });
  pay(db, 'pg', 'anuidade', 20250315);
  const item = history(db, 'anuidade', '2025-01-01', '2026-12-31', new Date(2026, 4, 14, 12));
  assert.deepEqual(item.occurrences.map(o => [o.dueDate, o.status]),
    [['2025-03-15', 'paga'], ['2026-03-15', 'atrasada']]);
  assert.deepEqual(item.unassignedTransactionIds, []);
});

/** Padrões que ficam com o cálculo local: cada um é comparado com o SDK. */
function keptRules() {
  const weekends = [{}, { skipWeekend: true, weekendSolveMode: 'before' },
    { skipWeekend: true, weekendSolveMode: 'after' }];
  const shapes = [
    { start: '2026-01-10' }, { start: '2026-01-31', frequency: 'weekly' },
    { start: '2026-01-10', frequency: 'daily' }, { start: '2026-01-10', frequency: 'daily',
      interval: 3 }, { start: '2026-01-01', frequency: 'weekly', interval: 2 },
    { start: '2026-01-28' }, { start: '2026-01-01', interval: 2 },
    { start: '2026-01-20', patterns: [{ type: 'day', value: 10 }] },
    { start: '2026-01-20', interval: 3, patterns: [{ type: 'day', value: 1 }] },
    { start: '2026-01-05', patterns: [{ type: 'day', value: 28 }] },
    { start: '2024-02-28', frequency: 'yearly' }, { start: '2025-03-15', frequency: 'yearly' },
    YEARLY_WITH_PATTERNS,
    { ...YEARLY_WITH_PATTERNS, patterns: [{ type: 'day', value: 10 }, { type: 'day', value: 25 }] },
    { ...YEARLY_WITH_PATTERNS, patterns: [{ type: 'FR', value: 2 }] },
  ];
  // 2026-05-10 é domingo e 2026-02-28 é sábado: término em cima do ajuste.
  const ends = [{}, ...['2026-02-28', '2026-05-10', '2026-05-11']
    .map(endDate => ({ endMode: 'on_date', endDate }))];
  return shapes.flatMap(shape => weekends.flatMap(weekend => ends.map(end =>
    monthly({ ...shape, ...weekend, ...end }))));
}

test('padrões mantidos no cálculo local concordam com o SDK', async t => {
  const db = budget(t);
  keptRules().forEach((date, index) => {
    const id = `r${String(index).padStart(3, '0')}`;
    schedule(db, id, 20260511, { date });
    pay(db, `p-${id}`, id, 20260309);
  });
  const getDates = await startSdk(t);
  const now = new Date(2026, 4, 14, 12);
  for (const [from, to] of [['2026-01-01', '2026-05-09'], ['2026-03-02', '2026-03-02'],
    ['2026-02-01', '2026-12-31']]) {
    const local = actual.fetchScheduleHistory({ from, to }, db, now);
    const sdk = await actual.fetchScheduleHistoryProjected({ from, to }, db, now, getDates);
    for (const [index, item] of local.entries()) {
      assert.equal(item.calendarSource, 'regra-atual', item.scheduleId);
      assert.deepEqual([item.dateSource, sdk[index].dateSource], ['local', 'sdk'], item.scheduleId);
      assert.deepEqual({ ...item, dateSource: 'sdk' }, sdk[index], `${item.scheduleId} ${from}..${to} `
        + JSON.stringify(keptRules()[index]));
    }
  }
});
