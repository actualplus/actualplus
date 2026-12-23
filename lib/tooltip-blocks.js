/* tooltip-blocks.js — tooltip em três blocos: composição, resultado e notas.
 *
 * Módulo UMD puro (require no Node, `globalThis.TooltipBlocks` no navegador),
 * como lib/format-shared.js e lib/installments-text.js. Não conhece rótulo
 * nenhum: os textos chegam prontos dos locales, uma linha por parcela.
 *
 * Regra de montagem: só linha ausente (`null`, `undefined` ou string vazia) é
 * descartada. Zero é dado e continua na saída ("R$ 0,00"), e indisponível
 * nunca vira zero — quem monta a linha decide o texto.
 */
(function (factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else /** @type {any} */ (globalThis).TooltipBlocks = api;
}(function () {
  'use strict';

  /** @param {unknown} line @returns {boolean} */
  function _present(line) {
    if (line == null) return false;
    return typeof line !== 'string' || line.length > 0;
  }

  /**
   * Junta as linhas de cada bloco e separa blocos não vazios por uma linha em
   * branco. Bloco sem nenhuma linha não deixa separador para trás.
   * @param {{composition?: any[], result?: any[], notes?: any[]}} blocks
   * @returns {string}
   */
  function tooltipText(blocks) {
    const sections = [blocks?.composition, blocks?.result, blocks?.notes]
      .map(lines => (lines || []).filter(_present).map(line => String(line)))
      .filter(lines => lines.length > 0)
      .map(lines => lines.join('\n'));
    return sections.join('\n\n');
  }

  return { tooltipText };
}));
