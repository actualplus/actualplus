'use strict';
// A receita da folha aparece pela origem (vencimentos menos tributos); os descontos
// em folha detalham só o destino. Banco e holerites sintéticos.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rub, slip, doc, mensal, plr, comCompensacao, report, gradeOf } = require('./_grade-holerite-fixture.js');

const item = (codigo, tipo, valor, natureza, descricao) =>
  ({ ...rub(codigo, tipo, valor, natureza), descricao });
const PREVIDENCIA = [{ id: 'inv', rotulo: 'Previdência', papel: 'previdencia' }];

// Vencimentos 3.400.000; tributos 790.000; descontos em folha 1.008.000; líquido 1.602.000.
const salario = () => slip('mensal', '2026-08-30', [
  item('v1', 'vencimento', 2_000_000, 'provento', 'Salário base'),
  item('v2', 'vencimento', 600_000, 'provento', 'Gratificação'),
  item('v3', 'vencimento', 400_000, 'provento', 'Anuênio'),
  item('v4', 'vencimento', 300_000, 'provento', 'Adicional regional'),
  item('v5', 'vencimento', 100_000, 'provento', 'Auxílio creche'),
  item('t1', 'desconto', 700_000, 'imposto', 'IRRF'),
  item('t2', 'desconto', 90_000, 'imposto', 'INSS'),
  item('d1', 'desconto', 500_000, 'consignado', 'Empréstimo'),
  item('d2', 'desconto', 400_000, 'previdencia', 'Previdência básica'),
  item('d3', 'desconto', 60_000, 'previdencia', 'Plano família'),
  item('d4', 'desconto', 20_000, 'contribuicao', 'Contribuição assistencial'),
  item('d5', 'desconto', 20_000, 'contribuicao', 'Mensalidade sindical'),
  item('d6', 'desconto', 8_000, 'contribuicao', 'Mensalidade associação'),
]);
// Vencimentos 3.800.000; tributos 840.000; previdência 480.000; 1ª parcela 1.600.000.
const decimo = () => slip('decimoTerceiro', '2026-08-15', [
  item('v6', 'vencimento', 3_500_000, 'provento', '13º salário'),
  item('v7', 'vencimento', 300_000, 'provento', 'Gratificação de férias 13º'),
  item('t3', 'desconto', 750_000, 'imposto', 'IRRF 13º'),
  item('t4', 'desconto', 90_000, 'imposto', 'INSS 13º'),
  item('d7a', 'desconto', 300_000, 'previdencia', 'Previdência 13º'),
  item('d7b', 'desconto', 180_000, 'previdencia', 'Previdência família 13º'),
  item('d8', 'desconto', 1_600_000, 'outro', 'Desconto 1º parc. 13º'),
]);

const fontes = grade => grade.incomeSources.map(s => [s.cat, s.values[0]]);
const linha = (grade, labelKey) => grade.incomeSources.find(s => s.labelKey === labelKey);
const rubricas = row => Object.fromEntries((row.cats ?? []).map(c => [c.cat, c.values[0]]));
const soma = rows => rows.reduce((s, r) => s + r.values[0], 0);
const bucket = (grade, key) => grade.buckets.find(b => b.key === key);
const totais = grade => {
  const { receita, despesa, aportes, saldo, transferencias } = grade.months[0];
  return { receita, despesa, aportes, saldo, transferencias };
};

const novembro = () => gradeOf(report({ credits: [1_602_000], rent: 900_000,
  payslips: doc(salario()), contas: PREVIDENCIA }));

test('mensal casado: salário líquido de tributos absorve o crédito e a categoria some', () => {
  const grade = novembro();
  assert.deepEqual(fontes(grade), [['Salário líquido de tributos', 2_610_000]]);
  const row = linha(grade, 'net');
  assert.equal(row.origin, 'payroll');
  assert.deepEqual(rubricas(row), { 'Salário base': 2_000_000, 'Gratificação': 600_000,
    'Anuênio': 400_000, 'Adicional regional': 300_000, 'Auxílio creche': 100_000,
    '(−) IRRF': -700_000, '(−) INSS': -90_000 });
  assert.equal(soma(row.cats), 2_610_000);
});

test('mensal casado: os totais não mudam', () => {
  // Consignado de 500.000 sai do caixa sem ser despesa; o caixa medido é 700.000.
  assert.deepEqual(totais(novembro()), { receita: 2_610_000, despesa: 948_000,
    aportes: 460_000, saldo: 1_202_000, transferencias: -502_000 });
});

test('descontos em folha detalham o destino: Fixos e Investimentos', () => {
  const grade = novembro();
  const descontos = bucket(grade, 'fixos').groups.find(g => g.origin === 'payroll');
  const contribuicoes = descontos.cats.find(c => c.labelKey === 'contribuicao');
  assert.deepEqual(rubricas(contribuicoes), { 'Contribuição assistencial': 20_000,
    'Mensalidade sindical': 20_000, 'Mensalidade associação': 8_000 });
  assert.equal(descontos.cats.find(c => c.labelKey === 'consignado')?.cats, undefined);
  assert.deepEqual(rubricas(bucket(grade, 'inv')),
    { 'Previdência básica': 400_000, 'Plano família': 60_000 });
});

