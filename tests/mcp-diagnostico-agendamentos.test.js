'use strict';
// MCP `diagnostico_agendamentos` sobre um orçamento sintético, pelas leituras reais.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const api = require('@actual-app/api');
const actual = require('../actual/index.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { createExecutor } = require('../daemon/ferramentas/modulos/61-diagnostico-agendamentos.js');
const { scheduleOccurrencesStore: store } = require('../actual/schedule-occurrences.js');

const SCHEMA = fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8');
const TODAY = '2026-04-01';
const NAME = 'diagnostico_agendamentos';

function schedule(db, id, options = {}) {
  const { account = 'conta', amount = -12345, op = 'is', completed = 0,
    start = '2026-01-10', next = 20260410, patterns = [] } = options;
  const date = options.date
    ?? { frequency: 'monthly', interval: 1, start, patterns, endMode: 'never' };
  const conditions = [{ field: 'account', op: 'is', value: account },
    { field: 'amount', op, value: amount }, { field: 'date', op: 'isapprox', value: date },
    { field: 'payee', op: 'is', value: null }];
  db.prepare('INSERT INTO rules (id, conditions, actions) VALUES (?, ?, ?)').run(`r_${id}`,
    JSON.stringify(conditions),
    JSON.stringify([{ op: 'set', field: 'category', value: 'mercado' }]));
  db.prepare('INSERT INTO schedules (id, rule, completed, name, tombstone) VALUES (?, ?, ?, ?, 0)')
    .run(id, `r_${id}`, completed, `Agendamento ${id}`);
  db.prepare(`INSERT INTO schedules_next_date (id, schedule_id, local_next_date, local_next_date_ts,
    base_next_date, base_next_date_ts) VALUES (?, ?, ?, 0, ?, 0)`).run(`n_${id}`, id, next, next);
  db.prepare('INSERT INTO schedules_json_paths VALUES (?, ?, ?, ?, ?)')
    .run(id, '$[3]', '$[0]', '$[1]', '$[2]');
}

function pay(db, id, scheduleId, date, amount = -12345, account = 'conta') {
  db.prepare(`INSERT INTO transactions (id, acct, amount, date, schedule, isParent, isChild)
    VALUES (?, ?, ?, ?, ?, 0, 0)`).run(id, account, amount, date, scheduleId);
}

function budget(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(SCHEMA);
  db.exec(`INSERT INTO accounts (id, name, offbudget, closed) VALUES
    ('conta', 'Conta Exemplo', 0, 0), ('dolar', 'Reserva (USD)', 1, 0);
    INSERT INTO category_groups (id, name, is_income, hidden) VALUES ('g', 'Casa', 0, 0);
    INSERT INTO categories (id, name, cat_group, hidden) VALUES ('mercado', 'Mercado', 'g', 0);`);
  return db;
}

/** `a-brl` paga jan, fev e, com data futura, mar; `b-usd` recebe em dólar; `c-fim` concluído. */
function fixture(t) {
  const db = budget(t);
  schedule(db, 'a-brl', { start: '2026-01-28', next: 20260328 });
  schedule(db, 'b-usd', { account: 'dolar', amount: 999 });
  schedule(db, 'c-fim', { completed: 1 });
  pay(db, 'jan', 'a-brl', 20260128);
  pay(db, 'fev', 'a-brl', 20260228);
  pay(db, 'mar', 'a-brl', 20260402, -77000);
  pay(db, 'usd', 'b-usd', 20260110, 999, 'dolar');
  return db;
}

function sourcesFor(db, budgetId = 'orcamento-a') {
  return {
    today: () => TODAY,
    budgetId: () => budgetId,
    definicoesAgendamentos: () => actual.fetchScheduleDefinitions(db),
    historicoAgendamentos: (range, now) => actual.fetchScheduleHistory(range, db, now),
  };
}

const call = (db, args) => runTool(sourcesFor(db), NAME, args);
const rejects = (db, args, pattern) => assert.rejects(call(db, args),
  (/** @type {any} */ error) => error.toolError === true && pattern.test(error.message));

test('resumo: definição atual e diagnóstico em decimal, com sinal e moeda', async t => {
  const result = await call(fixture(t), {});
  assert.deepEqual([result.from, result.to, result.view], ['2025-04-01', TODAY, 'resumo']);
  assert.match(result.definitionNote, /configuração atual/);
  assert.deepEqual(result.rows.map(row => row.scheduleId), ['a-brl', 'b-usd']);
  const [brl, usd] = result.rows;
  assert.deepEqual(brl.currentDefinition, {
    name: 'Agendamento a-brl', status: 'active',
    periodicity: { frequency: 'monthly', interval: 1, patterns: [], startDate: '2026-01-28',
      endMode: 'never', endDate: null, endOccurrences: null, weekendAdjustment: null },
    nextDate: '2026-03-28', account: { id: 'conta', name: 'Conta Exemplo', currency: 'BRL' },
    transferAccount: null, categoryId: 'mercado', category: 'Mercado', split: false,
    amount: { kind: 'fixed', operator: 'is', value: -123.45, range: null, currency: 'BRL',
      reason: null },
  });
  const { diagnostics } = brl;
  assert.equal(diagnostics.settlement.excluded['pagamento-futuro'], 1);
  assert.equal(diagnostics.futurePaymentCount, 1);
  assert.deepEqual(diagnostics.paidAmounts.byCurrency.BRL,
    { currency: 'BRL', sample: 2, median: -123.45, min: -123.45, max: -123.45 });
  assert.equal(diagnostics.lastEvidence.effectiveDate, '2026-02-28');
  assert.deepEqual([diagnostics.expectedDifference, diagnostics.expectedDifferenceReason],
    [null, 'sem-fonte-historica']);
  assert.deepEqual(usd.diagnostics.paidAmounts.byCurrency.USD,
    { currency: 'USD', sample: 1, median: 9.99, min: 9.99, max: 9.99 });
  assert.equal(usd.diagnostics.paidAmounts.byCurrency.BRL.median, null);
  assert.equal(usd.currentDefinition.amount.currency, 'USD');
});

test('ocorrencias: uma linha por vencimento, com vínculos, cobertura e não atribuídos', async t => {
  const db = fixture(t);
  pay(db, 'sobra', 'a-brl', 20260129, -500);
  const result = await call(db, { view: 'ocorrencias', scheduleId: 'a-brl' });
  assert.deepEqual(result.rows.map(row => [row.dueDate, row.status, row.futurePayment]),
    [['2026-01-28', 'paga', false], ['2026-02-28', 'paga', false], ['2026-03-28', 'paga', true]]);
  const march = result.rows[2];
  assert.deepEqual([march.effectiveDate, march.paidAmount, march.currency, march.delayDays],
    ['2026-04-02', -770, 'BRL', 5]);
  assert.deepEqual(march.transactions,
    [{ id: 'mar', date: '2026-04-02', amount: -770, currency: 'BRL' }]);
  assert.equal(march.key.startsWith('a-brl@2026-03-28@'), true);
  assert.equal(march.nominalDate, '2026-03-28');
  assert.equal(result.coverage.status, 'parcial');
  assert.ok(result.coverage.reasons.includes('pagamento-nao-atribuido'));
  assert.deepEqual(result.unassignedTransactionIds, ['sobra']);
});

test('sem elegíveis, cobertura parcial e valor ausente saem null com motivo', async t => {
  const db = budget(t);
  schedule(db, 'vazio');
  pay(db, 'sem-valor', 'vazio', 20260110, null);
  const [row] = (await call(db, {})).rows;
  assert.equal(row.diagnostics.paidAmounts.byCurrency.BRL.median, null);
  assert.equal(row.diagnostics.paidAmounts.excluded['valor-ausente'], 1);
  assert.equal(row.diagnostics.coverage.status, 'parcial');
  const [paid] = (await call(db, { view: 'ocorrencias', scheduleId: 'vazio' })).rows;
  assert.deepEqual([paid.paidAmount, paid.paymentReason, paid.transactions[0].amount],
    [null, 'valor-ausente', null]);
  const [future] = (await call(db, { from: '2026-04-01', to: '2026-05-31' })).rows;
  assert.deepEqual([future.diagnostics.settlement.rate, future.diagnostics.settlement.reason],
    [null, 'sem-elegiveis']);
  assert.equal(future.diagnostics.delay.median, null);
});

test('valor configurado em faixa e categoria desconhecida', async t => {
  const db = budget(t);
  schedule(db, 'faixa', { op: 'isbetween', amount: { num1: -1000, num2: -2000 } });
  db.exec("DELETE FROM categories");
  const [{ currentDefinition }] = (await call(db, {})).rows;
  assert.deepEqual(currentDefinition.amount, { kind: 'variable', operator: 'isbetween',
    value: null, range: { num1: -10, num2: -20 }, currency: 'BRL', reason: null });
  assert.equal(currentDefinition.category, null);
});

test('categoria oculta mantém o nome', async t => {
  const db = fixture(t);
  db.exec('UPDATE categories SET hidden = 1');
  const [row] = (await call(db, {})).rows;
  assert.equal(row.currentDefinition.category, 'Mercado');
});

test('concluído só com includeCompleted', async t => {
  const db = fixture(t);
  const all = await call(db, { includeCompleted: true });
  assert.deepEqual(all.rows.map(row => row.scheduleId), ['a-brl', 'b-usd', 'c-fim']);
  await rejects(db, { scheduleId: 'c-fim' }, /includeCompleted/);
  const one = await call(db, { scheduleId: 'c-fim', includeCompleted: true });
  assert.deepEqual(one.rows.map(row => row.scheduleId), ['c-fim']);
});

test('argumentos inválidos são erro claro, não lista vazia', async t => {
  const db = fixture(t);
  await rejects(db, { from: '2026-03-01', to: '2026-02-01' }, /invalid_arguments: to não pode/);
  await rejects(db, { from: '2024-03-31', to: TODAY }, /invalid_arguments: .*24 meses/);
  await rejects(db, { from: '2026-02-30' }, /invalid_arguments: .*datas reais/);
  await rejects(db, { includeCompleted: 'true' }, /invalid_arguments: includeCompleted/);
  await rejects(db, { view: 'ocorrencias' }, /invalid_arguments: .*scheduleId/);
  await rejects(db, { scheduleId: 'nao-existe' }, /invalid_arguments: .*não encontrado/);
  const limit = await call(db, { from: '2024-04-01', to: TODAY });
  assert.equal(limit.from, '2024-04-01');
});

/** Percorre todas as páginas de tamanho 1. */
async function walk(sources, run, args) {
  const rows = [];
  let cursor;
  do {
    const page = await run(sources, { ...args, cursor });
    rows.push(...page.rows);
    cursor = page.nextCursor;
  } while (cursor);
  return rows;
}

test('paginação não repete nem pula; cursor de outro filtro ou orçamento é recusado', async t => {
  const db = fixture(t);
  const run = createExecutor({ size: 1 });
  const sources = sourcesFor(db);
  assert.deepEqual((await walk(sources, run, {})).map(row => row.scheduleId), ['a-brl', 'b-usd']);
  const args = { view: 'ocorrencias', scheduleId: 'a-brl' };
  assert.deepEqual((await walk(sources, run, args)).map(row => row.dueDate),
    ['2026-01-28', '2026-02-28', '2026-03-28']);
  const { nextCursor: cursor } = await run(sources, args);
  await assert.rejects(run(sources, { ...args, from: '2026-02-01', cursor }), /invalid_cursor/);
  await assert.rejects(run(sourcesFor(db, 'orcamento-b'), { ...args, cursor }), /outro orçamento/);
});

test('cada orçamento só mostra os próprios agendamentos e nada é gravado', async t => {
  const first = fixture(t);
  const second = budget(t);
  schedule(second, 'outro');
  first.pragma('query_only = ON');
  const before = [store.stamp(), structuredClone(store.read()), first.serialize()];
  await call(first, {});
  await call(first, { view: 'ocorrencias', scheduleId: 'a-brl' });
  assert.deepEqual((await call(second, {})).rows.map(row => row.scheduleId), ['outro']);
  await rejects(second, { scheduleId: 'a-brl' }, /não encontrado/);
  assert.deepEqual([store.stamp(), store.read(), first.serialize()], before);
});

// ─── Fonte do calendário ────────────────────────────────────────────────────

async function startSdk(t) {
  await api.init({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'diagnostico-sdk-')) });
  t.after(() => api.shutdown());
  return (date, options) => api.getScheduleDates(date, options);
}

