'use strict';
// IRPF: IRRF e INSS mensais, ajuste anual pelos holerites (modelo completo), projeção e 13º/PLR à parte.
// Valores calculados à mão (centavos); fixtures fictícias.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const irpf = require('../actual/irpf.js');
const facade = require('../actual/index.js');

const doc = holerites => ({ schemaVersion: 2, naturezas: {}, holerites, bancos: {} });
const rub = (codigo, descricao, tipo, valor, natureza) => ({ codigo, descricao, referencia: null, tipo, valor, natureza, saldoDevedor: null });

/** Holerite fictício; `inss`, `irrf` e `prev` em centavos. */
function slip(competencia, { tipo = 'mensal', parcela = null, bruto, inss = 0, irrf = 0, prev = 0, baseIrrf = null, dependentes = null, extra = [] }) {
  const rubricas = [rub('0001', 'SALARIO', 'vencimento', bruto, 'provento'), ...extra];
  if (inss) rubricas.push(rub('1001', 'INSS', 'desconto', inss, 'imposto'));
  if (irrf) rubricas.push(rub('1002', 'IRRF', 'desconto', irrf, 'imposto'));
  if (prev) rubricas.push(rub('2001', 'PREV COMPL', 'desconto', prev, 'previdencia'));
  const venc = rubricas.filter(r => r.tipo === 'vencimento').reduce((s, r) => s + r.valor, 0);
  const desc = rubricas.filter(r => r.tipo === 'desconto').reduce((s, r) => s + r.valor, 0);
  return {
    competencia, tipo, parcela, rubricas, totalVencimentos: venc, totalDescontos: desc, liquido: venc - desc,
    baseIrrf, baseIrrfFerias: null, aliquotaIrrf: null, dependentesIrrf: dependentes,
  };
}
const year = (y, make) => Object.fromEntries(Array.from({ length: 12 }, (_, i) => {
  const s = make(`${y}-${String(i + 1).padStart(2, '0')}`);
  return [`${s.competencia}:${s.tipo}`, s];
}));

test('INSS mensal: faixas progressivas e teto (2026)', () => {
  assert.equal(irpf.monthlyInss('2026-03', 600000), 64151); // 121,575 + 115,3656 + 174,1716 + 230,4022
  assert.equal(irpf.monthlyInss('2026-03', 1000000), 98809); // teto: base 8.475,55
  assert.equal(irpf.monthlyInss('2025-06', 800000), 92960); // 113,85 + 114,8292 + 167,634 + 533,2838
});

test('IRRF mensal 2026: redutor parcial entre 5.000,01 e 7.350', () => {
  // base 6.000 − 700 = 5.300 → 27,5% − 908,73 = 548,77; redutor 978,62 − 0,133145 × 6.000 = 179,75
  const r = irpf.monthlyIrrf({ month: '2026-03', taxable: 600000, inss: 70000 });
  assert.deepEqual([r.base, r.tax, r.reducer, r.irrf], [530000, 54877, 17975, 36902]);
});

test('IRRF mensal 2026: rendimento até 5.000 fica isento pelo redutor; acima de 7.350 não há redutor', () => {
  const low = irpf.monthlyIrrf({ month: '2026-03', taxable: 500000, inss: 60000 }); // 4.400 → 22,5% − 675,49 = 314,51
  assert.deepEqual([low.tax, low.reducer, low.irrf], [31451, 31451, 0]);
  const high = irpf.monthlyIrrf({ month: '2026-03', taxable: 800000, inss: 90000 }); // 7.100 → 1.952,50 − 908,73; 8.000 > 7.350: sem redutor
  assert.deepEqual([high.tax, high.reducer, high.irrf], [104377, 0, 104377]);
  const top = irpf.monthlyIrrf({ month: '2026-03', taxable: 900000, inss: 90000 }); // 8.100 → 2.227,50 − 908,73 = 1.318,77
  assert.deepEqual([top.tax, top.reducer, top.irrf], [131877, 0, 131877]);
});

test('IRRF mensal 2025: tabela antiga até abril, nova a partir de maio, com dependente', () => {
  // base 4.000 − 400 − 189,59 = 3.410,41 → 15%
  const apr = irpf.monthlyIrrf({ month: '2025-03', taxable: 400000, inss: 40000, dependents: 1 });
  assert.deepEqual([apr.base, apr.irrf], [341041, 13012]); // 511,5615 − 381,44
  const jun = irpf.monthlyIrrf({ month: '2025-06', taxable: 400000, inss: 40000, dependents: 1 });
  assert.equal(jun.irrf, 11740); // 511,5615 − 394,16
});

