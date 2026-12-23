'use strict';
// @ts-check
// Escopo assíncrono de consulta somente leitura (as ferramentas MCP). Dentro dele nada cria,
// migra, grava, conecta nem sincroniza, e o detalhe de um erro não vai para o log. Telas e
// daemon seguem no comportamento normal, inclusive no mesmo processo.
//
// Módulo sem dependências: `lib/utils.js` o consulta e `lib/db.js` depende de `lib/utils.js`.

const { AsyncLocalStorage } = require('node:async_hooks');

const scope = new AsyncLocalStorage();

/** Roda `fn` no escopo somente leitura. @template T @param {() => T} fn @returns {T} */
function runReadOnlyDomain(fn) { return scope.run(true, fn); }

/** @returns {boolean} */
function isReadOnlyDomain() { return scope.getStore() === true; }

module.exports = { runReadOnlyDomain, isReadOnlyDomain };
