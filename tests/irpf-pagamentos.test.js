'use strict';
// IRPF com mais de um holerite na mesma data de disponibilidade: cada rendimento e cada retenção entram
// uma única vez, com a mesma composição no ajuste anual, no MCP e na Projeção. Valores inventados.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { annualAdjustment } = require('../actual/irpf.js');
const { buildScenarioPayroll } = require('../actual/cenario-folha.js');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { createLocaleContext } = require('../lib/i18n');
const { createForLocale: modelFor } = require('../web/holerite-model.js');
const { fakeSources } = require('./_mcp-fixture.js');

const rub = (codigo, descricao, tipo, valor, natureza = 'provento') =>
  ({ codigo, descricao, referencia: null, tipo, valor, natureza, saldoDevedor: null });
const earning = (valor, descricao = 'SALARIO', natureza = 'provento', codigo = '0001') =>
  rub(codigo, descricao, 'vencimento', valor, natureza);
const inss = valor => rub('1001', 'INSS', 'desconto', valor, 'imposto');
const irrf = valor => rub('1002', 'IRRF', 'desconto', valor, 'imposto');
const pension = valor => rub('2001', 'PREV COMPL', 'desconto', valor, 'previdencia');

function slip(competencia, rubricas, extra = {}) {
  const total = tipo => rubricas.filter(r => r.tipo === tipo).reduce((s, r) => s + r.valor, 0);
  return { competencia, tipo: 'mensal', parcela: null, rubricas, totalVencimentos: total('vencimento'),
    totalDescontos: total('desconto'), liquido: total('vencimento') - total('desconto'), baseIrrf: null,
    baseIrrfFerias: null, dependentesIrrf: 1, disponibilidade: `${competencia}-25`, ...extra };
}

const docOf = list => ({ schemaVersion: 2, naturezas: {}, bancos: {},
  holerites: Object.fromEntries(list.map(p => [`${p.competencia}:${p.tipo}`, p])) });
const sourcesFor = list => ({ ...fakeSources(), payslips: async () => docOf(list), irpfManual: async () => null });

// Mensal de setembro: 20.000,00 + 800,00 isentos; INSS 988,09; previdência 1.500,00; 1 dependente.
const mensalRubrics = withheld => [earning(2000000), earning(80000, 'AUXILIO CRECHE', 'isento', '0900'),
  inss(98809), pension(150000), irrf(withheld)];
// Base consolidada impressa no mensal: (20.000 + 30.000) − 988,09 − 1.500 − 189,59 = 47.322,32.
const CONSOLIDATED = slip('2026-09', mensalRubrics(440491), { baseIrrf: 4732232 });
// Base só do mensal: 20.000 − 988,09 − 1.500 − 189,59 = 17.322,32; IRRF 3.854,91.
const regular = month => slip(month, mensalRubrics(385491), { baseIrrf: 1732232 });
const bonus = (value = 3000000, withheld = 770000) => slip('2026-09',
  [earning(value, 'ABONO', 'provento', '0500'), irrf(withheld)], { tipo: 'outro' });
const EARLIER = ['01', '02', '03', '04', '05', '06', '07', '08'].map(m => regular(`2026-${m}`));

const paymentOf = async (list, date = '2026-09-25') =>
  (await runTool(sourcesFor(list), 'irpf', { ano: date.slice(0, 4) })).pagamentos.find(p => p.disponibilidade === date);

test('base consolidada: cada rendimento uma vez, base igual à impressa e IRRF calculado igual ao retido', async () => {
  const payment = await paymentOf([CONSOLIDATED, bonus()]);
  assert.equal(payment.rendimentosTributaveis, 50000);
  assert.equal(payment.baseIrrf, 47322.32);
  assert.equal(payment.irrfCalculado, 12104.91);
  assert.equal(payment.irrfRetido, 12104.91);
  assert.equal(payment.composicaoBase, 'consolidada');
});

test('ajuste anual: o IRRF do holerite "outro" entra e o abono não se repete nos meses projetados', () => {
  const a = annualAdjustment({ doc: docOf([...EARLIER, CONSOLIDATED, bonus()]), year: 2026 });
  assert.equal(a.income, 12 * 2000000 + 3000000);
  assert.equal(a.withheld, 8 * 385491 + 440491 + 770000 + 3 * 385491);
  assert.equal(a.deductions.pension.limit, 3240000);
  assert.equal(a.balance, a.due - a.withheld);
  assert.equal(a.exclusive.thirteenth.gross, 2000000);
  assert.deepEqual([a.months.real, a.months.projected], [9, 3]);
  assert.deepEqual([a.divergences, a.ambiguities, a.ignoredTypes, a.ignored], [[], [], [], []]);
});

