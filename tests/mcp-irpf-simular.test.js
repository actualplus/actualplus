'use strict';
// Ferramenta MCP `irpf_simular`: cenários fiscais anuais sobre o mesmo motor do `irpf`.
// Holerites e campos manuais são fictícios; valores esperados calculados à mão.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTool } = require('../daemon/mcp-tool-calls.js');

/** @param {string} codigo @param {string} tipo @param {number} valor @param {string} natureza @param {string} descricao */
const rubric = (codigo, tipo, valor, natureza, descricao) =>
  ({ codigo, descricao, referencia: null, tipo, valor, natureza, saldoDevedor: null });

/** Holerite fictício; valores em centavos. */
function slip(competencia, { tipo = 'mensal', bruto, inss = 0, irrf = 0, prev = 0, parcela = null,
  disponibilidade = null, extra = [] }) {
  const rubricas = [rubric('0001', 'vencimento', bruto, 'provento', 'SALARIO'), ...extra];
  if (inss) rubricas.push(rubric('1001', 'desconto', inss, 'imposto', 'INSS'));
  if (irrf) rubricas.push(rubric('1002', 'desconto', irrf, 'imposto', 'IRRF'));
  if (prev) rubricas.push(rubric('2001', 'desconto', prev, 'previdencia', 'PREV COMPL'));
  return { competencia, tipo, parcela, rubricas, totalVencimentos: bruto, totalDescontos: inss + irrf + prev,
    liquido: bruto - inss - irrf - prev, baseIrrf: null, baseIrrfFerias: null, aliquotaIrrf: null,
    dependentesIrrf: null, disponibilidade };
}

const months = (year, count, values) => Array.from({ length: count },
  (_, i) => slip(`${year}-${String(i + 1).padStart(2, '0')}`, values));

const docOf = list => ({ schemaVersion: 2, naturezas: {}, bancos: {},
  holerites: Object.fromEntries(list.map(p => [`${p.competencia}:${p.tipo}`, p])) });

/** Só as três leituras permitidas: qualquer outra fonte (escrita, rede, sync, IA) reprova o teste. */
function sourcesFor(list, { manual = null, today = '2027-03-01' } = {}) {
  const doc = docOf(list);
  const allowed = { payslips: async () => structuredClone(doc), irpfManual: async () => manual, today: () => today };
  return new Proxy(allowed, { get: (target, key) => {
    if (key in target || typeof key === 'symbol' || key === 'then') return target[key];
    throw new Error(`fonte não permitida: ${String(key)}`);
  } });
}

const scenario = (id, extra = {}) => ({ id, label: `Cenário ${id}`, ...extra });
const simulate = (sources, ano, scenarios, extra = {}) =>
  runTool(sources, 'irpf_simular', { ano, scenarios, ...extra });

const MANUAL = { outrasRendas: 500000, irrfOutrasRendas: 20000, despesasMedicas: 120000, educacao: [100000],
  dependentes: 1 };
/** Três meses reais com adiantamento conciliado; o resto e o 13º são projetados. */
const PARTIAL = [
  ...months(2026, 3, { bruto: 1000000, inss: 98809, irrf: 150000, prev: 50000 }),
  slip('2026-02', { tipo: 'adiantamento', bruto: 300000 }),
  slip('2026-03', { tipo: 'outro', bruto: 100000, extra: [rubric('9', 'desconto', 300000, 'compensacao', 'DESC ADIANT')] }),
];
/** 12 × 10.000,00: INSS 11.857,08 no ano, IRRF 18.000,00. */
const FULL = year => months(year, 12, { bruto: 1000000, inss: 98809, irrf: 150000 });

