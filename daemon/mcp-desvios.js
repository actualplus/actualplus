'use strict';
// @ts-check
// Motor da ferramenta MCP `analise_desvios_orcamentarios` (somente leitura). Não calcula orçado nem
// realizado: lê as categorias que o Plano já montou (`actual/categoria-pilar.js`, mesmo escopo e corte
// da tela) e só decompõe a diferença. Valores internos em centavos; a saída, em reais.
//
// Despesa: desvio = realizado − orçado; excesso = max(0, desvio); favorável = max(0, −desvio).
// Receita (convenção própria): desvio = realizado − orçado; favorável = max(0, desvio) e
// desfavorável = max(0, −desvio).

const T = require('./ferramentas/comum.js');
const { categoriasPorPilar } = require('../actual/categoria-pilar.js');
const { cutDate } = require('./mcp-plano-memoria.js');

const NO_PILLAR = 'sem_pilar';
const LINK_SOURCE = 'plano:categoria-pilar';
const LOWEST = Number.MIN_SAFE_INTEGER;
const BUCKETS = Object.freeze(['fixos', 'guiltFree', 'other']);
const PERIMETER = 'despesas das categorias do Plano (Fixos, Gasto livre e Outros), sem transferências e aportes; '
  + 'Investimentos e Reserva ficam fora';

const finite = (/** @type {any} */ value) => (Number.isFinite(value) ? value : null);
/** Soma só o que é conhecido; sem nenhum valor conhecido o total é null, nunca 0. @param {(number|null)[]} values @returns {number|null} */
function sum(values) {
  const known = values.filter(value => value !== null);
  return known.length ? known.reduce((total, value) => total + value, 0) : null;
}
const pct = (/** @type {number|null} */ part, /** @type {number|null} */ whole) =>
  (part === null || whole === null || whole === 0 ? null : part / whole * 100);
/** Regra única do percentual de desvio, usada nas linhas e nos totais: desvio / orçado × 100
 * quando o orçado é conhecido e diferente de zero (inclusive negativo); zero ou desconhecido fica null. */
const deviationPct = (/** @type {number|null} */ desvio, /** @type {number|null} */ orcado) => pct(desvio, orcado);

/** Uma categoria do Plano com o seu desvio; ausente é null com motivo, nunca zero. @param {any} category */
function categoryRow(category) {
  const { realizado, orcado } = category;
  const base = { chave: category.id ?? `nome:${category.nome}`, nivel: 'categoria', id: category.id, nome: category.nome,
    grupoId: category.grupoId, grupo: category.grupo, pilar: category.pilar,
    vinculo: category.pilar ? { origem: LINK_SOURCE } : { origem: LINK_SOURCE, motivo: 'categoria_fora_dos_pilares' } };
  if (category.orcadoIndisponivel) {
    return { ...base, orcado: null, realizado, desvio: null, excesso: null, favoravel: null, base: null,
      estado: 'indisponivel', motivo: 'snapshot_indisponivel' };
  }
  if (!category.orcadoGravado) {
    return { ...base, orcado: null, realizado, desvio: null, excesso: null, favoravel: null, base: null,
      estado: 'sem_orcamento', motivo: 'orcamento_ausente' };
  }
  if (realizado === null) {
    return { ...base, orcado, realizado, desvio: null, excesso: null, favoravel: null, base: null,
      estado: 'indisponivel', motivo: 'realizado_indisponivel' };
  }
  const desvio = realizado - orcado;
  const zero = orcado === 0;
  const estado = zero && realizado > 0 ? 'sem_orcamento' : desvio > 0 ? 'excedido' : 'dentro';
  return { ...base, orcado, realizado, desvio, excesso: Math.max(0, desvio), favoravel: Math.max(0, -desvio), base: orcado,
    estado, ...(zero ? { motivo: 'orcado_zero_ou_nao_gravado' } : {}) };
}

/** Soma linhas de categoria numa linha de nível acima; o parcial é marcado, não escondido. @param {any[]} rows @param {any} identity */
function aggregate(rows, identity) {
  const comparable = rows.filter(row => row.desvio !== null);
  const desvio = comparable.length ? sum(comparable.map(row => row.desvio)) : null;
  const incomplete = rows.length !== comparable.length || rows.some(row => row.estado === 'sem_orcamento');
  const snapshotUnavailable = rows.length > 0 && rows.every(row => row.motivo === 'snapshot_indisponivel');
  const base = comparable.length ? sum(comparable.map(row => row.base)) : null;
  const estado = desvio === null ? 'indisponivel' : desvio > 0 ? 'excedido' : 'dentro';
  const motivo = snapshotUnavailable ? 'snapshot_indisponivel'
    : incomplete ? 'parcial_categorias_sem_orcamento_ou_realizado' : null;
  return { ...identity, orcado: sum(rows.map(row => row.orcado)), realizado: sum(rows.map(row => row.realizado)), desvio,
    excesso: comparable.length ? sum(comparable.map(row => row.excesso)) : null,
    favoravel: comparable.length ? sum(comparable.map(row => row.favoravel)) : null, base, estado,
    ...(motivo ? { motivo } : {}),
    categorias: rows.length, categoriasSemOrcamento: rows.filter(row => row.estado === 'sem_orcamento').length };
}

