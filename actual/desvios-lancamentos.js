'use strict';
// @ts-check

const { flowPerimeterSql } = require('./fluxo.js');
const { isoDate, parseAbDate } = require('../lib/dates.js');

/**
 * Lê as parcelas da categoria na mesma janela e no mesmo perímetro do Plano.
 * O pai do split só fornece metadados vinculados por FK, nunca valor.
 * @param {import('better-sqlite3').Database} db
 * @param {{from: number, to: number, categoryId: string}} window
 */
function lerLancamentosDoRealizado(db, { from, to, categoryId }) {
  const { joins, where } = flowPerimeterSql(db);
  const columns = new Set(db.prepare('PRAGMA table_info(transactions)').all().map(column => column.name));
  const optional = (alias, column) => columns.has(column) ? `${alias}.${column}` : 'NULL';
  const parent = optional('t', 'parent_id');
  const payeeColumns = db.prepare('PRAGMA table_info(payees)').all();
  const livePayee = payeeColumns.some(column => column.name === 'tombstone') ? 'AND p.tombstone = 0' : '';
  const mapsPayee = db.prepare('PRAGMA table_info(payee_mapping)').all().length > 0;
  const payee = "COALESCE(NULLIF(t.description, ''), pai.description)";
  const payeeId = mapsPayee ? `COALESCE(pm.targetId, ${payee})` : payee;
  const rows = db.prepare(`
    SELECT t.id AS lancamentoId, ${parent} AS paiId, pai.id AS paiVerificadoId,
      t.date AS data, a.id AS contaId, a.name AS conta,
      COALESCE(-t.amount, 0) AS contribuicaoCentavos, t.amount IS NULL AS valorIndisponivel,
      ${payeeId} AS favorecidoId, p.name AS favorecido,
      NULLIF(${optional('t', 'schedule')}, '') AS agenda,
      NULLIF(${optional('pai', 'schedule')}, '') AS agendaPai,
      COALESCE(NULLIF(${optional('t', 'financial_id')}, ''),
        NULLIF(${optional('pai', 'financial_id')}, '')) IS NOT NULL AS importado
    FROM transactions t
    ${joins}
    LEFT JOIN transactions pai ON pai.id = ${parent} AND pai.acct = t.acct AND pai.tombstone = 0 AND pai.isParent = 1
    ${mapsPayee ? `LEFT JOIN payee_mapping pm ON pm.id = ${payee}` : ''}
    LEFT JOIN payees p ON p.id = ${payeeId} ${livePayee}
    WHERE ${where} AND c.id = ? AND g.id IS NOT NULL AND t.date >= ? AND t.date < ?
  `).all(categoryId, from, to);
  return rows.map(row => ({ ...row, data: isoDate(parseAbDate(row.data)) }));
}

module.exports = { lerLancamentosDoRealizado };