test('T01.1: cenário vazio em projected reproduz o irpf ao centavo', async () => {
  const sources = sourcesFor(PARTIAL, { manual: MANUAL, today: '2026-04-10' });
  const irpf = await runTool({ payslips: sources.payslips, irpfManual: sources.irpfManual }, 'irpf', { ano: '2026' });
  const out = await simulate(sources, '2026', [scenario('vazio')]);
  const a = irpf.ajusteAnual;
  for (const result of [out.baseline, out.scenarios[0]]) {
    assert.equal(result.taxableIncome, a.rendimentosTributaveis);
    assert.deepEqual(result.eligibleDeductionsByType, { socialSecurity: a.deducoes.inss,
      complementaryPension: a.deducoes.previdenciaDedutivel, dependents: a.deducoes.dependentes,
      medical: a.deducoes.saude, education: a.deducoes.instrucao });
    assert.equal(result.pensionDeductionLimit, a.deducoes.previdenciaLimite12);
    assert.equal(result.taxBase, a.baseCalculo);
    assert.equal(result.taxDue, a.impostoDevido);
    assert.equal(result.withheldTax, a.irrfRetido);
    assert.equal(result.settlementBalance, a.saldo);
    assert.equal(result.exclusiveTaxation.thirteenthSalary.gross, a.tributacaoExclusiva.decimoTerceiro.bruto);
    assert.equal(result.exclusiveTaxation.thirteenthSalary.projected, true);
  }
  assert.equal(out.scenarios[0].comparison.taxSavingsVsBaseline, 0);
  assert.equal(out.scenarios[0].comparison.estimatedNetCashImpact, 0);
  assert.equal(out.meta.mode, 'projected');
  assert.equal(out.estimate, true);
  assert.equal(out.taxYear, 2026);
  assert.equal(out.filingYear, 2027);
  assert.match(out.taxRulesVersion, /^2026\./);
  assert.ok(out.officialSources.every(s => s.url.startsWith('https://') && s.effective && s.verifiedAt));
  assert.ok(out.assumptions.some(text => /último mensal/.test(text)));
});

test('T01.2: previdência acima do teto não passa dele; renda adicional eleva o teto', async () => {
  const out = await simulate(sourcesFor(FULL(2026)), '2026', [
    scenario('teto', { additionalEligiblePensionContribution: 20000 }),
    scenario('renda', { additionalEligiblePensionContribution: 20000, additionalTaxableIncome: 10000 }),
  ]);
  const [teto, renda] = out.scenarios;
  assert.equal(teto.pensionDeductionLimit, 14400);
  assert.equal(teto.eligibleDeductionsByType.complementaryPension, 14400);
  assert.equal(teto.pensionDeductionRemaining, 0);
  assert.equal(renda.pensionDeductionLimit, 15600);
  assert.equal(renda.eligibleDeductionsByType.complementaryPension, 15600);
  assert.equal(teto.comparison.incrementalCashOutflow, 20000);
  assert.ok(teto.hypotheses.some(h => h.field === 'additionalEligiblePensionContribution' && h.requirements.length > 0));
});

test('T01.3: retenção adicional muda o acerto, não o imposto devido nem a economia', async () => {
  const out = await simulate(sourcesFor(FULL(2026)), '2026', [scenario('ret', { additionalWithheldTax: 1000 })]);
  const [result] = out.scenarios;
  assert.equal(result.taxDue, out.baseline.taxDue);
  assert.equal(result.withheldTax, out.baseline.withheldTax + 1000);
  assert.equal(result.settlementBalance, Math.round((out.baseline.settlementBalance - 1000) * 100) / 100);
  assert.equal(result.comparison.taxSavingsVsBaseline, 0);
  assert.equal(result.comparison.incrementalCashOutflow, 0);
  assert.equal(result.comparison.estimatedNetCashImpact, 0);
});

// Rendimentos anuais em centavos abaixo, no limite e acima do teto de cada ano (20%).
const SIMPLIFIED_CASES = [
  [2025, 6000000, 12000], [2025, 8377170, 16754.34], [2025, 12000000, 16754.34],
  [2026, 6000000, 12000], [2026, 8820000, 17640], [2026, 12000000, 17640],
];

test('T01.4: desconto simplificado por ano substitui todas as deduções legais', async () => {
  for (const [year, total, discount] of SIMPLIFIED_CASES) {
    const bruto = Math.floor(total / 12);
    const slips = months(year, 12, { bruto, inss: 50000, prev: 10000 });
    slips[11] = slip(`${year}-12`, { bruto: total - 11 * bruto, inss: 50000, prev: 10000 });
    const manual = { despesasMedicas: 120000, educacao: [100000], dependentes: 2 };
    const out = await simulate(sourcesFor(slips, { manual }), String(year),
      [scenario('s', { filingMethod: 'simplified' })]);
    const [result] = out.scenarios;
    assert.deepEqual(result.eligibleDeductionsByType, { simplifiedDiscount: discount }, `${year} ${total}`);
    assert.equal(result.taxBase, Math.round(total - discount * 100) / 100);
    assert.equal(result.method, 'simplified');
    assert.equal(result.pensionDeductionLimit, null);
  }
});

