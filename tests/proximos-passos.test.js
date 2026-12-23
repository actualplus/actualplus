'use strict';
// Próximos passos — lista consultiva de configuração (PLAN.md, "Configuração:
// 'Próximos passos'"). Fixture com o schema REAL do Actual: `v_schedules` é
// view sobre `rules` + `schedules` + `schedules_next_date` +
// `schedules_json_paths`, e o classificador de aporte depende dessa forma.
require('./_setup');

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { NEXT_STEP_IDS, detectNextSteps } = require('../actual/proximos-passos.js');

function fixture() {
  const db = new Database(':memory:');
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  return db;
}

function group(db, id, name, isIncome = 0) {
  db.prepare('INSERT INTO category_groups (id, name, is_income) VALUES (?, ?, ?)').run(id, name, isIncome);
}

function category(db, id, name, groupId) {
  db.prepare('INSERT INTO categories (id, name, cat_group) VALUES (?, ?, ?)').run(id, name, groupId);
}

let seq = 0;
/**
 * Agendamento pelo schema real: `v_schedules` é view sobre `rules` +
 * `schedules` + `schedules_next_date` + `schedules_json_paths`.
 * @param {import('better-sqlite3').Database} db
 * @param {{amount: number, nextDate?: number, start?: string,
 *   category?: string|null, completed?: number, tombstone?: number}} opts
 */
function schedule(db, {
  amount, nextDate = 20260910, start = '2026-09-10', category: catId = null,
  completed = 0, tombstone = 0,
} = /** @type {any} */ ({})) {
  seq++;
  const id = `sch${seq}`;
  const conditions = [
    { field: 'payee', op: 'is', value: 'p_x' },
    { field: 'account', op: 'is', value: 'acc' },
    { field: 'amount', op: 'is', value: amount },
    { field: 'date', op: 'isapprox', value: { frequency: 'monthly', interval: 1, start, endMode: 'never', patterns: [] } },
  ];
  const actions = catId ? [{ field: 'category', op: 'set', value: catId }] : [];
  db.prepare('INSERT INTO rules (id, stage, conditions, actions) VALUES (?, ?, ?, ?)')
    .run(`r_${id}`, null, JSON.stringify(conditions), JSON.stringify(actions));
  db.prepare('INSERT INTO schedules (id, rule, active, name, completed, tombstone) VALUES (?, ?, 1, ?, ?, ?)')
    .run(id, `r_${id}`, id, completed, tombstone);
  db.prepare(`INSERT INTO schedules_next_date (id, schedule_id, local_next_date, local_next_date_ts,
    base_next_date, base_next_date_ts) VALUES (?, ?, ?, 0, ?, 0)`).run(`nd_${id}`, id, nextDate, nextDate);
  db.prepare('INSERT INTO schedules_json_paths (schedule_id, payee, account, amount, date) VALUES (?, ?, ?, ?, ?)')
    .run(id, '$[0]', '$[1]', '$[2]', '$[3]');
  return id;
}

const BASE_AB = Object.freeze({
  fixedCategories: [],
  guiltFreeCategories: [],
  recurringIncomeCategories: [],
  investmentCategoryName: '',
  savingsCategoryName: '',
  envelopeDailyCategories: [],
});

test('NEXT_STEP_IDS: lista fechada, na ordem do Plano Consciente', () => {
  assert.deepEqual(NEXT_STEP_IDS, [
    'receita-recorrente', 'fixos', 'gasto-livre',
    'aporte-reserva', 'aporte-investimentos', 'folga-envelope',
  ]);
});

// ─── Receita recorrente ──────────────────────────────────────────────────────
// `recurringIncomeCategories` já chega resolvido do default do schema (a
// projeção em config/config.js aplica o default antes de `ab` chegar aqui) —
// simulamos isso passando o nome do default explicitamente.

test('receita: default sem par no orçamento acende', () => {
  const db = fixture();
  group(db, 'g_desp', 'Despesas', 0);
  category(db, 'c_desp', 'Mercado', 'g_desp');
  const items = detectNextSteps(db, { ...BASE_AB, recurringIncomeCategories: ['💼 Salário Líquido'] });
  assert.ok(items.some(i => i.id === 'receita-recorrente'));
});

test('receita: lista vazia explícita (off) não acende', () => {
  const db = fixture();
  const items = detectNextSteps(db, { ...BASE_AB, recurringIncomeCategories: [] });
  assert.ok(!items.some(i => i.id === 'receita-recorrente'));
});

test('receita: nome configurado casa com CATEGORIA viva em grupo is_income não acende', () => {
  const db = fixture();
  group(db, 'g_receitas', 'Receitas', 1);
  category(db, 'c_salario', '💼 Salário Líquido', 'g_receitas');
  const items = detectNextSteps(db, { ...BASE_AB, recurringIncomeCategories: ['💼 Salário Líquido'] });
  assert.ok(!items.some(i => i.id === 'receita-recorrente'));
});

