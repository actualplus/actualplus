'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { publicFixtures } = require('../tools/screenshots/public-fixtures.js');
const { buildLedger, balanceAt } = require('../tools/screenshots/demo/ledger.js');

const routes = publicFixtures.routes;
const today = '2026-06-12';
const route = (pathname, month = '') => routes[pathname][month];
const closedMonths = ['2025-06', '2025-07', '2025-08', '2025-09', '2025-10', '2025-11',
  '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05'];

/** Soma as transações do mês por tipo de fluxo, incluindo só o que já aconteceu. */
function flowSum(month, kind, end = null) {
  const limit = end || `${month}-31`;
  return route('/api/transacoes', month).transactions
    .filter(transaction => transaction.date <= limit && transaction.flowKind === kind)
    .reduce((sum, transaction) => sum + transaction.amount, 0);
}

const history = route('/api/relatorios/historico');
const byMonth = new Map(history.meses.map(month => [month.month, month]));
const forecast = route('/api/forecast');

test('dataset público tem 12 meses fechados, o mês em curso e 12 de projeção', () => {
  assert.equal(history.windowMonths, 12);
  assert.deepEqual(history.meses.map(month => month.month), closedMonths);
  assert.equal(forecast.months.length, 13);
  assert.equal(forecast.months[0].label, 'Jun/26');
  assert.equal(forecast.months.at(-1).label, 'Jun/27');
  assert.equal(forecast.fcLabel, 'Jun/26–Jun/27');
  assert.equal(forecast.histLabel, 'Jun/25–Mai/26');
  assert.equal(forecast.netWorthProjection.months.length, 14);
});

test('patrimônio é o mesmo em Contas, Relatórios e no ponto inicial da Projeção', () => {
  const contas = route('/api/contas', '2026-06');
  const contasMay = contas.netWorthHistory['2026-05'];
  assert.equal(contasMay, history.netWorthHistory['2026-05']);
  assert.equal(contasMay, forecast.netWorthProjection.serie[0]);
  assert.equal(forecast.netWorthProjection.labels[0], 'Mai/26');

  // O número de hoje é a soma das contas que entram no patrimônio (on-budget +
  // off-budget); `illiquid` é um recorte das mesmas contas, não uma terceira parcela.
  const sum = key => contas.accounts[key].reduce((total, account) => total + account.balance, 0);
  assert.equal(sum('onBudget') + sum('offBudget'), contas.netWorthHistory['2026-06']);
});

test('histórico e projeção têm meses de déficit e de superávit', () => {
  const deficits = history.meses.filter(month => month.incomeEffective - month.totalExpenses < 0);
  const surpluses = history.meses.filter(month => month.incomeEffective - month.totalExpenses > 0);
  assert.ok(deficits.length > 0);
  assert.ok(surpluses.length > 0);
  // Sazonalidade brasileira da persona: IPVA/IPTU/matrícula em janeiro,
  // material escolar em fevereiro; 13º em novembro e dezembro.
  for (const month of ['2026-01', '2026-02']) {
    assert.ok(byMonth.get(month).incomeEffective - byMonth.get(month).totalExpenses < 0, month);
  }
  for (const month of ['2025-11', '2025-12']) {
    assert.ok(byMonth.get(month).incomeEffective - byMonth.get(month).totalExpenses > 0, month);
  }
  assert.ok(forecast.months.some(month => month.saldo < 0), 'a projeção precisa de um mês negativo');
  assert.ok(forecast.months.some(month => month.saldo > 0), 'a projeção precisa de um mês positivo');
});

test('toda despesa do dataset tem grupo e categoria, e todos os meses têm gasto', () => {
  let expenses = 0;
  const groups = new Set();
  for (const month of closedMonths.concat(['2026-06'])) {
    const transactions = route('/api/transacoes', month).transactions;
    const monthExpenses = transactions.filter(transaction => transaction.flowKind === 'despesa');
    assert.ok(monthExpenses.length > 0, `${month} sem despesa`);
    for (const transaction of monthExpenses) {
      expenses++;
      assert.ok(transaction.groupName, `${month} ${transaction.id}: despesa sem groupName`);
      assert.ok(transaction.categoryName, `${month} ${transaction.id}: despesa sem categoria`);
      assert.notEqual(transaction.groupName, 'Sem categoria');
      groups.add(transaction.groupName);
    }
  }
  assert.ok(expenses > 500, `o dataset cobre poucas despesas (${expenses})`);
  assert.ok(groups.size >= 5, 'a Análise de Transações precisa de mais de um grupo');
});

