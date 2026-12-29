'use strict';
// @ts-check
//
// Contrato de dívida pelo EXTRATO — a fonte de financiamentos e empréstimos
// que não têm Open Finance ou em que a Pluggy não separa o que importa.
// PLAN.md, "Dívidas fora da Pluggy", §4.
//
// O dado é o que o extrato imprime, competência a competência, e nada derivado de
// premissa. O agente transcreve o PDF para JSON; `scripts/divida-extrato.js` valida,
// funde com o que já existe e lança a diferença no razão. Os dois extratos têm
// formas diferentes, e o schema aceita as duas com `null` onde o banco não informa:
//
// - CREDORA (percentual fixo): saldo anterior, juros, correção INPC, IOF, taxa de risco,
//   prestação e saldo após — fecha a conta em cada competência.
// - Banco Exemplo (SAC): "amortização + juros" numa coluna só, seguro, taxa e a parte paga
//   pelo FGTS; saldo devedor só na data do extrato; juros e amortização separados só
//   da próxima prestação. O saldo é corrigido pela TR antes da amortização, então a
//   correção do mês = saldo após + amortização − saldo anterior.
//
// Regras:
// - centavos inteiros e ≥ 0; razão decimal para taxa; datas ISO;
// - encargos só existem com os JUROS conhecidos — soma parcial (seguro sem juros) não é
//   o custo da prestação e não entra em lugar nenhum;
// - saldo do extrato = saldo após a última prestação PAGA;
// - merge por vencimento, campo a campo: extrato novo completa, `null` não apaga.

const path = require('node:path');
const config = require('../config/config.js');
const { createDocumentStore } = require('../lib/document-store.js');
const dates = require('../lib/dates.js');

const SCHEMA_VERSION = 1;
const DEFAULT_FILE = path.join(config.CACHE_DIR, 'contratos-divida.json');
const COST_MIN_INSTALLMENTS = 3;
const COST_WINDOW_DAYS = 365;

const CONTRACT_KEYS = ['instituicao', 'numero', 'amortizacao', 'indexador', 'juros', 'prestacao',
  'prazoRemanescente', 'desconto', 'extratoEm'];
const INSTALLMENT_KEYS = ['vencimento', 'pagamento', 'saldoAnterior', 'juros', 'correcao', 'iof',
  'seguro', 'taxas', 'mora', 'amortizacao', 'amortizacaoJuros', 'fgts', 'prestacao', 'saldoApos'];
const CENTS_KEYS = INSTALLMENT_KEYS.filter(k => k !== 'vencimento' && k !== 'pagamento' && k !== 'prestacao');
const CHARGE_KEYS = ['juros', 'correcao', 'iof', 'seguro', 'taxas', 'mora'];
const AMORTIZATION_SYSTEMS = new Set(['SAC', 'PRICE', 'percentual-fixo']);
const DISCOUNTS = new Set(['folha', 'conta']);
const RATE_PERIODS = new Set(['mensal', 'anual']);

/**
 * @typedef {{vencimento: string, pagamento: string|null, saldoAnterior: number|null,
 *   juros: number|null, correcao: number|null, iof: number|null, seguro: number|null,
 *   taxas: number|null, mora: number|null, amortizacao: number|null,
 *   amortizacaoJuros: number|null, fgts: number|null, prestacao: number, saldoApos: number|null}} Installment
 * @typedef {{instituicao: string, numero: string, amortizacao: string|null, indexador: string|null,
 *   juros: {taxa: number, periodo: 'mensal'|'anual'}|null, prestacao: number|null,
 *   prazoRemanescente: number|null, desconto: 'folha'|'conta', extratoEm: string}} ContractTerms
 * @typedef {{contrato: ContractTerms, prestacoes: Installment[]}} DebtContract
 * @typedef {DebtContract & {anteriores?: DebtContract[]}} DebtAccountRecord
 * @typedef {{schemaVersion: number, contas: Record<string, DebtAccountRecord>}} DebtContractsDocument
 */

