'use strict';
require('./_setup');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const { readDebtService, BCB_REFERENCE } = require('../actual/comprometimento.js');
const { fetchCashMonth } = require('../actual/cash-month.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const config = require('../config/config.js');

const NOW = new Date('2026-09-14T12:00:00');
const MONTHLY = JSON.stringify({ start: '2026-01-25', frequency: 'monthly', interval: 1, patterns: [], skipWeekend: false });
const YEARLY = JSON.stringify({ start: '2026-12-19', frequency: 'yearly', interval: 1, patterns: [], skipWeekend: false });
/** @param {string} start @param {object} [extra] */
const monthlyFrom = (start, extra = {}) => JSON.stringify({
  start, frequency: 'monthly', interval: 1, patterns: [], skipWeekend: false, ...extra,
});
/** @param {import('better-sqlite3').Database} db */
function insertSchedule(db, id, name, amount, rule, nextDate, completed = 0) {
  db.prepare(`INSERT INTO v_schedules (id, name, completed, _amount, _actions, _date, _account, next_date)
    VALUES (?,?,?,?,?,?,?,?)`).run(id, name, completed, amount, setCategory('c-prest'), rule, 'cef', nextDate);
}
/** @param {import('better-sqlite3').Database} db */
function insertPayment(db, id, date, amount, schedule) {
  db.prepare(`INSERT INTO transactions (id, date, amount, acct, category, schedule)
    VALUES (?,?,?,?,?,?)`).run(id, date, amount, 'cef', 'c-prest', schedule);
}
const setCategory = id => JSON.stringify([{ op: 'set', field: 'category', value: id, type: 'id' }]);

/** Pagamento de juros de conta como o bank sync grava (formato real, achatado). */
const interestPayload = JSON.stringify({ category: 'Interests charged', description: 'COBRANCA DE JUROS', type: 'DEBIT' });

/**
 * Orçamento mínimo com as formas que a regra cobre:
 * - Renegociação Cartão: agendamento em 💳 Dívidas com pagamento LIGADO;
 * - Financiamento: categoria de outro grupo (🏠 Moradia) marcada à parte, agendamento
 *   de R$ 1.200 com pagamento ligado de R$ 1.500,00 (o valor do agendamento é velho);
 * - Pessoa Exemplo: agendamento em 💳 Dívidas SEM pagamento ligado (começou hoje);
 * - Empréstimo A: split sem categoria, Capital como transferência para conta de empréstimo;
 * - juros de cheque especial no mês fechado, sem agendamento;
 * - ruído: amortização extraordinária solta, agendamento anual, agendamento fora do perímetro.
 */
function fixture(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, offbudget INTEGER DEFAULT 0, tombstone INTEGER DEFAULT 0);
    CREATE TABLE payees (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE category_groups (id TEXT PRIMARY KEY, name TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT, cat_group TEXT, tombstone INTEGER DEFAULT 0);
    CREATE TABLE transactions (id TEXT PRIMARY KEY, date INTEGER, amount INTEGER, acct TEXT, category TEXT,
      description TEXT, notes TEXT, imported_description TEXT, tombstone INTEGER DEFAULT 0,
      isParent INTEGER DEFAULT 0, isChild INTEGER DEFAULT 0, parent_id TEXT, transferred_id TEXT,
      schedule TEXT, raw_synced_data TEXT);
    CREATE TABLE v_schedules (id TEXT PRIMARY KEY, name TEXT, tombstone INTEGER DEFAULT 0, completed INTEGER DEFAULT 0,
      _amount INTEGER, _actions TEXT, _date TEXT, _account TEXT, next_date INTEGER,
      posts_transaction INTEGER DEFAULT 0, _conditions TEXT);
    INSERT INTO accounts VALUES ('cef','Conta Corrente A',0,0), ('mp','Conta Digital',0,0), ('loan-mp','Empréstimo A',1,0),
      ('credora','Empréstimo B',1,0);
    INSERT INTO category_groups VALUES ('g-div','💳 Dívidas',0), ('g-casa','🏠 Moradia',0), ('g-compras','🛍️ Compras',0);
    INSERT INTO categories VALUES ('c-prest','📅 Prestações','g-div',0), ('c-pessoal','🤝 Dívida Pessoal','g-div',0),
      ('c-cheque','📉 Cheque Especial','g-div',0), ('c-fin','🏦 Financiamento','g-casa',0),
      ('c-aluguel','🏠 Aluguel','g-casa',0), ('c-presente','🎁 Presentes','g-compras',0);
  `);
  const sched = db.prepare('INSERT INTO v_schedules (id, name, _amount, _actions, _date, _account, next_date) VALUES (?,?,?,?,?,?,?)');
  sched.run('s-reneg', 'Renegociação Cartão', -600000, setCategory('c-prest'), MONTHLY, 'cef', 20260925);
  sched.run('s-fin', 'Financiamento Habitacional', -120000, setCategory('c-fin'), MONTHLY, 'cef', 20261001);
  sched.run('s-pessoa', 'Fatura Parcelada Pessoa Exemplo', -250000, setCategory('c-pessoal'), MONTHLY, 'cef', 20260914);
  sched.run('s-mp', 'Empréstimo A — parcela', -200000, '[]', MONTHLY, 'mp', 20260928);
  sched.run('s-aluguel', 'Aluguel', -150000, setCategory('c-aluguel'), MONTHLY, 'cef', 20260910);
  sched.run('s-anual', 'Anuidade renegociada', -100000, setCategory('c-prest'), YEARLY, 'cef', 20261219);

  const tx = db.prepare(`INSERT INTO transactions (id, date, amount, acct, category, isParent, isChild, parent_id,
    transferred_id, schedule, raw_synced_data) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  // Renegociação: três meses ligados, sempre 6.000,00.
  tx.run('r-jun', 20260625, -600000, 'cef', 'c-prest', 0, 0, null, null, 's-reneg', null);
  tx.run('r-jul', 20260727, -600000, 'cef', 'c-prest', 0, 0, null, null, 's-reneg', null);
  tx.run('r-ago', 20260825, -600000, 'cef', 'c-prest', 0, 0, null, null, 's-reneg', null);
  // Financiamento: vale o último pago (01/09), não o agendamento de R$ 1.200.
  tx.run('f-ago', 20260803, -152000, 'cef', 'c-fin', 0, 0, null, null, 's-fin', null);
  tx.run('f-set', 20260901, -150000, 'cef', 'c-fin', 0, 0, null, null, 's-fin', null);
  // Empréstimo A: split de 28/08 — Capital transferido para a conta de empréstimo + Juros.
  tx.run('mp-pai', 20260828, -200000, 'mp', null, 1, 0, null, null, null, null);
  tx.run('mp-cap', 20260828, -90000, 'mp', null, 0, 1, 'mp-pai', 'mp-cap-dst', null, null);
  tx.run('mp-cap-dst', 20260828, 90000, 'loan-mp', null, 0, 0, null, 'mp-cap', null, null);
  tx.run('mp-juros', 20260828, -110000, 'mp', 'c-pessoal', 0, 1, 'mp-pai', null, null, null);
  // Split antigo do mesmo empréstimo (fora dos 62 dias): não pode ganhar do de agosto.
  tx.run('mp-pai-old', 20260601, -999999, 'mp', null, 1, 0, null, null, null, null);
  tx.run('mp-cap-old', 20260601, -500000, 'mp', null, 0, 1, 'mp-pai-old', 'mp-cap-old-dst', null, null);
  tx.run('mp-cap-old-dst', 20260601, 500000, 'loan-mp', null, 0, 0, null, 'mp-cap-old', null, null);
  // Juros de cheque especial: agosto (mês fechado) conta; setembro (corrente) não.
  tx.run('j-ago', 20260803, -80000, 'cef', 'c-cheque', 0, 0, null, null, null, interestPayload);
  tx.run('j-set', 20260901, -130000, 'cef', 'c-cheque', 0, 0, null, null, null, interestPayload);
  // Ruído: amortização extraordinária solta na conta off-budget, sem agendamento.
  tx.run('credora-extra', 20260701, 300000, 'credora', null, 0, 0, null, null, null, null);
  return db;
}

const AB = {
  contas: [
    { id: 'loan-mp', rotulo: 'Empréstimo A', papel: 'emprestimo' },
    { id: 'credora', rotulo: 'Empréstimo B', papel: 'emprestimo' },
  ],
  debtCategories: [{ id: 'g-div', rotulo: '💳 Dívidas', tipo: 'grupo' }, { id: 'c-fin', rotulo: '🏦 Financiamento', tipo: 'categoria' }],
};
/** Receita recebida nos três meses fechados. */
const INCOME = { '2026-06': 900000, '2026-07': 500000, '2026-08': 480000 };
const incomeOf = month => INCOME[month] ?? 0;

function fixtureCaixa(t) {
  const db = fixture(t);
  const contas = config.actualBudget.contas;
  config.actualBudget.contas = AB.contas;
  t.after(() => { config.actualBudget.contas = contas; });
  db.exec(`
    DELETE FROM transactions;
    DELETE FROM v_schedules;
    ALTER TABLE accounts ADD COLUMN closed INTEGER DEFAULT 0;
    ALTER TABLE category_groups ADD COLUMN is_income INTEGER DEFAULT 0;
    ALTER TABLE category_groups ADD COLUMN hidden INTEGER DEFAULT 0;
    ALTER TABLE categories ADD COLUMN hidden INTEGER DEFAULT 0;
    CREATE TABLE category_mapping (id TEXT, transferId TEXT);
    INSERT INTO category_groups (id, name, is_income) VALUES ('g-inc', 'Receitas', 1);
    INSERT INTO categories (id, name, cat_group) VALUES ('c-inc', 'Salário', 'g-inc');
    INSERT INTO transactions (id, date, amount, acct, category) VALUES
      ('salario', 20260901, 1000000, 'cef', 'c-inc'),
      ('despesas', 20260902, -600000, 'cef', 'c-aluguel');
  `);
  return db;
}

async function verificarFluxoLivre(db, expected, payroll = payslipDoc('2026-09', [])) {
  const month = '2026-09';
  const caixa = fetchCashMonth(month, NOW, db);
  const divida = readDebtService(db, { now: NOW, ab: AB, incomeOf, payslipDoc: payroll, reconcileCash: true });
  assert.equal(caixa.receita, 1000000);
  assert.equal(caixa.despesa, expected.despesa);
  assert.equal(divida.debtInCashExpense, expected.incluido);
  assert.equal(divida.debtOutsideCashExpense, expected.fora);
  if (expected.comprometimento !== undefined) assert.equal(divida.debtMonthly, expected.comprometimento);
  if (expected.ratio !== undefined) assert.equal(divida.ratio, expected.ratio);
  const r = await runTool({
    today: () => '2026-09-14',
    plano: async () => ({ income: { receivedRaw: 1000000 } }),
    cashMonth: async () => caixa,
    debtService: async () => divida,
  }, 'indicadores_financeiros', { de: month, ate: month });
  assert.equal(r.rows[0].indicadores.fluxoLivreDeCaixa.valor, expected.valor ?? 3000);
}

function transferirParcelasParaEmprestimoOnBudget(db) {
  db.exec(`
    UPDATE accounts SET offbudget = 0 WHERE id = 'loan-mp';
    INSERT INTO transactions (id, date, amount, acct, transferred_id)
      SELECT 'entrada-' || id, date, -amount, 'loan-mp', id FROM transactions WHERE schedule = 's-parcela';
    UPDATE transactions SET transferred_id = 'entrada-' || id WHERE schedule = 's-parcela';
  `);
}

test('fluxo livre conta uma vez a parcela categorizada transferida para empréstimo off-budget', async t => {
  const db = fixtureCaixa(t);
  insertSchedule(db, 's-parcela', 'Parcela', -100000, MONTHLY, 20261010);
  insertPayment(db, 'parcela', 20260910, -100000, 's-parcela');
  db.exec(`
    UPDATE transactions SET transferred_id = 'entrada' WHERE id = 'parcela';
    INSERT INTO transactions (id, date, amount, acct, transferred_id)
      VALUES ('entrada', 20260910, 100000, 'loan-mp', 'parcela');
  `);
  await verificarFluxoLivre(db, { despesa: 700000, incluido: 100000, fora: 0 });
});

test('parcela paga em 25/08 afeta o caixa de agosto, sem antecipar a de 25/09', async t => {
  const db = fixtureCaixa(t);
  insertSchedule(db, 's-parcela', 'Parcela', -100000, MONTHLY, 20260925);
  insertPayment(db, 'parcela-ago', 20260825, -100000, 's-parcela');
  transferirParcelasParaEmprestimoOnBudget(db);
  const agosto = readDebtService(db, { now: new Date(2026, 7, 31), ab: AB, incomeOf, reconcileCash: true });
  assert.equal(agosto.debtOutsideCashExpense, 100000);
  await verificarFluxoLivre(db, { despesa: 600000, incluido: 0, fora: 0, valor: 4000, comprometimento: 100000 });
});

test('fluxo livre soma todos os pagamentos do mês até hoje e exclui agendamento sem lançamento', async t => {
  const db = fixtureCaixa(t);
  insertSchedule(db, 's-parcela', 'Parcela', -60000, MONTHLY, 20260925);
  insertSchedule(db, 's-aberto', 'Sem pagamento', -20000, MONTHLY, 20260925);
  insertPayment(db, 'atrasada', 20260903, -40000, 's-parcela');
  insertPayment(db, 'corrente', 20260910, -60000, 's-parcela');
  insertPayment(db, 'futura', 20260925, -60000, 's-parcela');
  transferirParcelasParaEmprestimoOnBudget(db);
  await verificarFluxoLivre(db, { despesa: 600000, incluido: 0, fora: 100000, comprometimento: 80000 });
});

test('fluxo livre deduz o principal transferido on-budget e mantém os juros na despesa', async t => {
  const db = fixtureCaixa(t);
  db.exec(`
    UPDATE accounts SET offbudget = 0 WHERE id = 'loan-mp';
    INSERT INTO transactions (id, date, amount, acct, category, isParent, isChild, parent_id, transferred_id) VALUES
      ('parcela', 20260910, -100000, 'cef', NULL, 1, 0, NULL, NULL),
      ('capital', 20260910, -80000, 'cef', 'c-prest', 0, 1, 'parcela', 'entrada'),
      ('entrada', 20260910, 80000, 'loan-mp', NULL, 0, 0, NULL, 'capital'),
      ('juros', 20260910, -20000, 'cef', 'c-prest', 0, 1, 'parcela', NULL);
  `);
  await verificarFluxoLivre(db, { despesa: 620000, incluido: 20000, fora: 80000 });
});

for (const { name, offbudget, closed } of [
  { name: 'Conta fora do orçamento', offbudget: 1, closed: 0 },
  { name: 'Conta (USD)', offbudget: 0, closed: 0 },
  { name: 'Conta encerrada', offbudget: 0, closed: 1 },
]) {
  test(`parcelas pagas em ${name} entram no comprometimento sem reduzir o fluxo livre`, async t => {
    const db = fixtureCaixa(t);
    db.prepare('INSERT INTO accounts (id, name, offbudget, closed) VALUES (?, ?, ?, ?)')
      .run('origem', name, offbudget, closed);
    insertSchedule(db, 's-parcela', 'Parcela', -100000, MONTHLY, 20261010);
    insertPayment(db, 'parcela', 20260910, -100000, 's-parcela');
    transferirParcelasParaEmprestimoOnBudget(db);
    db.exec(`
      UPDATE transactions SET acct = 'origem' WHERE id = 'parcela';
      INSERT INTO transactions (id, date, amount, acct, isParent, isChild, parent_id, transferred_id) VALUES
        ('split', 20260910, -150000, 'origem', 1, 0, NULL, NULL),
        ('capital', 20260910, -150000, 'origem', 0, 1, 'split', 'entrada-split'),
        ('entrada-split', 20260910, 150000, 'loan-mp', 0, 0, NULL, 'capital');
    `);
    await verificarFluxoLivre(db, {
      despesa: 600000, incluido: 0, fora: 0, valor: 4000, comprometimento: 250000, ratio: 0.5,
    });
  });
}

test('consignado em folha permanece no comprometimento e já está descontado da receita de caixa', async t => {
  await verificarFluxoLivre(fixtureCaixa(t), {
    despesa: 600000, incluido: 0, fora: 0, valor: 4000, comprometimento: 100000, ratio: 100000 / 600000,
  },
    payslipDoc('2026-09', [consignadoRubrica('credora', 100000)]));
});

test('fluxo livre usa juros avulsos do mês; comprometimento usa os do mês anterior', async t => {
  const db = fixtureCaixa(t);
  const juros = db.prepare(`
    INSERT INTO transactions (id, date, amount, acct, category, raw_synced_data)
    VALUES (?, ?, ?, 'cef', 'c-cheque', ?)`);
  juros.run('anterior', 20260810, -80000, interestPayload);
  juros.run('corrente', 20260910, -100000, interestPayload);
  await verificarFluxoLivre(db, { despesa: 700000, incluido: 100000, fora: 0, comprometimento: 80000 });
});

test('soma parcelas e juros de hoje sobre a mediana da receita dos 3 meses fechados', t => {
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf });
  const byLabel = Object.fromEntries(r.items.map(i => [i.label, i]));
  assert.deepEqual(byLabel['Renegociação Cartão'], { label: 'Renegociação Cartão', amount: 600000, source: 'pagamento' });
  assert.deepEqual(byLabel['Financiamento Habitacional'], { label: 'Financiamento Habitacional', amount: 150000, source: 'pagamento' });
  assert.deepEqual(byLabel['Fatura Parcelada Pessoa Exemplo'], { label: 'Fatura Parcelada Pessoa Exemplo', amount: 250000, source: 'agendamento' });
  assert.deepEqual(byLabel['Empréstimo A'], { label: 'Empréstimo A', amount: 200000, source: 'split' });
  assert.deepEqual(byLabel['Juros de conta'], { label: 'Juros de conta', amount: 80000, source: 'juros' });
  assert.equal(r.items.length, 5, 'aluguel, anual, extraordinária e juros do mês corrente ficam fora');
  assert.equal(r.debtMonthly, 600000 + 150000 + 250000 + 200000 + 80000);
  assert.deepEqual(r.incomeMonths.map(m => m.month), ['2026-06', '2026-07', '2026-08']);
  assert.equal(r.incomeMonthly, 500000, 'mediana, não média: junho destoa');
  assert.equal(r.ratio, r.debtMonthly / 500000);
  assert.deepEqual(r.reference, BCB_REFERENCE);
  assert.equal(r.month, '2026-09', 'mês do compromisso: corrente');
  assert.equal(r.interestMonth, '2026-08', 'juros usados: último mês fechado');
});