test('receita, despesa e resultado batem entre Dashboard, Transações, Plano e Relatórios', () => {
  for (const month of ['2026-05', '2026-06']) {
    const dashboard = route('/api/dashboard', month);
    const planoReport = route('/api/plano', month);
    const plano = planoReport.allocation;
    const end = month === '2026-06' ? today : `${month}-31`;
    const expense = -flowSum(month, 'despesa', end);
    assert.equal(dashboard.currentMonth, '2026-06');
    assert.equal(planoReport.income.received, flowSum(month, 'receita', end), month);
    assert.equal(planoReport.expenses.total, expense, month);
    assert.equal(plano.expenses.total, expense, month);
    assert.equal(dashboard.allocation.expenses.total, expense, month);
    // Mês fechado: a receita-base é a recebida. Mês em andamento: é a base dos
    // pilares (`pillarBase`, só receita recorrente), não o que já entrou — o
    // aluguel e o rendimento contam na receita do mês, não na base.
    const basis = month === '2026-06' ? planoReport.income.pillarBase : planoReport.income.received;
    assert.equal(plano.incomeBasis, basis, month);
  }
  const may = byMonth.get('2026-05');
  assert.equal(may.incomeEffective, route('/api/plano', '2026-05').income.received);
  assert.equal(may.totalExpenses, route('/api/plano', '2026-05').expenses.total);
  assert.equal(may.incomeEffective - may.totalExpenses,
    route('/api/dashboard', '2026-05').allocation.monthResult.result);
});

test('pagamento da fatura é transferência interna, no valor do cartão no fechamento', () => {
  const entries = buildLedger();
  for (const month of closedMonths.concat(['2026-06'])) {
    const invoice = route('/api/transacoes', month).transactions
      .find(transaction => /pagamento da fatura/i.test(transaction.description || ''));
    if (!invoice) continue;
    assert.equal(invoice.flowKind, 'interna');
    assert.equal(invoice.categoryName, null);
    assert.equal(invoice.transferAccount, 'Cartão Coral');
    const previous = month === '2026-06' ? '2026-05' : closedMonths[closedMonths.indexOf(month) - 1];
    if (!previous) continue;
    assert.equal(invoice.amount, balanceAt(entries, 'cartao', `${previous}-28`), month);
  }
});

test('holerite confere com o crédito do salário e com a página Holerite', () => {
  const holerite = route('/api/holerite');
  assert.equal(holerite.conference.items.length, 15);
  for (const item of holerite.conference.items) {
    assert.equal(item.status, 'ok', item.key);
    assert.equal(item.expected, item.credit.amount, item.key);
    assert.equal(item.difference, 0, item.key);
  }
  const latest = holerite.history[0];
  const credit = route('/api/transacoes', '2026-06').transactions
    .find(transaction => transaction.categoryName === '💼 Salário' && transaction.accountId === 'aurora');
  assert.equal(latest.net, credit.amount);
  assert.equal(holerite.latest.month, '2026-05');
});

test('agendamentos, recorrências e Projeção contam a mesma renda', () => {
  const agenda = route('/api/agendamentos');
  const twelveMonths = forecast.incomeSources.reduce((sum, source) =>
    sum + source.values.slice(forecast.inicioTotais).reduce((total, value) => total + value, 0), 0);
  assert.ok(Math.abs(agenda.monthlyIncome * 12 - twelveMonths) <= 12,
    `renda de 12 meses: agenda ${agenda.monthlyIncome * 12} vs projeção ${twelveMonths}`);
  // Cada despesa recorrente fixa dos agendamentos aparece na Análise de
  // recorrências com o mesmo valor mensal (o financiamento fica de fora: a
  // recorrência vê juros e seguro, o agendamento inclui a amortização).
  const recurring = route('/api/insights/recorrencias');
  for (const category of ['🩺 Plano de saúde', '🏫 Escola', '🏢 Condomínio']) {
    const item = recurring.active.find(entry => entry.category === category);
    const schedule = agenda.items.find(entry => entry.category === category);
    assert.ok(item, `${category} não está nas recorrências`);
    assert.ok(schedule, `${category} não está nos agendamentos`);
    assert.equal(schedule.amount, item.amount, category);
  }
});

test('patrimônio e reserva dos e-mails usam o mesmo livro', () => {
  const entries = buildLedger();
  assert.equal(publicFixtures.executive.netWorth.current, history.netWorthHistory['2026-05']);
  assert.equal(publicFixtures.big4.reserveHealth.currentBalance, balanceAt(entries, 'reserva', '2026-05-31'));
});

/** Campos de dinheiro do dataset, onde quer que estejam: centavos inteiros, sem fração. */
const MONEY_KEY = /(?:amount|amt|balance|cents|total|spent|budgeted|received|saldo|receita|despesa|income|expense|limit|shortfall|netWorth|aporte)$/i;
const NOT_MONEY = /(?:pct|rate|ratio|months|count|sort)/i;

function fractionalMoney(node, trail, out) {
  if (Array.isArray(node)) {
    node.forEach((item, index) => fractionalMoney(item, `${trail}[${index}]`, out));
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === 'number' && MONEY_KEY.test(key) && !NOT_MONEY.test(key) && !Number.isInteger(value)) {
        out.push(`${trail}.${key}=${value}`);
      }
      fractionalMoney(value, `${trail}.${key}`, out);
    }
  }
  return out;
}

