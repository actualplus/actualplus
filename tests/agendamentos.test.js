'use strict';
// Página Agendamentos (actual/agendamentos.js) contra o schema REAL do Actual.
// Um agendamento sintético por forma de regra que a base real usa: mensal, a cada
// 6 meses, semanal antigo, anual, único, com término por data e por número de
// ocorrências, fim de semana para antes e para depois, valor aproximado, pago por
// FK, pago sem FK, fora do perímetro de caixa e concluído.
require('./_setup');

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Database = require('better-sqlite3');
const config = require('../config/config.js');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'actualplus-agendamentos-'));
const dbPath = path.join(tmpDir, 'db.sqlite');
config.actualBudget.directDbPath = dbPath;
config.actualBudget.fixedCategories = ['Moradia'];
config.actualBudget.guiltFreeCategories = ['Lazer'];

const { fetchSchedulesPage, perMonth, staleAmount } = require('../actual/agendamentos.js');
const { fetchSchedulePaymentCandidates } = require('../actual/schedule-occurrences-service.js');
const { _fetchKnownCashTimeline } = require('../actual/cash-events.js');
const { withDb } = require('../actual/db.js');
const dates = require('../lib/dates.js');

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
  const txn = db.prepare(`INSERT INTO transactions (id, acct, category, amount, date, schedule, isParent, isChild,
    parent_id, sort_order) VALUES (@id, @acct, @category, @amount, @date, @schedule, @isParent, @isChild, @parent, 0)`);
  /** @param {string} id @param {Record<string, any>} o */
  const pay = (id, o) => txn.run({ id, acct: 'corrente', category: null, isParent: 0, isChild: 0, parent: null, ...o });

  // Mensal, pago dia 05/10 por FK: o Actual já andou o next_date para novembro.
  schedule('aluguel', { amount: -240000, category: 'c_aluguel', next: 20261105, rule: { start: '2026-01-05' } });
  pay('aluguel-out', { amount: -240000, date: 20261005, schedule: 'aluguel', category: 'c_aluguel' });
  // Valor aproximado, fim de semana para depois: 15/11/2026 é domingo, vai a 16/11.
  schedule('condominio', { amount: -68000, amountOp: 'isapprox', category: 'c_condominio', next: 20261015,
    rule: { start: '2026-01-15', skipWeekend: true, weekendSolveMode: 'after' } });
  for (const [day, amount] of [[20260915, -71400], [20260815, -71600], [20260715, -71500], [20260615, -68000]]) {
    pay(`condominio-${day}`, { amount, date: day, schedule: 'condominio', category: 'c_condominio' });
  }
  // Atrasado: venceu 06/10 (terça) e não tem FK.
  schedule('energia', { amount: -24000, category: 'c_energia', next: 20261006, rule: { start: '2026-01-06' } });
  // O Actual andou o next_date sem FK (pago sem vínculo ou pulado): outubro não conta.
  schedule('streaming', { amount: -4490, category: 'c_streaming', next: 20261103, rule: { start: '2026-01-03' } });
  // Entrada, fim de semana para antes: 31/10/2026 é sábado, vai a 30/10. O next_date
  // que o Actual grava já é a data ajustada.
  schedule('salario', { amount: 1185000, category: 'c_salario', next: 20261030,
    rule: { start: '2026-01-31', skipWeekend: true, weekendSolveMode: 'before' } });
  // Semanal começando em 2023: a âncora antiga não pode estourar a expansão.
  schedule('diarista', { amount: -18000, category: 'c_aluguel', next: 20261009,
    rule: { frequency: 'weekly', start: '2023-01-06' } });
  pay('diarista-out', { amount: -18000, date: 20261002, schedule: 'diarista' });
  // A cada 6 meses (abril e outubro).
  schedule('revisao', { amount: -90000, category: 'c_aluguel', next: 20261020, rule: { interval: 6, start: '2026-04-20' } });
  // Anual.
  schedule('ipva', { amount: -214000, category: 'c_aluguel', next: 20270120, rule: { frequency: 'yearly', start: '2026-01-20' } });
  // Termina por data (jun/27) e por número de ocorrências (24, a partir de set/25 ⇒ ago/27).
  schedule('faculdade', { amount: -134000, category: 'c_aluguel', next: 20261008,
    rule: { start: '2026-02-08', endMode: 'on_date', endDate: '2027-06-30' } });
  schedule('parcela', { amount: -41237, payee: 'p_emp', next: 20261025,
    rule: { start: '2025-09-25', endMode: 'after_n_occurrences', endOccurrences: 24 } });
  // Termina neste mês: conta no agendado de outubro, não no custo mensal.
  schedule('quitacao', { amount: -900000, category: 'c_aluguel', next: 20261027,
    rule: { start: '2026-01-27', endMode: 'on_date', endDate: '2026-10-27' } });
  // Uma vez.
  schedule('notebook', { amount: -85000, category: 'c_aluguel', next: 20261023, once: '2026-10-23' });
  // Aporte e saída externa em Xfers entram no caixa; transferência entre contas do
  // orçamento e conta em dólar ficam fora do custo.
  schedule('aporte', { amount: -100000, payee: 'p_inv', category: 'c_invest', next: 20261006, rule: { start: '2026-01-06' } });
  pay('aporte-out', { amount: -100000, date: 20261006, schedule: 'aporte' });
  schedule('ajuste', { amount: -5000, category: 'c_tecnica', next: 20261012, rule: { start: '2026-01-12' } });
  schedule('fatura', { amount: -320000, payee: 'p_cartao', next: 20261020, rule: { start: '2026-01-20' } });
  // Resgate cadastrado na conta de investimento (fora do orçamento) com destino no
  // orçamento: entra pelo crédito na conta de destino. Saída para conta fechada
  // cruza o caixa aberto, como no realizado.
  schedule('resgate', { amount: -100000, acct: 'inv001', payee: 'p_from_inv', next: 20261015,
    once: '2026-10-15' });
  schedule('fechamento', { amount: -50000, payee: 'p_to_encerrada', next: 20261016,
    once: '2026-10-16' });
  schedule('dolar', { amount: -2000, acct: 'usd', category: 'c_streaming', next: 20261011, rule: { start: '2026-01-11' } });
  pay('dolar-out', { acct: 'usd', amount: -2000, date: 20261011, schedule: 'dolar', category: 'c_streaming' });
  pay('dolar-candidato', { acct: 'usd', amount: -2000, date: 20261012, schedule: null, category: 'c_streaming' });
  // Categoria oculta vai para Outros.
  schedule('oculta', { amount: -3000, category: 'c_oculta', next: 20261014, rule: { start: '2026-01-14' } });
  // Concluído, com o último pagamento.
  schedule('tv', { amount: -29900, category: 'c_streaming', next: 20260610, completed: true, rule: { start: '2025-07-10' } });
  pay('tv-jun', { amount: -29900, date: 20260610, schedule: 'tv' });
  // Split: pai e filho com a mesma FK contam uma vez só.
  schedule('split', { amount: -50000, category: 'c_aluguel', next: 20261118, rule: { start: '2026-01-18' } });
  pay('split-pai', { amount: -50000, date: 20261018, schedule: 'split', isParent: 1 });
  pay('split-filho', { amount: -50000, date: 20261018, schedule: 'split', isChild: 1, parent: 'split-pai' });
  db.close();
}

