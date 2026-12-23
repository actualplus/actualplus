'use strict';
// Expansão de atrasados e data nominal de Agendamentos (actual/agendamentos.js).
// Banco sintético mínimo no schema real do Actual.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-agend-expansao-'));
const dbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.directDbPath = dbPath;
config.actualBudget.fixedCategories = ['Moradia'];
config.actualBudget.guiltFreeCategories = ['Lazer'];

const { fetchSchedulesPage } = require('../actual/agendamentos.js');

function buildDb() {
  const db = new Database(dbPath);
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));
  const account = db.prepare('INSERT INTO accounts (id, name, offbudget, closed, sort_order) VALUES (?, ?, ?, ?, 0)');
  account.run('corrente', 'Conta Exemplo', 0, 0);
  account.run('cartao', 'Cartão Exemplo', 0, 0);
  account.run('usd', 'Conta (USD)', 0, 0);
  account.run('inv001', 'Investimentos', 1, 0);
  account.run('emprestimo', 'Empréstimo Exemplo', 1, 0);
  account.run('encerrada', 'Conta encerrada', 0, 1);

  const group = db.prepare('INSERT INTO category_groups (id, name, is_income, hidden) VALUES (?, ?, ?, ?)');
  group.run('g_receitas', 'Receitas', 1, 0);
  group.run('g_moradia', 'Moradia', 0, 0);
  group.run('g_lazer', 'Lazer', 0, 0);
  group.run('g_oculto', 'Oculto', 0, 1);
  group.run('g_xfers', '🔄 Xfers', 0, 0);
  const category = db.prepare('INSERT INTO categories (id, name, cat_group, is_income, hidden) VALUES (?, ?, ?, ?, 0)');
  for (const [id, name, grp, income] of [
    ['c_salario', '💼 Salário', 'g_receitas', 1], ['c_aluguel', '🏠 Aluguel', 'g_moradia', 0],
    ['c_condominio', '🏢 Condomínio', 'g_moradia', 0], ['c_energia', '💡 Energia', 'g_moradia', 0],
    ['c_streaming', '📺 Streaming', 'g_lazer', 0], ['c_oculta', 'Esquecida', 'g_oculto', 0],
    ['c_invest', 'Investimentos', 'g_xfers', 0], ['c_tecnica', 'Ajuste', 'g_xfers', 0],
  ]) category.run(id, name, grp, income);
  const mapping = db.prepare('INSERT INTO category_mapping (id, transferId) VALUES (?, ?)');
  for (const id of ['c_salario', 'c_aluguel', 'c_condominio', 'c_energia', 'c_streaming', 'c_oculta', 'c_invest', 'c_tecnica']) {
    mapping.run(id, id);
  }
  const payee = db.prepare('INSERT INTO payees (id, name, transfer_acct) VALUES (?, ?, ?)');
  const payeeMapping = db.prepare('INSERT INTO payee_mapping (id, targetId) VALUES (?, ?)');
  for (const [id, acct] of [['p_cartao', 'cartao'], ['p_inv', 'inv001'], ['p_emp', 'emprestimo'],
    ['p_from_inv', 'corrente'], ['p_to_encerrada', 'encerrada'], ['p_loja', null]]) {
    payee.run(id, acct ? null : 'Loja Exemplo', acct);
    payeeMapping.run(id, id);
  }

  /** @param {string} id @param {Record<string, any>} o */
  const schedule = (id, o) => {
    const date = o.once ? o.once : { frequency: 'monthly', interval: 1, endMode: 'never', patterns: [], ...o.rule };
    const conditions = [
      { field: 'payee', op: 'is', value: o.payee ?? 'p_loja' },
      { field: 'account', op: 'is', value: o.acct ?? 'corrente' },
      { field: 'amount', op: o.amountOp ?? 'is', value: o.amount },
      { field: 'date', op: 'isapprox', value: date },
    ];
    const actions = o.category ? [{ field: 'category', op: 'set', value: o.category }] : [];
    db.prepare('INSERT INTO rules (id, stage, conditions, actions) VALUES (?, ?, ?, ?)')
      .run(`r_${id}`, null, JSON.stringify(conditions), JSON.stringify(actions));
    db.prepare('INSERT INTO schedules (id, rule, active, completed, name) VALUES (?, ?, 1, ?, ?)')
      .run(id, `r_${id}`, o.completed ? 1 : 0, o.name ?? id);
    db.prepare(`INSERT INTO schedules_next_date (id, schedule_id, local_next_date, local_next_date_ts,
      base_next_date, base_next_date_ts) VALUES (?, ?, ?, 0, ?, 0)`).run(`nd_${id}`, id, o.next, o.next);
    db.prepare('INSERT INTO schedules_json_paths (schedule_id, payee, account, amount, date) VALUES (?, ?, ?, ?, ?)')
      .run(id, '$[0]', '$[1]', '$[2]', '$[3]');
  };

  // Diário atrasado há ~200 dias: a janela de 12 meses precisa sair inteira.
  schedule('diario', { amount: -1000, category: 'c_aluguel', next: 20260415, rule: { frequency: 'daily' } });
  // Dia 31, fim de semana para depois: 31/10 (sáb) vai a 02/11; sem o fim de semana, o nominal de 31/10 fica antes da janela.
  schedule('ultimo', { amount: -5000, category: 'c_aluguel', next: 20261102,
    rule: { start: '2026-01-31', skipWeekend: true, weekendSolveMode: 'after' } });
  // Diário sem fim de semana, para depois: sáb 07, dom 08 e seg 09/11 viram segunda 09/11.
  schedule('diario-fds', { amount: -700, category: 'c_aluguel', next: 20261107,
    rule: { frequency: 'daily', skipWeekend: true, weekendSolveMode: 'after' } });
  db.close();
}

