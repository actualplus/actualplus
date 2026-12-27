'use strict';
// Registro de ocorrências de agendamento no Actual+ e a derivação pura do
// estado: paga por vínculo, pulada, "já paga" manual e as pendentes inferidas
// quando o `next_date` do Actual salta mais de um intervalo.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { emBanco, esvaziar } = require('./_documentos.js');

const {
  createScheduleOccurrencesStore, deriveOccurrences, statusOf,
} = require('../actual/schedule-occurrences.js');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'schedule-occurrences-'));
const filePath = path.join(tmp, 'schedule-occurrences.json');

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
test.afterEach(() => {
  for (const name of fs.readdirSync(tmp)) fs.rmSync(path.join(tmp, name), { force: true });
});

/** @param {number[]} dates @param {Record<string, any>} [records] */
function recordsOf(dates, records = {}) {
  const map = new Map();
  for (const dateInt of dates) {
    const iso = String(dateInt);
    const key = `${iso.slice(0, 4)}-${iso.slice(4, 6)}-${iso.slice(6, 8)}`;
    if (records[key]) map.set(dateInt, records[key]);
  }
  return map;
}

test('gravar um vínculo retira o ID das outras datas e preserva os demais pagamentos', () => {
  const store = createScheduleOccurrencesStore({ filePath });
  const scheduleId = 's';
  const paid = { status: 'paga', source: 'vinculo' };
  store.recordBatch({ scheduleId, occurrences: [
    { ...paid, date: '2026-09-15', transactionId: 'tx', additionalTransactionIds: ['a', 'b'] },
    { ...paid, date: '2026-10-15', transactionId: 'c', additionalTransactionIds: ['tx'] },
  ] });
  store.record({ ...paid, scheduleId, date: '2026-11-15', transactionId: 'tx' });
  assert.deepEqual(store.read().schedules[scheduleId].occurrences, {
    '2026-09-15': { ...paid, transactionId: 'a', additionalTransactionIds: ['b'] },
    '2026-10-15': { ...paid, transactionId: 'c' },
    '2026-11-15': { ...paid, transactionId: 'tx' },
  });
});

test('pagamento atrasado em outubro cobre 15/10 e 15/11 vira pendente inferida', () => {
  const dates = [20261015, 20261115];
  const result = deriveOccurrences({
    dates,
    nextDateInt: 20261215,
    observedNextDateInt: 20261015,
    linked: [{ id: 'tx-19-10', date: 20261019 }],
    records: new Map(),
  });
  assert.deepEqual([...result.covered.keys()], [20261015]);
  assert.deepEqual(result.covered.get(20261015),
    { status: 'paga', source: 'vinculo', transactionId: 'tx-19-10' });
  assert.deepEqual(result.inferred, [20261115]);
  assert.equal(result.lastCoveredInt, 20261015);
});

test('agendamento em dia não infere nada', () => {
  const result = deriveOccurrences({
    dates: [20261105],
    nextDateInt: 20261205,
    observedNextDateInt: 20261105,
    linked: [{ id: 'tx-05-11', date: 20261105 }],
    records: new Map(),
  });
  assert.deepEqual([...result.covered.keys()], [20261105]);
  assert.deepEqual(result.inferred, []);
});

test('sem observação anterior não há inferência: histórico antigo não é backfill', () => {
  const result = deriveOccurrences({
    dates: [20260815, 20260915, 20261015],
    nextDateInt: 20261115,
    linked: [],
    records: new Map(),
  });
  assert.deepEqual(result.inferred, []);
  assert.equal(result.lastCoveredInt, null);
});

test('um lançamento cobre uma ocorrência só: a mais antiga não coberta', () => {
  const result = deriveOccurrences({
    dates: [20260915, 20261015, 20261115],
    nextDateInt: 20261215,
    observedNextDateInt: 20260915,
    linked: [{ id: 'tx-19-09', date: 20260919 }],
    records: new Map(),
  });
  assert.deepEqual([...result.covered.keys()], [20260915]);
  assert.deepEqual(result.inferred, [20261015, 20261115]);
});