/** As mesmas fontes, com o calendário da API (`getDates`), como no servidor. */
const projected = (db, getDates) => ({
  ...sourcesFor(db),
  historicoAgendamentos: (range, now) =>
    actual.fetchScheduleHistoryProjected(range, db, now, getDates),
});
const closedSdk = () => Promise.reject(new Error('orçamento fechado'));

const MONTH_ENDS = [20250630, 20250731, 20250831, 20250930, 20251031, 20251130, 20251231,
  20260131, 20260228, 20260331];

function lastDayOfMonth(t) {
  const db = budget(t);
  schedule(db, 'fim-do-mes', { start: '2025-06-01', next: 20260430,
    patterns: [{ type: 'day', value: -1 }] });
  MONTH_ENDS.forEach(date => pay(db, `p${date}`, 'fim-do-mes', date));
  return db;
}

test('último dia do mês: com o SDK, 10 pagas; sem ele, sem calendário e com a nota', async t => {
  const db = lastDayOfMonth(t);
  const args = { view: 'ocorrencias', scheduleId: 'fim-do-mes' };
  const open = projected(db, await startSdk(t));
  const [summary] = (await runTool(open, NAME, {})).rows;
  assert.deepEqual([summary.dateSource, summary.calendarWarning], ['sdk', undefined]);
  assert.equal(summary.diagnostics.byStatus.paga, 10);
  const detail = await runTool(open, NAME, args);
  assert.deepEqual([detail.dateSource, detail.calendarWarning], ['sdk', undefined]);

  const closed = projected(db, closedSdk);
  const [without] = (await runTool(closed, NAME, {})).rows;
  const lines = await runTool(closed, NAME, args);
  for (const result of [without, lines]) {
    assert.equal(result.dateSource, null);
    assert.equal(result.calendarWarning.code, 'calendario-indisponivel');
    assert.match(result.calendarWarning.message, /contagens não descrevem.*orçamento aberto/);
  }
  assert.ok(lines.coverage.reasons.includes('calendario-indisponivel'));
});