test('sem dívida encerrando no mês, a razão recorrente é a razão atual', t => {
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf });
  assert.equal(r.ratioRecorrente, r.ratio);
  assert.equal(r.items.some(i => i.ultimaParcela), false);
});

test('dívida encerrando no mês sai da razão recorrente e é marcada como última parcela', t => {
  const db = fixture(t);
  insertSchedule(db, 's-last-sep', 'Última parcela em setembro', -300000,
    monthlyFrom('2026-01-10', { endMode: 'on_date', endDate: '2026-09-10' }), 20261010);
  insertPayment(db, 'p-last-sep', 20260910, -300000, 's-last-sep');
  const r = readDebtService(db, { now: NOW, ab: AB, incomeOf });
  assert.deepEqual(r.items.find(i => i.label === 'Última parcela em setembro'),
    { label: 'Última parcela em setembro', amount: 300000, source: 'pagamento', ultimaParcela: true });
  assert.equal(r.ratio, r.debtMonthly / r.incomeMonthly);
  assert.equal(r.ratioRecorrente, (r.debtMonthly - 300000) / r.incomeMonthly,
    'a parcela que encerra o contrato não é compromisso recorrente');
});

test('razão recorrente fica null sem renda, como a razão atual', t => {
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf: () => 0 });
  assert.equal(r.ratio, null);
  assert.equal(r.ratioRecorrente, null);
});