buildDb();
test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const NOW = new Date(2026, 10, 3, 12);
const byId = (p, id) => p.items.find(item => item.id === id);

test('diário atrasado há mais de 135 dias: a janela de 12 meses fica completa', () => {
  const { months } = fetchSchedulesPage(undefined, NOW);
  const daysOf = month => months.find(m => m.month === month).occurrences.filter(o => o.id === 'diario').length;
  assert.equal(months.length, 12);
  assert.equal(daysOf('2026-11'), 30);
  assert.equal(daysOf('2027-10'), 31);
});

test('próximas datas: a nominal vem do par da própria expansão, não do índice', () => {
  const next = byId(fetchSchedulesPage(undefined, NOW), 'ultimo').detail.nextDates;
  assert.deepEqual(next.slice(0, 3), [
    { date: '2026-11-02', nominal: '2026-10-31' },
    { date: '2026-12-31', nominal: null },
    { date: '2027-02-01', nominal: '2027-01-31' },
  ]);
});

test('próximas datas: nominais que colidem na mesma data ajustada são um vencimento só', () => {
  const next = byId(fetchSchedulesPage(undefined, NOW), 'diario-fds').detail.nextDates;
  assert.deepEqual(next.slice(0, 4), [
    { date: '2026-11-09', nominal: '2026-11-07' },
    { date: '2026-11-10', nominal: null },
    { date: '2026-11-11', nominal: null },
    { date: '2026-11-12', nominal: null },
  ]);
});

/** @param {number} n */
function _isoOf(n) { const s = String(n); return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}`; }

test('um pagamento quita a data ajustada, que é um vencimento só', () => {
  const db = new Database(dbPath);
  try {
    const insert = db.prepare(`INSERT INTO transactions (id, acct, category, amount, date, schedule, sort_order)
      VALUES (?, 'corrente', 'c_aluguel', -700, 20261109, 'diario-fds', 0)`);
    const statuses = () => fetchSchedulesPage(db, NOW).months[0].occurrences
      .filter(o => o.id === 'diario-fds' && o.date === '2026-11-09').map(o => o.status);
    insert.run('pagamento-fds');
    assert.deepEqual(statuses(), ['paid']);
    insert.run('outro-pagamento-fds');
    assert.deepEqual(statuses(), ['paid']);
  } finally {
    db.close();
  }
});