test('função mensal reutilizável: líquido a partir do bruto (fachada)', () => {
  assert.equal(facade.monthlyTax, irpf.monthlyTax);
  const r = irpf.monthlyTax({ month: '2026-03', gross: 600000, pension: 0, dependents: 0 });
  // INSS 641,51; base 5.358,49 → 27,5% = 1.473,58 − 908,73 = 564,85; redutor 179,75 → 385,10
  assert.deepEqual([r.inss, r.base, r.irrf, r.net], [64151, 535849, 38510, 600000 - 64151 - 38510]);
});

test('ajuste anual 2026 com previdência acima de 12%: só o limite é deduzido', () => {
  // 12 × bruto 10.000, INSS 988,09, previdência 1.500 (18.000/ano > 12% = 14.400), IRRF 1.700
  const d = doc(year(2026, m => slip(m, { bruto: 1000000, inss: 98809, prev: 150000, irrf: 170000 })));
  const a = irpf.annualAdjustment({ doc: d, year: 2026 });
  assert.equal(a.income, 12000000);
  assert.equal(a.deductions.inss, 1185708);
  assert.deepEqual(a.deductions.pension, { paid: 1800000, limit: 1440000, deductible: 1440000, excess: 360000 });
  assert.equal(a.base, 9374292);
  assert.equal(a.tax, 1487464); // 27,5% × 93.742,92 − 10.904,66 (tabela anual oficial de 2026)
  assert.equal(a.withheld, 2040000);
  assert.equal(a.balance, -552536); // negativo: restituir
  assert.deepEqual([a.months.real, a.months.projected], [12, 0]);
});

test('contrapartida da patrocinadora não é rendimento nem dedução: o IRPF lê só a rubrica do participante', () => {
  const d = doc(year(2026, m => slip(m, { bruto: 800000, inss: 90000, irrf: 100000, prev: 50000 })));
  const a = irpf.annualAdjustment({ doc: d, year: 2026 });
  assert.equal(a.income, 12 * 800000);
  assert.equal(a.deductions.pension.paid, 12 * 50000);
});

test('ajuste anual 2025 usa a tabela anual oficial, não a mensal × 12', () => {
  // 12 × bruto 8.000, INSS 929,60, IRRF 800; 5 × 2.275,08 = 11.375,40
  const d = doc(year(2025, m => slip(m, { bruto: 800000, inss: 92960, irrf: 80000, dependentes: 5 })));
  const a = irpf.annualAdjustment({ doc: d, year: 2025 });
  assert.equal(a.deductions.dependents, 1137540);
  assert.equal(a.base, 7346940); // 96.000 − 11.155,20 − 11.375,40
  // Receita Federal, incidência anual a partir do exercício 2026 (ano-calendário 2025):
  // 27,5% × 73.469,40 − 10.853,78. A mensal × 12 daria 10.752,00 e R$ 101,78 a mais de imposto.
  assert.equal(a.tax, 935031);
  assert.equal(a.balance, 935031 - 960000);
  assert.equal(a.dependents, 5);
});

test('redutor anual de 2026 entre 60.000 e 88.200', () => {
  // 12 × bruto 6.000, INSS 641,51: base 64.301,88 → imposto 6.778,36; redutor 8.429,73 − 0,095575 × 72.000 = 1.548,33
  const d = doc(year(2026, m => slip(m, { bruto: 600000, inss: 64151, irrf: 36902 })));
  const a = irpf.annualAdjustment({ doc: d, year: 2026 });
  assert.deepEqual([a.base, a.tax, a.reducer, a.due], [6430188, 677836, 154833, 523003]);
});

test('meses sem holerite são projetados pelo último mensal; 13º projetado se não veio', () => {
  const h = {};
  for (const m of ['2026-01', '2026-02', '2026-03']) {
    const s = slip(m, { bruto: 1000000, inss: 98809, irrf: 150000 });
    h[`${m}:mensal`] = s;
  }
  const a = irpf.annualAdjustment({ doc: doc(h), year: 2026 });
  assert.deepEqual([a.months.real, a.months.projected], [3, 9]);
  assert.equal(a.months.list.filter(m => m.projected).length, 9);
  assert.equal(a.income, 12000000);
  assert.equal(a.withheld, 12 * 150000);
  assert.equal(a.exclusive.thirteenth.projected, true);
  // 13º projetado = último bruto: INSS 988,09; base 9.011,91 → 27,5% = 2.478,28 − 908,73 = 1.569,55 (sem redutor)
  assert.equal(a.exclusive.thirteenth.gross, 1000000);
  assert.equal(a.exclusive.thirteenth.withheld, 156955);
});

