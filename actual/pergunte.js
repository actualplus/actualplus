'use strict';
// @ts-check
// Consulta fechada: nenhum texto do modelo vira SQL, código ou mutação.
const { accountCurrency } = require('../lib/format-shared.js');
const { foldKeepSpaces } = require('../lib/text.js');
const { isTransferGroup } = require('../lib/utils.js');
const { extractTagsFromText, tagKey } = require('./tags.js');

function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function monthsBetween(from, to) {
  const index = value => Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7)) - 1;
  return index(to) - index(from);
}

/** Mesmo dia um ano depois (29/02 vira 01/03): o período de 12 meses termina na véspera. @param {string} from */
function yearAfter(from) {
  return new Date(Date.UTC(Number(from.slice(0, 4)) + 1, Number(from.slice(5, 7)) - 1, Number(from.slice(8)))).toISOString().slice(0, 10);
}

const QUERY_KINDS = ['expenses', 'transactions', 'compare'];
const STATE_KINDS = ['recurring', 'allowance'];
const QUERY_KEYS = ['kind', 'from', 'to', 'categoryId', 'categoryIds', 'payeeIds', 'accountIds', 'minAmount', 'maxAmount', 'text', 'flow', 'groupBy'];
const TAG_KEYS = ['tags', 'tagMatch', 'hasTags'];
const LIST_KEYS = ['sort', 'order', 'limit'];
const MAX_IDS = 20;
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 100;
const MAX_TEXT = 100;
const MAX_LIMIT = 50;
const MAX_OPTIONS = 4;
const MAX_CLARIFY_TEXT = 200;
const MAX_OPTION_LABEL = 60;
const MAX_OPTION_QUESTION = 300;

function fail(code, detail) {
  const error = new Error(code);
  /** @type {any} */ (error).detail = detail;
  return error;
}

function plainText(value, max, code, field) {
  if (typeof value !== 'string') throw fail(code, `${field} deve ser texto`);
  const text = value.replace(/\p{Cc}/gu, ' ').trim();
  if (!text || text.length > max) throw fail(code, `${field} deve ter de 1 a ${max} caracteres`);
  return text;
}

/** Lista de IDs exatos do catálogo do servidor; qualquer ID fora dele recusa o plano. */
function idList(value, catalog, code, field) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_IDS) throw fail(code, `${field} deve ser lista de até ${MAX_IDS} IDs`);
  const known = new Set((catalog || []).map(item => item.id));
  for (const id of value) if (typeof id !== 'string' || !known.has(id)) throw fail(code, `${field}: ID fora do catálogo`);
  return [...new Set(value)];
}

function centsFilter(value, field) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e9) throw fail('invalid_filter', `${field} deve ser número em reais, não negativo`);
  return Math.round(value * 100);
}

function normalizeCatalogs(catalogs) {
  if (Array.isArray(catalogs)) return { categories: catalogs, payees: [], accounts: [] };
  return { categories: catalogs?.categories || [], payees: catalogs?.payees || [], accounts: catalogs?.accounts || [] };
}

function validateRange(raw, kind, today) {
  if (!validDate(raw.from) || !validDate(raw.to) || raw.from > raw.to || raw.to > today
      || raw.to >= yearAfter(raw.from) || monthsBetween(raw.from, today) > 24) throw fail('invalid_range', 'período deve ser válido, até hoje, com no máximo 12 meses e início nos últimos 24');
  if (kind === 'compare' && (raw.from.slice(8) !== '01' || raw.from.slice(0, 7) !== raw.to.slice(0, 7))) throw fail('invalid_range', 'compare exige um único mês a partir do dia 01');
}

