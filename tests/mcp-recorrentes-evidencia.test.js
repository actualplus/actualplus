'use strict';
// MCP `recorrentes_evidencia` sobre um orçamento sintético, pelas leituras reais.
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const actual = require('../actual/index.js');
const { readRecurring, readRecurringEvidence } = require('../actual/recorrencias.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { createExecutor } = require('../daemon/ferramentas/modulos/62-recorrentes-evidencia.js');

const SCHEMA = fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8');
const TODAY = '2026-09-14';
const NAME = 'recorrentes_evidencia';

function budget(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(SCHEMA);
  db.exec(`INSERT INTO accounts (id, name, offbudget, closed) VALUES
    ('conta', 'Conta Exemplo', 0, 0), ('outra', 'Outra Exemplo', 0, 0);
    INSERT INTO category_groups (id, name, is_income, hidden) VALUES ('g', 'Casa', 0, 0);
    INSERT INTO categories (id, name, cat_group, hidden) VALUES ('mercado', 'Mercado', 'g', 0);`);
  return db;
}

function payee(db, id, name, target = id) {
  db.prepare('INSERT INTO payees (id, name) VALUES (?, ?)').run(id, name);
  db.prepare('INSERT INTO payee_mapping VALUES (?, ?)').run(id, target);
}

/** @param {any} db @param {string} id
 * @param {{payeeId?: string|null, account?: string, amount?: number|{num1: number, num2: number},
 *   op?: string, completed?: number}} [options] */
function schedule(db, id, { payeeId = null, account = 'conta', amount = -10000, op = 'is',
  completed = 0 } = {}) {
  const date = { frequency: 'monthly', interval: 1, start: '2026-01-10', endMode: 'never' };
  const conditions = [{ field: 'account', op: 'is', value: account },
    { field: 'amount', op, value: amount }, { field: 'date', op: 'isapprox', value: date },
    { field: 'payee', op: 'is', value: payeeId }];
  db.prepare('INSERT INTO rules (id, conditions, actions) VALUES (?, ?, ?)')
    .run(`r_${id}`, JSON.stringify(conditions), '[]');
  db.prepare('INSERT INTO schedules (id, rule, completed, name, tombstone) VALUES (?, ?, ?, ?, 0)')
    .run(id, `r_${id}`, completed, id);
  db.prepare(`INSERT INTO schedules_json_paths VALUES (?, '$[3]', '$[0]', '$[1]', '$[2]')`)
    .run(id);
}

/** Uma cobrança por mês, dia 10. */
function charges(db, payeeId, { months = ['06', '07', '08'], amount = -10000, account = 'conta',
  link = {}, prefix = payeeId } = {}) {
  for (const month of months) {
    db.prepare(`INSERT INTO transactions (id, acct, amount, date, description, schedule,
      category, isParent, isChild) VALUES (?, ?, ?, ?, ?, ?, 'mercado', 0, 0)`).run(
      `${prefix}-${month}`, account, amount, Number(`2026${month}10`), payeeId, link[month] ?? null);
  }
}

function sourcesFor(db, budgetId = 'orcamento-a') {
  return {
    today: () => TODAY,
    budgetId: () => budgetId,
    definicoesAgendamentos: () => actual.fetchScheduleDefinitions(db),
    seriesRecorrentes: now => readRecurringEvidence(db, now),
  };
}

const call = (db, args = {}) => runTool(sourcesFor(db), NAME, args);
const byLabel = (result, label) => result.rows.find(row => row.label === label);
const codes = row => row.reviewPoints.map(point => point.code);

test('evidência da série: identidade, janela, frequência, valores e lançamentos', async t => {
  const db = budget(t);
  payee(db, 'luz', 'Luz');
  charges(db, 'luz');
  const result = await call(db);
  assert.equal(result.currency, 'BRL');
  assert.deepEqual([result.detector.minCharges, result.detector.intervalDays],
    [3, { min: 25, max: 35 }]);
  assert.match(result.detector.scope, /despesa mensal em BRL.*orçamento.*transferência/);
  const [row] = result.rows;
  assert.match(row.seriesId, /^serie-/);
  assert.deepEqual([row.situation, row.payeeId, row.accountId, row.categoryId, row.varies],
    ['ativa', 'luz', 'conta', 'mercado', []]);
  assert.deepEqual(row.window, { from: '2026-06-10', to: '2026-08-10' });
  assert.deepEqual(row.frequency,
    { type: 'mensal', intervalDays: { median: 30.5, min: 30, max: 31 } });
  assert.deepEqual(row.amounts,
    { last: -100, median: -100, min: -100, max: -100, currency: 'BRL' });
  assert.equal(row.priceChange, null);
  assert.equal(row.chargeCount, 3);
  assert.deepEqual(row.charges[0], { id: 'luz-06', date: '2026-06-10', amount: -100 });
});

test('nenhum: série ativa sem agendamento é ponto a revisar, com a evidência', async t => {
  const db = budget(t);
  payee(db, 'luz', 'Luz');
  charges(db, 'luz');
  const [row] = (await call(db)).rows;
  assert.deepEqual(row.scheduleRelation,
    { type: 'nenhum', scheduleId: null, linkedCharges: 0, schedules: [],
      otherCandidates: [], history: [], missingScheduleCharges: 0 });
  assert.deepEqual(row.reviewPoints, [{ code: 'sem-agendamento', lastDate: '2026-08-10',
    lastAmount: -100, currency: 'BRL' }]);
});

test('vínculo parcial: traz o ID e quantos lançamentos têm vínculo', async t => {
  const db = budget(t);
  payee(db, 'luz', 'Luz');
  schedule(db, 's-luz', { payeeId: 'luz' });
  charges(db, 'luz', { link: { '07': 's-luz', '08': 's-luz' } });
  const [row] = (await call(db)).rows;
  assert.deepEqual([row.scheduleRelation.type, row.scheduleRelation.scheduleId,
    row.scheduleRelation.linkedCharges, row.chargeCount], ['vinculado', 's-luz', 2, 3]);
  assert.deepEqual(row.reviewPoints, []);
});

test('valor configurado diferente é ponto a revisar; igual e em faixa não são', async t => {
  const db = budget(t);
  for (const [id, name] of [['a', 'Difere'], ['b', 'Igual'], ['c', 'Faixa'], ['d', 'Perto']]) {
    payee(db, id, name);
    charges(db, id, { link: { '08': `s-${id}` } });
  }
  schedule(db, 's-a', { payeeId: 'a', amount: -9000 });
  schedule(db, 's-b', { payeeId: 'b' });
  schedule(db, 's-c', { payeeId: 'c', op: 'isbetween', amount: { num1: -1000, num2: -2000 } });
  schedule(db, 's-d', { payeeId: 'd', amount: -10200 });
  const result = await call(db);
  assert.deepEqual(byLabel(result, 'Difere').reviewPoints, [{ code: 'valor-configurado-difere',
    scheduleId: 's-a', configuredAmount: -90, lastPaidAmount: -100, currency: 'BRL' }]);
  for (const label of ['Igual', 'Faixa', 'Perto']) assert.deepEqual(codes(byLabel(result, label)), []);
});

test('candidato por favorecido mesclado, com os critérios; nunca é vínculo', async t => {
  const db = budget(t);
  payee(db, 'novo', 'Internet');
  payee(db, 'velho', 'Internet antiga', 'novo');
  schedule(db, 's-net', { payeeId: 'velho', amount: -10900 });
  charges(db, 'novo');
  const [row] = (await call(db)).rows;
  assert.deepEqual(row.scheduleRelation, { type: 'candidato', scheduleId: 's-net',
    linkedCharges: 0, schedules: [{ scheduleId: 's-net', status: 'active', linkedCharges: 0,
      criteria: ['favorecido', 'conta', 'valor'], configuredAmount: -109, configuredRange: null, currency: 'BRL', otherSeries: 0 }],
    otherCandidates: [], history: [], missingScheduleCharges: 0 });
  assert.deepEqual(row.reviewPoints, []);
});

test('não é candidato: conta, valor, favorecido, concluído ou receita', async t => {
  const db = budget(t);
  payee(db, 'p', 'Plano');
  payee(db, 'q', 'Outro');
  schedule(db, 'conta', { payeeId: 'p', account: 'outra' });
  schedule(db, 'valor', { payeeId: 'p', amount: -11300 });
  schedule(db, 'favorecido', { payeeId: 'q' });
  schedule(db, 'concluido', { payeeId: 'p', completed: 1 });
  schedule(db, 'receita', { payeeId: 'p', amount: 10000 });
  charges(db, 'p');
  const result = await call(db);
  assert.equal(result.rows[0].scheduleRelation.type, 'nenhum');
  assert.equal(result.unmatchedActiveSchedules.count, 4);
  assert.match(result.unmatchedActiveSchedules.note, /receitas.*não é sinal de obsoletos/i);
});

test('ambíguo: lista todos sem escolher', async t => {
  const db = budget(t);
  payee(db, 'p', 'Plano');
  schedule(db, 's1', { payeeId: 'p' });
  schedule(db, 's2', { payeeId: 'p', op: 'isbetween', amount: { num1: -9000, num2: -9500 } });
  charges(db, 'p');
  const [row] = (await call(db)).rows;
  assert.deepEqual([row.scheduleRelation.type, row.scheduleRelation.scheduleId], ['ambiguo', null]);
  assert.deepEqual(row.scheduleRelation.schedules.map(item => item.scheduleId), ['s1', 's2']);
  assert.deepEqual(row.reviewPoints,
    [{ code: 'mais-de-um-agendamento', scheduleIds: ['s1', 's2'] }]);
  assert.deepEqual(row.scheduleRelation.otherCandidates, []);
});

test('série parada com agendamento ativo: ponto a revisar, sem falar em cancelamento', async t => {
  const db = budget(t);
  payee(db, 'p', 'Plano');
  schedule(db, 's1', { payeeId: 'p' });
  charges(db, 'p', { months: ['04', '05', '06'] });
  const result = await call(db);
  assert.equal(result.rows[0].situation, 'parada');
  assert.deepEqual(result.rows[0].reviewPoints, [{ code: 'serie-parada-com-agendamento-ativo',
    scheduleIds: ['s1'], lastDate: '2026-06-10' }]);
  assert.equal(JSON.stringify(result).includes('cancel'), false);
});

test('conta que muda no meio da série e favorecido ausente saem null e declarados', async t => {
  const db = budget(t);
  payee(db, 'p', 'Plano');
  charges(db, 'p', { months: ['06', '07'] });
  charges(db, 'p', { months: ['08'], account: 'outra' });
  db.prepare(`INSERT INTO transactions (id, acct, amount, date, imported_description, isParent,
    isChild) VALUES (?, 'conta', -5000, ?, 'Sem favorecido', 0, 0)`);
  for (const month of ['06', '07', '08']) {
    db.prepare(`INSERT INTO transactions (id, acct, amount, date, imported_description, isParent,
      isChild) VALUES (?, 'conta', -5000, ?, 'Avulso', 0, 0)`)
      .run(`a-${month}`, Number(`2026${month}05`));
  }
  const result = await call(db);
  const moved = byLabel(result, 'Plano');
  assert.deepEqual([moved.accountId, moved.varies, moved.accountIds],
    [null, ['conta'], ['conta', 'outra']]);
  const bare = byLabel(result, 'Avulso');
  assert.deepEqual([bare.payeeId, bare.categoryId, bare.scheduleRelation.type],
    [null, null, 'nenhum']);
});

test('lançamentos têm limite por linha, com a contagem total', async t => {
  const db = budget(t);
  payee(db, 'p', 'Plano');
  charges(db, 'p', { months: ['01', '02', '03', '04', '05', '06', '07', '08'] });
  for (const month of ['09', '10', '11', '12']) {
    db.prepare(`INSERT INTO transactions (id, acct, amount, date, description, isParent, isChild)
      VALUES (?, 'conta', -10000, ?, 'p', 0, 0)`).run(`p25-${month}`, Number(`2025${month}10`));
  }
  db.prepare(`INSERT INTO transactions (id, acct, amount, date, description, isParent, isChild)
    VALUES ('p-09', 'conta', -10000, 20260910, 'p', 0, 0)`).run();
  const [row] = (await call(db)).rows;
  assert.equal(row.chargeCount, 13);
  assert.equal(row.charges.length, 12);
  assert.equal(row.charges.at(-1).id, 'p-09');
});

test('paginação não repete nem pula, o cursor é do orçamento e nada é gravado', async t => {
  const db = budget(t);
  for (const id of ['a', 'b', 'c']) {
    payee(db, id, `Plano ${id}`);
    charges(db, id);
  }
  db.pragma('query_only = ON');
  const before = db.serialize();
  const run = createExecutor({ size: 1 });
  const seen = [];
  let cursor;
  do {
    const page = await run(sourcesFor(db), { cursor });
    assert.deepEqual(page.total, { series: 3, ativa: 3, parada: 0 });
    seen.push(...page.rows.map(row => row.seriesId));
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(new Set(seen).size, 3);
  const { nextCursor } = await run(sourcesFor(db), {});
  await assert.rejects(run(sourcesFor(db, 'orcamento-b'), { cursor: nextCursor }),
    /outro orçamento/);
  assert.deepEqual(db.serialize(), before);
});

test('valor do agendamento sai com moeda e faixa; moeda diferente não se compara', async t => {
  const db = budget(t);
  db.exec("INSERT INTO accounts (id, name, offbudget, closed) VALUES ('usd', 'Teste (USD)', 0, 0)");
  payee(db, 'a', 'Faixa');
  payee(db, 'b', 'Dolar');
  schedule(db, 's-a', { payeeId: 'a', op: 'isbetween', amount: { num1: -9000, num2: -11000 } });
  schedule(db, 's-b', { payeeId: 'b', account: 'usd', amount: -2000 });
  charges(db, 'a', { link: { '08': 's-a' } });
  charges(db, 'b', { link: { '08': 's-b' } });
  const result = await call(db);
  const [range] = byLabel(result, 'Faixa').scheduleRelation.schedules;
  assert.deepEqual([range.configuredAmount, range.configuredRange, range.currency],
    [null, { num1: -90, num2: -110 }, 'BRL']);
  const dollar = byLabel(result, 'Dolar');
  assert.equal(dollar.scheduleRelation.schedules[0].currency, 'USD');
  assert.deepEqual(codes(dollar), []);
});

/** Série de junho a agosto com um agendamento concluído vinculado a junho. */
function withOldLink(t, link = {}) {
  const db = budget(t);
  payee(db, 'p', 'Plano');
  schedule(db, 'velho', { payeeId: 'p', completed: 1 });
  charges(db, 'p', { link: { '06': 'velho', ...link } });
  return db;
}

const OLD = [{ scheduleId: 'velho', status: 'completed', linkedCharges: 1 }];

test('vínculo com concluído não esconde o ativo compatível', async t => {
  const db = withOldLink(t);
  schedule(db, 'novo', { payeeId: 'p' });
  const result = await call(db);
  const { scheduleRelation, reviewPoints } = result.rows[0];
  assert.deepEqual([scheduleRelation.type, scheduleRelation.scheduleId,
    scheduleRelation.linkedCharges, scheduleRelation.history],
  ['candidato', 'novo', 0, OLD]);
  assert.deepEqual(reviewPoints, []);
  assert.equal(result.unmatchedActiveSchedules.count, 0);
});

test('só vínculo com concluído: série ativa fica sem agendamento', async t => {
  const [row] = (await call(withOldLink(t))).rows;
  assert.deepEqual([row.scheduleRelation.type, row.scheduleRelation.scheduleId,
    row.scheduleRelation.history], ['nenhum', null, OLD]);
  assert.deepEqual(codes(row), ['sem-agendamento']);
});

test('troca de agendamento: vale o ativo, inclusive na comparação de valor', async t => {
  const db = withOldLink(t, { '07': 'novo', '08': 'novo' });
  schedule(db, 'novo', { payeeId: 'p', amount: -12000 });
  const [row] = (await call(db)).rows;
  assert.deepEqual([row.scheduleRelation.type, row.scheduleRelation.scheduleId,
    row.scheduleRelation.linkedCharges, row.scheduleRelation.history],
  ['vinculado', 'novo', 2, OLD]);
  assert.deepEqual(row.reviewPoints, [{ code: 'valor-configurado-difere', scheduleId: 'novo',
    configuredAmount: -120, lastPaidAmount: -100, currency: 'BRL' }]);
});

test('dois ativos vinculados continuam ambíguos', async t => {
  const db = budget(t);
  payee(db, 'p', 'Plano');
  schedule(db, 's1', { payeeId: 'p' });
  schedule(db, 's2', { payeeId: 'p' });
  charges(db, 'p', { link: { '07': 's1', '08': 's2' } });
  const [row] = (await call(db)).rows;
  assert.deepEqual([row.scheduleRelation.type, row.scheduleRelation.linkedCharges],
    ['ambiguo', 2]);
  assert.deepEqual(codes(row), ['mais-de-um-agendamento']);
});

test('vínculo com agendamento que não existe mais é contado sem ID', async t => {
  const db = budget(t);
  payee(db, 'p', 'Plano');
  charges(db, 'p', { link: { '07': 'apagado', '08': 'apagado' } });
  const [row] = (await call(db)).rows;
  assert.deepEqual(row.scheduleRelation, { type: 'nenhum', scheduleId: null, linkedCharges: 0,
    schedules: [], otherCandidates: [], history: [], missingScheduleCharges: 2 });
  assert.equal(JSON.stringify(row.scheduleRelation).includes('apagado'), false);
});

test('a leitura das telas não traz evidência e detecta as mesmas séries da ferramenta', t => {
  const db = budget(t);
  payee(db, 'p', 'Plano');
  charges(db, 'p');
  const now = new Date(`${TODAY}T12:00:00`);
  const screen = readRecurring(db, now);
  assert.deepEqual(Object.keys(screen), ['asOf', 'windowStart', 'nextRefreshAt', 'monthlyTotal',
    'active', 'stopped']);
  assert.deepEqual(screen.active, [{ key: 'plano', description: 'Plano', category: 'Mercado',
    account: 'Conta Exemplo', amount: 10000, since: '2026-06-10', lastDate: '2026-08-10',
    occurrences: 3, isNew: false, change: null }]);
  const evidence = readRecurringEvidence(db, now);
  const keys = Object.keys(screen.active[0]);
  assert.deepEqual(evidence.active.map(item => Object.fromEntries(keys.map(k => [k, item[k]]))),
    screen.active);
});

test('vínculo com um ativo não esconde o outro ativo compatível', async t => {
  const db = budget(t);
  payee(db, 'p', 'Plano');
  schedule(db, 'A', { payeeId: 'p' });
  schedule(db, 'B', { payeeId: 'p' });
  charges(db, 'p', { link: { '06': 'A' } });
  const result = await call(db);
  const [row] = result.rows;
  assert.deepEqual([row.scheduleRelation.type, row.scheduleRelation.scheduleId,
    row.scheduleRelation.linkedCharges], ['vinculado', 'A', 1]);
  assert.deepEqual(row.scheduleRelation.otherCandidates, [{ scheduleId: 'B', status: 'active',
    linkedCharges: 0, criteria: ['favorecido', 'conta', 'valor'], configuredAmount: -100,
    configuredRange: null, currency: 'BRL', otherSeries: 0 }]);
  assert.deepEqual(row.reviewPoints, []);
  assert.equal(result.unmatchedActiveSchedules.count, 0);
});

test('o valor atual que difere do vinculado segue apontado, com o compatível listado',
  async t => {
    const db = budget(t);
    payee(db, 'p', 'Plano');
    schedule(db, 'A', { payeeId: 'p' });
    schedule(db, 'B', { payeeId: 'p', amount: -11000 });
    charges(db, 'p', { months: ['06'], link: { '06': 'A' } });
    charges(db, 'p', { months: ['07', '08'], amount: -11000 });
    const [row] = (await call(db)).rows;
    assert.deepEqual([row.scheduleRelation.type, row.scheduleRelation.scheduleId],
      ['vinculado', 'A']);
    assert.deepEqual(codes(row), ['valor-configurado-difere']);
    assert.deepEqual(row.scheduleRelation.otherCandidates.map(item => item.scheduleId), ['B']);
  });

test('otherSeries conta o ativo que é outro candidato aqui e candidato noutra série',
  async t => {
    const db = budget(t);
    payee(db, 'p', 'Plano');
    schedule(db, 'A', { payeeId: 'p' });
    schedule(db, 'B', { payeeId: 'p', op: 'isbetween', amount: { num1: -10000, num2: -20000 } });
    charges(db, 'p', { link: { '08': 'A' } });
    charges(db, 'p', { amount: -20000, prefix: 'alta' });
    const result = await call(db);
    const linked = result.rows.find(row => row.scheduleRelation.type === 'vinculado');
    const open = result.rows.find(row => row.scheduleRelation.type === 'candidato');
    assert.deepEqual(linked.scheduleRelation.otherCandidates
      .map(item => [item.scheduleId, item.otherSeries]), [['B', 1]]);
    assert.deepEqual(open.scheduleRelation.schedules
      .map(item => [item.scheduleId, item.otherSeries]), [['B', 1]]);
    assert.deepEqual(open.scheduleRelation.otherCandidates, []);
    assert.equal(result.unmatchedActiveSchedules.count, 0);
  });

test('candidato não traz outros candidatos', async t => {
  const db = budget(t);
  payee(db, 'p', 'Plano');
  schedule(db, 'A', { payeeId: 'p' });
  charges(db, 'p');
  const [row] = (await call(db)).rows;
  assert.deepEqual([row.scheduleRelation.type, row.scheduleRelation.otherCandidates],
    ['candidato', []]);
});

test('vínculo com agendamento de situação desconhecida não afirma falta de agendamento',
  async t => {
    const db = budget(t);
    payee(db, 'p', 'Plano');
    schedule(db, 'indefinido', { payeeId: 'p', completed: null });
    charges(db, 'p', { link: { '06': 'indefinido', '07': 'indefinido', '08': 'indefinido' } });
    const [row] = (await call(db)).rows;
    assert.deepEqual([row.scheduleRelation.type, row.scheduleRelation.history],
      ['nenhum', [{ scheduleId: 'indefinido', status: null, linkedCharges: 3 }]]);
    assert.deepEqual(row.reviewPoints, []);
  });
