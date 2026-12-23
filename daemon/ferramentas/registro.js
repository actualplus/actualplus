'use strict';
// @ts-check
// Catálogo único das ferramentas somente leitura. Cada arquivo de
// `daemon/ferramentas/modulos/` publica um grupo e exporta
// `{ definicoes, executores, argsDeTeste }`; a ordem publicada é a ordem dos nomes
// dos arquivos (`NN-assunto.js`). Ferramenta nova é um arquivo novo: nenhum PR de
// ferramenta precisa editar esta lista nem o módulo de outra ferramenta.
//
// O MCP e o Pergunte leem o mesmo catálogo. A definição publicada é a do MCP (reais,
// cursor); `DEFINICOES_PERGUNTE` remove o que é do canal (cursor) e usa os textos do
// Pergunte quando o módulo os declara em `pergunte` (os oito planos de consulta).
//
// `argsDeTeste` são os argumentos usados pela conformidade com o SDK oficial e pelos
// testes de fumaça de todas as ferramentas; ferramenta sem parâmetro declara `{}`.

const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, 'modulos');
const ARQUIVO = /^\d{2}-[a-z0-9-]+\.js$/;

/** Carrega e confere os módulos; erro cedo é melhor que ferramenta que some de `tools/list`. */
function carregarModulos() {
  const arquivos = fs.readdirSync(DIR).filter(nome => ARQUIVO.test(nome)).sort();
  const nomes = new Set();
  return arquivos.map(arquivo => {
    const modulo = require(path.join(DIR, arquivo));
    const rotulo = arquivo.replace(/\.js$/, '');
    if (!Array.isArray(modulo.definicoes) || modulo.definicoes.length === 0) throw new Error(`${rotulo}: definicoes vazio`);
    if (!modulo.executores || typeof modulo.executores !== 'object') throw new Error(`${rotulo}: executores ausente`);
    if (!modulo.argsDeTeste || typeof modulo.argsDeTeste !== 'object') throw new Error(`${rotulo}: argsDeTeste ausente`);
    for (const tool of modulo.definicoes) {
      const nome = tool?.name;
      if (typeof nome !== 'string' || !nome) throw new Error(`${rotulo}: definição sem name`);
      if (nomes.has(nome)) throw new Error(`${rotulo}: ${nome} já publicado por outro módulo`);
      if (typeof modulo.executores[nome] !== 'function') throw new Error(`${rotulo}: ${nome} sem executor`);
      if (!Object.hasOwn(modulo.argsDeTeste, nome)) throw new Error(`${rotulo}: ${nome} sem argsDeTeste`);
      nomes.add(nome);
    }
    for (const nome of Object.keys(modulo.executores)) {
      if (!modulo.definicoes.some(tool => tool.name === nome)) throw new Error(`${rotulo}: executor de ferramenta não publicada: ${nome}`);
    }
    return { arquivo: rotulo, definicoes: modulo.definicoes, executores: modulo.executores, argsDeTeste: modulo.argsDeTeste };
  });
}

/** Remove do esquema o que é só do canal MCP (cursor e `incluir`). @param {any} schema */
function semCanal(schema) {
  const properties = { ...schema.properties };
  delete properties.cursor;
  delete properties.incluir;
  const required = (schema.required || []).filter(key => key !== 'cursor' && key !== 'incluir');
  return { ...schema, properties, required };
}

const MODULOS = carregarModulos();

/** Definições na ordem publicada, como cada módulo as declara. */
const DEFINICOES = MODULOS.flatMap(modulo => modulo.definicoes);

/** Texto do Pergunte sem as instruções de paginação que só existem no MCP. */
const semMencaoCursor = text => String(text).replace(/\s*Pagina com nextCursor\./g, '').replace(/\s*nextCursor traz a próxima página\./g, '');

/** A mesma ferramenta para o Pergunte: texto próprio quando houver e sem o que é do MCP. */
const DEFINICOES_PERGUNTE = MODULOS.flatMap(modulo => modulo.definicoes.map(tool => {
  const canal = tool.pergunte || {};
  return { name: tool.name, description: semMencaoCursor(canal.description ?? tool.description),
    inputSchema: canal.inputSchema ?? semCanal(tool.inputSchema), outputSchema: tool.outputSchema };
}));

const EXECUTORES = Object.assign({}, ...MODULOS.map(modulo => modulo.executores));
const ARGS_DE_TESTE = Object.assign({}, ...MODULOS.map(modulo => modulo.argsDeTeste));

module.exports = { MODULOS, DEFINICOES, DEFINICOES_PERGUNTE, EXECUTORES, ARGS_DE_TESTE };