/** @param {unknown} v @returns {v is Record<string, any>} */
const isRecord = v => v !== null && typeof v === 'object' && !Array.isArray(v);
/** @param {unknown} v */
const isIso = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && dates.isoDate(dates.parseIso(v)) === v;
/** @param {unknown} v */
const isCents = v => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
/** @param {unknown} v */
const nz = v => (typeof v === 'number' ? v : 0);

/** @param {Record<string, any>} obj @param {string[]} allowed @param {string} where @param {string[]} errors */
function _checkKeys(obj, allowed, where, errors) {
  for (const key of Object.keys(obj)) if (!allowed.includes(key)) errors.push(`${where}: campo desconhecido "${key}"`);
  for (const key of allowed) if (!(key in obj)) errors.push(`${where}: falta o campo "${key}"`);
}

/** @param {any} c @param {string[]} errors */
function _validateTerms(c, errors) {
  if (!isRecord(c)) { errors.push('contrato: precisa ser um objeto'); return; }
  _checkKeys(c, CONTRACT_KEYS, 'contrato', errors);
  if (typeof c.instituicao !== 'string' || !c.instituicao) errors.push('contrato: instituicao vazia');
  if (typeof c.numero !== 'string' || !c.numero) errors.push('contrato: numero vazio');
  if (c.amortizacao !== null && !AMORTIZATION_SYSTEMS.has(c.amortizacao)) errors.push('contrato: amortizacao inválida');
  if (c.indexador !== null && typeof c.indexador !== 'string') errors.push('contrato: indexador inválido');
  if (c.juros !== null && !(isRecord(c.juros) && typeof c.juros.taxa === 'number' && c.juros.taxa >= 0
    && c.juros.taxa < 1 && RATE_PERIODS.has(c.juros.periodo))) {
    errors.push('contrato: juros precisa ser {taxa: razão < 1, periodo: mensal|anual}');
  }
  if (c.prestacao !== null && !isCents(c.prestacao)) errors.push('contrato: prestacao em centavos inteiros');
  if (c.prazoRemanescente !== null && !(Number.isInteger(c.prazoRemanescente) && c.prazoRemanescente >= 0)) {
    errors.push('contrato: prazoRemanescente inteiro');
  }
  if (!DISCOUNTS.has(c.desconto)) errors.push('contrato: desconto precisa ser "folha" ou "conta"');
  if (!isIso(c.extratoEm)) errors.push('contrato: extratoEm precisa ser YYYY-MM-DD');
}

/** @param {any} p @param {string[]} errors */
function _validateInstallment(p, errors) {
  const where = `prestação ${isRecord(p) ? p.vencimento : '?'}`;
  if (!isRecord(p)) { errors.push(`${where}: precisa ser um objeto`); return; }
  _checkKeys(p, INSTALLMENT_KEYS, where, errors);
  if (!isIso(p.vencimento)) errors.push(`${where}: vencimento precisa ser YYYY-MM-DD`);
  if (p.pagamento !== null && !isIso(p.pagamento)) errors.push(`${where}: pagamento precisa ser YYYY-MM-DD ou null`);
  if (!isCents(p.prestacao)) errors.push(`${where}: prestacao em centavos inteiros`);
  for (const key of CENTS_KEYS) {
    if (p[key] !== null && !isCents(p[key])) errors.push(`${where}: ${key} em centavos inteiros ou null`);
  }
  if (errors.length) return;
  _validateArithmetic(/** @type {Installment} */ (p), where, errors);
}

/** Tolerância de 1 centavo por parcela somada: o extrato arredonda cada coluna.
 * @param {Installment} p @param {string} where @param {string[]} errors */