test('Investimentos com aporte lançado: só o descontado na folha abre em rubricas', () => {
  const grade = gradeOf(report({ credits: [1_602_000], rent: 900_000, contribution: 12_345,
    payslips: doc(salario()), contas: PREVIDENCIA }));
  const [lancado, folha] = bucket(grade, 'inv').groups[0].cats;
  assert.equal(lancado.cats, undefined);
  assert.deepEqual(rubricas(folha), { 'Previdência básica': 400_000, 'Plano família': 60_000 });
});

const dezembro = (extra = {}) => gradeOf(report({ credits: [[880_000, 'c-bonus']], rent: 900_000,
  payslips: doc(decimo()), contas: PREVIDENCIA, ...extra }));

test('13º creditado: linha líquida de tributos com o desconto da 1ª parcela pelo sinal', () => {
  const grade = dezembro();
  assert.deepEqual(fontes(grade), [['13º salário creditado', 880_000]]);
  const row = linha(grade, 'net13');
  assert.deepEqual(rubricas(row), { '13º salário': 3_500_000,
    'Gratificação de férias 13º': 300_000, '(−) IRRF 13º': -750_000, '(−) INSS 13º': -90_000,
    '(−) Desconto 1º parc. 13º': -1_600_000, '(−) Previdência 13º': -300_000,
    '(−) Previdência família 13º': -180_000 });
  assert.equal(soma(row.cats), 880_000);
  assert.equal(grade.months[0].receita, 880_000);
});

test('13º com previdência aportada, em parte ou toda: a linha continua sendo o crédito', () => {
  for (const contribution of [300_000, 480_000]) {
    const row = linha(dezembro({ contribution }), 'net13');
    assert.deepEqual(row.values, [880_000]);
    assert.equal(soma(row.cats), 880_000);
  }
});

test('folha casada só em parte: categoria com o crédito e descontos sem detalhe', () => {
  const adiantamento = slip('adiantamento', '2026-08-15',
    [rub('1', 'vencimento', 400_000, 'provento'), rub('4', 'desconto', 5_000, 'saude')]);
  const grade = gradeOf(report({ credits: [395_000], rent: 900_000,
    payslips: doc(mensal(), adiantamento) }));
  assert.deepEqual(fontes(grade), [['Salario', 395_000], ['Descontos do holerite', 5_000]]);
  assert.equal(linha(grade, 'withheld').cats, undefined);
});

test('o que sobra da categoria continua nela', () => {
  const grade = gradeOf(report({ credits: [600_000, 1_234], rent: 100_000,
    payslips: doc(mensal()) }));
  assert.deepEqual(fontes(grade), [['Salario', 1_234],
    ['Salário líquido de tributos', 1_000_000]]);
});

test('o crédito sai da categoria em que entrou', () => {
  const grade = gradeOf(report({ credits: [[600_000, 'c-bonus'], 1_234], rent: 100_000,
    payslips: doc(mensal()) }));
  assert.deepEqual(fontes(grade)[0], ['Salario', 1_234]);
  assert.ok(!grade.incomeSources.some(s => s.cat === 'Bonus'));
});

test('créditos iguais em categorias diferentes: vale o da data da folha', () => {
  // Os créditos entram em 15 e 16/08; a folha declara o dia 16.
  const noDia16 = { ...mensal(), disponibilidade: '2026-08-16' };
  const grade = gradeOf(report({ credits: [[600_000, 'c-bonus'], 600_000], rent: 100_000,
    payslips: doc(noDia16) }));
  assert.deepEqual(fontes(grade), [['Bonus', 600_000],
    ['Salário líquido de tributos', 1_000_000]]);
});

test('empate sem data que decida: nada muda de categoria', () => {
  const grade = gradeOf(report({ credits: [[600_000, 'c-bonus'], 600_000], rent: 100_000,
    payslips: doc(mensal()) }));
  assert.deepEqual(fontes(grade), [['Bonus', 600_000], ['Salario', 600_000],
    ['Descontos do holerite', 400_000]]);
});

test('PLR e mensal no mês: uma linha por folha', () => {
  const grade = gradeOf(report({ credits: [600_000, [300_000, 'c-bonus']], rent: 100_000,
    payslips: doc(mensal(), plr()) }));
  assert.deepEqual(fontes(grade), [['Salário líquido de tributos', 1_000_000],
    ['PLR creditada', 300_000]]);
});

// Mensal de 30/08 e 13º de 15/08 com o mesmo líquido; os créditos entram a partir de 15/08.
const doisIguais = (dia = '2026-08-15') => doc(mensal(),
  { ...slip('decimoTerceiro', dia, [rub('1', 'vencimento', 600_000, 'provento')]) });
const bonusESalario = [[600_000, 'c-bonus'], 600_000];

