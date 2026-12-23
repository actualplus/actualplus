'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { moneyFlowView } = require('../web/dashboard-model.js');

/** Fluxo de despesa no shape de `fetchExpenseFlowForMonth`. */
function flow(spending, income = 900000) {
  return {
    income: [{ source: 'Salário', account: 'Conta', value: income }],
    spending,
    category: [],
    totals: { income, expense: spending.reduce((sum, row) => sum + row.value, 0) },
  };
}

test('fluxo do dinheiro: grupos, aportes e saldo fecham com a receita', () => {
  const view = moneyFlowView(flow([
    { group: '🏠 Moradia', groupKind: 'name', value: 300000 },
    { group: '🍽️ Alimentação', groupKind: 'name', value: 200000 },
    { group: '🚗 Transporte', groupKind: 'name', value: 100000 },
    { group: '❤️ Saúde', groupKind: 'name', value: 50000 },
    { group: '🎮 Lazer', groupKind: 'name', value: 40000 },
    { group: '🛍️ Compras', groupKind: 'name', value: 30000 },
    { group: 'Linha repetida', groupKind: 'name', value: 60000 },
    { group: 'Linha repetida', groupKind: 'name', value: 20000 },
  ], 965000), {
    monthResult: { income: 965000, expense: 800000 },
    allocation: { parcels: { investment: 90000, savings: 30000 } },
  });

  assert.ok(view);
  assert.equal(view.income, 965000);
  assert.equal(view.groups.length, 6, '5 maiores grupos + Outros');
  assert.equal(view.groups.filter(row => row.label === 'Outros').length, 1);
  assert.equal(view.groups.find(row => row.key === '["name","Linha repetida"]').value, 80000,
    'linhas do mesmo grupo somam uma vez');
  assert.deepEqual(view.contributions.map(row => [row.key, row.value]), [
    ['investment', 90000], ['savings', 30000],
  ]);
  assert.equal(view.unspent, 45000);
  assert.equal(view.deficit, 0);
  const soma = [...view.groups, ...view.contributions].reduce((sum, row) => sum + row.value, 0) + view.unspent;
  assert.equal(soma, view.income, 'as somas fecham com a receita do mês');
  assert.equal(new Set([...view.groups, ...view.contributions].map(row => row.key)).size,
    view.groups.length + view.contributions.length, 'nenhuma chave duplicada');
});

test('fluxo do dinheiro: grupo "Outros" real não vira uma segunda fatia Outros', () => {
  const view = moneyFlowView(flow([
    { group: '🏠 Moradia', groupKind: 'name', value: 300000 },
    { group: '🍽️ Alimentação', groupKind: 'name', value: 200000 },
    { group: '🚗 Transporte', groupKind: 'name', value: 100000 },
    { group: '❤️ Saúde', groupKind: 'name', value: 50000 },
    { group: '🎮 Lazer', groupKind: 'name', value: 40000 },
    { group: 'Outros', groupKind: 'name', value: 30000 },
    { group: '🛍️ Compras', groupKind: 'name', value: 20000 },
  ]), { monthResult: { income: 900000, expense: 740000 } });

  const outros = view.groups.filter(row => row.label === 'Outros');
  assert.equal(outros.length, 1);
  assert.equal(outros[0].value, 50000, 'o grupo real entra no agregado, sem duplicar a categoria');
});

test('fluxo do dinheiro: transferência não é destino de despesa', () => {
  const view = moneyFlowView(flow([
    { group: '🏠 Moradia', groupKind: 'name', value: 300000 },
    { group: '🔄 Xfers', groupKind: 'transfer', value: 100000 },
  ]), {
    monthResult: { income: 900000, expense: 300000 },
    allocation: { parcels: { investment: 100000, savings: 0 } },
  });

  assert.deepEqual(view.groups.map(row => row.label), ['🏠 Moradia']);
  assert.equal(view.contributions[0].value, 100000, 'o aporte entra uma vez, pela alocação');
  assert.equal(view.unspent, 500000);
});

