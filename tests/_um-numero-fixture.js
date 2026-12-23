'use strict';
// Fixture do guardião "um assunto, um número": schema REAL do Actual e um caso de
// cada coisa que já fez as consultas divergirem. `budgetType` escolhe o modo,
// porque o relatório mensal ramifica por ele. Sem dado real.

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

function buildFixture(dbPath, { budgetType = 'tracking' } = {}) {
  const db = new Database(dbPath);
  db.exec(fs.readFileSync(path.join(__dirname, 'fixtures', 'actual-schema.sql'), 'utf8'));

  db.prepare("INSERT INTO preferences (id, value) VALUES ('budgetType', ?)").run(budgetType);

  const account = db.prepare('INSERT INTO accounts (id, name, offbudget, closed, sort_order) VALUES (?, ?, ?, ?, ?)');
  account.run('abc123', 'Test Account', 0, 0, 1);
  account.run('cartao', 'Cartão', 0, 0, 2);
  account.run('antiga', 'Conta Antiga', 0, 1, 3);
  account.run('usd', 'Conta em Dólar (USD)', 0, 0, 4);
  account.run('inv001', 'Investimentos', 1, 0, 5);
  account.run('eco001', 'Economias', 1, 0, 6);
  account.run('emprestimo', 'Empréstimo', 1, 0, 7);

  const group = db.prepare('INSERT INTO category_groups (id, name, is_income, hidden) VALUES (?, ?, ?, ?)');
  group.run('g_receitas', 'Receitas', 1, 0);
  group.run('g_moradia', 'Moradia', 0, 0);
  group.run('g_oculto', 'Oculto', 0, 1);
  group.run('g_xfers', '🔄 Xfers', 0, 0);
  // Grupos pequenos (abaixo do limiar do "Para onde foi") em Fixos e em Gasto livre:
  // o Dashboard os funde em "Outros" por grupo, e o corte por pilar não pode.
  group.run('g_encargos', 'Encargos', 0, 0);
  group.run('g_pessoal', 'Pessoal', 0, 0);

  const category = db.prepare('INSERT INTO categories (id, name, cat_group, is_income, hidden) VALUES (?, ?, ?, ?, ?)');
  category.run('c_salario', '💼 Salário Líquido', 'g_receitas', 1, 0);
  category.run('c_aluguel', 'Aluguel', 'g_moradia', 0, 0);
  category.run('c_mercado', 'Mercado', 'g_moradia', 0, 0);
  category.run('c_oculta', 'Assinatura esquecida', 'g_oculto', 0, 1);
  category.run('c_plano', 'Plano de saúde', 'g_moradia', 0, 0);
  category.run('c_invest', 'Investimentos', 'g_xfers', 0, 0);
  category.run('c_reserva', 'Economias', 'g_xfers', 0, 0);
  category.run('c_emprestimos', 'Empréstimos', 'g_xfers', 0, 0);
  category.run('c_iof', 'IOF', 'g_encargos', 0, 0);
  category.run('c_barbearia', 'Barbearia', 'g_pessoal', 0, 0);
  const mapping = db.prepare('INSERT INTO category_mapping (id, transferId) VALUES (?, ?)');
  for (const id of ['c_salario', 'c_aluguel', 'c_mercado', 'c_oculta', 'c_plano', 'c_invest', 'c_reserva', 'c_emprestimos',
    'c_iof', 'c_barbearia']) {
    mapping.run(id, id);
  }
  mapping.run('c_mercado_antigo', 'c_mercado');

  const payee = db.prepare('INSERT INTO payees (id, name, transfer_acct) VALUES (?, ?, ?)');
  for (const [id, acct] of [['p_abc', 'abc123'], ['p_cartao', 'cartao'], ['p_antiga', 'antiga'],
    ['p_inv', 'inv001'], ['p_eco', 'eco001'], ['p_emp', 'emprestimo']]) {
    payee.run(id, null, acct);
  }
  payee.run('p_pessoa_c', 'Pessoa C', null);

  const txn = db.prepare(`
    INSERT INTO transactions (id, acct, category, amount, description, notes, date, transferred_id, sort_order)
    VALUES (@id, @acct, @category, @amount, @payee, @notes, @date, @link, 0)
  `);
  const add = (id, acct, amount, date, extra = {}) =>
    txn.run({ id, acct, amount, date, category: null, payee: null, notes: id, link: null, ...extra });
  const transfer = (id, from, to, amount, date, fromPayee, toPayee, category = null) => {
    add(id, from, amount, date, { payee: toPayee, link: `${id}-par`, category });
    add(`${id}-par`, to, -amount, date, { payee: fromPayee, link: id, category });
  };

  // Junho de 2026: folha mensal e folha extraordinária com previdência creditada
  // (`payslipDocFixture`); só quem lê os holerites enxerga a diferença.
  add('salario-jun', 'abc123', 600000, 20260605, { category: 'c_salario' });
  add('plr-jun', 'abc123', 300000, 20260615, { category: 'c_salario' });
  add('aluguel-jun', 'abc123', -200000, 20260610, { category: 'c_aluguel' });
  add('saldo-inicial', 'abc123', 1000000, 20260701, { category: 'c_salario' });
  // Agosto de 2026, mês fechado.
  add('salario', 'abc123', 500000, 20260805, { category: 'c_salario' });
  add('estorno-salario', 'abc123', -4679, 20260806, { category: 'c_salario' });
  add('aluguel', 'abc123', -200000, 20260810, { category: 'c_aluguel' });
  add('mercado', 'cartao', -50000, 20260812, { category: 'c_mercado' });
  add('rateio-mercado', 'abc123', 4654, 20260813, { category: 'c_mercado', payee: 'p_pessoa_c' });
  add('oculta', 'abc123', -3000, 20260814, { category: 'c_oculta' });
  // Reembolso sem gasto no mês: a categoria fica negativa (sem trava em zero).
  add('reembolso-plano', 'abc123', 60000, 20260814, { category: 'c_plano', payee: 'p_pessoa_c' });
  add('sem-categoria', 'abc123', -2000, 20260815);
  add('sem-categoria-credito', 'abc123', 500, 20260815);
  add('usd-mercado', 'usd', -1000, 20260816, { category: 'c_mercado' });
  add('usd-receita', 'usd', 3000, 20260816, { category: 'c_salario' });
  add('mesclada', 'abc123', -7000, 20260817, { category: 'c_mercado_antigo' });
  add('iof', 'abc123', -1000, 20260817, { category: 'c_iof' });
  add('barbearia', 'abc123', -1500, 20260817, { category: 'c_barbearia' });
  transfer('aporte-invest', 'abc123', 'inv001', -30000, 20260818, 'p_abc', 'p_inv', 'c_invest');
  transfer('aporte-reserva', 'abc123', 'eco001', -20000, 20260819, 'p_abc', 'p_eco', 'c_reserva');
  add('rendimento', 'inv001', 500, 20260830);
  add('pix-emprestimo', 'abc123', 100000, 20260820, { category: 'c_emprestimos', payee: 'p_pessoa_c' });
  transfer('pagamento-cartao', 'abc123', 'cartao', -10000, 20260821, 'p_abc', 'p_cartao');
  transfer('fecha-antiga', 'abc123', 'antiga', -100, 20260822, 'p_abc', 'p_antiga');
  transfer('amortizacao', 'abc123', 'emprestimo', -15000, 20260825, 'p_abc', 'p_emp');
  // Setembro de 2026, mês corrente nos regimes abaixo.
  add('pix-emprestimo-set', 'abc123', 100000, 20260901, { category: 'c_emprestimos', payee: 'p_pessoa_c' });
  add('salario-set', 'abc123', 500000, 20260905, { category: 'c_salario' });
  add('estorno-set', 'abc123', -4679, 20260906, { category: 'c_salario' });
  transfer('aporte-invest-set', 'abc123', 'inv001', -30000, 20260910, 'p_abc', 'p_inv', 'c_invest');
  add('rendimento-set', 'inv001', 500, 20260912);
  add('mercado-set', 'cartao', -10000, 20260905, { category: 'c_mercado' });
  add('rateio-set', 'abc123', 4654, 20260908, { category: 'c_mercado', payee: 'p_pessoa_c' });
  add('iof-set', 'abc123', -1000, 20260901, { category: 'c_iof' });
  add('barbearia-set', 'abc123', -1500, 20260901, { category: 'c_barbearia' });
  add('reembolso-plano-set', 'abc123', 60000, 20260908, { category: 'c_plano', payee: 'p_pessoa_c' });
  add('parcela-futura', 'cartao', -61000, 20260920, { category: 'c_mercado' });
  add('parcela-outubro', 'cartao', -61000, 20261020, { category: 'c_mercado' });

  // Agendamentos de setembro, pelo schema real (v_schedules é view sobre rules +
  // schedules + schedules_next_date + schedules_json_paths + payee_mapping).
  payee.run('p_condominio', 'Condomínio', null);
  payee.run('p_empregador', 'EMPRESA EXEMPLO', null);
  const payeeMapping = db.prepare('INSERT INTO payee_mapping (id, targetId) VALUES (?, ?)');
  for (const id of ['p_condominio', 'p_empregador', 'p_cartao', 'p_emp', 'p_inv']) payeeMapping.run(id, id);
  const schedule = (id, { acct, payee: payeeId, amount, nextDate, start, category = null }) => {
    const conditions = [
      { field: 'payee', op: 'is', value: payeeId },
      { field: 'account', op: 'is', value: acct },
      { field: 'amount', op: 'is', value: amount },
      { field: 'date', op: 'isapprox', value: { frequency: 'monthly', interval: 1, start, endMode: 'never', patterns: [] } },
    ];
    const actions = category ? [{ field: 'category', op: 'set', value: category }] : [];
    db.prepare('INSERT INTO rules (id, stage, conditions, actions) VALUES (?, ?, ?, ?)')
      .run(`r_${id}`, null, JSON.stringify(conditions), JSON.stringify(actions));
    db.prepare('INSERT INTO schedules (id, rule, active, name) VALUES (?, ?, 1, ?)').run(id, `r_${id}`, id);
    db.prepare(`INSERT INTO schedules_next_date (id, schedule_id, local_next_date, local_next_date_ts,
      base_next_date, base_next_date_ts) VALUES (?, ?, ?, 0, ?, 0)`).run(`nd_${id}`, id, nextDate, nextDate);
    db.prepare('INSERT INTO schedules_json_paths (schedule_id, payee, account, amount, date) VALUES (?, ?, ?, ?, ?)')
      .run(id, '$[0]', '$[1]', '$[2]', '$[3]');
  };
  // Vence dia 10 e não é pago: fica atrasado a partir do dia 11.
  schedule('condominio', { acct: 'abc123', payee: 'p_condominio', amount: -88132, nextDate: 20260910, start: '2026-09-10', category: 'c_aluguel' });
  schedule('salario', { acct: 'abc123', payee: 'p_empregador', amount: 300000, nextDate: 20260925, start: '2026-09-25', category: 'c_salario' });
  // Fatura: transferência entre contas do orçamento, já está no saldo do cartão.
  schedule('fatura', { acct: 'abc123', payee: 'p_cartao', amount: -50000, nextDate: 20260920, start: '2026-09-20' });
  // Parcela para conta fora do orçamento: sai do caixa.
  schedule('parcela', { acct: 'abc123', payee: 'p_emp', amount: -15000, nextDate: 20260928, start: '2026-09-28' });
  // Aporte: a manchete o troca pela meta; o Fluxo o conta como saída.
  schedule('aporte', { acct: 'abc123', payee: 'p_inv', amount: -20000, nextDate: 20260927, start: '2026-09-27', category: 'c_invest' });
  db.close();
}

