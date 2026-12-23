'use strict';
// @ts-check
// Persistência da fotografia do mês fechado (migração 017). Cabeçalho, linhas e configuração
// entram na mesma transação; o que já existe nunca é regravado. A leitura no escopo somente leitura
// usa a conexão read-only de `lib/db.js`.

const { getDb } = require('../lib/db.js');

/**
 * @typedef {{orcamento: string, mes: string, versaoFormato: number, capturadoEm: string,
 *   dataCorte: string, origem: 'regular'|'tardia', receita: number, despesa: number,
 *   impressao: string}} Cabecalho
 * @typedef {import('./fechamento-mes-leitura.js').Linha} Linha
 * @typedef {import('./fechamento-mes-leitura.js').Categoria} Categoria
 * @typedef {{linhas: Linha[], configuracao: Categoria[]}} Conteudo
 */

/** @param {import('better-sqlite3').Database} database
 * @param {Cabecalho} cabecalho @param {Conteudo} conteudo */
function inserir(database, cabecalho, { linhas, configuracao }) {
  const { changes } = database.prepare(`INSERT OR IGNORE INTO fechamentos_mes(orcamento, mes,
    versao_formato, capturado_em, data_corte, origem, receita, despesa, impressao)
    VALUES (@orcamento, @mes, @versaoFormato, @capturadoEm, @dataCorte, @origem, @receita,
      @despesa, @impressao)`).run(cabecalho);
  if (!changes) return false;
  const linha = database.prepare(`INSERT INTO fechamentos_mes_linhas(orcamento, mes,
    lancamento_id, data, conta_id, categoria_origem_id, categoria_id, grupo_id, tipo, valor)
    VALUES (@orcamento, @mes, @id, @data, @contaId, @categoriaOrigemId, @categoriaId,
      @grupoId, @tipo, @valor)`);
  const chave = { orcamento: cabecalho.orcamento, mes: cabecalho.mes };
  for (const item of linhas) linha.run({ ...item, ...chave });
  const categoria = database.prepare(`INSERT INTO fechamentos_mes_categorias(orcamento, mes, id,
    categoria_id, grupo_id, receita, transferencia)
    VALUES (@orcamento, @mes, @id, @categoriaId, @grupoId, @receita, @transferencia)`);
  for (const item of configuracao) categoria.run({ ...item, ...chave });
  return true;
}

/** @param {{db?: import('better-sqlite3').Database}} [options] */
function createFechamentoStore({ db } = {}) {
  const conexao = () => db ?? getDb();

  /** @param {string} orcamento @param {string} mes
   * @returns {({cabecalho: Cabecalho} & Conteudo)|null} */
  function consultar(orcamento, mes) {
    const cabecalho = /** @type {Cabecalho|undefined} */ (conexao().prepare(`SELECT orcamento,
      mes, versao_formato AS versaoFormato, capturado_em AS capturadoEm,
      data_corte AS dataCorte, origem, receita, despesa, impressao
      FROM fechamentos_mes WHERE orcamento = ? AND mes = ?`).get(orcamento, mes));
    if (!cabecalho) return null;
    const linhas = /** @type {Linha[]} */ (conexao().prepare(`SELECT lancamento_id AS id, data,
      conta_id AS contaId, categoria_origem_id AS categoriaOrigemId,
      categoria_id AS categoriaId, grupo_id AS grupoId, tipo, valor
      FROM fechamentos_mes_linhas WHERE orcamento = ? AND mes = ?
      ORDER BY lancamento_id`).all(orcamento, mes));
    const configuracao = /** @type {Categoria[]} */ (conexao().prepare(`SELECT id,
      categoria_id AS categoriaId, grupo_id AS grupoId, receita, transferencia
      FROM fechamentos_mes_categorias WHERE orcamento = ? AND mes = ?
      ORDER BY id`).all(orcamento, mes));
    return { cabecalho, linhas, configuracao };
  }

  /** @param {Cabecalho} cabecalho @param {Conteudo} conteudo @returns {boolean} gravou */
  function gravar(cabecalho, conteudo) {
    const database = conexao();
    return database.transaction(() => inserir(database, cabecalho, conteudo)).immediate();
  }

  return { consultar, gravar };
}

module.exports = { createFechamentoStore, fechamentoStore: createFechamentoStore() };