test('agendamento de dívida que não é mensal é declarado fora, não somado', t => {
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf });
  assert.deepEqual(r.notMonthly, ['Anuidade renegociada']);
});

test('agendamento concluído some do indicador', t => {
  const db = fixture(t);
  db.prepare("UPDATE v_schedules SET completed = 1 WHERE id = 's-reneg'").run();
  const r = readDebtService(db, { now: NOW, ab: AB, incomeOf });
  assert.equal(r.items.some(i => i.label === 'Renegociação Cartão'), false);
});

test('recorrência encerrada em mês anterior não soma, mesmo com pagamento recente fora do mês corrente', t => {
  const db = fixture(t);
  insertSchedule(db, 's-ended-ago', 'Parcela encerrada em agosto', -300000,
    monthlyFrom('2026-01-10', { endMode: 'on_date', endDate: '2026-08-10' }), 20260910);
  insertPayment(db, 'p-ended-ago', 20260810, -300000, 's-ended-ago');
  const r = readDebtService(db, { now: NOW, ab: AB, incomeOf });
  assert.equal(r.items.some(i => i.label === 'Parcela encerrada em agosto'), false,
    'o pagamento de 10/08 está dentro dos 62 dias, mas a recorrência terminou em agosto');
});

test('última parcela no mês corrente soma durante todo o mês e some no mês seguinte', t => {
  const db = fixture(t);
  insertSchedule(db, 's-last-sep', 'Última parcela em setembro', -300000,
    monthlyFrom('2026-01-10', { endMode: 'on_date', endDate: '2026-09-10' }), 20261010);
  insertPayment(db, 'p-last-sep', 20260910, -300000, 's-last-sep');
  const during = readDebtService(db, { now: new Date('2026-09-30T12:00:00'), ab: AB, incomeOf });
  assert.equal(during.items.find(i => i.label === 'Última parcela em setembro')?.amount, 300000,
    'o encerramento no dia 10 não apaga o esforço do restante do mês');
  const after = readDebtService(db, { now: new Date('2026-10-01T12:00:00'), ab: AB, incomeOf });
  assert.equal(after.items.some(i => i.label === 'Última parcela em setembro'), false);
});

