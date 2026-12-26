'use strict';
// @ts-check
//
// Holerite (demonstrativo de pagamento mensal) em PDF — o que o sistema não vê no salário LÍQUIDO:
// a poupança feita na folha (previdência complementar + FGTS) e o consignado descontado em folha.
//
// O LLM só TRANSCREVE (`integrations/llm/extract-statement.js`, `prompts/holerite.prompt`); o
// que é gravado passa pelo validador aritmético abaixo, na prévia e de novo ao aplicar:
//   soma dos vencimentos = total de vencimentos; soma dos descontos = total de descontos;
//   total de vencimentos − total de descontos = líquido. Tolerância zero (centavos).
//
// A natureza de cada rubrica é SUGERIDA pelo LLM e CONFIRMADA pelo usuário; a escolha fica salva
// POR CÓDIGO de rubrica e vale nos meses seguintes. Rubrica nova ou sem natureza confirmada
// pede confirmação antes de aplicar. Um registro por competência + TIPO de folha (mensal, férias, 13º,
// adiantamento, PLR, rescisão, outro): reimportar substitui só o mesmo par (a prévia avisa).
// Férias costumam vir em dois holerites (recibo de férias, pago antes, e a folha mensal que o repete como
// "reav."/"adiant." e anula com descontos de mesmo valor): a natureza `compensacao` marca essas rubricas
// (e pares contábeis de mesmo valor no mesmo holerite) e as tira de poupança, imposto e dos totais efetivos.
// O armazenamento guarda só números e rótulos de rubrica: nunca nome, matrícula, CPF, conta
// bancária, cargo nem o PDF — o que não é campo conhecido é descartado na gravação.

const { createHash } = require('node:crypto');
const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore } = require('../lib/document-store.js');
const { formatAmount } = require('../lib/utils.js');
const { pensionAccountOf, counterpartByCode } = require('./holerite-contrapartida.js');
const { REGULAR_PAYSLIP_TYPES, payslipCreditMonth } = require('./plano.js');
const { foldKeepSpaces } = require('../lib/text.js');

const SCHEMA_VERSION = 2;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'holerites.json');
const NATURES = ['provento', 'isento', 'imposto', 'contribuicao', 'previdencia', 'saude', 'consignado', 'compensacao', 'outro'];
/** Vencimentos não tributáveis pela descrição; "tributável" no nome os exclui. */
const EXEMPT_RE = /^(?!.*TRIBUT)(?=.*(AUX[IÍ]LIO[- ]?(CRECHE|BAB[AÁ])|REEMB))/i;
/** Participação/coparticipação em plano de saúde ou odontológico descontada em folha (o holerite a
 * abate da base mensal do IRRF); "particular" não é participação. */
const HEALTH_RE = /\b(PARTIC|COPART)(?!ULAR).*(ODONT|M[ÉE]DIC|SA[ÚU]DE|ASSIST)/i;
const TYPES = ['vencimento', 'desconto'];
const PAYSLIP_TYPES = ['mensal', 'ferias', 'decimoTerceiro', 'adiantamento', 'plr', 'rescisao', 'outro'];
const KEY_RE = /^\d{4}-(0[1-9]|1[0-2]):(\w+)$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD_FIELDS = ['periodoAquisitivo', 'periodoFruicao'];
const CENTS_FIELDS = ['totalVencimentos', 'totalDescontos', 'liquido'];
const BANK_RE = /^\d{3}$/;
const OPTIONAL_CENTS = ['baseIrrf', 'baseIrrfFerias', 'saldoFgts', 'fgtsRecolher', 'basePrevidencia', 'baseFgts', 'baseInss',
  'capitalSegurado', 'saldoEmprestimoPrevidencia'];

/**
 * @typedef {{codigo: string, descricao: string, referencia: string|null, tipo: 'vencimento'|'desconto',
 *   valor: number, natureza: string, saldoDevedor: number|null, conta?: string}} Rubric
 * @typedef {{competencia: string, tipo: string, parcela: number|null, rubricas: Rubric[], totalVencimentos: number, totalDescontos: number,
 *   liquido: number, baseIrrf: number|null, baseIrrfFerias: number|null, aliquotaIrrf: number|null, dependentesIrrf: number|null,
 *   saldoFgts: number|null, fgtsRecolher: number|null, basePrevidencia: number|null, baseFgts: number|null,
 *   baseInss: number|null, disponibilidade: string|null, capitalSegurado: number|null,
 *   saldoEmprestimoPrevidencia: number|null, periodoAquisitivo: Period|null, periodoFruicao: Period|null,
 *   dataRetorno: string|null, bancoCredito: string|null}} Payslip
 * @typedef {{inicio: string, fim: string}} Period
 * @typedef {{natureza: string, conta?: string, manual?: true, saldoRodape?: number|'nenhum'}} Choice
 * @typedef {{schemaVersion: number, naturezas: Record<string, Choice>, holerites: Record<string, Payslip>,
 *   bancos: Record<string, {conta: string}>}} PayslipDocument
 */

/** @param {unknown} v @returns {v is Record<string, any>} */
const isRecord = v => typeof v === 'object' && v !== null && !Array.isArray(v);
/** @param {unknown} v */
const isCents = v => Number.isSafeInteger(v) && /** @type {number} */ (v) >= 0;

/** Erro com código estável para o chamador traduzir. `codes`: rubricas que pedem confirmação. */
class PayslipError extends Error {
  /** @param {'invalid'|'needsConfirmation'} code @param {string} message
   * @param {{errors?: string[], codes?: string[]}} [extra] */
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    /** @type {string[]} */ this.errors = extra.errors ?? [];
    /** @type {string[]} */ this.codes = extra.codes ?? [];
  }
}

/** Tipo de folha e parcela (só o 13º tem parcela: 1 ou 2). @param {Record<string, any>} doc */
function validateKind(doc) {
  const errors = [];
  if (!PAYSLIP_TYPES.includes(doc.tipo)) errors.push(`tipo deve ser um de ${PAYSLIP_TYPES.join(', ')}`);
  const parcela = doc.parcela ?? null;
  if (doc.tipo === 'decimoTerceiro' ? ![1, 2].includes(parcela) : parcela !== null) {
    errors.push('parcela deve ser 1 ou 2 no 13º salário e vazia nos demais tipos');
  }
  return errors;
}

/** Período de férias {inicio, fim} em datas ISO, ou null. @param {unknown} p */
const validPeriod = p => p == null || (isRecord(p) && typeof p.inicio === 'string' && typeof p.fim === 'string'
  && DATE_RE.test(p.inicio) && DATE_RE.test(p.fim) && p.inicio <= p.fim);

/** Saldos de empréstimo impressos no rodapé: lista de {descricao, valor}. @param {unknown} list */
function validateFooterBalances(list) {
  if (list == null) return [];
  if (!Array.isArray(list)) return ['saldosRodape deve ser uma lista ou null'];
  return list.flatMap((item, i) => (isRecord(item) && typeof item.descricao === 'string' && item.descricao.trim() && (item.valor == null || isCents(item.valor))
    ? [] : [`saldosRodape #${i + 1}: descricao e valor (centavos inteiros ≥ 0 ou null quando ausente)`]));
}

/** Valida o JSON lido do PDF; devolve as linhas de erro (vazio = fecha).
 * @param {any} doc @returns {string[]} */