test('13º e PLR ficam fora do ajuste e aparecem à parte', () => {
  const h = year(2026, m => slip(m, { bruto: 1000000, inss: 98809, irrf: 170000 }));
  h['2026-12:decimoTerceiro'] = slip('2026-12', { tipo: 'decimoTerceiro', parcela: 2, bruto: 1000000, inss: 98809, irrf: 150000 });
  h['2026-03:plr'] = slip('2026-03', { tipo: 'plr', bruto: 500000, irrf: 100000 });
  const a = irpf.annualAdjustment({ doc: doc(h), year: 2026 });
  assert.equal(a.income, 12000000);
  assert.equal(a.withheld, 12 * 170000);
  assert.deepEqual([a.exclusive.thirteenth.gross, a.exclusive.thirteenth.withheld, a.exclusive.thirteenth.projected], [1000000, 150000, false]);
  assert.deepEqual([a.exclusive.plr.gross, a.exclusive.plr.withheld], [500000, 100000]);
});

test('13º: desconto da 1ª parcela só abate o bruto quando a 1ª parcela está no ano', () => {
  // Holerite final de 12.000 com 5.000 de desconto da 1ª parcela (estrutura de folha especial):
  // sem a 1ª parcela importada, o bruto tributável é o do próprio holerite final.
  const final = slip('2026-12', {
    tipo: 'decimoTerceiro', parcela: 2, bruto: 1200000, irrf: 120000,
    extra: [rub('1953', 'Desconto 1º parc. 13º pg', 'desconto', 500000, 'compensacao')],
  });
  const first = slip('2026-01', { tipo: 'decimoTerceiro', parcela: 1, bruto: 500000 });
  const gross = holerites => irpf.annualAdjustment({ doc: doc(holerites), year: 2026 }).exclusive.thirteenth.gross;
  assert.equal(gross({ '2026-12:decimoTerceiro': final }), 1200000);
  assert.equal(gross({ '2026-01:decimoTerceiro': first }), 500000);
  assert.equal(gross({ '2026-01:decimoTerceiro': first, '2026-12:decimoTerceiro': final }), 1200000);
});

test('férias entram nos rendimentos, no INSS e no IRRF retido', () => {
  const h = year(2026, m => slip(m, { bruto: 1000000, inss: 98809, irrf: 170000 }));
  h['2026-07:ferias'] = slip('2026-07', { tipo: 'ferias', bruto: 400000, inss: 30000, irrf: 20000 });
  const a = irpf.annualAdjustment({ doc: doc(h), year: 2026 });
  assert.equal(a.income, 12400000);
  assert.equal(a.deductions.inss, 1185708 + 30000);
  assert.equal(a.withheld, 12 * 170000 + 20000);
});

test('rubrica isenta e previdência complementar: base calculada igual à impressa, sem divergência', () => {
  // bruto 10.000 + auxílio isento 500; INSS 988,09; Plano Família 400 (não sai da base mensal)
  // base = 10.000 − 988,09 = 9.011,91
  const extra = [rub('0900', 'AUXILIO CRECHE', 'vencimento', 50000, 'isento'), rub('2002', 'PLANO FAMILIA', 'desconto', 40000, 'previdencia')];
  const h = year(2026, m => slip(m, { bruto: 1000000, inss: 98809, irrf: 170000, baseIrrf: 901191, extra }));
  const a = irpf.annualAdjustment({ doc: doc(h), year: 2026 });
  assert.deepEqual(a.divergences, []);
  assert.equal(a.income, 12 * 1000000); // sem o isento e sem somar de volta o Plano Família
});

