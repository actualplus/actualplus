'use strict';
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLocaleContext } = require('../lib/i18n.js');
const { fmtPlain } = require('../email/theme.js');
const { annualReviewFixture } = require('./_annual-review-fixture.js');
const { annualReadingFacts, buildAnnualReviewDocument, generateAnnualReviewReading } = require('../email/annual-review.js');

const flatten = html => html.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ');
const plain = text => text.replace(/\s+/g, ' ');
const both = doc => [plain(flatten(doc.html)), plain(doc.text)];
const money = cents => plain(fmtPlain(cents));
const regex = text => text.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&');
const ordered = (text, phrases) => {
  let cursor = -1;
  for (const phrase of phrases) {
    const next = text.indexOf(phrase, cursor + 1);
    assert.ok(next > cursor, 'Trecho ausente ou fora de ordem: ' + phrase);
    cursor = next;
  }
};

test('exibe as seções do ano em ordem, com centavos iguais nas tabelas HTML e texto', () => {
  const annual = annualReviewFixture();
  const document = buildAnnualReviewDocument(annual);
  assert.equal(annual.result.income - annual.result.expense, annual.result.result);
  const categories = annual.expenses.groups.flatMap(group => group.categories);
  assert.equal(categories.length, 61);
  assert.equal(categories.reduce((sum, row) => sum + row.total, 0), annual.result.expense);
  assert.equal(document.subject, 'Revisão anual · 2024');
  for (const body of both(document)) {
    ordered(body, ['Aumento do salário base', 'Superávit do ano', 'Cheque especial', 'Leitura do ano',
      'Para onde foi a receita', 'Receita e despesa mês a mês', 'Mudanças no holerite', 'Para onde foi o aumento',
      'Recebido pelo holerite no ano', 'Destino da despesa', 'Despesas por categoria', 'Orçado × realizado',
      'Categorias que mais passaram', 'Quanto custou dever', 'Saúde financeira e boas práticas',
      'Patrimônio nas mesmas contas', 'Transferências', 'Conquistas do ano', 'Números para 2025']);
    for (const row of annual.months) {
      const month = body.match(new RegExp(`${regex(money(row.income))}(?: ·)? ${regex(money(row.expense))}(?: ·)? [+-]?${regex(money(row.result))}`));
      assert.ok(month, 'Resultado mensal e valores exatos: ' + row.month);
      if (row.result < 0) assert.ok(month[0].endsWith(money(row.result)));
    }
    for (const row of categories) {
      const category = body.slice(body.indexOf('Despesas por categoria')).match(
        new RegExp(`${regex(row.name)} (?:· )?.{1,24}?${regex(money(row.monthlyAverage))}(?: ·)? ${regex(money(row.total))}`));
      assert.ok(category, 'Média e total da categoria: ' + row.name);
    }
    for (const cents of [annual.result.cash, annual.result.income, annual.result.expense, annual.result.result,
      annual.payroll.start.gross, annual.payroll.finish.gross, annual.payroll.bridge.cash,
      annual.debt.cost.total, annual.debt.cost.dailyAverage, annual.wealth.closing, annual.wealth.change,
      annual.transfers.loans.in, annual.transfers.loans.out]) assert.ok(body.includes(money(cents)), money(cents));
    assert.match(body, /↑ Acima/);
    assert.match(body, /↓ Abaixo/);
    assert.match(body, /✓ Dentro/);
    assert.doesNotMatch(body, /para comparação|Viagens a trabalho/);
  }
});

test('separa orçamento nominal da diferença ante o limite e mostra só as cinco maiores categorias', () => {
  const annual = annualReviewFixture();
  const categories = annual.budget.expense.groups.flatMap(group => group.categories);
  const top = categories.filter(item => item.actual > item.comparisonLimit)
    .sort((a, b) => (b.actual - b.comparisonLimit) - (a.actual - a.comparisonLimit));
  for (const body of both(buildAnnualReviewDocument(annual))) {
    const section = body.slice(body.indexOf('Categorias que mais passaram'), body.indexOf('Quanto custou dever'));
    ordered(section, top.slice(0, 5).map(item => item.name));
    assert.ok(!section.includes(top[5].name));
    for (const item of top.slice(0, 5)) {
      for (const value of [item.budgeted, item.actual, item.actual - item.comparisonLimit]) assert.ok(section.includes(money(value)));
    }
  }
});

