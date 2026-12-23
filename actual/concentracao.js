'use strict';
// @ts-check
//
// Concentração de gastos — a cauda longa de Housel aplicada ao extrato.
//
// "Poucos eventos respondem pela maior parte do resultado." A pergunta que este
// módulo responde: quantas transações explicam METADE do que você gastou na
// janela, e qual fatia as dez maiores levam. Não é um alerta — é uma leitura de
// forma. Um `n50` baixo (2, 3) diz que o período é feito de poucas decisões
// grandes, e que é nelas que mexer move o ponteiro; um `n50` alto diz que o
// gasto é difuso e nenhum corte isolado resolve.
//
// O universo é EXATAMENTE o de `fetchAvgMonthlySpending` (`_operationalSpendSql`,
// conta BRL on-budget, fora de Xfers, categoria de despesa visível, `amount <
// 0`, mês corrente parcial excluído). Casar o universo é o ponto inteiro: um
// total que não bate com o resto da página vira dúvida sobre qual está certo.

const dates = require('../lib/dates.js');
const { withDb, _operationalSpendSql } = require('./db.js');

// Abaixo destes pisos a forma não significa nada: uma janela de um mês é ruído
// sazonal, e vinte transações não têm cauda para medir.
const MIN_MONTHS = 3;
const MIN_TXNS   = 30;

// Quantas das maiores transações o card detalha. É o mesmo `TOP_N` do
// `top10Share`: o texto do card ("as 10 maiores") e o expansor têm que apontar
// para as MESMAS linhas, senão o número e a lista discordam.
const TOP_N = 10;

/**
 * @param {{ months?: number, referenceDate?: Date, db?: import('better-sqlite3').Database }} [opts]
 * @returns {{
 *   windowMonths: number,
 *   totalTxns: number,
 *   totalCents: number,
 *   n50: number,
 *   n50Share: number,
 *   top10Share: number,
 *   largest: Array<{ date: string, description: string, amount: number }>,
 * } | null}
 *   `null` quando a janela é curta demais (`< MIN_MONTHS`) ou há transações de
 *   menos (`< MIN_TXNS`) ou gasto zero — ausência, nunca zeros. `largest` são as
 *   mesmas `TOP_N` primeiras linhas do `top10Share`, com `amount` em centavos
 *   NEGATIVO (despesa, mesmo sinal das listas do app).
 */
function computeSpendConcentration({ months = 12, referenceDate = new Date(), db } = {}) {
  if (!Number.isFinite(months) || months < MIN_MONTHS) return null;

  const run = (/** @type {import('better-sqlite3').Database} */ _db) => {
    const startDate = dates.abDateInt(dates.monthsAgo(referenceDate, months));
    const endDate   = dates.abDateInt(dates.startOfMonth(referenceDate));

    // `ORDER BY t.amount ASC` = mais negativo primeiro = maior gasto primeiro.
    // A extração carrega só valor/data/id: notas, favorecido e descrição
    // importada são texto e só interessam às TOP_N do expansor — materializá-los
    // para o extrato inteiro era o custo escondido desta consulta.
    const rows = _db.prepare(`
      SELECT t.id AS id, t.date AS date, -t.amount AS cents
      FROM transactions t
      JOIN accounts a ON a.id = t.acct
      JOIN categories c ON t.category = c.id
      JOIN category_groups g ON c.cat_group = g.id
      WHERE t.date >= ? AND t.date < ?
        AND ${_operationalSpendSql(_db)}
        AND t.amount < 0
      ORDER BY t.amount ASC
    `).all(startDate, endDate);

    const totalTxns = rows.length;
    if (totalTxns < MIN_TXNS) return null;

    const amounts = rows.map(r => Number(r.cents));
    const totalCents = amounts.reduce((s, v) => s + v, 0);
    if (totalCents <= 0) return null;

    const half = totalCents / 2;
    let acc = 0;
    let n50 = 0;
    let top10 = 0;
    for (let i = 0; i < totalTxns; i++) {
      acc += amounts[i];
      if (n50 === 0 && acc >= half) n50 = i + 1;
      if (i < TOP_N) top10 += amounts[i];
    }

    // O texto é buscado só para as TOP_N já selecionadas. O `LEFT JOIN payees`
    // continua sendo o mesmo: no schema do Actual `t.description` é a FK do
    // payee, então o nome legível não muda a linha escolhida.
    const top = rows.slice(0, TOP_N);
    const details = top.length
      ? _db.prepare(`
          SELECT t.id AS id, t.notes AS notes,
                 p.name AS payee, t.imported_description AS imported
          FROM transactions t
          LEFT JOIN payees p ON p.id = t.description
          WHERE t.id IN (${top.map(() => '?').join(',')})
        `).all(...top.map(r => r.id))
      : [];
    const detailById = new Map(details.map(r => [r.id, r]));

    const largest = top.map(r => {
      const detail = detailById.get(r.id) || {};
      return {
        date: dates.isoDate(dates.parseAbDate(Number(r.date))),
        description: detail.notes || detail.payee || detail.imported || '',
        amount: -Number(r.cents),
      };
    });

    return {
      windowMonths: months,
      totalTxns,
      totalCents,
      n50,
      n50Share: n50 / totalTxns,
      top10Share: top10 / totalCents,
      largest,
    };
  };

  return db ? run(db) : withDb(run);
}

module.exports = { computeSpendConcentration };
