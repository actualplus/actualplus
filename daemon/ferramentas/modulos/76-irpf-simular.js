'use strict';
// @ts-check
// Ferramenta MCP `irpf_simular`: cenários fiscais anuais e comparação entre deduções legais e
// desconto simplificado. A conta fica em `daemon/mcp-irpf-simular.js`; aqui só a definição
// publicada e o executor.

const C = require('../comum.js');
const { irpfSimulate, INPUT } = require('../../mcp-irpf-simular.js');

const texto = { type: 'string' };
const textoOuNulo = { type: ['string', 'null'] };

const EXCLUSIVO = { type: ['object', 'null'], properties: {
  gross: C.money, socialSecurity: C.money, withheldTax: C.money, projected: { type: 'boolean' } } };
const APURACAO = {
  method: { type: 'string', enum: ['legal_deductions', 'simplified'] },
  taxableIncome: C.money,
  eligibleDeductionsByType: { type: 'object', properties: {
    socialSecurity: C.money, complementaryPension: C.money, dependents: C.money, medical: C.money,
    education: C.money, simplifiedDiscount: C.money } },
  pensionDeductionLimit: C.money, pensionDeductionRemaining: C.money, taxBase: C.money,
  taxBeforeReduction: C.money, taxReduction: C.money, taxDue: C.money, withheldTax: C.money,
  settlementBalance: C.money,
  settlementStatus: { type: 'string', enum: ['to_pay', 'to_refund', 'even'] },
  effectiveTaxRate: { description: 'imposto devido sobre o rendimento tributável, em %; null sem rendimento' },
};
const RESULTADO = {
  available: { type: 'boolean' }, reason: textoOuNulo, ...APURACAO, methodTie: { type: 'boolean' },
  alternatives: { type: 'array', items: { type: 'object', properties: APURACAO } },
  exclusiveTaxation: { type: 'object', properties: { thirteenthSalary: EXCLUSIVO, plr: EXCLUSIVO } },
};
const CENARIO = { type: 'object', properties: {
  id: texto, label: texto, filingMethod: texto, ...RESULTADO,
  comparison: { type: 'object', properties: {
    baselineMethod: texto, scenarioMethod: texto, baselineTaxDue: C.money, taxSavingsVsBaseline: C.money,
    incrementalCashOutflow: C.money, estimatedNetCashImpact: C.money } },
  hypotheses: { type: 'array', items: { type: 'object', properties: {
    field: texto, status: texto, requirements: { type: 'array', items: texto } } } },
} };

const definicoes = [
  { name: 'irpf_simular', title: 'Simular cenários do IRPF',
    description: 'Compara cenários anuais hipotéticos do IRPF e os métodos de deduções legais (legal_deductions, padrão) e desconto simplificado (simplified; compare calcula os dois e escolhe o de menor imposto, deduções legais no empate), sobre o mesmo motor da ferramenta irpf. É estimativa: não grava nada, não gera nem envia declaração. ano é o ano-calendário. mode projected (padrão) parte do mesmo cálculo do irpf, com meses e 13º projetados pelo último mensal; realized usa só as folhas disponíveis até hoje e vem parcial enquanto o ano não fechou. scenarios (1 a 10) têm id, label, filingMethod e acréscimos anuais em reais, já líquidos de reembolso. O desconto simplificado substitui todas as deduções legais; o redutor de 2026 usa os rendimentos tributáveis nos dois métodos. baseline é sempre pelas deduções legais. Em comparison, os dois lados usam o filingMethod do cenário: taxSavingsVsBaseline = imposto devido do baseline − do cenário; incrementalCashOutflow = soma das despesas e dos pagamentos de previdência hipotéticos (retenção não entra); estimatedNetCashImpact = rendimento adicional − incrementalCashOutflow − (imposto do cenário − imposto do baseline), com o efeito no acerto em data futura. settlementBalance > 0 é a pagar, < 0 a restituir. Ano sem tabela verificada ou sem holerite vem indisponível, com motivo, nunca zero. hypotheses lista o que precisa ser comprovado.',
    inputSchema: INPUT,
    outputSchema: C.objectOut({
      meta: { type: 'object', properties: {
        asOf: texto, mode: texto, cutoffDate: textoOuNulo, partial: { type: ['boolean', 'null'] },
        available: { type: 'boolean' }, reason: textoOuNulo } },
      taxYear: { type: 'integer' }, filingYear: { type: 'integer' }, taxRulesVersion: textoOuNulo,
      officialSources: { type: 'array', items: { type: 'object', properties: {
        url: texto, effective: texto, verifiedAt: texto } } },
      estimate: { type: 'boolean' },
      baseline: { type: 'object', properties: RESULTADO },
      scenarios: { type: 'array', items: CENARIO },
      assumptions: { type: 'array', items: texto },
      coverageByIncomeType: { type: ['object', 'null'] },
    }) },
];

module.exports = {
  definicoes,
  executores: { irpf_simular: irpfSimulate },
  argsDeTeste: { irpf_simular: { ano: '2026', scenarios: [{ id: 'atual', label: 'Atual' }] } },
};