test('janela de antecipação usa dias de calendário na virada do mês', () => {
  const result = deriveOccurrences({
    dates: [20260101, 20260201, 20260301],
    nextDateInt: 20260401,
    observedNextDateInt: 20260101,
    linked: [
      { id: 'tx-01-01', date: 20260101 },
      { id: 'tx-31-01', date: 20260131 },
      { id: 'tx-28-02', date: 20260228 },
    ],
    records: new Map(),
  });
  assert.deepEqual([...result.covered.keys()], [20260101, 20260201, 20260301]);
  assert.equal(result.covered.get(20260101).transactionId, 'tx-01-01');
  assert.equal(result.covered.get(20260201).transactionId, 'tx-31-01');
  assert.equal(result.covered.get(20260301).transactionId, 'tx-28-02');
  assert.deepEqual(result.inferred, []);
});

test('pular grava pulada e a ocorrência não vira inferida', () => {
  const dates = [20261015, 20261115];
  const records = recordsOf(dates, {
    '2026-11-15': { status: 'pulada', source: 'pular' },
  });
  const result = deriveOccurrences({
    dates, nextDateInt: 20261215, observedNextDateInt: 20261015,
    linked: [{ id: 'tx-19-10', date: 20261019 }],
    records,
  });
  assert.deepEqual(result.inferred, []);
  assert.equal(result.covered.get(20261115).status, 'pulada');
});

test('"já paga" resolve a divergência e ela não volta na leitura seguinte', () => {
  const before = deriveOccurrences({
    dates: [20261015, 20261115], nextDateInt: 20261215, observedNextDateInt: 20261015,
    linked: [{ id: 'tx-19-10', date: 20261019 }], records: new Map(),
  });
  assert.deepEqual(before.inferred, [20261115]);
  const store = createScheduleOccurrencesStore(emBanco(filePath));
  store.record({ scheduleId: 'mensal', date: '2026-11-15', status: 'paga', source: 'manual' });
  const records = recordsOf([20261015, 20261115], {
    '2026-11-15': store.read().schedules.mensal.occurrences['2026-11-15'],
  });
  const after = deriveOccurrences({
    dates: [20261015, 20261115], nextDateInt: 20261215, observedNextDateInt: 20261015,
    linked: [{ id: 'tx-19-10', date: 20261019 }], records,
  });
  assert.deepEqual(after.inferred, []);
  assert.equal(statusOf(after, 20261115), null);
});

test('statusOf separa paga, pulada, inferida e passada', () => {
  const result = deriveOccurrences({
    dates: [20261015, 20261115], nextDateInt: 20261215, observedNextDateInt: 20261015,
    linked: [{ id: 'tx-19-10', date: 20261019 }], records: new Map(),
  });
  assert.deepEqual(statusOf(result, 20261015), { status: 'paga', source: 'vinculo', transactionId: 'tx-19-10' });
  assert.deepEqual(statusOf(result, 20261115), { status: 'pendente', source: 'inferida', divergence: true });
  assert.equal(statusOf(result, 20260915), null);
});

test('store grava por agendamento e data, com validação e gravação no banco', () => {
  const store = createScheduleOccurrencesStore(emBanco(filePath));
  store.record({ scheduleId: 'luz', date: '2026-11-15', status: 'paga', source: 'vinculo', transactionId: 'tx-1' });
  store.record({ scheduleId: 'luz', date: '2026-10-15', status: 'pulada', source: 'pular' });
  assert.equal(fs.existsSync(filePath), false, 'a gravação vai ao banco');
  assert.deepEqual(store.read().schedules.luz.occurrences['2026-11-15'],
    { status: 'paga', source: 'vinculo', transactionId: 'tx-1' });
  assert.equal(Object.keys(store.read().schedules.luz.occurrences).length, 2);
  assert.equal(store.read().schedules.outro, undefined);
  assert.throws(() => store.record({ scheduleId: 'luz', date: '2026-11-15', status: 'talvez', source: 'manual' }),
    /status/);
  assert.throws(() => store.record({ scheduleId: 'luz', date: '15/11/2026', status: 'paga', source: 'manual' }),
    /data/);
});

test('observeMany grava o next_date e a evidência de quitação, idempotente no retry', () => {
  const store = createScheduleOccurrencesStore(emBanco(filePath));
  store.observeMany([{ scheduleId: 'agua', date: '2026-11-08', namespace: 'ns',
    occurrences: [{ date: '2026-11-01', status: 'paga', source: 'vinculo', transactionId: 'tx-1' }] }]);
  assert.deepEqual(store.read().schedules.agua, {
    nextDate: '2026-11-08', namespace: 'ns',
    occurrences: { '2026-11-01': { status: 'paga', source: 'vinculo', transactionId: 'tx-1' } },
  });
  const stamp = store.stamp();
  // O retry da mesma leitura reescreve a mesma chave/valor: nada é regravado.
  store.observeMany([{ scheduleId: 'agua', date: '2026-11-08', namespace: 'ns',
    occurrences: [{ date: '2026-11-01', status: 'paga', source: 'vinculo', transactionId: 'tx-1' }] }]);
  assert.equal(store.stamp(), stamp);
});