function validateFilters(raw, catalogs) {
  if (raw.categoryId !== undefined && raw.categoryId !== null && raw.categoryIds !== undefined) throw fail('invalid_plan', 'use categoryIds, não categoryId junto');
  const legacy = raw.categoryId === undefined || raw.categoryId === null ? undefined : [raw.categoryId];
  if (legacy && typeof legacy[0] !== 'string') throw fail('invalid_category', 'categoryId deve ser um ID do catálogo');
  const minAmount = centsFilter(raw.minAmount, 'minAmount');
  const maxAmount = centsFilter(raw.maxAmount, 'maxAmount');
  if (minAmount !== null && maxAmount !== null && minAmount > maxAmount) throw fail('invalid_filter', 'minAmount maior que maxAmount');
  const flow = raw.flow ?? 'despesa';
  if (!['despesa', 'receita', 'ambos'].includes(flow)) throw fail('invalid_filter', 'flow deve ser despesa, receita ou ambos');
  return {
    categoryIds: idList(legacy ?? raw.categoryIds, catalogs.categories, 'invalid_category', 'categoryIds'),
    payeeIds: idList(raw.payeeIds, catalogs.payees, 'invalid_filter', 'payeeIds'),
    accountIds: idList(raw.accountIds, catalogs.accounts, 'invalid_filter', 'accountIds'),
    minAmount, maxAmount, flow,
    text: raw.text === undefined || raw.text === null ? null : plainText(raw.text, MAX_TEXT, 'invalid_filter', 'text'),
    ...validateTagFilters(raw),
  };
}