function _validateArithmetic(p, where, errors) {
  if (p.amortizacaoJuros !== null && p.juros !== null && p.amortizacao !== null
    && Math.abs(p.juros + p.amortizacao - p.amortizacaoJuros) > 2) {
    errors.push(`${where}: amortização + juros não fecha com amortizacaoJuros`);
  }
  if (p.saldoAnterior !== null && p.saldoApos !== null && p.juros !== null && p.amortizacao === null) {
    const charges = CHARGE_KEYS.filter(k => p[k] !== null);
    const expected = p.saldoAnterior + charges.reduce((s, k) => s + nz(p[k]), 0) - p.prestacao;
    if (Math.abs(expected - p.saldoApos) > charges.length + 2) {
      errors.push(`${where}: saldo após não fecha (esperado ${expected}, extrato ${p.saldoApos})`);
    }
  }
  if (p.saldoAnterior !== null && p.saldoApos !== null && p.amortizacao !== null
    && Math.abs(p.saldoAnterior + nz(p.correcao) - p.amortizacao - p.saldoApos) > 2) {
    errors.push(`${where}: saldo após não fecha com a amortização`);
  }
}

/** @param {Installment[]} list @param {string[]} errors */
function _validateChain(list, errors) {
  const seen = new Set();
  for (const p of list) {
    if (seen.has(p.vencimento)) errors.push(`prestação ${p.vencimento}: vencimento repetido`);
    seen.add(p.vencimento);
  }
  const sorted = [...list].sort((a, b) => a.vencimento.localeCompare(b.vencimento));
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    if (prev.saldoApos !== null && cur.saldoAnterior !== null && prev.saldoApos !== cur.saldoAnterior) {
      errors.push(`prestação ${cur.vencimento}: saldo anterior difere do saldo após de ${prev.vencimento}`);
    }
  }
}

/**
 * Lista de erros legíveis; vazia = válido.
 * @param {any} doc @returns {string[]}
 */
function validateContract(doc) {
  /** @type {string[]} */
  const errors = [];
  if (!isRecord(doc)) return ['o extrato precisa ser um objeto {contrato, prestacoes}'];
  _checkKeys(doc, ['contrato', 'prestacoes'], 'extrato', errors);
  _validateTerms(doc.contrato, errors);
  if (!Array.isArray(doc.prestacoes)) return [...errors, 'prestacoes precisa ser uma lista'];
  const before = errors.length;
  for (const p of doc.prestacoes) _validateInstallment(p, errors);
  if (errors.length === before) _validateChain(doc.prestacoes, errors);
  return errors;
}

/** Convenção do banco, só para o extrato recebido: prestação = encargo total (amortização + juros,
 * seguro, taxas), antes da dedução do FGTS e sem a mora. Com seguro ou taxas não detalhados
 * (null), o total não é conhecido: exige só prestação ≥ amortização + juros, o que ainda recusa a
 * prestação líquida do FGTS. O store gravado não passa por aqui: regra nova sobre dado antigo
 * apagaria o store na leitura.
 * @param {any} doc @returns {string[]} */
function _validateBankCharge(doc) {
  /** @type {string[]} */
  const errors = [];
  for (const p of doc.prestacoes) {
    if (p.amortizacaoJuros === null || p.prestacao === null) continue;
    const known = p.seguro !== null && p.taxas !== null;
    const total = p.amortizacaoJuros + nz(p.seguro) + nz(p.taxas);
    if (known ? Math.abs(p.prestacao - total) > 2 : p.prestacao < p.amortizacaoJuros - 2) {
      errors.push(`prestação ${p.vencimento}: prestação deve ser o encargo total, antes da dedução do FGTS (amortização + juros + seguro + taxas, sem a mora)`);
    }
  }
  return errors;
}

/** @param {DebtContract} doc */
function latestPaidInstallment(doc) {
  return doc.prestacoes.reduce(/** @param {Installment|null} latest */ (latest, p) =>
    p.pagamento !== null && (!latest || p.vencimento > latest.vencimento) ? p : latest, null);
}

/** @param {Installment} paid @param {Installment[]} open @param {number|null} header */
function principalBalanceIssue(paid, open, header) {
  const missingPrincipal = open.some(p => p.amortizacao === null);
  const principal = open.reduce((total, p) => total + nz(p.amortizacao), 0);
  const tolerance = open.length + 1; // Um centavo por amortização somada e pelo saldo.
  if (header !== null && (missingPrincipal || paid.saldoApos !== header || Math.abs(header - principal) > tolerance)) {
    return { code: 'headerBalance', date: paid.vencimento,
      message: 'não foi possível confirmar o saldo do cabeçalho pelo principal das prestações em aberto' };
  }
  if (header === null && !missingPrincipal && Math.abs(nz(paid.saldoApos) - principal) > tolerance) {
    return { code: 'principalBalance', date: paid.vencimento,
      message: 'o saldo após o pagamento não bate com o principal das prestações em aberto' };
  }
  return null;
}