test('sem SDK: dia até 28 é calculado localmente e data única não depende dele', async t => {
  const db = budget(t);
  schedule(db, 'a-mensal');
  schedule(db, 'b-unico', { date: '2026-02-10' });
  const { rows } = await runTool(projected(db, closedSdk), NAME, {});
  assert.deepEqual(rows.map(row => [row.dateSource, row.calendarWarning]),
    [['local', undefined], ['data-unica', undefined]]);
});

test('API que recusa só uma regra: fontes diferentes na mesma resposta', async t => {
  const db = budget(t);
  schedule(db, 'a-aceita', { start: '2026-01-10' });
  schedule(db, 'b-recusada', { start: '2026-01-15' });
  const getDates = async date => {
    if (date.start === '2026-01-15') throw new Error('regra recusada');
    return ['2026-01-10', '2026-02-10', '2026-03-10'];
  };
  const { rows } = await runTool(projected(db, getDates), NAME, {});
  assert.deepEqual(rows.map(row => row.dateSource), ['sdk', 'local']);
});

for (const view of ['resumo', 'ocorrencias']) {
  test(`${view}: fonte que muda entre páginas recusa o cursor, sem página vazia`, async t => {
    const db = lastDayOfMonth(t);
    schedule(db, 'mensal');
    const run = createExecutor({ size: 1 });
    const open = projected(db, await startSdk(t));
    const closed = projected(db, closedSdk);
    const args = view === 'resumo' ? { view } : { view, scheduleId: 'fim-do-mes' };
    for (const [first, then] of [[open, closed], [closed, open]]) {
      const page = await run(first, args);
      if (!page.nextCursor) continue;
      await assert.rejects(run(then, { ...args, cursor: page.nextCursor }),
        /invalid_cursor: a fonte do calendário .* mudou.*refaça a consulta/);
      assert.equal((await run(first, { ...args, cursor: page.nextCursor })).rows.length, 1);
    }
  });
}