/** Tags exatas do filtro (sem `#`, em minúsculas), o modo e a presença de tag; combinações contraditórias são recusadas. */
function validateTagFilters(raw) {
  if (raw.hasTags !== undefined && raw.hasTags !== null && typeof raw.hasTags !== 'boolean') throw fail('invalid_filter', 'hasTags deve ser booleano');
  const input = raw.tags === undefined || raw.tags === null ? [] : raw.tags;
  if (!Array.isArray(input) || input.length > MAX_TAGS) throw fail('invalid_filter', `tags deve ser lista de até ${MAX_TAGS} tags`);
  const tags = [];
  for (const value of input) {
    if (typeof value !== 'string') throw fail('invalid_filter', 'cada tag deve ser texto');
    const name = value.replace(/^#+/, '').trim();
    if (!name || name.length > MAX_TAG_LENGTH || /[#\s]/.test(name)) throw fail('invalid_filter', 'tag deve ter de 1 a 100 caracteres, sem # nem espaço');
    const key = tagKey(name);
    if (!tags.includes(key)) tags.push(key);
  }
  const tagMatch = raw.tagMatch === undefined || raw.tagMatch === null ? null : raw.tagMatch;
  if (tagMatch !== null && !['any', 'all', 'none'].includes(tagMatch)) throw fail('invalid_filter', 'tagMatch deve ser any, all ou none');
  if (tagMatch !== null && !tags.length) throw fail('invalid_filter', 'tagMatch exige tags');
  const hasTags = raw.hasTags === undefined || raw.hasTags === null ? null : raw.hasTags;
  if (hasTags === false && tags.length && (tagMatch ?? 'any') !== 'none') throw fail('invalid_filter', 'hasTags=false com tags exige tagMatch=none');
  return { tags, tagMatch: tags.length ? tagMatch ?? 'any' : null, hasTags };
}

function validateListing(raw) {
  const sort = raw.sort ?? 'date';
  const order = raw.order ?? 'desc';
  const limit = raw.limit ?? 20;
  if (!['amount', 'date'].includes(sort) || !['asc', 'desc'].includes(order)) throw fail('invalid_filter', 'sort deve ser amount|date e order asc|desc');
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw fail('invalid_filter', `limit deve ser inteiro de 1 a ${MAX_LIMIT}`);
  return { sort, order, limit };
}

function validateGrouping(raw, kind) {
  const allowed = kind === 'compare' ? ['category', 'payee', 'account'] : ['category', 'payee', 'month', 'account', 'tag'];
  const groupBy = raw.groupBy ?? (kind === 'compare' ? 'category' : 'month');
  if (!allowed.includes(groupBy)) throw fail('invalid_filter', `groupBy deve ser ${allowed.join('|')}`);
  return groupBy;
}

function validateQuery(raw, catalogs, today) {
  const isList = raw.kind === 'transactions';
  // `comparar_periodos` mantém o contrato antigo: filtro de tag só em lançamentos e agregação.
  const tagKeys = raw.kind === 'compare' ? [] : TAG_KEYS;
  const allowed = isList ? [...QUERY_KEYS.filter(key => key !== 'groupBy'), ...LIST_KEYS, ...tagKeys, 'semFavorecido']
    : [...QUERY_KEYS, ...tagKeys];
  if (Object.keys(raw).some(key => raw[key] !== undefined && !allowed.includes(key))) throw fail('invalid_plan', 'campo não permitido para este tipo de consulta');
  if (raw.semFavorecido !== undefined && raw.semFavorecido !== null && typeof raw.semFavorecido !== 'boolean') {
    throw fail('invalid_filter', 'semFavorecido deve ser booleano');
  }
  validateRange(raw, raw.kind, today);
  const plan = { kind: raw.kind, from: raw.from, to: raw.to, ...validateFilters(raw, catalogs),
    ...(raw.semFavorecido === true ? { semFavorecido: true } : {}) };
  return isList ? { ...plan, ...validateListing(raw) } : { ...plan, groupBy: validateGrouping(raw, raw.kind) };
}

function validateOptions(options) {
  if (!Array.isArray(options) || !options.length || options.length > MAX_OPTIONS) throw fail('invalid_plan', `clarify exige de 1 a ${MAX_OPTIONS} opções`);
  return options.map(option => {
    if (!option || typeof option !== 'object' || Array.isArray(option)
        || Object.keys(option).some(key => !['label', 'question'].includes(key))) throw fail('invalid_plan', 'opção deve ter apenas label e question');
    return { label: plainText(option.label, MAX_OPTION_LABEL, 'invalid_plan', 'label'),
      question: plainText(option.question, MAX_OPTION_QUESTION, 'invalid_plan', 'question') };
  });
}

function validateStateOrText(raw, today) {
  const monthStart = today.slice(0, 7) + '-01';
  if (raw.kind === 'clarify') {
    if (Object.keys(raw).some(key => !['kind', 'question', 'options'].includes(key))) throw fail('invalid_plan', 'clarify aceita apenas question e options');
    return { kind: 'clarify', question: plainText(raw.question, MAX_CLARIFY_TEXT, 'invalid_plan', 'question'), options: validateOptions(raw.options) };
  }
  const extra = raw.kind === 'unsupported' ? ['suggestion'] : [];
  if (Object.keys(raw).some(key => !['kind', 'from', 'to', 'categoryId', ...extra].includes(key))) throw fail('invalid_plan', 'campo não permitido');
  if ((raw.categoryId ?? null) !== null || (raw.from !== undefined && raw.from !== monthStart)
      || (raw.to !== undefined && raw.to !== today)) throw fail('invalid_plan', `${raw.kind} usa from=${monthStart}, to=${today} e sem filtros`);
  const plan = { kind: raw.kind, from: monthStart, to: today };
  if (raw.kind === 'unsupported' && raw.suggestion !== undefined && raw.suggestion !== null) {
    return { ...plan, suggestion: plainText(raw.suggestion, MAX_CLARIFY_TEXT, 'invalid_plan', 'suggestion') };
  }
  return plan;
}

/**
 * Valida o plano do modelo contra os catálogos do servidor; erros trazem `detail` para a nova tentativa.
 * @param {any} raw @param {any} catalogs @param {string} today @returns {any}
 */
function validatePlan(raw, catalogs, today) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail('invalid_plan', 'o plano deve ser um objeto JSON');
  const known = normalizeCatalogs(catalogs);
  if (QUERY_KINDS.includes(raw.kind)) return validateQuery(raw, known, today);
  if ([...STATE_KINDS, 'unsupported', 'clarify'].includes(raw.kind)) return validateStateOrText(raw, today);
  throw fail('invalid_plan', 'kind deve ser expenses|transactions|compare|recurring|allowance|clarify|unsupported');
}

function monthList(from, to) {
  const months = [];
  let month = from.slice(0, 7);
  while (month <= to.slice(0, 7)) {
    months.push(month);
    const d = new Date(`${month}-01T12:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + 1);
    month = d.toISOString().slice(0, 7);
  }
  return months;
}

const MAX_GROUPS = 20;
const NOTES_LIMIT = 200;
const SUMMARY_ROWS = 5;
const LABEL_LIMIT = 80;

const fold = value => foldKeepSpaces(value || '');
/** Valor líquido da linha no fluxo escolhido: despesa positiva, receita positiva, ambos com o sinal original. */
const valueOf = (row, flow) => (flow === 'despesa' ? -row.amount : row.amount);

/** Tags da linha como o parser nativo lê a nota (nunca do pai: a linha dividida é a que entra na soma). */
const tagsOf = row => (Array.isArray(row.tags) ? row.tags : extractTagsFromText(row.notes));
/** Chaves únicas da linha: a mesma tag escrita em caixas diferentes conta uma vez por lançamento. */
function rowTagKeys(row) {
  const keys = [];
  for (const tag of tagsOf(row)) {
    const key = tagKey(tag);
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

function matchesFilters(row, plan) {
  const categoryIds = plan.categoryIds ?? (plan.categoryId ? [plan.categoryId] : []);
  // Valor desconhecido não é descartado pelo filtro de valor: pode ser que casasse.
  const magnitude = Number.isSafeInteger(row.amount) ? Math.abs(row.amount) : NaN;
  if (categoryIds.length && !categoryIds.includes(row.categoryId)) return false;
  // Sem favorecido: payeeId nulo e sem contraparte de transferência vinculada (que tem favorecido de transferência).
  if (plan.semFavorecido && (row.payeeId || row.transferAccount || row.transferId)) return false;
  if (plan.payeeIds?.length && !plan.payeeIds.includes(row.payeeId)) return false;
  if (plan.accountIds?.length && !plan.accountIds.includes(row.accountId)) return false;
  if (plan.minAmount != null && magnitude < plan.minAmount) return false;
  if (plan.maxAmount != null && magnitude > plan.maxAmount) return false;
  if (plan.text && !fold(`${row.notes || ''} ${row.payeeName || ''}`).includes(fold(plan.text))) return false;
  const keys = rowTagKeys(row);
  if (plan.hasTags === true && !keys.length) return false;
  if (plan.hasTags === false && keys.length) return false;
  if (plan.tags?.length) {
    const hits = plan.tags.filter(tag => keys.includes(tag)).length;
    if (plan.tagMatch === 'any' && !hits) return false;
    if (plan.tagMatch === 'all' && hits !== plan.tags.length) return false;
    if (plan.tagMatch === 'none' && hits) return false;
  }
  return true;
}

/** Movimento sem contraparte do grupo de transferência numa conta encerrada pedida em `accountIds`. */
function closedTransferOfRequestedAccount(row, plan) {
  return row.flowKind === 'fora' && row.accountClosed === true && !row.offBudget
    && Boolean(row.groupName) && isTransferGroup(row.groupName)
    && Boolean(plan?.accountIds?.includes(row.accountId));
}

/** Motivos pelos quais uma linha fica fora do perímetro padrão (`incluir` do MCP tira cada um da lista). */
function exclusionReasons(row, plan) {
  const reasons = [];
  const transfer = (row.transferAccount && row.flowKind !== 'despesa')
    || ['transferencia', 'interna'].includes(row.flowKind)
    || closedTransferOfRequestedAccount(row, plan);
  if (transfer) reasons.push('transferencias');
  if (row.offBudget) reasons.push('fora-do-orcamento');
  if (currencyOf(row) !== 'BRL') reasons.push('usd');
  // Saldo inicial não é receita, despesa nem transferência: `incluir` não o traz de volta.
  if (row.flowKind === 'abertura'
    || (!reasons.length && !['despesa', 'receita'].includes(row.flowKind))) reasons.push('outro');
  return reasons;
}

const currencyOf = row => row.currency || accountCurrency(row.accountName);
/** Fluxo da linha: o da classificação; transferência e conta fora do perímetro seguem o sinal do banco. */
const kindOf = row => (['despesa', 'receita'].includes(row.flowKind) ? row.flowKind : row.amount < 0 ? 'despesa' : 'receita');

/**
 * Linhas do período, perímetro, fluxo e filtros. `missing` são as que casam mas não têm valor:
 * só o MCP (o plano traz `include`) as declara; sem fluxo classificado, a direção é desconhecida
 * e a linha conta em qualquer fluxo pedido.
 * @returns {{selected: any[], missing: any[]}}
 */
function eligibleTransactions(transactions, plan) {
  const flow = plan.flow || 'despesa';
  const kinds = flow === 'ambos' ? ['despesa', 'receita'] : [flow];
  const include = new Set(plan.include || []);
  const matching = transactions.filter(row => row.date >= plan.from && row.date <= plan.to
    && exclusionReasons(row, plan).every(reason => include.has(reason))
    && matchesFilters(row, plan));
  const missing = Array.isArray(plan.include) ? matching.filter(row => !Number.isSafeInteger(row.amount)
    && (!['despesa', 'receita'].includes(row.flowKind) || kinds.includes(row.flowKind))) : [];
  return { selected: matching.filter(row => Number.isSafeInteger(row.amount) && kinds.includes(kindOf(row))), missing };
}

/** Marca de total incompleto; sem valor ausente, nada muda na saída. @param {number} count */
const partialMark = count => (count ? { partial: true, missingAmount: count } : {});

/** Soma do que tem valor; só com valores ausentes é desconhecida (null), nunca 0. */
const sumOf = (known, missing, flow) => (!known.length && missing.length ? null
  : known.reduce((sum, row) => sum + valueOf(row, flow), 0));

/** Maior primeiro, desconhecido por último. */
const descending = (a, b) => (b ?? -Number.MAX_VALUE) - (a ?? -Number.MAX_VALUE);

/**
 * O que casa com os filtros (período, conta, favorecido, texto, valor; qualquer fluxo) mas ficou fora
 * por transferência, conta fora do orçamento ou USD que `incluir` não liberou. Agrupa pelo primeiro
 * motivo não liberado e por moeda (nunca soma BRL com USD); `total` é a soma com o sinal do banco.
 * @returns {{count: number, groups: {reason: string, currency: string, count: number, total: number}[]}}
 */
function excludedMatches(transactions, plan) {
  const include = new Set(plan.include || []);
  const groups = new Map();
  for (const row of transactions) {
    if (row.date < plan.from || row.date > plan.to || !Number.isSafeInteger(row.amount) || !matchesFilters(row, plan)) continue;
    const pending = exclusionReasons(row, plan).filter(reason => !include.has(reason));
    if (!pending.length || pending.includes('outro')) continue;
    const key = `${pending[0]}|${currencyOf(row)}`;
    const entry = groups.get(key) || { reason: pending[0], currency: currencyOf(row), count: 0, total: 0 };
    entry.count++;
    entry.total += row.amount;
    groups.set(key, entry);
  }
  const list = [...groups.values()];
  return { count: list.reduce((sum, item) => sum + item.count, 0), groups: list };
}

const GROUPERS = {
  category: row => [row.categoryId || '', row.categoryName || ''],
  payee: row => [row.payeeId || '', row.payeeName || ''],
  account: row => [row.accountId || row.accountName || '', row.accountName || ''],
};

function groupRows(selected, missing, plan, groupBy) {
  const groups = new Map();
  const labels = groupBy === 'tag' ? tagLabels([...selected, ...missing]) : null;
  const add = (row, side) => {
    const pairs = groupBy === 'tag' ? tagPairs(row, labels) : [GROUPERS[groupBy](row)];
    for (const [key, label] of pairs) {
      const entry = groups.get(key) || { label, known: [], missing: [] };
      entry[side].push(row);
      groups.set(key, entry);
    }
  };
  for (const row of selected) add(row, 'known');
  for (const row of missing) add(row, 'missing');
  return [...groups.values()].map(entry => ({ label: entry.label, amount: sumOf(entry.known, entry.missing, plan.flow || 'despesa'),
    ...partialMark(entry.missing.length) }))
    .sort((a, b) => descending(a.amount, b.amount) || a.label.localeCompare(b.label));
}

/** Rótulo canônico de cada tag no conjunto: a primeira grafia observada (a caixa não cria grupo novo). */
function tagLabels(rows) {
  const labels = new Map();
  for (const row of rows) for (const tag of tagsOf(row)) {
    const key = tagKey(tag);
    if (key && !labels.has(key)) labels.set(key, tag);
  }
  return labels;
}

/** Grupos de uma linha: uma por tag única; sem tag, o grupo explícito `(sem tag)`. */
function tagPairs(row, labels) {
  const keys = rowTagKeys(row);
  return keys.length ? keys.map(key => [key, labels.get(key) ?? key]) : [['', '(sem tag)']];
}

/** Moedas presentes, BRL primeiro; sem USD incluído é só BRL e a saída não muda. */
function currenciesOf(selected) {
  return ['BRL', ...[...new Set(selected.map(currencyOf))].filter(code => code !== 'BRL').sort()];
}

const inCurrency = (rows, code) => rows.filter(row => currencyOf(row) === code);

/** Soma por moeda (nunca BRL com USD): o total e a contagem de topo são só em reais. */
function byCurrency(selected, missing, flow) {
  return currenciesOf([...selected, ...missing]).map(currency => {
    const part = inCurrency(selected, currency);
    const unknown = inCurrency(missing, currency);
    return { currency, total: sumOf(part, unknown, flow), count: part.length, ...partialMark(unknown.length) };
  });
}

/** @param {{selected: any[], missing: any[]}} rows */
function summaryRows({ selected, missing }, plan, groupBy, maxGroups, tag) {
  const flow = plan.flow || 'despesa';
  const withCurrency = rows => (tag ? rows.map(row => ({ ...row, currency: tag })) : rows);
  if (groupBy !== 'month') return withCurrency(groupRows(selected, missing, plan, groupBy).slice(0, maxGroups));
  const present = month => [...selected, ...missing].some(row => row.date.startsWith(month));
  const months = tag && tag !== 'BRL' ? monthList(plan.from, plan.to).filter(present) : monthList(plan.from, plan.to);
  return withCurrency(months.map(month => {
    const unknown = missing.filter(row => row.date.startsWith(month));
    return { label: month, amount: sumOf(selected.filter(row => row.date.startsWith(month)), unknown, flow), ...partialMark(unknown.length) };
  }));
}

/** `maxGroups` limita os grupos devolvidos (o Pergunte usa 20; o MCP passa `Infinity` e pagina). */
function summarizeSpending(transactions, plan, { maxGroups = MAX_GROUPS } = {}) {
  const { selected, missing } = eligibleTransactions(transactions, plan);
  const flow = plan.flow || 'despesa';
  const groupBy = plan.groupBy || 'month';
  const brl = inCurrency(selected, 'BRL');
  const currencies = currenciesOf([...selected, ...missing]);
  const multi = currencies.length > 1;
  const rows = currencies.flatMap(code => summaryRows({ selected: inCurrency(selected, code), missing: inCurrency(missing, code) },
    plan, groupBy, maxGroups, multi ? code : null));
  return { rows, total: sumOf(brl, inCurrency(missing, 'BRL'), flow), count: brl.length, groupBy,
    ...(groupBy === 'tag' ? { overlappingGroups: [...selected, ...missing].some(row => rowTagKeys(row).length > 1) } : {}),
    ...(multi ? { byCurrency: byCurrency(selected, missing, flow) } : {}), ...partialMark(missing.length) };
}

/** Origem do lançamento pelo que o banco do Actual guarda: importado, agendado ou manual. */
function originOf(row) {
  return row.importedId ? 'importacao' : row.scheduleId ? 'agendamento' : 'manual';
}

/** Linha da listagem; `detailed` (MCP) acrescenta identificadores, origem e conciliação. */
function listedRow(row, detailed, tagCurrency = false) {
  const payeeId = row.payeeId ?? null;
  // No MCP, payeeId nulo é favorecido ausente: nunca cair no texto da nota/descrição.
  const payeeMissing = detailed && payeeId === null;
  const base = { date: row.date, payee: payeeMissing ? null : row.payeeName || row.description || '', category: row.categoryName || '',
    account: row.accountName || '', amount: row.amount, notes: String(row.notes || '').slice(0, NOTES_LIMIT), tags: tagsOf(row) };
  if (!detailed) return base;
  return { id: row.id ?? null, ...base, payeeId, ...(payeeMissing ? { payeeMissing: true } : {}),
    accountId: row.accountId ?? null, categoryId: row.categoryId ?? null,
    origin: originOf(row), cleared: row.cleared === undefined || row.cleared === null ? null : !!row.cleared,
    reconciled: row.reconciled === undefined || row.reconciled === null ? null : !!row.reconciled,
    ...(tagCurrency ? { currency: currencyOf(row) } : {}),
    ...(row.transferAccount ? { transferAccount: row.transferAccount, transferAccountId: row.transferAccountId ?? null } : {}) };
}

function listTransactions(transactions, plan, { detailed = false } = {}) {
  const { selected, missing } = eligibleTransactions(transactions, plan);
  const dir = plan.order === 'asc' ? 1 : -1;
  const key = plan.sort === 'amount' ? row => Math.abs(row.amount) : row => row.date;
  const order = code => (code === 'BRL' ? '' : code);
  const sorted = [...selected].sort((a, b) => order(currencyOf(a)).localeCompare(order(currencyOf(b)))
    || (key(a) > key(b) ? dir : key(a) < key(b) ? -dir : b.date.localeCompare(a.date)));
  const mixed = currenciesOf([...selected, ...missing]).length > 1;
  const multi = mixed || (plan.include || []).includes('usd');
  const rows = sorted.slice(0, plan.limit ?? 20).map(row => listedRow(row, detailed, detailed && multi));
  const flow = plan.flow || 'despesa';
  const brl = selected.filter(row => currencyOf(row) === 'BRL');
  return { rows, total: sumOf(brl, inCurrency(missing, 'BRL'), flow), count: brl.length, shown: rows.length,
    listed: selected.length, ...(mixed ? { byCurrency: byCurrency(selected, missing, flow) } : {}), ...partialMark(missing.length) };
}

function previousRange(plan) {
  const d = new Date(`${plan.from.slice(0, 7)}-01T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  const from = d.toISOString().slice(0, 10);
  const end = new Date(d);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const currentEnd = new Date(`${plan.from.slice(0, 7)}-01T12:00:00Z`);
  currentEnd.setUTCMonth(currentEnd.getUTCMonth() + 1, 0);
  const day = plan.to.slice(8) === currentEnd.toISOString().slice(8, 10)
    ? end.getUTCDate() : Math.min(Number(plan.to.slice(8)), end.getUTCDate());
  return { from, to: from.slice(0, 8) + String(day).padStart(2, '0') };
}

const SIDES = ['current', 'previous'];
const emptySides = () => ({ current: { known: 0, missing: 0, sum: 0 }, previous: { known: 0, missing: 0, sum: 0 } });

/** Os dois lados de uma linha comparada; lado só com valores ausentes é null, e a diferença também. */
function comparedValues(sides) {
  const [current, previous] = SIDES.map(side => (!sides[side].known && sides[side].missing ? null : sides[side].sum));
  return { current, previous };
}

const missingIn = sides => sides.current.missing + sides.previous.missing;

/** Totais por moeda de `comparar_periodos`, somando os contadores dos grupos. */
function comparedByCurrency(entries, codes) {
  return codes.map(currency => {
    const total = emptySides();
    for (const entry of entries.filter(item => item.currency === currency)) {
      for (const side of SIDES) for (const key of ['known', 'missing', 'sum']) total[side][key] += entry.sides[side][key];
    }
    return { currency, ...comparedValues(total), ...partialMark(missingIn(total)) };
  });
}

function compareSpending(transactions, plan) {
  const previous = previousRange(plan);
  const flow = plan.flow || 'despesa';
  const groupBy = plan.groupBy || 'category';
  const sums = new Map();
  const seen = [];
  const entryOf = row => {
    seen.push(row);
    const [key, label] = GROUPERS[groupBy](row);
    const currency = currencyOf(row);
    const entry = sums.get(`${currency}|${key}`) || { currency, label, sides: emptySides() };
    sums.set(`${currency}|${key}`, entry);
    return entry;
  };
  for (const [range, side] of [[plan, 'current'], [{ ...plan, ...previous }, 'previous']]) {
    const { selected, missing } = eligibleTransactions(transactions, range);
    for (const row of selected) {
      const part = entryOf(row).sides[side];
      part.known++;
      part.sum += valueOf(row, flow);
    }
    for (const row of missing) entryOf(row).sides[side].missing++;
  }
  const codes = currenciesOf(seen);
  const multi = codes.length > 1;
  const entries = [...sums.values()];
  const rows = entries.map(({ currency, label, sides }) => {
    const { current, previous: before } = comparedValues(sides);
    return { label, current, previous: before, amount: current === null || before === null ? null : current - before,
      ...(multi ? { currency } : {}), ...partialMark(missingIn(sides)) };
  });
  rows.sort((a, b) => Number(a.currency === 'USD') - Number(b.currency === 'USD') || descending(a.amount, b.amount));
  return { rows, previousFrom: previous.from, previousTo: previous.to, groupBy,
    ...(multi ? { byCurrency: comparedByCurrency(entries, codes) } : {}),
    ...partialMark(entries.reduce((sum, entry) => sum + missingIn(entry.sides), 0)) };
}

/** Resumo curto do resultado já calculado: vai ao modelo como contexto do próximo turno. */
function summarizeResult(kind, result) {
  const label = row => String(kind === 'transactions' ? `${row.date} ${row.payee || ''}`.trim() : row.label || '').slice(0, LABEL_LIMIT);
  const rows = (result.rows || []).slice(0, SUMMARY_ROWS).map(row => ({ label: label(row), amount: row.amount }));
  const total = Number.isSafeInteger(result.total) ? result.total
    : kind === 'compare' ? (result.rows || []).reduce((sum, row) => sum + row.amount, 0) : null;
  const count = Number.isSafeInteger(result.count) ? result.count : (result.rows ? result.rows.length : null);
  return { total, count, rows };
}

module.exports = { validatePlan, validateRange, monthList, previousRange, excludedMatches, eligibleTransactions,
  summarizeSpending, compareSpending, listTransactions, summarizeResult };