test('prioriza o crédito com mais juros observados, depois a receita regular e depois a reserva', () => {
  const annual = annualReviewFixture();
  for (const body of both(buildAnnualReviewDocument(annual))) {
    const priorities = body.slice(body.indexOf('Números para 2025'));
    ordered(priorities, ['Priorizar o crédito', 'Juros de cheque especial e atraso', money(901_973),
      'Fechar o mês com a receita regular', money(Math.round((annual.result.expense - annual.result.regularIncome) / 12)),
      'Reforçar a reserva', money(Math.round(annual.health.reserve.denominator - annual.health.reserve.numerator))]);
    assert.doesNotMatch(priorities, /Juros de empréstimo/);
  }
  const improved = annualReviewFixture({ noDebt: true });
  improved.result.regularIncome = improved.result.expense;
  improved.health.reserve.status = 'within';
  for (const body of both(buildAnnualReviewDocument(improved))) assert.doesNotMatch(body, /Números para 2025/);
});

test('ano vazio continua legível, sem valores fictícios nem chamada de IA', async () => {
  const annual = annualReviewFixture({ empty: true });
  for (const body of both(buildAnnualReviewDocument(annual))) {
    assert.match(body, /Ainda não há lançamentos no período/);
    assert.doesNotMatch(body, /R\$|Para onde|Leitura do ano|Saúde financeira e boas práticas/);
  }
  assert.equal(annualReadingFacts(annual), '');
  assert.equal(await generateAnnualReviewReading(annual), null);
});

test('ano parcial sem holerite, dívida ou orçamento só mostra os meses observados', () => {
  const annual = annualReviewFixture({ late: true, noPayroll: true, noDebt: true });
  for (const body of both(buildAnnualReviewDocument(annual))) {
    assert.match(body, /prévia até 30\/10\/2024/);
    assert.match(body, /histórico deste ano começa em Jul\/2024/);
    const months = body.slice(body.indexOf('Receita e despesa mês a mês'), body.indexOf('Destino da despesa'));
    ordered(months, ['Jul/2024', 'Ago/2024', 'Set/2024', 'Out/2024']);
    assert.doesNotMatch(months, /Jan\/2024|Nov\/2024/);
    assert.match(body, /Despesa de demonstração 1 (?:· )?— (?:· )?R\$/);
    assert.doesNotMatch(body, /Mudanças no holerite|Orçado × realizado|Quanto custou dever|Priorizar o crédito|Fechar o mês com a receita regular/);
  }
});

test('patrimônio parcial avisa conta sem cotação e aceita comparação quando há resumo anterior', () => {
  const annual = annualReviewFixture({ unquoted: true });
  const previous = { ...annualReviewFixture({ noPayroll: true }), year: annual.year - 1 };
  for (const body of both(buildAnnualReviewDocument(annual, undefined, { previous }))) {
    assert.match(body, /Patrimônio com cotação disponível/);
    assert.match(body, /Sem cotação para Conta de teste USD\. O saldo ficou fora/);
    assert.doesNotMatch(body, /Conta de teste USD[^.]*R\$/);
    assert.match(body, /Resultado de 2023 para comparação/);
  }
  for (const body of both(buildAnnualReviewDocument(annual, undefined, { previous: { ...previous, year: 2020 } }))) {
    assert.doesNotMatch(body, /para comparação/);
  }
});

test('a leitura reaproveita a validação do Executivo e tem alternativa com os mesmos fatos em inglês', () => {
  const annual = annualReviewFixture();
  const context = createLocaleContext('en');
  const reading = annualReadingFacts(annual, context).split('\n')[0];
  const document = buildAnnualReviewDocument(annual, undefined, { context, reading });
  assert.equal(document.subject, 'Annual review · 2024');
  assert.match(document.html, /lang="en"/);
  assert.equal(document.text.split('Year in review\n')[1].split('\n\n')[0], reading);
  const invalid = buildAnnualReviewDocument(annual, undefined, { context, reading: 'Income was R$ 17.17.' });
  for (const body of both(invalid)) {
    assert.match(body, /The largest spending group/);
    assert.doesNotMatch(body, /17\.17|Revisão anual/);
  }
});

test('escapa nomes de contas e categorias e mantém todo o conteúdo no texto', () => {
  const annual = annualReviewFixture({ unquoted: true });
  annual.wealth.unquotedAccounts = ['<img src=x> USD'];
  annual.expenses.groups[0].categories[0].name = '<script>categoria</script>';
  const { html, text } = buildAnnualReviewDocument(annual);
  assert.match(html, /&lt;img src=x&gt; USD/);
  assert.match(html, /&lt;script&gt;categoria&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<img src=x>|<script>/);
  assert.match(text, /<img src=x> USD/);
});