test('fluxo do dinheiro: despesa acima da receita declara o déficit e ainda fecha', () => {
  const view = moneyFlowView(flow([
    { group: '🏠 Moradia', groupKind: 'name', value: 600000 },
    { group: '🍽️ Alimentação', groupKind: 'name', value: 300000 },
  ], 900000), { monthResult: { income: 900000, expense: 1000000, payroll: { total: 100000 } } });

  assert.equal(view.deficit, 100000);
  assert.equal(view.unspent, 0);
  assert.equal(view.inflow, 1000000);
  const soma = [...view.groups, ...view.contributions].reduce((sum, row) => sum + row.value, 0);
  assert.equal(soma, view.inflow, 'o déficit entra como fonte para o desenho fechar');
  assert.deepEqual(view.sources.map(row => row.label), ['Salário', 'Saiu do saldo']);
  assert.equal(view.incomeSources.reduce((sum, row) => sum + row.value, 0), view.income,
    'as fontes de receita fecham com a receita do mês; o déficit é fonte extra');
  assert.equal(view.groups.find(row => row.label === 'Despesas descontadas no holerite').value, 100000,
    'a diferença da folha entra como grupo, como no Destino');
});

test('fluxo do dinheiro: sem receita não há desenho', () => {
  assert.equal(moneyFlowView(null), null);
  assert.equal(moneyFlowView(flow([], 0)), null);
  assert.equal(moneyFlowView(flow([{ group: 'Casa', groupKind: 'name', value: 100 }], 0)), null);
});

/** `expenseFlow.income` como o servidor manda: uma linha por categoria|conta. */
function income(rows) {
  return rows.map(([source, value, account]) => ({ source, account: account || 'Conta', value }));
}

test('fluxo do dinheiro: fontes de receita somam contas diferentes da mesma categoria', () => {
  const entry = {
    income: income([['Salário', 600000, 'Conta'], ['Salário', 40000, 'Outra conta'], ['Freelance', 100000]]),
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 300000 }],
    totals: { income: 740000, expense: 300000 },
  };
  const view = moneyFlowView(entry, { monthResult: { income: 740000, expense: 300000 } });

  assert.deepEqual(view.incomeSources.map(row => [row.label, row.value]),
    [['Salário', 640000], ['Freelance', 100000]], 'mesma categoria soma as contas e ordena por valor');
  assert.equal(view.sources.length, 2, 'as duas categorias são as fontes do desenho');
  assert.equal(view.inflow, 740000);
  const destino = [...view.groups, ...view.contributions].reduce((sum, row) => sum + row.value, 0) + view.unspent;
  assert.equal(destino, view.inflow, 'as fontes por categoria fecham com os destinos');
});

test('fluxo do dinheiro: quatro maiores fontes e o resto em "Outras receitas"', () => {
  const rows = [['Salário', 500000], ['Freelance', 200000], ['Aluguel', 150000],
    ['Dividendos', 100000], ['Bônus', 50000], ['Vendas', 30000], ['Outras receitas', 20000]];
  const total = rows.reduce((sum, [, value]) => sum + Number(value), 0);
  const view = moneyFlowView({
    income: income(rows), spending: [], totals: { income: total, expense: 0 },
  }, { monthResult: { income: total, expense: 0 } });

  assert.deepEqual(view.incomeSources.map(row => row.label),
    ['Salário', 'Freelance', 'Aluguel', 'Dividendos', 'Outras receitas']);
  assert.equal(view.incomeSources.filter(row => row.label === 'Outras receitas').length, 1,
    'a categoria real "Outras receitas" não duplica a agregada');
  assert.equal(view.incomeSources.at(-1).value, 100000,
    'Bônus + Vendas + a categoria real entram no agregado');
  assert.equal(view.inflow, total);
});

test('fluxo do dinheiro: ajuste da folha entra como fonte e o Sankey fecha', () => {
  const view = moneyFlowView({
    income: income([['Salário', 100000]]),
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 30000 }],
    totals: { income: 100000, expense: 30000 },
  }, { monthResult: { income: 130000, expense: 30000 } });

  assert.deepEqual(view.incomeSources.map(row => [row.label, row.value]),
    [['Salário', 100000], ['Salário (descontos do holerite)', 30000]],
    'sem salário identificável, a diferença vira uma fonte de RECEITA, não "Despesas descontadas no holerite"');
  assert.equal(view.sources.reduce((sum, row) => sum + row.value, 0), 130000, 'fontes = receita do mês');
  const destino = [...view.groups, ...view.contributions].reduce((sum, row) => sum + row.value, 0) + view.unspent;
  assert.equal(destino, view.inflow, 'o desenho fecha com o ajuste de folha');
});

