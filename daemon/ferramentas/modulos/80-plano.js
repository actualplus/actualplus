'use strict';
// @ts-check
// Ferramentas MCP `plano`, `lancamento_origem` e `regras`. As definições ficam em
// `daemon/mcp-plano-defs.js` e os executores em `daemon/mcp-plano.js`; este módulo é o
// registro do grupo na lista publicada.

const { PLANO_TOOLS } = require('../../mcp-plano-defs.js');
const { plan, transactionOrigin, rules } = require('../../mcp-plano.js');

module.exports = {
  definicoes: PLANO_TOOLS,
  executores: { plano: plan, lancamento_origem: transactionOrigin, regras: rules },
  argsDeTeste: {
    plano: {},
    // Precisa do id de um lançamento do banco sintético; a conformidade recebe os resultados
    // já coletados, e `buscar_transacoes` é a primeira ferramenta da lista.
    lancamento_origem: /** @param {Record<string, any>} results */ results => ({ id: results.buscar_transacoes.rows[0].id }),
    regras: {},
  },
};