test('T01.4: redutor de 2026 usa os rendimentos tributáveis nos dois métodos', async () => {
  const out = await simulate(sourcesFor(months(2026, 12, { bruto: 600000, inss: 64151 })), '2026',
    [scenario('s', { filingMethod: 'compare' })]);
  const [legal, simplified] = out.scenarios[0].alternatives;
  // redutor 8.429,73 − 0,095575 × 72.000 = 1.548,33
  assert.equal(legal.taxReduction, 1548.33);
  assert.equal(simplified.taxReduction, 1548.33);
});

test('T01.4: compare mostra o vencedor de cada lado', async () => {
  // Sem deduções legais o simplificado vence; com 40.000 de saúde, as deduções legais vencem.
  const out = await simulate(sourcesFor(FULL(2026)), '2026',
    [scenario('saude', { filingMethod: 'compare', additionalEligibleMedicalExpenses: 40000 })]);
  const [result] = out.scenarios;
  assert.equal(result.comparison.baselineMethod, 'simplified');
  assert.equal(result.comparison.scenarioMethod, 'legal_deductions');
  assert.equal(result.method, 'legal_deductions');
  assert.equal(result.alternatives.length, 2);
  assert.equal(result.comparison.taxSavingsVsBaseline,
    Math.round((result.comparison.baselineTaxDue - result.taxDue) * 100) / 100);
  assert.equal(result.comparison.estimatedNetCashImpact,
    Math.round((-40000 + result.comparison.taxSavingsVsBaseline) * 100) / 100);
});

test('T01.4: empate em compare fica com deduções legais e é declarado', async () => {
  // Imposto zero pelos dois métodos.
  const out = await simulate(sourcesFor(months(2026, 12, { bruto: 200000 })), '2026',
    [scenario('e', { filingMethod: 'compare' })]);
  assert.equal(out.scenarios[0].method, 'legal_deductions');
  assert.equal(out.scenarios[0].methodTie, true);
});

test('renda, INSS e instrução hipotéticos entram pelas regras do ano', async () => {
  const out = await simulate(sourcesFor(FULL(2026), { manual: MANUAL }), '2026', [scenario('h', {
    additionalEligibleSocialSecurityContribution: 100, additionalEligibleEducationExpenses: 9000 })]);
  const [result] = out.scenarios;
  assert.equal(result.eligibleDeductionsByType.socialSecurity,
    Math.round((out.baseline.eligibleDeductionsByType.socialSecurity + 100) * 100) / 100);
  // titular já usou 1.000,00 do limite de 3.561,50
  assert.equal(result.eligibleDeductionsByType.education, 3561.5);
});

test('T01.5: ano sem tabela oficial ou sem holerite não gera resultado', async () => {
  for (const [ano, slips, reason] of [['2027', FULL(2027), 'regras_do_ano_nao_verificadas'],
    ['2026', FULL(2025), 'sem_holerite_no_ano']]) {
    const out = await simulate(sourcesFor(slips), ano, [scenario('a')]);
    assert.equal(out.meta.available, false);
    assert.deepEqual(out.baseline, { available: false, reason });
    assert.deepEqual(out.scenarios, [{ id: 'a', label: 'Cenário a', filingMethod: 'legal_deductions', available: false, reason }]);
  }
});

test('T01.6: mês com folha não é projetado de novo', async () => {
  const out = await simulate(sourcesFor(PARTIAL, { today: '2026-04-10' }), '2026', [scenario('a')]);
  const { payroll } = out.coverageByIncomeType;
  assert.deepEqual(payroll.realizedMonths, ['2026-01', '2026-02', '2026-03']);
  assert.equal(payroll.projectedMonths.length, 9);
  assert.equal(Math.round((payroll.realized + payroll.projected) * 100), Math.round(out.baseline.taxableIncome * 100));
  assert.equal(payroll.projected, 90000);
});

