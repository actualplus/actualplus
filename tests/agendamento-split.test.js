'use strict';
// @ts-check
require('./_setup');

// Agendamento cuja regra divide o pagamento: cada parte com o seu valor e a sua classe,
// com a aritmética de `execSplitActions` do Actual.
const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { scheduleParts } = require('../actual/schedule-split.js');
const {
  fetchKnownCashEvents, fetchPendingMonthSchedules, fetchScheduleOccurrences, fetchTodaySchedules,
  fetchAccountCashEvents, fetchMonthKnownEvents, _expandEventParts,
} = require('../actual/cash-events.js');
const { sumScheduledIncome, nextSalarySchedule } = require('../actual/budget.js');
const { fetchSchedulesPage } = require('../actual/agendamentos.js');
const { conditionsStore } = require('../actual/condicoes-divida.js');
const AgModel = require('../web/agendamentos-model.js');
const cfg = require('../config/config.js');

cfg.actualBudget.contas = [...(cfg.actualBudget.contas || []),
  { id: 'credora', rotulo: 'Empréstimo B', papel: 'emprestimo' }];

const setCategory = (value, splitIndex) => ({ op: 'set', field: 'category', value, ...(splitIndex ? { options: { splitIndex } } : {}) });
const setPayee = (value, splitIndex) => ({ op: 'set', field: 'payee', value, options: { splitIndex } });
const splitAmount = (method, value, splitIndex) => ({ op: 'set-split-amount', value, options: { method, splitIndex } });
const LINK = { op: 'link-schedule', value: 's1' };

const LOAN_SPLIT = [LINK,
  splitAmount('fixed-amount', -500000, 1), setPayee('p_to_credora', 1), setCategory('c_amort', 1),
  splitAmount('remainder', null, 2), setCategory('c_juros', 2),
];

const TRANSFERS = new Set(['p_to_credora']);
const parts = (actions, amount, payeeId = 'p_banco') => scheduleParts(JSON.stringify(actions), amount,
  { payeeId, isTransferPayee: id => TRANSFERS.has(id) });

test('scheduleParts: fixed-amount + remainder separa a transferência dos juros', () => {
  assert.deepEqual(parts(LOAN_SPLIT, -537000), [
    { amount: -500000, categoryId: 'c_amort', payeeId: 'p_to_credora', transfer: true },
    // Sem ação de favorecido, o filho herda o do filho anterior, como no Actual.
    { amount: -37000, categoryId: 'c_juros', payeeId: 'p_to_credora', transfer: true },
  ]);
});

test('scheduleParts: favorecido definido na parte vence a herança do filho anterior', () => {
  const [, second] = parts([...LOAN_SPLIT, setPayee('p_banco', 2)], -537000);
  assert.deepEqual(second, { amount: -37000, categoryId: 'c_juros', payeeId: 'p_banco', transfer: false });
});

test('scheduleParts: fixed-percent incide sobre o que sobra dos valores fixos', () => {
  const result = parts([
    splitAmount('fixed-amount', -10000, 1), splitAmount('fixed-percent', 25, 2), splitAmount('fixed-percent', 25, 3),
    splitAmount('remainder', null, 4),
  ], -90001);
  assert.deepEqual(result.map(part => part.amount), [-10000, -20000, -20000, -40001]);
});

test('scheduleParts: vários remainder dividem a sobra e o último fecha a diferença', () => {
  const result = parts([splitAmount('remainder', null, 1), splitAmount('remainder', null, 2),
    splitAmount('remainder', null, 3)], -100);
  assert.deepEqual(result.map(part => part.amount), [-33, -33, -34]);
});

test('scheduleParts: ação sem splitIndex vale para o pai e os filhos herdam', () => {
  const result = parts([setCategory('c_casa'), splitAmount('fixed-amount', -400, 1),
    splitAmount('remainder', null, 2), setCategory('c_juros', 2)], -1000);
  assert.deepEqual(result.map(part => part.categoryId), ['c_casa', 'c_juros']);
});