function validatePayslip(doc) {
  if (!isRecord(doc)) return ['holerite: o documento não é um objeto'];
  const errors = [];
  if (typeof doc.competencia !== 'string' || !MONTH_RE.test(doc.competencia)) {
    errors.push('competência deve ser AAAA-MM');
  }
  if (!Array.isArray(doc.rubricas) || doc.rubricas.length === 0) {
    errors.push('holerite sem rubricas — o documento não parece um holerite');
  }
  errors.push(...validateKind(doc), ...validateFooterBalances(doc.saldosRodape));
  for (const f of CENTS_FIELDS) if (!isCents(doc[f])) errors.push(`${f} deve ser centavos inteiros ≥ 0`);
  for (const f of OPTIONAL_CENTS) if (doc[f] != null && !isCents(doc[f])) errors.push(`${f} deve ser centavos inteiros ≥ 0 ou null`);
  if (doc.disponibilidade != null && !(typeof doc.disponibilidade === 'string' && DATE_RE.test(doc.disponibilidade))) {
    errors.push('disponibilidade deve ser data ISO ou null');
  }
  if (doc.bancoCredito != null && !(typeof doc.bancoCredito === 'string' && BANK_RE.test(doc.bancoCredito))) {
    errors.push('bancoCredito deve ser só o código do banco (3 dígitos) ou null');
  }
  for (const f of PERIOD_FIELDS) if (!validPeriod(doc[f])) errors.push(`${f} deve ser {inicio, fim} em datas ISO (início ≤ fim) ou null`);
  if (doc.dataRetorno != null && !(typeof doc.dataRetorno === 'string' && DATE_RE.test(doc.dataRetorno))) {
    errors.push('dataRetorno deve ser data ISO ou null');
  }
  if (!Array.isArray(doc.rubricas)) return errors;
  const seen = new Set();
  /** @type {Record<string, number>} */ const sums = { vencimento: 0, desconto: 0 };
  for (const [i, r] of doc.rubricas.entries()) {
    const where = isRecord(r) && typeof r.codigo === 'string' && r.codigo ? `rubrica ${r.codigo}` : `rubrica #${i + 1}`;
    if (!isRecord(r) || typeof r.codigo !== 'string' || !r.codigo.trim()) { errors.push(`${where}: sem código`); continue; }
    if (seen.has(r.codigo)) errors.push(`${where}: código repetido`);
    seen.add(r.codigo);
    if (typeof r.descricao !== 'string' || !r.descricao.trim()) errors.push(`${where}: sem descrição`);
    if (!TYPES.includes(r.tipo)) errors.push(`${where}: tipo deve ser vencimento ou desconto`);
    if (!isCents(r.valor)) errors.push(`${where}: valor deve ser centavos inteiros ≥ 0`);
    if (!NATURES.includes(r.natureza)) errors.push(`${where}: natureza deve ser uma de ${NATURES.join(', ')}`);
    if (r.saldoDevedor != null && !isCents(r.saldoDevedor)) errors.push(`${where}: saldoDevedor deve ser centavos inteiros ≥ 0 ou null`);
    if (TYPES.includes(r.tipo) && isCents(r.valor)) sums[r.tipo] += r.valor;
  }
  if (errors.length) return errors;
  if (sums.vencimento !== doc.totalVencimentos) {
    errors.push(`soma dos vencimentos ${formatAmount(sums.vencimento)} ≠ total de vencimentos ${formatAmount(doc.totalVencimentos)}`);
  }
  if (sums.desconto !== doc.totalDescontos) {
    errors.push(`soma dos descontos ${formatAmount(sums.desconto)} ≠ total de descontos ${formatAmount(doc.totalDescontos)}`);
  }
  if (doc.totalVencimentos - doc.totalDescontos !== doc.liquido) {
    errors.push(`total de vencimentos − total de descontos ${formatAmount(doc.totalVencimentos - doc.totalDescontos)} ≠ líquido ${formatAmount(doc.liquido)}`);
  }
  return errors;
}

/** Nome anterior de `basePrevidencia` (chave legada), ainda presente em holerites já gravados e em
 * leituras de PDF anteriores. Reconhecido só pelo SHA-256 do nome; os testes trocam o hash pelo de
 * uma chave fictícia. */
const LEGACY_PENSION_BASE = {
  sha256: 'ba351a39b3a73692ba5e06b77e007a2984236ed632c0949d4b7c905cfc759164',
};
/** Campos do holerite no esquema atual: não são candidatos à chave legada. */
const CURRENT_KEYS = new Set(['competencia', 'tipo', 'parcela', 'rubricas', 'baseIrrf', 'baseIrrfFerias',
  'aliquotaIrrf', 'dependentesIrrf', 'disponibilidade', 'dataRetorno', 'bancoCredito', 'saldosRodape',
  ...CENTS_FIELDS, ...OPTIONAL_CENTS, ...PERIOD_FIELDS]);
/** @type {{[key: string]: string}} */
const keyHashes = Object.create(null);

/** SHA-256 do nome da chave, calculado uma vez por nome. @param {string} key */
function keyHash(key) {
  keyHashes[key] ??= createHash('sha256').update(key).digest('hex');
  return keyHashes[key];
}

/** Renomeia a chave legada sem descartar o valor. @param {any} payslip */
function withCurrentKeys(payslip) {
  if (!isRecord(payslip)) return payslip;
  const key = Object.keys(payslip).find(k => !CURRENT_KEYS.has(k) && keyHash(k) === LEGACY_PENSION_BASE.sha256);
  if (key === undefined) return payslip;
  const { [key]: legacy, ...rest } = payslip;
  return { ...rest, basePrevidencia: rest.basePrevidencia ?? legacy };
}

/** @param {any} input @returns {Payslip} */
function checkPayslip(input) {
  const doc = withCurrentKeys(input);
  const errors = validatePayslip(doc);
  if (errors.length) throw new PayslipError('invalid', `holerite inválido:\n    ${errors.join('\n    ')}`, { errors });
  return doc;
}

/** Natureza de cada rubrica: a confirmada por código (vale nos meses seguintes) ou a sugestão.
 * @param {Payslip} doc @param {Record<string, Choice>} confirmed */
function resolveNatures(doc, confirmed) {
  return doc.rubricas.map(r => {
    const known = confirmed[r.codigo];
    return {
      ...r,
      natureza: known && NATURES.includes(known.natureza) ? known.natureza : r.natureza,
      conta: known?.conta,
      needsConfirmation: !(known && NATURES.includes(known.natureza)),
    };
  });
}

// Palavras que só marcam o lado do par ("reav.", "adiant.", "Desc.") e não identificam o lançamento.
const PAIR_NOISE = new Set(['REAV', 'REAVALIACAO', 'ADIANT', 'ADIA', 'ADIANTAMENTO', 'DESC', 'DESCONTO', 'DE', 'DO', 'DA', 'S']);
/** Palavras que identificam o lançamento (sem acento nem marcas de lado). @param {string} text */
function pairTokens(text) {
  const words = foldKeepSpaces(text).toUpperCase().split(/[^A-Z0-9]+/);
  return new Set(words.filter(w => w && !PAIR_NOISE.has(w)));
}

/** Descrições relacionadas: mesmo nome ou uma contida na outra (ao menos duas palavras em comum).
 * @param {string} a @param {string} b */
function relatedDescriptions(a, b) {
  const [x, y] = [pairTokens(a), pairTokens(b)].sort((m, n) => m.size - n.size);
  if (!x.size || ![...x].every(w => y.has(w))) return false;
  return x.size >= 2 || x.size === y.size;
}

/** Pares provento × desconto de MESMO valor e descrições relacionadas no mesmo holerite: um anula o outro.
 * Cada rubrica entra em um só par. @param {{codigo: string, descricao: string, tipo: string, valor: number}[]} rubricas
 * @returns {{vencimento: string, desconto: string, valor: number}[]} */
