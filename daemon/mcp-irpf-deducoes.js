'use strict';
// @ts-check
// Ferramenta MCP `irpf_deducoes` (somente leitura): candidatas à dedução do IRPF, reembolsos,
// sobreposição com os totais manuais e o que falta comprovar. Não há fonte documental: nada sai
// como comprovado. Centavos até a borda.

const T = require('./ferramentas/comum.js');
const { createPager, SIGNED_CURSOR } = require('./ferramentas/cursor.js');
const { EDUCATION_LIMIT, PENSION_LIMIT_PERCENT } = require('../lib/irpf-monthly.js');

/** @typedef {import('../actual/irpf-deducoes.js').LedgerRow} LedgerRow */
/** @typedef {LedgerRow & {type: string}} Row */
/** @typedef {{row: Row, links: Row[], reasons: Set<string>}} Candidate */
/** @typedef {{row: Row, reasons: string[]}} Unresolved */

const NAME = 'irpf_deducoes';
const TYPES = ['medical', 'education', 'eligible_pension', 'social_security', 'other'];
const STATUSES = ['candidate', 'documented', 'verified', 'ineligible', 'ambiguous'];
const MAPPED = /** @type {const} */ (['medical', 'education', 'eligible_pension']);
/** @type {import('./ferramentas/cursor.js').Order} */
const ORDER = [['date', 'asc'], ['transactionId', 'asc']];
const PAYROLL_NOTE = 'previdência e INSS descontados no holerite já entram no ajuste pelos holerites'
  + ' e não são recontados aqui';

const INPUT = { type: 'object', additionalProperties: false, required: ['ano'], properties: {
  ano: { ...T.YEAR, description: 'ano-calendário, YYYY' },
  types: { type: 'array', maxItems: TYPES.length, items: { type: 'string', enum: TYPES },
    description: 'tipos a devolver; padrão: todos' },
  status: { type: 'array', maxItems: STATUSES.length, items: { type: 'string', enum: STATUSES },
    description: 'filtra só a lista de itens; os totais não mudam' },
  includeItems: { type: 'boolean', description: 'false devolve só os totais; padrão true' },
  limit: { type: 'integer', minimum: 1, maximum: T.PAGE_MAX, description: 'itens por página' },
  cursor: SIGNED_CURSOR,
} };

// ─── Mapeamento e candidatas ──────────────────────────────────────────────────

/** Tipo de cada categoria; a que caiu em duas listas sai das duas.
 * @param {Record<string, import('../actual/irpf-deducoes.js').Mapping>} mapping */
function categoryTypes(mapping) {
  /** @type {Map<string, string>} */
  const types = new Map();
  const repeated = new Set();
  for (const type of MAPPED) {
    for (const id of mapping[type].categoryIds) {
      if (types.has(id)) repeated.add(id);
      types.set(id, type);
    }
  }
  for (const id of repeated) types.delete(id);
  return { types, repeated: [...repeated] };
}

/** Mesma moeda, mesmo tipo, despesa anterior e mesmo favorecido ou valor: indício, não vínculo.
 * @param {Row} debit @param {Row} credit */
const resembles = (debit, credit) => debit.type === credit.type && debit.currency === credit.currency
  && debit.date <= credit.date
  && (-debit.amount === credit.amount || (debit.payeeId !== null && debit.payeeId === credit.payeeId));

/** Vínculo comprovado: crédito na mesma dividida de uma única despesa do tipo e moeda.
 * @param {Candidate[]} candidates @param {Row[]} credits @returns {Unresolved[]} sem vínculo */
function linkSplits(candidates, credits) {
  /** @type {Unresolved[]} */
  const loose = [];
  for (const credit of credits) {
    const siblings = credit.parentId === null ? [] : candidates.filter(({ row }) =>
      row.parentId === credit.parentId && row.type === credit.type
      && row.currency === credit.currency);
    if (siblings.length === 1) siblings[0]?.links.push(credit);
    else {
      for (const sibling of siblings) sibling.reasons.add('reembolso_na_dividida_sem_item_unico');
      loose.push({ row: credit, reasons: ['credito_sem_vinculo_individual'] });
    }
  }
  return loose;
}

/** Marca as despesas parecidas com o crédito solto; aponta o crédito que parece de outro ano.
 * @param {Candidate[]} candidates @param {Unresolved} loose @param {Row[]} earlier */
function flagSameYear(candidates, loose, earlier) {
  const similar = candidates.filter(({ row }) => resembles(row, loose.row));
  for (const candidate of similar) candidate.reasons.add('reembolso_sem_vinculo_individual');
  if (!similar.length && earlier.some(debit => resembles(debit, loose.row))) {
    loose.reasons.push('reembolso_de_outro_ano');
  }
}

/** Crédito de ano posterior parecido com despesa deste ano e sem despesa no próprio ano.
 * @param {Candidate[]} candidates @param {Row} credit @param {Row[]} debits
 * @returns {Unresolved[]} */