test('fluxo do dinheiro: ajuste da folha soma ao salário bruto quando a categoria é identificável', () => {
  const view = moneyFlowView({
    income: [
      { source: 'Salário', account: 'Conta', value: 100000, salary: true },
      { source: 'Freelance', account: 'Conta', value: 20000 },
    ],
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 30000 }],
    totals: { income: 120000, expense: 30000 },
  }, { monthResult: { income: 135000, expense: 30000 } });

  assert.deepEqual(view.incomeSources.map(row => [row.label, row.value]),
    [['Salário', 115000], ['Freelance', 20000]],
    'o ajuste da folha (bruto − líquido) entra no nó do salário, que passa a aparecer bruto');
  assert.equal(view.incomeSources.some(row => row.label === 'Despesas descontadas no holerite'), false,
    'desconto de folha não é fonte de receita');
  assert.equal(view.sources.reduce((sum, row) => sum + row.value, 0), 135000, 'fontes = receita do mês');
  const destino = [...view.groups, ...view.contributions].reduce((sum, row) => sum + row.value, 0) + view.unspent;
  assert.equal(destino, view.inflow, 'o desenho continua fechando');
});

test('fluxo do dinheiro: salário identificável mantém fatia própria mesmo fora das quatro maiores', () => {
  const view = moneyFlowView({
    income: [
      { source: 'Salário', account: 'Conta', value: 100000, salary: true },
      { source: 'Freelance', account: 'Conta', value: 200000 },
      { source: 'Aluguel', account: 'Conta', value: 150000 },
      { source: 'Dividendos', account: 'Conta', value: 120000 },
      { source: 'Bônus', account: 'Conta', value: 110000 },
    ],
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 30000 }],
    totals: { income: 680000, expense: 30000 },
  }, { monthResult: { income: 680000, expense: 30000 } });

  assert.deepEqual(view.incomeSources.map(row => row.label),
    ['Salário', 'Freelance', 'Aluguel', 'Dividendos', 'Outras receitas']);
  assert.equal(view.incomeSources.find(row => row.label === 'Salário').value, 100000,
    'o salário não é diluído em "Outras receitas"');
  assert.equal(view.incomeSources.at(-1).value, 110000, 'quem ficou de fora entra no agregado');
  assert.equal(view.inflow, 680000);
});

test('fluxo do dinheiro: uma só fonte de receita segue sozinha no desenho', () => {
  const view = moneyFlowView({
    income: income([['Salário', 500000]]),
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 200000 }],
    totals: { income: 500000, expense: 200000 },
  }, { monthResult: { income: 500000, expense: 200000 } });

  assert.equal(view.incomeSources.length, 1);
  assert.equal(view.sources.length, 1, 'sem nó central quando não há mais de uma fonte');
  assert.equal(view.sources[0].label, 'Salário');
});

test('fluxo do dinheiro: categoria de receita negativa ou zero não vira fonte', () => {
  const view = moneyFlowView({
    income: income([['Salário', 100000], ['Estorno de receita', -20000], ['Zerada', 0]]),
    spending: [{ group: '🏠 Moradia', groupKind: 'name', value: 40000 }],
    totals: { income: 80000, expense: 40000 },
  }, { monthResult: { income: 80000, expense: 40000 } });

  assert.equal(view.incomeSources.some(row => row.label === 'Estorno de receita' || row.label === 'Zerada'), false);
  assert.ok(view.sources.every(row => row.value > 0), 'nenhuma fonte negativa no Sankey');
  assert.equal(view.inflow, 80000);
  const destino = [...view.groups, ...view.contributions].reduce((sum, row) => sum + row.value, 0) + view.unspent;
  assert.equal(destino, view.inflow, 'o estorno de receita encolhe as fontes e o desenho fecha');
});

