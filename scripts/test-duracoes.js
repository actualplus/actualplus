'use strict';
// @ts-check
// Reporter do `node --test` que grava a duração de cada arquivo de teste: { "<nome>.test.js": ms },
// a soma dos testes do nível 0 (inclui os hooks do arquivo). `test-subset.js` o liga com
// TEST_DURACOES_GRAVAR=<arquivo>; as durações pesam a divisão em fatias (scripts/test-fatia.js).
const path = require('node:path');

/** @param {AsyncIterable<{ type: string, data: any }>} eventos */
module.exports = async function* duracoes(eventos) {
  /** @type {Record<string, number>} */
  const soma = {};
  for await (const { type, data } of eventos) {
    if ((type !== 'test:pass' && type !== 'test:fail') || data?.nesting !== 0 || !data.file) continue;
    const nome = path.basename(data.file);
    soma[nome] = (soma[nome] ?? 0) + (Number(data.details?.duration_ms) || 0);
  }
  const ordenado = Object.keys(soma).sort().map(n => [n, Math.round(soma[n])]);
  yield `${JSON.stringify(Object.fromEntries(ordenado))}\n`;
};
