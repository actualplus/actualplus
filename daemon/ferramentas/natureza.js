'use strict';
// @ts-check
// Vocabulário da natureza de um valor publicado pelas ferramentas MCP. Sem regra financeira:
// quem chama decide a natureza.

const NATUREZAS = Object.freeze(['observed', 'budgeted', 'scheduled', 'estimated', 'target_derived', 'simulated', 'unavailable']);

/**
 * Valor com a sua natureza. Sem valor, a natureza é `unavailable` e o motivo é publicado.
 * @param {number|null|undefined} valor
 * @param {string} natureza  uma de `NATUREZAS`
 * @param {string} [motivo]  por que não há valor
 * @returns {{valor: number|null, natureza: string, motivo?: string}}
 */
function comNatureza(valor, natureza, motivo = 'sem_dado') {
  if (!NATUREZAS.includes(natureza)) throw new Error(`natureza desconhecida: ${natureza}; use uma de ${NATUREZAS.join(', ')}`);
  if (valor === null || valor === undefined) return { valor: null, natureza: 'unavailable', motivo };
  return { valor, natureza };
}

module.exports = { NATUREZAS, comNatureza };