test('meses projetados depois de um pagamento consolidado repetem só o mês recorrente, sem o abono', () => {
  const a = annualAdjustment({ doc: docOf([...EARLIER, CONSOLIDATED, bonus()]), year: 2026 });
  const projected = a.months.list.filter(l => l.projected);
  assert.deepEqual(projected, ['10', '11', '12'].map(m =>
    ({ month: `2026-${m}`, projected: true, income: 2000000, inss: 98809, pension: 150000, irrf: 385491 })));
});

test('Projeção e simulação partem do tributável do próprio mensal, não da base consolidada', async () => {
  const list = [CONSOLIDATED, bonus()];
  assert.equal(buildScenarioPayroll({ doc: docOf(list), today: '2026-10-01' }).taxable, 2000000);
  const out = await runTool(sourcesFor(list), 'irpf', { ano: '2026', simularBruto: 20000 });
  assert.equal(out.simulacao.baseIrrf, 17322.32);
});

test('holerite_detalhe: a base de caixa do mês é a consolidada, sem duplicar', async () => {
  const out = await runTool(sourcesFor([regular('2026-08'), CONSOLIDATED, bonus()]), 'holerite_detalhe',
    { mes: '2026-09', compararCom: '2026-08' });
  assert.equal(out.comparacao.bases.find(b => b.base === 'baseIrrfCaixa').atual, 47322.32);
});

test('bases individuais na mesma data continuam somando', async () => {
  const list = [regular('2026-09'), bonus()];
  const payment = await paymentOf(list);
  assert.equal(payment.rendimentosTributaveis, 50000);
  assert.equal(payment.baseIrrf, 47322.32);
  assert.equal(payment.composicaoBase, undefined);
  const a = annualAdjustment({ doc: docOf(list), year: 2026 });
  assert.equal(a.income, 12 * 2000000 + 3000000);
  assert.deepEqual([a.divergences, a.ambiguities], [[], []]);
});

test('base que não fecha com nenhuma composição é sinalizada e não é usada para inventar rendimento', async () => {
  const list = [slip('2026-09', mensalRubrics(440491), { baseIrrf: 4000000 }), bonus()];
  const payment = await paymentOf(list);
  assert.equal(payment.composicaoBase, 'ambigua');
  assert.equal(payment.baseIrrfImpressa, 40000);
  assert.equal(payment.rendimentosTributaveis, 50000);
  const out = await runTool(sourcesFor(list), 'irpf', { ano: '2026' });
  assert.deepEqual(out.ajusteAnual.basesAmbiguas,
    [{ mes: '2026-09', baseImpressa: 40000, baseSoMensal: 17322.32, baseTodos: 47322.32 }]);
  assert.equal(out.ajusteAnual.rendimentosTributaveis, 12 * 20000 + 30000);
});

test('diferença de 1 centavo ainda reconcilia a base consolidada; 2 centavos não', async () => {
  const withBase = baseIrrf => [slip('2026-09', mensalRubrics(440491), { baseIrrf }), bonus()];
  assert.equal((await paymentOf(withBase(4732233))).composicaoBase, 'consolidada');
  assert.equal((await paymentOf(withBase(4732234))).composicaoBase, 'ambigua');
});

test('holerite "outro" isento não vira rendimento, mas a sua retenção conta', () => {
  const exempt = slip('2026-09', [earning(500000, 'REEMBOLSO', 'isento', '0700'), irrf(1000)], { tipo: 'outro' });
  const a = annualAdjustment({ doc: docOf([regular('2026-09'), exempt]), year: 2026 });
  assert.equal(a.income, 12 * 2000000);
  assert.equal(a.withheld, 12 * 385491 + 1000);
  assert.deepEqual([a.ignoredTypes, a.ambiguities, a.divergences], [[], [], []]);
});

test('base ausente: vale o tributável das rubricas de cada holerite', async () => {
  const list = [slip('2026-09', mensalRubrics(440491)), bonus()];
  const payment = await paymentOf(list);
  assert.equal(payment.rendimentosTributaveis, 50000);
  assert.equal(payment.composicaoBase, undefined);
  assert.equal(annualAdjustment({ doc: docOf(list), year: 2026 }).income, 12 * 2000000 + 3000000);
});