buildDb();
test.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

const NOW = new Date(2026, 9, 8, 12);
const page = (now = NOW) => fetchSchedulesPage(undefined, now);
const byId = (p, id) => p.items.find(item => item.id === id);

test('por mês: mensal, a cada N meses, semanal, diário, anual e com dois dias no mês', () => {
  const monthly = (interval, patterns = 0) => ({ perYear: (12 * Math.max(1, patterns)) / interval });
  assert.equal(perMonth(-68000, monthly(1)), 68000);
  assert.equal(perMonth(-90000, monthly(6)), 15000);
  assert.equal(perMonth(-18000, { perYear: 52 }), 78000);
  assert.equal(perMonth(-1000, { perYear: 365 }), 30417);
  assert.equal(perMonth(-214000, { perYear: 1 }), 17833);
  assert.equal(perMonth(-10000, monthly(1, 2)), 20000);
  assert.equal(perMonth(-85000, { perYear: 0 }), null);
});

test('regra lida do agendamento: frequência, intervalo, fim de semana e término', () => {
  const p = page();
  assert.deepEqual(
    [byId(p, 'condominio').recurrence.weekend, byId(p, 'salario').recurrence.weekend, byId(p, 'aluguel').recurrence.weekend],
    ['after', 'before', null]);
  assert.equal(byId(p, 'revisao').recurrence.interval, 6);
  assert.equal(byId(p, 'diarista').recurrence.weekday, 5);
  assert.equal(byId(p, 'faculdade').recurrence.lastDate, '2027-06-30');
  assert.equal(byId(p, 'parcela').recurrence.endAfter, 24);
  assert.equal(byId(p, 'parcela').recurrence.lastDate, '2027-08-25');
  assert.equal(byId(p, 'notebook').recurrence.kind, 'once');
  assert.equal(byId(p, 'notebook').perMonth, null);
  assert.equal(byId(p, 'condominio').approx, true);
  assert.equal(byId(p, 'aluguel').approx, false);
});