test('receita: nome configurado casa com o GRUPO is_income não acende', () => {
  const db = fixture();
  group(db, 'g_receitas', '💼 Salário Líquido', 1);
  category(db, 'c_salario', 'Salário', 'g_receitas');
  const items = detectNextSteps(db, { ...BASE_AB, recurringIncomeCategories: ['💼 Salário Líquido'] });
  assert.ok(!items.some(i => i.id === 'receita-recorrente'));
});

test('receita: nome certo existe, mas em grupo de DESPESA, acende — com sugestão nos facts', () => {
  const db = fixture();
  group(db, 'g_receitas', 'Receitas', 1);
  category(db, 'c_freela', 'Freelas', 'g_receitas');
  group(db, 'g_desp', 'Despesas', 0);
  category(db, 'c_salario', '💼 Salário Líquido', 'g_desp');
  const items = detectNextSteps(db, { ...BASE_AB, recurringIncomeCategories: ['💼 Salário Líquido'] });
  const item = items.find(i => i.id === 'receita-recorrente');
  assert.ok(item);
  assert.deepEqual(item.facts.configuredNames, ['💼 Salário Líquido']);
  assert.deepEqual(item.facts.liveIncomeNames, ['Freelas', 'Receitas']);
});

test('receita: referência por ID em categoria de receita não acende', () => {
  const db = fixture();
  group(db, 'g_receitas', 'Receitas', 1);
  category(db, 'c_salario', 'Salário Líquido', 'g_receitas');
  const items = detectNextSteps(db, {
    ...BASE_AB,
    recurringIncomeCategories: [{ id: 'c_salario', rotulo: 'Salário Líquido', tipo: 'categoria' }],
  });
  assert.ok(!items.some(i => i.id === 'receita-recorrente'));
});

// ─── Fixos / Gasto livre ─────────────────────────────────────────────────────

test('fixos: lista vazia acende', () => {
  const db = fixture();
  const items = detectNextSteps(db, { ...BASE_AB, fixedCategories: [] });
  assert.ok(items.some(i => i.id === 'fixos'));
});

test('fixos: resolvendo para categoria real não acende', () => {
  const db = fixture();
  group(db, 'g_moradia', 'Moradia', 0);
  category(db, 'c_aluguel', 'Aluguel', 'g_moradia');
  const items = detectNextSteps(db, { ...BASE_AB, fixedCategories: ['Aluguel'] });
  assert.ok(!items.some(i => i.id === 'fixos'));
});

test('gasto livre: lista vazia acende', () => {
  const db = fixture();
  const items = detectNextSteps(db, { ...BASE_AB, guiltFreeCategories: [] });
  assert.ok(items.some(i => i.id === 'gasto-livre'));
});

test('gasto livre: resolvendo para categoria real não acende', () => {
  const db = fixture();
  group(db, 'g_lazer', 'Lazer', 0);
  category(db, 'c_lazer', 'Lazer', 'g_lazer');
  const items = detectNextSteps(db, { ...BASE_AB, guiltFreeCategories: ['Lazer'] });
  assert.ok(!items.some(i => i.id === 'gasto-livre'));
});

// ─── Aporte (reserva / investimentos) ────────────────────────────────────────

test('aporte: categoria não resolve acende os dois, com categoryResolved false', () => {
  const db = fixture();
  const items = detectNextSteps(db, {
    ...BASE_AB, investmentCategoryName: 'Não existe', savingsCategoryName: 'Também não',
  });
  const inv = items.find(i => i.id === 'aporte-investimentos');
  const res = items.find(i => i.id === 'aporte-reserva');
  assert.ok(inv && res);
  assert.deepEqual(inv.facts, { categoryResolved: false, schedulePresent: false });
  assert.deepEqual(res.facts, { categoryResolved: false, schedulePresent: false });
});

test('aporte: categoria resolve sem agendamento nenhum acende', () => {
  const db = fixture();
  group(db, 'g_xfers', 'Xfers', 0);
  category(db, 'c_invest', 'Investimentos', 'g_xfers');
  const items = detectNextSteps(db, { ...BASE_AB, investmentCategoryName: 'Investimentos' });
  const item = items.find(i => i.id === 'aporte-investimentos');
  assert.ok(item);
  assert.deepEqual(item.facts, { categoryResolved: true, schedulePresent: false });
});

// Com piso percentual o pilar já tem alvo sem agendamento — pedir para agendar
// seria apontar um buraco que não existe.
test('aporte: piso percentual acima de zero dispensa o agendamento', () => {
  const db = fixture();
  group(db, 'g_xfers', 'Xfers', 0);
  category(db, 'c_invest', 'Investimentos', 'g_xfers');
  category(db, 'c_res', 'Reserva', 'g_xfers');
  const items = detectNextSteps(db, {
    ...BASE_AB, investmentCategoryName: 'Investimentos', savingsCategoryName: 'Reserva',
    investmentRatioMin: 0.05, savingsRatioMin: 0,
  });
  assert.ok(!items.some(i => i.id === 'aporte-investimentos'));
  assert.ok(items.some(i => i.id === 'aporte-reserva'), 'piso 0 continua pedindo agenda');
});

