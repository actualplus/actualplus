'use strict';
// @ts-check
//
// Índices do BCB (SGS) que a correção de empréstimo precisa, no formato de
// `actual/correcao-divida.js`. Índice que falha ao baixar fica ausente: o período espera.

const client = require('../integrations/bcb/client.js');
const dates = require('../lib/dates.js');

/** Código SGS e formato de cada índice. */
const SOURCES = Object.freeze({
  ipca: { code: 433, kind: 'mensal' },
  inpc: { code: 188, kind: 'mensal' },
  tr: { code: 226, kind: 'datado' },
  poupanca: { code: 196, kind: 'datado' },
  cdi: { code: 4389, kind: 'diario' },
  selic: { code: 432, kind: 'diario' },
});
const LOOKBACK_DAYS = 70;
// Folga após a data-base: série diária precisa de observação posterior (fim de semana/feriado).
const LOOKAHEAD_DAYS = 7;

/**
 * @param {{keys: Iterable<string>, from: string, to: string, today?: string,
 *   fetchSeries?: (code: number, opts: {start: string, end: string}) => Promise<Array<{refDate: string, value: number}>>,
 *   onWarning?: (message: string) => void}} input
 * @returns {Promise<import('./correcao-divida.js').Indices>}
 */
async function loadIndices({ keys, from, to, today = dates.isoDate(), fetchSeries = client.fetchSgsSeries, onWarning = () => {} }) {
  /** @type {import('./correcao-divida.js').Indices} */
  const indices = { mensal: {}, datado: {}, diario: {} };
  const start = dates.addDays(from, -LOOKBACK_DAYS);
  const ahead = dates.addDays(to, LOOKAHEAD_DAYS);
  const end = ahead < today ? ahead : (today > to ? today : to);
  for (const key of new Set(keys)) {
    const source = SOURCES[/** @type {keyof typeof SOURCES} */ (key)];
    if (!source) continue;
    try {
      const points = await fetchSeries(source.code, { start, end });
      /** @type {Record<string, number>} */
      const series = {};
      for (const { refDate, value } of points) {
        series[source.kind === 'mensal' ? refDate.slice(0, 7) : refDate] = value / 100;
      }
      indices[source.kind][key] = series;
    } catch (error) {
      onWarning(`Índice ${key} indisponível no BCB: ${/** @type {Error} */ (error).message}`);
    }
  }
  return indices;
}

module.exports = { loadIndices, SOURCES };
