// @ts-check
'use strict';
const { createLocaleContext } = require('../lib/i18n.js');

/** @typedef {{code: string, params: Record<string, any>}} ValidationIssue */

/** Mensagens sem contexto mantêm a saída histórica de logs/CLI.
 * @returns {ReturnType<typeof createLocaleContext>} */
function defaultContext() { return createLocaleContext('pt-BR'); }

/** Dados neutros; a validação não toma decisões com texto traduzido.
 * @param {string} code @param {Record<string, any>} [params]
 * @returns {ValidationIssue} */
function issue(code, params = {}) { return { code: 'config.validation.' + code, params }; }

/** Formata apenas a apresentação; parâmetros financeiros continuam numéricos.
 * @param {ValidationIssue} problem
 * @param {ReturnType<typeof createLocaleContext>} [context] */
function presentIssue(problem, context = defaultContext()) {
  const { code, params } = problem;
  const values = { ...params };
  if (code === 'config.validation.percentMinimum' || code === 'config.validation.percentMaximum') {
    values.percent = context.number(Math.round(params.limit * 10000) / 100, { maximumFractionDigits: 2 }) + '%';
  }
  if (code === 'config.validation.pillarTotal' || code === 'config.validation.extraordinarySplitTotal') {
    values.percent = context.number(params.basisPoints / 100, { maximumFractionDigits: 2 }) + '%';
  }
  if (code === 'config.validation.pillarAccountMissing') {
    values.pillar = context.t(params.role === 'investimento' ? 'pillars.investment' : 'pillars.savings');
  }
  // Limites serializados no arquivo (razões) seguem com ponto; limites de
  // apresentação têm separadores localizados, sem arredondar o valor.
  if (code === 'config.validation.minimum' || code === 'config.validation.maximum') {
    values.limit = context.number(params.limit, { maximumFractionDigits: 20, useGrouping: false });
  }
  return { ...problem, message: context.t('config:' + code.slice('config.'.length), values) };
}

module.exports = { defaultContext, issue, presentIssue };
