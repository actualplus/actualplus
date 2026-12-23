// @ts-check
'use strict';
// Catálogos são texto; o destino faz um único escape, tanto no corpo como em atributos.
/** @param {unknown} value */
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

/** @param {string} source
 * @param {ReturnType<typeof import('./i18n.js').createLocaleContext>} context
 * @param {Record<string, any>} [values] */
function localizeTemplate(source, context, values = {}) {
  return source.replace(/\{\{([a-zA-Z][\w.:-]*)\}\}/g, (_match, key) =>
    escapeHtml(key === 'locale' ? context.locale : context.t(key, values)));
}

module.exports = { localizeTemplate, escapeHtml };