function compensationPairs(rubricas) {
  const used = new Set();
  /** @type {{vencimento: string, desconto: string, valor: number}[]} */ const pairs = [];
  for (const v of rubricas.filter(r => r.tipo === 'vencimento' && r.valor > 0)) {
    const d = rubricas.find(r => r.tipo === 'desconto' && r.valor === v.valor && !used.has(r.codigo)
      && relatedDescriptions(v.descricao, r.descricao));
    if (!d) continue;
    used.add(d.codigo);
    pairs.push({ vencimento: v.codigo, desconto: d.codigo, valor: v.valor });
  }
  return pairs;
}

/** 13º salário pela descrição (sem acento): "13º", "13°", "décimo terceiro", "gratificação natalina". */
const DECIMO_RE = /(?:^|[^0-9])13(?:[^0-9]|$)|decimo\s+terceiro|gratificacao\s+natalina|natalina/;
/** Descontos que podem ser o adiantamento de uma parcela anterior, e não consumo. */
const ADVANCE_RE = /13|adiant|parcela|parc\./;
/** Naturezas que já são classificação firme e nunca viram compensação por valor. */
const FIRM_NATURES = new Set(['imposto', 'previdencia', 'consignado', 'saude', 'contribuicao', 'isento']);

/** Folha do 13º: o tipo dedicado ou qualquer descrição que identifique o 13º (inclusive a folha
 * `adiantamento` que traz a 1ª parcela). @param {any} payslip */
function isDecimoPayslip(payslip) {
  return payslip.tipo === 'decimoTerceiro'
    || DECIMO_RE.test(foldKeepSpaces(payslip.rubricas.map((/** @type {any} */ r) => r.descricao).join(' ')));
}

/** Provento que pode ser a parcela anterior do 13º: na folha dedicada, qualquer vencimento; na folha
 * de adiantamento, só o que a descrição identifica como 13º. @param {any} r @param {any} payslip */
function decimoProvento(r, payslip) {
  if (r.tipo !== 'vencimento' || r.natureza === 'compensacao' || r.valor <= 0) return false;
  return payslip.tipo === 'decimoTerceiro' || DECIMO_RE.test(foldKeepSpaces(r.descricao));
}

/** O desconto pode ser o adiantamento da 1ª parcela? Só fora de uma natureza firme e quando a
 * descrição fala de 13º/adiantamento/parcela. @param {any} r */
function isAdvanceDiscount(r) {
  return r.tipo === 'desconto' && r.valor > 0 && !FIRM_NATURES.has(r.natureza)
    && ADVANCE_RE.test(foldKeepSpaces(r.descricao));
}

/** Par de compensação entre holerites: o desconto do adiantamento do 13º da 2ª parcela casa com o
 * provento da 1ª parcela de MESMO valor em outro holerite do mesmo ano e tipo compatível. Um provento
 * só anula um desconto. @param {any} payslip @param {any[]} history
 * @returns {Map<string, {valor: number, vencimento: any, competencia: string, tipo: string, parcela: number|null}>} */
function crossCompensationPairs(payslip, history) {
  /** @type {Map<string, any>} */ const out = new Map();
  if (!isDecimoPayslip(payslip)) return out;
  const year = String(payslip.competencia || '').slice(0, 4);
  const others = (history || []).filter(p => p && p !== payslip
    && String(p.competencia || '').slice(0, 4) === year
    && (p.tipo === 'decimoTerceiro' || (p.tipo === 'adiantamento' && isDecimoPayslip(p))));
  const used = new Set();
  const sameDoc = new Set(compensationPairs(payslip.rubricas).flatMap(p => [p.vencimento, p.desconto]));
  const candidates = others.flatMap(p => (p.rubricas || []).filter((/** @type {any} */ r) => decimoProvento(r, p))
    .map((/** @type {any} */ r) => ({ payslip: p, rubrica: r })));
  for (const discount of payslip.rubricas.filter(r => isAdvanceDiscount(r) && !sameDoc.has(r.codigo))) {
    const at = candidates.findIndex(c => !used.has(c) && c.rubrica.valor === discount.valor);
    if (at < 0) continue;
    const found = candidates[at];
    used.add(found);
    out.set(discount.codigo, { valor: discount.valor, vencimento: found.rubrica,
      competencia: found.payslip.competencia, tipo: found.payslip.tipo, parcela: found.payslip.parcela ?? null });
  }
  return out;
}

/** Cobertura da compensação do 13º: completa quando todo desconto de adiantamento tem a parcela
 * anterior no ano; parcial, com o motivo, quando não há vínculo. Folha comum não se aplica. */
function compensationCoverage(payslip, history) {
  if (!isDecimoPayslip(payslip)) return null;
  const same = new Set(compensationPairs(payslip.rubricas).flatMap(p => [p.vencimento, p.desconto]));
  const cross = crossCompensationPairs(payslip, history);
  const pending = payslip.rubricas.filter(r => isAdvanceDiscount(r) && !same.has(r.codigo) && !cross.has(r.codigo));
  if (!pending.length) return { status: 'complete', motivo: null };
  return { status: 'partial',
    motivo: `desconto de adiantamento sem a 1ª parcela de mesmo valor no ano: ${pending.map(r => r.codigo).join(', ')}`,
    rubricas: pending.map(r => r.codigo) };
}

/** Contas de dívida que podem receber consignado: `papel: emprestimo` com contrato em folha.
 * @param {Array<{id: string, rotulo: string, papel?: string}>} contas
 * @param {import('./contratos-divida.js').DebtContractsDocument} contractsDoc */
function eligibleLoans(contas, contractsDoc) {
  return (contas || []).filter(c => c.papel === 'emprestimo' && contractsDoc.contas[c.id]?.contrato.desconto === 'folha')
    .map(c => ({ id: c.id, rotulo: c.rotulo }));
}

/** Escolhas efetivas: confirmadas + as do pedido; consignado sem conta usa a única elegível
 * só como sugestão da prévia (`suggestLoan`); aplicar exige a escolha explícita.
 * @param {Payslip} doc @param {Record<string, Choice>} confirmed
 * @param {Record<string, Choice>} choices @param {{id: string}[]} loans @param {boolean} [suggestLoan]
 * @param {Payslip[]} [history] demais holerites do ano, para a compensação entre folhas */
function effectiveRubrics(doc, confirmed, choices, loans, suggestLoan = false, history = []) {
  const merged = { ...confirmed, ...choices };
  const cross = crossCompensationPairs(doc, history);
  const paired = new Set([...compensationPairs(doc.rubricas).flatMap(p => [p.vencimento, p.desconto]), ...cross.keys()]);
  const rubricas = resolveNatures(doc, merged).map(r => {
    // par de mesmo valor: sugere `compensacao` salvo escolha deste pedido ou natureza já confirmada que não seja "outro"
    // (o "outro" gravado antes da natureza existir não muda sozinho: a prévia sugere e pede confirmação)
    const known = confirmed[r.codigo]?.natureza;
    if (paired.has(r.codigo) && !choices[r.codigo] && (!known || known === 'outro')) {
      return { ...r, natureza: 'compensacao', conta: undefined, needsConfirmation: true };
    }
    // vencimento isento (auxílio-creche, reembolso): sugere `isento` salvo escolha ou natureza já confirmada
    if (r.natureza === 'provento' && r.tipo === 'vencimento' && !merged[r.codigo] && EXEMPT_RE.test(r.descricao)) {
      return { ...r, natureza: 'isento', needsConfirmation: true };
    }
    // desconto de participação em plano de saúde/odontológico: sugere `saude` salvo escolha ou natureza confirmada
    if (r.natureza === 'outro' && r.tipo === 'desconto' && !merged[r.codigo] && HEALTH_RE.test(r.descricao)) {
      return { ...r, natureza: 'saude', needsConfirmation: true };
    }
    // `compensacao` só se sugere com par de mesmo valor (no mesmo holerite ou na 1ª parcela do 13º em
    // outro holerite do ano); a sugestão solta do LLM (ex.: "Férias no mês", salário dos dias de férias)
    // cai para a natureza comum do lado da rubrica
    if (r.natureza === 'compensacao' && !paired.has(r.codigo) && !merged[r.codigo]) {
      return { ...r, natureza: r.tipo === 'vencimento' ? 'provento' : 'outro', needsConfirmation: true };
    }
    return r;
  }).map(r => {
    const conta = r.natureza === 'consignado'
      ? (loans.some(l => l.id === r.conta) ? r.conta : (suggestLoan && loans.length === 1 ? loans[0].id : undefined))
      : undefined;
    const unresolved = r.needsConfirmation || (r.natureza === 'consignado' && !conta);
    return { ...r, conta, needsConfirmation: unresolved };
  });
  return linkFooterBalances(rubricas, usableFooters(doc), choices);
}

