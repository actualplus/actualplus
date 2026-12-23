'use strict';
// @ts-check
// Contador de geração dos dados que mudam tela.
//
// Toda escrita nas tabelas de dado sobe o valor; as tabelas de evento
// (notificações, telemetria, acessos do MCP, sessões e consumo do Pergunte)
// ficam de fora porque não mudam nenhuma tela. `daemon/response-cache.js` usa
// este número no lugar de varrer o CACHE_DIR a cada pedido.
//
// O incremento é um TRIGGER, não uma chamada em cada store: assim uma escrita
// feita por outro processo (ou por SQL direto) também invalida a impressão, e
// o incremento cai na mesma transação da gravação — não existe janela em que o
// dado novo apareça sob a impressão velha.

/** Tabelas cujo conteúdo entra em alguma tela. */
const TABELAS = [
  'documentos',
  'regras_analysis_jobs',
  'regras_analysis_runs',
  'regras_proposals',
  'regras_proposal_evidence',
  'regras_managed_rules',
  'regras_applications',
  'regras_ai_categorizations',
  'meli_proposals',
  'meli_proposal_state',
  'meli_secrets',
  'amazon_proposals',
  'amazon_proposal_state',
  'amazon_secrets',
  'amazon_coverage',
];

/** @param {import('better-sqlite3').Database} db */
module.exports = function criarGeracao(db) {
  db.exec(`CREATE TABLE geracao (
    id    INTEGER PRIMARY KEY CHECK (id = 1),
    valor INTEGER NOT NULL
  ) STRICT;
  INSERT INTO geracao(id, valor) VALUES (1, 0);`);
  for (const tabela of TABELAS) {
    for (const evento of ['INSERT', 'UPDATE', 'DELETE']) {
      db.exec(`CREATE TRIGGER ${tabela}_geracao_${evento.toLowerCase()}
        AFTER ${evento} ON ${tabela} BEGIN
          UPDATE geracao SET valor = valor + 1 WHERE id = 1;
        END;`);
    }
  }
};
