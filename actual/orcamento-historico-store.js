'use strict';
// @ts-check
// Persistência do histórico de revisões do orçamento (migração 018). Só insere; o último estado
// é lido e as revisões entram na mesma transação. A leitura no escopo somente leitura usa a
// conexão read-only de `lib/db.js`.

const { getDb } = require('../lib/db.js');

/**
 * @typedef {'tracking'|'envelope'} Modo
 * @typedef {{orcamento: string, modo: Modo}} Serie
 * @typedef {{mes: string, categoriaId: string, valor: number|null}} Par
 * @typedef {Par & {origem: 'inicial'|'alteracao'}} Revisao
 * @typedef {{sequencia: number, valor: number|null, observadoEm: string,
 *   origem: 'inicial'|'alteracao'}} Registro
 * @typedef {{iniciada: boolean, ultimos: Par[]}} Estado
 */

/** @param {import('better-sqlite3').Database} database @param {Serie} serie
 * @returns {string|null} */
function primeiraCaptura(database, { orcamento, modo }) {
  const row = /** @type {{inicio: string}|undefined} */ (database.prepare(`SELECT
    primeira_captura_em AS inicio FROM orcamento_revisoes_series
    WHERE orcamento = ? AND modo = ?`).get(orcamento, modo));
  return row?.inicio ?? null;
}

/** @param {import('better-sqlite3').Database} database @param {Serie} serie
 * @returns {Par[]} último registro de cada par */
function ultimosPares(database, { orcamento, modo }) {
  return /** @type {Par[]} */ (database.prepare(`SELECT mes, categoria_id AS categoriaId, valor
    FROM orcamento_revisoes WHERE sequencia IN (SELECT MAX(sequencia) FROM orcamento_revisoes
      WHERE orcamento = ? AND modo = ? GROUP BY mes, categoria_id)`).all(orcamento, modo));
}

/** @param {import('better-sqlite3').Database} database
 * @param {Serie & {observadoEm: string}} captura
 * @param {(estado: Estado) => Revisao[]|null} planejar */
function gravar(database, { orcamento, modo, observadoEm }, planejar) {
  const serie = { orcamento, modo };
  const revisoes = planejar({ iniciada: primeiraCaptura(database, serie) !== null,
    ultimos: ultimosPares(database, serie) });
  if (!revisoes) return null;
  database.prepare(`INSERT OR IGNORE INTO orcamento_revisoes_series(orcamento, modo,
    primeira_captura_em) VALUES (?, ?, ?)`).run(orcamento, modo, observadoEm);
  const inserir = database.prepare(`INSERT INTO orcamento_revisoes(orcamento, modo, mes,
    categoria_id, valor, observado_em, origem)
    VALUES (@orcamento, @modo, @mes, @categoriaId, @valor, @observadoEm, @origem)`);
  for (const revisao of revisoes) inserir.run({ ...revisao, orcamento, modo, observadoEm });
  return revisoes.length;
}

/** @param {{db?: import('better-sqlite3').Database}} [options] */
function createHistoricoStore({ db } = {}) {
  const conexao = () => db ?? getDb();

  /**
   * Entrega o estado gravado a `planejar` e insere o que ele devolver, tudo numa transação.
   * @param {Serie & {observadoEm: string}} captura
   * @param {(estado: Estado) => Revisao[]|null} planejar `null` não grava nada
   * @returns {number|null} revisões gravadas
   */
  function registrar(captura, planejar) {
    const database = conexao();
    return database.transaction(() => gravar(database, captura, planejar)).immediate();
  }

  /**
   * Série de um mês do orçamento, por categoria e na ordem das observações.
   * A chave da série é o `groupId` do orçamento, não o nome: com o orçamento configurado por
   * nome, `resolverOrcamento` devolve o `groupId` entre as `chaves` se a pasta dele está em
   * `dataDir`. Sem `budgetId` nem nome, a chave é `local`.
   * @param {string} orcamento chave da série @param {Modo} modo @param {string} mes YYYY-MM
   * @returns {{primeiraCaptura: string|null,
   *   categorias: {categoriaId: string, revisoes: Registro[]}[]}}
   */
  function serie(orcamento, modo, mes) {
    const database = conexao();
    const rows = /** @type {(Registro & {categoriaId: string})[]} */ (database.prepare(`SELECT
      categoria_id AS categoriaId, sequencia, valor, observado_em AS observadoEm, origem
      FROM orcamento_revisoes WHERE orcamento = ? AND modo = ? AND mes = ?
      ORDER BY categoria_id, sequencia`).all(orcamento, modo, mes));
    /** @type {Map<string, Registro[]>} */
    const porCategoria = new Map();
    for (const { categoriaId, ...registro } of rows) {
      const revisoes = porCategoria.get(categoriaId) ?? [];
      porCategoria.set(categoriaId, [...revisoes, registro]);
    }
    return { primeiraCaptura: primeiraCaptura(database, { orcamento, modo }),
      categorias: [...porCategoria].map(([categoriaId, revisoes]) =>
        ({ categoriaId, revisoes })) };
  }

  return { registrar, serie };
}

module.exports = { createHistoricoStore, historicoStore: createHistoricoStore() };