test('restituição de IRRF paga como provento não é rendimento nem altera o retido, e fica sinalizada', async () => {
  const refund = slip('2026-09', [earning(87000, 'Rest. IRRF Retido', 'provento', '1010')], { tipo: 'outro' });
  const list = [regular('2026-09'), refund];
  const payment = await paymentOf(list);
  assert.equal(payment.rendimentosTributaveis, 20000);
  assert.equal(payment.restituicaoIrrf, 870);
  const { ajusteAnual } = await runTool(sourcesFor(list), 'irpf', { ano: '2026' });
  assert.equal(ajusteAnual.rendimentosTributaveis, 12 * 20000);
  assert.equal(ajusteAnual.irrfRetido, 46258.92);
  assert.deepEqual(ajusteAnual.tiposIgnorados, []);
  assert.deepEqual(ajusteAnual.ignorados, [{ tipo: 'outro', mes: '2026-09', motivo: 'restituicaoIrrf', valor: 870 }]);
});

test('rescisão continua fora, listada com o motivo', () => {
  const severance = slip('2026-09', [earning(500000), irrf(1000)], { tipo: 'rescisao' });
  const a = annualAdjustment({ doc: docOf([regular('2026-09'), severance]), year: 2026 });
  assert.equal(a.income, 12 * 2000000);
  assert.deepEqual(a.ignoredTypes, ['rescisao']);
  assert.deepEqual(a.ignored, [{ type: 'rescisao', month: '2026-09', reason: 'rescisao', value: 500000 }]);
});

test('"outro" abatido por desconto de compensação do mensal conta uma vez', () => {
  const settled = slip('2026-09', [...mensalRubrics(385491), rub('3001', 'DESC. ABONO PAGO', 'desconto', 300000, 'compensacao')]);
  const advance = slip('2026-09', [earning(300000, 'ABONO', 'provento', '0500')], { tipo: 'outro', disponibilidade: '2026-09-10' });
  assert.equal(annualAdjustment({ doc: docOf([settled, advance]), year: 2026 }).income, 12 * 2000000);
});

test('mês só com "outro" projeta o salário e soma o abono', () => {
  const alone = slip('2026-10', [earning(300000, 'ABONO', 'provento', '0500'), irrf(50000)], { tipo: 'outro' });
  const a = annualAdjustment({ doc: docOf([regular('2026-09'), alone]), year: 2026 });
  assert.equal(a.income, 12 * 2000000 + 300000);
  assert.equal(a.withheld, 12 * 385491 + 50000);
});

test('13º e PLR na mesma data ficam fora da composição, em tributação exclusiva', async () => {
  const thirteenth = slip('2026-09', [earning(1000000), irrf(100000)], { tipo: 'decimoTerceiro', parcela: 2 });
  const plr = slip('2026-09', [earning(700000), irrf(70000)], { tipo: 'plr' });
  const list = [CONSOLIDATED, bonus(), thirteenth, plr];
  const payment = await paymentOf(list);
  assert.equal(payment.rendimentosTributaveis, 50000);
  const a = annualAdjustment({ doc: docOf(list), year: 2026 });
  assert.equal(a.income, 12 * 2000000 + 3000000);
  assert.deepEqual([a.exclusive.thirteenth.withheld, a.exclusive.plr.withheld], [100000, 70000]);
});

test('ano de outra tabela segue a mesma composição', () => {
  const list = [slip('2025-09', mensalRubrics(440491), { baseIrrf: 4732232 }),
    slip('2025-09', [earning(3000000, 'ABONO', 'provento', '0500'), irrf(770000)], { tipo: 'outro' })];
  const a = annualAdjustment({ doc: docOf(list), year: 2025 });
  assert.equal(a.tableYear, 2025);
  assert.equal(a.income, 12 * 2000000 + 3000000);
  // Os 11 meses projetados usam a tabela do próprio mês: 3.867,64 até abril, 3.854,91 a partir de maio.
  assert.equal(a.withheld, 440491 + 770000 + 4 * 386764 + 7 * 385491);
});

test('paridade página × MCP e avisos da composição na página', async () => {
  const refund = slip('2026-08', [earning(87000, 'Rest. IRRF Retido', 'provento', '1010')], { tipo: 'outro' });
  const list = [refund, slip('2026-09', mensalRubrics(440491), { baseIrrf: 4000000 }), bonus()];
  const adjustment = annualAdjustment({ doc: docOf(list), year: 2026 });
  const { ajusteAnual } = await runTool(sourcesFor(list), 'irpf', { ano: '2026' });
  assert.equal(Math.round(ajusteAnual.rendimentosTributaveis * 100), adjustment.income);
  assert.equal(Math.round(ajusteAnual.irrfRetido * 100), adjustment.withheld);
  const view = modelFor(createLocaleContext('pt-BR')).irpfView({ year: 2026, manual: {}, adjustment });
  assert.match(view.observations.join(' '), /restituição de imposto/);
  assert.match(view.divergences.join(' '), /pagos na mesma data/);
});