test('aporte: agendamento ativo de saída ancorado no passado distante não acende (presença, não mês)', () => {
  const db = fixture();
  group(db, 'g_xfers', 'Xfers', 0);
  category(db, 'c_invest', 'Investimentos', 'g_xfers');
  schedule(db, { amount: -30000, category: 'c_invest', start: '2020-01-15', nextDate: 20200115 });
  const items = detectNextSteps(db, { ...BASE_AB, investmentCategoryName: 'Investimentos' });
  assert.ok(!items.some(i => i.id === 'aporte-investimentos'));
});

test('aporte: agendamento ativo de saída ancorado no futuro distante também não acende', () => {
  const db = fixture();
  group(db, 'g_xfers', 'Xfers', 0);
  category(db, 'c_invest', 'Investimentos', 'g_xfers');
  schedule(db, { amount: -30000, category: 'c_invest', start: '2030-01-15', nextDate: 20300115 });
  const items = detectNextSteps(db, { ...BASE_AB, investmentCategoryName: 'Investimentos' });
  assert.ok(!items.some(i => i.id === 'aporte-investimentos'));
});

test('aporte: amount positivo (resgate) não conta como compromisso, acende', () => {
  const db = fixture();
  group(db, 'g_xfers', 'Xfers', 0);
  category(db, 'c_invest', 'Investimentos', 'g_xfers');
  schedule(db, { amount: 30000, category: 'c_invest' });
  const items = detectNextSteps(db, { ...BASE_AB, investmentCategoryName: 'Investimentos' });
  assert.ok(items.some(i => i.id === 'aporte-investimentos'));
});

test('aporte: agendamento concluído (completed=1) não conta, acende', () => {
  const db = fixture();
  group(db, 'g_xfers', 'Xfers', 0);
  category(db, 'c_invest', 'Investimentos', 'g_xfers');
  schedule(db, { amount: -30000, category: 'c_invest', completed: 1 });
  const items = detectNextSteps(db, { ...BASE_AB, investmentCategoryName: 'Investimentos' });
  assert.ok(items.some(i => i.id === 'aporte-investimentos'));
});

test('aporte: agendamento apagado (tombstone=1) não conta, acende', () => {
  const db = fixture();
  group(db, 'g_xfers', 'Xfers', 0);
  category(db, 'c_invest', 'Investimentos', 'g_xfers');
  schedule(db, { amount: -30000, category: 'c_invest', tombstone: 1 });
  const items = detectNextSteps(db, { ...BASE_AB, investmentCategoryName: 'Investimentos' });
  assert.ok(items.some(i => i.id === 'aporte-investimentos'));
});

test('aporte: reserva com agendamento ativo não acende, independente de investimentos', () => {
  const db = fixture();
  group(db, 'g_xfers', 'Xfers', 0);
  category(db, 'c_reserva', 'Reserva', 'g_xfers');
  schedule(db, { amount: -50000, category: 'c_reserva' });
  const items = detectNextSteps(db, { ...BASE_AB, savingsCategoryName: 'Reserva' });
  assert.ok(!items.some(i => i.id === 'aporte-reserva'));
});

// ─── Folga diária no Envelope ────────────────────────────────────────────────

test('folga: modo envelope (default, sem preferência gravada) com pool vazio acende', () => {
  const db = fixture();
  const items = detectNextSteps(db, { ...BASE_AB, envelopeDailyCategories: [] });
  assert.ok(items.some(i => i.id === 'folga-envelope'));
});

test('folga: modo envelope com pool configurado não acende', () => {
  const db = fixture();
  const items = detectNextSteps(db, { ...BASE_AB, envelopeDailyCategories: [{ id: 'a', rotulo: 'A' }] });
  assert.ok(!items.some(i => i.id === 'folga-envelope'));
});

test('folga: modo tracking nunca acende, mesmo com pool vazio', () => {
  const db = fixture();
  db.prepare("INSERT INTO preferences (id, value) VALUES ('budgetType', 'tracking')").run();
  const items = detectNextSteps(db, { ...BASE_AB, envelopeDailyCategories: [] });
  assert.ok(!items.some(i => i.id === 'folga-envelope'));
});

// ─── Falha de leitura ────────────────────────────────────────────────────────

test('db que lança ao consultar devolve [] em vez de derrubar o chamador', () => {
  const fakeDb = { prepare() { throw new Error('boom'); } };
  assert.deepEqual(detectNextSteps(fakeDb, BASE_AB), []);
});

test('db vazio/garbage devolve [] em vez de derrubar o chamador', () => {
  assert.deepEqual(detectNextSteps({}, BASE_AB), []);
});