/** Saldos do rodapé que valem: sem o valor ausente (null) e, fora do `mensal`, sem 0,00 (o rodapé
 * dessas folhas imprime zeros no lugar do que não tem; zero ali não é "quitado"). Índices seguem a ordem
 * dos saldos devolvidos, que é a que a prévia oferece. @param {Payslip} doc @returns {{descricao: string, valor: number}[]} */
function usableFooters(doc) {
  /** @type {any[]} */ const list = /** @type {any} */ (doc).saldosRodape ?? [];
  return list.filter(f => f.valor != null && (doc.tipo === 'mensal' || f.valor > 0));
}

const FOOTER_STOPWORDS = new Set(['SALDO', 'EMPRESTIMO', 'EMPR', 'CONSIGNADO', 'CONSIG', 'DEVEDOR', 'PARCELA', 'FOLHA', 'DE', 'DO', 'DA']);
/** Palavras que identificam a entidade (sem acento, sem termos genéricos de empréstimo). @param {string} text */
function entityTokens(text) {
  const words = foldKeepSpaces(text).toUpperCase().split(/[^A-Z]+/);
  return new Set(words.filter(w => w.length >= 3 && !FOOTER_STOPWORDS.has(w)));
}

/** Rubricas `consignado` ainda sem saldo recebem o saldo do rodapé: pela entidade (a rubrica de maior
 * afinidade, sem empate), pelo par único restante, ou pela escolha do pedido (`saldoRodape`: índice ou
 * 'nenhum'). Sobrou ambiguidade ⇒ `saldoOpcoes` e a rubrica pede confirmação.
 * @template {{codigo: string, descricao: string, natureza: string, saldoDevedor: number|null, needsConfirmation: boolean}} R
 * @param {R[]} rubricas @param {{descricao: string, valor: number}[]} footers @param {Record<string, Choice>} choices
 * @returns {Array<R & {saldoOpcoes?: {indice: number, descricao: string, valor: number}[], saldoEscolha?: number|'nenhum'}>} */
function linkFooterBalances(rubricas, footers, choices) {
  const isTarget = (/** @type {R} */ r) => r.natureza === 'consignado' && r.saldoDevedor == null;
  if (!footers.length || !rubricas.some(isTarget)) return rubricas;
  /** @type {Map<string, number|null>} */ const assigned = new Map();
  const free = new Set(footers.keys());
  // escolha repetida do mesmo saldo: só a primeira vale; a outra fica em aberto, pedindo nova escolha
  /** @type {Set<string>} */ const conflicts = new Set();
  for (const r of rubricas.filter(isTarget)) {
    const pick = choices[r.codigo]?.saldoRodape;
    if (pick === 'nenhum') assigned.set(r.codigo, null);
    else if (typeof pick === 'number' && footers[pick]) {
      if (free.has(pick)) { assigned.set(r.codigo, pick); free.delete(pick); } else conflicts.add(r.codigo);
    }
  }
  const open = () => rubricas.filter(r => isTarget(r) && !assigned.has(r.codigo) && !conflicts.has(r.codigo));
  const claims = claimsByEntity(open(), footers, free);
  for (const [codigo, list] of claims) if (list.length === 1) { assigned.set(codigo, list[0]); free.delete(list[0]); }
  if (open().length === 1 && free.size === 1 && !conflicts.size) assigned.set(open()[0].codigo, [...free][0]);
  const options = [...free].map(indice => ({ indice, ...footers[indice] }));
  const all = footers.map((f, indice) => ({ indice, ...f }));
  return rubricas.map(r => {
    if (!isTarget(r)) return r;
    if (assigned.has(r.codigo)) {
      const index = assigned.get(r.codigo);
      const picked = choices[r.codigo]?.saldoRodape !== undefined;
      // escolha do usuário: mantém as opções e a seleção para ele poder trocar
      return { ...r, saldoDevedor: index == null ? null : footers[index].valor,
        ...(picked ? { saldoOpcoes: all, saldoEscolha: index ?? 'nenhum' } : {}) };
    }
    return options.length ? { ...r, saldoOpcoes: options, needsConfirmation: true } : r;
  });
}

/** Para cada saldo do rodapé livre, a rubrica de maior afinidade (sem empate): codigo → índices.
 * @param {{codigo: string, descricao: string}[]} targets @param {{descricao: string}[]} footers @param {Set<number>} free */
function claimsByEntity(targets, footers, free) {
  /** @type {Map<string, number[]>} */ const claims = new Map();
  const tokens = new Map(targets.map(r => [r.codigo, entityTokens(r.descricao)]));
  for (const i of free) {
    const wanted = entityTokens(footers[i].descricao);
    const scored = targets.map(r => ({ codigo: r.codigo, score: [...wanted].filter(w => tokens.get(r.codigo)?.has(w)).length }));
    const best = Math.max(0, ...scored.map(x => x.score));
    const top = scored.filter(x => x.score === best);
    if (best > 0 && top.length === 1) claims.set(top[0].codigo, [...(claims.get(top[0].codigo) ?? []), i]);
  }
  return claims;
}

/** Registro enxuto: só campos conhecidos (nada de nome, matrícula, CPF, conta, cargo).
 * @param {Payslip} doc @param {ReturnType<typeof effectiveRubrics>} rubricas @returns {Payslip} */
function toRecord(doc, rubricas) {
  /** @type {any} */ const record = { competencia: doc.competencia, tipo: doc.tipo, parcela: doc.tipo === 'decimoTerceiro' ? doc.parcela : null };
  record.rubricas = rubricas.map(r => ({
    codigo: r.codigo, descricao: r.descricao, referencia: r.referencia ?? null, tipo: r.tipo, valor: r.valor,
    natureza: r.natureza, saldoDevedor: r.saldoDevedor ?? null, ...(r.conta ? { conta: r.conta } : {}),
  }));
  for (const f of CENTS_FIELDS) record[f] = doc[f];
  // folha não mensal imprime 0,00 onde não tem o dado (bases, capital segurado, saldos): ausente, não zero
  for (const f of OPTIONAL_CENTS) record[f] = (doc.tipo !== 'mensal' && doc[f] === 0 ? null : doc[f]) ?? null;
  record.bancoCredito = doc.bancoCredito ?? null;
  record.aliquotaIrrf = typeof doc.aliquotaIrrf === 'number' ? doc.aliquotaIrrf : null;
  record.dependentesIrrf = Number.isSafeInteger(doc.dependentesIrrf) ? doc.dependentesIrrf : null;
  record.disponibilidade = doc.disponibilidade ?? null;
  for (const f of PERIOD_FIELDS) record[f] = doc[f] ? { inicio: doc[f].inicio, fim: doc[f].fim } : null;
  record.dataRetorno = doc.dataRetorno ?? null;
  return record;
}

