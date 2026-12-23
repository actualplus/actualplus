'use strict';
// @ts-check
/**
 * bank-logos-shared.js — detecção nome de conta → logo de banco/bandeira de
 * cartão, compartilhada entre email/theme.js (Node) e web/contas.js (browser).
 *
 * UMD-lite como format-shared.js: funciona via `require()` (Node/CommonJS) e
 * via `<script src>` (expõe `globalThis.BankLogos` no browser).
 *
 * Os PNGs correspondentes (RGBA, badge na cor da marca com cantos
 * transparentes) vivem em assets/banks e assets/cards — o e-mail embute
 * base64, o daemon serve em /static/banks|cards. Regerar assets:
 * node scripts/generate-bank-icons.js
 */
(function (factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    /** @type {any} */ (globalThis).BankLogos = api;
  }
})(function () {
  'use strict';

  /** @typedef {{ re: RegExp, file: string, label: string }} LogoMatcher */

  // Ordem importa: a primeira regex que casar vence (ex.: "MP Mastercard"
  // como banco → mercadopago; como bandeira → mastercard).
  /** @type {LogoMatcher[]} */
  var BANK_MATCHERS = [
    { re: /santander/,              file: 'banks/santander.png',   label: 'Santander' },
    { re: /^bb\b|banco do brasil/,  file: 'banks/bb.png',          label: 'Banco do Brasil' },
    { re: /caixa|^cef\b/,           file: 'banks/caixa.png',       label: 'Caixa' },
    { re: /mercado.?pago|^mp\b/,    file: 'banks/mercadopago.png', label: 'Mercado Pago' },
    { re: /nubank|^nu\b/,           file: 'banks/nubank.png',      label: 'Nubank' },
    { re: /ita[uú]/,                file: 'banks/itau.png',        label: 'Itaú' },
    { re: /bradesco/,               file: 'banks/bradesco.png',    label: 'Bradesco' },
    { re: /\binter\b/,              file: 'banks/inter.png',       label: 'Inter' },
    { re: /amex|american.?express/, file: 'banks/amex.png',        label: 'American Express' },
    { re: /bofa|bank.?of.?america/, file: 'banks/bofa.png',        label: 'Bank of America' },
  ];

  // Bandeiras de cartão de crédito. Amex é banco E bandeira — aponta para o
  // mesmo asset, então não há duplicidade visual.
  /** @type {LogoMatcher[]} */
  var CARD_FLAG_MATCHERS = [
    { re: /visa/,                    file: 'cards/visa.png',       label: 'Visa' },
    { re: /master.?card|\bmaster\b|\bmc\b/, file: 'cards/mastercard.png', label: 'Mastercard' },
    { re: /\belo\b/,                 file: 'cards/elo.png',        label: 'Elo' },
    { re: /amex|american.?express/,  file: 'banks/amex.png',       label: 'American Express' },
  ];

  /**
   * @param {LogoMatcher[]} matchers
   * @param {string} name
   * @returns {LogoMatcher | null}
   */
  function _match(matchers, name) {
    var n = (name || '').toLowerCase();
    for (var i = 0; i < matchers.length; i++) {
      if (matchers[i].re.test(n)) return matchers[i];
    }
    return null;
  }

  /** @param {string} name @returns {LogoMatcher | null} */
  function matchBank(name) { return _match(BANK_MATCHERS, name); }

  /** @param {string} name @returns {LogoMatcher | null} */
  function matchCardFlag(name) { return _match(CARD_FLAG_MATCHERS, name); }

  /**
   * Precedência única de logo, compartilhada entre a página Contas (web) e o
   * e-mail (email/theme.js): cartão de crédito tenta a BANDEIRA primeiro —
   * "Cartão Visa A" exibe Visa, como a página Contas exibe — e só cai no banco
   * quando não há bandeira; os demais tipos vão direto para o banco. Antes de
   * existir, o e-mail chamava matchBank sozinho e cartão sem nome de banco
   * caía no badge "?", divergente da tela.
   * @param {string} name
   * @param {string} [accountType]
   * @returns {LogoMatcher | null}
   */
  function matchLogo(name, accountType) {
    if (accountType === 'creditCard')
      return _match(CARD_FLAG_MATCHERS, name) || _match(BANK_MATCHERS, name);
    return _match(BANK_MATCHERS, name);
  }

  return {
    BANK_MATCHERS: BANK_MATCHERS,
    CARD_FLAG_MATCHERS: CARD_FLAG_MATCHERS,
    matchBank: matchBank,
    matchCardFlag: matchCardFlag,
    matchLogo: matchLogo,
  };
});