test('recibo de férias na mesma data tem base própria: não torna o mensal ambíguo nem conta duas vezes', async () => {
  const vacation = slip('2026-09', [earning(600000, 'FERIAS', 'provento', '0800'), irrf(50000)], { tipo: 'ferias' });
  const list = [regular('2026-09'), vacation];
  const payment = await paymentOf(list);
  assert.deepEqual([payment.rendimentosTributaveis, payment.composicaoBase], [26000, undefined]);
  const odd = [slip('2026-09', mensalRubrics(385491), { baseIrrf: 1500000 }), vacation];
  const a = annualAdjustment({ doc: docOf(odd), year: 2026 });
  assert.deepEqual([a.ambiguities, a.divergences.length], [[], 1]);
});

test('base consolidada que inclui o recibo de férias: férias contadas uma vez', async () => {
  const vacation = slip('2026-09', [earning(600000, 'FERIAS', 'provento', '0800'), irrf(165000)], { tipo: 'ferias' });
  // (20.000 + 6.000) − 988,09 − 1.500 − 189,59 = 23.322,32
  const list = [slip('2026-09', mensalRubrics(385491), { baseIrrf: 2332232 }), vacation];
  const payment = await paymentOf(list);
  assert.deepEqual([payment.rendimentosTributaveis, payment.baseIrrf, payment.composicaoBase], [26000, 23322.32, 'consolidada']);
  assert.equal(annualAdjustment({ doc: docOf(list), year: 2026 }).income, 12 * 2000000 + 600000);
});

test('a restituição de IRRF é reconhecida pela descrição, sem confundir com outras rubricas', () => {
  const income = descricao => annualAdjustment({ year: 2026, doc: docOf([regular('2026-09'),
    slip('2026-09', [earning(87000, descricao, 'provento', '1010')], { tipo: 'outro' })]) }).income - 12 * 2000000;
  for (const name of ['RESTITUIÇÃO DE IMPOSTO DE RENDA', 'Devolução IRRF', 'ESTORNO IR']) assert.equal(income(name), 0, name);
  for (const name of ['RESTAURANTE IR E VIR', 'ABONO IR', 'DEVOLUCAO DE FALTAS']) assert.equal(income(name), 87000, name);
});

function vacationSettlement({ initialBase = 901041, revisedBase = 1061041, salaryBase = 1732232 } = {}) {
  const month = '2026-09';
  const vacation = slip(month, [
    earning(1000000, 'Gratificação de férias'), inss(50000), pension(30000), irrf(156913),
  ], { tipo: 'ferias', disponibilidade: '2026-09-08', baseIrrfFerias: initialBase });
  const salary = slip(month, [
    ...mensalRubrics(385491),
    earning(1000000, 'Gratificação de férias reav.', 'compensacao', '0101'),
    rub('2101', 'Desconto gratificação de férias', 'desconto', 1000000, 'compensacao'),
    earning(200000, 'Férias no mês', 'provento', '0102'),
    rub('2002', 'Previdência s/ férias', 'desconto', 40000, 'previdencia'),
    rub('2003', 'IRRF - Férias recálculo', 'desconto', 44000, 'imposto'),
  ], { baseIrrf: salaryBase, baseIrrfFerias: revisedBase });
  return [salary, vacation];
}

test('recibo de férias usa a base própria e as deduções do pagamento', async () => {
  const p = await paymentOf(vacationSettlement(), '2026-09-08');
  assert.deepEqual([p.baseIrrf, p.baseIrrfImpressa, p.inss, p.previdenciaDedutivel, p.deducaoDependentes],
    [9010.41, 9010.41, 500, 300, 189.59]);
  assert.equal(p.irrfCalculado, 1569.13);
  assert.equal(p.irrfRetido, 1569.13);
});

test('mensal separa a base do salário e agrega somente o complemento calculado de férias', async () => {
  const p = await paymentOf(vacationSettlement());
  assert.deepEqual([p.rendimentosTributaveis, p.baseIrrf, p.previdenciaDedutivel], [20000, 17322.32, 1500]);
  assert.deepEqual([p.irrfComplementarFerias, p.irrfCalculado, p.irrfRetido], [440, 4294.91, 4294.91]);
});