test('moeda desconhecida tem motivo próprio e mantém o valor', async t => {
  const db = budget(t);
  schedule(db, 'sem-conta', { account: 'conta-inexistente' });
  const [{ currentDefinition }] = (await call(db, {})).rows;
  assert.deepEqual([currentDefinition.amount.value, currentDefinition.amount.currency,
    currentDefinition.amount.reason], [-123.45, null, 'moeda-desconhecida']);
});

test('resumo: 100 agendamentos saem em páginas de 25, até 50 KB cada', async t => {
  const db = budget(t);
  for (let i = 0; i < 100; i += 1) {
    const id = `agendamento-sintetico-${String(i).padStart(3, '0')}-00000000000`;
    schedule(db, id, { start: '2024-01-10' });
    pay(db, `p${i}`, id, 20260110);
  }
  const run = createExecutor();
  const sources = sourcesFor(db);
  const args = { from: '2024-04-01', to: TODAY };
  const seen = [];
  let cursor;
  do {
    const page = await run(sources, { ...args, cursor });
    assert.ok(page.rows.length <= 25);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 50 * 1024,
      `página com ${Buffer.byteLength(JSON.stringify(page))} bytes`);
    seen.push(...page.rows.map(row => row.scheduleId));
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(new Set(seen).size, 100);
});