const rub = (codigo, tipo, valor, natureza) =>
  ({ codigo, descricao: codigo, referencia: null, tipo, valor, natureza, saldoDevedor: null });

function slip(tipo, disponibilidade, rubricas) {
  const sum = t => rubricas.filter(r => r.tipo === t).reduce((total, r) => total + r.valor, 0);
  return { competencia: '2026-06', tipo, parcela: null, rubricas, disponibilidade, fgtsRecolher: 0,
    totalVencimentos: sum('vencimento'), totalDescontos: sum('desconto'),
    liquido: sum('vencimento') - sum('desconto') };
}

/** Holerites de junho: mensal (líquido 6.000) e PLR (líquido 3.000, previdência 300). */
function payslipDocFixture() {
  const mensal = slip('mensal', '2026-06-05', [
    rub('1', 'vencimento', 800000, 'provento'), rub('2', 'desconto', 100000, 'imposto'),
    rub('5', 'desconto', 100000, 'previdencia'),
  ]);
  const plr = slip('plr', '2026-06-15', [
    rub('1', 'vencimento', 400000, 'provento'), rub('2', 'desconto', 70000, 'imposto'),
    rub('5', 'desconto', 30000, 'previdencia'),
  ]);
  return { schemaVersion: 2, naturezas: {}, bancos: {},
    holerites: { '2026-06:mensal': mensal, '2026-06:plr': plr } };
}

module.exports = { buildFixture, payslipDocFixture };