test('todo valor monetário do dataset é centavo inteiro', () => {
  const found = fractionalMoney(publicFixtures, '', []);
  assert.deepEqual(found.slice(0, 5), [], `${found.length} valores com fração de centavo`);
  // A nota de 10 anos de Relatórios formata estes três valores.
  const horizon = history.horizonteLongo;
  for (const key of ['endValueCents', 'bandLowCents', 'bandHighCents']) assert.ok(Number.isInteger(horizon[key]), key);
});

test('Contas abre em Favoritas, com cartão, limite, dívidas com contrato e investimentos vinculados', () => {
  const contas = route('/api/contas', '2026-06');
  const ids = [...contas.accounts.onBudget, ...contas.accounts.offBudget].map(account => account.id);
  assert.ok(contas.favorites.length >= 2, 'a página precisa abrir na vista Favoritas');
  assert.ok(contas.favorites.every(id => ids.includes(id)));

  const card = contas.accounts.onBudget.find(account => account.isCreditCard);
  const limit = card.financialProfile.creditCard;
  assert.ok(limit.totalLimit > 0);
  assert.equal(limit.usedLimit + limit.availableLimit, limit.totalLimit);
  assert.equal(limit.usedLimit, -card.ledgerBalance, 'limite usado = razão do cartão, com as parcelas futuras');
  assert.equal(card.cardNumbers.reconciliation, null);
  assert.ok(card.cardNumbers.currentBill.amount > 0, 'fatura atual');
  assert.ok(card.bills.latest.totalAmount > 0, 'última fatura fechada');

  const debts = contas.debts.cards;
  assert.deepEqual(debts.map(debt => debt.accountId).sort(), ['credito', 'financ']);
  for (const debt of debts) {
    const { contract } = debt;
    assert.equal(debt.source, 'extrato', debt.accountId);
    assert.ok(contract.juros.taxa > 0 && contract.prestacao > 0 && contract.prazoRemanescente > 0, debt.accountId);
    assert.ok(debt.installments.length >= 12, `${debt.accountId}: parcelas pagas`);
    assert.equal(debt.installments[0].paidDate, contract.extratoEm, `${debt.accountId}: último extrato`);
    assert.equal(debt.reconciliation.difference, 0, `${debt.accountId}: extrato e razão`);
    assert.equal(debt.reconciliation.ledger, debt.balance, debt.accountId);
  }

  for (const investment of contas.investments) {
    const account = contas.accounts.offBudget.find(item => item.id === investment.accountId);
    assert.equal(investment.state, 'reconciled', investment.accountId);
    assert.ok(investment.linkedItems.length > 0, investment.accountId);
    assert.equal(investment.subtotalCents, account.balance, `${investment.accountId}: posições = saldo`);
  }
});

test('Dashboard: Reserva com liquidez confirmada e mês à frente coerente com o caixa', () => {
  const horizonte = route('/api/horizonte');
  assert.equal(horizonte.reserve.liquidity.state, 'confirmed');
  assert.equal(horizonte.reserve.liquidity.availableToday, horizonte.reserve.currentBalance);
  const ahead = horizonte.oneMonthAhead;
  const may = route('/api/contas', '2026-05').accounts.onBudget.reduce((sum, account) => sum + account.balance, 0);
  assert.equal(ahead.openingBalance, may, 'caixa de partida = contas do orçamento no fechamento de maio');
  // A família guarda na conta o mês seguinte: o caixa de 31/05 cobre a despesa projetada de junho.
  assert.ok(ahead.achieved, `caixa ${ahead.openingBalance} < despesa projetada ${ahead.projectedExpenses}`);
});

test('Plano: Gasto livre em todo mês fechado, pilares batendo com Relatórios', () => {
  for (const month of history.meses) {
    assert.ok(month.guiltFreeSpent > 0, `${month.month}: Gasto livre zerado`);
    assert.ok(month.guiltFreeSpent / month.incomeEffective < 0.4, `${month.month}: Gasto livre fora de escala`);
  }
  const plano = route('/api/plano', '2026-05');
  const may = byMonth.get('2026-05');
  assert.equal(plano.fixos.spent, may.fixedSpent);
  assert.equal(plano.guiltFree.spent, may.guiltFreeSpent);
  const groups = plano.guiltFree.groups.map(group => group.group);
  for (const group of ['🍽️ Comer fora', '🎉 Lazer', '🛍️ Compras']) assert.ok(groups.includes(group), group);
  assert.ok(plano.fixos.groups.some(group => group.group === '🛒 Mercado'));
  assert.ok(plano.fixos.groups.every(group => group.spent > 0), 'todo grupo Fixo tem gasto no mês fechado');
});

test('Orçado vs Realizado tem meses abaixo e meses acima do orçado', () => {
  const deltas = history.meses.map(month =>
    month.fixedSpent + month.guiltFreeSpent + month.otherSpent - month.fixedBudgeted - month.guiltFreeBudgeted);
  assert.ok(deltas.some(delta => delta < 0), 'nenhum mês abaixo do orçado');
  assert.ok(deltas.some(delta => delta > 0), 'nenhum mês acima do orçado');
});