/** @param {DebtContract} doc @param {string[]} confirmedOpen @param {number|null} header */
function receivedBalanceIssue(doc, confirmedOpen, header) {
  const paid = latestPaidInstallment(doc);
  if (!paid) return null;
  const date = paid.vencimento;
  const open = doc.prestacoes.filter(p => p.pagamento === null);
  const unconfirmed = open.find(p => p.vencimento > date && p.vencimento <= doc.contrato.extratoEm
    && !confirmedOpen.includes(p.vencimento));
  if (unconfirmed) {
    return { code: 'unconfirmedPayment', date: unconfirmed.vencimento,
      message: 'não foi possível confirmar se a prestação foi paga ou está atrasada' };
  }
  if (paid.saldoApos === null) {
    return { code: 'missingBalance', date, message: 'faltou o saldo da dívida após o pagamento desta prestação' };
  }
  if (paid.saldoApos === 0 && (open.length || (doc.contrato.prazoRemanescente ?? 0) > 0)) {
    return { code: 'zeroBalance', date, message: 'o saldo após o pagamento veio zerado, mas ainda há prestações em aberto' };
  }
  // Sem cabeçalho, a soma só confere o saldo com o cronograma completo e sem correção monetária.
  if (header === null && (!open.length || doc.contrato.prazoRemanescente !== open.length
    || doc.contrato.indexador !== null || open.some(p => nz(p.correcao) !== 0))) return null;
  return principalBalanceIssue(paid, open, header);
}

/** Os campos de conferência pertencem ao extrato recebido, não ao contrato gravado.
 * @param {any} doc @param {boolean} [previous] */
function validateReceivedStatement(doc, previous = false) {
  if (!isRecord(doc)) return { errors: validateContract(doc) };
  const { saldoDevedorAtualizado = null, prestacoesEmAberto = [], ...contract } = doc;
  const errors = validateContract(contract);
  if (errors.length) return { errors };
  if (previous) return { errors: _validateBankCharge(contract) };
  if (saldoDevedorAtualizado !== null && !isCents(saldoDevedorAtualizado)) {
    return { errors: ['extrato: saldoDevedorAtualizado em centavos inteiros ou null'] };
  }
  if (!Array.isArray(prestacoesEmAberto) || prestacoesEmAberto.some(date =>
    !contract.prestacoes.some(p => p.vencimento === date && date <= contract.contrato.extratoEm && p.pagamento === null))) {
    return { errors: ['extrato: prestacoesEmAberto deve listar vencimentos até a emissão e sem pagamento'] };
  }
  const issue = receivedBalanceIssue(/** @type {DebtContract} */ (contract), prestacoesEmAberto, saldoDevedorAtualizado);
  return issue ? { errors: [`prestação ${issue.date}: ${issue.message}`], issue } : { errors: _validateBankCharge(contract) };
}

/** @param {any} doc @param {boolean} [previous] */
function validateStatement(doc, previous = false) {
  return validateReceivedStatement(doc, previous).errors;
}

/**
 * Registro da conta: o contrato atual e os encerrados na mesma dívida (renovação),
 * `anteriores` ausente = nenhum. Cada contrato fecha sozinho — a corrente de saldo
 * não cruza a renovação, que troca o saldo inteiro.
 * @param {any} record @returns {string[]}
 */