/** @returns {PayslipDocument} */
function emptyDocument() { return { schemaVersion: SCHEMA_VERSION, naturezas: {}, holerites: {}, bancos: {} }; }

/** Chave do registro: competência + tipo. @param {string} competencia @param {string} tipo */
const recordKey = (competencia, tipo) => `${competencia}:${tipo}`;

/** Regras de natureza pela descrição, aplicadas também aos holerites já gravados (só em memória: o
 * arquivo muda quando algo é gravado de novo). A escolha do usuário (`manual`) prevalece.
 * @type {{from: string, to: string, match: (r: Rubric) => boolean}[]} */
const AUTO_NATURES = [
  { from: 'provento', to: 'isento', match: r => r.tipo === 'vencimento' && EXEMPT_RE.test(r.descricao) },
  { from: 'outro', to: 'saude', match: r => r.tipo === 'desconto' && HEALTH_RE.test(r.descricao) },
];

/** Proventos isentos (auxílio-creche, reembolso) gravados como `provento` passam a `isento`, e
 * descontos de participação em plano de saúde gravados como `outro` passam a `saude`, na leitura.
 * @param {PayslipDocument} doc @returns {PayslipDocument} */
function applyAutoNatures(doc) {
  /** @type {Map<string, typeof AUTO_NATURES[number]>} */ const changes = new Map();
  for (const p of Object.values(doc.holerites)) {
    for (const r of p.rubricas) {
      if (doc.naturezas[r.codigo]?.manual) continue;
      const rule = AUTO_NATURES.find(x => x.from === r.natureza && x.match(r));
      if (rule) changes.set(r.codigo, rule);
    }
  }
  if (!changes.size) return doc;
  const holerites = Object.fromEntries(Object.entries(doc.holerites).map(([key, p]) => [key,
    p.rubricas.some(r => changes.has(r.codigo)) ? { ...p, rubricas: p.rubricas.map(r => {
      const rule = changes.get(r.codigo);
      return rule && rule.from === r.natureza ? { ...r, natureza: rule.to } : r;
    }) } : p]));
  const naturezas = { ...doc.naturezas };
  for (const [codigo, rule] of changes) {
    if (naturezas[codigo]?.natureza === rule.from) naturezas[codigo] = { ...naturezas[codigo], natureza: rule.to };
  }
  return { ...doc, naturezas, holerites };
}

/** v1 (um registro por competência) → v2: cada registro vira `mensal`; naturezas confirmadas ficam.
 * @param {any} doc */
function migrate(doc) {
  if (!isRecord(doc) || doc.schemaVersion !== 1 || !isRecord(doc.competencias)) return doc;
  /** @type {Record<string, any>} */ const holerites = {};
  for (const [month, p] of Object.entries(doc.competencias)) {
    if (!isRecord(p)) return doc;
    holerites[recordKey(month, 'mensal')] = { ...p, tipo: 'mensal', parcela: null, baseIrrfFerias: p.baseIrrfFerias ?? null };
  }
  return { schemaVersion: SCHEMA_VERSION, naturezas: doc.naturezas, holerites };
}

/** Aplica `withCurrentKeys` a cada holerite gravado; o banco só muda na próxima gravação.
 * @param {any} doc */
function withCurrentRecordKeys(doc) {
  if (!isRecord(doc) || !isRecord(doc.holerites)) return doc;
  const holerites = Object.fromEntries(Object.entries(doc.holerites).map(([key, p]) => [key, withCurrentKeys(p)]));
  return { ...doc, holerites };
}

/** @param {any} doc @returns {doc is PayslipDocument} */
function _isDocument(doc) {
  return isRecord(doc) && doc.schemaVersion === SCHEMA_VERSION && isRecord(doc.naturezas) && isRecord(doc.holerites)
    && Object.entries(doc.holerites).every(([k, p]) => KEY_RE.test(k) && isRecord(p) && k === recordKey(p.competencia, p.tipo)
      && validatePayslip(p).length === 0)
    && Object.values(doc.naturezas).every(c => isRecord(c) && NATURES.includes(c.natureza))
    && (doc.bancos === undefined || (isRecord(doc.bancos) && Object.entries(doc.bancos)
      .every(([banco, b]) => BANK_RE.test(banco) && isRecord(b) && typeof b.conta === 'string' && b.conta)));
}

/** @param {PayslipDocument} doc @param {Payslip} record @param {Record<string, Choice>} naturezas
 * @returns {PayslipDocument} substitui o mesmo competência + tipo */
function withPayslip(doc, record, naturezas) {
  return {
    ...doc,
    naturezas: { ...doc.naturezas, ...naturezas },
    holerites: { ...doc.holerites, [recordKey(record.competencia, record.tipo)]: record },
  };
}

/** @param {{filePath?: string, db?: import('better-sqlite3').Database,
 *   onWarning?: (message: string) => void}} [options] `filePath` é o JSON legado */
function createPayslipStore({ filePath = DEFAULT_FILE, db, onWarning } = {}) {
  const documents = createDocumentStore({
    nome: 'holerites', versao: SCHEMA_VERSION, padrao: emptyDocument, arquivoLegado: filePath,
    db, onWarning,
    migrar: stored => {
      const doc = withCurrentRecordKeys(migrate(stored));
      if (!_isDocument(doc)) throw new TypeError('documento inválido');
      return applyAutoNatures({ ...doc, bancos: doc.bancos ?? {} });
    },
  });

  /** @returns {PayslipDocument} */
  function read() { return documents.ler(); }

  /** Grava o documento inteiro. @param {PayslipDocument} next */
  function write(next) { documents.gravar(next); }

  /** Leitura, `change` e gravação numa transação só.
   * @param {(doc: PayslipDocument) => PayslipDocument} change @returns {PayslipDocument} */
  function update(change) { return documents.atualizar(change); }

  /** Grava o holerite e as naturezas por código.
   * @param {Payslip} record @param {Record<string, Choice>} naturezas */
  function save(record, naturezas) {
    update(doc => withPayslip(doc, record, naturezas));
    return record;
  }

  /** Liga rubricas `previdencia` a contas (código → id da conta), sem tocar nos holerites. Código sem
   * natureza `previdencia` confirmada é ignorado. @param {Record<string, string>} links */
  function saveLinks(links) {
    update(doc => {
      const naturezas = { ...doc.naturezas };
      for (const [codigo, conta] of Object.entries(links)) {
        if (naturezas[codigo]?.natureza === 'previdencia' && typeof conta === 'string' && conta) {
          naturezas[codigo] = { ...naturezas[codigo], conta };
        }
      }
      return { ...doc, naturezas };
    });
  }
  return { filePath, read, save, saveLinks, write, update, importarLegado: documents.importarLegado };
}

const payslipStore = createPayslipStore();

/** @param {Payslip|null|undefined} record */
function _sumNature(record, natureza) {
  return (record?.rubricas ?? []).filter(r => r.natureza === natureza).reduce((s, r) => s + r.valor, 0);
}

/** @param {Payslip|Payslip[]|null|undefined} records um holerite ou todos os da competência
 * @returns {Payslip[]} */
const _list = records => (Array.isArray(records) ? records : records ? [records] : []);

