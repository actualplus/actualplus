'use strict';
// @ts-check
// Ferramenta MCP `conciliacao_remuneracao`: cada folha do período ligada ao crédito bancário do
// líquido. O casamento é o da conferência do holerite (`actual/holerite-conferencia.js`, via
// `sources.holerite`) e o efeito de cada rubrica é o de `actual/holerite-efeitos.js`; aqui não há
// regra, só filtro, montagem e paginação.

const { payslipCreditMonth } = require('../../../actual/plano.js');
const { effectsOfMonth } = require('../../../actual/holerite-efeitos.js');
const { createPager, SIGNED_CURSOR } = require('../cursor.js');
const C = require('../comum.js');

const NAME = 'conciliacao_remuneracao';
const RECOGNITIONS = ['competence', 'availability'];
/** Tipos publicados; os demais (adiantamento, rescisão, outro) saem como `outro`. */
const KINDS = ['mensal', 'decimoTerceiro', 'ferias', 'plr'];
/** @type {import('../cursor.js').Order} */
const ORDER = [['competencia', 'desc'], ['id', 'asc']];
const paginate = createPager();
/** Com os efeitos cada folha traz as rubricas: página menor para a resposta caber. */
const EFFECTS_PAGE = 24;

const definicoes = [
  { name: NAME, title: 'Conciliação da remuneração', description: 'Liga cada folha de pagamento ao crédito bancário do líquido, de from a to (YYYY-MM). recognition escolhe o mês que entra no período: competence (padrão, a competência da folha) ou availability (o mês da data de disponibilidade; folha sem essa data usa a competência). Por folha: competencia, disponibilidade, tipo (mensal, decimoTerceiro, ferias, plr ou outro), parcela, vencimentos, descontos, liquido, residual (vencimentos − descontos − liquido; 0 em folha válida) e o vínculo com o extrato: status da conferência (ok, divergent, missing, pending, upcoming ou noDate), credit (valor do crédito encontrado), difference (crédito menos líquido), transactionRef (identificador do lançamento) e comprovado. O crédito do líquido só está comprovado quando comprovado=true (status ok, dentro da tolerância e da janela da conferência); em qualquer outro caso não afirme que o líquido foi creditado. statementAvailable=false indica extrato ilegível: status, credit e as somas de comprovadas vêm null. totals soma o período inteiro, por moeda. Pagina com nextCursor. efeitos=true acrescenta a cada folha o campo efeitos (24 folhas por página). efeitos.rubricas traz, por rubrica impressa e por FGTS e contrapartida da patrocinadora (rubrica fgts e patronal, tipo empregador): classe, valor, natureza (observed ou estimated), cash (noLiquido: provento; retido: desconto já abatido do líquido, não é novo débito; fora: não passa pela conta), economic (economicIncome, economicExpense, savingsContribution, debtService, neutro ou null) e wealth (quanto vira patrimônio; null quando não se sabe). Consignado traz composicao com principal, juros, outrosEncargos e fonte, ou "desconhecida" quando faltam extrato e correção de juros. reconhecidoEm (aporteLancado ou consignadoOrcado) indica reconhecimento no orçamento. No consignado, valorReconhecido, principalReconhecido e consignadoDespesaCaixa detalham o valor conciliado, o principal desse valor e a parte que entrou na despesa de caixa, em centavos. ponte: liquido + impostos + retencoes + compensacao + residual = bruto, rendaEconomica = bruto − impostos e rendaEconomicaReconhecida = rendaEconomica − ajuste do adiantamento (o desconto de compensação de uma parcela já paga em outro mês não é receita nova; pares provento × desconto e estornos não reduzem o ajuste). savingsContribution soma previdência, contrapartida e FGTS, com o tipoFolha. wealthBridge: total, jaReconhecido, aReconhecer e composicaoDesconhecida (fora do total); reconhecimentoDisponivel=false indica que não foi possível ler o orçamento.',
    inputSchema: { type: 'object', properties: {
      from: { ...C.MONTH, description: 'YYYY-MM inicial do período' }, to: { ...C.MONTH, description: 'YYYY-MM final do período' },
      recognition: { type: 'string', enum: RECOGNITIONS, description: 'competence (padrão): competência da folha; availability: mês da disponibilidade' },
      efeitos: { type: 'boolean', description: 'true: acrescenta o efeito de cada rubrica nas visões de caixa, econômica e patrimonial' },
      cursor: SIGNED_CURSOR }, required: ['from', 'to'], additionalProperties: false },
    outputSchema: C.objectOut({ from: { type: 'string' }, to: { type: 'string' }, recognition: { type: 'string' },
      statementAvailable: { type: 'boolean' }, totals: { type: 'object' }, aviso: { type: 'object' }, ...C.PAGED }) },
];

