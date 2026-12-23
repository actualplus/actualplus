'use strict';
// @ts-check
//
// Tendência de gasto — "wealth is what you don't see" pelo avesso.
//
// Housel: o estilo de vida sobe devagar e sem alarme, e cada aumento vira o novo
// piso. Um mês caro isolado não é isso; uma inclinação sustentada é. Este módulo
// ajusta uma reta (mínimos quadrados) à despesa operacional mensal e aos custos
// fixos, e devolve a inclinação em reais/mês e a variação percentual da reta ao
// longo da janela. **Fixos é o número que importa** — é a catraca: o que sobe em
// fixo raramente volta a descer.
//
// Universo: o mesmo de `computeFixedRatio`/`fetchAvgMonthlySpending`
// (`_operationalSpendSql`), para o total bater com Rigidez e taxa de poupança.

const config = require('../config/config.js');
const dates = require('../lib/dates.js');
const { withDb, _operationalSpendSql } = require('./db.js');
const { resolveCategories } = require('./categories.js');

// Menos de seis meses de história é ruído sazonal, não tendência.
const MIN_MONTHS = 6;

/** Inclinação da reta de mínimos quadrados de `ys` contra x = 0..n-1. */
function _slope(ys) {
  const n = ys.length;
  const xbar = (n - 1) / 2;
  const ybar = ys.reduce((sum, value) => sum + value, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - xbar) * (ys[i] - ybar);
    den += (i - xbar) ** 2;
  }
  return den === 0 ? 0 : num / den;
}

/**
 * @param {number[]} ys  série mensal em centavos, do mês mais antigo ao mais recente
 * @returns {{ slopePerMonth: number, pctVsFirst: number|null }|null}
 */
function _trend(ys) {
  if (ys.length < 2) return null;
  const n = ys.length;
  const slope = _slope(ys);
  const xbar = (n - 1) / 2;
  const ybar = ys.reduce((sum, value) => sum + value, 0) / n;
  const fitFirst = ybar + slope * (0 - xbar);
  const fitLast = ybar + slope * (n - 1 - xbar);
  return {
    slopePerMonth: Math.round(slope),
    // Variação da RETA (não dos pontos) do primeiro ao último mês, como fração
    // do valor inicial ajustado. `null` quando a reta parte de zero ou negativo.
    pctVsFirst: fitFirst > 0 ? (fitLast - fitFirst) / fitFirst : null,
  };
}

/** Soma de despesa por YYYYMM na janela, já como array denso do mais antigo ao mais recente. */
function _monthlySeries(db, startDate, endDate, extraWhere = '', params = []) {
  const rows = db.prepare(`
    SELECT (t.date / 100) AS ym, SUM(-t.amount) AS cents
    FROM transactions t
    JOIN accounts a ON a.id = t.acct
    JOIN categories c ON t.category = c.id
    JOIN category_groups g ON c.cat_group = g.id
    WHERE t.date >= ? AND t.date < ?
      AND ${_operationalSpendSql(db)}
      AND t.amount < 0
      ${extraWhere}
    GROUP BY ym
    ORDER BY ym
  `).all(startDate, endDate, ...params);
  const byYm = new Map(rows.map(r => [Number(r.ym), Number(r.cents)]));

  // Enumera os meses da janela e preenche zeros — mês ausente não pode virar
  // buraco na regressão.
  const first = Math.floor(startDate / 100);
  const lastExclusive = Math.floor(endDate / 100);
  /** @type {Array<{ym:number, cents:number}>} */
  const dense = [];
  let y = Math.floor(first / 100);
  let m = first % 100;
  while (y * 100 + m < lastExclusive) {
    const ym = y * 100 + m;
    dense.push({ ym, cents: byYm.get(ym) || 0 });
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  // Corta a corrida inicial de meses zerados (antes de a conta ter histórico).
  let start = 0;
  while (start < dense.length && dense[start].cents === 0) start++;
  return dense.slice(start);
}

/**
 * @param {{ months?: number, referenceDate?: Date, db?: import('better-sqlite3').Database }} [opts]
 * @returns {{
 *   monthsUsed: number,
 *   operational: { slopePerMonth: number, pctVsFirst: number|null },
 *   fixed: { slopePerMonth: number, pctVsFirst: number|null }|null,
 * } | null}
 *   `null` quando restam menos de `MIN_MONTHS` meses com dado depois do corte.
 */
function computeSpendTrend({ months = 18, referenceDate = new Date(), db } = {}) {
  const run = (/** @type {import('better-sqlite3').Database} */ _db) => {
    const startDate = dates.abDateInt(dates.monthsAgo(referenceDate, months));
    const endDate   = dates.abDateInt(dates.startOfMonth(referenceDate));

    const opSeries = _monthlySeries(_db, startDate, endDate);
    if (opSeries.length < MIN_MONTHS) return null;
    const operational = _trend(opSeries.map(p => p.cents));
    if (!operational) return null;

    // Fixos sobre a MESMA janela recortada, para as duas retas serem comparáveis.
    // Nome VIVO do orçamento: a configuração guarda `{id, rotulo, tipo}` e a
    // query compara com `g.name`/`c.name` (ver actual/categories.js).
    const fixedCats = resolveCategories(_db, config.actualBudget).fixedNames;
    let fixed = null;
    if (fixedCats.length > 0) {
      const ph = fixedCats.map(() => '?').join(',');
      const fixedSeriesFull = _monthlySeries(
        _db, startDate, endDate,
        `AND (g.name IN (${ph}) OR c.name IN (${ph}))`,
        [...fixedCats, ...fixedCats],
      );
      // Realinha à MESMA janela recortada da série operacional (mesmo mês inicial).
      const fixedByYm = new Map(fixedSeriesFull.map(p => [p.ym, p.cents]));
      const aligned = opSeries.map(p => fixedByYm.get(p.ym) ?? 0);
      fixed = aligned.some(v => v > 0) ? _trend(aligned) : null;
    }

    return { monthsUsed: opSeries.length, operational, fixed };
  };
  return db ? run(db) : withDb(run);
}

module.exports = { computeSpendTrend };