test('participação em plano de saúde descontada na base mensal: sem divergência e de volta no rendimento anual', () => {
  // bruto 10.000; INSS 988,09; participação odontológica 5,62 abatida pela folha: base 9.006,29
  const extra = [rub('2465', 'Partic Odontologico', 'desconto', 562, 'saude')];
  const h = year(2026, m => slip(m, { bruto: 1000000, inss: 98809, irrf: 170000, baseIrrf: 900629, extra }));
  const a = irpf.annualAdjustment({ doc: doc(h), year: 2026 });
  assert.deepEqual(a.divergences, []);
  // a participação não é dedução legal no ajuste anual: o rendimento não pode encolher
  assert.equal(a.income, 12 * 1000000);
});

test('previdência complementar dedutível na base mensal continua saindo da base calculada', () => {
  // contribuição regular (CONTRIB. FUNDO) 300 sai da base: 10.000 − 988,09 − 300 = 8.711,91
  const h = year(2026, m => slip(m, { bruto: 1000000, inss: 98809, irrf: 170000, baseIrrf: 871191, extra: [rub('2003', 'CONTRIB. FUNDO S/ REMUN.', 'desconto', 30000, 'previdencia')] }));
  const a = irpf.annualAdjustment({ doc: doc(h), year: 2026 });
  assert.deepEqual(a.divergences, []);
  assert.equal(a.income, 12 * 1000000);
});

test('diferença de 1 centavo não gera aviso; diferença real não explicada gera', () => {
  const mk = base => doc({ '2026-01:mensal': slip('2026-01', { bruto: 1000000, inss: 98809, irrf: 170000, baseIrrf: base }) });
  assert.deepEqual(irpf.annualAdjustment({ doc: mk(901191 + 1), year: 2026 }).divergences, []);
  assert.deepEqual(irpf.annualAdjustment({ doc: mk(901191 - 1), year: 2026 }).divergences, []);
  const real = irpf.annualAdjustment({ doc: mk(901191 - 2), year: 2026 }).divergences;
  assert.deepEqual(real, [{ month: '2026-01', printed: 901189, computed: 901191 }]);
  assert.equal(irpf.annualAdjustment({ doc: mk(851191), year: 2026 }).divergences.length, 1);
});

test('mês com férias no mensal não gera divergência espúria', () => {
  // o mensal traz rubricas de férias e INSS conjunto; a base impressa do mensal não as contém
  const extra = [rub('0950', 'FERIAS NO MES', 'vencimento', 300000, 'provento'), rub('2004', 'CONTRIB. FUNDO S/ FERIAS', 'desconto', 20000, 'previdencia')];
  const s = slip('2026-04', { bruto: 1000000, inss: 98809, irrf: 170000, baseIrrf: 901191, extra });
  s.baseIrrfFerias = 280000;
  const a = irpf.annualAdjustment({ doc: doc({ '2026-04:mensal': s }), year: 2026 });
  assert.deepEqual(a.divergences, []);
});

test('rubrica de férias sem base própria fora da comparação do mensal', () => {
  const extra = [rub('0950', 'FERIAS NO MES', 'vencimento', 300000, 'provento'), rub('2004', 'CONTRIB. FUNDO S/ FERIAS', 'desconto', 20000, 'previdencia')];
  const s = slip('2026-04', { bruto: 1000000, inss: 98809, irrf: 170000, baseIrrf: 901191, extra });
  const a = irpf.annualAdjustment({ doc: doc({ '2026-04:mensal': s }), year: 2026 });
  assert.deepEqual(a.divergences, []);
});

test('rendimento anual não soma a previdência complementar de volta; teto de 12% sobre o tributável', () => {
  // Plano Família 400/mês fora da base impressa: rendimento = 10.000/mês; teto = 12% de 120.000 = 14.400,00
  const extra = [rub('2002', 'PLANO FAMILIA', 'desconto', 40000, 'previdencia')];
  const h = year(2026, m => slip(m, { bruto: 1000000, inss: 98809, irrf: 170000, baseIrrf: 901191, extra }));
  const a = irpf.annualAdjustment({ doc: doc(h), year: 2026 });
  assert.equal(a.income, 12000000);
  assert.equal(a.deductions.pension.limit, 1440000);
  assert.equal(a.deductions.pension.paid, 12 * 40000); // a complementar ainda abate no ajuste anual
  assert.equal(a.deductions.pension.deductible, 12 * 40000);
});