/** Uma folha com o resultado da conferência; valores ainda em centavos.
 * @param {import('../../../actual/holerite.js').Payslip} slip @param {any} check */
function entry(slip, check) {
  const proven = check?.status === 'ok';
  return { id: `${slip.competencia}:${slip.tipo}`, competencia: slip.competencia,
    disponibilidade: slip.disponibilidade ?? null, tipo: KINDS.includes(slip.tipo) ? slip.tipo : 'outro',
    parcela: slip.parcela ?? null, vencimentos: slip.totalVencimentos, descontos: slip.totalDescontos, liquido: slip.liquido,
    residual: slip.totalVencimentos - slip.totalDescontos - slip.liquido, status: check?.status ?? null,
    credit: check?.credit?.amount ?? null, difference: check?.difference ?? null,
    transactionRef: check?.credit?.id ?? null, comprovado: proven };
}

const MONEY = ['vencimentos', 'descontos', 'liquido', 'residual', 'credit', 'difference'];

/** @param {Record<string, any>} row */
const inReais = row => ({ ...row, ...Object.fromEntries(MONEY.map(key => [key, C.reais(row[key])])) });

/** Somas do período por moeda (as folhas são em reais). Sem folha, nenhuma moeda.
 * @param {ReturnType<typeof entry>[]} entries @param {boolean} statement */
function totalsOf(entries, statement) {
  if (!entries.length) return {};
  const sum = (/** @type {(item: any) => number} */ pick) => entries.reduce((total, item) => total + pick(item), 0);
  const proven = entries.filter(item => item.comprovado);
  return { [C.CURRENCY]: { folhas: entries.length, vencimentos: C.reais(sum(item => item.vencimentos)),
    descontos: C.reais(sum(item => item.descontos)), liquido: C.reais(sum(item => item.liquido)),
    residual: C.reais(sum(item => item.residual)), comprovadas: statement ? proven.length : null,
    creditoComprovado: statement ? C.reais(proven.reduce((total, item) => total + (item.credit ?? 0), 0)) : null } };
}

/** Todos os valores dos efeitos são dinheiro em centavos. @param {any} value @returns {any} */
function effectsInReais(value) {
  if (typeof value === 'number') return C.reais(value);
  if (Array.isArray(value)) return value.map(effectsInReais);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, effectsInReais(item)]));
}

/** Anexa `efeitos` às folhas antes de paginar, para a marca d'água cobrir a evidência.
 * @param {any} sources @param {any} doc @param {any[]} rows */
async function withEffects(sources, doc, rows) {
  const payslips = Object.values(doc.holerites);
  const wanted = new Set(rows.map(row => row.id));
  const slips = payslips.filter(slip => wanted.has(`${slip.competencia}:${slip.tipo}`));
  const months = [...new Set(slips.map(payslipCreditMonth))];
  const evidence = await sources.payrollEvidence(months);
  const byId = new Map(months.flatMap(month => [...effectsOfMonth({ payslips, month, naturezas: doc.naturezas, evidence })])
    .map(([slip, effects]) => [`${slip.competencia}:${slip.tipo}`, effects]));
  return rows.map(row => ({ ...row, efeitos: effectsInReais(byId.get(row.id)) }));
}

async function reconcilePay(sources, args) {
  const { from, to } = args;
  if (from > to) throw C.toolError('invalid_arguments: from não pode ser depois de to');
  const recognition = args.recognition ?? 'competence';
  const monthOf = recognition === 'availability' ? payslipCreditMonth : (/** @type {any} */ slip) => slip.competencia;
  const doc = await sources.payslips();
  const checks = (await sources.holerite()).conference?.items ?? null;
  const entries = Object.values(doc.holerites)
    .filter(slip => monthOf(slip) >= from && monthOf(slip) <= to)
    .map(slip => entry(slip, checks?.find(item => item.month === slip.competencia && item.tipo === slip.tipo)));
  // Com efeitos, eles entram na marca d'água: mudar só a evidência (previdência, consignado, FGTS,
  // rubricas) entre páginas também precisa avisar. Sem efeitos, nada muda.
  const rows = args.efeitos ? await withEffects(sources, doc, entries) : entries;
  const page = paginate({ rows: rows.map(inReais), order: ORDER, cursor: args.cursor,
    ...(args.efeitos ? { size: EFFECTS_PAGE } : {}), scope: { contract: NAME, budgetId: sources.budgetId(), filters: { from, to, recognition } } });
  return { from, to, recognition, statementAvailable: checks !== null, totals: totalsOf(entries, checks !== null), ...page };
}

module.exports = {
  definicoes,
  executores: { [NAME]: reconcilePay },
  argsDeTeste: { [NAME]: { from: '2026-01', to: '2026-06', efeitos: true } },
};