function validateAccountRecord(record) {
  if (!isRecord(record)) return ['o registro precisa ser um objeto {contrato, prestacoes, anteriores?}'];
  const { anteriores = [], ...current } = record;
  const errors = validateContract(current);
  if (!Array.isArray(anteriores)) return [...errors, 'anteriores precisa ser uma lista'];
  const seen = new Set([current.contrato?.numero]);
  for (const previous of anteriores) {
    const numero = previous?.contrato?.numero ?? '?';
    errors.push(...validateContract(previous).map(e => `anterior ${numero}: ${e}`));
    if (seen.has(numero)) errors.push(`anterior ${numero}: número de contrato repetido`);
    seen.add(numero);
  }
  return errors;
}

/** @template T @param {T} base @param {T} incoming @returns {T} */
function _overlay(base, incoming) {
  /** @type {any} */
  const out = { ...base };
  for (const [key, value] of Object.entries(/** @type {any} */ (incoming))) if (value !== null) out[key] = value;
  return out;
}

/** @param {DebtAccountRecord|null|undefined} existing @param {DebtContract} incoming */
function isOlderStatement(existing, incoming) {
  return !!existing && incoming.contrato.extratoEm < existing.contrato.extratoEm;
}

/** A cobrança que juros e principal precisam fechar mudou: compara amortização + juros
 * quando os dois registros a têm; senão, a prestação.
 * @param {Installment} stored @param {Installment} projected */
function _chargeDiverges(stored, projected) {
  const key = stored.amortizacaoJuros !== null && projected.amortizacaoJuros !== null
    ? 'amortizacaoJuros' : 'prestacao';
  return Math.abs(/** @type {number} */ (stored[key]) - /** @type {number} */ (projected[key])) > 2;
}

/** @param {Installment} stored @param {Installment} projected */
function _contradictsStored(stored, projected) {
  /** @type {string[]} */
  const errors = [];
  _validateArithmetic(_overlay(projected, stored), '', errors);
  return errors.length > 0 || _chargeDiverges(stored, projected);
}

/**
 * Extrato antigo completa só o que está vazio. A linha que nele era projeção (sem pagamento)
 * sai inteira quando contradiz a cobrança, o saldo gravado ou a prestação vizinha; a
 * prestação fica como estava, e a que não existia entra sem valores além da prestação.
 * @param {DebtContract} existing @param {DebtContract} incoming
 * @returns {{prestacoes: Installment[], discarded: string[]}}
 */
function _mergeOlder(existing, incoming) {
  const stored = new Map(existing.prestacoes.map(p => [p.vencimento, p]));
  const projected = new Map(incoming.prestacoes.filter(p => p.pagamento === null)
    .map(p => [p.vencimento, p]));
  const byDue = new Map(stored);
  for (const p of incoming.prestacoes) {
    const kept = stored.get(p.vencimento);
    byDue.set(p.vencimento, kept ? _overlay(p, kept) : p);
  }
  const discarded = new Set();
  /** @param {string} due */
  const discard = due => {
    const p = projected.get(due);
    const kept = stored.get(due);
    if (!p || !CENTS_KEYS.some(k => p[k] !== null && (kept?.[k] ?? null) === null)) return;
    const blank = Object.fromEntries(CENTS_KEYS.map(k => [k, null]));
    byDue.set(due, kept ?? { ...p, ...blank });
    discarded.add(due);
  };
  for (const [due, p] of projected) {
    const kept = stored.get(due);
    if (kept && _contradictsStored(kept, p)) discard(due);
  }
  _discardBrokenChain(byDue, stored, discard);
  return {
    prestacoes: [...byDue.values()].sort((a, b) => a.vencimento.localeCompare(b.vencimento)),
    discarded: [...discarded].sort(),
  };
}

/** Saldo que não encadeia com a vizinha: sai o lado que veio da projeção.
 * @param {Map<string, Installment>} byDue @param {Map<string, Installment>} stored
 * @param {(due: string) => void} discard */
function _discardBrokenChain(byDue, stored, discard) {
  const dues = [...byDue.keys()].sort();
  const row = (/** @type {string} */ due) => /** @type {Installment} */ (byDue.get(due));
  for (let i = 1; i < dues.length; i++) {
    const [prev, cur] = [dues[i - 1], dues[i]];
    const after = row(prev).saldoApos;
    const before = row(cur).saldoAnterior;
    if (after === null || before === null || after === before) continue;
    if ((stored.get(prev)?.saldoApos ?? null) === null) discard(prev);
    if ((stored.get(cur)?.saldoAnterior ?? null) === null) discard(cur);
  }
}