/** Contas da configuração com o papel `previdencia` (a contrapartida vive nelas). */
const configuredPensions = () => (config.actualBudget.contas || []).filter(c => c.papel === 'previdencia');

/** Soma da contrapartida da patrocinadora nas rubricas de previdência da lista. O teto vale por
 * conta + holerite: as rubricas da mesma conta são somadas e o total é repartido entre elas.
 * @param {Payslip[]} list @param {Array<any>} contas @param {Record<string, Choice>|null} naturezas */
function counterpartTotal(list, contas, naturezas) {
  return list.reduce((total, p) => {
    /** @type {Map<string, {conta: any, entries: Array<{codigo: string, valor: number}>}>} */ const byAccount = new Map();
    for (const r of p.rubricas.filter(x => x.natureza === 'previdencia')) {
      const conta = pensionAccountOf(r.codigo, r.conta, contas, naturezas);
      if (!conta) continue;
      const group = byAccount.get(conta.id) ?? { conta, entries: [] };
      const entry = group.entries.find(e => e.codigo === r.codigo);
      if (entry) entry.valor += r.valor;
      else group.entries.push({ codigo: r.codigo, valor: r.valor });
      byAccount.set(conta.id, group);
    }
    let sum = 0;
    for (const { conta, entries } of byAccount.values()) {
      sum += [...counterpartByCode(entries, conta).values()].reduce((s, v) => s + v, 0);
    }
    return total + sum;
  }, 0);
}

/** Poupança na folha: rubricas `previdencia` + contrapartida da patrocinadora + FGTS a recolher
 * (depósito do empregador, fora do bruto), somados em TODOS os tipos de folha da competência (férias
 * e 13º também trazem os dois). A contrapartida é 0 sem conta configurada com percentual. `null` sem
 * holerite. O ajuste `extraordinaryInvestment` segue o MÊS DE CRÉDITO (disponibilidade), como o
 * Plano e o MCP em `buildPayrollMonth`: uma folha de novembro paga em dezembro pertence à taxa de
 * dezembro, não à de novembro.
 * @param {Payslip|Payslip[]|null|undefined} records
 * @param {{contas?: Array<any>, naturezas?: Record<string, Choice>|null}} [opts] */
function payrollSavings(records, opts = {}) {
  const list = _list(records);
  if (!list.length) return null;
  const contas = opts.contas ?? configuredPensions();
  const previdencia = list.reduce((s, r) => s + _sumNature(r, 'previdencia'), 0);
  const patrocinadora = counterpartTotal(list, contas, opts.naturezas ?? null);
  const fgts = list.reduce((s, r) => s + (r.fgtsRecolher ?? 0), 0);
  return { previdencia, patrocinadora, fgts, total: previdencia + patrocinadora + fgts };
}

/** @param {PayslipDocument} doc @param {string} month AAAA-MM
 * @param {Array<any>} [contas] contas configuradas (padrão: as da configuração) */
function payrollSavingsFor(doc, month, contas = configuredPensions()) {
  const list = payslipsOfMonth(doc, month);
  // O ajuste da previdência extraordinária é do mês de crédito (disponibilidade), o mesmo recorte
  // de `buildPayrollMonth` no Plano e no MCP. A leitura por competência continua valendo para a
  // previdência regular, a contrapartida e o FGTS que a tela do holerite mostra.
  const credited = Object.values(doc.holerites).filter(p => payslipCreditMonth(p) === month);
  if (!list.length && !credited.length) return null;
  const previdencia = natureTotals(doc, month).previdencia;
  const patrocinadora = counterpartTotal(list, contas, doc.naturezas);
  const fgts = list.reduce((s, r) => s + (r.fgtsRecolher ?? 0), 0);
  // Previdência das folhas extraordinárias (13º, férias, PLR): já está no aporte, mas a renda
  // extraordinária fica fora de `income.effective`. É o ajuste de base no mês do crédito; a taxa de
  // poupança prefere `report.payroll` (mesmo recorte e corte de atividade) e cai aqui nas chamadas
  // diretas, para histórico, e-mail, Plano e MCP fecharem no mesmo número.
  const extraordinaryInvestment = credited
    .filter(p => !REGULAR_PAYSLIP_TYPES.includes(p.tipo))
    .reduce((total, p) => total + p.rubricas
      .filter(r => r.tipo === 'desconto' && r.natureza === 'previdencia')
      .reduce((sum, r) => sum + r.valor, 0), 0);
  return { previdencia, patrocinadora, fgts, extraordinaryInvestment, total: previdencia + patrocinadora + fgts };
}

/** Tipos de folha da competência que somam contribuição do empregador (FGTS ou contrapartida).
 * @param {PayslipDocument} doc @param {string} month AAAA-MM
 * @param {Array<any>} [contas] */
function employerPayslipTypes(doc, month, contas = configuredPensions()) {
  return payslipsOfMonth(doc, month)
    .filter(p => (p.fgtsRecolher ?? 0) + counterpartTotal([p], contas, doc.naturezas) > 0)
    .map(p => p.tipo);
}

/** O mês do holerite mais recente importado, para o cartão da tela. `fgtsBalance`: o saldo do FGTS só
 * vale no `mensal` (o das outras folhas é defasado), então vem do último mensal. @param {PayslipDocument} doc */
function latestSummary(doc, contas = configuredPensions()) {
  const month = Object.values(doc.holerites).map(p => p.competencia).sort().at(-1);
  if (!month) return null;
  const monthly = latestMonthly(doc);
  return {
    month, savings: /** @type {NonNullable<ReturnType<typeof payrollSavings>>} */ (payrollSavingsFor(doc, month, contas)),
    fgtsBalance: monthly?.saldoFgts != null ? { month: monthly.competencia, valor: monthly.saldoFgts } : null,
  };
}

// ─── API de leitura: as próximas features leem por aqui, nunca o store cru ───────────────────────

/** Todos os holerites de uma competência (todos os tipos), na ordem de `PAYSLIP_TYPES`.
 * @param {PayslipDocument} doc @param {string} month AAAA-MM @returns {Payslip[]} */
function payslipsOfMonth(doc, month) {
  return Object.values(doc.holerites).filter(p => p.competencia === month)
    .sort((a, b) => PAYSLIP_TYPES.indexOf(a.tipo) - PAYSLIP_TYPES.indexOf(b.tipo));
}

/** Todos os holerites de um ano, por competência e, dentro dela, na ordem de `PAYSLIP_TYPES`.
 * @param {PayslipDocument} doc @param {number|string} year @returns {Payslip[]} */
function payslipsOfYear(doc, year) {
  const months = [...new Set(Object.values(doc.holerites).map(p => p.competencia))]
    .filter(m => m.startsWith(`${year}-`)).sort();
  return months.flatMap(m => payslipsOfMonth(doc, m));
}

/** Demais holerites do ano da competência, sem a própria folha (reimportar não casa consigo mesma).
 * @param {Payslip} payslip @param {PayslipDocument} doc @returns {Payslip[]} */
function relatedPayslips(payslip, doc) {
  const key = recordKey(payslip.competencia, payslip.tipo);
  return payslipsOfYear(doc, payslip.competencia.slice(0, 4))
    .filter(p => recordKey(p.competencia, p.tipo) !== key);
}

/** Histórico para a página Holerite: um item por competência + tipo, do mais recente para o
 * mais antigo (dentro da competência, na ordem de `PAYSLIP_TYPES`). Só o que a lista mostra.
 * @param {PayslipDocument} doc */
