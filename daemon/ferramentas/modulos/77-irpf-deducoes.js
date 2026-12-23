'use strict';
// @ts-check
// Ferramenta MCP `irpf_deducoes`: candidatas à dedução do IRPF. A conta fica em
// `daemon/mcp-irpf-deducoes.js`; aqui só a definição publicada e o executor.

const C = require('../comum.js');
const { createExecutor, INPUT, NAME } = require('../../mcp-irpf-deducoes.js');

const texto = { type: 'string' };
const textoOuNulo = { type: ['string', 'null'] };
const textos = { type: 'array', items: texto };
const LANCAMENTO = { transactionId: texto, date: texto, categoryId: texto, payeeId: textoOuNulo,
  candidateType: texto, currency: texto, reasonCodes: textos };

const RESUMO = { type: 'object', properties: { candidateType: texto, currency: texto,
  grossCandidateAmount: C.money, knownReimbursements: C.money, netCandidateAmount: C.money,
  documentedAmount: C.money, verifiedEligibleAmount: C.money, pendingVerificationAmount: C.money,
  ineligibleAmount: C.money, manualAmount: C.money, overlapConfirmedAmount: C.money,
  overlapUnknown: { type: 'boolean' },
  coverage: { type: 'object', properties: { candidates: texto, documents: texto,
    reason: textoOuNulo, note: textoOuNulo } } } };

const ITEM = { type: 'object', properties: { ...LANCAMENTO, grossAmount: C.money,
  reimbursements: { type: 'array', items: { type: 'object', properties: {
    transactionId: texto, date: texto, amount: C.money, link: texto } } },
  netAmount: C.money, beneficiaryRef: { type: 'null' }, evidenceRefs: textos,
  eligibilityStatus: { type: 'string', enum: ['candidate', 'ambiguous'] },
  requiresReview: { type: 'boolean' } } };

const definicoes = [
  { name: NAME, title: 'Deduções candidatas do IRPF',
    description: 'Lista lançamentos potencialmente dedutíveis do ano-calendário (ano), pelas categorias marcadas na Configuração para saúde (medical), instrução (education) e previdência complementar (eligible_pension), na data do pagamento e até hoje, sem transferências, pagamento de fatura nem pós-datados. São candidatas para revisão humana, nunca deduções comprovadas: não há fonte documental, então todo item é candidate ou ambiguous, documentedAmount e verifiedEligibleAmount são null e status documented, verified ou ineligible não traz itens. social_security e other não têm fonte; INSS e previdência da folha já entram no ajuste pelos holerites. Crédito em categoria mapeada é reembolso: entra em knownReimbursements e reduz netCandidateAmount; reimbursements do item só traz vínculo de mesma dividida, e semelhança de valor ou favorecido só marca ambiguous, sem abater. unresolvedItems lista créditos sem vínculo. manualAmount é o total manual da página Holerite; a sobreposição é desconhecida (overlapUnknown) e nunca deve ser somada às candidatas. Totais valem antes do filtro status e da paginação; os blocos do resumo se sobrepõem. Contas em USD vêm em linhas próprias. Limites legais aparecem só como aviso. Não alimenta irpf nem irpf_simular. Não devolve notas, descrições nem nomes, só IDs. Pagina com nextCursor.',
    inputSchema: INPUT,
    outputSchema: C.objectOut({
      meta: { type: 'object', properties: { asOf: texto, available: { type: 'boolean' },
        reason: textoOuNulo, totalsScope: texto, summaryNote: texto,
        warnings: { type: 'array', items: { type: 'object', properties: { code: texto,
          candidateType: texto, count: { type: 'integer' }, categoryIds: textos,
          amount: C.money, percent: { type: 'number' }, message: texto } } } } },
      taxYear: { type: 'integer' },
      summaryByType: { type: 'array', items: RESUMO },
      items: { type: 'array', items: ITEM },
      manualOverlap: { type: 'array', items: { type: 'object', properties: {
        candidateType: texto, manualAmount: C.money, netCandidateAmount: C.money,
        overlapConfirmedAmount: C.money, overlapUnknown: { type: 'boolean' } } } },
      unresolvedItems: { type: 'array', items: { type: 'object', properties: {
        ...LANCAMENTO, amount: C.money } } },
      nextCursor: texto,
      aviso: { type: 'object' },
    }) },
];

module.exports = {
  definicoes,
  executores: { [NAME]: createExecutor() },
  argsDeTeste: { [NAME]: { ano: '2026' } },
};