test('recibo de férias tolera base impressa um centavo maior e mantém o complemento calculado', async () => {
  const list = vacationSettlement({ initialBase: 901042 });
  const receipt = await paymentOf(list, '2026-09-08');
  assert.deepEqual([receipt.baseIrrf, receipt.baseIrrfImpressa, receipt.outrasDeducoes, receipt.irrfCalculado],
    [9010.42, 9010.42, 0, 1569.14]);
  assert.equal((await paymentOf(list)).irrfComplementarFerias, 440);
});

test('mensal calcula o complemento de férias com um centavo de diferença na dedução salarial', async () => {
  for (const salaryBase of [1732231, 1732233]) {
    const p = await paymentOf(vacationSettlement({ salaryBase }));
    assert.deepEqual([p.baseIrrf, p.baseIrrfImpressa, p.irrfComplementarFerias, p.irrfCalculado],
      [salaryBase / 100, salaryBase / 100, 440, 4294.91]);
  }
});

test('dois centavos fora da tolerância sinalizam composição de férias ambígua', async () => {
  const list = vacationSettlement({ initialBase: 901043 });
  const payments = [await paymentOf(list, '2026-09-08'), await paymentOf(list)];
  for (const salaryBase of [1732230, 1732234]) payments.push(await paymentOf(vacationSettlement({ salaryBase })));
  for (const p of payments) {
    assert.deepEqual([p.composicaoBase, p.baseIrrf, p.irrfCalculado], ['ferias-compensada', null, null]);
  }
});

test('complemento calculado deduz o crédito do recibo e expõe diferença real na retenção mensal', async () => {
  const [salary, vacation] = vacationSettlement();
  const receipt = slip(vacation.competencia, [...vacation.rubricas.slice(0, -1), irrf(150000)], {
    tipo: 'ferias', disponibilidade: vacation.disponibilidade, baseIrrfFerias: vacation.baseIrrfFerias,
  });
  const p = await paymentOf([salary, receipt]);
  assert.deepEqual([p.irrfComplementarFerias, p.irrfCalculado, p.irrfRetido], [509.13, 4364.04, 4294.91]);
});

test('recálculo sem base de férias destacada sinaliza o mensal e omite a comparação', async () => {
  const p = await paymentOf(vacationSettlement({ revisedBase: null }));
  assert.deepEqual([p.composicaoBase, p.irrfCalculado, p.irrfRetido], ['ferias-compensada', null, 4294.91]);
});

test('pagamento de férias usa a base impressa mesmo sem as deduções identificadas por rubrica', async () => {
  const [, vacation] = vacationSettlement();
  const receipt = slip(vacation.competencia, [vacation.rubricas[0], irrf(156913)], {
    tipo: 'ferias', disponibilidade: vacation.disponibilidade, baseIrrf: vacation.baseIrrfFerias, dependentesIrrf: null,
  });
  const p = await paymentOf([receipt], receipt.disponibilidade);
  assert.deepEqual([p.baseIrrf, p.outrasDeducoes, p.irrfCalculado], [9010.41, 989.59, 1569.13]);
});

test('recálculo de férias mantém os totais e o saldo do ajuste anual', () => {
  const annual = annualAdjustment({ doc: docOf([...EARLIER, ...vacationSettlement()]), year: 2026, project: false });
  assert.deepEqual([annual.income, annual.withheld, annual.due, annual.balance],
    [19040000, 3670332, 3434167, -236165]);
});

test('mensal abate a antecipação externa identificada no bruto de férias reapresentado', async () => {
  const [salary, vacation] = vacationSettlement();
  const monthlySlip = slip(salary.competencia, [
    ...salary.rubricas.filter(r => !['0101', '2101', '0102'].includes(r.codigo)),
    earning(1200000, 'Férias no mês', 'provento', '0102'),
    rub('2101', 'Desconto antecipação de férias', 'desconto', 1000000, 'outro'),
  ], { baseIrrf: salary.baseIrrf, baseIrrfFerias: salary.baseIrrfFerias });
  const p = await paymentOf([monthlySlip, vacation]);
  assert.deepEqual([p.irrfComplementarFerias, p.irrfCalculado], [440, 4294.91]);
});

test('mensal com recálculo e recibo sem base ou deduções identificáveis sinaliza os pagamentos', async () => {
  const [salary, vacation] = vacationSettlement();
  const receipt = slip(vacation.competencia, [vacation.rubricas[0], irrf(156913)], {
    tipo: 'ferias', disponibilidade: vacation.disponibilidade, dependentesIrrf: null,
  });
  const out = await runTool(sourcesFor([salary, receipt]), 'irpf', { ano: '2026' });
  assert.deepEqual(out.pagamentos.map(p => [p.composicaoBase, p.irrfCalculado]),
    [['ferias-compensada', null], ['ferias-compensada', null]]);
});