/** Vencimentos cuja projeção o extrato antigo do contrato atual não entrega ao registro.
 * @param {DebtContract} existing @param {DebtContract} incoming */
const discardedProjections = (existing, incoming) => _mergeOlder(existing, incoming).discarded;

/**
 * Extrato novo vence campo a campo, `null` não apaga. Extrato antigo do contrato atual
 * mantém os termos gravados e só completa as prestações, sem a projeção que contradiz o
 * registro. Os contratos encerrados passam intactos. Extrato de OUTRO contrato é recusado.
 * @param {DebtAccountRecord|null|undefined} existing @param {DebtContract} incoming
 * @param {boolean} [preserveStored]
 * @returns {DebtAccountRecord}
 */
function mergeContract(existing, incoming, preserveStored = isOlderStatement(existing, incoming)) {
  if (!existing) return incoming;
  if (existing.contrato.numero !== incoming.contrato.numero) {
    throw new TypeError(`contrato ${incoming.contrato.numero} ≠ registrado ${existing.contrato.numero};`
      + ' contrato encerrado vai com --anterior');
  }
  return {
    contrato: preserveStored ? existing.contrato : _overlay(existing.contrato, incoming.contrato),
    prestacoes: preserveStored ? _mergeOlder(existing, incoming).prestacoes
      : _mergeNewer(existing, incoming),
    ...(existing.anteriores ? { anteriores: existing.anteriores } : {}),
  };
}

/** @param {DebtContract} existing @param {DebtContract} incoming */
function _mergeNewer(existing, incoming) {
  const byDue = new Map(existing.prestacoes.map(p => [p.vencimento, p]));
  for (const p of incoming.prestacoes) {
    byDue.set(p.vencimento, _overlay(byDue.get(p.vencimento) ?? p, p));
  }
  return [...byDue.values()].sort((a, b) => a.vencimento.localeCompare(b.vencimento));
}

/**
 * Extrato de um contrato ENCERRADO da mesma conta sobre o registro: completa o anterior
 * de mesmo número ou entra como novo. Exige o contrato atual registrado — sem ele não
 * há como saber que o extrato é de um contrato que já acabou.
 * @param {DebtAccountRecord|null|undefined} record @param {DebtContract} incoming
 * @returns {DebtAccountRecord}
 */
function mergePrevious(record, incoming) {
  const numero = incoming.contrato.numero;
  if (!record) throw new TypeError(`conta sem contrato atual registrado; registre-o antes do anterior ${numero}`);
  if (record.contrato.numero === numero) {
    throw new TypeError(`${numero} é o contrato atual da conta; extrato dele vai sem --anterior`);
  }
  const anteriores = record.anteriores ?? [];
  const index = anteriores.findIndex(c => c.contrato.numero === numero);
  const next = index === -1
    ? [...anteriores, incoming]
    : anteriores.map((c, i) => (i === index ? mergeContract(c, incoming, false) : c));
  return { ...record, anteriores: next };
}

/** Juros + correção + IOF + seguro + taxas + mora; `null` sem juros conhecidos.
 * @param {Installment} p @returns {number|null} */
function installmentCharges(p) {
  if (p.juros === null) return null;
  return CHARGE_KEYS.reduce((sum, key) => sum + nz(/** @type {any} */ (p)[key]), 0);
}

/** Quanto a prestação abateu do saldo, com sinal (negativo = saldo subiu).
 * @param {Installment} p @returns {number|null} */
function installmentAmortization(p) {
  if (p.amortizacao !== null) return p.amortizacao;
  if (p.saldoAnterior !== null && p.saldoApos !== null) return p.saldoAnterior - p.saldoApos;
  return null;
}

/** Decomposição observada de uma prestação. As taxas são derivadas do
 * extrato (`componente ÷ saldoAnterior`), não taxas contratuais nem CET.
 * @param {Installment} p */