test('scheduleParts: sem remainder a sobra não some do total', () => {
  const result = parts([setCategory('c_casa'), splitAmount('fixed-amount', -400, 1), setCategory('c_juros', 1)], -1000);
  assert.deepEqual(result.map(part => [part.amount, part.categoryId]), [[-400, 'c_juros'], [-600, 'c_casa']]);
});

test('scheduleParts: sem split é uma parte só, com a primeira categoria', () => {
  assert.deepEqual(parts([LINK, setCategory('c_casa'), setCategory('c_juros')], -1000),
    [{ amount: -1000, categoryId: 'c_casa', payeeId: 'p_banco', transfer: false }]);
  assert.deepEqual(scheduleParts('não é json', -5), [{ amount: -5, categoryId: null, payeeId: null, transfer: false }]);
});

const NOW = new Date(2026, 8, 16, 12);
const MONTHLY = JSON.stringify({ frequency: 'monthly', interval: 1, start: '2026-09-20', endMode: 'never', patterns: [] });

function makeDb(actions = LOAN_SPLIT, amount = -537000) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER DEFAULT 0, hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE payees (id TEXT, name TEXT, transfer_acct TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE payee_mapping (id TEXT, targetId TEXT);
    CREATE TABLE transactions (id TEXT, amount INTEGER, date INTEGER, category TEXT, acct TEXT, schedule TEXT,
      description TEXT, notes TEXT, starting_balance_flag INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0,
      isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0, parent_id TEXT, transferred_id TEXT, financial_id TEXT);
    CREATE TABLE v_schedules (id TEXT, name TEXT, _amount INTEGER, completed INTEGER DEFAULT 0, next_date INTEGER,
      _date TEXT, _account TEXT, _payee TEXT, tombstone INTEGER DEFAULT 0, _actions TEXT,
      posts_transaction INTEGER DEFAULT 0, _conditions TEXT);
    INSERT INTO accounts (id, name, offbudget) VALUES ('corrente', 'Corrente', 0), ('reserva', 'Segunda conta', 0),
      ('credora', 'Empréstimo B', 1);
    INSERT INTO category_groups (id, name, is_income) VALUES ('g_receita', 'Receitas', 1), ('g_casa', '🏠 Moradia', 0),
      ('g_xfers', '🔄 Xfers', 0);
    INSERT INTO categories (id, name, cat_group) VALUES ('c_salario', 'Salário', 'g_receita'),
      ('c_casa', 'Condomínio', 'g_casa'), ('c_juros', 'Juros e encargos', 'g_casa'), ('c_amort', 'Amortização', 'g_xfers');
    INSERT INTO payees (id, name, transfer_acct) VALUES ('p_banco', 'Banco Exemplo', NULL),
      ('p_to_credora', 'Empréstimo B', 'credora'), ('p_to_reserva', 'Segunda conta', 'reserva');
    INSERT INTO payee_mapping (id, targetId) SELECT id, id FROM payees;
  `);
  db.prepare(`INSERT INTO v_schedules (id, name, _amount, next_date, _date, _account, _payee, _actions)
    VALUES ('s1', 'Parcela', ?, 20260920, ?, 'corrente', 'p_banco', ?)`).run(amount, MONTHLY, JSON.stringify(actions));
  return db;
}

const brief = list => list.map(part => [part.amount, part.categoryId, part.classe]);

test('timeline: uma ocorrência por agendamento, com o total e as partes classificadas', () => {
  const events = fetchKnownCashEvents(10, makeDb(), NOW);
  assert.equal(events.length, 1, 'a conferência continua por agendamento');
  assert.equal(events[0].amount, -537000);
  assert.deepEqual(brief(events[0].parts), [[-500000, 'c_amort', 'transferencia'], [-37000, 'c_juros', 'despesa']]);
  const expanded = _expandEventParts(events);
  assert.deepEqual(brief(expanded), brief(events[0].parts));
  assert.deepEqual(expanded.map(event => [event.catId, event.transfer, event.scheduleId]),
    [['c_amort', true, 's1'], ['c_juros', false, 's1']]);
});

test('timeline: transferência para fora do orçamento com categoria de despesa é despesa', () => {
  const actions = [splitAmount('fixed-amount', -500000, 1), setPayee('p_to_credora', 1), setCategory('c_casa', 1),
    splitAmount('remainder', null, 2), setPayee('p_to_credora', 2)];
  const [event] = fetchKnownCashEvents(10, makeDb(actions), NOW);
  assert.deepEqual(brief(event.parts), [[-500000, 'c_casa', 'despesa'], [-37000, null, 'transferencia']]);
});

test('timeline: fora do orçamento sem ser dívida, a parte categorizada segue transferência', () => {
  const db = makeDb([splitAmount('fixed-amount', -500000, 1), setPayee('p_to_bem', 1), setCategory('c_casa', 1),
    splitAmount('remainder', null, 2), setPayee('p_banco', 2), setCategory('c_juros', 2)]);
  db.exec(`INSERT INTO accounts (id, name, offbudget) VALUES ('bem', 'Veículo Fictício', 1);
    INSERT INTO payees (id, name, transfer_acct) VALUES ('p_to_bem', 'Veículo Fictício', 'bem');
    INSERT INTO payee_mapping (id, targetId) VALUES ('p_to_bem', 'p_to_bem');`);
  const [event] = fetchKnownCashEvents(10, db, NOW);
  assert.deepEqual(brief(event.parts), [[-500000, 'c_casa', 'transferencia'], [-37000, 'c_juros', 'despesa']]);
});

test('timeline: parte que vai para outra conta do orçamento não sai do caixa', () => {
  const actions = [splitAmount('fixed-amount', -100000, 1), setPayee('p_to_reserva', 1),
    splitAmount('remainder', null, 2), setPayee('p_banco', 2), setCategory('c_juros', 2)];
  const db = makeDb(actions);
  const [event] = fetchKnownCashEvents(10, db, NOW);
  assert.equal(event.amount, -437000);
  assert.deepEqual(brief(event.parts), [[-437000, 'c_juros', 'despesa']]);
  // Por conta, a perna interna continua saindo da origem e chegando ao destino.
  const byAccount = fetchAccountCashEvents(10, db, NOW);
  assert.deepEqual(byAccount.map(item => [item.amount, item.transferAccount]),
    [[-437000, null], [-100000, 'reserva']]);
});

test('timeline: agendamento sem split sai como antes, sem partes', () => {
  const [event] = fetchKnownCashEvents(10, makeDb([LINK, setCategory('c_casa')]), NOW);
  assert.equal(event.parts, undefined);
  assert.deepEqual([event.amount, event.categoryId, event.classe], [-537000, 'c_casa', 'despesa']);
});

test('Agenda e MCP: linha do pai com o total e as partes', () => {
  const db = makeDb();
  const [pending] = fetchPendingMonthSchedules(db, NOW);
  assert.equal(pending.amount, -537000);
  assert.equal(pending.transfer, false, 'há despesa dentro da parcela');
  assert.deepEqual(pending.parts.map(part => [part.amount, part.transfer]), [[-500000, true], [-37000, false]]);
  const [occurrence] = fetchScheduleOccurrences('2026-09-30', db, NOW);
  assert.deepEqual(occurrence.parts.map(part => [part.amount, part.category]),
    [[-500000, 'Amortização'], [-37000, 'Juros e encargos']]);
  assert.equal(occurrence.categoryId, null);
  const [month] = fetchMonthKnownEvents('2026-09', db, NOW);
  assert.equal(month.category, 'Juros e encargos', 'o ícone da linha é o da parte que é despesa');
  assert.equal(month.transfer, false);
  assert.equal(month.parts.length, 2);
  const [today] = fetchTodaySchedules(db, new Date(2026, 8, 20, 12));
  assert.deepEqual([today.amount, today.transfer], [-537000, false]);
});

test('receita e salário são lidos por parte', () => {
  const actions = [splitAmount('fixed-amount', -200000, 1), setCategory('c_casa', 1),
    splitAmount('remainder', null, 2), setCategory('c_salario', 2)];
  const pending = fetchPendingMonthSchedules(makeDb(actions, 800000), NOW);
  assert.equal(sumScheduledIncome(pending), 1000000);
  assert.equal(nextSalarySchedule(pending, new Set(['c_salario'])).id, 's1');
});

test('custo: a perna entre contas do orçamento fica fora; o valor cheio segue na conferência', () => {
  const actions = [splitAmount('fixed-amount', -100000, 1), setPayee('p_to_reserva', 1),
    splitAmount('remainder', null, 2), setPayee('p_banco', 2), setCategory('c_juros', 2)];
  const page = fetchSchedulesPage(makeDb(actions), NOW);
  const [item] = page.items;
  assert.equal(item.amount, 537000, 'pagamento vinculado é conferido contra o valor cheio');
  assert.equal(item.costAmount, 437000);
  assert.equal(item.perMonth, 437000);
  assert.equal(page.monthlyCost, 437000);
  assert.equal(page.months[0].total, 437000);
  assert.equal(page.months[0].pending, 437000);
  assert.deepEqual(Object.values(page.byPillar).map(pillar => [pillar.total, pillar.count]), [[437000, 1]]);
  assert.equal(AgModel.monthGroups(page.items, page.months, page.months[0].month, 'out')[0].monthTotal, 437000);
});

// ── Parcela de dívida com a divisão de juros e principal ligada ─────────────

const OCTOBER = new Date(2026, 9, 1, 12);
const TERMS = { tipo: 'prefixado', taxa: { valor: 0.02, periodo: 'mensal' }, indice: null, diaBase: 20, deflacao: false };

function withConditions(extra, run) {
  conditionsStore.write({ schemaVersion: 1, contas: { credora: { condicoes: TERMS, desde: '2026-09-20',
    ativadaEm: '2026-09-20', ultimoPeriodo: null, anteriores: [], ...extra } } });
  try { return run(); } finally { conditionsStore.write({ schemaVersion: 1, contas: {} }); }
}

/** Dívida de 10.000,00 paga por um agendamento de 2.000,00 todo dia 20. */
function loanDb(actions = [LINK]) {
  const db = makeDb(actions, -200000);
  db.exec(`UPDATE v_schedules SET _payee = 'p_to_credora', next_date = 20261020,
      _date = '{"frequency":"monthly","interval":1,"start":"2026-10-20","endMode":"never","patterns":[]}';
    INSERT INTO categories (id, name, cat_group) VALUES ('c_encargos', '💸 Juros e encargos de crédito', 'g_casa');
    INSERT INTO transactions (id, amount, date, acct) VALUES ('saldo', -1000000, 20260901, 'credora');`);
  return db;
}

test('parcela estimada: juro decrescente em três meses, principal como transferência', () => {
  withConditions({}, () => {
    const events = fetchKnownCashEvents(85, loanDb(), OCTOBER);
    assert.deepEqual(events.map(event => [event.date, event.amount]),
      [['2026-10-20', -200000], ['2026-11-20', -200000], ['2026-12-20', -200000]]);
    assert.deepEqual(events.map(event => brief(event.parts)), [
      [[-20000, 'c_encargos', 'despesa'], [-180000, null, 'transferencia']],
      [[-16400, 'c_encargos', 'despesa'], [-183600, null, 'transferencia']],
      [[-12728, 'c_encargos', 'despesa'], [-187272, null, 'transferencia']],
    ]);
  });
});

test('parcela estimada: Agenda e página Agendamentos recebem as partes', () => {
  withConditions({}, () => {
    const db = loanDb();
    const [pending] = fetchPendingMonthSchedules(db, OCTOBER);
    assert.equal(pending.transfer, false);
    assert.deepEqual(pending.parts.map(part => [part.amount, part.transfer]), [[-20000, false], [-180000, true]]);
    const [today] = /** @type {any[]} */ (fetchTodaySchedules(db, new Date(2026, 9, 20, 12)));
    assert.deepEqual(today.parts.map(part => part.amount), [-20000, -180000]);
    const page = fetchSchedulesPage(db, OCTOBER);
    assert.equal(page.monthlyCost, 200000);
    assert.equal(page.items[0].pillarShares.length, 2);
  });
});

test('parcela estimada: o pagamento já lançado leva os juros do período dele', () => {
  withConditions({ ultimoPeriodo: '2026-10-20' }, () => {
    const db = loanDb();
    db.exec(`UPDATE v_schedules SET next_date = 20261120;
      INSERT INTO transactions (id, amount, date, acct, financial_id)
        VALUES ('juro', -20000, 20261020, 'credora', 'correcao:credora:2026-10-20');
      INSERT INTO transactions (id, amount, date, acct, description, transferred_id)
        VALUES ('credito', 200000, 20261020, 'credora', 'p_banco', 'debito');
      INSERT INTO transactions (id, amount, date, acct, schedule, transferred_id)
        VALUES ('debito', -200000, 20261020, 'corrente', 's1', 'credito');`);
    const [event] = fetchKnownCashEvents(30, db, new Date(2026, 10, 1, 12));
    assert.deepEqual(event.parts.map(part => part.amount), [-16400, -183600]);
  });
});

test('parcela estimada: split explícito na regra tem prioridade', () => {
  withConditions({}, () => {
    const [event] = fetchKnownCashEvents(30, loanDb(LOAN_SPLIT), OCTOBER);
    assert.deepEqual(event.parts.map(part => part.categoryId), ['c_amort', 'c_juros']);
  });
});

test('parcela estimada: opção desligada ou parcela já categorizada como despesa não é dividida', () => {
  withConditions({ separarJuros: false }, () => {
    const [event] = fetchKnownCashEvents(30, loanDb(), OCTOBER);
    assert.equal(event.parts, undefined);
  });
  withConditions({}, () => {
    const [event] = fetchKnownCashEvents(30, loanDb([LINK, setCategory('c_casa')]), OCTOBER);
    assert.equal(event.parts, undefined);
  });
});

test('parcela estimada: atrasada só abate a dívida na data projetada do pagamento', () => {
  withConditions({}, () => {
    // Em 25/11 a parcela de 20/10 segue em aberto: os juros de 20/10 e 20/11 são sobre os 10.000,00.
    const events = fetchKnownCashEvents(30, loanDb(), new Date(2026, 10, 25, 12));
    assert.deepEqual(events.map(event => [event.originalDueDate, event.date, event.parts.map(part => part.amount)]), [
      ['2026-10-20', '2026-11-25', [-40400, -159600]],
      ['2026-11-20', '2026-11-25', [-200000]],
      ['2026-12-20', '2026-12-20', [-14095, -185905]],
    ]);
  });
});

for (const [form, actions] of [
  ['categoria de despesa', [setCategory('c_casa')]],
  ['split explícito', [splitAmount('fixed-amount', -150000, 1), setCategory('c_amort', 1),
    splitAmount('remainder', null, 2), setCategory('c_juros', 2)]],
]) {
  test(`parcela estimada: outro pagamento agendado com ${form} entra no razão da dívida`, () => {
    withConditions({}, () => {
      const db = loanDb();
      db.prepare(`INSERT INTO v_schedules (id, name, _amount, next_date, _date, _account, _payee, _actions)
        VALUES ('s2', 'Extra', -300000, 20261010, '2026-10-10', 'corrente', 'p_to_credora', ?)`)
        .run(JSON.stringify(actions));
      const events = fetchKnownCashEvents(55, db, OCTOBER);
      const amounts = id => events.filter(event => event.id === id).map(event => event.parts?.map(part => part.amount));
      assert.deepEqual(amounts('s1'), [[-17925, -182075], [-10359, -189641]]);
      // O outro pagamento fica como a regra define.
      assert.deepEqual(amounts('s2'), [form === 'split explícito' ? [-150000, -150000] : undefined]);
    });
  });
}