test('perímetro: aporte e saída externa entram; transferência interna e conta em dólar ficam fora', () => {
  const p = page();
  assert.equal(byId(p, 'aporte').inCost, true);
  assert.equal(byId(p, 'aporte').pillar, 'investment');
  assert.equal(byId(p, 'fatura').outsideReason, 'transferencia-entre-contas');
  assert.equal(byId(p, 'ajuste').outsideReason, null);
  assert.equal(byId(p, 'ajuste').inCost, true);
  assert.equal(byId(p, 'dolar').outsideReason, 'conta-em-dolar');
  assert.equal(byId(p, 'parcela').inCost, true, 'parcela para conta fora do orçamento sai do caixa');
  assert.equal(byId(p, 'resgate').inCost, true, 'resgate entra pela ponta do orçamento');
  assert.equal(byId(p, 'resgate').direction, 'in');
  assert.equal(byId(p, 'resgate').amount, 100000, 'o sinal é o da conta que recebe no orçamento');
  assert.equal(byId(p, 'resgate').account.id, 'corrente');
  assert.equal(byId(p, 'fechamento').inCost, true, 'conta fechada está fora do caixa aberto');
  assert.equal(byId(p, 'fechamento').outsideReason, null);
});

test('pilar pela regra do Plano: Fixos, Gasto livre, oculta em Outros, entrada sem pilar', () => {
  const p = page();
  assert.equal(byId(p, 'aluguel').pillar, 'fixed');
  assert.equal(byId(p, 'streaming').pillar, 'guiltFree');
  assert.equal(byId(p, 'oculta').pillar, 'other');
  assert.equal(byId(p, 'salario').pillar, 'income');
  assert.equal(byId(p, 'salario').direction, 'in');
  assert.equal(byId(p, 'aporte').category, 'Investimentos', 'aporte configurado mostra a categoria');
  assert.equal(byId(p, 'ajuste').category, null, 'o resto do grupo técnico não aparece');
});

test('custo mensal = soma dos pilares; entrada, fora do perímetro e o que termina no mês não entram', () => {
  const p = page();
  const pillars = Object.values(p.byPillar).reduce((sum, pillar) => sum + pillar.total, 0);
  const expected = p.items.filter(item => item.direction === 'out' && item.countsMonthly)
    .reduce((sum, item) => sum + item.perMonth, 0);
  assert.equal(byId(p, 'quitacao').endsThisMonth, true);
  assert.equal(byId(p, 'quitacao').countsMonthly, false);
  assert.equal(byId(p, 'faculdade').countsMonthly, true, 'termina em junho: conta até lá');
  assert.equal(byId(p, 'fatura').countsMonthly, false);
  assert.equal(byId(p, 'notebook').countsMonthly, false);
  assert.equal(p.monthlyCost, expected);
  assert.equal(pillars, p.monthlyCost);
  assert.equal(p.monthlyIncome, 1185000);
});

test('próxima: atrasado conta do prazo útil, hoje e a vencer', () => {
  const p = page();
  assert.deepEqual(byId(p, 'energia').next,
    { date: '2026-10-08', dueDate: '2026-10-06', status: 'overdue', daysLate: 2 });
  assert.equal(byId(p, 'faculdade').next.status, 'today');
  assert.equal(byId(p, 'aluguel').next.dueDate, '2026-11-05');
  assert.equal(byId(p, 'diarista').next.dueDate, '2026-10-09');
});

