'use strict';
// @ts-check
// Contexto de idioma dos e-mails: o locale confirmado e a preferência de
// sarcasmo lida NO MOMENTO DO ENVIO. Sem cache de propósito: trocar o modo na
// Configuração precisa valer no próximo e-mail, sem reiniciar o daemon.

/** @typedef {'tars'|'desativado'} Sarcasmo */

/**
 * @param {Sarcasmo} [sarcasmo] força o modo (prévia e QA); sem ele, vale a preferência gravada.
 * @returns {ReturnType<typeof import('../lib/i18n.js').createLocaleContext>}
 */
function emailLocaleContext(sarcasmo) {
  const config = require('../config/config.js');
  const { createLocaleContext } = require('../lib/i18n.js');
  const { loadPreferences } = require('../lib/preferences.js');
  const mode = sarcasmo === 'tars' || sarcasmo === 'desativado' ? sarcasmo : loadPreferences().sarcasmo;
  return createLocaleContext(config.localization?.locale === 'en' ? 'en' : 'pt-BR', mode);
}

module.exports = { emailLocaleContext };
