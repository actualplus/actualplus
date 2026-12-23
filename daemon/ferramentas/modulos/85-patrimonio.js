'use strict';
// @ts-check
// Ferramenta MCP `patrimonio`: patrimônio líquido de hoje, quebra por tipo e histórico mensal,
// como a tela Contas. A definição e o executor ficam em `daemon/mcp-patrimonio.js`.

const { DEFINITION, run } = require('../../mcp-patrimonio.js');

module.exports = {
  definicoes: [DEFINITION],
  executores: { patrimonio: run },
  argsDeTeste: { patrimonio: {} },
};
