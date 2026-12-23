'use strict';
// @ts-check
// Renda de referência do mês EM ANDAMENTO: mediana da receita (recorrente, se
// configurada) dos meses FECHADOS anteriores. Decisão de 06/09/2026 (PLAN.md
// "Big4 — renda de referência durante o mês", commit bcbb51a): a razão do mês
// parcial não pode oscilar conforme a receita entra — o denominador só muda no
// dia 1. Mês fechado usa a receita realizada, nunca a mediana.
//
// Vive fora de `actual/big4.js` porque três consumidores precisam da MESMA
// mediana: o Big4 (e-mail + histórico), o relatório mensal (`actual/insights.js`,
// percentuais dos pilares no mês parcial) e a página Plano (denominador exibido).

const dates = require('../lib/dates.js');
const { flowPerimeterSql } = require('./fluxo.js');

/** @param {Date} referenceDate @param {number} monthsAgo */
function _monthAt(referenceDate, monthsAgo) {
  return new Date(referenceDate.getFullYear(), referenceDate.getMonth() - monthsAgo, 1);
}

/** Soma do líquido dos extraordinários do mês cujo crédito (mesmo valor) caiu numa categoria selecionada.
 * @param {import('better-sqlite3').Database} db @param {string} month
 * @param {Set<string>} names @param {{liquido: number}[]} items */
function _extraordinaryInCategories(db, month, names, items) {
  if (!items.length) return 0;
  const start = Number(`${month.replace('-', '')}01`);
  const next = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1);
  const end = Number(`${next.getFullYear()}${String(next.getMonth() + 1).padStart(2, '0')}01`);
  const { joins, where } = flowPerimeterSql(db);
  const credits = db.prepare(`
    SELECT t.amount AS amount FROM transactions t
    ${joins}
    WHERE ${where} AND g.is_income = 1 AND t.date >= ? AND t.date < ?
      AND t.amount > 0 AND c.name IN (${[...names].map(() => '?').join(',') || "''"})
  `).all(start, end, ...names).map(row => row.amount);
  let total = 0;
  for (const item of items) {
    const at = credits.indexOf(item.liquido);
    if (at < 0) continue;
    credits.splice(at, 1);
    total += item.liquido;
  }
  return total;
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {{ recurringIncomeCategories?: string[] }} cfg
 * @param {Date} referenceDate
 * @param {{ income: any }} currentReport
 * @param {(month: string) => any} readReport  relatório de um mês fechado
 * @returns {{ amount: number, source: 'median'|'forecast'|'unavailable', months: number, recurring: boolean,
 *   samples: Array<{month: string, amount: number}> }}  `samples`: os meses lidos e o valor de cada um
 */
function referenceIncomeFor(db, cfg, referenceDate, currentReport, readReport) {
  const firstDate = db.prepare('SELECT MIN(date) AS date FROM transactions WHERE tombstone = 0').get()?.date;
  const firstMonth = firstDate ? dates.monthKey(dates.parseAbDate(firstDate)) : null;
  const recurring = new Set(cfg.recurringIncomeCategories || []);
  const samples = [];
  for (let i = 6; i >= 1; i--) {
    const month = dates.monthKey(_monthAt(referenceDate, i));
    // O primeiro mês importado pode estar incompleto. Não invente zero anterior.
    if (!firstMonth || month <= firstMonth) continue;
    const report = readReport(month);
    // A mesma base do mês fechado: o que a folha desconta antes do crédito volta à amostra e o
    // extraordinário (PLR, 13º) sai dela. Com categorias recorrentes, só sai o extraordinário cujo
    // crédito caiu numa delas: o creditado em outra categoria já ficou de fora da soma.
    const payroll = report.income.payroll;
    const regular = payroll?.state === 'regular';
    const hidden = payroll?.regularGap ?? 0;
    const extraordinary = !regular ? 0 : recurring.size
      ? _extraordinaryInCategories(db, month, recurring, payroll.extraordinary ?? [])
      : payroll.extraordinaryNet ?? 0;
    const base = recurring.size
      ? report.income.categories.reduce((sum, category) =>
        sum + (recurring.has(category.name) ? category.received : 0), 0) + hidden
      : report.income.receivedRaw + hidden;
    samples.push({ month, amount: base - extraordinary });
  }
  if (samples.length >= 3) {
    const sorted = samples.map(sample => sample.amount).sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const amount = Math.round(sorted.length % 2
      ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2);
    return { amount, source: 'median', months: samples.length, recurring: recurring.size > 0, samples };
  }
  const income = currentReport.income;
  const forecast = income.source === 'tracking-budget' || income.source === 'received-plus-schedules';
  return {
    amount: forecast ? income.effective : 0,
    source: forecast ? 'forecast' : 'unavailable',
    months: samples.length,
    recurring: recurring.size > 0,
    samples,
  };
}

module.exports = { referenceIncomeFor };