test('campos manuais: outras rendas, despesas médicas e educação (limitada)', () => {
  const d = doc(year(2026, m => slip(m, { bruto: 1000000, inss: 98809, irrf: 170000 })));
  const a = irpf.annualAdjustment({ doc: d, year: 2026,
    manual: { outrasRendas: 1000000, irrfOutrasRendas: 50000, despesasMedicas: 500000, educacao: 600000 } });
  assert.equal(a.income, 13000000);
  assert.equal(a.deductions.medical, 500000);
  assert.equal(a.deductions.education, 356150); // limite individual de 2026
  assert.equal(a.withheld, 12 * 170000 + 50000);
});

test('adiantamento importado como folha própria é conciliado com o desconto de compensação', () => {
  // Mensal 10.000 com 2.000 de desconto de adiantamento + holerite de adiantamento 2.000:
  // o rendimento do ano é 10.000, não 12.000.
  const h = year(2026, m => slip(m, { bruto: 1000000, inss: 98809, irrf: 170000 }));
  h['2026-03:mensal'] = slip('2026-03', {
    bruto: 1000000, inss: 98809, irrf: 170000,
    extra: [rub('3001', 'ADIANTAMENTO SALARIAL', 'desconto', 200000, 'compensacao')],
  });
  h['2026-03:adiantamento'] = slip('2026-03', { tipo: 'adiantamento', bruto: 200000 });
  const a = irpf.annualAdjustment({ doc: doc(h), year: 2026 });
  assert.equal(a.income, 12000000);
});

test('adiantamento antes do mensal: a projeção conta o salário do mês uma vez só', () => {
  // Janeiro mensal 10.000; fevereiro importado só com o adiantamento de 2.000. A projeção de fevereiro
  // pelo template vale o salário do mês (10.000), não 10.000 + 2.000.
  const jan = slip('2026-01', { bruto: 1000000, inss: 98809, irrf: 170000 });
  const adiantamento = slip('2026-02', { tipo: 'adiantamento', bruto: 200000 });
  const h = { '2026-01:mensal': jan, '2026-02:adiantamento': adiantamento };
  const antes = irpf.annualAdjustment({ doc: doc(h), year: 2026 });
  assert.equal(antes.income, 12000000);
  assert.deepEqual([antes.months.real, antes.months.projected], [1, 11]);

  // Importado o mensal de fevereiro (10.000 com o desconto de compensação de 2.000), a renda não muda.
  h['2026-02:mensal'] = slip('2026-02', {
    bruto: 1000000, inss: 98809, irrf: 170000,
    extra: [rub('3001', 'ADIANTAMENTO SALARIAL', 'desconto', 200000, 'compensacao')],
  });
  const depois = irpf.annualAdjustment({ doc: doc(h), year: 2026 });
  assert.equal(depois.income, 12000000);
  assert.deepEqual([depois.months.real, depois.months.projected], [2, 10]);
});

test('adiantamento absorvido pela projeção não é abatido outra vez por desconto de outro mês', () => {
  // Janeiro mensal 10.000 com desconto de compensação de 2.000 (adiantamento de dezembro, fora do
  // ano); fevereiro importado só com o adiantamento de 2.000, que a projeção do mês já desconta.
  // O desconto de janeiro não pode casar com esse adiantamento: o ano fica em 120.000.
  const jan = slip('2026-01', {
    bruto: 1000000, inss: 98809, irrf: 170000,
    extra: [rub('3001', 'ADIANTAMENTO SALARIAL', 'desconto', 200000, 'compensacao')],
  });
  const h = { '2026-01:mensal': jan, '2026-02:adiantamento': slip('2026-02', { tipo: 'adiantamento', bruto: 200000 }) };
  const a = irpf.annualAdjustment({ doc: doc(h), year: 2026 });
  assert.equal(a.income, 12000000);
});

test('cada adiantamento abate uma vez: projeção absorve o do mês projetado, conciliação o do mês real', () => {
  // Janeiro com desconto de 2.000; fevereiro só com adiantamento de 2.000 (projetado, já abatido);
  // março com adiantamento de 2.000 e mensal com o desconto de compensação de 2.000 (conciliado).
  const comp = [rub('3001', 'ADIANTAMENTO SALARIAL', 'desconto', 200000, 'compensacao')];
  const h = {
    '2026-01:mensal': slip('2026-01', { bruto: 1000000, inss: 98809, irrf: 170000, extra: comp }),
    '2026-02:adiantamento': slip('2026-02', { tipo: 'adiantamento', bruto: 200000 }),
    '2026-03:mensal': slip('2026-03', { bruto: 1000000, inss: 98809, irrf: 170000, extra: comp }),
    '2026-03:adiantamento': slip('2026-03', { tipo: 'adiantamento', bruto: 200000 }),
  };
  const a = irpf.annualAdjustment({ doc: doc(h), year: 2026 });
  assert.equal(a.income, 12000000);
});

