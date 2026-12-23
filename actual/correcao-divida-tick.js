'use strict';
// @ts-check
//
// Cola do tick: liga `runCorrections` aos stores, ao SDK e ao BCB reais, e monta a nota do
// lançamento no idioma configurado. O gate de escrita (`dryRun`) vem do pipeline.

const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const { createLocaleContext } = require('../lib/i18n.js');
const { loadActualAPI } = require('./sdk.js');
const { conditionsStore, pendingPeriods } = require('./condicoes-divida.js');
const { debtContractsStore } = require('./contratos-divida.js');
const { loansStore } = require('./loans-store.js');
const { loadIndices } = require('./correcao-divida-indices.js');
const { runCorrections } = require('./correcao-divida-lancamento.js');

/** @param {number} ratio @param {string} locale */
const _percent = (ratio, locale) => `${(ratio * 100).toLocaleString(locale, { maximumFractionDigits: 4 })}%`;

/** @param {string} iso @param {string} locale */
const _day = (iso, locale) => new Date(`${iso}T12:00:00Z`)
  .toLocaleDateString(locale, { day: '2-digit', month: '2-digit', timeZone: 'UTC' });

/**
 * Nota do lançamento: "Correção: INPC 0,41% + 2% a.m. sobre R$ 1.000,00, 07/11–07/12".
 * @param {import('./correcao-divida-lancamento.js').Posting} posting
 * @param {ReturnType<typeof createLocaleContext>} context
 */
function buildNote(posting, context) {
  const t = (/** @type {string} */ key, /** @type {any} */ values) => context.t(`contas:debt.conditions.note.${key}`, values);
  const { terms, index } = posting;
  /** @type {string[]} */
  const parts = [];
  if (terms?.indice && index) {
    const value = _percent(index.value, context.locale);
    parts.push(index.key === 'cdi'
      ? t('cdi', { percent: terms.indice.percentualCdi ?? 100, value })
      : t(index.key, { value }));
  }
  if (terms?.taxa) {
    parts.push(t(terms.taxa.periodo === 'anual' ? 'ratePerYear' : 'ratePerMonth',
      { rate: _percent(terms.taxa.valor, context.locale) }));
  }
  return t('template', {
    parts: parts.join(' + '), base: context.fmt.fmtBRL(posting.owed),
    from: _day(posting.from, context.locale), to: _day(posting.to, context.locale),
  });
}

/**
 * Um tick de correção: só abre o SDK se alguma conta tem período vencido.
 * O lançamento é definitivo (não é recalculado), então `refresh` recarrega o orçamento antes de
 * ler os saldos; se falhar, nada é lançado neste tick (aviso, nova tentativa no próximo).
 * @param {{dryRun?: boolean, today?: string, refresh?: () => Promise<unknown>}} [opts]
 * @returns {Promise<import('./correcao-divida-lancamento.js').RunResult>}
 */
async function runCorrectionsTick({ dryRun = false, today = dates.isoDate(), refresh } = {}) {
  const doc = conditionsStore.read();
  const anyDue = Object.values(doc.contas).some(record => pendingPeriods(record, today).length > 0);
  if (!anyDue) return { posted: [], waiting: [], warnings: [] };
  const context = createLocaleContext(config.localization?.locale === 'en' ? 'en' : 'pt-BR');
  const loans = new Set(Object.values(loansStore.read().items || {}).flatMap(entry => (entry.loans || []).map(l => l.id)));
  /** @type {string[]} */
  const indexWarnings = [];
  const result = await runCorrections({
    today, dryRun, contas: config.actualBudget.contas || [], contractsDoc: debtContractsStore.read(),
    loanLinked: conta => !!conta.dividaId && loans.has(conta.dividaId),
    store: conditionsStore, api: await loadActualAPI(), refresh,
    indicesFor: (keys, period) => loadIndices({ keys, from: period.from, to: period.to, today,
      onWarning: message => indexWarnings.push(message) }),
    note: posting => buildNote(posting, context),
  });
  result.warnings.push(...indexWarnings);
  return result;
}

module.exports = { runCorrectionsTick, buildNote };
