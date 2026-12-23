'use strict';
// Ferramentas MCP `holerite_detalhe` e `irpf`: detalhe do holerite, comparação entre meses e
// estimativa do IRPF, sobre documentos de holerite em memória.
require('./_setup');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runTool } = require('../daemon/mcp-tool-calls.js');
const { fakeSources } = require('./_mcp-fixture.js');
const { buildScenarioPayroll } = require('../actual/cenario-folha.js');
const Cenario = require('../web/cenario-model.js');

/** @param {string} codigo @param {string} tipo @param {number} valor @param {string} natureza @param {string} [descricao] */
const rubric = (codigo, tipo, valor, natureza, descricao = `Rubrica ${codigo}`) =>
  ({ codigo, descricao, referencia: null, tipo, valor, natureza, saldoDevedor: null });

/** Holerite mínimo: o que não é informado vem null, como no importador. */
function slip(overrides) {
  return { competencia: '2026-10', tipo: 'mensal', parcela: null, rubricas: [], totalVencimentos: 0, totalDescontos: 0, liquido: 0,
    baseIrrf: null, baseIrrfFerias: null, aliquotaIrrf: null, dependentesIrrf: null, saldoFgts: null, fgtsRecolher: null,
    basePrevidencia: null, baseFgts: null, baseInss: null, disponibilidade: null, ...overrides };
}

// Mensal: 8.000,00 com INSS 921,51 e 2 dependentes → base 6.699,31; 27,5% − 908,73 = 933,58.
const MENSAL = slip({
  rubricas: [rubric('0001', 'vencimento', 800000, 'provento', 'Salário'), rubric('0100', 'desconto', 92151, 'imposto', 'INSS'),
    rubric('0101', 'desconto', 93358, 'imposto', 'IRRF')],
  totalVencimentos: 800000, totalDescontos: 185509, liquido: 614491, baseIrrf: 669931, aliquotaIrrf: 27.5, dependentesIrrf: 2,
  baseInss: 800000, baseFgts: 800000, basePrevidencia: 800000, fgtsRecolher: 64000, disponibilidade: '2026-10-30',
});
const ABONO = slip({
  tipo: 'outro', rubricas: [rubric('0500', 'vencimento', 100000, 'provento', 'Abono'), rubric('0101', 'desconto', 0, 'imposto', 'IRRF')],
  totalVencimentos: 100000, liquido: 100000, dependentesIrrf: 2, disponibilidade: '2026-10-30',
});
const PLR = slip({
  competencia: '2026-03', tipo: 'plr', rubricas: [rubric('0600', 'vencimento', 500000, 'provento', 'PLR'), rubric('0101', 'desconto', 40000, 'imposto', 'IRRF')],
  totalVencimentos: 500000, totalDescontos: 40000, liquido: 460000, disponibilidade: '2026-03-20',
});
const SETEMBRO = slip({
  competencia: '2026-09', rubricas: [rubric('0001', 'vencimento', 780000, 'provento', 'Salário')], totalVencimentos: 780000, liquido: 600000,
  disponibilidade: '2026-09-30',
});
// Mensal com previdência fora da base (plano família) e participação em saúde: 10.000,00 − INSS 988,09
// − saúde 200,00 = base 8.811,91; a previdência de 400,00 só sai do líquido.
const FORA_DA_BASE = slip({
  rubricas: [rubric('0001', 'vencimento', 1000000, 'provento', 'Salário'), rubric('0100', 'desconto', 98809, 'imposto', 'INSS'),
    rubric('0101', 'desconto', 151455, 'imposto', 'IRRF'), rubric('2001', 'desconto', 40000, 'previdencia', 'PLANO FAMILIA'),
    rubric('3001', 'desconto', 20000, 'saude', 'PARTICIPACAO PLANO SAUDE')],
  totalVencimentos: 1000000, totalDescontos: 310264, liquido: 689736, baseIrrf: 881191, dependentesIrrf: 0,
  disponibilidade: '2026-10-30',
});
const ADIANTAMENTO = slip({ tipo: 'adiantamento', rubricas: [rubric('0500', 'vencimento', 300000, 'provento', 'Adiantamento')],
  totalVencimentos: 300000, liquido: 300000, disponibilidade: '2026-10-15' });