function flagLater(candidates, credit, debits) {
  const ownYear = credit.date.slice(0, 4);
  const explained = debits.some(d => d.date.startsWith(ownYear)
    && (resembles(d, credit) || (credit.parentId !== null && d.parentId === credit.parentId)));
  if (explained) return [];
  const similar = candidates.filter(({ row }) => resembles(row, credit));
  for (const candidate of similar) candidate.reasons.add('reembolso_possivel_em_outro_ano');
  return similar.length ? [{ row: credit, reasons: ['reembolso_de_outro_ano'] }] : [];
}

/** Separa despesas, reembolsos e créditos pendentes do ano. @param {Row[]} rows @param {string} year */
function classify(rows, year) {
  const debits = rows.filter(row => row.amount < 0);
  const credits = rows.filter(row => row.amount > 0);
  const inYear = (/** @type {Row} */ row) => row.date.startsWith(year);
  /** @type {Candidate[]} */
  const candidates = debits.filter(inYear)
    .map(row => ({ row, links: [], reasons: new Set() }));
  const received = credits.filter(inYear);
  const loose = linkSplits(candidates, received);
  const earlier = debits.filter(row => row.date < `${year}-01-01`);
  for (const entry of loose) flagSameYear(candidates, entry, earlier);
  const later = credits.filter(row => row.date > `${year}-12-31`)
    .flatMap(credit => flagLater(candidates, credit, debits));
  return { candidates, received, unresolved: [...loose, ...later] };
}

// ─── Saída ────────────────────────────────────────────────────────────────────

/** @param {Candidate} candidate */
function itemOut({ row, links, reasons }) {
  const gross = -row.amount;
  const net = gross - links.reduce((sum, link) => sum + link.amount, 0);
  return { transactionId: row.id, date: row.date, categoryId: row.categoryId, payeeId: row.payeeId,
    candidateType: row.type, currency: row.currency, grossAmount: T.reais(gross),
    reimbursements: links.map(link => ({ transactionId: link.id, date: link.date,
      amount: T.reais(link.amount), link: 'mesma_dividida' })),
    netAmount: T.reais(net), beneficiaryRef: null, evidenceRefs: [],
    eligibilityStatus: reasons.size ? 'ambiguous' : 'candidate',
    reasonCodes: ['sem_evidencia_documental', ...reasons], requiresReview: true };
}

/** @param {Unresolved} entry */
const unresolvedOut = ({ row, reasons }) => ({ transactionId: row.id, date: row.date,
  categoryId: row.categoryId, payeeId: row.payeeId, candidateType: row.type,
  currency: row.currency, amount: T.reais(row.amount), reasonCodes: reasons });

/** Total manual do tipo em centavos; zero é "não informado".
 * @param {any} manual @param {string} type @returns {number|null} */
function manualOf(manual, type) {
  if (type === 'medical') return manual?.despesasMedicas || null;
  if (type !== 'education') return null;
  return [manual?.educacao ?? 0].flat().reduce((sum, cents) => sum + cents, 0) || null;
}

/** Por que o tipo não tem candidatas. @param {string} type @param {any} mapping */
function unavailableReason(type, mapping) {
  const entry = mapping[type];
  if (!entry) return 'sem_fonte';
  if (!entry.configured) return 'mapeamento_nao_configurado';
  return !entry.categoryIds.length && entry.missing.length ? 'categoria_mapeada_inexistente' : null;
}

/** @param {{type: string, currency: string, reason: string|null, data: ReturnType<typeof classify>,
 *   manual: any}} input */
function summaryRow({ type, currency, reason, data, manual }) {
  const mine = (/** @type {Row} */ row) => row.type === type && row.currency === currency;
  const gross = data.candidates.filter(c => mine(c.row)).reduce((s, c) => s - c.row.amount, 0);
  const known = data.received.filter(mine).reduce((s, row) => s + row.amount, 0);
  const amount = (/** @type {number} */ cents) => (reason ? null : T.reais(cents));
  const declared = currency === 'BRL' ? manualOf(manual, type) : null;
  return { candidateType: type, grossCandidateAmount: amount(gross),
    knownReimbursements: amount(known), netCandidateAmount: amount(gross - known),
    documentedAmount: null, verifiedEligibleAmount: null,
    pendingVerificationAmount: amount(gross - known), ineligibleAmount: null,
    manualAmount: declared === null ? null : T.reais(declared), overlapConfirmedAmount: null,
    overlapUnknown: declared !== null && gross > 0, currency,
    coverage: { candidates: reason ? 'unavailable' : 'included', documents: 'unavailable', reason,
      note: type === 'eligible_pension' || type === 'social_security' ? PAYROLL_NOTE : null } };
}

/** @param {string[]} types @param {{mapping: any, data: ReturnType<typeof classify>,
 *   manual: any}} input */
const summaryOf = (types, { mapping, data, manual }) => types.flatMap(type => {
  const usd = data.candidates.map(c => c.row).concat(data.received)
    .some(row => row.type === type && row.currency === 'USD');
  return ['BRL', ...(usd ? ['USD'] : [])].map(currency => summaryRow(
    { type, currency, data, manual, reason: unavailableReason(type, mapping) }));
});