test('agendamento que termina no mês seguinte não é última parcela deste mês', t => {
  const db = fixture(t);
  insertSchedule(db, 's-end-oct', 'Parcela até outubro', -140000,
    monthlyFrom('2026-01-10', { endMode: 'on_date', endDate: '2026-10-10' }), 20261010);
  const r = readDebtService(db, { now: NOW, ab: AB, incomeOf });
  assert.deepEqual(r.items.find(i => i.label === 'Parcela até outubro'),
    { label: 'Parcela até outubro', amount: 140000, source: 'agendamento' });
  assert.equal(r.ratioRecorrente, r.ratio);
});

test('agendamento concluído com pagamento ligado no mês corrente ainda soma', t => {
  const db = fixture(t);
  insertSchedule(db, 's-paid-sep', 'Parcela quitada em setembro', -320000,
    monthlyFrom('2026-01-10', { endMode: 'on_date', endDate: '2026-09-10' }), 20261010, 1);
  insertPayment(db, 'p-paid-sep', 20260910, -320000, 's-paid-sep');
  const r = readDebtService(db, { now: NOW, ab: AB, incomeOf });
  assert.deepEqual(r.items.find(i => i.label === 'Parcela quitada em setembro'),
    { label: 'Parcela quitada em setembro', amount: 320000, source: 'pagamento', ultimaParcela: true });
});

