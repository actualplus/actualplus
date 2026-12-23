'use strict';
// @ts-check
// Ferramentas MCP `holerite_detalhe` e `irpf`: detalhe, bases e rubricas de uma competência
// e estimativa do ajuste anual. A conta fica em `daemon/mcp-holerite.js`; aqui só a
// definição publicada e o executor.

const { PAYSLIP_TYPES } = require('../../../actual/holerite.js');
const { payslipDetail, irpfEstimate } = require('../../mcp-holerite.js');
const C = require('../comum.js');

const HOLERITE_TYPES_TEXT = `${PAYSLIP_TYPES.slice(0, -1).join(', ')} ou ${PAYSLIP_TYPES[PAYSLIP_TYPES.length - 1]}`;

const definicoes = [
  { name: 'holerite_detalhe', title: 'Detalhe do holerite', description: `Detalhe dos holerites de uma competência (mes, YYYY-MM; tipo opcional: ${HOLERITE_TYPES_TEXT}; sem tipo, todos). Por holerite: totalVencimentos, totalDescontos, liquido, baseIrrf, baseIrrfFerias, aliquotaIrrf, dependentesIrrf, baseInss, baseFgts, basePrevidencia (base da previdência), fgtsRecolher, disponibilidade e as rubricas (codigo, descricao, referencia, tipo vencimento ou desconto, natureza e valor, sempre positivo: o tipo diz o sinal). Campo ausente no holerite vem null; mês sem holerite vem found=false e lista vazia. compararCom (YYYY-MM) traz, por rubrica e por base, o valor dos dois meses e a diferença; baseIrrfCaixa soma os holerites pagos na mesma data de disponibilidade, como o IRRF é apurado.`,
    inputSchema: { type: 'object', properties: { mes: { ...C.MONTH, description: 'YYYY-MM da competência' }, tipo: { type: 'string', enum: PAYSLIP_TYPES, description: `tipo do holerite (${HOLERITE_TYPES_TEXT}); omitido, todos` }, compararCom: { ...C.MONTH, description: 'YYYY-MM do mês a comparar' } }, required: ['mes'], additionalProperties: false },
    outputSchema: C.objectOut({ mes: { type: 'string' }, tipo: { type: 'string' }, found: { type: 'boolean' }, holerites: C.rowsOut, comparacao: { type: 'object' } }) },
  { name: 'irpf', title: 'Estimativa do IRPF', description: 'Estimativa do IRPF do ano-calendário a partir dos holerites e dos campos manuais da página Holerite; não substitui a declaração. ajusteAnual traz rendimentos tributáveis, deduções (INSS, previdência com o limite de 12%, dependentes, saúde, instrução), base, imposto devido, IRRF retido, saldo (situacao restituir ou pagar) e a tributação exclusiva (13º e PLR, à parte). Cada rendimento e cada retenção entram uma vez: holerite "outro" conta pelas rubricas (isento fica fora; restituição de IRRF não é rendimento nem altera o retido), ignorados diz o que ficou de fora e o motivo (tiposIgnorados, só os tipos) e basesAmbiguas, a base impressa que não fecha com os holerites da data. Em pagamentos, composicaoBase "consolidada" indica base impressa que cobre todos os holerites da data, "ambigua" a que não fecha. pagamentos traz, por data de disponibilidade (holerites pagos juntos somam a base do mês), a base do IRRF decomposta (rendimentos, INSS, previdência, dependentes), a faixa, a parcela a deduzir, o redutor da Lei 15.270/2025, o IRRF calculado × retido e a alíquota sobre o rendimento; 13º e PLR vêm só com o IRRF retido. simularBruto (reais) devolve o líquido calculado de um mês com esse bruto tributável, com as deduções do último mensal do ano, pela mesma conta do cenário da Projeção.',
    inputSchema: { type: 'object', properties: { ano: C.YEAR, simularBruto: { type: 'number', minimum: 0, maximum: 10000000, description: 'bruto tributável mensal em reais para simular o líquido (opcional)' } }, required: ['ano'], additionalProperties: false },
    outputSchema: C.objectOut({ ano: { type: 'integer' }, estimativa: { type: 'boolean' }, camposManuais: { type: ['object', 'null'] }, ajusteAnual: { type: ['object', 'null'] }, pagamentos: C.rowsOut, simulacao: { type: 'object' } }) },
];

module.exports = {
  definicoes,
  executores: { holerite_detalhe: payslipDetail, irpf: irpfEstimate },
  argsDeTeste: { holerite_detalhe: { mes: '2026-05' }, irpf: { ano: '2026' } },
};
