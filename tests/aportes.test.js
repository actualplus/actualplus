'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');

const {
  scheduledAportesForMonth, resolveAporteCategoryIds, aporteSchedulesPresent, aporteTargets,
} = require('../actual/aportes.js');

const PLAN_CONFIG = {
  investmentCategoryName: '📈 Investimentos',
  savingsCategoryName: '🐷 Reserva',
};

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE category_groups (id TEXT, name TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT, name TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE v_schedules (
      id TEXT, name TEXT, _amount INTEGER, completed INTEGER DEFAULT 0,
      next_date INTEGER, _date TEXT, _actions TEXT, tombstone INTEGER DEFAULT 0,
      posts_transaction INTEGER DEFAULT 0, _conditions TEXT
    );
  `);
  db.prepare('INSERT INTO categories (id,name) VALUES (?,?)').run('cat_inv', '📈 Investimentos');
  db.prepare('INSERT INTO categories (id,name) VALUES (?,?)').run('cat_res', '🐷 Reserva');
  db.prepare('INSERT INTO categories (id,name) VALUES (?,?)').run('cat_rent', '🏢 Condomínio');
  return db;
}

/** Regra mensal no formato que o Actual grava em `v_schedules._date`. */
function monthlyRule(start, extra = {}) {
  return JSON.stringify({
    start, interval: 1, frequency: 'monthly', patterns: [],
    skipWeekend: true, weekendSolveMode: 'before', endMode: 'never', ...extra,
  });
}

function setCategory(catId) {
  return JSON.stringify([
    { op: 'link-schedule', value: 'whatever' },
    { op: 'set', field: 'category', value: catId },
  ]);
}

function addSchedule(db, row) {
  db.prepare(
    'INSERT INTO v_schedules (id,name,_amount,completed,next_date,_date,_actions,tombstone) VALUES (?,?,?,?,?,?,?,?)'
  ).run(row.id, row.name, row.amount, row.completed ?? 0, row.nextDate, row.rule, row.actions ?? null, 0);
}

test('scheduledAportesForMonth: soma o aporte agendado de cada zona no mês', () => {
  const db = makeDb();
  addSchedule(db, {
    id: 's_inv', name: 'Investimento', amount: -30000,
    nextDate: 20260825, rule: monthlyRule('2026-07-25'), actions: setCategory('cat_inv'),
  });
  addSchedule(db, {
    id: 's_res', name: 'Reserva', amount: -60000,
    nextDate: 20260825, rule: monthlyRule('2026-07-25'), actions: setCategory('cat_res'),
  });

  const result = scheduledAportesForMonth(db, '2026-08', PLAN_CONFIG);
  assert.equal(result.investment, 30000);
  assert.equal(result.savings, 60000);
  assert.deepEqual(result.categoryIds, { investment: ['cat_inv'], savings: ['cat_res'] });
});

// O caso que define a âncora. Assim que o aporte de agosto dispara, o Actual
// empurra `next_date` para setembro. Expandindo a partir dele, agosto não teria
// ocorrência nenhuma e o alvo do pilar cairia a zero NO DIA em que o
// compromisso foi cumprido — o mês passaria de "faltando R$ 300" para "sem
// compromisso" em vez de "cumprido".
test('scheduledAportesForMonth: mês corrente continua valendo depois de o aporte disparar', () => {
  const db = makeDb();
  addSchedule(db, {
    id: 's_inv', name: 'Investimento', amount: -30000,
    nextDate: 20260925, rule: monthlyRule('2026-07-25'), actions: setCategory('cat_inv'),
  });

  assert.equal(scheduledAportesForMonth(db, '2026-08', PLAN_CONFIG).investment, 30000);
  assert.equal(scheduledAportesForMonth(db, '2026-09', PLAN_CONFIG).investment, 30000);
});

test('scheduledAportesForMonth: mês anterior ao início da regra não tem compromisso', () => {
  const db = makeDb();
  addSchedule(db, {
    id: 's_inv', name: 'Investimento', amount: -30000,
    nextDate: 20260825, rule: monthlyRule('2026-07-25'), actions: setCategory('cat_inv'),
  });

  assert.equal(scheduledAportesForMonth(db, '2026-06', PLAN_CONFIG).investment, 0);
  assert.equal(scheduledAportesForMonth(db, '2026-07', PLAN_CONFIG).investment, 30000);
});

test('scheduledAportesForMonth: agendamento sem categoria não é aporte', () => {
  const db = makeDb();
  addSchedule(db, {
    id: 's_inv', name: 'Investimento', amount: -30000,
    nextDate: 20260825, rule: monthlyRule('2026-07-25'), actions: null,
  });
  addSchedule(db, {
    id: 's_rent', name: 'Condomínio', amount: -88132,
    nextDate: 20260810, rule: monthlyRule('2026-01-10'), actions: setCategory('cat_rent'),
  });

  const result = scheduledAportesForMonth(db, '2026-08', PLAN_CONFIG);
  assert.equal(result.investment, 0);
  assert.equal(result.savings, 0);
});

// Resgate agendado é o oposto de um compromisso: somá-lo com sinal abateria o
// alvo, e o pilar passaria a exigir MENOS justamente no mês em que se planeja
// tirar dinheiro da reserva.
test('scheduledAportesForMonth: agendamento positivo na mesma categoria não abate o alvo', () => {
  const db = makeDb();
  addSchedule(db, {
    id: 's_res', name: 'Reserva', amount: -60000,
    nextDate: 20260825, rule: monthlyRule('2026-07-25'), actions: setCategory('cat_res'),
  });
  addSchedule(db, {
    id: 's_resgate', name: 'Resgate emergência', amount: 50000,
    nextDate: 20260820, rule: monthlyRule('2026-08-20'), actions: setCategory('cat_res'),
  });

  assert.equal(scheduledAportesForMonth(db, '2026-08', PLAN_CONFIG).savings, 60000);
});

test('scheduledAportesForMonth: duas ocorrências no mesmo mês somam', () => {
  const db = makeDb();
  addSchedule(db, {
    id: 's_inv', name: 'Investimento quinzenal', amount: -15000,
    nextDate: 20260810,
    rule: JSON.stringify({
      start: '2026-08-03', interval: 2, frequency: 'weekly', patterns: [],
      skipWeekend: false, weekendSolveMode: 'after', endMode: 'never',
    }),
    actions: setCategory('cat_inv'),
  });

  // 03/08, 17/08 e 31/08 caem em agosto.
  assert.equal(scheduledAportesForMonth(db, '2026-08', PLAN_CONFIG).investment, 45000);
});

test('scheduledAportesForMonth: agendamento concluído não gera compromisso futuro', () => {
  const db = makeDb();
  addSchedule(db, {
    id: 's_inv', name: 'Investimento', amount: -30000, completed: 1,
    nextDate: 20260825, rule: monthlyRule('2026-07-25'), actions: setCategory('cat_inv'),
  });

  assert.equal(scheduledAportesForMonth(db, '2026-08', PLAN_CONFIG).investment, 0);
});

test('scheduledAportesForMonth: categoria configurada que não existe degrada para zero', () => {
  const db = makeDb();
  addSchedule(db, {
    id: 's_inv', name: 'Investimento', amount: -30000,
    nextDate: 20260825, rule: monthlyRule('2026-07-25'), actions: setCategory('cat_inv'),
  });

  const result = scheduledAportesForMonth(db, '2026-08', {
    investmentCategoryName: 'Categoria Que Não Existe',
    savingsCategoryName: 'Outra Que Não Existe',
  });
  assert.equal(result.investment, 0);
  assert.deepEqual(result.categoryIds, { investment: [], savings: [] });
});

// Ocorrência única: o Actual grava uma data ISO crua em vez de regra JSON, e aí
// não há `start` — `next_date` é a própria âncora.
test('scheduledAportesForMonth: aporte de ocorrência única conta só no seu mês', () => {
  const db = makeDb();
  addSchedule(db, {
    id: 's_inv', name: 'Aporte extra', amount: -100000,
    nextDate: 20260910, rule: '2026-09-10', actions: setCategory('cat_inv'),
  });

  assert.equal(scheduledAportesForMonth(db, '2026-08', PLAN_CONFIG).investment, 0);
  assert.equal(scheduledAportesForMonth(db, '2026-09', PLAN_CONFIG).investment, 100000);
});

test('resolveAporteCategoryIds: resolve por nome exato de categoria', () => {
  const db = makeDb();
  assert.deepEqual(resolveAporteCategoryIds(db, PLAN_CONFIG),
    { investment: ['cat_inv'], savings: ['cat_res'] });
  assert.deepEqual(resolveAporteCategoryIds(db, {}), { investment: [], savings: [] });
});

test('resolveAporteCategoryIds: referência por ID acompanha categoria renomeada', () => {
  const db = makeDb();
  db.prepare("UPDATE categories SET name = '📈 Carteira futura' WHERE id = 'cat_inv'").run();
  assert.deepEqual(resolveAporteCategoryIds(db, {
    investmentCategoryName: { id: 'cat_inv', rotulo: '📈 Investimentos', tipo: 'categoria' },
    savingsCategoryName: { id: 'cat_res', rotulo: '🐷 Reserva', tipo: 'categoria' },
  }), { investment: ['cat_inv'], savings: ['cat_res'] });
});

// ─── aporteSchedulesPresent: presença, não ocorrência no mês ────────────────

test('aporteSchedulesPresent: categoria que não resolve devolve false nas duas zonas', () => {
  const db = makeDb();
  assert.deepEqual(aporteSchedulesPresent(db, {}), { investment: false, savings: false });
});

test('aporteSchedulesPresent: agendamento ativo de saída acende true, mesmo fora do mês corrente', () => {
  const db = makeDb();
  addSchedule(db, {
    id: 's_inv', name: 'Investimento anual', amount: -30000,
    nextDate: 20200115, rule: monthlyRule('2020-01-15'), actions: setCategory('cat_inv'),
  });
  assert.deepEqual(aporteSchedulesPresent(db, PLAN_CONFIG), { investment: true, savings: false });
});

test('aporteSchedulesPresent: sem nenhum agendamento devolve false', () => {
  const db = makeDb();
  assert.deepEqual(aporteSchedulesPresent(db, PLAN_CONFIG), { investment: false, savings: false });
});

test('aporteSchedulesPresent: amount positivo (resgate) não conta', () => {
  const db = makeDb();
  addSchedule(db, {
    id: 's_res', name: 'Resgate', amount: 50000,
    nextDate: 20260820, rule: monthlyRule('2026-08-20'), actions: setCategory('cat_res'),
  });
  assert.deepEqual(aporteSchedulesPresent(db, PLAN_CONFIG), { investment: false, savings: false });
});

test('aporteSchedulesPresent: completed=1 não conta', () => {
  const db = makeDb();
  addSchedule(db, {
    id: 's_inv', name: 'Investimento', amount: -30000, completed: 1,
    nextDate: 20260825, rule: monthlyRule('2026-07-25'), actions: setCategory('cat_inv'),
  });
  assert.deepEqual(aporteSchedulesPresent(db, PLAN_CONFIG), { investment: false, savings: false });
});

test('aporteSchedulesPresent: tombstone=1 não conta', () => {
  const db = makeDb();
  addSchedule(db, {
    id: 's_inv', name: 'Investimento', amount: -30000,
    nextDate: 20260825, rule: monthlyRule('2026-07-25'), actions: setCategory('cat_inv'),
  });
  db.prepare("UPDATE v_schedules SET tombstone = 1 WHERE id = 's_inv'").run();
  assert.deepEqual(aporteSchedulesPresent(db, PLAN_CONFIG), { investment: false, savings: false });
});

test('aporteSchedulesPresent: as duas zonas presentes ao mesmo tempo', () => {
  const db = makeDb();
  addSchedule(db, {
    id: 's_inv', name: 'Investimento', amount: -30000,
    nextDate: 20260825, rule: monthlyRule('2026-07-25'), actions: setCategory('cat_inv'),
  });
  addSchedule(db, {
    id: 's_res', name: 'Reserva', amount: -60000,
    nextDate: 20260825, rule: monthlyRule('2026-07-25'), actions: setCategory('cat_res'),
  });
  assert.deepEqual(aporteSchedulesPresent(db, PLAN_CONFIG), { investment: true, savings: true });
});

// Alvo do pilar de aporte = o MAIOR entre o piso percentual da receita-base e o
// aporte agendado do mês (decisão de 01/10/2026). A unidade que venceu viaja
// junto: é ela que a tela imprime na linha principal (`≥ 5%` × `≥ R$ 400,00`).
test('aporteTargets: piso vence a agenda menor e o alvo sai em fração da receita', () => {
  const t = aporteTargets({ investment: 0, savings: 40000 }, 1000000, { investment: 0.05, savings: 0.05 });
  assert.deepEqual(t.investment, { amount: 50000, kind: 'ratio', ratio: 0.05 });
  assert.deepEqual(t.savings, { amount: 50000, kind: 'ratio', ratio: 0.05 });
});

test('aporteTargets: agenda maior que o piso vence e o alvo sai em reais', () => {
  const t = aporteTargets({ investment: 80000, savings: 0 }, 1000000, { investment: 0.05, savings: 0 });
  assert.deepEqual(t.investment, { amount: 80000, kind: 'amount', ratio: null });
  // Piso 0 e sem agenda: o mês sem compromisso de hoje, alvo R$ 0 em reais.
  assert.deepEqual(t.savings, { amount: 0, kind: 'amount', ratio: null });
});

test('aporteTargets: empate fica com a agenda; sem receita o piso não existe', () => {
  const empate = aporteTargets({ investment: 50000, savings: 0 }, 1000000, { investment: 0.05, savings: 0 });
  assert.equal(empate.investment.kind, 'amount');
  const semReceita = aporteTargets({ investment: 30000, savings: 0 }, 0, { investment: 0.05, savings: 0.05 });
  assert.deepEqual(semReceita.investment, { amount: 30000, kind: 'amount', ratio: null });
  assert.deepEqual(semReceita.savings, { amount: 0, kind: 'amount', ratio: null });
});

test('aporteTargets: piso arredonda para o centavo', () => {
  const t = aporteTargets({ investment: 0, savings: 0 }, 333333, { investment: 0.05, savings: 0 });
  assert.equal(t.investment.amount, 16667);
});

test('scheduledAportesForMonth: agendamento com split soma só a parte de aporte', () => {
  const db = makeDb();
  addSchedule(db, {
    id: 's_split', name: 'Dividido', amount: -50000, nextDate: 20260825, rule: monthlyRule('2026-07-25'),
    actions: JSON.stringify([
      { op: 'set-split-amount', value: -20000, options: { method: 'fixed-amount', splitIndex: 1 } },
      { op: 'set', field: 'category', value: 'cat_rent', options: { splitIndex: 1 } },
      { op: 'set-split-amount', options: { method: 'remainder', splitIndex: 2 } },
      { op: 'set', field: 'category', value: 'cat_inv', options: { splitIndex: 2 } },
    ]),
  });
  assert.equal(scheduledAportesForMonth(db, '2026-08', PLAN_CONFIG).investment, 30000);
  assert.equal(aporteSchedulesPresent(db, PLAN_CONFIG).investment, true);
});