test('regra never com endDate residual antigo continua válida', t => {
  const db = fixture(t);
  insertSchedule(db, 's-never', 'Parcela sem término', -110000,
    monthlyFrom('2026-01-10', { endMode: 'never', endDate: '2020-01-01' }), 20261010);
  const r = readDebtService(db, { now: NOW, ab: AB, incomeOf });
  assert.equal(r.items.find(i => i.label === 'Parcela sem término')?.amount, 110000);
});

test('after_n_occurrences encerrado não volta pelo split do mesmo agendamento', t => {
  const db = fixture(t);
  db.prepare("UPDATE v_schedules SET _actions = ?, _date = ? WHERE id = 's-mp'")
    .run(setCategory('c-prest'),
      monthlyFrom('2026-05-28', { endMode: 'after_n_occurrences', endOccurrences: 3 }));
  db.prepare("UPDATE transactions SET schedule = 's-mp' WHERE id = 'mp-pai'").run();
  const r = readDebtService(db, { now: NOW, ab: AB, incomeOf });
  assert.equal(r.items.some(i => i.source === 'split' || /Empréstimo A/.test(i.label)), false,
    'o split de 28/08 não reativa uma regra cuja terceira ocorrência venceu em 28/07');
});

test('after_n_occurrences com fim no próprio mês entra agora e não no mês seguinte', t => {
  const db = fixture(t);
  insertSchedule(db, 's-three-months', 'Parcela encerrando em setembro', -120000,
    monthlyFrom('2026-07-10', { endMode: 'after_n_occurrences', endOccurrences: 3 }), 20261010);
  const now = readDebtService(db, { now: NOW, ab: AB, incomeOf });
  assert.equal(now.items.find(i => i.label === 'Parcela encerrando em setembro')?.amount, 120000);
  const after = readDebtService(db, { now: new Date('2026-10-01T12:00:00'), ab: AB, incomeOf });
  assert.equal(after.items.some(i => i.label === 'Parcela encerrando em setembro'), false);
});

