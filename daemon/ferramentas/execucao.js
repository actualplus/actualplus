'use strict';
// @ts-check
// Caminho de execução das ferramentas, o mesmo no MCP e no Pergunte: escopo somente
// leitura e prazo por chamada; o executor do catálogo ainda tem os argumentos validados.

const C = require('./comum.js');
const { runReadOnlyDomain } = require('../../lib/db.js');

/**
 * Nenhuma consulta pode criar/migrar o banco local, importar legado ou escrever
 * domínio: `run` e todas as fontes que ele lê rodam no escopo de leitura.
 * @template T @param {() => Promise<T>} run @returns {Promise<T>}
 */
async function executarSomenteLeitura(run) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(C.toolError('timeout: a leitura demorou demais; tente um período menor')), C.CALL_TIMEOUT_MS);
  });
  try { return await runReadOnlyDomain(() => Promise.race([run(), timeout])); }
  finally { clearTimeout(timer); }
}

/**
 * Executor do catálogo com os argumentos conferidos contra o esquema publicado no canal.
 * @param {{schema: any, run: (sources: any, args: any) => Promise<any>, sources: any, args: any}} call
 */
async function executarDoCatalogo({ schema, run, sources, args }) {
  C.validateArgs(schema, args);
  return executarSomenteLeitura(() => run(sources, args));
}

module.exports = { executarSomenteLeitura, executarDoCatalogo };