test('mês só com o template, sem adiantamento, mantém a projeção inalterada', () => {
  const h = { '2026-01:mensal': slip('2026-01', { bruto: 1000000, inss: 98809, irrf: 170000 }) };
  const a = irpf.annualAdjustment({ doc: doc(h), year: 2026 });
  assert.equal(a.income, 12000000);
  assert.deepEqual([a.months.real, a.months.projected], [1, 11]);
});

test('adiantamento + mensal real no mesmo mês continua em 120.000', () => {
  const h = year(2026, m => slip(m, { bruto: 1000000, inss: 98809, irrf: 170000 }));
  h['2026-03:mensal'] = slip('2026-03', {
    bruto: 1000000, inss: 98809, irrf: 170000,
    extra: [rub('3001', 'ADIANTAMENTO SALARIAL', 'desconto', 200000, 'compensacao')],
  });
  h['2026-03:adiantamento'] = slip('2026-03', { tipo: 'adiantamento', bruto: 200000 });
  const a = irpf.annualAdjustment({ doc: doc(h), year: 2026 });
  assert.equal(a.income, 12000000);
  assert.deepEqual([a.months.real, a.months.projected], [12, 0]);
});

test('par de férias reav./adiant. no mensal continua sem dupla dedução', () => {
  // O par de mesmo valor, ambos compensacao, já está fora do rendimento (o vencimento não entra);
  // não pode ser subtraído de novo como se fosse adiantamento.
  const h = year(2026, m => slip(m, { bruto: 1000000, inss: 98809, irrf: 170000 }));
  h['2026-03:mensal'] = slip('2026-03', {
    bruto: 1000000, inss: 98809, irrf: 170000,
    extra: [
      rub('0101', 'GRATIFICACAO DE FERIAS REAV.', 'vencimento', 300000, 'compensacao'),
      rub('2101', 'DESCONTO GRATIFICACAO DE FERIAS', 'desconto', 300000, 'compensacao'),
    ],
  });
  h['2026-03:ferias'] = slip('2026-03', { tipo: 'ferias', bruto: 300000 });
  const a = irpf.annualAdjustment({ doc: doc(h), year: 2026 });
  assert.equal(a.income, 12300000); // 12 × 10.000 + 3.000 de férias
});

test('holerite de férias + mensal com IRRF complementar continuam somando', () => {
  const h = year(2026, m => slip(m, { bruto: 1000000, inss: 98809, irrf: 170000 }));
  h['2026-07:ferias'] = slip('2026-07', { tipo: 'ferias', bruto: 400000, inss: 30000, irrf: 20000 });
  h['2026-07:mensal'] = slip('2026-07', {
    bruto: 1000000, inss: 98809, irrf: 180000,
    extra: [rub('2002', 'IRRF - Férias recálculo', 'desconto', 20000, 'imposto')],
  });
  const a = irpf.annualAdjustment({ doc: doc(h), year: 2026 });
  assert.equal(a.income, 12400000);
  assert.equal(a.withheld, 11 * 170000 + 180000 + 20000 + 20000);
});

test('instrução: o teto é por pessoa, não por família', () => {
  // 1 dependente e 7.000 só do titular: deduz 3.561,50, não 7.000.
  const d = doc(year(2026, m => slip(m, { bruto: 1000000, inss: 98809, irrf: 170000, dependentes: 1 })));
  const a = irpf.annualAdjustment({ doc: d, year: 2026, manual: { dependentes: 1, educacao: 700000 } });
  assert.equal(a.deductions.education, 356150);
});

test('instrução: dois beneficiários abaixo do teto somam integral', () => {
  const d = doc(year(2026, m => slip(m, { bruto: 1000000, inss: 98809, irrf: 170000, dependentes: 1 })));
  const a = irpf.annualAdjustment({ doc: d, year: 2026, manual: { dependentes: 1, educacao: [200000, 300000] } });
  assert.equal(a.deductions.education, 500000);
});

test('sem holerites no ano: sem estimativa', () => {
  assert.equal(irpf.annualAdjustment({ doc: doc({}), year: 2026 }), null);
});