test('agendado de outubro: pago por FK conta, passado sem FK não conta, término respeitado', () => {
  const p = page();
  const outubro = p.months.find(month => month.month === '2026-10');
  // Aluguel, aporte, diarista de 02/10 e o split de 18/10 pagos por FK; streaming andou
  // sem FK e fica fora.
  assert.equal(outubro.paid, 240000 + 100000 + 18000 + 50000);
  assert.equal(outubro.total, outubro.paid + outubro.pending);
  const novembro = p.months.find(month => month.month === '2026-11');
  assert.ok(outubro.pending >= 900000, 'a quitação de outubro conta no agendado do mês');
  assert.ok(novembro.total < 900000 + 240000, 'e some em novembro');
  // Contado à mão: os mensais no custo (aluguel, condomínio, energia, streaming, aporte,
  // oculta, split), as sextas da diarista, a faculdade até jun/27 e a parcela até ago/27.
  const total = month => p.months.find(entry => entry.month === month).total;
  const mensais = 240000 + 68000 + 24000 + 4490 + 100000 + 3000 + 50000 + 5000;
  assert.equal(total('2027-06'), mensais + 4 * 18000 + 134000 + 41237);
  assert.equal(total('2027-07'), mensais + 5 * 18000 + 41237);
  assert.equal(total('2027-08'), mensais + 4 * 18000 + 41237);
  assert.equal(total('2027-09'), mensais + 4 * 18000);
  assert.equal(total('2027-01'), mensais + 5 * 18000 + 134000 + 41237 + 214000);
  assert.equal(p.months.length, 12);
});

test('semanal com âncora de 2023: cinco sextas em outubro de 2026', () => {
  const p = page();
  const diarista = byId(p, 'diarista');
  assert.deepEqual(diarista.detail.nextDates.map(d => d.date).slice(0, 4),
    ['2026-10-09', '2026-10-16', '2026-10-23', '2026-10-30']);
});

test('próximas datas: o fim de semana move a data e a ficha guarda a nominal', () => {
  const p = page();
  const novembro = byId(p, 'condominio').detail.nextDates.find(d => d.date.startsWith('2026-11'));
  assert.deepEqual(novembro, { date: '2026-11-16', nominal: '2026-11-15' });
  const outubro = byId(p, 'salario').detail.nextDates[0];
  assert.deepEqual(outubro, { date: '2026-10-30', nominal: '2026-10-31' });
});

test('pagamentos vinculados: mais recente primeiro, split conta uma vez', () => {
  const p = page();
  assert.deepEqual(byId(p, 'condominio').detail.payments.map(payment => payment.date),
    ['2026-09-15', '2026-08-15', '2026-07-15', '2026-06-15']);
  assert.equal(byId(p, 'split').detail.payments.length, 1);
});

test('aviso de valor desatualizado: três do mesmo lado e média a 5% ou mais', () => {
  assert.deepEqual(byId(page(), 'condominio').detail.stale,
    { direction: 'up', average: 71500, ratio: 71500 / 68000 - 1 });
  assert.equal(staleAmount(-68000, [{ amount: -71400 }, { amount: -66000 }, { amount: -71500 }]), null, 'lados diferentes');
  assert.equal(staleAmount(-68000, [{ amount: -69000 }, { amount: -69500 }, { amount: -70000 }]), null, 'menos de 5%');
  assert.equal(staleAmount(-68000, [{ amount: -71400 }, { amount: -71600 }]), null, 'menos de três pagamentos');
  assert.equal(staleAmount(-68000, [{ amount: -60000 }, { amount: -61000 }, { amount: -62000 }]).direction, 'down');
});

test('concluído sai da lista ativa e mostra o último pagamento', () => {
  const p = page();
  assert.equal(byId(p, 'tv'), undefined);
  assert.deepEqual(p.completed.map(item => [item.id, item.lastPayment]), [['tv', '2026-06-10']]);
});

test('candidato a pagamento preserva valor com sinal e a moeda da conta', () => {
  const candidates = fetchSchedulePaymentCandidates('dolar', '2026-10-11');
  const candidate = candidates.find(entry => entry.id === 'dolar-candidato');
  assert.ok(candidate);
  assert.equal(candidate.amount, -2000);
  assert.equal(candidate.currency, 'USD');
});