function installmentCostBreakdown(p) {
  const base = typeof p.saldoAnterior === 'number' && p.saldoAnterior > 0
    ? p.saldoAnterior : null;
  const ratio = value => base !== null && typeof value === 'number' ? value / base : null;
  const charges = installmentCharges(p);
  return {
    balanceBefore: p.saldoAnterior,
    balanceAfter: p.saldoApos,
    interest: p.juros,
    correction: p.correcao,
    iof: p.iof,
    insurance: p.seguro,
    fees: p.taxas,
    lateFees: p.mora,
    charges,
    amortization: installmentAmortization(p),
    interestRate: ratio(p.juros),
    correctionRate: ratio(p.correcao),
    costRate: ratio(charges),
  };
}

/** @param {DebtContract} doc @returns {{date: string, balance: number}|null} */
function lastPaidBalance(doc) {
  const paid = doc.prestacoes.filter(p => p.pagamento !== null && p.saldoApos !== null)
    .sort((a, b) => a.vencimento.localeCompare(b.vencimento));
  const last = paid.at(-1);
  return last ? { date: last.vencimento, balance: /** @type {number} */ (last.saldoApos) } : null;
}

/**
 * Prestações da conta: as do contrato atual e as dos anteriores, cada uma com o número
 * do seu contrato. A ordem é a do registro (atual primeiro).
 * @param {DebtAccountRecord} record
 * @returns {Array<{contract: string, current: boolean, installment: Installment}>}
 */
function accountInstallments(record) {
  const tag = (/** @type {DebtContract} */ c, /** @type {boolean} */ current) =>
    c.prestacoes.map(installment => ({ contract: c.contrato.numero, current, installment }));
  return [tag(record, true), ...(record.anteriores ?? []).map(c => tag(c, false))].flat();
}

/**
 * Custo efetivo anual das prestações pagas nos últimos 12 meses, dos contratos atual e
 * anteriores (é o custo de carregar a dívida da conta): média da taxa mensal
 * (encargos ÷ saldo anterior), composta em 12. `null` com menos de três.
 * @param {DebtAccountRecord} doc @param {string} today YYYY-MM-DD @returns {number|null}
 */
function effectiveAnnualCost(doc, today) {
  return annualCostDetails(doc, today)?.annualRate ?? null;
}

/** Memória da mesma amostra usada pelo custo anual, antes do limite da lista HTTP.
 * @param {DebtAccountRecord} doc @param {string} today */
function annualCostDetails(doc, today) {
  const since = dates.addDays(today, -COST_WINDOW_DAYS);
  const samples = accountInstallments(doc).map(x => x.installment)
    .filter(p => p.pagamento !== null && p.vencimento > since && p.vencimento <= today)
    .map(p => ({ date: p.vencimento, charges: installmentCharges(p), base: p.saldoAnterior }))
    .filter(r => r.charges !== null && r.base);
  if (samples.length < COST_MIN_INSTALLMENTS) return null;
  const monthlyRate = samples.reduce((sum, r) => sum
    + /** @type {number} */ (r.charges) / /** @type {number} */ (r.base), 0) / samples.length;
  const datesSorted = samples.map(r => r.date).sort();
  return {
    count: samples.length, firstDate: datesSorted[0], lastDate: datesSorted.at(-1),
    monthlyRate, annualRate: (1 + monthlyRate) ** 12 - 1,
  };
}

/**
 * O lançamento que põe o razão no saldo do extrato. Conta de dívida guarda o saldo
 * NEGATIVO; o extrato, positivo. Um lançamento só, datado no vencimento da última
 * prestação paga — o padrão que o razão já usa (um "Pagamento" por prestação).
 *
 * Recusa quando o razão tem lançamento DEPOIS dessa data: o ajuste no passado
 * mudaria o saldo de hoje por um valor que ninguém conferiu.
 *
 * @param {DebtContract} doc
 * @param {{ledgerAtDate: number, entriesAfter: number}} ledger razão até a data (inclusive)
 * @returns {{action: 'post'|'none'|'blocked'|'no-target', date: string|null, amount: number,
 *   target: number|null, notes: string|null}}
 */
