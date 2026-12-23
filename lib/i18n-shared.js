// @ts-check
'use strict';
// Sem configuração, I/O ou DOM: o mesmo contexto acompanha request, relatório e gráfico.
(function (factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('i18next'));
  else /** @type {any} */ (globalThis).ActualI18n = factory(/** @type {any} */ (globalThis).i18next);
})(function (engine) {
  const SUPPORTED_LOCALES = Object.freeze(['en', 'pt-BR']);

  /** @param {unknown} value @returns {'en'|'pt-BR'|null} */
  function normalizeLocale(value) {
    if (typeof value !== 'string') return null;
    const locale = value.trim().replace(/_/g, '-').toLowerCase();
    if (/^en(?:-[a-z0-9]+)*$/.test(locale)) return 'en';
    if (locale === 'pt' || locale === 'pt-br') return 'pt-BR';
    return null;
  }

  /** Somente primeiro acesso; uma preferência persistida nunca depende do navegador.
   * @param {string|string[]} languages @returns {'en'|'pt-BR'} */
  function detectLocale(languages) {
    const offered = Array.isArray(languages) ? languages : languages.split(',')
      .map((entry, order) => {
        const [language, quality] = entry.trim().split(';q=');
        return { language, quality: quality === undefined ? 1 : Number(quality), order };
      }).filter(entry => entry.quality > 0 && entry.quality <= 1)
      .sort((a, b) => b.quality - a.quality || a.order - b.order).map(entry => entry.language);
    for (const value of offered) {
      const locale = normalizeLocale(value) || (/^pt(?:-[a-z0-9]+)*$/i.test(value.trim()) ? 'pt-BR' : null);
      if (locale) return locale;
    }
    return 'en';
  }

  /** @param {unknown} value @returns {boolean} */
  function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  /**
   * Sobreposição por folha: objetos simples descem recursivamente, enquanto
   * strings e arrays substituem. O catálogo TARS traz só as chaves reescritas,
   * inclusive dentro de subárvores, e o que ele não traz continua vindo do
   * catálogo normal. Nada é mutado: cada nível sobreposto nasce novo.
   * @param {any} base @param {any} overlay @returns {any}
   */
  function mergeEntry(base, overlay) {
    if (!isPlainObject(base) || !isPlainObject(overlay)) return overlay;
    /** @type {Record<string, any>} */
    const merged = {};
    for (const key of new Set([...Object.keys(base), ...Object.keys(overlay)])) {
      merged[key] = Object.hasOwn(overlay, key) ? mergeEntry(base[key], overlay[key]) : base[key];
    }
    return merged;
  }

  /**
   * @param {Record<string, Record<string, any>>} base
   * @param {Record<string, Record<string, any>>} overlay
   * @returns {Record<string, Record<string, any>>}
   */
  function mergeResources(base, overlay) {
    /** @type {Record<string, Record<string, any>>} */
    const merged = {};
    for (const locale of new Set([...Object.keys(base), ...Object.keys(overlay)])) {
      const namespaces = new Set([...Object.keys(base[locale] || {}), ...Object.keys(overlay[locale] || {})]);
      merged[locale] = {};
      for (const namespace of namespaces) {
        merged[locale][namespace] = mergeEntry(base[locale]?.[namespace], overlay[locale]?.[namespace] ?? {});
      }
    }
    return merged;
  }

  /**
   * Catálogos já carregados tornam init síncrono e evitam uma requisição por namespace.
   * Texto puro: o renderer faz o escape de HTML/atributo exatamente uma vez.
   * @param {'en'|'pt-BR'|string} requested
   * @param {Record<string, Record<string, any>>} resources
   * @param {Record<string, Record<string, any>>|null} [tarsResources]
   * @returns {LocaleContext}
   */
  function createLocaleContext(requested, resources, tarsResources = null) {
    const locale = normalizeLocale(requested);
    if (!locale) throw new RangeError('Unsupported locale');
    const loaded = tarsResources ? mergeResources(resources, tarsResources) : resources;
    const instance = engine.createInstance();
    instance.init({
      lng: locale, supportedLngs: SUPPORTED_LOCALES.slice(), fallbackLng: 'en',
      resources: loaded, defaultNS: 'common', ns: Object.keys(loaded.en || {}),
      initAsync: false, interpolation: { escapeValue: false },
      missingInterpolationHandler: () => { throw new Error('Missing interpolation value'); },
      returnNull: false, returnEmptyString: false,
    });
    const formatLocale = locale === 'en' ? 'en-US' : 'pt-BR';
    const t = (key, values) => {
      if (!instance.exists(key, values)) throw new Error('Missing translation: ' + key);
      return String(instance.t(key, values));
    };
    /** Apresentação não derruba a tela: sem a chave, devolve a própria chave
     * (texto de fallback) em vez de propagar o erro ao render. */
    const tSafe = (key, values) => {
      try {
        return t(key, values);
      } catch {
        return key;
      }
    };
    return Object.freeze({
      locale, formatLocale, t, tSafe,
      sarcasmo: tarsResources ? 'tars' : 'desativado',
      number: (value, options) => new Intl.NumberFormat(formatLocale, options).format(value),
      relativeTime: (value, unit) => new Intl.RelativeTimeFormat(formatLocale, { numeric: 'auto' }).format(value, unit),
      compare: new Intl.Collator(formatLocale, { sensitivity: 'base' }).compare,
      parseNumber: (text, options) => parseNumber(text, locale, options),
    });
  }

  /**
   * Gramática explícita: não tenta inferir locale pelo valor digitado. Agrupamento
   * precisa de blocos de três dígitos; notação científica e símbolo monetário não entram.
   * @param {unknown} input @param {'en'|'pt-BR'} locale
   * @param {{grouping?: boolean, signed?: boolean, maxDecimals?: number}} [options]
   * @returns {{ok: true, value: number|null}|{ok: false, value: null}}
   */
  function parseNumber(input, locale, options = {}) {
    const raw = String(input ?? '').trim();
    if (!raw) return { ok: true, value: null };
    const sign = options.signed === false ? '' : '[+−-]?';
    const integer = options.grouping === false ? '\\d+'
      : locale === 'pt-BR' ? '(?:\\d+|\\d{1,3}(?:\\.\\d{3})+)'
        : '(?:\\d+|\\d{1,3}(?:,\\d{3})+)';
    const decimal = locale === 'pt-BR' ? ',' : '\\.';
    const fraction = options.maxDecimals === undefined ? '\\d+' : '\\d{1,' + options.maxDecimals + '}';
    const pattern = new RegExp('^' + sign + integer + (options.maxDecimals === 0 ? '' : '(?:' + decimal + fraction + ')?') + '$');
    if (!pattern.test(raw)) return { ok: false, value: null };
    const normalized = (locale === 'pt-BR' ? raw.replace(/\./g, '').replace(',', '.') : raw.replace(/,/g, '')).replace('−', '-');
    const value = Number(normalized);
    return Number.isFinite(value) ? { ok: true, value } : { ok: false, value: null };
  }

  return { SUPPORTED_LOCALES, normalizeLocale, detectLocale, mergeResources, createLocaleContext };
});

/** @typedef {object} LocaleContext
 * @property {'en'|'pt-BR'} locale
 * @property {'en-US'|'pt-BR'} formatLocale
 * @property {'tars'|'desativado'} sarcasmo
 * @property {(key: string, values?: Record<string, any>) => string} t
 * @property {(key: string, values?: Record<string, any>) => string} tSafe devolve a chave quando falta tradução
 * @property {(value: number, options?: Intl.NumberFormatOptions) => string} number
 * @property {(value: number, unit: Intl.RelativeTimeFormatUnit) => string} relativeTime
 * @property {(left: string, right: string) => number} compare
 * @property {(text: unknown, options?: {grouping?: boolean, signed?: boolean, maxDecimals?: number}) =>
 *   {ok: true, value: number|null}|{ok: false, value: null}} parseNumber
 */