test('agendamento que só começa no mês seguinte fica fora agora e entra no mês seguinte', t => {
  const db = fixture(t);
  insertSchedule(db, 's-future', 'Parcela que começa em outubro', -130000,
    monthlyFrom('2026-10-05'), 20261005);
  const now = readDebtService(db, { now: NOW, ab: AB, incomeOf });
  assert.equal(now.items.some(i => i.label === 'Parcela que começa em outubro'), false);
  const next = readDebtService(db, { now: new Date('2026-10-02T12:00:00'), ab: AB, incomeOf });
  assert.equal(next.items.find(i => i.label === 'Parcela que começa em outubro')?.amount, 130000);
});

test('pagamento da ocorrência atual já avançou next_date para o mês seguinte, mas a parcela do mês fica', t => {
  const db = fixture(t);
  db.prepare("UPDATE v_schedules SET next_date = 20261025 WHERE id = 's-reneg'").run();
  insertPayment(db, 'r-set', 20260910, -610000, 's-reneg');
  const r = readDebtService(db, { now: NOW, ab: AB, incomeOf });
  assert.deepEqual(r.items.find(i => i.label === 'Renegociação Cartão'),
    { label: 'Renegociação Cartão', amount: 610000, source: 'pagamento' });
});

test('parcela atrasada paga no mês corrente sustenta o mês, sem reativar a recorrência depois', t => {
  const db = fixture(t);
  insertSchedule(db, 's-late', 'Parcela atrasada', -300000,
    monthlyFrom('2026-01-10', { endMode: 'on_date', endDate: '2026-08-10' }), 20261010);
  insertPayment(db, 'p-late', 20260905, -300000, 's-late');
  const now = readDebtService(db, { now: NOW, ab: AB, incomeOf });
  assert.deepEqual(now.items.find(i => i.label === 'Parcela atrasada'),
    { label: 'Parcela atrasada', amount: 300000, source: 'pagamento', ultimaParcela: true },
    'sem ocorrência futura, a parcela atrasada é a última e não volta ao recorrente');
  const after = readDebtService(db, { now: new Date('2026-10-01T12:00:00'), ab: AB, incomeOf });
  assert.equal(after.items.some(i => i.label === 'Parcela atrasada'), false);
});

test('pagamento ligado mais velho que 62 dias não vale; cai no valor do agendamento', t => {
  const db = fixture(t);
  db.prepare("DELETE FROM transactions WHERE id IN ('f-ago', 'f-set')").run();
  db.prepare("INSERT INTO transactions (id, date, amount, acct, category, schedule) VALUES ('f-velho', 20260601, -240000, 'cef', 'c-fin', 's-fin')").run();
  const r = readDebtService(db, { now: NOW, ab: AB, incomeOf });
  const fin = r.items.find(i => i.label === 'Financiamento Habitacional');
  assert.deepEqual(fin, { label: 'Financiamento Habitacional', amount: 120000, source: 'agendamento' });
});

test('split de empréstimo ligado a agendamento de dívida não conta duas vezes', t => {
  const db = fixture(t);
  db.prepare("UPDATE v_schedules SET _actions = ? WHERE id = 's-mp'").run(setCategory('c-pessoal'));
  db.prepare("UPDATE transactions SET schedule = 's-mp' WHERE id = 'mp-pai'").run();
  const r = readDebtService(db, { now: NOW, ab: AB, incomeOf });
  const mp = r.items.filter(i => /Empréstimo A/.test(i.label));
  assert.deepEqual(mp, [{ label: 'Empréstimo A — parcela', amount: 200000, source: 'pagamento' }]);
});

test('sem categoria de dívida configurada, não há indicador', t => {
  assert.equal(readDebtService(fixture(t), { now: NOW, ab: { ...AB, debtCategories: [] }, incomeOf }), null);
});

test('sem receita nos meses fechados, a razão é null — nunca 0% nem infinito', t => {
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf: () => 0 });
  assert.equal(r.ratio, null);
  assert.ok(r.debtMonthly > 0);
});

test('categoria de dívida apagada do orçamento não derruba o indicador', t => {
  const ab = { ...AB, debtCategories: [...AB.debtCategories, { id: 'sumiu', rotulo: 'Velha', tipo: 'categoria' }] };
  const r = readDebtService(fixture(t), { now: NOW, ab, incomeOf });
  assert.ok(r.ratio > 0);
});

// D3 (16/09/2026): a CREDORA entra. É consignado — o salário chega LÍQUIDO da
// prestação — então a prestação soma na dívida E volta para a receita; só no
// numerador, a razão compararia a parcela com uma renda já descontada dela.
const fs = require('node:fs');
const path = require('node:path');
const CREDORA_DOC = () => JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures', 'contratos', 'credora-exemplo.json'), 'utf8'));