function historySummary(doc, contas = configuredPensions()) {
  return Object.values(doc.holerites)
    .sort((a, b) => b.competencia.localeCompare(a.competencia)
      || PAYSLIP_TYPES.indexOf(a.tipo) - PAYSLIP_TYPES.indexOf(b.tipo))
    .map(p => ({
      month: p.competencia, type: p.tipo, parcel: p.parcela, net: p.liquido,
      disponibilidade: p.disponibilidade ?? null,
      savings: /** @type {NonNullable<ReturnType<typeof payrollSavings>>} */ (
        payrollSavings(p, { contas, naturezas: doc.naturezas })),
    }));
}

/** O holerite `mensal` da competência mais recente; `null` sem nenhum.
 * @param {PayslipDocument} doc @returns {Payslip|null} */
function latestMonthly(doc) {
  const monthly = Object.values(doc.holerites).filter(p => p.tipo === 'mensal').sort((a, b) => a.competencia.localeCompare(b.competencia));
  return monthly.at(-1) ?? null;
}

/** Total em centavos por natureza de rubrica (vencimentos e descontos, todos os tipos de folha da
 * competência). Toda natureza aparece, zerada quando não há rubrica. Além delas: `bruto` e `descontos`
 * efetivos (sem `compensacao`, que só reapresenta ou anula valor) e o `liquido` impresso, de modo que
 * bruto − descontos = líquido — salvo compensação de um lado só (ex.: o "Desconto 1º parc. 13º pg"
 * da 2ª parcela do 13º, que abate o que outro holerite já pagou).
 * @param {PayslipDocument} doc @param {string} month AAAA-MM @returns {Record<string, number>} */
function natureTotals(doc, month) {
  const list = payslipsOfMonth(doc, month);
  const effective = (/** @type {string} */ tipo) => list.reduce((s, p) => s + p.rubricas
    .filter(r => r.tipo === tipo && r.natureza !== 'compensacao').reduce((t, r) => t + r.valor, 0), 0);
  return {
    ...Object.fromEntries(NATURES.map(n => [n, list.reduce((s, p) => s + _sumNature(p, n), 0)])),
    bruto: effective('vencimento'), descontos: effective('desconto'), liquido: list.reduce((s, p) => s + p.liquido, 0),
  };
}

/** Prestação de consignado do mês, por conta vinculada: UMA por mês. Com holerites de vários tipos,
 * vale o `mensal`; sem ele, o primeiro (na ordem de tipos) que traz consignado.
 * @param {Payslip|Payslip[]|null|undefined} records @returns {Record<string, number>} */
function payrollLoanInstallments(records) {
  const withLoan = _list(records).filter(p => p.rubricas.some(r => r.natureza === 'consignado' && r.conta))
    .sort((a, b) => PAYSLIP_TYPES.indexOf(a.tipo) - PAYSLIP_TYPES.indexOf(b.tipo));
  /** @type {Record<string, number>} */ const out = {};
  for (const r of withLoan[0]?.rubricas ?? []) {
    if (r.natureza === 'consignado' && r.conta) out[r.conta] = (out[r.conta] ?? 0) + r.valor;
  }
  return out;
}

/** Data do saldo informado: a disponibilidade do pagamento ou o último dia da competência.
 * @param {Payslip} record */