function planLedgerAdjustment(doc, { ledgerAtDate, entriesAfter }) {
  const paid = lastPaidBalance(doc);
  if (!paid) return { action: 'no-target', date: null, amount: 0, target: null, notes: null };
  const target = -paid.balance;
  const amount = target - ledgerAtDate;
  if (entriesAfter > 0) return { action: 'blocked', date: paid.date, amount, target, notes: null };
  if (amount === 0) return { action: 'none', date: paid.date, amount, target, notes: null };
  const [y, m, d] = doc.contrato.extratoEm.split('-');
  const notes = `Saldo do extrato de ${d}/${m}/${y} (prestação de ${paid.date.slice(5, 7)}/${paid.date.slice(0, 4)})`;
  return { action: 'post', date: paid.date, amount, target, notes };
}

/** @returns {DebtContractsDocument} */
function emptyDocument() { return { schemaVersion: SCHEMA_VERSION, contas: {} }; }

/** @param {any} doc @returns {doc is DebtContractsDocument} */
function _isDocument(doc) {
  return isRecord(doc) && doc.schemaVersion === SCHEMA_VERSION && isRecord(doc.contas)
    && Object.entries(doc.contas).every(([id, c]) => id !== '' && validateAccountRecord(c).length === 0);
}

/** @param {{filePath?: string, db?: import('better-sqlite3').Database,
 *   onWarning?: (message: string) => void}} [options] `filePath` é o JSON legado */
function createDebtContractsStore({ filePath = DEFAULT_FILE, db, onWarning } = {}) {
  const documents = createDocumentStore({
    nome: 'contratos-divida', versao: SCHEMA_VERSION, padrao: emptyDocument, arquivoLegado: filePath,
    db, onWarning,
    migrar: doc => {
      if (!_isDocument(doc)) throw new TypeError('documento inválido');
      return doc;
    },
  });

  /** @returns {DebtContractsDocument} */
  function read() { return documents.ler(); }

  /** @param {string} accountId @param {DebtContract} incoming
   * @param {(record: DebtAccountRecord|undefined, incoming: DebtContract) => DebtAccountRecord} merge
   * @param {boolean} [previous]
   * @returns {DebtAccountRecord} */
  function save(accountId, incoming, merge, previous = false) {
    const errors = validateStatement(incoming, previous);
    if (errors.length) throw new TypeError(`extrato inválido:\n  ${errors.join('\n  ')}`);
    const next = documents.atualizar(/** @param {DebtContractsDocument} doc */ doc => {
      const merged = merge(doc.contas[accountId], { contrato: incoming.contrato, prestacoes: incoming.prestacoes });
      const mergedErrors = validateAccountRecord(merged);
      if (mergedErrors.length) throw new TypeError(`extrato não fecha com o anterior:\n  ${mergedErrors.join('\n  ')}`);
      return { schemaVersion: SCHEMA_VERSION, contas: { ...doc.contas, [accountId]: merged } };
    });
    return next.contas[accountId];
  }

  /** Funde o extrato ao contrato ATUAL da conta e grava.
   * @param {string} accountId @param {DebtContract} incoming */
  const upsert = (accountId, incoming) => save(accountId, incoming, mergeContract);

  /** Funde o extrato de um contrato ENCERRADO da conta e grava.
   * @param {string} accountId @param {DebtContract} incoming */
  const upsertPrevious = (accountId, incoming) => save(accountId, incoming, mergePrevious, true);

  return { filePath, read, upsert, upsertPrevious, importarLegado: documents.importarLegado };
}

const debtContractsStore = createDebtContractsStore();

module.exports = {
  validateContract, validateStatement, validateReceivedStatement, validateAccountRecord, isOlderStatement, mergeContract, mergePrevious,
  discardedProjections,
  accountInstallments, installmentCharges, installmentAmortization, installmentCostBreakdown, latestPaidInstallment,
  lastPaidBalance, effectiveAnnualCost, annualCostDetails, planLedgerAdjustment, createDebtContractsStore, debtContractsStore,
};