test('fluxo do dinheiro: estorno em outra conta abate o grupo antes de filtrar destinos', () => {
  const view = moneyFlowView(flow([
    { group: '🛍️ Compras', groupKind: 'name', account: 'Cartão', value: 30000 },
    { group: '🛍️ Compras', groupKind: 'name', account: 'Conta', value: -10000 },
    { group: '🏠 Moradia', groupKind: 'name', account: 'Conta', value: 100000 },
    { group: '🎮 Lazer', groupKind: 'name', account: 'Cartão', value: 5000 },
    { group: '🎮 Lazer', groupKind: 'name', account: 'Conta', value: -8000 },
  ], 500000), { monthResult: { income: 500000 } });

  assert.ok(view);
  assert.equal(view.groups.find(row => row.key === '["name","🛍️ Compras"]').value, 20000);
  assert.equal(view.groups.some(row => row.key === '["name","🎮 Lazer"]'), false, 'saldo líquido <= 0 não é destino');
  assert.equal(view.unspent, 383000, 'o estorno líquido de Lazer (R$ 30) volta ao caixa');
  assert.equal(view.refunds, 3000);
  assert.equal(view.deficit, 0);
  const soma = [...view.groups, ...view.contributions].reduce((sum, row) => sum + row.value, 0) + view.unspent;
  assert.equal(soma, view.inflow, 'destinos fecham com as fontes (receita + estornos)');
});

test('fluxo do dinheiro: principal do consignado é destino próprio e o não gasto bate com o caixa', () => {
  const view = moneyFlowView(flow([
    { group: '🏠 Moradia', groupKind: 'name', value: 40000 },
  ], 100000), { monthResult: { income: 100000, expense: 40000, consignadoPrincipal: 20000 } });

  assert.equal(view.contributions.find(row => row.key === 'consignado').value, 20000);
  assert.equal(view.unspent, 40000, 'receita 1000 − despesa 400 − principal 200');
  const soma = [...view.groups, ...view.contributions].reduce((sum, row) => sum + row.value, 0) + view.unspent;
  assert.equal(soma, view.income);
});

test('fluxo do dinheiro: consignado sem composição é destino próprio, fora da amortização, e sai do caixa', () => {
  const view = moneyFlowView(flow([
    { group: '🏠 Moradia', groupKind: 'name', value: 40000 },
  ], 100000), { monthResult: { income: 100000, expense: 40000, consignadoPrincipal: 0, consignadoSemComposicao: 20000 } });

  assert.equal(view.contributions.some(row => row.key === 'consignado'), false);
  const unknown = view.contributions.find(row => row.key === 'consignadoUnknown');
  assert.equal(unknown.value, 20000);
  assert.match(unknown.note, /extrato do contrato/);
  assert.equal(view.unspent, 40000);
});

test('fluxo do dinheiro: déficit conta o principal e resgate líquido devolve caixa', () => {
  const deficit = moneyFlowView(flow([
    { group: '🏠 Moradia', groupKind: 'name', value: 90000 },
  ], 100000), { monthResult: { income: 100000, expense: 90000, consignadoPrincipal: 20000 } });
  assert.equal(deficit.deficit, 10000);
  assert.equal(deficit.unspent, 0);

  // caixa = 1000 − 400 − (−100 aporte líquido) = 700
  const resgate = moneyFlowView(flow([
    { group: '🏠 Moradia', groupKind: 'name', value: 40000 },
  ], 100000), {
    monthResult: { income: 100000, expense: 40000 },
    allocation: { parcels: { investment: -10000, savings: 0 } },
  });
  assert.equal(resgate.unspent, 70000);
});

const total = rows => rows.reduce((sum, row) => sum + row.value, 0);