const RESCISAO = slip({ tipo: 'rescisao', rubricas: [rubric('0700', 'vencimento', 500000, 'provento', 'Rescisão')],
  totalVencimentos: 500000, liquido: 500000, disponibilidade: '2026-10-20' });

const docOf = list => ({ schemaVersion: 1, naturezas: {}, bancos: {},
  holerites: Object.fromEntries(list.map(p => [`${p.competencia}:${p.tipo}`, p])) });

function sourcesFor(list, manual = null) {
  return { ...fakeSources(), payslips: async () => docOf(list), irpfManual: async () => manual };
}

test('holerite_detalhe: mensal e outro da competência, valores em reais e rubricas', async () => {
  const out = await runTool(sourcesFor([MENSAL, ABONO, SETEMBRO]), 'holerite_detalhe', { mes: '2026-10' });
  assert.equal(out.found, true);
  assert.deepEqual(out.holerites.map(h => h.tipo), ['mensal', 'outro']);
  const [mensal] = out.holerites;
  assert.equal(mensal.totalVencimentos, 8000);
  assert.equal(mensal.liquido, 6144.91);
  assert.equal(mensal.baseIrrf, 6699.31);
  assert.equal(mensal.fgtsRecolher, 640);
  assert.equal(mensal.aliquotaIrrf, 27.5);
  assert.equal(mensal.dependentesIrrf, 2);
  assert.equal(mensal.disponibilidade, '2026-10-30');
  assert.deepEqual(mensal.rubricas[1], { codigo: '0100', descricao: 'INSS', referencia: null, tipo: 'desconto', natureza: 'imposto', valor: 921.51 });
  assert.ok(mensal.rubricas.every(r => !('saldoDevedor' in r) && !('conta' in r)));
});

test('holerite_detalhe: filtro por tipo e campos opcionais ausentes vêm null', async () => {
  const out = await runTool(sourcesFor([MENSAL, ABONO]), 'holerite_detalhe', { mes: '2026-10', tipo: 'outro' });
  assert.equal(out.tipo, 'outro');
  assert.equal(out.holerites.length, 1);
  assert.equal(out.holerites[0].baseIrrf, null);
  assert.equal(out.holerites[0].basePrevidencia, null);
  assert.equal(out.holerites[0].aliquotaIrrf, null);
  assert.equal(out.holerites[0].rubricas[0].referencia, null);
});

test('holerite_detalhe: aceita todos os tipos de holerite, inclusive adiantamento e rescisão', async () => {
  const sources = sourcesFor([ADIANTAMENTO, RESCISAO]);
  for (const tipo of ['adiantamento', 'rescisao']) {
    const out = await runTool(sources, 'holerite_detalhe', { mes: '2026-10', tipo });
    assert.equal(out.found, true);
    assert.deepEqual(out.holerites.map(h => h.tipo), [tipo]);
  }
});

test('holerite_detalhe: mês sem holerite devolve lista vazia e found=false', async () => {
  const out = await runTool(sourcesFor([MENSAL]), 'holerite_detalhe', { mes: '2025-01' });
  assert.deepEqual({ found: out.found, holerites: out.holerites }, { found: false, holerites: [] });
});

test('holerite_detalhe: entrada inválida é recusada', async () => {
  const sources = sourcesFor([MENSAL]);
  await assert.rejects(runTool(sources, 'holerite_detalhe', {}), /mes é obrigatório/);
  await assert.rejects(runTool(sources, 'holerite_detalhe', { mes: '2026-13' }), /fora do formato/);
  await assert.rejects(runTool(sources, 'holerite_detalhe', { mes: '2026-10', tipo: 'x' }), /tipo deve ser/);
  await assert.rejects(runTool(sources, 'holerite_detalhe', { mes: '2026-10', extra: 1 }), /campo não permitido/);
});

