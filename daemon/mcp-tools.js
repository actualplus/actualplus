'use strict';
// @ts-check
// Lista publicada em `tools/list`. As ferramentas vivem no catálogo único
// (`daemon/ferramentas/modulos/`), um módulo por grupo (definição, executor e
// argumentos de teste). O Pergunte lê o mesmo catálogo com o adaptador dele.
//
// Ferramentas somente leitura: nada escreve no orçamento, e nenhuma entrada vira SQL,
// regex ou caminho — tudo é validado contra o esquema e os catálogos.

const comum = require('./ferramentas/comum.js');
const { MODULOS, DEFINICOES, DEFINICOES_PERGUNTE, EXECUTORES, ARGS_DE_TESTE } = require('./ferramentas/registro.js');

/** Definições publicadas em `tools/list`: sem o `pergunte` interno, com a nota comum sobre reais e texto de terceiros. */
const DEFINICOES_MCP = DEFINICOES.map(({ pergunte: _pergunte, ...tool }) => ({
  ...tool, description: `${comum.READ_ONLY} ${tool.description}${comum.DATA_NOTE}`,
}));

/** Definições publicadas, na ordem dos módulos, com as anotações de leitura. */
const TOOLS = DEFINICOES_MCP.map(tool => ({ ...tool, annotations: { title: tool.title, ...comum.ANNOTATIONS } }));

module.exports = { TOOLS, MODULOS, DEFINICOES: DEFINICOES_MCP, DEFINICOES_PERGUNTE, EXECUTORES, ARGS_DE_TESTE, ...comum };