const KEY = Object.freeze({
  grupo: (/** @type {any} */ row) => ({ chave: row.grupoId ?? `nome:${row.grupo}`, nivel: 'grupo', id: row.grupoId, nome: row.grupo }),
  pilar: (/** @type {any} */ row) => ({ chave: row.pilar ?? NO_PILLAR, nivel: 'pilar', nome: row.pilar ?? NO_PILLAR,
    ...(row.pilar ? {} : { vinculo: { origem: LINK_SOURCE, motivo: 'categoria_fora_dos_pilares' } }) }),
  total: () => ({ chave: 'total', nivel: 'total', nome: 'total' }),
});

/** Agrupa as categorias no nível pedido, na ordem em que aparecem. @param {any[]} rows @param {string} level */
function groupRows(rows, level) {
  if (level === 'categoria') return rows;
  const identify = KEY[/** @type {'grupo'|'pilar'|'total'} */ (level)];
  const buckets = new Map();
  for (const row of rows) {
    const identity = identify(row);
    if (!buckets.has(identity.chave)) buckets.set(identity.chave, { identity, members: [] });
    buckets.get(identity.chave).members.push(row);
  }
  return [...buckets.values()].map(({ identity, members }) => ({ ...aggregate(members, identity),
    ...(level === 'grupo' ? { pilares: [...new Set(members.map(row => row.pilar ?? NO_PILLAR))] } : {}) }));
}

/** Totais antes de qualquer filtro de ranking: a base dos denominadores. @param {any[]} rows */
function totalsOf(rows) {
  const all = aggregate(rows, { chave: 'total' });
  const net = all.excesso === null ? null : all.excesso - all.favoravel;
  return { orcado: all.orcado, realizado: all.realizado, desvio: all.desvio, excessoBruto: all.excesso,
    favoravelBruto: all.favoravel, liquido: net, desvioPct: deviationPct(all.desvio, all.base) };
}

/** Receitas só existem no total do Plano (a fonte não traz categoria de receita com id). @param {any} data */
function incomeDeviation(data) {
  const budget = data.explicitBudget?.income;
  const planned = finite(budget?.cents);
  const received = finite(data.income?.receivedRaw ?? data.income?.received);
  const base = { escopo: 'total', orcado: planned, realizado: received };
  if (planned === null || received === null) {
    return { ...base, desvio: null, favoravel: null, desfavoravel: null, desvioPct: null, estado: 'indisponivel',
      motivo: planned === null ? budget?.motivo ?? 'sem_orcamento' : 'realizado_indisponivel' };
  }
  const desvio = received - planned;
  return { ...base, desvio, favoravel: Math.max(0, desvio), desfavoravel: Math.max(0, -desvio), desvioPct: pct(desvio, planned),
    estado: desvio >= 0 ? 'favoravel' : 'desfavoravel' };
}

/** Totais do Plano no mesmo escopo (blocos Fixos, Gasto livre e Outros) contra o agrupamento. @param {any} data @param {any} totals */
function reconcile(data, totals) {
  const blocks = BUCKETS.map(key => data[key]);
  const budgetUnavailable = data.budgetSemantics?.available === false;
  const side = (/** @type {'budgeted'|'spent'} */ field, /** @type {number|null} */ grouped) => {
    const known = !(field === 'budgeted' && budgetUnavailable)
      && blocks.every(block => finite(block?.[field]) !== null);
    const plan = known ? sum(blocks.map(block => block[field])) : null;
    return { agrupamento: T.reais(grouped), plano: T.reais(plan), residual: plan === null || grouped === null ? null : T.reais(plan - grouped) };
  };
  return { orcado: side('budgeted', totals.orcado), realizado: side('spent', totals.realizado) };
}

/** @param {any[]} rows @param {any} totals */
function countersOf(rows, totals) {
  const count = (/** @type {(row: any) => boolean} */ test) => rows.filter(test).length;
  return { excedidas: count(row => row.estado === 'excedido'), semOrcamento: count(row => row.estado === 'sem_orcamento'),
    favoraveis: count(row => row.desvio !== null && row.desvio < 0), indisponiveis: count(row => row.estado === 'indisponivel'),
    excessoBruto: T.reais(totals.excessoBruto) };
}

/** @param {any[]} rows @param {boolean} [budgetUnavailable] */
function coverageOf(rows, budgetUnavailable = false) {
  const open = rows.filter(row => row.desvio === null);
  return { categorias: rows.length, comDesvio: rows.length - open.length, semOrcamento: rows.filter(row => row.estado === 'sem_orcamento').length,
    realizadoIndisponivel: rows.filter(row => row.estado === 'indisponivel').length, semPilar: rows.filter(row => !row.pilar).length,
    parcial: open.length > 0,
    ...(budgetUnavailable ? { motivo: 'snapshot_indisponivel' }
      : open.length ? { motivo: 'categorias sem orçamento ou sem realizado ficam sem desvio (null), fora do excesso e do favorável' } : {}) };
}

/** Todas as categorias elegíveis (Fixos, Gasto livre e Outros) com o desvio de cada uma. @param {any} data */
function eligibleRows(data) {
  const { fixos, gastoLivre, semPilar } = categoriasPorPilar(data);
  const budgetUnavailable = data.budgetSemantics?.available === false;
  return [...fixos, ...gastoLivre, ...semPilar]
    .map(category => categoryRow(budgetUnavailable ? { ...category, orcadoIndisponivel: true } : category));
}

module.exports = { eligibleRows, groupRows, totalsOf, incomeDeviation, reconcile, countersOf, coverageOf, cutDate, pct, deviationPct, PERIMETER, LOWEST };
