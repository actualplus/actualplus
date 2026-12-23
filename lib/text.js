'use strict';
// @ts-check
/**
 * text.js — comparação de texto sem acento e sem caixa, fonte única.
 *
 * UMD-lite como `format-shared.js`: `require()` no Node, `<script src>` no
 * navegador (expõe `globalThis.TextFold`). Duas formas, e a diferença é só o que
 * acontece com espaços e pontuação:
 *   - `foldKeepSpaces(v)`: tira acento (marcas combinantes) e caixa; o resto do
 *     texto fica byte a byte, inclusive espaços repetidos, bordas e pontuação.
 *     Serve a quem vai procurar trecho ou mapear posição no original.
 *   - `fold(v)`: o mesmo, mais espaços em sequência viram um e as bordas saem.
 *     Serve a chaves de comparação ("Padaria  Pão" = "padaria pao").
 * Ausente (`null`/`undefined`) vira ''. Maiúscula: `fold(v).toUpperCase()`.
 */
(function (factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    /** @type {any} */ (globalThis).TextFold = api;
  }
})(function createText() {
  'use strict';

  /** Sem acento e sem caixa; espaços e pontuação intactos.
   * @param {unknown} value @returns {string} */
  function foldKeepSpaces(value) {
    return (value === null || value === undefined ? '' : String(value))
      .normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  }

  /** Sem acento e sem caixa, com espaços colapsados e sem as bordas.
   * @param {unknown} value @returns {string} */
  function fold(value) {
    return foldKeepSpaces(value).replace(/\s+/g, ' ').trim();
  }

  return { fold: fold, foldKeepSpaces: foldKeepSpaces };
});