test('T01.6: projected trata folha com crédito futuro como projetada na cobertura', async () => {
  const slips = [...months(2026, 3, { bruto: 1000000, irrf: 150000 }),
    slip('2026-04', { bruto: 1000000, irrf: 150000, disponibilidade: '2026-04-30' })];
  const sources = sourcesFor(slips, { today: '2026-04-10' });
  const irpf = await runTool({ payslips: sources.payslips, irpfManual: sources.irpfManual }, 'irpf', { ano: '2026' });
  const out = await simulate(sources, '2026', [scenario('a')]);
  const { payroll } = out.coverageByIncomeType;
  assert.deepEqual(payroll.realizedMonths, ['2026-01', '2026-02', '2026-03']);
  assert.equal(payroll.realized, 30000);
  assert.equal(payroll.projected, 90000);
  assert.equal(Math.round((payroll.realized + payroll.projected) * 100), Math.round(out.baseline.taxableIncome * 100));
  assert.ok(payroll.projectedMonths.includes('2026-04'));
  assert.equal(payroll.projectedMonths.length, 9);
  const a = irpf.ajusteAnual;
  assert.equal(out.baseline.taxableIncome, a.rendimentosTributaveis);
  assert.equal(out.baseline.taxDue, a.impostoDevido);
  assert.equal(out.baseline.settlementBalance, a.saldo);
});

test('T01.6: projected sem folha até hoje mantém o cenário com realizado zero', async () => {
  const slips = [slip('2026-09', { bruto: 1000000, irrf: 150000, disponibilidade: '2026-09-30' })];
  const sources = sourcesFor(slips, { today: '2026-04-10' });
  const out = await simulate(sources, '2026', [scenario('a')]);
  const { payroll } = out.coverageByIncomeType;
  assert.equal(out.meta.available, true);
  assert.equal(out.baseline.available, true);
  assert.equal(out.scenarios[0].available, true);
  assert.equal(payroll.realized, 0);
  assert.deepEqual(payroll.realizedMonths, []);
  assert.equal(payroll.projected, out.baseline.taxableIncome);
  assert.equal(payroll.projectedMonths.length, 12);
  assert.ok(payroll.projectedMonths.includes('2026-09'));
});

test('T01.6: realized não projeta nada e ignora folha posterior ao corte', async () => {
  const slips = [...months(2026, 3, { bruto: 1000000, irrf: 150000 }),
    slip('2026-04', { bruto: 1000000, irrf: 150000, disponibilidade: '2026-04-30' })];
  const out = await simulate(sourcesFor(slips, { today: '2026-04-10' }), '2026', [scenario('a')], { mode: 'realized' });
  assert.equal(out.baseline.taxableIncome, 30000);
  assert.equal(out.baseline.withheldTax, 4500);
  assert.equal(out.baseline.exclusiveTaxation.thirteenthSalary, null);
  assert.equal(out.meta.cutoffDate, '2026-04-10');
  assert.equal(out.meta.partial, true);
  assert.deepEqual(out.coverageByIncomeType.payroll.projectedMonths, []);
  assert.equal(out.coverageByIncomeType.payroll.projected, 0);
});

test('realized: ano fechado não é parcial; sem folha até o corte é indisponível', async () => {
  const closed = await simulate(sourcesFor(FULL(2026)), '2026', [scenario('a')], { mode: 'realized' });
  assert.equal(closed.meta.partial, false);
  const early = await simulate(sourcesFor(FULL(2026), { today: '2026-01-10' }), '2026', [scenario('a')], { mode: 'realized' });
  assert.equal(early.baseline.reason, 'sem_holerite_ate_o_corte');
});

test('sem rendimento tributável a alíquota efetiva é null', async () => {
  const plr = slip('2026-03', { tipo: 'plr', bruto: 500000, irrf: 40000 });
  const out = await simulate(sourcesFor([plr], { today: '2027-01-10' }), '2026', [scenario('a')], { mode: 'realized' });
  assert.equal(out.baseline.effectiveTaxRate, null);
  assert.equal(out.baseline.exclusiveTaxation.plr.gross, 5000);
});

test('entrada inválida é rejeitada', async () => {
  const sources = sourcesFor(FULL(2026));
  const bad = [
    [], Array.from({ length: 11 }, (_, i) => scenario(`s${i}`)), [scenario('a'), scenario('a')],
    [scenario('a', { additionalTaxableIncome: -1 })], [scenario('a', { additionalTaxableIncome: Infinity })],
    [scenario('a', { outro: 1 })], [{ id: 'a' }], [scenario('a', { filingMethod: 'x' })],
  ];
  for (const scenarios of bad) {
    await assert.rejects(simulate(sources, '2026', scenarios), /invalid_arguments/, JSON.stringify(scenarios));
  }
  await assert.rejects(simulate(sources, '2026', [scenario('a')], { mode: 'x' }), /invalid_arguments/);
});