const categoryRow = (name, firstHalf, secondHalf) => {
  const total = firstHalf + secondHalf;
  return { id: name, name, total, monthlyAverage: Math.round(total / 12), firstHalf, secondHalf,
    difference: secondHalf - firstHalf, reason: null };
};
const expenseGroup = (name, categories) => {
  const total = categories.reduce((sum, row) => sum + row.total, 0);
  const firstHalf = categories.reduce((sum, row) => sum + row.firstHalf, 0);
  const secondHalf = categories.reduce((sum, row) => sum + row.secondHalf, 0);
  return { id: name, name, total, monthlyAverage: Math.round(total / 12), firstHalf, secondHalf,
    difference: secondHalf - firstHalf, reason: null, categories };
};

test('prioriza cheque especial e atraso antes de empréstimo mesmo com menos juros em reais', () => {
  const annual = annualReviewFixture();
  annual.debt.cost.byNature = [
    { id: 'jurosConta', total: 12_345 },
    { id: 'jurosEmprestimo', total: 9_008_765 },
    { id: 'iof', total: 1_000 },
  ];
  for (const body of both(buildAnnualReviewDocument(annual))) {
    const priorities = body.slice(body.indexOf('Números para 2025'));
    ordered(priorities, ['Priorizar o crédito mais caro', 'Juros de cheque especial e atraso', money(12_345)]);
    assert.doesNotMatch(priorities, /Juros de empréstimo/);
  }
});

test('prioriza empréstimo quando não houve custo no cheque especial', () => {
  const annual = annualReviewFixture();
  annual.debt.cost.byNature = [
    { id: 'jurosConta', total: 0 },
    { id: 'jurosEmprestimo', total: 505_007 },
  ];
  for (const body of both(buildAnnualReviewDocument(annual))) {
    const priorities = body.slice(body.indexOf('Números para 2025'));
    ordered(priorities, ['Priorizar o crédito mais caro', 'Juros de empréstimo', money(505_007)]);
    assert.doesNotMatch(priorities, /Juros de cheque especial e atraso/);
  }
});

test('mostra o aumento do primeiro ao último salário base do ano e mantém cada reajuste', () => {
  const annual = annualReviewFixture();
  annual.payroll.raises = [
    { month: '2024-06', component: 'Salário base', from: 1_000_000, to: 1_030_000 },
    { month: '2024-10', component: 'Salário base', from: 1_030_000, to: 1_081_500 },
  ];
  for (const body of both(buildAnnualReviewDocument(annual))) {
    const top = body.slice(0, body.indexOf('Leitura do ano'));
    assert.ok(top.includes(`${money(1_000_000)} → ${money(1_081_500)}`));
    assert.match(top, /\+8,2%/);
    assert.ok(top.includes('+R$ 815,00'));
    const payroll = body.slice(body.indexOf('Mudanças no holerite'), body.indexOf('Para onde foi o aumento'));
    ordered(payroll, [money(1_000_000), money(1_030_000), money(1_081_500)]);
  }
});

test('desconta do destaque a redução do salário base no ano', () => {
  const top = rows => both(buildAnnualReviewDocument({ ...annualReviewFixture(), payroll: {
    ...annualReviewFixture().payroll, raises: rows.map(([month, from, to]) => ({ month, component: 'Salário base', from, to })),
  } })).map(body => body.slice(0, body.indexOf('Leitura do ano')));
  for (const body of top([['2025-06', 1_000_000, 1_200_000], ['2025-12', 1_200_000, 1_100_000]])) {
    assert.ok(body.includes(`${money(1_000_000)} → ${money(1_100_000)}`));
    assert.match(body, /\+10,0%/);
  }
  for (const body of top([['2025-06', 1_000_000, 1_200_000], ['2025-12', 1_200_000, 900_000]])) {
    assert.doesNotMatch(body, /Aumento do salário base/);
  }
  // Mês sem a rubrica (zero) não é o começo nem o fim da comparação.
  for (const body of top([['2025-02', 0, 1_000_000], ['2025-06', 1_000_000, 1_050_000], ['2025-12', 1_050_000, 0]])) {
    assert.ok(body.includes(`${money(1_000_000)} → ${money(1_050_000)}`));
  }
});

test('omite linhas zeradas no ano nas categorias', () => {
  const annual = annualReviewFixture();
  const zero = { id: 'z', name: 'Categoria sem movimento', total: 0, monthlyAverage: 0, firstHalf: 0, secondHalf: 0,
    difference: 0, reason: null };
  annual.expenses.groups[0].categories.push(zero);
  annual.expenses.groups.push({ id: 'gz', name: 'Grupo sem movimento', total: 0, monthlyAverage: 0, firstHalf: 0,
    secondHalf: 0, difference: 0, reason: null,
    categories: [{ ...zero, id: 'z2', name: 'Categoria do grupo zerado' }] });
  for (const body of both(buildAnnualReviewDocument(annual))) {
    assert.doesNotMatch(body, /Categoria sem movimento|Grupo sem movimento|Categoria do grupo zerado/);
  }
});