test('mesmo líquido em duas folhas: a da data exata fica com o crédito do dia', () => {
  const grade = gradeOf(report({ credits: bonusESalario, rent: 100_000, payslips: doisIguais() }));
  assert.deepEqual(fontes(grade), [['Salário líquido de tributos', 1_000_000],
    ['13º salário creditado', 600_000]]);
  const r = report({ credits: bonusESalario, rent: 100_000, payslips: doisIguais() });
  assert.deepEqual(r.payrollRubrics.salary.parts.map(p => p.categoryId), ['c-inc']);
  assert.deepEqual(r.payrollRubrics.extraordinary[0].parts.map(p => p.categoryId), ['c-bonus']);
});

test('mesmo líquido sem data que decida: nenhuma das folhas afirma a categoria', () => {
  const r = report({ credits: bonusESalario, rent: 100_000, payslips: doisIguais('2026-08-20') });
  assert.equal(r.payrollRubrics.salary.parts, null);
  assert.equal(r.payrollRubrics.extraordinary[0].parts, null);
  assert.deepEqual(fontes(gradeOf(r)), [['Bonus', 600_000], ['Salario', 600_000],
    ['Descontos do holerite', 400_000]]);
});

test('empate no dia com sobra de crédito: a folha de outra data também não afirma', () => {
  // Os dois créditos caem no dia do 13º; qual deles sobra para a mensal é desconhecido.
  const r = report({ credits: [[600_000, 'c-bonus', 20260815], [600_000, 'c-inc', 20260815]],
    rent: 100_000, payslips: doisIguais() });
  assert.equal(r.payrollRubrics.salary.parts, null);
  assert.equal(r.payrollRubrics.extraordinary[0].parts, null);
});

// Um só crédito para duas folhas de mesmo líquido: a mensal segue no cálculo.
const umBonus = (dia = 20260815) => report({ credits: [[600_000, 'c-bonus', dia]], rent: 100_000,
  payslips: doisIguais() });

test('crédito único com a data da folha que sobrou: a mensal não o absorve', () => {
  const r = umBonus();
  assert.equal(r.payrollRubrics.salary.parts, null);
  assert.deepEqual(fontes(gradeOf(r)), [['Bonus', 600_000], ['Descontos do holerite', 400_000]]);
});

test('crédito único com a data da folha que sobrou: os totais não mudam', () => {
  // Data que não é de nenhuma folha: a mensal absorve o crédito, como sempre.
  assert.deepEqual(totais(gradeOf(umBonus())), totais(gradeOf(umBonus(20260820))));
});

test('crédito único na data da mensal ou de nenhuma folha: a mensal o absorve', () => {
  for (const dia of [20260830, 20260820]) {
    assert.deepEqual(fontes(gradeOf(umBonus(dia))),
      [['Salário líquido de tributos', 1_000_000]]);
  }
});

test('crédito único e duas folhas no mesmo dia: a mensal não afirma a categoria', () => {
  const r = report({ credits: [[600_000, 'c-bonus', 20260830]], rent: 100_000,
    payslips: doisIguais('2026-08-30') });
  assert.equal(r.payrollRubrics.salary.parts, null);
});

test('categorias homônimas em grupos diferentes: absorve pelo id, sem linha negativa', () => {
  const grade = gradeOf(report({ credits: [[600_000, 'c-outro'], 100_000], rent: 100_000,
    categories: [['c-outro', 'Salario']], payslips: doc(mensal()) }));
  assert.deepEqual(fontes(grade), [['Salario', 100_000],
    ['Salário líquido de tributos', 1_000_000]]);
});

test('detalhe: vencimentos, depois compensações, depois tributos', () => {
  assert.deepEqual(linha(novembro(), 'net').cats.map(c => c.cat), ['Salário base',
    'Gratificação', 'Anuênio', 'Adicional regional', 'Auxílio creche', '(−) IRRF', '(−) INSS']);
  assert.deepEqual(linha(dezembro(), 'net13').cats.map(c => c.cat), ['13º salário',
    'Gratificação de férias 13º', '(−) Desconto 1º parc. 13º', '(−) Previdência 13º',
    '(−) Previdência família 13º', '(−) IRRF 13º', '(−) INSS 13º']);
});

test('folha casada por inteiro: a compensação entra na linha do salário, sem linha própria', () => {
  const grade = gradeOf(report({ credits: [400_000], rent: 100_000,
    payslips: doc(comCompensacao()) }));
  assert.deepEqual(fontes(grade), [['Salário líquido de tributos', 1_000_000]]);
  const row = linha(grade, 'net');
  assert.deepEqual(rubricas(row), { 1: 1_200_000, '(−) 2': -200_000 });
  assert.equal(grade.months[0].receita, 1_000_000);
});

test('folha casada só em parte: o desconto de adiantamento segue em linha própria', () => {
  // O adiantamento sem crédito tem desconto em folha: o mês casa só em parte.
  const adiantamento = slip('adiantamento', '2026-08-15',
    [rub('8', 'vencimento', 100_000, 'provento'), rub('9', 'desconto', 5_000, 'saude')]);
  const grade = gradeOf(report({ credits: [400_000], rent: 100_000,
    payslips: doc(comCompensacao(), adiantamento) }));
  assert.equal(linha(grade, 'net'), undefined);
  assert.deepEqual(linha(grade, 'advanceOffset').values, [200_000]);
});