test('vínculos de ocorrências com a mesma data sobrevivem ao avanço do next_date', () => {
  const store = createScheduleOccurrencesStore(emBanco(filePath));
  const linked = [{ id: 'a', date: 20261117 }, { id: 'b', date: 20261118 }];
  const earlier = deriveOccurrences({ dates: [20261115, 20261115], nextDateInt: 20261115, linked });
  const [transactionId, ...additionalTransactionIds] = earlier.latePayments.get(20261115);
  assert.deepEqual([transactionId, ...additionalTransactionIds], ['a', 'b']);
  store.observeMany([{ scheduleId: 'agua', date: '2026-11-15', namespace: 'ns', occurrences: [
    { date: '2026-11-15', status: 'paga', source: 'vinculo', transactionId, additionalTransactionIds },
  ] }]);
  const dates = [20261115, 20261115, 20261122];
  const records = recordsOf(dates, store.read().schedules.agua.occurrences);
  const reloaded = deriveOccurrences({ dates, nextDateInt: 20261122, linked, records });
  assert.equal(reloaded.paidCounts.get(20261115), 2);
  assert.equal(reloaded.covered.has(20261122), false);
});

test('documento corrompido é lido como vazio com aviso', () => {
  esvaziar(filePath);
  fs.writeFileSync(filePath, '{nope', 'utf8');
  const warnings = [];
  const store = createScheduleOccurrencesStore(emBanco(filePath, { onWarning: message => warnings.push(message) }));
  assert.equal(Object.keys(store.read().schedules).length, 0);
  assert.equal(warnings.length, 1);
});

test('avanço sem FK não cria quitação na data observada', () => {
  const result = deriveOccurrences({
    dates: [20261101], nextDateInt: 20261108, observedNextDateInt: 20261101,
  });
  assert.equal(result.covered.has(20261101), false);
});

test('a data exata posterior captura o pagamento antes de aplicar tolerância à âncora', () => {
  const result = deriveOccurrences({
    dates: [20261101, 20261108], nextDateInt: 20261115, observedNextDateInt: 20261101,
    linked: [{ id: 'tx', date: 20261108 }],
  });
  assert.equal(result.covered.has(20261101), false);
  assert.equal(result.covered.get(20261108)?.transactionId, 'tx');
});

test('registro de quitação perde efeito quando a transação deixa de ter FK', () => {
  const result = deriveOccurrences({
    dates: [20261101], nextDateInt: 20261108,
    records: recordsOf([20261101], {
      '2026-11-01': { status: 'paga', source: 'vinculo', transactionId: 'desvinculada' },
    }),
  });
  assert.equal(result.covered.has(20261101), false);
});

test('pareamento por intervalo mantém a ordem e os limites das três passadas', () => {
  const result = deriveOccurrences({
    dates: [20261115, 20261105, 20261030, 20261105, 20261109, 20261105],
    nextDateInt: 20261115,
    observedNextDateInt: 20261030,
    maxPaymentDate: 20261117,
    linked: [
      { id: 'depois-do-limite', date: 20261118 },
      { id: 'a-filho', date: 20261105, isChild: true, parentId: 'split', aliasIds: ['outra-perna'] },
      { id: 'adiantado', date: 20261103 },
      { id: 'z-exato', date: 20261105 },
      { id: 'atraso-ancora', date: 20261101 },
      { id: 'atraso-intermediario', date: 20261110 },
      { id: 'atraso-atual', date: 20261117 },
      { id: 'fora-do-historico', date: 20261001 },
      { id: 'nao-quitado', date: 20261109, unsettled: true },
    ],
  });

  assert.deepEqual([...result.paymentDueDates], [
    ['z-exato', 20261105], ['split', 20261105], ['a-filho', 20261105], ['outra-perna', 20261105],
    ['adiantado', 20261105], ['atraso-ancora', 20261030],
    ['atraso-intermediario', 20261109], ['atraso-atual', 20261115],
  ]);
  assert.deepEqual([...result.latePayments], [
    [20261030, ['atraso-ancora']], [20261109, ['atraso-intermediario']], [20261115, ['atraso-atual']],
  ]);
  assert.deepEqual(result.inferred, []);
});