test('holerite_detalhe: compararCom traz diferença por rubrica e base, com a base do IRRF somada por data', async () => {
  const out = await runTool(sourcesFor([MENSAL, ABONO, SETEMBRO]), 'holerite_detalhe', { mes: '2026-10', compararCom: '2026-09' });
  const salary = out.comparacao.rubricas.find(r => r.codigo === '0001');
  assert.deepEqual([salary.atual, salary.anterior, salary.diferenca], [8000, 7800, 200]);
  const abono = out.comparacao.rubricas.find(r => r.codigo === '0500');
  assert.deepEqual([abono.atual, abono.anterior, abono.diferenca], [1000, null, 1000]);
  const base = name => out.comparacao.bases.find(b => b.base === name);
  assert.equal(base('liquido').diferenca, 1144.91);
  // out/2026: mensal + abono pagos em 30/10 → 9.000 − 921,51 − 379,18 (o INSS do abono não existe)
  assert.equal(base('baseIrrfCaixa').atual, 7699.31);
});

test('irpf: base do IRRF do mês decomposta, com holerites da mesma data somados', async () => {
  const out = await runTool(sourcesFor([MENSAL, ABONO]), 'irpf', { ano: '2026' });
  assert.equal(out.estimativa, true);
  assert.equal(out.pagamentos.length, 1);
  const [month] = out.pagamentos;
  assert.equal(month.disponibilidade, '2026-10-30');
  assert.equal(month.holerites.length, 2);
  assert.equal(month.rendimentosTributaveis, 9000);
  assert.equal(month.inss, 921.51);
  assert.equal(month.dependentes, 2);
  assert.equal(month.deducaoDependentes, 379.18);
  assert.equal(month.baseIrrf, 7699.31);
  assert.equal(month.faixaAliquota, 27.5);
  assert.equal(month.parcelaADeduzir, 908.73);
  assert.equal(month.redutorLei15270, 0);
  assert.equal(month.irrfCalculado, 1208.58); // 7.699,31 × 27,5% = 2.117,31 − 908,73
  assert.equal(month.irrfRetido, 933.58);
  assert.equal(month.aliquotaEfetiva, 13.43);
});

test('irpf: base do IRRF do mensal sozinho bate com a do holerite', async () => {
  const out = await runTool(sourcesFor([MENSAL]), 'irpf', { ano: '2026' });
  assert.equal(out.pagamentos[0].baseIrrf, 6699.31);
  assert.equal(out.pagamentos[0].irrfCalculado, 933.58);
  assert.equal(out.pagamentos[0].irrfRetido, 933.58);
});

test('irpf: PLR tem tributação exclusiva e fica fora da base mensal', async () => {
  const out = await runTool(sourcesFor([MENSAL, PLR]), 'irpf', { ano: '2026' });
  const plr = out.pagamentos.find(p => p.tributacaoExclusiva);
  assert.deepEqual({ retido: plr.irrfRetido, base: plr.baseIrrf }, { retido: 400, base: undefined });
  assert.equal(out.ajusteAnual.tributacaoExclusiva.plr.bruto, 5000);
});

test('irpf: ajuste anual sem campos manuais', async () => {
  const out = await runTool(sourcesFor([MENSAL]), 'irpf', { ano: '2026' });
  assert.equal(out.camposManuais, null);
  const adjustment = out.ajusteAnual;
  assert.equal(adjustment.deducoes.saude, 0);
  assert.equal(adjustment.deducoes.instrucao, 0);
  assert.equal(adjustment.dependentes, 2);
  assert.equal(adjustment.deducoes.dependentes, 4550.16);
  assert.deepEqual(adjustment.meses, { reais: 1, projetados: 11 });
  assert.equal(adjustment.saldo, Math.round((adjustment.impostoDevido - adjustment.irrfRetido) * 100) / 100);
  assert.ok(['restituir', 'pagar'].includes(adjustment.situacao));
});

