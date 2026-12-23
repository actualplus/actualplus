'use strict';
// @ts-check
// Leituras do razão para o fechamento de mês. O perímetro é o do realizado
// (`flowPerimeterSql`), o mesmo de `resumo_mes`: a fotografia e o estado atual usam a
// mesma consulta. Nome de favorecido, nota e descrição nunca são lidos.

const { classifyEntry } = require('./classificacao.js');
const { flowPerimeterSql, monthWindow } = require('./fluxo.js');
const { isTransferGroup } = require('../lib/utils.js');

/**
 * @typedef {{id: string, data: number, contaId: string, categoriaOrigemId: string|null,
 *   categoriaId: string|null, grupoId: string|null, tipo: 'receita'|'despesa',
 *   valor: number}} Linha
 * @typedef {{id: string, data: number, contaId: string, categoriaOrigemId: string|null,
 *   categoriaId: string|null, grupoId: string|null, valor: number, apagado: boolean,
 *   dividido: boolean, transferencia: boolean, grupoDeTransferencia: boolean}} Estado
 * @typedef {{id: string, categoriaId: string|null, grupoId: string|null, receita: 0|1,
 *   transferencia: 0|1}} Categoria
 *   para o id gravado num lançamento: a categoria e o grupo resolvidos e os indicadores
 */

/** Lançamentos do perímetro no mês inteiro.
 * @param {import('better-sqlite3').Database} db @param {string} mes @returns {Linha[]} */
function lerLinhasDoMes(db, mes) {
  const { from, to } = monthWindow(mes, new Date());
  const { joins, where } = flowPerimeterSql(db);
  const rows = /** @type {any[]} */ (db.prepare(`
    SELECT t.id, t.date AS data, t.acct AS contaId, t.category AS categoriaOrigemId,
      c.id AS categoriaId, g.id AS grupoId, g.is_income AS isIncome, t.amount AS valor
    FROM transactions t
    ${joins}
    WHERE ${where} AND t.date >= ? AND t.date < ?
  `).all(from, to));
  return rows.map(({ isIncome, ...row }) => ({
    ...row,
    categoriaId: row.grupoId ? row.categoriaId : null,
    tipo: classifyEntry({ isIncome: row.grupoId ? isIncome : null }) === 'receita'
      ? 'receita' : 'despesa',
  }));
}

/** Configuração vigente de todo id que um lançamento pode ter gravado.
 * @param {import('better-sqlite3').Database} db @returns {Categoria[]} */
function lerConfiguracao(db) {
  const rows = /** @type {any[]} */ (db.prepare(`
    SELECT k.id, c.id AS categoriaId, g.id AS grupoId, g.is_income AS isIncome, g.name AS grupo
    FROM (SELECT id FROM categories UNION SELECT id FROM category_mapping) k
    LEFT JOIN category_mapping cm ON cm.id = k.id
    LEFT JOIN categories c ON c.id = COALESCE(cm.transferId, k.id) AND c.tombstone = 0
    LEFT JOIN category_groups g ON g.id = c.cat_group AND g.tombstone = 0
    ORDER BY k.id
  `).all());
  return rows.map(({ id, categoriaId, grupoId, isIncome, grupo }) => ({
    id,
    categoriaId: grupoId ? categoriaId : null,
    grupoId,
    receita: classifyEntry({ isIncome }) === 'receita' ? 1 : 0,
    transferencia: grupo && isTransferGroup(grupo) ? 1 : 0,
  }));
}

/** Linhas do mês e configuração no mesmo instante do razão.
 * @param {import('better-sqlite3').Database} db @param {string} mes
 * @returns {{linhas: Linha[], configuracao: Categoria[]}} */
function lerFotografia(db, mes) {
  return db.transaction(() => ({
    linhas: lerLinhasDoMes(db, mes), configuracao: lerConfiguracao(db),
  }))();
}

/** Estado atual, fora de qualquer perímetro, dos lançamentos que saíram dele.
 * @param {import('better-sqlite3').Database} db @param {string[]} ids
 * @returns {Map<string, Estado>} */
function lerEstados(db, ids) {
  const rows = /** @type {any[]} */ (db.prepare(`
    SELECT t.id, t.date AS data, t.acct AS contaId, t.category AS categoriaOrigemId,
      c.id AS categoriaId, g.id AS grupoId, g.name AS grupo, t.amount AS valor,
      t.tombstone AS apagado, t.isParent AS dividido, t.transferred_id AS par
    FROM transactions t
    LEFT JOIN category_mapping cm ON cm.id = t.category
    LEFT JOIN categories c ON c.id = COALESCE(cm.transferId, t.category) AND c.tombstone = 0
    LEFT JOIN category_groups g ON g.id = c.cat_group AND g.tombstone = 0
    WHERE t.id IN (SELECT value FROM json_each(?))
  `).all(JSON.stringify(ids)));
  return new Map(rows.map(({ grupo, par, apagado, dividido, ...row }) => [row.id, {
    ...row,
    categoriaId: row.grupoId ? row.categoriaId : null,
    apagado: Boolean(apagado),
    dividido: Boolean(dividido),
    transferencia: Boolean(par),
    grupoDeTransferencia: Boolean(grupo && isTransferGroup(grupo)),
  }]));
}

/** @param {import('better-sqlite3').Database} db @returns {Map<string, string>} id → nome */
function lerNomesDeCategorias(db) {
  const rows = /** @type {any[]} */ (db.prepare('SELECT id, name FROM categories').all());
  return new Map(rows.map(row => [row.id, row.name]));
}

/** Todo favorecido, inclusive excluído: os eventos podem citar os antigos.
 * @param {import('better-sqlite3').Database} db
 * @returns {Map<string, boolean>} id → é de transferência */
function lerFavorecidos(db) {
  const rows = /** @type {any[]} */ (db.prepare('SELECT id, transfer_acct AS par FROM payees')
    .all());
  return new Map(rows.map(row => [row.id, Boolean(row.par)]));
}

module.exports = {
  lerLinhasDoMes, lerFotografia, lerEstados, lerNomesDeCategorias, lerFavorecidos,
};
