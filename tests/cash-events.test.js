'use strict';
// @ts-check
require('./_setup');

const Database = require('better-sqlite3');
const { test } = require('node:test');
const assert   = require('node:assert/strict');
const config   = require('../config/config.js');
const dates    = require('../lib/dates.js');
const {
  fetchContributionCategoryIds, _isCashBoundaryFlow, _externalOutflowCategoryIds,
  _fetchKnownCashTimeline,
} = require('../actual/cash-events.js');

function makeDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE category_groups (id TEXT, name TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0);
  `);
  db.prepare('INSERT INTO category_groups (id, name) VALUES (?,?)').run('g-xfer', '🔄 Xfers');
  db.prepare('INSERT INTO categories (id, name, cat_group) VALUES (?,?,?)').run('c-inv', '📈 Investimentos', 'g-xfer');
  db.prepare('INSERT INTO categories (id, name, cat_group) VALUES (?,?,?)').run('c-res', '🐷 Reserva', 'g-xfer');
  db.prepare('INSERT INTO categories (id, name, cat_group) VALUES (?,?,?)').run('c-loan', '📥 Empréstimos', 'g-xfer');
  return db;
}

test('fetchContributionCategoryIds: referência por ID acompanha renomeação', () => {
  const db = makeDb();
  const orig = {
    i: config.actualBudget.investmentCategoryName,
    s: config.actualBudget.savingsCategoryName,
  };
  try {
    config.actualBudget.investmentCategoryName = { id: 'c-inv', rotulo: '📈 Investimentos', tipo: 'categoria' };
    config.actualBudget.savingsCategoryName    = { id: 'c-res', rotulo: '🐷 Reserva', tipo: 'categoria' };

    const ids = fetchContributionCategoryIds(db);
    assert.deepEqual([...ids].sort(), ['c-inv', 'c-res']);

    // Aporte dentro do grupo de transferência cruza o perímetro de caixa.
    assert.equal(_isCashBoundaryFlow({ group: '🔄 Xfers', catId: 'c-inv' }, ids, new Set()), true);
    assert.equal(_isCashBoundaryFlow(
      { group: '🔄 Xfers', catId: 'c-outra', category: '📈 Investimentos' }, ids, new Set()), false,
      'homônima da categoria de aporte não é aporte');

    db.prepare("UPDATE categories SET name = 'Aporte 2.0' WHERE id = 'c-inv'").run();
    assert.ok(fetchContributionCategoryIds(db).has('c-inv'),
      'renomear a categoria no orçamento não pode apagar o aporte do perímetro de caixa');
  } finally {
    config.actualBudget.investmentCategoryName = orig.i;
    config.actualBudget.savingsCategoryName    = orig.s;
    db.close();
  }
});

test('_externalOutflowCategoryIds: empréstimo em Xfers entra por ID e sobrevive à renomeação', () => {
  const db = makeDb();
  try {
    const ids = _externalOutflowCategoryIds(db);
    assert.equal(ids.has('c-loan'), true, '📥 Empréstimos precisa estar no conjunto de saída externa');
    assert.equal(ids.has('c-inv'), true);
    assert.equal(ids.has('c-res'), true);

    // Sem payee de transferência, a saída de empréstimo cruza o caixa.
    assert.equal(_isCashBoundaryFlow(
      { group: '🔄 Xfers', category: '📥 Empréstimos', catId: 'c-loan' }, new Set(), ids), true);
    // Categoria fora do conjunto não é saída externa do grupo.
    assert.equal(_isCashBoundaryFlow(
      { group: '🔄 Xfers', category: 'Outra', catId: 'c-outra' }, new Set(), ids), false);

    db.prepare("UPDATE categories SET name = 'Empréstimos 2.0' WHERE id = 'c-loan'").run();
    const depois = _externalOutflowCategoryIds(db);
    assert.equal(_isCashBoundaryFlow(
      { group: '🔄 Xfers', category: '📥 Empréstimos', catId: 'c-loan' }, new Set(), depois), true,
    'o ID da categoria decide, não o nome vivo');
  } finally { db.close(); }
});

test('_fetchKnownCashTimeline: agendamento one-shot de empréstimo entra com transfer true', () => {
  const db = makePendingDb();
  try {
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_loan', '📥 Empréstimos', 'g_xfers');
    schedule(db, { id: 'devolucao', amount: -500000, next: 20261125,
      rule: '2026-11-25', category: 'c_loan', payee: 'p_outro' });
    const { events } = _fetchKnownCashTimeline(db, { todayInt: 20260916, endInclusiveInt: 20261130 });
    const loan = events.find(event => event.id === 'devolucao');
    assert.ok(loan, 'o agendamento de empréstimo não pode ser descartado da timeline consolidada');
    assert.deepEqual([loan.amount, loan.transfer], [-500000, true]);
  } finally { db.close(); }
});

// ─── fetchPendingMonthSchedules ──────────────────────────────────────────────
// Fonte única dos agendamentos pendentes do mês (folga diária, receita agendada,
// Agenda): os eventos de agendamento da timeline de caixa, a mesma do Calendário e
// do Fluxo. Hoje fixo em 16/09/2026; o mês termina em 30/09.

const { fetchPendingMonthSchedules } = require('../actual/cash-events.js');

const NOW = new Date(2026, 8, 16, 12);
const monthlyRule = (start, extra = {}) => JSON.stringify({
  frequency: 'monthly', interval: 1, start, endMode: 'never', patterns: [], ...extra,
});
const actionFor = category => JSON.stringify([{ field: 'category', op: 'set', value: category }]);

function makePendingDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE accounts (id TEXT, name TEXT, offbudget INTEGER DEFAULT 0, closed INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_groups (id TEXT, name TEXT, is_income INTEGER DEFAULT 0,
      hidden INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT, name TEXT, cat_group TEXT, hidden INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0);
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    CREATE TABLE payees (id TEXT, name TEXT, transfer_acct TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE transactions (id TEXT, amount INTEGER, date INTEGER, category TEXT, acct TEXT,
      schedule TEXT, description TEXT, notes TEXT, starting_balance_flag INTEGER DEFAULT 0,
      tombstone INTEGER DEFAULT 0, isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0,
      parent_id TEXT, transferred_id TEXT);
    CREATE TABLE v_schedules (id TEXT, name TEXT, _amount INTEGER, completed INTEGER DEFAULT 0,
      next_date INTEGER, _date TEXT, _account TEXT, _payee TEXT, tombstone INTEGER DEFAULT 0,
      _actions TEXT,
      posts_transaction INTEGER DEFAULT 0, _conditions TEXT);
  `);
  const account = db.prepare('INSERT INTO accounts (id,name,offbudget) VALUES (?,?,?)');
  account.run('cef', 'Conta Corrente A', 0);
  account.run('cartao', 'Cartão Visa A', 0);
  account.run('credora', 'Empréstimo B', 1);
  const group = db.prepare('INSERT INTO category_groups (id,name,is_income,hidden) VALUES (?,?,?,?)');
  group.run('g_receita', 'Receitas', 1, 0);
  group.run('g_casa', '🏠 Moradia', 0, 0);
  group.run('g_xfers', '🔄 Xfers', 0, 1);
  const category = db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)');
  category.run('c_salario', 'Salário', 'g_receita');
  category.run('c_casa', 'Condomínio', 'g_casa');
  category.run('c_invest', '📈 Investimentos', 'g_xfers');
  const payee = db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)');
  payee.run('p_empregador', 'EMPRESA EXEMPLO', null);
  payee.run('p_condominio', 'Condomínio', null);
  payee.run('p_domestica', 'Doméstica', null);
  payee.run('p_outro', 'Outro', null);
  payee.run('p_to_cartao', 'Cartão Visa A', 'cartao');
  payee.run('p_to_credora', 'Empréstimo B', 'credora');
  return db;
}

/** @param {any} db @param {{id: string, amount: number, next: number, rule?: string|null,
 *  payee?: string, category?: string, account?: string, dateOp?: string,
 *  postsTransaction?: boolean}} s */
