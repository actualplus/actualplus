'use strict';
// @ts-check
//
// Horizonte longo — Housel: a força dos juros compostos é o retorno bom
// sustentado por muito tempo, e o dividendo do dinheiro é o controle do tempo.
//
// Projeta o patrimônio a ~10 anos mantendo o ALVO DE APORTE do mês
// (Investimentos + Reserva: o maior entre o piso percentual e o agendado, o mesmo
// número que o Plano julga e a folga diária reserva) e uma taxa de retorno real
// configurável (`plano.expectedRealReturn`, decimal, default 0). Com retorno 0 a
// projeção é acumulação pura — sem precisão inventada. É uma EXTRAPOLAÇÃO de
// poucos meses de histórico, não uma promessa: a faixa devolvida é
// sensibilidade às premissas (aporte ±20%, retorno ±2 p.p.), não um intervalo
// estatístico — o sistema não tem variância de aporte nem de retorno.

/** Composição mês a mês: v = v·(1 + r/12) + aporte. */
function _project(nwCents, aporteCents, annualReturn, months) {
  const rMonthly = annualReturn / 12;
  let v = nwCents;
  for (let i = 0; i < months; i++) v = v * (1 + rMonthly) + aporteCents;
  return v;
}

/**
 * @param {{ netWorthCents?: number, expectedRealReturn?: number, years?: number,
 *           monthlyAporteCents?: number }} [opts]
 *   `monthlyAporteCents` é o alvo de aporte do mês, em centavos, lido do
 *   relatório mensal (`investimento.budgeted + reserva.budgeted`).
 * @returns {{
 *   years: number, months: number,
 *   monthlyAporteCents: number, realReturn: number,
 *   endValueCents: number, bandLowCents: number, bandHighCents: number,
 * } | null}
 *   `null` sem patrimônio positivo, ou sem aporte E sem retorno (a projeção
 *   seria uma linha reta no valor atual — nada a dizer).
 */
function computeLongHorizon({
  netWorthCents, expectedRealReturn = 0, years = 10, monthlyAporteCents = 0,
} = {}) {
  const nw = Number(netWorthCents);
  if (!(nw > 0)) return null;
  const r = Number(expectedRealReturn) || 0;
  const monthlyAporte = Number(monthlyAporteCents) || 0;
  if (!(monthlyAporte > 0) && !(r > 0)) return null;

  const months = Math.round(years * 12);
  // Retorno só vira fonte de incerteza quando é premissa (> 0). Com r = 0 a
  // faixa é aporte ±20%, simétrica.
  const rSpread = r > 0 ? 0.02 : 0;
  const mid  = _project(nw, monthlyAporte, r, months);
  const low  = _project(nw, monthlyAporte * 0.8, Math.max(0, r - rSpread), months);
  const high = _project(nw, monthlyAporte * 1.2, r + rSpread, months);

  return {
    years,
    months,
    monthlyAporteCents: Math.round(monthlyAporte),
    realReturn: r,
    endValueCents: Math.round(mid),
    bandLowCents: Math.round(Math.max(0, low)),
    bandHighCents: Math.round(high),
  };
}

module.exports = { computeLongHorizon };