test('grupo com uma única categoria de mesmo nome vira uma linha', () => {
  const annual = annualReviewFixture();
  const categories = [categoryRow('Categoria única', 400_000, 600_000)];
  annual.expenses.groups.push(expenseGroup('Categoria única', categories));
  annual.expenses.total += categories[0].total;
  for (const body of both(buildAnnualReviewDocument(annual))) {
    const section = body.slice(body.indexOf('Despesas por categoria'), body.indexOf('Orçado × realizado'));
    assert.equal(section.split('Categoria única').length - 1, 1);
  }
});

test('colore a variação só fora de ±25% e corta categorias abaixo de R$ 1.000 no ano', () => {
  const annual = annualReviewFixture();
  const rows = [
    categoryRow('Exatamente mais 25', 400_000, 500_000),
    categoryRow('Acima de mais 25', 400_000, 600_000),
    categoryRow('Exatamente menos 25', 400_000, 300_000),
    categoryRow('Abaixo de menos 25', 400_000, 200_000),
    categoryRow('Abaixo do corte', 10_000, 89_999),
    categoryRow('No corte', 40_000, 60_000),
  ];
  annual.expenses.groups = [expenseGroup('Grupo limites', rows)];
  annual.expenses.total = rows.reduce((sum, row) => sum + row.total, 0);
  const document = buildAnnualReviewDocument(annual);
  const html = document.html;
  const rowHtml = label => {
    const start = html.indexOf(label);
    assert.ok(start >= 0, label);
    return html.slice(start, html.indexOf('</tr>', start));
  };
  assert.match(rowHtml('Exatamente mais 25'), />\+25%/);
  assert.doesNotMatch(rowHtml('Exatamente mais 25'), /color:#fcd34d/);
  assert.match(rowHtml('Acima de mais 25'), /color:#fcd34d[^>]*>\+50%/);
  assert.match(rowHtml('Exatamente menos 25'), />−25%/);
  assert.doesNotMatch(rowHtml('Exatamente menos 25'), /color:#4ade80/);
  assert.match(rowHtml('Abaixo de menos 25'), /color:#4ade80[^>]*>−50%/);
  assert.match(rowHtml('Abaixo do corte'), />—</);
  assert.match(rowHtml('No corte'), /color:#fcd34d[^>]*>\+50%/);
  const lines = document.text.split('\n');
  const variation = label => lines.find(line => line.startsWith(label + ' · ')).split(' · ')[1];
  assert.equal(variation('Exatamente mais 25'), '+25%');
  assert.equal(variation('Acima de mais 25'), '+50%');
  assert.equal(variation('Exatamente menos 25'), '−25%');
  assert.equal(variation('Abaixo de menos 25'), '−50%');
  assert.equal(variation('Abaixo do corte'), '—');
  assert.equal(variation('No corte'), '+50%');
  for (const body of both(document)) {
    assert.match(body, /Amarelo: subiu acima de \+25% no 2º semestre/);
    assert.match(body, /abaixo de R\$ 1\.000 no ano/);
  }
});

test('compara os semestres pela média mensal quando têm números diferentes de meses', () => {
  const annual = annualReviewFixture();
  annual.months = annual.months.map(row => row.month < '2024-04' ? { month: row.month, result: null } : row);
  annual.expenses.groups = [expenseGroup('Grupo parcial', [
    categoryRow('Aluguel estável', 300_000, 600_000), categoryRow('Subiu de fato', 300_000, 900_000),
  ])];
  const document = buildAnnualReviewDocument(annual);
  const variation = label => document.text.split('\n').find(line => line.startsWith(label + ' · ')).split(' · ')[1];
  assert.equal(variation('Aluguel estável'), '0%');
  assert.equal(variation('Subiu de fato'), '+50%');
  const start = document.html.indexOf('Aluguel estável');
  assert.doesNotMatch(document.html.slice(start, document.html.indexOf('</tr>', start)), /#fcd34d|#4ade80/);
});

test('a nota do ajuste de crédito usa o mesmo sinal da linha', () => {
  const annual = annualReviewFixture();
  annual.payroll.bridge = { ...annual.payroll.bridge, gross: 100_000, cash: 70_000, creditAdjustment: 30_000,
    destinations: { imposto: 0, previdencia: 0, consignado: 0, outro: 30_000 } };
  for (const body of both(buildAnnualReviewDocument(annual))) {
    assert.match(body, /incluem −R\$\s300,00 em ajustes de crédito/);
  }
});

test('nunca mostra porcentagem negativa zerada', () => {
  const annual = annualReviewFixture();
  const rows = [categoryRow('Quase zero', 10_000_000, 9_999_000)];
  annual.expenses.groups = [expenseGroup('Grupo zero', rows)];
  annual.expenses.total = rows.reduce((sum, row) => sum + row.total, 0);
  annual.health.expenses = { ...annual.health.expenses, value: -0.0001 };
  const document = buildAnnualReviewDocument(annual);
  const line = document.text.split('\n').find(item => item.startsWith('Quase zero · '));
  assert.equal(line.split(' · ')[1], '0%');
  for (const body of both(document)) {
    assert.doesNotMatch(body, /−0(?:[.,]0+)?%/);
  }
});

test('omite grupo zerado nas duas colunas do orçado', () => {
  const annual = annualReviewFixture();
  const zeroGroup = { id: 'gz', name: 'Grupo orçado zerado', budgeted: 0, actual: 0, comparisonLimit: 0,
    monthsCompared: 12, monthsWithin: 12, reason: null, categories: [] };
  annual.budget.income.groups.push(zeroGroup);
  annual.budget.expense.groups.push({ ...zeroGroup, id: 'gz2', name: 'Grupo despesa zerado' });
  for (const body of both(buildAnnualReviewDocument(annual))) {
    const section = body.slice(body.indexOf('Orçado × realizado'), body.indexOf('Quanto custou dever'));
    assert.ok(section.length > 0);
    assert.doesNotMatch(section, /Grupo orçado zerado|Grupo despesa zerado/);
  }
});

test('cartão do cheque especial mostra de quantos dias do período', () => {
  const annual = annualReviewFixture();
  for (const body of both(buildAnnualReviewDocument(annual))) {
    const top = body.slice(0, body.indexOf('Leitura do ano'));
    assert.match(top, /107 dias/);
    assert.ok(top.includes('de 366 no período'));
  }
});

test('percentuais usam as casas de cada bloco e o cabeçalho alinha à primeira coluna', () => {
  const document = buildAnnualReviewDocument(annualReviewFixture());
  for (const body of both(document)) {
    assert.doesNotMatch(body, /\d,\d{2}%/);
    assert.match(body, /50% a 60%/);
    assert.doesNotMatch(body, /0,00 meses/);
  }
  const htmlPlain = plain(flatten(document.html));
  assert.match(htmlPlain, /\d,\d%/);
  const destination = htmlPlain.slice(htmlPlain.indexOf('Destino da despesa'), htmlPlain.indexOf('Despesas por categoria'));
  assert.doesNotMatch(destination, /\d,\d%/);
  assert.match(document.html, /<th scope="col" style="padding:5px 0;text-align:left;/);
  assert.doesNotMatch(document.html, /<th scope="col" style="padding:5px 0 5px 4px;text-align:left;/);
  assert.match(document.html, /<tr style="font-weight:bold;background:#[0-9a-f]+"><td[^>]*>Total<\/td>/);
});

test('inclui viagens e links nas mesmas seções no HTML e no texto', () => {
  const annual = annualReviewFixture({ workTrips: true });
  const publicUrl = 'https://actual.example.com';
  const document = buildAnnualReviewDocument(annual, undefined, { publicUrl });
  for (const body of both(document)) {
    ordered(body, ['Despesas por categoria', 'Ver despesas por categoria', 'Viagens a trabalho',
      'Diárias recebidas', money(300_013), 'Reembolso de transporte', money(40_011),
      'Gasto nas viagens (bruto)', money(120_007), 'Saldo das viagens no ano', money(220_017),
      'Orçado × realizado', 'Quanto custou dever', 'Ver dívidas em Contas', 'Números para 2025',
      'Abrir Projeção', 'Abrir relatório de 2024']);
  }
  for (const path of ['/relatorios?month=2024-12#rel-grade', '/contas#cnt-debts', '/forecast',
    '/relatorios?month=2024-12']) {
    assert.ok(document.html.includes(`href="${publicUrl}${path}"`));
    assert.ok(document.text.includes(publicUrl + path));
  }
  const privateDocument = buildAnnualReviewDocument(annual);
  assert.doesNotMatch(privateDocument.html, /<a\b/i);
  assert.doesNotMatch(privateDocument.text, /https?:\/\/|Abrir relatório/);
});