/** @param {ReturnType<typeof summaryOf>} summary */
const overlapOf = summary => summary.filter(row => row.manualAmount !== null)
  .map(({ candidateType, manualAmount, netCandidateAmount, overlapConfirmedAmount,
    overlapUnknown }) => ({ candidateType, manualAmount, netCandidateAmount,
    overlapConfirmedAmount, overlapUnknown }));

const LEGAL_LIMITS = [
  { code: 'limite_instrucao_por_pessoa', candidateType: 'education',
    amount: T.reais(EDUCATION_LIMIT),
    message: 'limite anual por pessoa; não aplicado, não se sabe de quem é a despesa' },
  { code: 'limite_previdencia_percentual', candidateType: 'eligible_pension',
    percent: PENSION_LIMIT_PERCENT,
    message: 'limite sobre os rendimentos tributáveis; não aplicado às candidatas' },
];

/** @param {{types: string[], mapping: any, repeated: string[], transfers: number}} input */
function warningsOf({ types, mapping, repeated, transfers }) {
  const missing = MAPPED.filter(type => types.includes(type) && mapping[type].missing.length)
    .map(type => ({ code: 'categoria_mapeada_inexistente', candidateType: type,
      count: mapping[type].missing.length, categoryIds: mapping[type].missing.filter(Boolean) }));
  return [...missing,
    ...(repeated.length ? [{ code: 'categoria_em_duas_listas', count: repeated.length,
      categoryIds: repeated }] : []),
    ...(transfers ? [{ code: 'transferencias_categorizadas_excluidas', count: transfers,
      message: 'transferências em categorias mapeadas não entram como candidatas' }] : []),
    ...LEGAL_LIMITS.filter(limit => types.includes(limit.candidateType))];
}

/** @param {{types: string[], mapping: any, today: string, warnings: object[]}} input */
function metaOf({ types, mapping, today, warnings }) {
  const available = types.some(type => mapping[type]?.configured);
  const configured = MAPPED.some(type => mapping[type].configured);
  return { asOf: today, available,
    reason: available ? null : configured && types.every(type => !mapping[type])
      ? 'sem_fonte' : 'mapeamento_nao_configurado',
    totalsScope: 'ano até a data de corte, antes do filtro de status e da paginação',
    summaryNote: 'Os blocos do resumo se sobrepõem (bruto, líquido, pendente e manual) e não'
      + ' devem ser somados.',
    warnings };
}

/** Lançamentos com tipo, até hoje, sem transferência nem pagamento de fatura.
 * @param {LedgerRow[]} ledger @param {Map<string, string>} types
 * @param {{year: string, today: string}} window */
function eligibleRows(ledger, types, { year, today }) {
  const typed = ledger.filter(row => types.has(row.categoryId) && row.date <= today
    && !row.cardPayment)
    .map(row => ({ ...row, type: /** @type {string} */ (types.get(row.categoryId)) }));
  return { rows: typed.filter(row => !row.transfer),
    transfers: typed.filter(row => row.transfer && row.date.startsWith(year)).length };
}

/** @param {{paginate?: ReturnType<typeof createPager>}} [options] */
function createExecutor({ paginate = createPager() } = {}) {
  return async function irpfDeducoes(/** @type {any} */ sources, /** @type {any} */ args) {
    const today = sources.today();
    const types = args.types?.length ? TYPES.filter(t => args.types.includes(t)) : TYPES;
    const year = String(args.ano);
    const { mapping, rows: ledger } = await sources.irpfLancamentos(
      { from: `${Number(year) - 1}-01-01`, to: today });
    const { types: categories, repeated } = categoryTypes(mapping);
    const { rows, transfers } = eligibleRows(ledger, categories, { year, today });
    const data = classify(rows.filter(row => types.includes(row.type)), year);
    const manual = await sources.irpfManual(Number(year));
    const summaryByType = summaryOf(types, { mapping, data, manual });
    const statuses = args.status?.length ? [...args.status].sort() : null;
    const items = args.includeItems === false ? [] : data.candidates.map(itemOut)
      .filter(item => !statuses || statuses.includes(item.eligibilityStatus));
    const page = paginate({ rows: items, order: ORDER, size: args.limit ?? T.PAGE_MAX,
      cursor: args.cursor, scope: { contract: NAME, budgetId: sources.budgetId(),
        filters: { ano: year, types, status: statuses, includeItems: args.includeItems !== false } } });
    /** @type {Record<string, unknown>[]} */
    const warnings = warningsOf({ types, mapping, repeated, transfers });
    if (data.unresolved.length > T.PAGE_MAX) {
      warnings.push({ code: 'pendencias_truncadas', count: data.unresolved.length });
    }
    const { rows: pageRows, ...paging } = page;
    return { meta: metaOf({ types, mapping, today, warnings }), taxYear: Number(year),
      summaryByType, items: pageRows, manualOverlap: overlapOf(summaryByType),
      unresolvedItems: data.unresolved.slice(0, T.PAGE_MAX).map(unresolvedOut), ...paging };
  };
}

module.exports = { createExecutor, INPUT, NAME };