function schedule(db, s) {
  const conditions = JSON.stringify([{ field: 'date', op: s.dateOp ?? 'isapprox', value: s.rule ?? null }]);
  db.prepare(`INSERT INTO v_schedules (id,name,_amount,next_date,_date,_account,_payee,_actions,
    posts_transaction,_conditions) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(s.id, s.id, s.amount, s.next,
    s.rule ?? null, s.account ?? 'cef', s.payee ?? 'p_condominio', actionFor(s.category ?? 'c_casa'),
    s.postsTransaction ? 1 : 0, conditions);
}

/** @param {any} db @param {{id: string, amount: number, date: number, schedule?: string,
 *  payee?: string, category?: string, isParent?: number, parent?: string, account?: string}} t */
function txn(db, t) {
  db.prepare(`INSERT INTO transactions (id,amount,date,category,acct,schedule,description,isParent,
    isChild,parent_id) VALUES (?,?,?,?,?,?,?,?,?,?)`).run(t.id, t.amount, t.date,
  t.category ?? 'c_casa', t.account ?? 'cef', t.schedule ?? null, t.payee ?? null, t.isParent ?? 0,
  t.parent ? 1 : 0, t.parent ?? null);
}

/** Split como o Actual grava: a FK do agendamento fica no PAI, os filhos nascem sem ela.
 * @param {any} db @param {{id: string, date: number, schedule: string, amounts: number[]}} s */
function splitTxn(db, s) {
  txn(db, { id: s.id, amount: s.amounts.reduce((a, b) => a + b, 0), date: s.date,
    schedule: s.schedule, isParent: 1 });
  s.amounts.forEach((amount, i) => txn(db, { id: `${s.id}_${i}`, amount, date: s.date, parent: s.id }));
}

const pending = db => fetchPendingMonthSchedules(db, NOW);

const multiDia = (start, values, extra = {}) => monthlyRule(start, {
  patterns: values.map(value => ({ type: 'day', value })), ...extra });
const datasAte = (_db, rule, next, end) => require('../actual/cash-events.js')
  ._expandScheduleRows([{ id: 'x', next_date: next, _date: rule }], 20260916, end).map(r => r.next_date);

test('expansão mensal com vários dias preserva a sentinela de último dia (-1)', () => {
  const rule = multiDia('2026-01-31', [15, -1]);
  assert.deepEqual(datasAte(null, rule, 20260930, 20261031), [20260930, 20261015, 20261031]);
});

test('expansão mensal não repete a data que dois padrões resolvem igual', () => {
  const fev = multiDia('2026-01-30', [30, 31]);
  assert.deepEqual(datasAte(null, fev, 20260228, 20260228).length, 0, 'fora da janela de hoje');
  const rule = multiDia('2027-02-01', [28, -1]);
  const row = [{ id: 'x', next_date: 20270228, _date: rule }];
  const out = require('../actual/cash-events.js')._expandScheduleRows(row, 20270201, 20270228);
  assert.deepEqual(out.map(r => r.next_date), [20270228]);
});

test('limite de ocorrências conta cada data dos padrões, com next_date no início e já avançado', () => {
  const rule = multiDia('2026-01-15', [15, 30], { endMode: 'after_n_occurrences', endOccurrences: 2 });
  const ce = require('../actual/cash-events.js');
  assert.equal(ce._recurrenceEndDateInt(JSON.parse(rule)), 20260130, '2ª data é 30/01, não 15/02');
  const expand = next => ce._expandScheduleRows([{ id: 'x', next_date: next, _date: rule }], 20260101, 20261231)
    .map(r => r.next_date);
  assert.deepEqual(expand(20260115), [20260115, 20260130]);
  assert.ok(expand(20260130).every(d => d <= 20260130), 'next_date avançado: nada além do total configurado');
  assert.deepEqual(expand(20260215), [], 'série já esgotada');
  const tres = multiDia('2026-01-20', [15, 30], { endMode: 'after_n_occurrences', endOccurrences: 3 });
  assert.equal(ce._recurrenceEndDateInt(JSON.parse(tres)), 20260315,
    'início em 20/01: contam 30/01, 15/02 e 15/03; 30/02 não existe');
});

test('limite de ocorrências com fim de semana conta as datas nominais, como o SDK', () => {
  const ce = require('../actual/cash-events.js');
  const rule = multiDia('2026-08-01', [1, 2], {
    skipWeekend: true, weekendSolveMode: 'after', endMode: 'after_n_occurrences', endOccurrences: 2 });
  assert.equal(ce._recurrenceEndDateInt(JSON.parse(rule)), 20260802, 'a 2ª data nominal é 02/08');
  const out = ce._expandScheduleRows([{ id: 'x', next_date: 20260801, _date: rule }], 20260801, 20261231)
    .map(r => r.next_date);
  assert.deepEqual(out, [20260803], '01 e 02/08 viram 03/08, um vencimento só');
});

test('vários dias: padrões do mês-âncora anteriores ao início não geram ocorrência', () => {
  const rule = multiDia('2026-09-30', [15, 30]);
  const out = require('../actual/cash-events.js')
    ._expandScheduleRows([{ id: 'x', next_date: 20260930, _date: rule }], 20260901, 20261031)
    .map(r => r.next_date);
  assert.deepEqual(out, [20260930, 20261015, 20261030]);
});

test('fetchPendingMonthSchedules: agendamento vencido e não pago entra hoje, marcado atrasado', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Condomínio', amount: -88132, next: 20260910, rule: monthlyRule('2026-06-10') });
    const [row, ...rest] = pending(db);
    assert.equal(rest.length, 0, 'outubro fica fora: termina no fim do mês');
    assert.deepEqual(
      { date: row.date, amount: row.amount, overdue: row.overdue, originalDueDate: row.originalDueDate },
      { date: '2026-09-16', amount: -88132, overdue: true, originalDueDate: '2026-09-10' });
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: vencido em dia não útil não atrasa até o prazo útil', () => {
  // Vence no sábado 12/09: pode ser pago na segunda 14/09. Até lá o evento fica
  // no prazo útil, sem `overdue` — nada de "Conta atrasada" no fim de semana.
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Condomínio', amount: -88132, next: 20260912, rule: monthlyRule('2026-06-12') });
    const at = (d) => fetchPendingMonthSchedules(db, new Date(2026, 8, d, 12))
      .map(r => ({ date: r.date, overdue: r.overdue, originalDueDate: r.originalDueDate }));
    assert.deepEqual(at(13), [{ date: '2026-09-14', overdue: false, originalDueDate: '2026-09-12' }], 'domingo');
    assert.deepEqual(at(14), [{ date: '2026-09-14', overdue: false, originalDueDate: '2026-09-12' }], 'segunda, o prazo');
    assert.deepEqual(at(15), [{ date: '2026-09-15', overdue: true, originalDueDate: '2026-09-12' }], 'terça, atrasado');
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: feriado empurra o prazo útil (20/11 sexta → 23/11 segunda)', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Escola', amount: -150000, next: 20261120, rule: monthlyRule('2026-08-20') });
    const [row] = fetchPendingMonthSchedules(db, new Date(2026, 10, 21, 12));
    assert.deepEqual({ date: row.date, overdue: row.overdue }, { date: '2026-11-23', overdue: false });
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: prazo útil no mês seguinte sai do mês corrente', () => {
  // Vence no sábado 30/05; no domingo 31/05 o prazo útil (segunda 01/06) já é junho.
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Escola', amount: -150000, next: 20260530, rule: monthlyRule('2026-01-30') });
    assert.deepEqual(fetchPendingMonthSchedules(db, new Date(2026, 4, 31, 12)), [],
      'domingo 31/05: nem atrasado, nem em maio');
    const [jun] = fetchPendingMonthSchedules(db, new Date(2026, 5, 1, 12));
    assert.deepEqual({ date: jun.date, overdue: jun.overdue, originalDueDate: jun.originalDueDate },
      { date: '2026-06-01', overdue: false, originalDueDate: '2026-05-30' });
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: vencido com pagamento vinculado sai', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Condomínio', amount: -88132, next: 20260910, rule: monthlyRule('2026-06-10') });
    txn(db, { id: 'pago', amount: -88132, date: 20260911, schedule: 'Condomínio' });
    assert.deepEqual(pending(db), []);
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: vencido pago como split (FK no pai) sai', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Condomínio', amount: -88132, next: 20260910, rule: monthlyRule('2026-06-10') });
    splitTxn(db, { id: 'pago', date: 20260911, schedule: 'Condomínio', amounts: [-50000, -38132] });
    assert.deepEqual(pending(db), []);
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: split de outra ocorrência fora da janela do Actual não quita a do mês', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Condomínio', amount: -88132, next: 20260910, rule: monthlyRule('2026-06-10') });
    splitTxn(db, { id: 'agosto', date: 20260808, schedule: 'Condomínio', amounts: [-50000, -38132] });
    assert.deepEqual(pending(db).map(r => r.originalDueDate), ['2026-09-10']);
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: pagamento atrasado da ocorrência anterior não quita a do mês', () => {
  const db = makePendingDb();
  try {
    // Julho pago em dia; agosto pago em 12/09 (23 dias atrasado). O Actual avança
    // next_date para 20/09 ao vincular — e 12/09 está a 8 dias de 20/09.
    schedule(db, { id: 'Plano', amount: 60000, next: 20260920, rule: monthlyRule('2026-06-20'),
      payee: 'p_empregador', category: 'c_salario' });
    txn(db, { id: 'julho', amount: 60000, date: 20260720, schedule: 'Plano', category: 'c_salario' });
    txn(db, { id: 'agosto-atrasado', amount: 60000, date: 20260912, schedule: 'Plano', category: 'c_salario' });
    assert.deepEqual(pending(db).map(r => [r.id, r.date]), [['Plano', '2026-09-20']]);
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: FK mais de 2 dias antes do next_date não quita — o Actual mantém em aberto', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Salário', amount: 2000000, next: 20260925, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_salario' });
    txn(db, { id: 'agosto', amount: 2000000, date: 20260825, schedule: 'Salário', category: 'c_salario' });
    txn(db, { id: 'setembro-9-dias-antes', amount: 2000000, date: 20260916, schedule: 'Salário',
      category: 'c_salario' });
    assert.deepEqual(pending(db).map(r => r.date), ['2026-09-25'],
      'getHasTransactionsQuery só aceita FK a partir de 23/09 (next_date − 2)');

    txn(db, { id: 'setembro-2-dias-antes', amount: 2000000, date: 20260923, schedule: 'Salário',
      category: 'c_salario' });
    assert.deepEqual(pending(db), [], 'a 2 dias o Actual dá por pago');
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: transferência para conta do orçamento fica fora; para fora do orçamento entra', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Fatura', amount: -500000, next: 20260920, payee: 'p_to_cartao' });
    schedule(db, { id: 'Parcela CREDORA', amount: -348538, next: 20260925, payee: 'p_to_credora' });
    assert.deepEqual(pending(db).map(r => r.id), ['Parcela CREDORA'],
      'a fatura já está no saldo do cartão; a parcela sai do perímetro de caixa');
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: resgate em conta fora do orçamento entra pelo crédito na conta do orçamento', () => {
  const db = makePendingDb();
  try {
    db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)')
      .run('p_from_credora', 'Resgate', 'cef');
    schedule(db, { id: 'Resgate', amount: -100000, next: 20260920, account: 'credora',
      payee: 'p_from_credora', category: null });

    const [row, ...rest] = pending(db);
    assert.equal(rest.length, 0, 'o resgate é a única ocorrência pendente');
    assert.equal(row.amount, 100000,
      'a ponta do orçamento recebe o crédito, com o sinal da conta que entra');
    assert.equal(row.account, 'cef', 'a conta exibida é a do orçamento, não a de origem fora dele');

    const { events } = _fetchKnownCashTimeline(db, { todayInt: 20260916, endInclusiveInt: 20260930 });
    const event = events.find(item => item.id === 'Resgate');
    assert.ok(event, 'o resgate precisa nascer no agregado mensal/Calendário');
    assert.deepEqual([event.amount, event.transfer], [100000, true]);
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: transferência para conta fechada cruza o caixa como no realizado', () => {
  const db = makePendingDb();
  try {
    db.prepare('INSERT INTO accounts (id,name,offbudget,closed) VALUES (?,?,?,?)')
      .run('encerrada', 'Conta encerrada', 0, 1);
    db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)')
      .run('p_to_encerrada', 'Conta encerrada', 'encerrada');
    schedule(db, { id: 'Fechamento', amount: -100000, next: 20260920, payee: 'p_to_encerrada',
      category: null });

    const [row, ...rest] = pending(db);
    assert.equal(rest.length, 0);
    assert.equal(row.amount, -100000,
      'sair para conta fechada é saída do caixa aberto, como o realizado classifica a contraparte');
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: destino ilegível não é tratado como transferência interna', () => {
  const db = makePendingDb();
  try {
    db.prepare('INSERT INTO payees (id,name,transfer_acct) VALUES (?,?,?)')
      .run('p_to_fantasma', 'Conta removida', 'fantasma');
    schedule(db, { id: 'Sumida', amount: -100000, next: 20260920, payee: 'p_to_fantasma',
      category: null });

    const [row] = pending(db);
    assert.ok(row, 'sem a conta de destino não se pode afirmar que a transferência é interna');
    assert.equal(row.amount, -100000, 'a saída da conta do orçamento continua visível');
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules preserva a classificação de transferência no contrato pendente', () => {
  const db = makePendingDb();
  try {
    // Resgate de Investimentos: crédito no orçamento, sem categoria de receita.
    // É transferência — o pendente precisa carregar o sinalizador para que a
    // receita esperada e a base da poupança não o somem.
    schedule(db, { id: 'resgate', amount: 500000, next: 20260920, category: 'c_invest' });
    const [row] = pending(db);
    assert.equal(row.id, 'resgate');
    assert.equal(row.transfer, true);
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: pagamento sem FK não abate nem quita — o Actual não o registra', () => {
  const db = makePendingDb();
  try {
    const rule = JSON.stringify({ frequency: 'monthly', interval: 1, patterns: [{ value: -1, type: 'day' }] });
    schedule(db, { id: 'Doméstica', amount: -260000, next: 20260930, rule, payee: 'p_domestica' });
    txn(db, { id: 'adiant', amount: -70000, date: 20260901, payee: 'p_domestica' });
    txn(db, { id: 'alheio', amount: -50000, date: 20260902, payee: 'p_outro' });
    assert.deepEqual(pending(db).map(r => r.amount), [-260000]);

    txn(db, { id: 'resto', amount: -190000, date: 20260910, payee: 'p_domestica' });
    assert.deepEqual(pending(db).map(r => r.amount), [-260000],
      'mesmo somando o valor cheio, sem vínculo no Actual o agendamento segue em aberto');
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: lançamento futuro vinculado substitui a ocorrência — já está no saldo', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Condomínio', amount: -88132, next: 20260925 });
    txn(db, { id: 'lancado', amount: -88132, date: 20260925, schedule: 'Condomínio' });
    assert.deepEqual(pending(db), []);
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: semanal conta cada ocorrência até o fim do mês', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Feira', amount: -15000, next: 20260917,
      rule: JSON.stringify({ frequency: 'weekly', interval: 1, start: '2026-09-03', endMode: 'never', patterns: [] }) });
    assert.deepEqual(pending(db).map(r => r.date), ['2026-09-17', '2026-09-24']);
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: diária semanal paga à mão não vira adiantamento das futuras', () => {
  const db = makePendingDb();
  // Fixture sintético da Diarista (17/09/2026): três séries semanais no mesmo payee, cada
  // visita paga à mão no dia, sem vínculo. Todo pagamento do mês era lido como
  // adiantamento e as 5 primeiras ocorrências futuras sumiam da Agenda; sobrava
  // a última abatida a R$ 150.
  const dia17 = new Date(2026, 8, 17, 12);
  const weekly = start => JSON.stringify({
    frequency: 'weekly', interval: 1, start, endMode: 'never', patterns: [],
  });
  try {
    schedule(db, { id: 'diarista-6a', amount: -20000, next: 20260918, rule: weekly('2026-09-18'), payee: 'p_domestica' });
    schedule(db, { id: 'diarista-2a', amount: -20000, next: 20260921, rule: weekly('2026-09-21'), payee: 'p_domestica' });
    schedule(db, { id: 'diarista-4a', amount: -20000, next: 20260923, rule: weekly('2026-09-23'), payee: 'p_domestica' });
    // Pagamentos das visitas já realizadas — 04/09 até 16/09, todos sem FK.
    /** @type {[string, number, number][]} */
    const pagamentos = [
      ['d04', -25000, 20260904], ['d07', -20000, 20260907], ['d11', -20000, 20260911],
      ['d14', -20000, 20260914], ['d16', -20000, 20260916],
    ];
    for (const [id, amount, date] of pagamentos) txn(db, { id, amount, date, payee: 'p_domestica' });

    assert.deepEqual(
      fetchPendingMonthSchedules(db, dia17).map(r => [r.date, r.amount]),
      [['2026-09-18', -20000], ['2026-09-21', -20000], ['2026-09-23', -20000],
        ['2026-09-25', -20000], ['2026-09-28', -20000], ['2026-09-30', -20000]],
      'pagamento sem FK não mexe nas visitas futuras');
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: pagamento sem FK da visita passada não abate a próxima', () => {
  const db = makePendingDb();
  const dia17 = new Date(2026, 8, 17, 12);
  const weekly = JSON.stringify({ frequency: 'weekly', interval: 1, start: '2026-09-16', endMode: 'never', patterns: [] });
  try {
    schedule(db, { id: 'Diarista 4a.', amount: -20000, next: 20260923, rule: weekly, payee: 'p_domestica' });
    txn(db, { id: 'd16', amount: -20000, date: 20260916, payee: 'p_domestica' });
    assert.deepEqual(
      fetchPendingMonthSchedules(db, dia17).map(r => r.date),
      ['2026-09-23', '2026-09-30'],
      'a visita de 16/09 já foi paga; a de 23/09 e a de 30/09 continuam devidas');
  } finally { db.close(); }
});

test('fetchPendingMonthSchedules: aporte em categoria oculta carrega o id REAL e a conta', () => {
  const db = makePendingDb();
  const orig = config.actualBudget.investmentCategoryName;
  try {
    config.actualBudget.investmentCategoryName = { id: 'c_invest', rotulo: '📈 Investimentos', tipo: 'categoria' };
    schedule(db, { id: 'Aporte', amount: -90000, next: 20260920, category: 'c_invest', payee: 'p_outro' });
    const [aporte] = pending(db);
    assert.deepEqual({ categoryId: aporte.categoryId, account: aporte.account }, { categoryId: 'c_invest', account: 'cef' },
      'a partição do aporte na folga compara por id — o balde "Sem categoria" contaria o aporte duas vezes');
  } finally {
    config.actualBudget.investmentCategoryName = orig;
    db.close();
  }
});

test('fetchPendingMonthSchedules: no mesmo dia, receita antes de despesa', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Plano de Saúde', amount: -180000, next: 20260925 });
    schedule(db, { id: 'Salário', amount: 2000000, next: 20260925, payee: 'p_empregador', category: 'c_salario' });
    assert.deepEqual(pending(db).map(r => r.id), ['Salário', 'Plano de Saúde']);
  } finally { db.close(); }
});

// ─── fetchOverdueSchedules (projeção da timeline) ────────────────────────────
// A Agenda "Atrasados", o e-mail da manhã, o Pushover, o LLM e o log do pipeline
// leem daqui — os eventos `overdue` da MESMA timeline. Testes portados de
// tests/actual-budget.test.js quando a expansão paralela foi apagada (Fase 2 da
// Folga diária). `dueDate` é o vencimento ORIGINAL; `daysLate` a distância até hoje.

const { fetchOverdueSchedules } = require('../actual/cash-events.js');

const dailyRule = (start, extra = {}) => JSON.stringify({
  frequency: 'daily', interval: 1, start, endMode: 'never', patterns: [], ...extra,
});

test('fetchOverdueSchedules: expõe cada ocorrência mensal vencida — caso Beneficiário Exemplo', () => {
  const db = makePendingDb();
  const now = new Date(2026, 7, 20, 12);
  try {
    schedule(db, { id: 'sched_recorrente', amount: 60000, next: 20260715,
      rule: monthlyRule('2026-04-15'), payee: 'p_empregador', category: 'c_salario' });
    assert.deepEqual(
      fetchOverdueSchedules(db, now).map(s => ({
        name: s.name, amount: s.amount, dueDate: s.dueDate, daysLate: s.daysLate, occurrenceId: s.occurrenceId,
      })),
      [
        { name: 'sched_recorrente', amount: 60000, dueDate: '2026-07-15', daysLate: 36, occurrenceId: 'sched_recorrente@2026-07-15' },
        // 15/08 é sábado: o prazo útil é segunda 17/08, e o atraso conta dali.
        { name: 'sched_recorrente', amount: 60000, dueDate: '2026-08-15', daysLate: 3, occurrenceId: 'sched_recorrente@2026-08-15' },
      ]);
  } finally { db.close(); }
});

test('fetchOverdueSchedules: FK quita somente a ocorrência mensal correspondente', () => {
  const db = makePendingDb();
  const now = new Date(2026, 7, 20, 12);
  try {
    schedule(db, { id: 'sched_recorrente', amount: 60000, next: 20260715,
      rule: monthlyRule('2026-04-15'), payee: 'p_empregador', category: 'c_salario' });
    txn(db, { id: 'tx_julho', amount: 60000, date: 20260716, schedule: 'sched_recorrente',
      payee: 'p_empregador', category: 'c_salario' });
    assert.deepEqual(fetchOverdueSchedules(db, now).map(s => s.dueDate), ['2026-08-15'],
      'o pagamento de julho não pode esconder a ocorrência de agosto');
  } finally { db.close(); }
});

test('fetchOverdueSchedules: diário — a FK quita apenas o vencimento de data exata', () => {
  const db = makePendingDb();
  const now = new Date(2026, 7, 4, 12);
  try {
    schedule(db, { id: 'sched_diario', amount: -10000, next: 20260801,
      rule: dailyRule('2026-08-01'), payee: 'p_domestica', category: 'c_casa' });
    txn(db, { id: 'tx_dia_2', amount: -10000, date: 20260802, schedule: 'sched_diario',
      payee: 'p_domestica', category: 'c_casa' });
    assert.deepEqual(fetchOverdueSchedules(db, now).map(s => s.dueDate), ['2026-08-01', '2026-08-03']);
  } finally { db.close(); }
});

test('fetchOverdueSchedules: débito sem FK não quita vencimento nenhum', () => {
  const db = makePendingDb();
  const now = new Date(2026, 7, 20, 12);
  try {
    schedule(db, { id: 'sched_agosto', amount: -60000, next: 20260805,
      payee: 'p_domestica', category: 'c_casa' });
    schedule(db, { id: 'sched_julho', amount: -60000, next: 20260715,
      payee: 'p_domestica', category: 'c_casa' });
    txn(db, { id: 'tx_unica', amount: -60000, date: 20260810,
      payee: 'p_domestica', category: 'c_casa' });
    assert.deepEqual(fetchOverdueSchedules(db, now).map(s => s.dueDate), ['2026-07-15', '2026-08-05'],
      'sem vínculo no Actual os dois seguem vencidos');
  } finally { db.close(); }
});

test('fetchOverdueSchedules: FK da ocorrência anterior não esconde a vencida; FK da atual quita', () => {
  const db = makePendingDb();
  const now = new Date(2026, 8, 16, 12);
  try {
    schedule(db, { id: 'Conta A', amount: -50000, next: 20260819, payee: 'p_outro', category: 'c_casa' });
    schedule(db, { id: 'Conta B', amount: -80000, next: 20260914, payee: 'p_outro', category: 'c_casa' });
    txn(db, { id: 'fk_b', amount: -80000, date: 20260825, schedule: 'Conta B',
      payee: 'p_outro', category: 'c_casa' });
    assert.deepEqual(fetchOverdueSchedules(db, now).map(s => s.name), ['Conta A', 'Conta B'],
      'FK a 20 dias de next_date é pagamento da ocorrência anterior — a vencida segue em aberto');

    schedule(db, { id: 'Conta C', amount: -60000, next: 20260914, payee: 'p_outro', category: 'c_casa' });
    txn(db, { id: 'fk_c', amount: -60000, date: 20260915, schedule: 'Conta C',
      payee: 'p_outro', category: 'c_casa' });
    assert.deepEqual(fetchOverdueSchedules(db, now).map(s => s.name), ['Conta A', 'Conta B'],
      'FK a 1 dia de next_date quita a ocorrência vencida');
  } finally { db.close(); }
});

test('fetchOverdueSchedules: padrão -1 preserva o último dia de cada mês', () => {
  const db = makePendingDb();
  const now = new Date(2026, 8, 1, 12);
  try {
    const rule = JSON.stringify({ frequency: 'monthly', interval: 1, start: '2026-01-31',
      patterns: [{ value: -1, type: 'day' }] });
    schedule(db, { id: 'sched_last_day', amount: -10000, next: 20260630, rule,
      payee: 'p_outro', category: 'c_casa' });
    assert.deepEqual(fetchOverdueSchedules(db, now).map(s => s.dueDate),
      ['2026-06-30', '2026-07-31', '2026-08-31']);
  } finally { db.close(); }
});

test('fetchOverdueSchedules: vencimento mais antigo primeiro, receita antes de despesa no empate', () => {
  const db = makePendingDb();
  const now = new Date(2026, 8, 16, 12);
  try {
    schedule(db, { id: 'Reembolso', amount: 50000, next: 20260915, payee: 'p_outro', category: 'c_salario' });
    schedule(db, { id: 'Cartão', amount: -150000, next: 20260914, payee: 'p_outro', category: 'c_casa' });
    assert.deepEqual(fetchOverdueSchedules(db, now).map(s => s.name), ['Cartão', 'Reembolso'],
      'o mais atrasado vem primeiro');
  } finally { db.close(); }
});

test('fetchOverdueSchedules: no MESMO vencimento, receita antes de despesa', () => {
  const db = makePendingDb();
  const now = new Date(2026, 8, 16, 12);
  try {
    schedule(db, { id: 'Cartão', amount: -150000, next: 20260915, payee: 'p_outro', category: 'c_casa' });
    schedule(db, { id: 'Reembolso', amount: 50000, next: 20260915, payee: 'p_outro', category: 'c_salario' });
    assert.deepEqual(fetchOverdueSchedules(db, now).map(s => s.name), ['Reembolso', 'Cartão']);
  } finally { db.close(); }
});

// Divergências conhecidas entre a expansão antiga e a timeline, registradas no
// PLAN.md da Folga diária (Fase 2). As fixtures não têm nenhuma agenda
// diária/semanal com skipWeekend nem padrão multi-dia; estas fixam o
// comportamento da fonte única para que uma correção futura não passe em branco.
test('fetchOverdueSchedules (divergência registrada): Sáb+Dom+Seg de agenda diária com skipWeekend colapsam', () => {
  const db = makePendingDb();
  const now = new Date(2026, 8, 2, 12);
  try {
    schedule(db, { id: 'sched_weekend_daily', amount: -10000, next: 20260831,
      rule: dailyRule('2026-08-29', { skipWeekend: true, weekendSolveMode: 'after' }),
      payee: 'p_outro', category: 'c_casa' });
    assert.deepEqual(fetchOverdueSchedules(db, now).map(s => s.dueDate),
      ['2026-08-31', '2026-09-01'],
      'a timeline anda a data JÁ ajustada — a expansão antiga separava 29/30/31 por identidade lógica');
  } finally { db.close(); }
});

test('fetchOverdueSchedules (divergência registrada): ajuste mensal "after" que cruza o mês', () => {
  const db = makePendingDb();
  const now = new Date(2025, 10, 4, 12);
  try {
    schedule(db, { id: 'sched_after', amount: -10000, next: 20250901,
      rule: monthlyRule('2025-08-31', { skipWeekend: true, weekendSolveMode: 'after' }),
      payee: 'p_outro', category: 'c_casa' });
    assert.deepEqual(fetchOverdueSchedules(db, now).map(s => s.dueDate),
      ['2025-09-01', '2025-10-31'],
      '31/08 cai em 01/09 e setembro não tem dia 31, como no SDK');
  } finally { db.close(); }
});

test('fetchOverdueSchedules: padrão mensal de dois dias gera os dois dias do mês', () => {
  const db = makePendingDb();
  const now = new Date(2026, 7, 20, 12);
  try {
    const rule = JSON.stringify({ frequency: 'monthly', interval: 1, start: '2026-07-15',
      patterns: [{ type: 'day', value: 15 }, { type: 'day', value: 30 }] });
    schedule(db, { id: 'sched_custom', amount: -10000, next: 20260715, rule,
      payee: 'p_outro', category: 'c_casa' });
    assert.deepEqual(fetchOverdueSchedules(db, now).map(s => s.dueDate),
      ['2026-07-15', '2026-07-30', '2026-08-15'],
      'só as ocorrências já vencidas, com o dia 30 de julho; o dia 30 de agosto ainda não venceu');
    const { fetchKnownCashEvents: known } = require('../actual/cash-events.js');
    assert.deepEqual(known(45, db, now).filter(e => e.id === 'sched_custom').map(e => e.date),
      ['2026-08-20', '2026-08-20', '2026-08-20', '2026-08-30', '2026-09-15', '2026-09-30'],
      'regra com 15 e 30: o dia 30 é gerado (as três atrasadas vão para hoje)');
  } finally { db.close(); }
});

test('fetchOverdueSchedules: dia não útil não atrasa; o atraso conta do prazo útil', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Condomínio', amount: -88132, next: 20260912, rule: monthlyRule('2026-06-12') });
    assert.deepEqual(fetchOverdueSchedules(db, new Date(2026, 8, 13, 12)), [], 'domingo');
    assert.deepEqual(fetchOverdueSchedules(db, new Date(2026, 8, 14, 12)), [], 'segunda, o prazo');
    assert.deepEqual(fetchOverdueSchedules(db, new Date(2026, 8, 15, 12)).map(s => [s.dueDate, s.daysLate]),
      [['2026-09-12', 1]], 'terça: 1 dia de atraso, vencimento original preservado');
  } finally { db.close(); }
});

// ─── fetchTodaySchedules (o "Hoje" com status) ───────────────────────────────
// Fonte única do "Hoje" da Agenda e do pipeline (Fase 3 da Folga diária): entram
// o agendamento que vence hoje e o que tem FK datada de hoje — mesmo com
// `next_date` já avançado. `paid` usa o MESMO pareamento da timeline.

const { fetchTodaySchedules } = require('../actual/cash-events.js');

const TODAY = new Date(2026, 8, 16, 12);

test('fetchTodaySchedules: atrasado com FK paga hoje entra como pago', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Plano Familiar', amount: 60000, next: 20260915, payee: 'p_empregador', category: 'c_salario' });
    txn(db, { id: 'tx_hoje', amount: 60000, date: 20260916, schedule: 'Plano Familiar',
      payee: 'p_empregador', category: 'c_salario' });
    const rows = fetchTodaySchedules(db, TODAY);
    assert.equal(rows.length, 1);
    assert.deepEqual({ date: rows[0].date, amount: rows[0].amount, paid: rows[0].paid },
      { date: '2026-09-16', amount: 60000, paid: true });
  } finally { db.close(); }
});

test('fetchTodaySchedules: atrasado sem pagamento não entra (fica só em atrasados)', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Plano Familiar', amount: 60000, next: 20260915, payee: 'p_empregador', category: 'c_salario' });
    assert.deepEqual(fetchTodaySchedules(db, TODAY), []);
  } finally { db.close(); }
});

test('fetchTodaySchedules: FK de outro dia não é "pago hoje"', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Plano Familiar', amount: 60000, next: 20260915, payee: 'p_empregador', category: 'c_salario' });
    txn(db, { id: 'tx_ontem', amount: 60000, date: 20260911, schedule: 'Plano Familiar',
      payee: 'p_empregador', category: 'c_salario' });
    assert.deepEqual(fetchTodaySchedules(db, TODAY), []);
  } finally { db.close(); }
});

test('fetchTodaySchedules: next_date avançado pro futuro e pago hoje entra com data de hoje', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Plano Familiar', amount: 60000, next: 20261016, payee: 'p_empregador', category: 'c_salario' });
    txn(db, { id: 'tx_hoje', amount: 60000, date: 20260916, schedule: 'Plano Familiar',
      payee: 'p_empregador', category: 'c_salario' });
    const [row] = fetchTodaySchedules(db, TODAY);
    assert.deepEqual({ date: row.date, paid: row.paid }, { date: '2026-09-16', paid: true });
  } finally { db.close(); }
});

test('fetchTodaySchedules: FK antes da janela do Actual não paga a ocorrência de hoje', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Boletos', amount: -100000, next: 20260916, payee: 'p_outro', category: 'c_casa' });
    txn(db, { id: 'fk_antiga', amount: -100000, date: 20260904, schedule: 'Boletos',
      payee: 'p_outro', category: 'c_casa' });
    assert.deepEqual(fetchTodaySchedules(db, TODAY).map(s => s.paid), [false],
      'FK a 12 dias de hoje é pagamento de outra ocorrência');

    txn(db, { id: 'fk_ontem', amount: -100000, date: 20260915, schedule: 'Boletos',
      payee: 'p_outro', category: 'c_casa' });
    assert.deepEqual(fetchTodaySchedules(db, TODAY).map(s => s.paid), [true]);
  } finally { db.close(); }
});

test('fetchTodaySchedules: vencido no fim de semana entra no Hoje do prazo útil', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Condomínio', amount: -88132, next: 20260912, rule: monthlyRule('2026-06-12'),
      payee: 'p_outro', category: 'c_casa' });
    assert.deepEqual(fetchTodaySchedules(db, new Date(2026, 8, 13, 12)), [], 'domingo: está em Próximos');
    const [row, ...rest] = fetchTodaySchedules(db, new Date(2026, 8, 14, 12));
    assert.equal(rest.length, 0);
    assert.deepEqual({ name: row.name, date: row.date, paid: row.paid },
      { name: 'Condomínio', date: '2026-09-14', paid: false });
    assert.deepEqual(fetchTodaySchedules(db, new Date(2026, 8, 15, 12)), [], 'terça: só em Atrasados');
  } finally { db.close(); }
});

test('fetchTodaySchedules: vencido no fim de semana e pago antes do prazo útil não volta no Hoje', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Condomínio', amount: -88132, next: 20260912, rule: monthlyRule('2026-06-12'),
      payee: 'p_outro', category: 'c_casa' });
    txn(db, { id: 'tx_dom', amount: -88132, date: 20260913, schedule: 'Condomínio', payee: 'p_outro' });
    assert.deepEqual(fetchTodaySchedules(db, new Date(2026, 8, 14, 12)), []);
  } finally { db.close(); }
});

test('fetchTodaySchedules: no mesmo dia, receita antes de despesa', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Aluguel', amount: -260000, next: 20260916, payee: 'p_outro', category: 'c_casa' });
    schedule(db, { id: 'Salário', amount: 800000, next: 20260916, payee: 'p_empregador', category: 'c_salario' });
    assert.deepEqual(fetchTodaySchedules(db, TODAY).map(s => s.name), ['Salário', 'Aluguel']);
  } finally { db.close(); }
});

test('fetchTodaySchedules: pai de split carrega a FK e marca o agendamento como pago', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Boletos', amount: -100000, next: 20260916,
      payee: 'p_outro', category: 'c_casa' });
    splitTxn(db, { id: 'split_parent', date: 20260916, schedule: 'Boletos', amounts: [-40000, -60000] });
    assert.deepEqual(fetchTodaySchedules(db, TODAY).map(s => s.paid), [true]);
  } finally { db.close(); }
});

test('fetchTodaySchedules: filho de split com FK representa o pagamento se o pai vivo não tem FK', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Boletos', amount: -100000, next: 20260916,
      payee: 'p_outro', category: 'c_casa' });
    txn(db, { id: 'pai_outro_dia', amount: -100000, date: 20260904, isParent: 1 });
    txn(db, { id: 'filho_hoje', amount: -100000, date: 20260916, schedule: 'Boletos', parent: 'pai_outro_dia' });
    assert.deepEqual(fetchTodaySchedules(db, TODAY).map(s => s.paid), [true],
      'a query do Actual usa splits: all — o filho vivo com FK entra');

    db.prepare("UPDATE transactions SET tombstone = 1 WHERE id = 'pai_outro_dia'").run();
    assert.deepEqual(fetchTodaySchedules(db, TODAY).map(s => s.paid), [false],
      'filho de pai apagado sai de v_transactions');
  } finally { db.close(); }
});

const scheduleCoverageCases = [
  {
    name: 'split com FKs em agendamentos diferentes',
    next: 20261111, paymentDate: 20261111, split: true,
    pending: [['filho', '2026-11-11'], ['principal', '2026-11-12'], ['principal', '2026-11-13']],
    today: [[['principal', true], ['filho', false]], [['principal', false]], [['principal', false]]],
  },
  {
    name: 'pagamento antecipado em um dia',
    next: 20261112, paymentDate: 20261111, weekly: true,
    pending: [],
    today: [[['principal', true]], [['principal', true]], []],
  },
  {
    name: 'pagamento futuro depois da janela',
    next: 20261111, paymentDate: 20261114,
    pending: [['principal', '2026-11-11'], ['principal', '2026-11-12'], ['principal', '2026-11-13']],
    today: [[['principal', false]], [['principal', false]], [['principal', false]], [['principal', true]]],
  },
  {
    name: 'pai de split em agendamento concluído',
    next: 20261111, paymentDate: 20261111, split: true, completed: true,
    pending: [['filho', '2026-11-11']],
    today: [[['filho', false]], [], []],
  },
];

for (const c of scheduleCoverageCases) {
  test(`timeline, forecast e Hoje usam uma quitação por lançamento: ${c.name}`, () => {
    const db = makePendingDb();
    try {
      schedule(db, { id: 'principal', amount: -10000, next: c.next,
        rule: c.weekly ? weeklyRule('2026-11-12') : dailyRule('2026-11-11') });
      txn(db, { id: 'pagamento', amount: -10000, date: c.paymentDate, schedule: 'principal',
        isParent: c.split ? 1 : 0 });
      if (c.split) {
        schedule(db, { id: 'filho', amount: -4000, next: 20261111 });
        txn(db, { id: 'pagamento-filho', amount: -4000, date: c.paymentDate, schedule: 'filho',
          parent: 'pagamento' });
      }
      if (c.completed) db.prepare('UPDATE v_schedules SET completed = 1 WHERE id = ?').run('principal');

      const dueDates = events => events.filter(event => event.kind === 'schedule')
        .map(event => [event.id, event.originalDueDate]);
      assert.deepEqual(
        dueDates(_fetchKnownCashTimeline(db, { todayInt: 20261111, endInclusiveInt: 20261113 }).events),
        c.pending, 'timeline');
      assert.deepEqual(dueDates(fetchKnownCashEvents(2, db, noonOf(20261111))), c.pending, 'forecast');
      for (const [i, expected] of c.today.entries()) {
        const date = 20261111 + i;
        assert.deepEqual(fetchTodaySchedules(db, noonOf(date)).map(row => [row.id, row.paid]), expected,
          `Hoje em ${date}`);
      }
    } finally { db.close(); }
  });
}

test('fetchTodaySchedules: ajuste de sábado para sexta entra na data efetiva', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Mensalidade', amount: -100000, next: 20260919,
      rule: monthlyRule('2026-09-19', { skipWeekend: true, weekendSolveMode: 'before' }),
      payee: 'p_outro', category: 'c_casa' });
    const friday = new Date(2026, 8, 18, 12);
    assert.deepEqual(fetchTodaySchedules(db, friday).map(s => s.name), ['Mensalidade']);
    assert.deepEqual(fetchTodaySchedules(db, new Date(2026, 8, 19, 12)), []);
  } finally { db.close(); }
});

// ─── Pago = regra do Actual ──────────────────────────────────────────────────
// O app só dá por pago o que o Actual dá (`shared/schedules.ts` do core):
// FK a partir de ocorrência − 2 dias (ou do próprio dia, com condição de data
// `is` ou `posts_transaction`); sem teto no next_date, com teto na data nas
// ocorrências seguintes. Nenhuma proximidade, favorecido ou valor.

const weeklyRule = start => JSON.stringify({
  frequency: 'weekly', interval: 1, start, endMode: 'never', patterns: [],
});

/** Meio-dia de um YYYYMMDD. @param {number} dateInt @param {number} [days] deslocamento */
function noonOf(dateInt, days = 0) {
  const year = Math.floor(dateInt / 10000);
  const month = Math.floor(dateInt / 100) % 100 - 1;
  return new Date(year, month, dateInt % 100 + days, 12);
}

/** @param {number} dateInt @param {number} days */
function shiftDateInt(dateInt, days) {
  const d = noonOf(dateInt, days);
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
}

/** @param {number} dateInt */
const isoOf = dateInt => String(dateInt).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');

/** Semanal com as duas visitas anteriores pagas por FK e nada pago hoje.
 * @param {number} todayInt */
function weeklyPaidBefore(todayInt) {
  const db = makePendingDb();
  const start = shiftDateInt(todayInt, -14);
  schedule(db, { id: 'Diarista', amount: -20000, next: todayInt, rule: weeklyRule(isoOf(start)),
    payee: 'p_domestica' });
  txn(db, { id: 'semana-2', amount: -20000, date: start, schedule: 'Diarista',
    payee: 'p_domestica' });
  txn(db, { id: 'semana-1', amount: -20000, date: shiftDateInt(todayInt, -7), schedule: 'Diarista',
    payee: 'p_domestica' });
  return db;
}

// Regimes do mês para o "Hoje": dia 1, 15, 25 e último dia. Mês fechado não se
// aplica — o "Hoje" e os pendentes só existem no mês em andamento.
for (const todayInt of [20261001, 20261015, 20261025, 20261031]) {
  test(`semanal em ${isoOf(todayInt)}: sem FK de hoje, a visita de hoje não está paga`, () => {
    const db = weeklyPaidBefore(todayInt);
    const now = noonOf(todayInt);
    try {
      assert.deepEqual(fetchTodaySchedules(db, now).map(s => s.paid), [false],
        'a FK da semana passada está fora de [hoje − 2, …]');
      assert.ok(fetchPendingMonthSchedules(db, now).some(r => r.date === isoOf(todayInt)),
        'a visita de hoje continua na lista de pendentes (folga, Calendário, Fluxo)');
    } finally { db.close(); }
  });
}

test('janela do Actual: FK até 2 dias antes paga; 3 dias antes não', () => {
  const todayInt = 20261002;
  for (const [days, paid] of /** @type {[number, boolean][]} */ ([[0, true], [1, true], [2, true], [3, false]])) {
    const db = makePendingDb();
    try {
      schedule(db, { id: 'Diarista', amount: -20000, next: todayInt, rule: weeklyRule('2026-09-18'),
        payee: 'p_domestica' });
      txn(db, { id: 'fk', amount: -20000, date: shiftDateInt(todayInt, -days), schedule: 'Diarista',
        payee: 'p_domestica' });
      assert.deepEqual(fetchTodaySchedules(db, noonOf(todayInt)).map(s => s.paid), [paid],
        `FK ${days} dia(s) antes`);
    } finally { db.close(); }
  }
});

test('janela do Actual: condição de data `is` ou posts_transaction só aceita o próprio dia', () => {
  const todayInt = 20261002;
  for (const opts of [{ dateOp: 'is' }, { postsTransaction: true }]) {
    const db = makePendingDb();
    try {
      schedule(db, { id: 'Conta', amount: -50000, next: todayInt, payee: 'p_outro', ...opts });
      txn(db, { id: 'ontem', amount: -50000, date: shiftDateInt(todayInt, -1), schedule: 'Conta',
        payee: 'p_outro' });
      assert.deepEqual(fetchTodaySchedules(db, noonOf(todayInt)).map(s => s.paid), [false],
        JSON.stringify(opts));
      txn(db, { id: 'hoje', amount: -50000, date: todayInt, schedule: 'Conta', payee: 'p_outro' });
      assert.deepEqual(fetchTodaySchedules(db, noonOf(todayInt)).map(s => s.paid), [true],
        JSON.stringify(opts));
    } finally { db.close(); }
  }
});

test('janela do Actual: FK atrasada quita o next_date vencido (sem teto)', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Condomínio', amount: -88132, next: 20260910, rule: monthlyRule('2026-06-10') });
    txn(db, { id: 'atrasado', amount: -88132, date: 20260915, schedule: 'Condomínio' });
    assert.deepEqual(fetchOverdueSchedules(db, NOW), []);
  } finally { db.close(); }
});

test('janela do Actual: ocorrência depois do next_date só é lançada por FK em [ocorrência − 2, ocorrência]', () => {
  const db = makePendingDb();
  try {
    // Hoje 16/09; next_date 17/09 (pendente), 24/09 é a seguinte. FK futura de 27/09:
    // quita o next_date (sem teto), mas está depois de 24/09 — que segue pendente.
    schedule(db, { id: 'Feira', amount: -15000, next: 20260917, rule: weeklyRule('2026-09-03') });
    txn(db, { id: 'futura', amount: -15000, date: 20260927, schedule: 'Feira' });
    assert.deepEqual(pending(db).map(r => r.date), ['2026-09-24']);
  } finally { db.close(); }
});

test('a regra espelhada é a do Actual instalado', () => {
  // O core vem em .ts dentro de node_modules (sem remoção de tipos ali), então o
  // teste lê a fonte: se uma atualização do SDK mudar a janela, este teste avisa.
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'node_modules', '@actual-app', 'core',
    'src', 'shared', 'schedules.ts'), 'utf8');
  for (const trecho of [
    "dateCond?.op === 'is'",
    'schedule.posts_transaction',
    'monthUtils.subDays(occurrenceDate, 2)',
    'tx.date >= matchStartDate',
    'tx.date <= occurrenceDate',
    'schedule.next_date,',
    ".options({ splits: 'all' })",
  ]) assert.ok(src.includes(trecho), `regra do Actual mudou: "${trecho}" sumiu de schedules.ts`);
});

test('timeline por conta conserva a transferência interna sem alterar a consolidada', () => {
  const { fetchAccountCashEvents, fetchKnownCashEvents } = require('../actual/cash-events.js');
  const db = makePendingDb();
  try {
    schedule(db, { id: 'transfer', amount: -20000, next: 20260920, payee: 'p_to_cartao' });
    assert.equal(fetchKnownCashEvents(60, db, NOW).length, 0);
    const rows = fetchAccountCashEvents(60, db, NOW);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].account, 'cef');
    assert.equal(rows[0].transferAccount, 'cartao');
    assert.equal(rows[0].peerId, null);
    assert.equal(rows[0].sourceOffbudget, false);
  } finally { db.close(); }
});

test('caixa mantém a saída recorrente quando o favorecido de transferência foi apagado', t => {
  const { fetchAccountCashEvents, fetchKnownCashEvents } = require('../actual/cash-events.js');
  const db = makePendingDb();
  t.after(() => db.close());
  db.prepare('UPDATE payees SET tombstone = 1 WHERE id = ?').run('p_to_cartao');
  schedule(db, { id: 'transfer', amount: -20000, next: 20260920,
    rule: monthlyRule('2026-09-20'), payee: 'p_to_cartao' });
  db.pragma('query_only = ON');

  const consolidated = fetchKnownCashEvents(10, db, NOW);
  assert.deepEqual(consolidated.map(row => [row.scheduleId, row.amount, row.transfer]),
    [['transfer', -20000, false]]);
  const byAccount = fetchAccountCashEvents(10, db, NOW);
  assert.deepEqual(byAccount.map(row => [row.account, row.transferAccount]), [['cef', null]]);
});

test('timeline por conta alcança o salário depois da virada do mês; a agenda mensal não muda', () => {
  const { fetchAccountCashEvents } = require('../actual/cash-events.js');
  const db = makePendingDb();
  try {
    schedule(db, { id: 'salary-next', amount: 200000, next: 20261005, category: 'c_salario' });
    assert.equal(fetchPendingMonthSchedules(db, NOW).length, 0);
    const rows = fetchAccountCashEvents(60, db, NOW);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].originalDueDate, '2026-10-05');
    assert.equal(rows[0].categoryId, 'c_salario');
    assert.equal(rows[0].name, 'salary-next');
  } finally { db.close(); }
});

// ─── fetchMonthKnownEvents ───────────────────────────────────────────────────
// A lista de um mês futuro no Dashboard: os mesmos eventos que o Calendário e o
// Fluxo somam, com nome e conta. Hoje é 16/09/2026; o mês pedido é outubro.

const { fetchMonthKnownEvents } = require('../actual/cash-events.js');

test('fetchMonthKnownEvents: agendamento e lançamento futuro do mês pedido, e só dele', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Condomínio', amount: -88132, next: 20260910, rule: monthlyRule('2026-06-10') });
    schedule(db, { id: 'Salário', amount: 900000, next: 20261005, rule: monthlyRule('2026-06-05'),
      payee: 'p_empregador', category: 'c_salario' });
    txn(db, { id: 'parcela-out', amount: -17500, date: 20261009 });
    txn(db, { id: 'parcela-nov', amount: -17500, date: 20261109 });
    const rows = fetchMonthKnownEvents('2026-10', db, NOW);
    assert.deepEqual(rows.map(row => [row.date, row.kind, row.name, row.amount, row.accountName]), [
      ['2026-10-05', 'schedule', 'Salário', 900000, 'Conta Corrente A'],
      ['2026-10-09', 'future-transaction', '', -17500, 'Conta Corrente A'],
      ['2026-10-10', 'schedule', 'Condomínio', -88132, 'Conta Corrente A'],
    ], 'setembro (atrasado, hoje) e novembro ficam fora; lançamento sem nome segue vazio (o cliente traduz)');
    assert.equal(rows[0].isIncome, 1);
    assert.equal(rows[2].category, 'Condomínio');
  } finally { db.close(); }
});

// Parcela de cartão já lançada é a mesma linha de Transações e dos 60 dias da
// Projeção: leva o parcelamento. Lançamento futuro sem parcelamento conhecido e
// agendamento ficam sem ele.
test('fetchMonthKnownEvents: parcela já lançada leva o parcelamento; o resto não', () => {
  const { importedPayload } = require('./_pluggy-import.js');
  const db = makePendingDb();
  try {
    db.exec('ALTER TABLE transactions ADD COLUMN raw_synced_data TEXT');
    const insert = db.prepare(`INSERT INTO transactions (id,amount,date,category,acct,notes,raw_synced_data)
                               VALUES (?,?,?,?,?,?,?)`);
    for (const number of [1, 2, 3]) {
      insert.run('parcela-' + number, -20000, 20260910 + (number - 1) * 100, 'c_casa', 'cef', 'Notebook',
        JSON.stringify(importedPayload({ id: 'pluggy-' + number, date: '2026-09-10T03:00:00.000Z',
          description: `LOJA EXEMPLO ${number}/3`, amount: 200, type: 'DEBIT', creditCardMetadata: {
            installmentNumber: number, totalInstallments: 3, purchaseDate: '2026-09-10T03:00:00.000Z',
            cardNumber: '1234' } })));
    }
    txn(db, { id: 'avulsa', amount: -5000, date: 20261015 });
    schedule(db, { id: 'Condomínio', amount: -88132, next: 20261010, rule: monthlyRule('2026-06-10') });

    const rows = fetchMonthKnownEvents('2026-10', db, NOW);
    assert.deepEqual(rows.map(row => [row.id, row.kind]), [
      ['Condomínio', 'schedule'], ['parcela-2', 'future-transaction'], ['avulsa', 'future-transaction'],
    ]);
    const parcela = rows.find(row => row.id === 'parcela-2');
    assert.equal(parcela.installment.number, 2);
    assert.equal(parcela.installment.total, 3);
    assert.equal(parcela.installment.linkState, 'complete');
    assert.equal('raw_synced_data' in parcela, false);
    assert.equal('installment' in rows.find(row => row.id === 'avulsa'), false);
    assert.equal('installment' in rows.find(row => row.id === 'Condomínio'), false);
  } finally { db.close(); }
});

test('fetchMonthKnownEvents: mês sem nada agendado devolve lista vazia', () => {
  const db = makePendingDb();
  try {
    assert.deepEqual(fetchMonthKnownEvents('2026-10', db, NOW), []);
  } finally { db.close(); }
});


test('fetchMonthKnownEvents: devolução externa em Xfers entra no caixa e transferência interna não', () => {
  const db = makePendingDb();
  try {
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_loan', 'Empréstimos', 'g_xfers');
    schedule(db, { id: 'devolucao', amount: -500000, next: 20261125,
      rule: '2026-11-25', category: 'c_loan', payee: 'p_outro' });
    schedule(db, { id: 'interna', amount: -500000, next: 20261125,
      category: 'c_loan', payee: 'p_to_cartao' });
    const rows = fetchMonthKnownEvents('2026-11', db, NOW);
    assert.deepEqual(rows.map(r => [r.id, r.date, r.amount, r.transfer]),
      [['devolucao', '2026-11-25', -500000, true]]);
    txn(db, { id: 'pago', amount: -500000, date: 20261125,
      schedule: 'devolucao', category: 'c_loan', payee: 'p_outro' });
    const posted = fetchMonthKnownEvents('2026-11', db, NOW);
    assert.deepEqual(posted.map(r => [r.id, r.amount, r.transfer]), [['pago', -500000, true]],
      'lançamento substitui o agendamento sem duplicar a saída');
  } finally { db.close(); }
});

// ─── salário previsto pelo holerite ─────────────────────────────────────────

test('fetchPendingMonthSchedules: com holerite mensal, o salário pendente usa o líquido e preserva o dia do agendamento', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const H = require('../actual/holerite.js');
  const exemplo = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'holerite', 'exemplo.json'), 'utf8'));
  const doc = { ...exemplo, competencia: '2026-08', disponibilidade: '2026-08-28' };
  const choices = Object.fromEntries(doc.rubricas.map(r => [r.codigo,
    { natureza: r.natureza, ...(r.natureza === 'consignado' ? { conta: 'c1' } : {}) }]));
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  const resetStore = () => esquecerDocumentos('holerites');
  resetStore();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    schedule(db, { id: 'salario', amount: 450000, next: 20260925, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_salario' });
    const semHolerite = /** @type {any} */ (pending(db).find(r => r.id === 'salario'));
    assert.deepEqual([semHolerite.date, semHolerite.amount, semHolerite.source], ['2026-09-25', 450000, undefined]);

    H.applyPayslip({ doc, choices, store: H.payslipStore, loans: [{ id: 'c1', rotulo: 'Consignado' }] });
    const row = /** @type {any} */ (pending(db).find(r => r.id === 'salario'));
    assert.deepEqual([row.date, row.amount, row.source, row.sourceMonth], ['2026-09-25', 480000, 'holerite', '2026-08'],
      'a disponibilidade 28/08 não troca o dia 25 da ocorrência');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetStore();
    db.close();
  }
});

// A janela da projeção pode cortar o mês antes da data do agendamento e a
// previsão do holerite pode mover a ocorrência para dentro dela (ou para fora).
const { fetchKnownCashEvents } = require('../actual/cash-events.js');
const { payslipStore } = require('../actual/holerite.js');
const fsH = require('node:fs');
const pathH = require('node:path');
const { esquecerDocumentos } = require('./_documentos.js');
const exemploH = JSON.parse(fsH.readFileSync(pathH.join(__dirname, 'fixtures', 'holerite', 'exemplo.json'), 'utf8'));
const resetHolerites = () => esquecerDocumentos('holerites');
/** @param {any} db @param {object} doc */
function comHolerite(db, doc) {
  const choices = Object.fromEntries(doc.rubricas.map(r => [r.codigo,
    { natureza: r.natureza, ...(r.natureza === 'consignado' ? { conta: 'c1' } : {}) }]));
  require('../actual/holerite.js').applyPayslip({ doc, choices, store: payslipStore, loans: [{ id: 'c1', rotulo: 'Consignado' }] });
  return db;
}

/** Demonstrativo separado de abono (fictício), com líquido de R$ 1.000,00. */
const abonoH = extra => ({ ...exemploH, tipo: 'outro', parcela: null, competencia: '2026-11',
  disponibilidade: '2026-11-25',
  rubricas: [{ codigo: '9001', descricao: 'ABONO EXEMPLO', referencia: null, tipo: 'vencimento',
    valor: 100000, natureza: 'provento', saldoDevedor: null }],
  totalVencimentos: 100000, totalDescontos: 0, liquido: 100000, ...extra });

/** Mensal (fictício) com uma rubrica de abono já incluída no líquido: R$ 4.800,00 + R$ 300,00. */
const mensalComAbono = extra => ({ ...exemploH, competencia: '2026-11', disponibilidade: '2026-11-25',
  rubricas: [...exemploH.rubricas, { codigo: '9002', descricao: 'ABONO EXEMPLO', referencia: null,
    tipo: 'vencimento', valor: 30000, natureza: 'provento', saldoDevedor: null }],
  totalVencimentos: 930000, liquido: 510000, ...extra });

test('fetchKnownCashEvents: a disponibilidade não antecipa o salário para dentro da janela', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    schedule(db, { id: 'salario', amount: 450000, next: 20261130, rule: monthlyRule('2026-06-30'),
      payee: 'p_empregador', category: 'c_salario' });
    comHolerite(db, { ...exemploH, competencia: '2026-10', disponibilidade: '2026-10-25' });
    // Janela de 01/11 a 28/11: a ocorrência real é 30/11, então fica fora.
    const salario = fetchKnownCashEvents(27, db, new Date(2026, 10, 1, 12)).filter(e => e.id === 'salario');
    assert.deepEqual(salario, [], 'a data da ocorrência (30/11) está fora da janela até 28/11');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});

test('fetchKnownCashEvents: a disponibilidade posterior não empurra o salário para fora da janela', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    schedule(db, { id: 'salario', amount: 450000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_salario' });
    comHolerite(db, { ...exemploH, competencia: '2026-10', disponibilidade: '2026-10-30' });
    const salario = fetchKnownCashEvents(27, db, new Date(2026, 10, 1, 12)).filter(e => e.id === 'salario');
    assert.deepEqual(salario.map(e => [e.date, e.amount]), [['2026-11-25', 480000]],
      'a ocorrência de 25/11 continua dentro da janela até 28/11');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});

test('fetchKnownCashEvents: adiantamento de salário já lançado sai do líquido; só o restante é projetado', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    comHolerite(db, { ...exemploH, competencia: '2026-10', disponibilidade: '2026-10-25' });
    schedule(db, { id: 'restante', amount: 280000, next: 20261130, rule: monthlyRule('2026-06-30'),
      payee: 'p_empregador', category: 'c_salario' });
    txn(db, { id: 'adiantamento', amount: 200000, date: 20261105, category: 'c_salario' });
    const salario = fetchKnownCashEvents(30, db, new Date(2026, 10, 10, 12)).filter(e => e.id === 'restante');
    assert.deepEqual(salario.map(e => [e.date, e.amount]), [['2026-11-30', 280000]],
      'líquido 480000 − adiantamento 200000, na data do agendamento');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});

test('fetchKnownCashEvents: holerite mantém o dia útil de outubro e o dia real de novembro e dezembro', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    schedule(db, { id: 'salario', amount: 450000, next: 20261023,
      rule: monthlyRule('2025-10-25', { skipWeekend: true, weekendSolveMode: 'before' }),
      payee: 'p_empregador', category: 'c_salario' });
    comHolerite(db, { ...exemploH, competencia: '2026-10', disponibilidade: '2026-10-23' });
    const salario = fetchKnownCashEvents(90, db, new Date(2026, 9, 1, 12)).filter(e => e.id === 'salario');
    // Outubro: 25/10/2026 é domingo e a agenda antecipa para sexta 23. Novembro
    // e dezembro não herdam o 23: 25/11 é quarta; 25/12 é feriado e antecipa a 24.
    assert.deepEqual(salario.map(e => [e.date, e.amount]),
      [['2026-10-23', 480000], ['2026-11-25', 480000], ['2026-12-24', 480000]]);
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});

test('fetchKnownCashEvents: próximo salário e folga preservam a ocorrência calculada pela agenda', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    schedule(db, { id: 'salario', amount: 450000, next: 20261125,
      rule: monthlyRule('2025-10-25', { skipWeekend: true, weekendSolveMode: 'before' }),
      payee: 'p_empregador', category: 'c_salario' });
    comHolerite(db, { ...exemploH, competencia: '2026-10', disponibilidade: '2026-10-23' });
    const now = new Date(2026, 9, 29, 12);
    const events = fetchKnownCashEvents(60, db, now);
    const { nextSalarySchedule, folgaEnd } = require('../actual/budget.js');
    const salary = nextSalarySchedule(events, new Set(['c_salario']));
    assert.deepEqual({ date: salary?.date, source: salary?.source }, { date: '2026-11-25', source: 'holerite' },
      'a Agenda e o Fluxo veem o dia 25, não o 23 da disponibilidade');
    assert.deepEqual(fetchMonthKnownEvents('2026-11', db, now).filter(e => e.id === 'salario')
      .map(e => [e.date, e.amount]), [['2026-11-25', 480000]], 'o Calendário mantém a data do agendamento');
    assert.equal(folgaEnd({ end: '2026-12-28', salary }), '2026-11-24',
      'a folga/Reserva fecha na véspera de 25/11');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});

test('fetchKnownCashEvents: o rateio do holerite vale o mês inteiro, mesmo com a janela cortando o mês', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    schedule(db, { id: 'parcela1', amount: 400000, next: 20260805, rule: monthlyRule('2026-06-05'),
      payee: 'p_empregador', category: 'c_salario' });
    schedule(db, { id: 'parcela2', amount: 400000, next: 20260825, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_salario' });
    comHolerite(db, { ...exemploH, competencia: '2026-07', disponibilidade: '2026-07-25' });
    const salario = fetchKnownCashEvents(15, db, new Date(2026, 7, 1, 12)).filter(e => e.amount > 0);
    assert.deepEqual(salario.map(e => [e.id, e.date, e.amount]), [['parcela1', '2026-08-05', 240000]],
      'a parcela de 05/08 leva metade do líquido; a de 25/08 está fora da janela mas entra no rateio');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});

test('fetchPendingMonthSchedules e projeção: salário e abono separados usam o líquido de cada holerite', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_extra', 'Abono', 'g_receita');
    schedule(db, { id: 'salario', amount: 450000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_salario' });
    schedule(db, { id: 'Abono', amount: 46000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_extra' });
    comHolerite(db, { ...exemploH, competencia: '2026-11', disponibilidade: '2026-11-25' });
    comHolerite(db, abonoH());
    const byId = rows => Object.fromEntries(rows.map(row => [row.id, row]));
    const rows = byId(fetchPendingMonthSchedules(db, new Date(2026, 10, 1, 12)));
    assert.deepEqual([
      [rows.salario.date, rows.salario.amount, rows.salario.source, rows.salario.sourceMonth],
      [rows.Abono.date, rows.Abono.amount, rows.Abono.source, rows.Abono.sourceMonth, rows.Abono.sourceDetail],
    ], [
      ['2026-11-25', 480000, 'holerite', '2026-11'],
      ['2026-11-25', 100000, 'holerite', '2026-11', 'abono'],
    ], 'dois créditos distintos: cada um recebe o líquido do seu holerite e mantém a data do agendamento');
    const known = byId(fetchMonthKnownEvents('2026-11', db, new Date(2026, 8, 16, 12)));
    assert.deepEqual([known.salario.amount, known.Abono.amount], [480000, 100000],
      'o dashboard do mês futuro vê o mesmo resultado');
    const { _fetchMonthlyProjection } = require('../actual/historico.js');
    const projection = _fetchMonthlyProjection(db, '2026-11', new Date(2026, 8, 16, 12));
    assert.deepEqual([projection.forecast.income, projection.forecast.net], [580000, 580000],
      'a projeção mensal soma os dois líquidos, sem aplicar o abono de novo no mês seguinte');
    const dezembro = byId(fetchMonthKnownEvents('2026-12', db, new Date(2026, 8, 16, 12)));
    assert.deepEqual([dezembro.Abono.amount, dezembro.Abono.source], [46000, undefined],
      'o abono de novembro não é reaplicado em dezembro');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});

test('abono: já vinculado ao agendamento não é projetado de novo', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_extra', 'Abono', 'g_receita');
    schedule(db, { id: 'salario', amount: 450000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_salario' });
    schedule(db, { id: 'Abono', amount: 46000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_extra' });
    comHolerite(db, { ...exemploH, competencia: '2026-11', disponibilidade: '2026-11-25' });
    comHolerite(db, abonoH());
    txn(db, { id: 'credito-abono', amount: 100000, date: 20261125, schedule: 'Abono', category: 'c_extra' });
    const known = fetchMonthKnownEvents('2026-11', db, new Date(2026, 8, 16, 12));
    assert.deepEqual(known.filter(row => /abono/i.test(row.id) || row.amount === 100000)
      .map(row => [row.id, row.kind, row.amount]), [['credito-abono', 'future-transaction', 100000]],
      'a ocorrência vinculada sai e o crédito já lançado entra uma única vez');
    const { _fetchMonthlyProjection } = require('../actual/historico.js');
    const projection = _fetchMonthlyProjection(db, '2026-11', new Date(2026, 8, 16, 12));
    assert.equal(projection.forecast.income, 580000, 'salário previsto + abono já lançado, sem contar o abono duas vezes');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});

test('abono: crédito lançado sem vínculo sai do líquido projetado', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_extra', 'Abono', 'g_receita');
    schedule(db, { id: 'salario', amount: 450000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_salario' });
    schedule(db, { id: 'Abono', amount: 46000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_extra' });
    comHolerite(db, { ...exemploH, competencia: '2026-11', disponibilidade: '2026-11-25' });
    comHolerite(db, abonoH());
    txn(db, { id: 'abono-sem-fk', amount: 100000, date: 20261120, category: 'c_extra' });
    const known = fetchMonthKnownEvents('2026-11', db, new Date(2026, 8, 16, 12));
    assert.equal(known.filter(row => row.id === 'Abono').length, 0,
      'o agendamento não volta a projetar um abono que já caiu no extrato');
    const { _fetchMonthlyProjection } = require('../actual/historico.js');
    const projection = _fetchMonthlyProjection(db, '2026-11', new Date(2026, 8, 16, 12));
    assert.equal(projection.forecast.income, 580000, 'salário 4.800 + abono lançado 1.000, uma vez cada');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});

test('abono: candidatos ambíguos ou sem holerite ficam como o agendamento', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_extra', 'Abono', 'g_receita');
    schedule(db, { id: 'salario', amount: 450000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_salario' });
    schedule(db, { id: 'Abono', amount: 46000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_extra' });
    schedule(db, { id: 'Abono extra', amount: 47000, next: 20261126, rule: monthlyRule('2026-06-26'),
      payee: 'p_empregador', category: 'c_extra' });
    const withoutPayslip = fetchMonthKnownEvents('2026-11', db, new Date(2026, 8, 16, 12));
    assert.deepEqual(withoutPayslip.filter(row => /abono/i.test(row.id)).map(row => row.amount),
      [46000, 47000], 'sem holerite, nada muda');
    comHolerite(db, { ...exemploH, competencia: '2026-11', disponibilidade: '2026-11-25' });
    comHolerite(db, abonoH());
    const known = fetchMonthKnownEvents('2026-11', db, new Date(2026, 8, 16, 12));
    assert.deepEqual(known.filter(row => /abono/i.test(row.id)).map(row => [row.date, row.amount]),
      [['2026-11-25', 46000], ['2026-11-26', 47000]],
      'dois candidatos com nome de abono: não escolhe nenhum ao acaso');
    assert.equal(known.find(row => row.id === 'salario').amount, 480000, 'o salário segue previsto pelo mensal');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});

test('abono incluído no mensal: a rubrica é detalhe e o total é o líquido do mensal', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_extra', 'Abono', 'g_receita');
    schedule(db, { id: 'salario', amount: 450000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_salario' });
    schedule(db, { id: 'Abono', amount: 46000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_extra' });
    comHolerite(db, { ...exemploH, competencia: '2026-10', disponibilidade: '2026-10-30' });
    comHolerite(db, mensalComAbono());
    comHolerite(db, abonoH());
    const known = fetchMonthKnownEvents('2026-11', db, new Date(2026, 8, 16, 12));
    const salario = known.find(row => row.id === 'salario');
    assert.deepEqual([salario.amount, salario.sourceAbonoIncluded], [510000, 30000],
      'o líquido do mensal manda e a rubrica de abono fica como detalhe informativo');
    assert.equal(known.filter(row => row.id === 'Abono').length, 0,
      'a ocorrência separada não é somada por cima do mensal');
    const { _fetchMonthlyProjection } = require('../actual/historico.js');
    const projection = _fetchMonthlyProjection(db, '2026-11', new Date(2026, 8, 16, 12));
    assert.equal(projection.forecast.income, 510000, 'total do mês = líquido do mensal, sem contagem dupla');
    // A parcela extraordinária não é renda recorrente: o mês seguinte projeta o líquido sem o abono.
    const dezembro = fetchMonthKnownEvents('2026-12', db, new Date(2026, 8, 16, 12));
    const salarioDez = dezembro.find(row => row.id === 'salario');
    assert.deepEqual([salarioDez.amount, salarioDez.sourceAbonoIncluded], [480000, undefined],
      'o abono de novembro não infla o salário projetado de dezembro');
    const projecaoDez = _fetchMonthlyProjection(db, '2026-12', new Date(2026, 8, 16, 12));
    assert.equal(projecaoDez.forecast.income, 526000,
      'dezembro = salário recorrente 4.800 + o abono agendado do próprio mês');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});

test('abono incluído no mensal: sem o líquido representado, a ocorrência separada fica', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_extra', 'Abono', 'g_receita');
    schedule(db, { id: 'Abono', amount: 46000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_extra' });
    comHolerite(db, mensalComAbono());
    const known = fetchMonthKnownEvents('2026-11', db, new Date(2026, 8, 16, 12));
    assert.deepEqual(known.filter(row => row.id === 'Abono').map(row => row.amount), [46000],
      'o líquido do mensal não está no caixa nem na previsão: remover o abono esconderia dinheiro');
    const { _fetchMonthlyProjection } = require('../actual/historico.js');
    const projection = _fetchMonthlyProjection(db, '2026-11', new Date(2026, 8, 16, 12));
    assert.equal(projection.forecast.income, 46000, 'só o abono agendado entra no mês');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});

test('abono incluído no mensal: líquido já lançado no caixa autoriza a supressão', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_extra', 'Abono', 'g_receita');
    schedule(db, { id: 'salario', amount: 450000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_salario' });
    schedule(db, { id: 'Abono', amount: 46000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_extra' });
    comHolerite(db, mensalComAbono());
    // Crédito importado, sem vínculo com o agendamento: o líquido do mensal já está no caixa.
    txn(db, { id: 'salario-lancado', amount: 510000, date: 20261125, category: 'c_salario' });
    const known = fetchMonthKnownEvents('2026-11', db, new Date(2026, 8, 16, 12));
    assert.equal(known.filter(row => row.id === 'Abono').length, 0,
      'a ocorrência separada sai: o líquido que contém o abono já caiu');
    const { _fetchMonthlyProjection } = require('../actual/historico.js');
    const projection = _fetchMonthlyProjection(db, '2026-11', new Date(2026, 8, 16, 12));
    assert.equal(projection.forecast.income, 510000, 'o crédito lançado entra uma única vez');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});



test('abono incluído no mensal: crédito vinculado já lançado sai do líquido projetado', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_extra', 'Abono', 'g_receita');
    schedule(db, { id: 'salario', amount: 450000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_salario' });
    schedule(db, { id: 'Abono', amount: 46000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_extra' });
    comHolerite(db, { ...exemploH, competencia: '2026-10', disponibilidade: '2026-10-30' });
    comHolerite(db, mensalComAbono());
    // O vínculo já tirou a ocorrência dos pendentes; o crédito continua no caixa.
    txn(db, { id: 'credito-abono', amount: 30000, date: 20261125, schedule: 'Abono', category: 'c_extra' });
    const known = fetchMonthKnownEvents('2026-11', db, new Date(2026, 8, 16, 12));
    const salario = known.find(row => row.id === 'salario');
    assert.deepEqual([salario.amount, salario.sourceAbonoIncluded], [480000, 30000],
      'o abono já creditado sai do líquido do mês; a rubrica segue como detalhe');
    assert.equal(known.filter(row => row.id === 'Abono').length, 0, 'a ocorrência vinculada não volta');
    const { _fetchMonthlyProjection } = require('../actual/historico.js');
    const projection = _fetchMonthlyProjection(db, '2026-11', new Date(2026, 8, 16, 12));
    assert.equal(projection.forecast.income, 510000,
      'crédito de 300 + salário previsto de 4.800 = 5.100, não 5.400');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});

test('abono incluído no mensal: crédito lançado sem vínculo também sai do líquido projetado', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_extra', 'Abono', 'g_receita');
    schedule(db, { id: 'salario', amount: 450000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_salario' });
    schedule(db, { id: 'Abono', amount: 46000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_extra' });
    comHolerite(db, { ...exemploH, competencia: '2026-10', disponibilidade: '2026-10-30' });
    comHolerite(db, mensalComAbono());
    txn(db, { id: 'abono-lancado', amount: 30000, date: 20261120, category: 'c_extra' });
    const known = fetchMonthKnownEvents('2026-11', db, new Date(2026, 8, 16, 12));
    assert.deepEqual([known.find(row => row.id === 'salario').amount, known.filter(row => row.id === 'Abono').length],
      [480000, 0], 'um único crédito na categoria do abono basta: não projeta de novo');
    const { _fetchMonthlyProjection } = require('../actual/historico.js');
    const projection = _fetchMonthlyProjection(db, '2026-11', new Date(2026, 8, 16, 12));
    assert.equal(projection.forecast.income, 510000, 'abono lançado + salário restante = líquido do mês');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});

test('abono separado: crédito em conta fora da fronteira de caixa não cancela a previsão', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_extra', 'Abono', 'g_receita');
    schedule(db, { id: 'Abono', amount: 46000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_extra' });
    comHolerite(db, abonoH());
    // Mesmo valor e categoria, mas fora do orçamento: não representa o abono do caixa.
    txn(db, { id: 'abono-offbudget', amount: 100000, date: 20261120, category: 'c_extra', account: 'credora' });
    const known = fetchMonthKnownEvents('2026-11', db, new Date(2026, 8, 16, 12));
    const abono = known.find(row => row.id === 'Abono');
    assert.deepEqual([abono.amount, abono.sourceDetail], [100000, 'abono'],
      'o crédito fora do caixa não cancela a ocorrência do abono');
    const { _fetchMonthlyProjection } = require('../actual/historico.js');
    const projection = _fetchMonthlyProjection(db, '2026-11', new Date(2026, 8, 16, 12));
    assert.equal(projection.forecast.income, 100000, 'só o abono previsto do caixa entra no mês');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});

test('abono separado: crédito em conta USD não cancela a previsão da visão por conta', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    db.prepare('INSERT INTO accounts (id,name,offbudget) VALUES (?,?,?)').run('dolar', 'Conta USD', 0);
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_extra', 'Abono', 'g_receita');
    schedule(db, { id: 'Abono', amount: 46000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_extra' });
    comHolerite(db, abonoH());
    txn(db, { id: 'abono-usd', amount: 100000, date: 20261120, category: 'c_extra', account: 'dolar' });
    const events = require('../actual/cash-events.js')
      .fetchAccountCashEvents(60, db, new Date(2026, 10, 1, 12));
    const abono = events.find(row => row.id === 'Abono');
    assert.deepEqual([abono.amount, abono.sourceDetail], [100000, 'abono'],
      'USD fica fora da visão por conta: o previsto do abono continua');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});

test('abono incluído no mensal: descontos do abono não viajam para o recorrente', () => {
  const previousCategories = config.actualBudget.recurringIncomeCategories;
  const db = makePendingDb();
  resetHolerites();
  try {
    config.actualBudget.recurringIncomeCategories = ['Salário'];
    db.prepare('INSERT INTO categories (id,name,cat_group) VALUES (?,?,?)')
      .run('c_extra', 'Abono', 'g_receita');
    schedule(db, { id: 'salario', amount: 450000, next: 20261125, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_salario' });
    schedule(db, { id: 'Abono', amount: 46000, next: 20261225, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_extra' });
    comHolerite(db, { ...exemploH, competencia: '2026-10', disponibilidade: '2026-10-30' });
    comHolerite(db, mensalComAbono({
      rubricas: [...exemploH.rubricas,
        { codigo: '9002', descricao: 'ABONO EXEMPLO', referencia: null, tipo: 'vencimento',
          valor: 100000, natureza: 'provento', saldoDevedor: null },
        { codigo: '9003', descricao: 'INSS ABONO EXEMPLO', referencia: null, tipo: 'desconto',
          valor: 20000, natureza: 'imposto', saldoDevedor: null }],
      totalVencimentos: 1000000, totalDescontos: 440000, liquido: 560000 }));
    const dezembro = fetchMonthKnownEvents('2026-12', db, new Date(2026, 8, 16, 12));
    assert.equal(dezembro.find(row => row.id === 'salario').amount, 480000,
      'recorrente = líquido do mensal sem abono, não o líquido menos a rubrica bruta (4.600)');
    const { _fetchMonthlyProjection } = require('../actual/historico.js');
    const projection = _fetchMonthlyProjection(db, '2026-12', new Date(2026, 8, 16, 12));
    assert.equal(projection.forecast.income, 526000, 'salário recorrente 4.800 + abono do mês 460');
  } finally {
    config.actualBudget.recurringIncomeCategories = previousCategories;
    resetHolerites();
    db.close();
  }
});



test('timeline: o evento futuro recebe a mesma classe do realizado, com categoria oculta ou ausente', () => {
  const { classifyTransaction } = require('../actual/fluxo.js');
  const db = makePendingDb();
  const previous = config.actualBudget.investmentCategoryName;
  try {
    config.actualBudget.investmentCategoryName = '📈 Investimentos';
    db.prepare('INSERT INTO category_groups (id,name,is_income,hidden) VALUES (?,?,?,?)')
      .run('g_receita_oculta', 'Receitas ocultas', 1, 1);
    const category = db.prepare('INSERT INTO categories (id,name,cat_group,hidden) VALUES (?,?,?,?)');
    category.run('c_bonus', 'Bônus', 'g_receita_oculta', 0);
    category.run('c_casa_oculta', 'Reforma', 'g_casa', 1);
    const cases = [
      { id: 'f-receita-oculta', category: 'c_bonus', amount: 50000, expected: 'receita',
        txn: { groupName: 'Receitas ocultas', isIncome: 1 } },
      { id: 'f-despesa-oculta', category: 'c_casa_oculta', amount: -20000, expected: 'despesa',
        txn: { groupName: '🏠 Moradia', isIncome: 0 } },
      { id: 'f-sem-categoria', category: null, amount: -2000, expected: 'despesa',
        txn: { groupName: null, isIncome: null } },
      { id: 'f-visivel', category: 'c_casa', amount: -9000, expected: 'despesa',
        txn: { groupName: '🏠 Moradia', isIncome: 0 } },
    ];
    for (const [i, c] of cases.entries()) {
      txn(db, { id: c.id, amount: c.amount, date: 20261001 + i, category: c.category ?? undefined });
      if (c.category === null) db.prepare('UPDATE transactions SET category = NULL WHERE id = ?').run(c.id);
    }
    txn(db, { id: 'f-aporte', amount: -30000, date: 20261010, category: 'c_invest' });
    const { events } = _fetchKnownCashTimeline(db, { todayInt: 20260916, endInclusiveInt: 20261031 });
    const byId = new Map(events.map(event => [event.id, event]));
    for (const c of cases) {
      const realizado = classifyTransaction({ offBudget: false, accountName: 'Conta Corrente A',
        counterparty: null, ...c.txn });
      assert.equal(byId.get(c.id)?.classe, c.expected, `${c.id}: classe do evento futuro`);
      assert.equal(realizado, c.expected, `${c.id}: classe do realizado`);
    }
    assert.equal(byId.get('f-aporte')?.classe, 'aporte');
  } finally {
    config.actualBudget.investmentCategoryName = previous;
    db.close();
  }
});

test('timeline: aporte futuro casa a categoria de aporte sem diferenciar maiúsculas', () => {
  // O nome configurado pode vir em outra caixa da que está no orçamento. O aporte
  // para conta fora do orçamento é transferência vinculada: se o ID da categoria
  // não casar, ele cai em Transferências em vez de Aportes.
  const db = makePendingDb();
  const previous = config.actualBudget.investmentCategoryName;
  try {
    config.actualBudget.investmentCategoryName = '📈 investimentos';
    txn(db, { id: 'f-aporte-caixa', amount: -30000, date: 20261010, category: 'c_invest',
      payee: 'p_to_credora' });
    const { events } = _fetchKnownCashTimeline(db, { todayInt: 20260916, endInclusiveInt: 20261031 });
    const evento = events.find(event => event.id === 'f-aporte-caixa');
    assert.equal(evento?.classe, 'aporte',
      'a caixa do nome configurado não pode mudar a natureza do aporte');
  } finally {
    config.actualBudget.investmentCategoryName = previous;
    db.close();
  }
});

test('fetchTodaySchedules: vencido no sábado e pago na segunda leva o vencimento original', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Condomínio', amount: -88132, next: 20260912, rule: monthlyRule('2026-06-12') });
    const [row] = fetchTodaySchedules(db, new Date(2026, 8, 14, 12));
    assert.deepEqual({ date: row.date, originalDueDate: row.originalDueDate },
      { date: '2026-09-14', originalDueDate: '2026-09-12' },
      'Pular compara com o next_date do Actual, não com a data de hoje');
  } finally { db.close(); }
});

test('fetchTodaySchedules: vencido hoje tem o vencimento original igual a hoje', () => {
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Boletos', amount: -100000, next: 20260916, payee: 'p_outro', category: 'c_casa' });
    const [row] = fetchTodaySchedules(db, TODAY);
    assert.equal(row.originalDueDate, '2026-09-16');
  } finally { db.close(); }
});

test('fetchOverdueSchedules: usa os pendentes já lidos em vez de montar a linha do tempo de novo', () => {
  const pending = [
    { id: 'a', name: 'Água', date: '2026-10-05', originalDueDate: '2026-10-02', amount: -500, overdue: true },
    { id: 'b', name: 'Luz', date: '2026-10-20', originalDueDate: '2026-10-20', amount: -900, overdue: false },
  ];
  const rows = fetchOverdueSchedules(undefined, new Date(2026, 9, 5, 10), pending);
  assert.deepEqual(rows.map(row => [row.id, row.dueDate]), [['a', '2026-10-02']]);
});

// ─── Salário vencido em dia não útil: dia efetivo do crédito ─────────────────
// `_placePastDue` desloca o evento para o dia útil seguinte sem `overdue`; o dia
// efetivo do salário sai da data original (25/12/2026 é feriado e sexta).

/** @param {Date} now */
function efetivoDoSalarioVencido(now) {
  const { fetchAccountCashEvents } = require('../actual/cash-events.js');
  const { nextSalarySchedule, computeDailyBudgetTracking } = require('../actual/budget.js');
  const { fetchAccountCash } = require('../actual/saldo-bancario.js');
  const facade = require.resolve('../actual/index.js');
  const previous = require.cache[facade];
  const db = makePendingDb();
  try {
    schedule(db, { id: 'Salário', amount: 900000, next: 20261225, rule: monthlyRule('2026-06-25'),
      payee: 'p_empregador', category: 'c_salario' });
    require.cache[facade] = /** @type {any} */ ({ id: facade, filename: facade, loaded: true, exports: {
      fetchAccountCashEvents: (/** @type {number} */ days) => fetchAccountCashEvents(days, db, now),
      nextSalarySchedule,
      fetchSalaryCategoryIds: () => new Set(['c_salario']),
    } });
    const position = { contas: [{ id: 'cef', name: 'Conta Corrente A', balance: 100000, tipo: 'caixa', limite: null }] };
    const cash = fetchAccountCash(position, now);
    const folga = computeDailyBudgetTracking({ cash, essentials: { amount: 0, categories: 0 } }, now);
    return { cash, folga };
  } finally {
    if (previous) require.cache[facade] = previous;
    else delete require.cache[facade];
    db.close();
  }
}

for (const [rotulo, now, deslocada] of /** @type {Array<[string, Date, string]>} */ ([
  ['sábado 26/12', new Date(2026, 11, 26, 12), '2026-12-28'],
  ['domingo 27/12', new Date(2026, 11, 27, 12), '2026-12-28'],
  ['segunda 28/12', new Date(2026, 11, 28, 12), '2026-12-28'],
])) {
  test(`salário de 25/12 não creditado, ${rotulo}: o dia efetivo é hoje, sem horizonte no passado`, () => {
    const { cash, folga } = efetivoDoSalarioVencido(now);
    const hoje = cash.asOf;
    assert.equal(cash.salary.date, deslocada, 'o evento fica no dia útil seguinte');
    assert.equal(cash.salary.originalDueDate, '2026-12-25');
    assert.equal(cash.salary.payday, hoje);
    assert.equal(folga.until, hoje, 'o dia exibido é hoje');
    assert.equal(folga.horizonEnd, dates.addDays(hoje, -1), 'salário hoje: a folga não reserva nada do dia');
    assert.ok(cash.events.some(event => event.date === cash.salary.date && event.id === cash.salary.id),
      'o crédito segue achável pela data deslocada');
  });
}

// ─── Agendamentos sem categoria: a timeline de 12 meses alimenta a pendência ──

const { fetchScheduleOccurrences } = require('../actual/cash-events.js');
const { fromUncategorizedSchedules } = require('../actual/pendencias.js');
const { oneYearAfter } = require('../lib/dates.js');

const semCategoria = db => fromUncategorizedSchedules(
  fetchScheduleOccurrences(oneYearAfter('2026-09-16'), db, NOW));

test('sem categoria: mês seguinte e 11 meses à frente entram; mensal uma vez; transferência não', () => {
  const db = makePendingDb();
  try {
    db.exec("INSERT INTO categories (id,name,cat_group,tombstone) VALUES ('c_apagada','Velha','g_casa',1)");
    const base = { category: '' };
    schedule(db, { ...base, id: 'Aluguel', amount: -150000, next: 20261005, rule: monthlyRule('2026-10-05') });
    schedule(db, { ...base, id: 'Anuidade', amount: -40000, next: 20270810 });
    schedule(db, { id: 'Apagada', amount: 30000, next: 20261020, category: 'c_apagada' });
    schedule(db, { ...base, id: 'Longe', amount: -100, next: 20271020 });
    schedule(db, { ...base, id: 'Aporte', amount: -50000, next: 20261010, payee: 'p_to_credora' });
    schedule(db, { ...base, id: 'Entre contas', amount: -50000, next: 20261010, payee: 'p_to_cartao' });
    schedule(db, { id: 'Condomínio', amount: -88000, next: 20261010 });
    const [item] = semCategoria(db);
    assert.equal(item.count, 3);
    assert.deepEqual(item.entries.map(entry => [entry.name, entry.amount, entry.date]), [
      ['Aluguel', -150000, '2026-10-05'], ['Apagada', 30000, '2026-10-20'], ['Anuidade', -40000, '2027-08-10'],
    ]);
  } finally { db.close(); }
});

test('sem categoria: transferência e aporte sem conta vinculada ficam fora', () => {
  const previous = config.actualBudget.investmentCategoryName;
  config.actualBudget.investmentCategoryName = '📈 Investimentos';
  const db = makePendingDb();
  try {
    db.exec("INSERT INTO categories (id,name,cat_group) VALUES ('c_entre','Entre contas','g_xfers')");
    for (const [id, amount, category] of /** @type {Array<[string, number, string]>} */ ([
      ['Aporte', -50000, 'c_invest'], ['Resgate', 50000, 'c_invest'],
      ['Envio', -30000, 'c_entre'], ['Retorno', 30000, 'c_entre'],
    ])) schedule(db, { id, amount, category, next: 20261010 });
    const found = fetchScheduleOccurrences(oneYearAfter('2026-09-16'), db, NOW);
    assert.deepEqual(found.map(event => [event.name, event.transfer]).sort(),
      [['Aporte', true], ['Envio', true], ['Resgate', true], ['Retorno', true]]);
    assert.deepEqual(fromUncategorizedSchedules(found), []);
  } finally {
    config.actualBudget.investmentCategoryName = previous;
    db.close();
  }
});

test('sem categoria: agendamento dividido leva só a parte sem categoria e fora de transferência', () => {
  const db = makePendingDb();
  try {
    db.exec(`CREATE TABLE payee_mapping (id TEXT, targetId TEXT);
      INSERT INTO payee_mapping VALUES ('p_to_credora', 'p_to_credora'), ('p_condominio', 'p_condominio');`);
    schedule(db, { id: 'Dividido', amount: -100000, next: 20261005 });
    db.prepare('UPDATE v_schedules SET _actions = ? WHERE id = ?').run(JSON.stringify([
      { op: 'set-split-amount', value: -70000, options: { splitIndex: 1, method: 'fixed-amount' } },
      { op: 'set', field: 'category', value: 'c_casa', options: { splitIndex: 1 } },
      { op: 'set-split-amount', value: -20000, options: { splitIndex: 2, method: 'fixed-amount' } },
      { op: 'set-split-amount', options: { splitIndex: 3, method: 'remainder' } },
      { op: 'set', field: 'payee', value: 'p_to_credora', options: { splitIndex: 3 } },
    ]), 'Dividido');
    const [item] = semCategoria(db);
    assert.deepEqual(item.entries.map(entry => [entry.name, entry.amount]), [['Dividido', -20000]]);
  } finally { db.close(); }
});