test('consignado pelo extrato: prestação paga entra na dívida e volta para a receita', t => {
  const contractsDoc = { schemaVersion: 1, contas: { credora: CREDORA_DOC() } };
  const base = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf });
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf, contractsDoc });
  assert.deepEqual(r.items.find(i => i.source === 'folha'),
    { label: 'Empréstimo B', amount: 2600000, source: 'folha' });
  assert.equal(r.debtMonthly, base.debtMonthly + 2600000);
  assert.equal(r.payrollAddBack, 2600000);
  assert.equal(r.incomeMonthly, 500000 + 2600000);
  assert.equal(r.ratio, r.debtMonthly / (500000 + 2600000));
  assert.equal(r.ratioRecorrente, r.ratio,
    'a prestação registrada deixou saldo devedor; a dívida continua recorrente');
  assert.equal(base.payrollAddBack, 0);
});

test('consignado: saldo zerado na prestação do mês é última parcela e sai do recorrente', t => {
  const doc = CREDORA_DOC();
  doc.prestacoes.at(-1).saldoApos = 0;
  const base = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf });
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf,
    contractsDoc: { schemaVersion: 1, contas: { credora: doc } } });
  assert.deepEqual(r.items.find(i => i.source === 'folha'),
    { label: 'Empréstimo B', amount: 2600000, source: 'folha', ultimaParcela: true });
  assert.equal(r.ratioRecorrente, base.debtMonthly / (500000 + 2600000),
    'dívida quitada no mês não é compromisso recorrente');
});

test('contrato com prestação futura não é marcado como última parcela', t => {
  const doc = CREDORA_DOC();
  doc.prestacoes.push({ ...doc.prestacoes.at(-1), vencimento: '2026-10-25' });
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf,
    contractsDoc: { schemaVersion: 1, contas: { credora: doc } } });
  const item = r.items.find(i => i.source === 'folha');
  assert.ok(item);
  assert.equal(item.ultimaParcela, undefined);
  assert.equal(r.ratioRecorrente, r.ratio);
});

test('contrato com quitação registrada em mês futuro não é marcado no mês corrente', t => {
  const doc = CREDORA_DOC();
  doc.prestacoes.push({ ...doc.prestacoes.at(-1), vencimento: '2026-10-25', saldoApos: 0 });
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf,
    contractsDoc: { schemaVersion: 1, contas: { credora: doc } } });
  const item = r.items.find(i => i.source === 'folha');
  assert.ok(item);
  assert.equal(item.ultimaParcela, undefined);
  assert.equal(r.ratioRecorrente, r.ratio);
});

test('split: saldo zerado na prestação do mês é última parcela e sai do recorrente', t => {
  const doc = CREDORA_DOC();
  doc.contrato.desconto = 'conta';
  doc.prestacoes.at(-1).saldoApos = 0;
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf,
    contractsDoc: { schemaVersion: 1, contas: { 'loan-mp': doc } } });
  assert.deepEqual(r.items.find(i => i.source === 'split'),
    { label: 'Empréstimo A', amount: 200000, source: 'split', ultimaParcela: true });
  assert.equal(r.ratioRecorrente, (r.debtMonthly - 200000) / r.incomeMonthly);
});

test('split: prestação registrada com saldo em aberto não encerra a dívida', t => {
  const doc = CREDORA_DOC();
  doc.contrato.desconto = 'conta';
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf,
    contractsDoc: { schemaVersion: 1, contas: { 'loan-mp': doc } } });
  assert.deepEqual(r.items.find(i => i.source === 'split'),
    { label: 'Empréstimo A', amount: 200000, source: 'split' });
  assert.equal(r.ratioRecorrente, r.ratio);
});

test('consignado: prestação paga há mais de 62 dias, débito em conta ou conta que não é de dívida não entram', t => {
  const velho = CREDORA_DOC();
  velho.prestacoes[0].pagamento = '2026-07-01';
  const conta = CREDORA_DOC();
  conta.contrato.desconto = 'conta';
  for (const doc of [{ credora: velho }, { credora: conta }, { 'loan-mp-nao': CREDORA_DOC() }]) {
    const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf, contractsDoc: { schemaVersion: 1, contas: doc } });
    assert.equal(r.payrollAddBack, 0);
    assert.equal(r.items.some(i => i.source === 'folha'), false);
  }
});

test('consignado: a prestação é a do contrato ATUAL, mesmo com anterior pago depois', t => {
  // Contrato encerrado na renovação cuja última prestação ainda caiu na folha depois da
  // do contrato novo: a parcela de hoje continua sendo a do contrato atual.
  const anterior = JSON.parse(fs.readFileSync(
    path.join(__dirname, 'fixtures', 'contratos', 'credora-anterior-exemplo.json'), 'utf8'));
  anterior.prestacoes.at(-1).pagamento = '2026-09-01';
  const credora = { ...CREDORA_DOC(), anteriores: [anterior] };
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf,
    contractsDoc: { schemaVersion: 1, contas: { credora } } });
  assert.deepEqual(r.items.find(i => i.source === 'folha'),
    { label: 'Empréstimo B', amount: 2600000, source: 'folha' });
});