/** Os 3 achados da revisão + casos-limite: fontes = destinos e não gasto = caixa. */
/** @type {Array<{nome: string, rows: Array<[string, number]>, income: number, aportes: number, principal?: number, parcels?: {investment: number, savings: number}, esperado: Record<string, number>}>} */
const CASOS = [
  { nome: 'achado 1: estorno líquido maior que o gasto do grupo',
    rows: [['Moradia', 40000], ['Compras', 10000], ['Compras', -20000]],
    income: 100000, aportes: 0, esperado: { unspent: 70000, refunds: 10000, deficit: 0, withdrawal: 0 } },
  { nome: 'achado 2: resgate sem aportes positivos',
    rows: [['Moradia', 40000]], income: 100000, aportes: -10000,
    esperado: { unspent: 70000, refunds: 0, deficit: 0, withdrawal: 10000 } },
  { nome: 'achado 3: consignado',
    rows: [['Moradia', 40000]], income: 100000, aportes: 0, principal: 20000,
    esperado: { unspent: 40000, refunds: 0, deficit: 0, withdrawal: 0 } },
  { nome: 'resgate maior que o aporte de um dos lados',
    rows: [['Moradia', 40000]], income: 100000, aportes: -5000, parcels: { investment: 8000, savings: -13000 },
    esperado: { unspent: 65000, refunds: 0, deficit: 0, withdrawal: 5000 } },
  { nome: 'resgate menor que o aporte positivo',
    rows: [['Moradia', 40000]], income: 100000, aportes: 5000, parcels: { investment: 15000, savings: -10000 },
    esperado: { unspent: 55000, refunds: 0, deficit: 0, withdrawal: 0 } },
  { nome: 'déficit com estorno e resgate',
    rows: [['Moradia', 150000], ['Lazer', -5000]], income: 100000, aportes: -10000, principal: 5000,
    esperado: { unspent: 0, refunds: 5000, deficit: 40000, withdrawal: 10000 } },
  { nome: 'só receita', rows: [], income: 100000, aportes: 0,
    esperado: { unspent: 100000, refunds: 0, deficit: 0, withdrawal: 0 } },
  { nome: 'aportes sem alocação detalhada',
    rows: [['Moradia', 40000]], income: 100000, aportes: 30000,
    esperado: { unspent: 30000, refunds: 0, deficit: 0, withdrawal: 0 } },
];

for (const caso of CASOS) {
  test(`fluxo do dinheiro conserva: ${caso.nome}`, () => {
    const spending = caso.rows.map(([group, value]) => ({ group, groupKind: 'name', value }));
    const principal = caso.principal || 0;
    const expense = spending.reduce((sum, row) => sum + row.value, 0);
    // Mesma conta de `_monthResultSummary`.
    const cash = caso.income - expense - caso.aportes - principal;
    const view = moneyFlowView(flow(spending, caso.income), {
      monthResult: { income: caso.income, expense, aportes: caso.aportes, consignadoPrincipal: principal, cash },
      allocation: caso.parcels ? { parcels: caso.parcels } : null,
    });

    assert.equal(view.unspent, Math.max(0, cash), 'não gasto = caixa de _monthResultSummary');
    assert.equal(view.deficit, Math.max(0, -cash));
    assert.equal(view.refunds, caso.esperado.refunds);
    assert.equal(view.withdrawal, caso.esperado.withdrawal);
    assert.equal(view.unspent, caso.esperado.unspent);
    assert.equal(view.deficit, caso.esperado.deficit);
    const destinos = total(view.groups) + total(view.contributions) + view.unspent;
    assert.equal(total(view.sources), destinos, 'fontes = destinos');
    assert.equal(view.inflow, destinos, 'o total de layout é o total comum');
    assert.ok(view.sources.every(row => row.value > 0) && view.groups.every(row => row.value > 0));
  });
}

test('fluxo do dinheiro: mês vazio e sem receita não desenham', () => {
  assert.equal(moneyFlowView(flow([], 0), { monthResult: { income: 0, expense: 0, aportes: 0 } }), null);
});

test('fluxo do dinheiro: diferença sem holerite não leva o rótulo de folha', () => {
  const view = moneyFlowView(flow([
    { group: '🏠 Moradia', groupKind: 'name', value: 100000 },
  ], 200000), { monthResult: { income: 200000, expense: 150000, payroll: null } });
  assert.equal(view.groups.some(row => row.label === 'Despesas descontadas no holerite'), false);
  assert.equal(view.groups.find(row => row.label === 'Outros').value, 50000);
});
