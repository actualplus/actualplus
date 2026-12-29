'use strict';
// @ts-check
/**
 * _ui-sweep-known.js — defeitos que já existiam quando a varredura entrou, por
 * regra, rota e alvo. A lista só diminui: entrada que não ocorre mais reprova.
 */
/** @type {Record<string, Record<string, string[]>>} */
const KNOWN = {
  // Controle compacto de tela densa; aumentar é mudança de desenho.
  'alvo de toque abaixo de 44px': {
    '/agendamentos': [
      '#ag-filter button.chip-tog', '#ag-groups summary.ag-sub',
      '#ag-tab-monthly summary.dtable-row', '#ag-tab-months-6 summary.dtable-row',
      '#ag-tab-once summary.dtable-row', '#ag-tab-weekly summary.dtable-row',
      '#ag-tab-yearly summary.dtable-row', '#btn-actual', '#btn-alerts', '#btn-privacy',
      '#btn-update', '#pergunte-open', 'a.sb-item', 'a.sb-item.active',
    ],
    '/automacao': [
      '#btn-actual', '#btn-alerts', '#btn-privacy', '#btn-update', '#ir-tab-conflicts',
      '#ir-tab-duplicates', '#ir-tab-history', '#ir-tab-integrity', '#ir-tab-proposals',
      '#pergunte-open', 'a.sb-item', 'a.sb-item.active',
    ],
    '/configuracao': [
      '#btn-actual', '#btn-alerts', '#btn-privacy', '#btn-update',
      '#cfg-f-plano-expectedRealReturn', '#cfg-f-plano-extraordinarioGastoLivrePct',
      '#cfg-f-plano-extraordinarioInvestimentoPct', '#cfg-f-plano-extraordinarioReservaPct',
      '#cfg-f-plano-fixedRatioMax', '#cfg-f-plano-guiltFreeRatioMax',
      '#cfg-f-plano-investmentRatioMin', '#cfg-f-plano-investmentTarget',
      '#cfg-f-plano-reserveTargetMonths', '#cfg-f-plano-safetyMargin',
      '#cfg-f-plano-safetyMarginModo', '#cfg-f-plano-savingsRatioMin', '#cfg-f-plano-savingsTarget',
      '#cfg-form summary', '#cfg-more', '#cfg-search-btn', '#cfg-tabs button.viewtab',
      '#cfg-tabs button.viewtab.viewtab--on', '#pergunte-open', 'a.sb-item', 'a.sb-item.active',
    ],
    '/contas': [
      '#btn-actual', '#btn-alerts', '#btn-privacy', '#btn-update', '#cnt-accounts button.viewtab',
      '#cnt-btn-prev', '#pergunte-open', 'a.sb-item', 'a.sb-item.active',
    ],
    '/dashboard': [
      '#btn-actual', '#btn-alerts', '#btn-privacy', '#btn-update', '#dash-btn-next',
      '#dash-btn-prev', '#dash-horizonte a.dash-safety-link', '#dash-hub-dest-toggle',
      '#dash-mes-destino a.destino-seg.destino-leg', '#dash-mes-destino button.dash-dest-toggle',
      '#dash-mes-resumo button.flow-tab.dash-sum-tab', '#dash-today a.upc-link',
      '#dash-upcoming a.upc-link', '#dash-upcoming summary.glist-more-sum', '#pergunte-open',
      'a.sb-item', 'a.sb-item.active',
    ],
    '/forecast': [
      '#btn-actual', '#btn-alerts', '#btn-privacy', '#btn-update', '#fc-base button.viewtab',
      '#fc-cen-open', '#fc-content a.page-jump', '#fc-grade button.grade-lbl-btn', '#pergunte-open',
      'a.sb-item', 'a.sb-item.active',
    ],
    '/holerite': [
      '#btn-actual', '#btn-alerts', '#btn-privacy', '#btn-update', '#hol-banks select.sel',
      '#hol-btn-prev', '#hol-natures select.sel', '#hol-nav-mount button.month-label',
      '#hol-rubrics-view button.viewtab', '#pergunte-open', 'a.sb-item', 'a.sb-item.active',
    ],
    '/insights': [
      '#btn-actual', '#btn-alerts', '#btn-privacy', '#btn-update',
      '#ins-divida-reserva button.chip-tog', '#ins-dr-valor', '#pergunte-open', 'a.sb-item',
      'a.sb-item.active',
    ],
    '/mais': [
      '#btn-actual', '#btn-alerts', '#btn-privacy', '#btn-update', '#pergunte-open', 'a.sb-item',
    ],
    '/mercado': [
      '#btn-actual', '#btn-alerts', '#btn-privacy', '#btn-update', '#indicador-btc summary',
      '#indicador-cdi summary', '#indicador-dolar summary', '#indicador-eth summary',
      '#indicador-euro summary', '#indicador-guarani summary', '#indicador-inpc summary',
      '#indicador-inpc12 summary', '#indicador-ipca summary', '#indicador-ipca12 summary',
      '#indicador-juros summary', '#indicador-pesoArgentino summary', '#indicador-poupanca summary',
      '#indicador-rotativo summary', '#indicador-selic summary', '#indicador-tr summary',
      '#indicador-xmr summary', '#indicador-xrp summary', '#pergunte-open', 'a.sb-item',
      'a.sb-item.active',
    ],
    '/plano': [
      '#btn-actual', '#btn-alerts', '#btn-privacy', '#btn-update', '#pergunte-open',
      '#pl-big4-body button.pl-score-toggle', '#pl-btn-next', '#pl-btn-prev',
      '#pl-cats div.cat-hdr', 'a.sb-item', 'a.sb-item.active',
    ],
    '/relatorios': [
      '#btn-actual', '#btn-alerts', '#btn-privacy', '#btn-update', '#pergunte-open',
      '#rel-btn-prev', '#rel-concentracao summary.glist-more-sum', '#rel-content a.page-jump',
      '#rel-grade button.grade-lbl-btn', '#rel-xfers summary.glist-more-sum', 'a.sb-item',
      'a.sb-item.active',
    ],
    '/setup': [
      '#setup-f-apiKey', '#setup-f-password', '#setup-f-serverUrl', '#setup-test-btn',
    ],
    '/sobre': [
      '#btn-actual', '#btn-alerts', '#btn-privacy', '#btn-update', '#pergunte-open', '#sb-more',
      '#sb-svc-actual', '#sb-svc-emails', '#sb-svc-ia', '#sb-svc-openfinance', '#sb-svc-pluggy',
      'a.sb-item', 'a.sb-item.active',
    ],
    '/tags': [
      '#btn-actual', '#btn-alerts', '#btn-privacy', '#btn-update', '#pergunte-open',
      '#tags-btn-prev', '#tags-hidden', '#tags-new', '#tags-search', 'a.sb-item',
      'a.sb-item.active',
    ],
    '/transacoes': [
      '#btn-actual', '#btn-alerts', '#btn-privacy', '#btn-update', '#f-acct', '#f-cat',
      '#f-installments', '#f-scope', '#f-search', '#f-tag-mode', '#f-tag-presence', '#f-tags',
      '#f-toggle', '#pergunte-open', '#trx-btn-next', '#trx-btn-prev',
      '#trx-fpanel button.chip-tog', '#trx-list button.txn-cat-edit',
      '#trx-list button.txn-desc-edit', '#trx-list button.txn-payee.txn-payee--none',
      '#trx-list button.txn-payee.txn-payee-edit', '#trx-list button.txn-tags.txn-tags-edit',
      '#trx-select-toggle', 'a.sb-item', 'a.sb-item.active',
    ],
  },
  // Grade estreita demais em 320px ou com nome e valor extremos.
  'caixa transborda na horizontal': {
    '/agendamentos': [
      '#ag-tab-monthly div.ag-ficha-grid', '#ag-tab-monthly div.dtable-hd',
      '#ag-tab-monthly div.dtable-row', '#ag-tab-weekly div.ag-ficha-grid',
      '#ag-tab-weekly div.dtable-hd', '#ag-tab-weekly div.dtable-row',
    ],
    '/configuracao': [
      '#cfg-tabs',
    ],
    '/forecast': [
      '#fc-content div.fc-tables-grid', '#fc-inst-table div.dtable-row.dtable-row--total',
      '#fc-inst-table summary.dtable-row', '#fc-oneoffs div.dtable-hd',
      '#fc-oneoffs div.dtable-row', '#fc-prj-table div.dtable-hd', '#fc-prj-table div.dtable-row',
      '#fc-prj-table div.dtable-row.fc-prj-semcredito',
    ],
    '/plano': [
      '#pl-big4-body div.dtable-hd',
    ],
    '/relatorios': [
      '#rel-orcado-realizado div.dtable-hd', '#rel-orcado-realizado div.dtable-row',
    ],
  },
  // O bloco é redesenhado na revalidação sem restaurar o foco.
  'foco perdido ao atualizar': {
    '/agendamentos': [
      '#ag-cost', '#ag-filter', '#ag-tab-monthly',
    ],
    '/automacao': [
      '#ir-analyze', '#ir-list',
    ],
    '/configuracao': [
      '#cfg-form', '#cfg-state', '#cfg-tabs',
    ],
    '/contas': [
      '#cnt-debts', '#cnt-investments', '#cnt-nav-mount',
    ],
    '/dashboard': [
      '#dash-btn-prev', '#dash-mes-destino', '#dash-mes-timeline', '#dash-nav-mount', '#dash-today',
    ],
    '/forecast': [
      '#fc-base', '#fc-cen-open', '#fc-inst-table',
    ],
    '/holerite': [
      '#hol-actions', '#hol-btn-prev', '#hol-conference-section', '#hol-history-section',
      '#hol-nav-mount', '#hol-rubrics-view',
    ],
    '/insights': [
      '#ins-custo-dinheiro', '#ins-dias-sem-gasto', '#ins-divida-reserva', '#ins-finais-semana',
      '#ins-fora-do-padrao',
    ],
    '/mercado': [
      '#indicador-cdi', '#indicador-ipca', '#indicador-juros', '#indicador-poupanca',
      '#indicador-rotativo', '#indicador-selic',
    ],
    '/plano': [
      '#exceeded-banner', '#pl-big4-body', '#pl-btn-prev', '#pl-head', '#pl-nav-mount',
      '#unplanned-banner',
    ],
    '/relatorios': [
      '#rel-concentracao', '#rel-xfers',
    ],
    '/tags': [
      '#tags-btn-prev', '#tags-nav-mount', '#tags-new',
    ],
    '/transacoes': [
      '#trx-btn-prev', '#trx-fpanel', '#trx-nav-mount', '#trx-payee', '#trx-select-toggle',
      '#trx-uncat',
    ],
  },
  // O preparo de tooltip dá tabindex a trecho dentro de summary/botão.
  'parada de foco aninhada': {
    '/agendamentos': [
      '#ag-tab-monthly span.ag-approx', '#ag-tab-monthly span.ag-emo',
      '#ag-tab-monthly span.ag-pm-none', '#ag-tab-monthly span.ag-tag', '#ag-tab-monthly span.prv',
      '#ag-tab-monthly span.txn-acct', '#ag-tab-months-6 span.ag-approx',
      '#ag-tab-months-6 span.ag-emo', '#ag-tab-months-6 span.ag-tag', '#ag-tab-months-6 span.prv',
      '#ag-tab-months-6 span.txn-acct', '#ag-tab-once span.ag-emo', '#ag-tab-once span.ag-pm-none',
      '#ag-tab-once span.txn-acct', '#ag-tab-weekly span.ag-approx', '#ag-tab-weekly span.ag-emo',
      '#ag-tab-weekly span.prv', '#ag-tab-weekly span.txn-acct', '#ag-tab-yearly span.ag-approx',
      '#ag-tab-yearly span.ag-emo', '#ag-tab-yearly span.prv', '#ag-tab-yearly span.txn-acct',
    ],
    '/dashboard': [
      '#dash-nav-mount span.month-live',
    ],
    '/plano': [
      '#pl-cats span.cat-gpill.pill--action', '#pl-cats span.cat-gpill.pill--bad',
      '#pl-nav-mount span.month-live',
    ],
    '/transacoes': [
      '#trx-list span.txn-largest',
    ],
  },
  // Coluna estreita parte palavra longa.
  'quebra dentro da palavra': {
    '/agendamentos': [
      '#ag-completed span.glist-lbl',
    ],
    '/forecast': [
      '#fc-inst-table span.trunc', '#fc-prj-table span.txn-desc-text.trunc',
    ],
    '/insights': [
      '#ins-divida-reserva span.ins-dr-item-name',
    ],
  },
  // O tooltip só ganha tabindex depois de um ponteiro passar.
  'tooltip fora da tabulação': {
    '/agendamentos': [
      '#ag-cost span', '#ag-cost span.glist-lbl', '#ag-groups span.ag-hd-sum',
      '#ag-head div.phead-val.prv', '#ag-tab-monthly span.ag-avg-lbl', '#ag-tab-monthly span.prv',
    ],
    '/configuracao': [
      '#cfg-form span.rpt-info',
    ],
    '/contas': [
      '#cnt-accounts p.account-scope-note.text-note', '#cnt-head div.phead-val.prv',
    ],
    '/dashboard': [
      '#dash-horizonte span.rpt-info',
      '#dash-mes-destino span.dash-dest-title.dash-dest-title--groups', '#dash-mes-timeline span',
      '#dash-mes-timeline span.tl-leg', '#dash-today span.dash-today-icon.cat-initial',
      '#dash-today span.txn-cat.txn-cat--warn', '#dash-upcoming span.sched-ico.cat-initial',
    ],
    '/forecast': [
      '#fc-grade div.grade-td.prv',
    ],
    '/holerite': [
      '#hol-conference span', '#hol-head div.phead-val.prv', '#hol-history th',
    ],
    '/relatorios': [
      '#rel-concentracao span.rpt-info', '#rel-concentracao span.rpt-title',
      '#rel-grade div.grade-td.prv', '#rel-head div.phead-val', '#rel-head span',
      '#rel-orcado-realizado span.num.prv', '#rel-orcado-realizado span.rpt-info',
      '#rel-orcado-realizado span.rpt-title', '#rel-patrimonio span.rpt-info',
      '#rel-patrimonio span.rpt-title', '#rel-receita-despesa span.rpt-info',
      '#rel-receita-despesa span.rpt-title', '#rel-receita-mix span.rpt-info',
      '#rel-receita-mix span.rpt-title', '#rel-rigidez span.rpt-info',
      '#rel-rigidez span.rpt-title', '#rel-saldo-acumulado span.rpt-info',
      '#rel-saldo-acumulado span.rpt-title', '#rel-taxa-poupanca span.rpt-info',
      '#rel-taxa-poupanca span.rpt-title', '#rel-xfers span.rpt-info', '#rel-xfers span.rpt-title',
    ],
    '/sobre': [
      '#sb-big4', '#sb-budget', '#sb-monthly', '#sb-pluggy', '#sb-spending', '#sb-wake',
      '#sb-weekly',
    ],
    '/transacoes': [
      '#trx-head div.phead-val.prv',
    ],
  },
  // Rótulo truncado sem tooltip nas grades e cabeçalhos.
  'texto cortado sem alternativa': {
    '/forecast': [
      '#fc-grade span.trunc', '#fc-oneoffs span.num', '#fc-oneoffs span.num.prv',
      '#fc-prj-table span.num.prv', '#fc-prj-table span.trunc',
    ],
    '/relatorios': [
      '#rel-grade span.trunc',
    ],
  },
  // Tabela vazia de pilares.
  'coluna numérica desalinhada': {
    '/plano': [
      'pl-big4-body',
    ],
  },
  // Célula ou link sob outro elemento na largura medida.
  'controle coberto': {
    '/plano': [
      '#pl-big4-body span.num',
    ],
    '/relatorios': [
      '#rel-grade div.grade-td.prv',
    ],
  },
  // O botão se desabilita ou é redesenhado sem devolver o foco.
  'foco perdido ao acionar pelo teclado': {
    '/setup': [
      '#setup-test-btn',
    ],
  },
};

/** Dependem da carga da máquina: podem não ocorrer numa rodada. */
const FLAKY = [
  '/automacao | foco perdido ao acionar pelo teclado | #ir-analyze',
];

const known = new Set(Object.entries(KNOWN).flatMap(([rule, pages]) => Object.entries(pages)
  .flatMap(([page, targets]) => targets.map(target => [page, rule, target].join(' | ')))));

module.exports = { known, flaky: new Set(FLAKY) };