// O pendente do mês em andamento é o mesmo da Agenda: as ocorrências de saída que a
// timeline (actual/cash-events.js) dá como não pagas, pelo vencimento original no mês.
const REGIMES = [
  { label: 'dia 1', now: new Date(2026, 9, 1, 12) }, { label: 'dia 15', now: new Date(2026, 9, 15, 12) },
  { label: 'dia 25', now: new Date(2026, 9, 25, 12) }, { label: 'último dia', now: new Date(2026, 9, 31, 12) },
  { label: 'mês seguinte', now: new Date(2026, 10, 1, 12) },
];
for (const { label, now } of REGIMES) {
  test(`pendente do mês = timeline da Agenda (${label})`, () => {
    const p = page(now);
    const month = dates.monthKey(now);
    const timeline = withDb(db => _fetchKnownCashTimeline(db, {
      todayInt: dates.abDateInt(now),
      endInclusiveInt: dates.abDateInt(new Date(now.getFullYear(), now.getMonth() + 1, 10)),
    }).events);
    const expected = timeline
      .filter(event => event.kind === 'schedule' && event.amount < 0 && event.originalDueDate.startsWith(month))
      .reduce((sum, event) => sum - event.amount, 0);
    assert.equal(p.months[0].month, month);
    assert.equal(p.months[0].pending, expected);
  });
  test(`ocorrências da lista fecham total, pago e pendente das 12 barras (${label})`, () => {
    const p = page(now);
    const items = new Map(p.items.map(item => [item.id, item]));
    for (const month of p.months) {
      const counted = month.occurrences.filter(o => items.get(o.id).direction === 'out' && items.get(o.id).inCost);
      const sum = list => list.reduce((total, o) => total + items.get(o.id).amount, 0);
      assert.equal(sum(counted), month.total, month.month);
      assert.equal(sum(counted.filter(o => o.status === 'paid')), month.paid, month.month);
      assert.equal(sum(counted.filter(o => o.status !== 'paid')), month.pending, month.month);
      assert.ok(month.occurrences.every(o => o.date.startsWith(month.month) && o.status !== 'passed'));
    }
    for (const item of p.items) {
      const pending = p.months.flatMap(m => m.occurrences).find(o => o.id === item.id && o.status !== 'paid');
      if (pending && pending.date === item.next?.dueDate) {
        assert.equal(pending.status, item.next.status, item.id);
        assert.equal(pending.daysLate, item.next.daysLate, item.id);
      }
    }
  });
}

test('lista do mês: pago, passado, semanal, término, entrada e fora do custo', () => {
  const p = page();
  const october = p.months[0].occurrences;
  assert.equal(october.find(o => o.id === 'aluguel').status, 'paid');
  assert.equal(october.some(o => o.id === 'streaming'), false, 'passado sem FK não aparece');
  assert.equal(october.some(o => o.id === 'quitacao'), true);
  assert.ok(p.months.slice(1).every(m => !m.occurrences.some(o => o.id === 'quitacao')));
  assert.equal(october.filter(o => o.id === 'diarista').length, 5);
  assert.equal(p.months[1].occurrences.filter(o => o.id === 'diarista').length, 4);
  for (const id of ['salario', 'fatura', 'dolar', 'ajuste']) assert.ok(october.some(o => o.id === id), id);
  assert.ok(p.months.every(m => !m.occurrences.some(o => o.id === 'tv')));
});

test('estado do mês usa o prazo útil no feriado e mantém a data agendada', () => {
  for (const { day, status, daysLate } of [
    { day: 21, status: 'upcoming', daysLate: null }, { day: 23, status: 'today', daysLate: null },
    { day: 24, status: 'overdue', daysLate: 1 },
  ]) {
    const p = page(new Date(2026, 10, day, 12));
    const o = p.months[0].occurrences.find(o => o.id === 'revisao');
    // Revisão é semestral; outubro atrasado não vira ocorrência em novembro.
    assert.equal(o, undefined);
    const fatura = p.months[0].occurrences.find(o => o.id === 'fatura');
    assert.deepEqual(fatura, { id: 'fatura', date: '2026-11-20', status, daysLate });
  }
});

test('payload da rota: toda conta ganha o tipo que escolhe o logo', async () => {
  const sdk = require('../actual/sdk.js');
  const original = sdk.loadActualAPI;
  sdk.loadActualAPI = async () => { throw new Error('sem API no teste'); };
  const { _buildAgendamentosData } = require('../daemon/pagedata.js');
  const data = await _buildAgendamentosData().finally(() => { sdk.loadActualAPI = original; });
  const accounts = [...data.items, ...data.completed].map(item => item.account).filter(Boolean);
  assert.ok(accounts.length > 0);
  assert.ok(accounts.every(account => typeof account.type === 'string' && account.type.length > 0));
  assert.equal(data.items.some(item => 'occurrences' in item), false, 'a lista interna de ocorrências não sai');
});