test('consignado sem receita nos meses fechados: razão continua null', t => {
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf: () => 0,
    contractsDoc: { schemaVersion: 1, contas: { credora: CREDORA_DOC() } } });
  assert.equal(r.ratio, null);
});

// Regra E com holerite: a prestação do mês vem do holerite da competência (fonte "holerite");
// sem holerite (ou sem rubrica consignado vinculada à conta), vale o contrato + extrato.
const payslipDoc = (/** @type {string} */ month, /** @type {any[]} */ rubricas) => /** @type {any} */ ({
  schemaVersion: 2, naturezas: {},
  holerites: { [`${month}:mensal`]: { competencia: month, tipo: 'mensal', rubricas } },
});
const consignadoRubrica = (conta, valor) => ({
  codigo: '4001', descricao: 'EMPRESTIMO CONSIGNADO', referencia: null, tipo: 'desconto', valor,
  natureza: 'consignado', saldoDevedor: null, conta,
});

test('consignado pelo holerite: a prestação do mês vem do holerite, não do extrato', t => {
  const contractsDoc = { schemaVersion: 1, contas: { credora: CREDORA_DOC() } };
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf, contractsDoc,
    payslipDoc: payslipDoc('2026-09', [consignadoRubrica('credora', 123450)]) });
  assert.deepEqual(r.items.filter(i => i.source === 'holerite'),
    [{ label: 'Empréstimo B', amount: 123450, source: 'holerite' }]);
  assert.equal(r.items.some(i => i.source === 'folha'), false);
  assert.equal(r.payrollAddBack, 123450);
});

test('consignado pelo holerite: saldo zerado no contrato marca a última parcela', t => {
  const doc = CREDORA_DOC();
  doc.prestacoes.at(-1).saldoApos = 0;
  const contractsDoc = { schemaVersion: 1, contas: { credora: doc } };
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf, contractsDoc,
    payslipDoc: payslipDoc('2026-09', [consignadoRubrica('credora', 123450)]) });
  assert.deepEqual(r.items.filter(i => i.source === 'holerite'),
    [{ label: 'Empréstimo B', amount: 123450, source: 'holerite', ultimaParcela: true }]);
  assert.equal(r.payrollAddBack, 123450);
});

test('consignado em holerites de dois tipos da mesma competência conta uma vez: vale o mensal', t => {
  const contractsDoc = { schemaVersion: 1, contas: { credora: CREDORA_DOC() } };
  const doc = payslipDoc('2026-09', [consignadoRubrica('credora', 123450)]);
  doc.holerites['2026-09:ferias'] = { competencia: '2026-09', tipo: 'ferias', rubricas: [consignadoRubrica('credora', 99900)] };
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf, contractsDoc, payslipDoc: doc });
  assert.deepEqual(r.items.filter(i => i.source === 'holerite'), [{ label: 'Empréstimo B', amount: 123450, source: 'holerite' }]);
  assert.equal(r.payrollAddBack, 123450);
});

test('consignado sem holerite da competência cai no contrato e extrato', t => {
  const contractsDoc = { schemaVersion: 1, contas: { credora: CREDORA_DOC() } };
  for (const doc of [payslipDoc('2026-08', [consignadoRubrica('credora', 123450)]),
    payslipDoc('2026-09', [{ ...consignadoRubrica('credora', 123450), natureza: 'outro' }]),
    payslipDoc('2026-09', [consignadoRubrica('outra', 123450)])]) {
    const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf, contractsDoc, payslipDoc: doc });
    assert.deepEqual(r.items.find(i => i.source === 'folha'),
      { label: 'Empréstimo B', amount: 2600000, source: 'folha' });
    assert.equal(r.items.some(i => i.source === 'holerite'), false);
  }
});

test('consignado com desconto zero no holerite vale zero: não cai na prestação do extrato', t => {
  const contractsDoc = { schemaVersion: 1, contas: { credora: CREDORA_DOC() } };
  const r = readDebtService(fixture(t), { now: NOW, ab: AB, incomeOf, contractsDoc,
    payslipDoc: payslipDoc('2026-09', [consignadoRubrica('credora', 0)]) });
  assert.equal(r.items.some(i => i.source === 'folha' || i.source === 'holerite'), false);
  assert.equal(r.payrollAddBack, 0);
});

test('parcela dividida entra inteira quando uma das partes é categoria de dívida', t => {
  const db = fixture(t);
  db.prepare("UPDATE v_schedules SET _actions = ? WHERE id = 's-reneg'").run(JSON.stringify([
    { op: 'set-split-amount', value: -500000, options: { method: 'fixed-amount', splitIndex: 1 } },
    { op: 'set', field: 'category', value: 'c-aluguel', options: { splitIndex: 1 } },
    { op: 'set-split-amount', options: { method: 'remainder', splitIndex: 2 } },
    { op: 'set', field: 'category', value: 'c-prest', options: { splitIndex: 2 } },
  ]));
  const item = readDebtService(db, { now: NOW, ab: AB, incomeOf }).items.find(i => i.label === 'Renegociação Cartão');
  assert.equal(item?.amount, 600000);
});