function balanceDate(record) {
  if (record.disponibilidade) return record.disponibilidade;
  const [y, m] = record.competencia.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** Saldo devedor informado no holerite ≠ saldo da conta vinculada no Actual NA MESMA DATA.
 * `balanceOf(conta, data)` devolve o saldo do razão (negativo = dívida) ou null se não houver.
 * @param {Payslip|null|undefined} record @param {(accountId: string, date: string) => number|null} balanceOf */
function balanceDivergences(record, balanceOf) {
  if (!record) return [];
  const data = balanceDate(record);
  const out = [];
  for (const r of record?.rubricas ?? []) {
    if (r.natureza !== 'consignado' || !r.conta || r.saldoDevedor == null) continue;
    const balance = balanceOf(r.conta, data);
    if (balance === null) continue;
    const actual = -balance;
    if (actual === r.saldoDevedor) continue;
    out.push({ conta: r.conta, codigo: r.codigo, informado: r.saldoDevedor, actual, diferenca: r.saldoDevedor - actual, data });
  }
  return out;
}

/** @param {{codigo: string, descricao: string, valor: number}} r */
const pick = r => ({ codigo: r.codigo, descricao: r.descricao, valor: r.valor });

/** Prévia: valida, resolve as naturezas e diz o que muda. Não grava.
 * @param {{doc: any, store?: ReturnType<typeof createPayslipStore>, loans: {id: string, rotulo: string}[],
 *   balanceOf: (accountId: string, date: string) => number|null, choices?: Record<string, Choice>,
 *   contas?: Array<any>}} input */
function previewPayslip({ doc, store = payslipStore, loans, balanceOf, choices = {}, contas = configuredPensions() }) {
  const payslip = checkPayslip(doc);
  const stored = store.read();
  const history = relatedPayslips(payslip, stored);
  const rubricas = effectiveRubrics(payslip, stored.naturezas, choices, loans, true, history);
  const record = toRecord(payslip, rubricas);
  const previous = stored.holerites[recordKey(payslip.competencia, payslip.tipo)] ?? null;
  const naturezas = { ...stored.naturezas, ...choices };
  /** @type {Map<string, any>} */ const byCode = new Map(rubricas.map(r => [r.codigo, r]));
  const samePairs = compensationPairs(payslip.rubricas)
    .filter(p => byCode.get(p.vencimento)?.natureza === 'compensacao' && byCode.get(p.desconto)?.natureza === 'compensacao')
    .map(p => ({ valor: p.valor, origem: 'mesmoHolerite',
      vencimento: pick(byCode.get(p.vencimento)), desconto: pick(byCode.get(p.desconto)) }));
  const crossPairs = [...crossCompensationPairs(payslip, history).entries()]
    .filter(([codigo]) => byCode.get(codigo)?.natureza === 'compensacao')
    .map(([codigo, link]) => ({ valor: link.valor, origem: 'outroHolerite', competencia: link.competencia,
      tipo: link.tipo, parcela: link.parcela, vencimento: pick(link.vencimento), desconto: pick(byCode.get(codigo)) }));
  const pares = [...samePairs, ...crossPairs];
  return {
    record, rubricas, loans, pares,
    cobertura: compensationCoverage(payslip, history),
    needsConfirmation: rubricas.some(r => r.needsConfirmation),
    replaces: previous !== null,
    existentesNoAno: payslipsOfYear(stored, payslip.competencia.slice(0, 4))
      .map(p => ({ competencia: p.competencia, tipo: p.tipo, parcela: p.parcela, liquido: p.liquido })),
    previous: previous && { liquido: previous.liquido, savings: payrollSavings(previous, { contas, naturezas: stored.naturezas }) },
    savings: payrollSavings(record, { contas, naturezas }),
    balanceWarnings: balanceDivergences(record, balanceOf),
  };
}

/** Aplica: revalida, exige natureza confirmada em toda rubrica e grava.
 * @param {{doc: any, choices: Record<string, Choice>, store?: ReturnType<typeof createPayslipStore>,
 *   loans: {id: string, rotulo: string}[]}} input */
function applyPayslip({ doc, choices, store = payslipStore, loans }) {
  const payslip = checkPayslip(doc);
  /** @type {Payslip|undefined} */ let record;
  store.update(stored => {
    const resolved = resolveApply(payslip, stored, choices, loans);
    record = resolved.record;
    return withPayslip(stored, resolved.record, resolved.naturezas);
  });
  return /** @type {Payslip} */ (record);
}

/** Registro e naturezas que o aplicar grava, resolvidos sobre o documento atual.
 * @param {any} payslip já validado @param {PayslipDocument} stored
 * @param {Record<string, Choice>} choices @param {{id: string, rotulo: string}[]} loans */
function resolveApply(payslip, stored, choices, loans) {
  // Só o que o usuário escolheu NESTE pedido conta como confirmação nova; a sugestão do LLM não.
  const rubricas = effectiveRubrics(payslip, stored.naturezas, choices ?? {}, loans, false, relatedPayslips(payslip, stored));
  const pending = rubricas.filter(r => r.needsConfirmation).map(r => r.codigo);
  if (pending.length) throw new PayslipError('needsConfirmation', `rubricas sem natureza confirmada: ${pending.join(', ')}`, { codes: pending });
  /** @type {Record<string, Choice>} */ const naturezas = {};
  for (const r of rubricas) {
    // previdência: a conta escolhida agora, ou a já ligada ao código (reimportar não apaga o vínculo)
    const conta = r.natureza === 'previdencia' ? (choices?.[r.codigo]?.conta || stored.naturezas[r.codigo]?.conta) : r.conta;
    // escolha deste pedido (ou já marcada antes) é do usuário e não é revertida pelas regras automáticas
    const manual = choices?.[r.codigo] || stored.naturezas[r.codigo]?.manual;
    naturezas[r.codigo] = { natureza: r.natureza, ...(conta ? { conta } : {}), ...(manual ? { manual: /** @type {const} */ (true) } : {}) };
  }
  return { record: toRecord(payslip, rubricas), naturezas };
}

// ─── Edição sem reimportar: natureza por código e banco → conta ─────────────────────────────────

/** Naturezas confirmadas por código de rubrica, para a lista editável da página: a descrição mais
 * recente, a natureza, a conta do consignado e, na `compensacao`, o par (provento × desconto de mesmo
 * valor) visto no holerite mais recente que traz o código.
 * @param {PayslipDocument} doc
 * @returns {{codigo: string, descricao: string, natureza: string, conta: string|null,
 *   holerites: number, par: {codigo: string, descricao: string}|null}[]} */
function confirmedNatures(doc) {
  const newestFirst = Object.values(doc.holerites).sort((a, b) => b.competencia.localeCompare(a.competencia)
    || PAYSLIP_TYPES.indexOf(a.tipo) - PAYSLIP_TYPES.indexOf(b.tipo));
  return Object.keys(doc.naturezas).sort().map(codigo => {
    const holder = newestFirst.find(p => p.rubricas.some(r => r.codigo === codigo));
    const rubric = holder?.rubricas.find(r => r.codigo === codigo);
    const choice = doc.naturezas[codigo];
    return {
      codigo, descricao: rubric?.descricao ?? codigo, natureza: choice.natureza, conta: choice.conta ?? null,
      holerites: newestFirst.filter(p => p.rubricas.some(r => r.codigo === codigo)).length,
      par: choice.natureza === 'compensacao' ? pairOf(newestFirst, codigo) : null,
    };
  });
}

/** O outro lado do par de compensação do código, no holerite mais recente em que ele aparece pareado.
 * Primeiro o par do mesmo holerite; depois a parcela anterior do 13º em outro holerite do ano.
 * @param {Payslip[]} newestFirst @param {string} codigo */
function pairOf(newestFirst, codigo) {
  for (const p of newestFirst) {
    const pair = compensationPairs(p.rubricas).find(x => x.vencimento === codigo || x.desconto === codigo);
    if (pair) {
      const other = p.rubricas.find(r => r.codigo === (pair.vencimento === codigo ? pair.desconto : pair.vencimento));
      if (other) return { codigo: other.codigo, descricao: other.descricao };
    }
    const cross = crossCompensationPairs(p, newestFirst).get(codigo);
    if (cross) return { codigo: cross.vencimento.codigo, descricao: cross.vencimento.descricao };
  }
  return null;
}

/** Troca a natureza de um código e a reaplica a TODOS os holerites gravados que o têm. Totais,
 * poupança e raio-x leem a natureza das rubricas, então se recalculam sozinhos. Não chama o LLM.
 * @param {{store?: ReturnType<typeof createPayslipStore>, codigo: string, natureza: string, conta?: string|null,
 *   loans: {id: string}[]}} input */
function updateNature({ store = payslipStore, codigo, natureza, conta = null, loans }) {
  let holerites = 0;
  store.update(doc => {
    const changed = withNature(doc, { codigo, natureza, conta, loans });
    holerites = changed.holerites;
    return changed.doc;
  });
  return { holerites };
}

/** @param {PayslipDocument} doc
 * @param {{codigo: string, natureza: string, conta: string|null, loans: {id: string}[]}} input */
function withNature(doc, { codigo, natureza, conta, loans }) {
  const fail = (/** @type {string} */ message) => new PayslipError('invalid', message, { errors: [message] });
  if (!doc.naturezas[codigo]) throw fail(`rubrica ${codigo}: sem natureza confirmada para trocar`);
  if (!NATURES.includes(natureza)) throw fail(`natureza deve ser uma de ${NATURES.join(', ')}`);
  const stored = doc.naturezas[codigo];
  const keepsLink = natureza === 'consignado' || (natureza === 'previdencia' && stored.natureza === 'previdencia');
  const account = keepsLink ? (conta ?? stored.conta ?? null) : null;
  if (natureza === 'consignado' && !loans.some(l => l.id === account)) {
    throw fail(`rubrica ${codigo}: consignado exige uma conta de dívida elegível`);
  }
  let holerites = 0;
  /** @type {Record<string, Payslip>} */ const next = {};
  for (const [key, p] of Object.entries(doc.holerites)) {
    if (!p.rubricas.some(r => r.codigo === codigo)) { next[key] = p; continue; }
    holerites += 1;
    next[key] = { ...p, rubricas: p.rubricas.map(r => {
      if (r.codigo !== codigo) return r;
      const { conta: _drop, ...rest } = r;
      return { ...rest, natureza, ...(account ? { conta: account } : {}) };
    }) };
  }
  const choice = { natureza, ...(account ? { conta: account } : {}), manual: /** @type {const} */ (true) };
  return { holerites, doc: { ...doc, holerites: next, naturezas: { ...doc.naturezas, [codigo]: choice } } };
}

/** Conta do Actual que recebe o crédito de um banco (3 dígitos); vale por banco, não por "conta do
 * salário", porque o usuário pode trocar de banco ao longo do ano. `conta` vazia remove o mapeamento.
 * @param {{store?: ReturnType<typeof createPayslipStore>, banco: string, conta: string|null}} input */
function setBankAccount({ store = payslipStore, banco, conta }) {
  if (!BANK_RE.test(banco)) {
    throw new PayslipError('invalid', 'banco deve ser só o código (3 dígitos)', { errors: ['banco deve ser só o código (3 dígitos)'] });
  }
  store.update(doc => {
    const { [banco]: _removed, ...others } = doc.bancos;
    return { ...doc, bancos: conta ? { ...others, [banco]: { conta } } : others };
  });
}

module.exports = {
  LEGACY_PENSION_BASE, NATURES, PAYSLIP_TYPES, PayslipError, validatePayslip, checkPayslip, resolveNatures, eligibleLoans, createPayslipStore, payslipStore,
  payrollSavings, payrollSavingsFor, employerPayslipTypes, confirmedNatures, updateNature, setBankAccount, latestSummary, historySummary, payrollLoanInstallments, payslipsOfMonth, payslipsOfYear, latestMonthly, natureTotals, balanceDivergences, balanceDate, previewPayslip, applyPayslip,
};
