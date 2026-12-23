'use strict';
// @ts-check
// Helpers de localização dos relatórios. Sem contexto, devolvem exatamente o
// texto pt-BR histórico (fallback = literal legado); com contexto, leem o
// namespace do e-mail no catálogo do idioma.
const { MONTH_NAMES_CAP } = require('./theme.js');

/** @param {string} legacy @param {Record<string, any>} [values] */
function interpolate(legacy, values) {
  if (!values) return legacy;
  return String(legacy).replace(/\{\{(\w+)\}\}/g, (_match, name) => String(values[name] ?? ''));
}

/**
 * Tradutor de um namespace de e-mail.
 * @param {ReturnType<typeof import('../lib/i18n.js').createLocaleContext>} [context]
 * @param {string} [namespace]
 * @returns {(key: string, legacy: string, values?: Record<string, any>) => string}
 */
function makeT(context, namespace) {
  return (key, legacy, values) => context
    ? context.t(namespace + ':' + key, values)
    : interpolate(legacy, values);
}

/** Nome do mês capitalizado; `long` (Junho) ou `short` (Jun). */
function monthName(context, monthIndex, style = 'long') {
  const index = Math.max(0, Math.min(11, Number(monthIndex) - 1));
  if (!context || context.locale !== 'en') {
    return style === 'short' ? MONTH_NAMES_CAP[index].slice(0, 3) : MONTH_NAMES_CAP[index];
  }
  const name = new Intl.DateTimeFormat('en-US', { month: style === 'short' ? 'short' : 'long', timeZone: 'UTC' })
    .format(new Date(Date.UTC(2020, index, 1)));
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Minúsculo para assuntos ("junho/2026", "june/2026"). */
function monthNameLower(context, monthIndex) {
  const name = monthName(context, monthIndex);
  return context?.locale === 'en' ? name : name.toLocaleLowerCase('pt-BR');
}

module.exports = { interpolate, makeT, monthName, monthNameLower };
