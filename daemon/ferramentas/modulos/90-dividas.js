'use strict';
// @ts-check
// Ferramenta MCP `dividas`: empréstimos, cartões e cheque especial como em Contas > Dívidas.
// A definição e o executor ficam em `daemon/mcp-dividas.js`.

const { DEFINITION, run } = require('../../mcp-dividas.js');

module.exports = {
  definicoes: [DEFINITION],
  executores: { dividas: run },
  argsDeTeste: { dividas: {} },
};
