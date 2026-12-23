'use strict';
// @ts-check
// Relatório da página de Tags. Reaproveita o motor do Pergunte (perímetro,
// filtros e agregação por tag) em vez de recalcular totais: o catálogo usa
// `summarizeSpending(..., groupBy: 'tag')` e o detalhe usa a mesma função
// filtrada pela tag. Nada aqui escreve no orçamento.
const { eligibleTransactions, summarizeSpending, excludedMatches } = require('./pergunte.js');
const { extractTagsFromText, tagKey, observedTags, tagCatalog } = require('./tags.js');

/** Tags da linha como o parser nativo lê a nota (a filha da dividida é a que entra). @param {any} row */
function tagsOf(row) {
  return Array.isArray(row?.tags) ? row.tags : extractTagsFromText(row?.notes);
}

/** Chaves únicas da linha; a caixa não cria uma segunda tag no mesmo lançamento. @param {any} row */
function keysOf(row) {
  const keys = [];
  for (const tag of tagsOf(row)) {
    const key = tagKey(tag);
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

/** Linhas elegíveis do período no perímetro padrão (sem transferência, fora do orçamento ou USD). */
function eligibleRows(transactions, range) {
  const { selected, missing } = eligibleTransactions(transactions, { ...range, flow: 'ambos', include: [] });
  return { selected, missing, rows: [...selected, ...missing] };
}

/**
 * Catálogo cadastrado + observado, cada tag com o custo líquido do motor
 * (despesa positiva; receita reduz), contagem e datas. Sobreposição fica
 * explícita: os totais de tags diferentes não se somam.
 * @param {any[]} transactions
 * @param {any[]} registered
 * @param {{from: string, to: string, incluirOcultas?: boolean, busca?: string}} opts
 */
function catalogReport(transactions, registered, { from, to, incluirOcultas = false, busca = '' }) {
  const range = { from, to };
  const { rows, missing } = eligibleRows(transactions, range);
  const observed = observedTags(rows);
  const catalog = tagCatalog(registered, observed, { incluirNaoCadastradas: true, incluirOcultas, busca });
  const agregado = summarizeSpending(transactions, { ...range, flow: 'ambos', groupBy: 'tag', include: [] }, { maxGroups: Infinity });
  const netByKey = new Map(agregado.rows.filter(item => item.label !== '(sem tag)')
    .map(item => [tagKey(item.label), item]));
  const tags = catalog.map(item => {
    const net = netByKey.get(tagKey(item.tag));
    return {
      ...item,
      net: net && net.amount !== null ? -net.amount : net ? null : 0,
      ...(net?.partial ? { partial: true, missingAmount: net.missingAmount } : {}),
    };
  });
  return {
    coverage: range,
    tags,
    unregisteredCount: tags.filter(item => !item.registered).length,
    untaggedCount: rows.filter(row => !keysOf(row).length).length,
    overlapping: agregado.overlappingGroups === true,
    excluded: excludedMatches(transactions, { ...range, flow: 'ambos', include: [] }),
    ...(missing.length ? { partial: true, missingAmount: missing.length } : {}),
  };
}

/** Soma bruta de despesas e receitas conhecidas; sem nenhuma linha com valor, desconhecida (null). */
function grossValues(rows) {
  if (!rows.length) return { expenses: null, income: null };
  let expenses = 0;
  let income = 0;
  for (const row of rows) {
    if (!Number.isSafeInteger(row.amount)) continue;
    if (row.amount < 0) expenses += -row.amount;
    else if (row.amount > 0) income += row.amount;
  }
  return { expenses, income };
}

/**
 * Detalhe de uma tag do catálogo. `net` é a mesma soma de `agregar` com filtro
 * de tag; despesa e receita são brutas, para os dois cards.
 * @param {any[]} transactions
 * @param {any[]} registered
 * @param {{from: string, to: string, tag: string}} opts
 */
function tagDetail(transactions, registered, { from, to, tag }) {
  const range = { from, to };
  const key = tagKey(tag);
  if (!key) return null;
  const { selected, rows } = eligibleRows(transactions, range);
  const observed = observedTags(rows);
  const catalog = tagCatalog(registered, observed, { incluirNaoCadastradas: true, incluirOcultas: true });
  const found = catalog.find(item => tagKey(item.tag) === key);
  if (!found) return null;
  const matching = rows.filter(row => keysOf(row).includes(key));
  const known = selected.filter(row => keysOf(row).includes(key));
  const agregado = summarizeSpending(transactions, { ...range, flow: 'ambos', groupBy: 'tag', tags: [key], tagMatch: 'any', include: [] });
  const net = agregado.total === null ? null : -agregado.total;
  const labels = new Map(catalog.map(item => [tagKey(item.tag), item.tag]));
  const others = new Map();
  let overlapping = 0;
  for (const row of matching) {
    const keys = keysOf(row).filter(item => item !== key);
    if (!keys.length) continue;
    overlapping += 1;
    for (const other of keys) others.set(other, (others.get(other) || 0) + 1);
  }
  const otherTags = [...others.entries()]
    .map(([other, count]) => ({ tag: labels.get(other) || other, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  const tagged = { ...range, flow: 'ambos', tags: [key], tagMatch: 'any', include: [] };
  const hasValues = known.length > 0;
  const byCategory = hasValues ? summarizeSpending(transactions, { ...tagged, groupBy: 'category' }, { maxGroups: Infinity }).rows
    .map(item => ({ ...item, amount: item.amount === null ? null : -item.amount })) : [];
  const byMonth = hasValues ? summarizeSpending(transactions, { ...tagged, groupBy: 'month' }).rows
    .map(item => ({ ...item, amount: item.amount === null ? null : -item.amount })) : [];
  const { expenses, income } = grossValues(known);
  return {
    coverage: range,
    tag: found,
    net,
    expenses,
    income,
    otherTags: { count: overlapping, tags: otherTags },
    byCategory,
    byMonth,
    excluded: excludedMatches(transactions, { ...range, flow: 'ambos', include: [] }),
    ...(agregado.partial ? { partial: true, missingAmount: agregado.missingAmount } : {}),
  };
}

module.exports = { catalogReport, tagDetail, keysOf };
