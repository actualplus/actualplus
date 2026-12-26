/* tags-model.js — regras puras de apresentação da página de Tags. */
(function (root, factory) {
  const context = typeof module === 'object' && module.exports
    ? require('../lib/i18n.js').createLocaleContext('pt-BR')
    : /** @type {any} */ (root).Locale;
  const api = factory(context);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (root).TagsModel = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function factory(context) {
  'use strict';
  const t = (key, params = {}) => context.t('tags:' + key, params);
  const f = context.fmt;

  /** Mês anterior (YYYY-MM). @param {string} month @param {number} delta */
  function shiftMonth(month, delta) {
    const date = new Date(month + '-01T12:00:00Z');
    date.setUTCMonth(date.getUTCMonth() + delta);
    return date.toISOString().slice(0, 7);
  }

  /** Último dia civil do mês. @param {string} month */
  function monthEnd(month) {
    const date = new Date(month + '-01T12:00:00Z');
    date.setUTCMonth(date.getUTCMonth() + 1, 0);
    return date.toISOString().slice(0, 10);
  }

  /**
   * Janela de 12 meses terminando no mês escolhido. Mês em andamento termina
   * hoje; mês fechado termina no último dia.
   * @param {string} month @param {string} today
   */
  function periodForMonth(month, today) {
    const from = shiftMonth(month, -11) + '-01';
    const to = month === today.slice(0, 7) ? today : monthEnd(month);
    return { from, to };
  }

  /** Rótulo curto das pontas: "Jul/25 a Jun/26" (ou um mês só). @param {{from: string, to: string}} coverage */
  function periodLabel(coverage) {
    const from = f.monthLabel(coverage.from.slice(0, 7), 'short');
    const to = f.monthLabel(coverage.to.slice(0, 7), 'short');
    return from === to ? from : t('page.range', { from, to });
  }

  /** Minúsculas sem acento, para busca de tag. @param {unknown} value */
  function fold(value) {
    return String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();
  }

  /** @param {any[]} tags @param {string} term */
  function searchTags(tags, term) {
    const needle = fold(term).trim();
    return (tags || []).filter(item => !needle || fold(item.tag).includes(needle));
  }

  /** Lista visível: ocultas fora salvo quando pedidas; busca por trecho. @param {any[]} tags */
  function visibleTags(tags, { showHidden = false, term = '' } = {}) {
    return searchTags((tags || []).filter(item => showHidden || !item.hidden), term);
  }

  /** Chave da tag sem `#` e em minúsculas, como o catálogo. @param {unknown} value */
  function tagKeyOf(value) {
    return String(value ?? '').replace(/^#+/, '').toLocaleLowerCase();
  }

  /** Mantém a seleção se ela continuar visível; senão a primeira da lista. @param {any[]} tags */
  function selectionOf(tags, currentTag) {
    const list = tags || [];
    const key = tagKeyOf(currentTag);
    return list.find(item => tagKeyOf(item.tag) === key) || list[0] || null;
  }

  /** Custo líquido: despesa `val-out` sem sinal, receita `val-pos` com "+";
   * desconhecido é travessão. O sinal acompanha a cor: "+" só em entrada. @param {number|null} cents */
  function costView(cents) {
    if (cents === null || cents === undefined) return { text: '—', cls: '' };
    if (cents < 0) return { text: '+' + f.fmtBRL(cents), cls: 'val-pos' };
    return { text: f.fmtBRL(cents), cls: cents > 0 ? 'val-out' : '' };
  }

  /** Despesa/receita brutas do card. @param {'expense'|'income'} kind @param {number|null} cents */
  function amountView(kind, cents) {
    if (cents === null || cents === undefined) return { text: '—', cls: '' };
    return { text: f.fmtBRL(cents), cls: kind === 'income' ? 'val-pos' : 'val-out' };
  }

  /**
   * Cards brutos que ainda acrescentam algo ao Custo líquido: quando só há um
   * lado com valor, o líquido é igual à despesa (ou à receita) e o card
   * repetiria o mesmo número do topo.
   * @param {any} detail
   */
  function grossCards(detail) {
    const expenses = detail?.expenses;
    const income = detail?.income;
    return {
      expenses: !(income === 0 && expenses !== null && expenses !== undefined),
      income: !(expenses === 0 && income !== null && income !== undefined),
    };
  }

  /** Contagem e datas do detalhe, com a data do lançamento (não do evento). @param {any} detail */
  function detailMeta(detail) {
    const tag = detail?.tag || {};
    const count = t('detail.count', { count: tag.transactionCount || 0 });
    const first = tag.firstTransactionDate ? f.fmtDateFull(tag.firstTransactionDate) : '';
    const last = tag.lastTransactionDate ? f.fmtDateFull(tag.lastTransactionDate) : '';
    const dates = !first ? '' : first === last ? first : first + ' · ' + last;
    return { count, dates };
  }

  /** "2 lançamentos também em salario, trabalho"; sem sobreposição, travessão. @param {any} otherTags */
  function otherTagsText(otherTags) {
    if (!otherTags || !otherTags.count) return '—';
    return t('detail.otherTags', {
      count: otherTags.count,
      tags: (otherTags.tags || []).map(item => item.tag).join(', '),
    });
  }

  /** Vazio da página: nenhuma tag cadastrada/observada ou nenhum lançamento com tag. @param {any} payload */
  function emptyKind(payload) {
    if (!payload || !Array.isArray(payload.tags) || !payload.tags.length) return 'no-tags';
    if (!payload.tags.some(item => (item.transactionCount || 0) > 0)) return 'no-transactions';
    return null;
  }

  /** Formulário a partir de uma tag do catálogo. @param {any} tag */
  function formFromTag(tag) {
    return {
      tag: tag?.tag || '',
      color: tag?.color || '#6f8bfa',
      hasColor: !!tag?.color,
      description: tag?.description || '',
      registered: !!tag?.registered,
      id: tag?.id || null,
    };
  }

  return {
    periodForMonth, periodLabel, fold, searchTags, visibleTags, tagKeyOf, selectionOf,
    costView, amountView, grossCards, detailMeta, otherTagsText, emptyKind, formFromTag,
    createForLocale: locale => factory(locale),
  };
}));
