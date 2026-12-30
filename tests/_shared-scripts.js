'use strict';
// @ts-check
/**
 * _shared-scripts.js — os módulos compartilhados que toda página carrega antes
 * do próprio script, e os globais que web/app.js reexpõe a partir deles. Uma
 * lista só para os dois harnesses: o do navegador (_web-harness.js) e o de
 * node:vm (_page-vm-harness.js).
 *
 * Mesma ordem e mesmo contrato de daemon/chrome.js: format-shared →
 * transacoes-model → bank-logos-shared → components.
 */

/** Caminhos relativos à raiz do repositório. */
const SHARED_SCRIPTS = [
  'lib/text.js',
  'lib/format-shared.js',
  'lib/credit-tiers.js',
  'lib/installments-text.js',
  'lib/tooltip-blocks.js',
  'web/transacoes-model.js',
  'lib/bank-logos-shared.js',
  'web/components.js',
];

/** Globais que web/app.js copia de `Fmt` (lib/format-shared.js). */
const FMT_GLOBALS = [
  'MONTH_PT', 'todayMonth', 'todayISO', 'isFutureDate', 'monthRegime', 'monthNavCeiling', 'prevMonth', 'nextMonth', 'monthLabel',
  'fmtDayMonth', 'fmtDateRange', 'fmtDayHeader', 'fmtDateFull', 'fmtDateTime', 'fmtMonths', 'fmtBRL', 'fmtUSD', 'fmtSigned', 'formatBRLCompact',
  'liveNetWorth', 'netWorthParts', 'validPtax', 'fmtSignedUSD', 'fmtPtax', 'isUSDAccount', 'pct', 'fmtPercent', 'fmtMultiple', 'NET_WORTH_SCOPE',
  'pillarLabel',
];

/** Globais que web/app.js copia de `ActualUI` (web/components.js). */
const UI_GLOBALS = [
  'esc', 'bankAvatar', 'bankLogoHtml', 'txnAccountHtml',
  'txnCategoryBadge', 'txnRowHtml', 'dateCellHtml', 'installmentChipHtml', 'categoryIconHtml', 'lateSeverity',
  'txnDescription', 'txnLineBadge', 'txnScopeHtml',
  'schedStatusBadge', 'legendHtml', 'compactSelect', 'emptyState', 'offlineEmptyState', 'infoIcon',
  'chartSummary', 'chartCard', 'cardHeading', 'chartCardEmpty', 'listMoreHtml', 'noteFactsHtml', 'gradeTable', 'payslipBadge',
  'gradeCellHtml', 'gradeVal', 'gradeHasValue', 'gradeAllocHtml', 'gradeShareTip',
  'gradeFreeTip', 'gradeReservaTip', 'paginationWindow', 'paginationControls',
  'tooltipText',
];

/**
 * Reexpõe os globais depois de os módulos carregarem. Autocontida porque roda
 * também DENTRO do navegador (`page.evaluate`), onde `target` é o `window`.
 * @param {{fmt: string[], ui: string[]}} names
 * @param {any} [target]
 */
function exposeSharedGlobals(names, target) {
  const w = target || /** @type {any} */ (globalThis);
  for (const name of names.fmt) w[name] = w.Fmt[name];
  for (const name of names.ui) w[name] = w.ActualUI[name];
  w.fmtForCurrency = (/** @type {string} */ currency) => (currency === 'USD' ? w.Fmt.fmtUSD : w.Fmt.fmtBRL);
}

module.exports = { SHARED_SCRIPTS, FMT_GLOBALS, UI_GLOBALS, exposeSharedGlobals };