test('irpf: ajuste anual com campos manuais', async () => {
  const manual = { outrasRendas: 100000, irrfOutrasRendas: 5000, despesasMedicas: 300000, educacao: [200000, 400000], dependentes: 1 };
  const base = await runTool(sourcesFor([MENSAL]), 'irpf', { ano: '2026' });
  const out = await runTool(sourcesFor([MENSAL], manual), 'irpf', { ano: '2026' });
  assert.deepEqual(out.camposManuais, { outrasRendas: 1000, irrfOutrasRendas: 50, despesasMedicas: 3000, educacao: [2000, 4000], dependentes: 1 });
  const adjustment = out.ajusteAnual;
  assert.equal(adjustment.rendimentosTributaveis, base.ajusteAnual.rendimentosTributaveis + 1000);
  assert.equal(adjustment.deducoes.saude, 3000);
  assert.equal(adjustment.deducoes.instrucao, 5561.5, 'titular 2.000,00 + dependente limitado a 3.561,50');
  assert.equal(adjustment.irrfRetido, base.ajusteAnual.irrfRetido + 50);
  assert.equal(adjustment.dependentes, 1);
});

test('irpf: ano sem holerite devolve ajuste null e lista vazia', async () => {
  const out = await runTool(sourcesFor([MENSAL]), 'irpf', { ano: '2024' });
  assert.deepEqual({ ajuste: out.ajusteAnual, pagamentos: out.pagamentos }, { ajuste: null, pagamentos: [] });
  assert.equal(out.simulacao, undefined);
});

test('irpf: simularBruto usa o último mensal do ano e a conta mensal da Projeção', async () => {
  const out = await runTool(sourcesFor([MENSAL]), 'irpf', { ano: '2026', simularBruto: 8000 });
  assert.deepEqual(out.simulacao, { mes: '2026-10', bruto: 8000, inss: 921.51, previdencia: 0, baseIrrf: 6699.31, impostoTabela: 933.58,
    redutorLei15270: 0, irrf: 933.58, liquidoEstimado: 6144.91 });
});

test('irpf: simularBruto passa a saúde e a previdência fora da base como o cenário da Projeção', async () => {
  const out = await runTool(sourcesFor([FORA_DA_BASE]), 'irpf', { ano: '2026', simularBruto: 10000 });
  assert.deepEqual(out.simulacao, { mes: '2026-10', bruto: 10000, inss: 988.09, previdencia: 0, baseIrrf: 8811.91,
    impostoTabela: 1514.55, redutorLei15270: 0, irrf: 1514.55, liquidoEstimado: 7097.36 });
  // O mesmo ganho vale o mesmo no cenário: a previdência de fora e a saúde não podem sumir da conta.
  const payroll = buildScenarioPayroll({ doc: docOf([FORA_DA_BASE]), today: '2026-10-01' });
  const delta = Cenario.payrollImpact({ payroll }, [{ id: 'op-1', type: 'payroll', kind: 'gain', amount: 10000, from: '2026-10-01' }]).deltaNet;
  const after = await runTool(sourcesFor([FORA_DA_BASE]), 'irpf', { ano: '2026', simularBruto: 10100 });
  assert.equal(Math.round((after.simulacao.liquidoEstimado - out.simulacao.liquidoEstimado) * 100), delta);
});

test('irpf: simularBruto até a faixa isenta zera o IRRF e valida a entrada', async () => {
  const out = await runTool(sourcesFor([MENSAL]), 'irpf', { ano: '2026', simularBruto: 4000 });
  assert.equal(out.simulacao.irrf, 0);
  const sources = sourcesFor([MENSAL]);
  await assert.rejects(runTool(sources, 'irpf', { ano: '26' }), /fora do formato/);
  await assert.rejects(runTool(sources, 'irpf', { ano: '2026', simularBruto: -1 }), /fora do intervalo/);
});
